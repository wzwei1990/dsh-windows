import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { cleanupCorruptPtcTail, decodeZstdFrames, repairCompanionSessionFileSync } from '../lib/session-repair.js'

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
    const repaired = zstdDecompressSync(readFileSync(file)).toString('utf8')
    assert.equal(repaired, good)
    assert.equal(repairCompanionSessionFileSync(file).repaired, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
