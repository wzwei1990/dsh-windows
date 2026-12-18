import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectCuaOutputText, parseCuaShotOutput } from '../lib/cua-capture.js'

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
