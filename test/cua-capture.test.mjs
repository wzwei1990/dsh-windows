import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureWindowViaCua, collectCuaOutputText, parseCuaShotOutput } from '../lib/cua-capture.js'

test('parseCuaShotOutput 解析 cua_run_code 输出里的截图标记 JSON', () => {
  const meta = parseCuaShotOutput('old text\nCOMPANION_CUA_SHOT:{"ok":true,"path":"C:\\\\tmp\\\\shot.png","width":1708,"height":961,"title":"Game","appName":"Chrome"}\ntrailing')
  assert.equal(meta.ok, true)
  assert.equal(meta.path, 'C:\\tmp\\shot.png')
  assert.equal(meta.width, 1708)
  assert.equal(meta.height, 961)
  assert.equal(meta.title, 'Game')
})

test('parseCuaShotOutput 对失败、缺标记、坏 JSON 抛错（触发调用方回退整屏）', () => {
  assert.throws(() => parseCuaShotOutput('COMPANION_CUA_SHOT:{"ok":false,"error":"APP_ACCESS_REQUIRED"}'), /APP_ACCESS_REQUIRED/)
  assert.throws(() => parseCuaShotOutput('no marker'), /标记/)
  assert.throws(() => parseCuaShotOutput('COMPANION_CUA_SHOT:{bad'), /解析失败|完整 JSON/)
})

test('collectCuaOutputText 优先读取 cua_run_code 的 value.logs，也兼容 content 文本块', () => {
  const batch = {
    results: [{
      result: {
        isError: false,
        value: { logs: ['COMPANION_CUA_SHOT:{"ok":true,"path":"C:\\\\tmp\\\\a.png","width":100,"height":80}'] },
        content: [{ type: 'text', text: 'Captured output: ...' }],
      },
    }],
  }
  const text = collectCuaOutputText(batch)
  assert.match(text, /COMPANION_CUA_SHOT:/)
  assert.equal(parseCuaShotOutput(text).path, 'C:\\tmp\\a.png')
  const contentOnly = collectCuaOutputText({ results: [{ result: { content: [{ type: 'text', text: 'hello' }] } }] })
  assert.equal(contentOnly, 'hello')
})

test('captureWindowViaCua 直调 run_code 时拦掉 turn 外 PTC 派发日志，不把损坏事件写进会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cua-capture-'))
  try {
    const fixture = join(dir, 'shot.png')
    // 1x1 透明 PNG
    writeFileSync(fixture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
    const capturedTypes = []
    const session = { append(type, ...rest) { capturedTypes.push(String(type)); return { type, rest } } }
    const handle = { agent: { followup() {}, session }, sessionId: 'windows-companion-voice', cwd: dir }
    const ctx = {
      tools: {
        execute: async (input) => {
          assert.equal(input.calls[0].name, 'run_code')
          // 模拟 PTC 在直调期间往 Agent session 追加派发日志（真实环境里会导致 reload 判定损坏）
          session.append('tool/ptc-dispatch-start', {})
          session.append('tool/ptc-dispatch', {})
          return { results: [{ result: { value: { logs: ['COMPANION_CUA_SHOT:' + JSON.stringify({ ok: true, path: fixture, width: 1, height: 1, title: '测试窗口', appName: 'Test' })] }, content: [] } }] }
        },
      },
    }
    const dest = join(dir, 'dest.png')
    const context = await captureWindowViaCua(ctx, handle, dest, {
      info: { process: 'ApplicationFrameHost', title: '媒体播放器', cuaAppId: 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic' },
    })
    assert.equal(context.title, '测试窗口')
    assert.equal(context.process, 'ApplicationFrameHost')
    assert.deepEqual(readFileSync(dest), readFileSync(fixture))
    assert.deepEqual(capturedTypes, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
