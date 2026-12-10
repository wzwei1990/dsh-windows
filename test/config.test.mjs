import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config } from '../lib/config.js'

const DEFAULTS = {
  enabled: true,
  observeEnabled: false,
  companionEnabled: false,
  companionObserveSeconds: 5,
  companionRoot: '',
  companionProvider: '',
  companionModel: '',
  companionSendImage: false,
  companionSpaceId: '',
  micMode: 'off',
  micDevice: '',
  companionMinMinutes: 3,
  companionMaxPerHour: 4,
  companionRatePerHour: 2,
  companionQuietHours: '00:00-08:00',
  allowProcesses: '',
  allowInput: false,
}

test('Config 默认值（全部 volatile，设置页可直接改）', () => {
  // schemastery 的 schema 实例可调用：传空对象返回补全默认值后的配置。
  // volatile 字段的输出是带 get() 的稳定引用包装，取值要调用 get()。
  const value = Config({})

  assert.deepEqual(
    Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, value[key].get()])),
    DEFAULTS,
  )
})

test('Config 字段齐全、都带默认值、且全部 volatile', () => {
  assert.deepEqual(Object.keys(Config.dict), Object.keys(DEFAULTS))
  for (const [key, expected] of Object.entries(DEFAULTS)) {
    const meta = Config.dict[key].meta
    assert.ok(meta !== undefined, `缺少字段: ${key}`)
    assert.equal(meta.volatile, true, `${key} 应该是 volatile`)
    assert.deepEqual(meta.default, expected, `${key} 的 schema 默认值不对`)
  }
})
