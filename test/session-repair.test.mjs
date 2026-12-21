import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { cleanupCorruptPtcTail, decodeZstdFrames, decodeZstdFramesList, repairCompanionSessionFileSync, trimCompanionNoticesSync } from '../lib/session-repair.js'

const frame = (text) => zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } })

test('cleanupCorruptPtcTail 只删除最后一个合法事件之后的 turn 外 PTC 派发尾巴，保留合法 turn 内的派发日志', () => {
  const lines = [
    { type: 'session', version: 4, id: 'windows-companion-voice' },
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'tool/ptc-dispatch-start', data: {} },
    { seq: 2, type: 'tool/ptc-dispatch', data: {} },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 4, type: 'tool/ptc-dispatch-start', data: {} },
    { seq: 5, type: 'tool/ptc-dispatch', data: {} },
  ].map(x => JSON.stringify(x)).join('\n') + '\n'
  const result = cleanupCorruptPtcTail(lines)
  assert.equal(result.changed, true)
  assert.equal(result.removed, 2)
  const kept = result.text.trim().split('\n').map(x => JSON.parse(x))
  assert.deepEqual(kept.map(x => x.type), ['session', 'turn/start', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch', 'turn/end'])
  assert.equal(cleanupCorruptPtcTail(result.text).changed, false)
  const unsafe = cleanupCorruptPtcTail(lines + JSON.stringify({ seq: 6, type: 'session/title' }) + '\n')
  assert.equal(unsafe.changed, false)
  assert.match(unsafe.reason, /other events follow/)
})

test('repairCompanionSessionFileSync 解码多帧、备份并修复损坏会话（幂等）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-windows-repair-'))
  try {
    const file = join(dir, 'session.v4.jsonl.zstd')
    const good = [
      { type: 'session', version: 4, id: 'windows-companion-voice' },
      { seq: 0, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, type: 'assistant/message', data: { text: 'hi' } },
      { seq: 2, type: 'turn/end', data: { turn: 1 } },
    ].map(x => JSON.stringify(x)).join('\n') + '\n'
    const bad = [
      { seq: 3, type: 'tool/ptc-dispatch-start', data: {} },
      { seq: 4, type: 'tool/ptc-dispatch', data: {} },
    ].map(x => JSON.stringify(x)).join('\n') + '\n'
    writeFileSync(file, Buffer.concat([frame(good.slice(0, 60)), frame(good.slice(60) + bad)]))
    const decoded = decodeZstdFrames(readFileSync(file)).toString('utf8')
    assert.match(decoded, /tool\/ptc-dispatch/)
    const result = repairCompanionSessionFileSync(file)
    assert.equal(result.repaired, true)
    assert.equal(result.removed, 2)
    assert.ok(existsSync(result.backupPath))
    const frames = decodeZstdFramesList(readFileSync(file)).map(part => part.toString('utf8'))
    assert.equal(frames.length, 2)
    assert.equal(frames[0], good.split('\n')[0] + '\n')
    assert.equal(frames[0].split('\n').length, 2)
    const repaired = frames.join('')
    assert.equal(repaired, good)
    assert.equal(repairCompanionSessionFileSync(file).repaired, false)
    // 已经干净但被旧修复压成单帧的日志：自动重排成「header 单独一帧 + 事件一帧」
    writeFileSync(file, zstdCompressSync(Buffer.from(good, 'utf8'), { params: { [constants.ZSTD_c_checksumFlag]: 1 } }))
    const normalized = repairCompanionSessionFileSync(file)
    assert.equal(normalized.repaired, true)
    assert.equal(normalized.removed, 0)
    assert.equal(decodeZstdFramesList(readFileSync(file))[0].toString('utf8'), good.split('\n')[0] + '\n')
    assert.equal(decodeZstdFrames(readFileSync(file)).toString('utf8'), good)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('trimCompanionNoticesSync 只保留最近 N 条 notice，旧记录归档且 seq 连续、其它事件引用同步重映射', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trim-notices-'))
  try {
    const file = join(dir, 'session.v4.jsonl.zstd')
    const archive = join(dir, 'archive.jsonl')
    const events = []
    events.push({ seq: 0, type: 'turn/start', data: { turn: 1 } })
    events.push({ seq: 1, type: 'session-log-deepseek/delivery-accepted', data: { throughSeq: 0 } })
    for (let i = 0; i < 205; i += 1) {
      events.push({
        seq: events.length,
        type: 'user/message',
        data: {
          role: 'user',
          id: 'notice-' + i,
          content: [{ type: 'text', text: '陪看记录 ' + i }],
          source: { kind: 'dsh-windows-companion', form: 'notice', summary: '陪看 ' + i },
        },
        surfaceOp: 'append',
      })
    }
    events.push({ seq: events.length, type: 'session/title', data: { title: '电脑陪伴', messageSeqs: [], source: { kind: 'user' } } })
    const text = [JSON.stringify({ type: 'session', version: 4, id: 'windows-companion-voice' }), ...events.map(e => JSON.stringify(e))].join('\n') + '\n'
    writeFileSync(file, Buffer.concat([frame(text.split('\n')[0] + '\n'), frame(text.split('\n').slice(1).join('\n'))]))
    const result = trimCompanionNoticesSync(file, 200, archive)
    assert.equal(result.trimmed, true)
    assert.equal(result.removed, 5)
    assert.equal(result.kept, 200)
    const parsed = decodeZstdFrames(readFileSync(file)).toString('utf8').trim().split('\n').map(l => JSON.parse(l))
    const noticeEvents = parsed.filter(e => e.type === 'user/message')
    assert.equal(noticeEvents.length, 200)
    assert.equal(noticeEvents[0].data.content[0].text, '陪看记录 5')
    assert.equal(noticeEvents[noticeEvents.length - 1].data.content[0].text, '陪看记录 204')
    const seqs = parsed.slice(1).map(e => e.seq)
    assert.deepEqual(seqs, seqs.map((_v, i) => i))
    assert.equal(parsed[2].type, 'session-log-deepseek/delivery-accepted')
    assert.equal(parsed[2].data.throughSeq, 0)
    const archived = readFileSync(archive, 'utf8').trim().split('\n')
    assert.equal(archived.length, 5)
    assert.match(archived[0], /陪看记录 0/)
    assert.equal(trimCompanionNoticesSync(file, 200, archive).trimmed, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
