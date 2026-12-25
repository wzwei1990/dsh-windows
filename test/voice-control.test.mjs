import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isEchoOfOwnVoice, isSleepCommand, shouldAutoSleep, stripWakeWords } from '../lib/voice-control.js'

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

test('isEchoOfOwnVoice：过滤自己 TTS 的回声转写（含少量 ASR 错字），不误伤正常用户提问', () => {
  const own = ['嗯，我看到了～还停在那个「迁移后验证」的步骤上，屏幕上列了几条命令。', '我在，你说。']
  assert.equal(isEchoOfOwnVoice('嗯我看到了还停在那个迁移后验证的步骤上屏幕上列了几条命令', own), true)
  assert.equal(isEchoOfOwnVoice('我看到了，还停在那个迁移后验证的步骤上。', own), true)
  assert.equal(isEchoOfOwnVoice('还停在那个迁移后验证的步骤上，屏幕上列了几条命令吧', own), true)
  assert.equal(isEchoOfOwnVoice('现在几点了', own), false)
  assert.equal(isEchoOfOwnVoice('帮我看看下一步该做什么', own), false)
  assert.equal(isEchoOfOwnVoice('', own), false)
})
