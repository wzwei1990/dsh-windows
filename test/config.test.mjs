import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config, DEFAULT_CONFIG, matchesWakeWord, parseSettingList } from '../lib/config.js'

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

test('语音唤醒词配置：留空=任意语音直接提问，配置后仅包含唤醒词的转写触发', () => {
  assert.equal(DEFAULT_CONFIG.wakeWord, '小鲸鱼')
  assert.equal(matchesWakeWord('随便说一句话', ''), true)
  assert.equal(matchesWakeWord('随便说一句话', '  '), true)
  assert.equal(matchesWakeWord('随便说一句话', DEFAULT_CONFIG.wakeWord), false)
  assert.equal(matchesWakeWord('旁边人在聊天', '小鲸鱼'), false)
  assert.equal(matchesWakeWord('小鲸鱼，现在几点了', '小鲸鱼'), true)
  assert.equal(matchesWakeWord('HEY Whale 帮我看看', '小鲸鱼, hey whale'), true)
  assert.equal(matchesWakeWord('', '小鲸鱼'), false)
  assert.deepEqual(parseSettingList('video，game, video、other\n'), ['video', 'game', 'other'])
})

test('陪看场景策略设置字段默认值：只陪看 video，game', () => {
  assert.equal(DEFAULT_CONFIG.watchScenes, 'video,game')
  assert.equal(DEFAULT_CONFIG.watchAllowProcesses, '')
  assert.equal(DEFAULT_CONFIG.watchAllowTitles, '')
})
