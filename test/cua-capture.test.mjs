import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCuaShotOutput } from '../lib/cua-capture.js'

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
