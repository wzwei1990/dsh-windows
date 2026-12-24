import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  assert.equal(DEFAULT_CONFIG.wakeWord, '小鲸鱼,小金鱼,小京鱼')
  assert.equal(matchesWakeWord('随便说一句话', ''), true)
  assert.equal(matchesWakeWord('随便说一句话', '  '), true)
  assert.equal(matchesWakeWord('随便说一句话', DEFAULT_CONFIG.wakeWord), false)
  assert.equal(matchesWakeWord('小金鱼，你好。', DEFAULT_CONFIG.wakeWord), true)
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

test('语音聆听开关默认开启，且与主动发言相互独立', () => {
  assert.equal(DEFAULT_CONFIG.voiceListenEnabled, true)
  assert.equal(DEFAULT_CONFIG.proactiveEnabled, false)
})

test('设置页客户端字段覆盖 Config 全部字段（含唤醒词、朗读和陪看策略）', () => {
  const src = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')
  for (const key of Object.keys(Config.dict)) {
    assert.ok(src.includes("key: '" + key + "'"), '设置页缺少字段: ' + key)
  }
  for (const key of ['wakeWord', 'voiceEnabled', 'watchScenes', 'watchAllowProcesses', 'watchAllowTitles']) {
    assert.ok(src.includes("key: '" + key + "'"), '设置页缺少新增字段: ' + key)
  }
})
