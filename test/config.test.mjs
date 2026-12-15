import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config, DEFAULT_CONFIG } from '../lib/config.js'

test('Config 默认值：主动发言默认关闭，所有字段 volatile', () => {
  const value = Config({})
  const actual = Object.fromEntries(Object.keys(DEFAULT_CONFIG).map(key => [key, value[key].get()]))
  assert.deepEqual(actual, DEFAULT_CONFIG)
  assert.equal(DEFAULT_CONFIG.proactiveEnabled, false)
  assert.equal(DEFAULT_CONFIG.enabled, true)
})

test('Config 字段齐全、都带默认值、且全部 volatile', () => {
  assert.deepEqual(Object.keys(Config.dict), Object.keys(DEFAULT_CONFIG))
  for (const [key, expected] of Object.entries(DEFAULT_CONFIG)) {
    const meta = Config.dict[key].meta
    assert.ok(meta !== undefined, `缺少字段: ${key}`)
    assert.equal(meta.volatile, true, `${key} 应该是 volatile`)
    assert.deepEqual(meta.default, expected, `${key} 的 schema 默认值不对`)
  }
})

test('旧配置里的废弃字段不会让新 schema 崩溃', () => {
  const old = {
    enabled: false,
    observeEnabled: true,
    companionEnabled: true,
    companionObserveSeconds: 5,
    micMode: 'vad',
    allowInput: false,
  }
  const value = Config(old)
  assert.equal(value.proactiveEnabled.get(), false)
  assert.equal(value.enabled.get(), false)
})
