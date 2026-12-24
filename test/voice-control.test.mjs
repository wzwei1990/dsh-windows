import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSleepCommand, shouldAutoSleep, stripWakeWords } from '../lib/voice-control.js'

test('stripWakeWords 去掉唤醒词和开头标点，保留真正的问题', () => {
  assert.equal(stripWakeWords('小鲸鱼，现在几点了', '小鲸鱼'), '现在几点了')
  assert.equal(stripWakeWords('小鲸鱼小鲸鱼 帮我看看屏幕', '小鲸鱼,鲸鱼'), '帮我看看屏幕')
  assert.equal(stripWakeWords('小鲸鱼', '小鲸鱼'), '')
  assert.equal(stripWakeWords('没叫醒词', '小鲸鱼'), '没叫醒词')
})

test('isSleepCommand 识别关闭/退下/闭嘴等短退出词，不误伤正常问题', () => {
  for (const phrase of ['小鲸鱼，闭嘴', '小鲸鱼退下吧', '好了，关闭', '你可以退下了', '安静', '拜拜', 'shut up']) {
    assert.equal(isSleepCommand(phrase, '小鲸鱼'), true, phrase)
  }
  for (const phrase of ['怎么关闭这个窗口', '帮我看看这个', '关闭音乐', '小鲸鱼，今天天气怎么样']) {
    assert.equal(isSleepCommand(phrase, '小鲸鱼'), false, phrase)
  }
})

test('shouldAutoSleep：唤醒后超过设定秒数没有语音自动回到待机', () => {
  assert.equal(shouldAutoSleep(70_000, 0, 60), false)
  assert.equal(shouldAutoSleep(70_000, 10_000, 60), true)
  assert.equal(shouldAutoSleep(69_000, 10_000, 60), false)
  assert.equal(shouldAutoSleep(999_000, 10_000, 0), false)
})
