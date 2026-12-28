import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractJsonStringField, instructionAfterWakeWord, isEchoOfOwnVoice, isEchoOfSpoken, isPlaybackActiveAt, isSleepCommand, normalizeSpokenLine, REAL_PLAYBACK_TAIL_MS, shouldAutoSleep, stripWakeWords, TTS_TAIL_GUARD_MS, ttsGuardMs } from '../lib/voice-control.js'

test('stripWakeWords 去掉唤醒词和开头标点，保留真正的问题', () => {
  assert.equal(stripWakeWords('小鲸鱼，现在几点了', '小鲸鱼'), '现在几点了')
  assert.equal(stripWakeWords('小鲸鱼小鲸鱼 帮我看看屏幕', '小鲸鱼,鲸鱼'), '帮我看看屏幕')
  assert.equal(stripWakeWords('小鲸鱼', '小鲸鱼'), '')
  assert.equal(stripWakeWords('没叫醒词', '小鲸鱼'), '没叫醒词')
})

test('isSleepCommand 识别关闭/退下/闭嘴等短退出词，不误伤正常问题', () => {
  for (const phrase of ['小鲸鱼，闭嘴', '小鲸鱼退下吧', '好了，关闭', '你可以退下了', '安静', '拜拜', 'shut up', '停一下', '先别说了', '打断一下', '你先别说了']) {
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

test('isEchoOfOwnVoice：长回答被 ASR 听成带错字的碎片回声时仍能拦住', () => {
  const own = ['这页还停在 dsh docker napcat，讲的是给 dsh-windows 加统一任务驱动层，支持中断续跑和完成度判定，Doctor Network 那套分阶段落地方案还在第二优先。']
  // 真实事故：{"answer":"..."} 被朗读后，ASR 把 dsh docker napcat 听成 DSH Documentation、dsh-windows 听成 DSH Window。
  assert.equal(isEchoOfOwnVoice('Answer这页还停在DSH Documentation, 讲的是给DSH Window. 你好。', own), true)
  assert.equal(isEchoOfOwnVoice('阶段落地方案的。', own), true)
  assert.equal(isEchoOfOwnVoice('精灵动画先做状态机，口型先用参数驱动', own), false)
})

test('extractJsonStringField / normalizeSpokenLine：截断 JSON 也能取出台词，不把 JSON 包装读出口', () => {
  const complete = '{"answer":"先做状态机，口型后面再说。","mood":"happy","delegate":false}'
  assert.equal(extractJsonStringField(complete, 'answer'), '先做状态机，口型后面再说。')
  assert.equal(normalizeSpokenLine(complete), '先做状态机，口型后面再说。')
  const truncated = '{"answer":"这页还停在 dsh docker napcat，讲的是给 dsh-windows 加任务驱动层'
  assert.equal(extractJsonStringField(truncated, 'answer'), '这页还停在 dsh docker napcat，讲的是给 dsh-windows 加任务驱动层')
  assert.equal(normalizeSpokenLine(truncated), extractJsonStringField(truncated, 'answer'))
  assert.equal(normalizeSpokenLine('直接说出来的回答'), '直接说出来的回答')
})

test('ttsGuardMs：按朗读估算 + 尾音保护，实测时长更长时听实测的', () => {
  const short = ttsGuardMs('我在。')
  assert.equal(short, 3000 + TTS_TAIL_GUARD_MS)
  const long = ttsGuardMs('这是一段比较长的回答，需要足够的时间才能完整念完，不能提前放开麦克风。')
  assert.ok(long > 3000 + TTS_TAIL_GUARD_MS)
  assert.equal(ttsGuardMs('短句', 12000), 12000 + TTS_TAIL_GUARD_MS)
  assert.equal(ttsGuardMs('测试句子比较长一点', 100), ttsGuardMs('测试句子比较长一点'))
})

test('instructionAfterWakeWord：朗读插话时丢掉唤醒词之前的回声残片，只保留后面的新指令', () => {
  assert.equal(instructionAfterWakeWord('Answer这页还停在DSH Documentation 小鲸鱼，现在几点了', '小鲸鱼,小金鱼'), '现在几点了')
  assert.equal(instructionAfterWakeWord('小金鱼', '小鲸鱼,小金鱼'), '')
  assert.equal(instructionAfterWakeWord('没有唤醒词的话', '小鲸鱼,小金鱼'), '没有唤醒词的话')
})

test('真实播放回执：isPlaybackActiveAt 用 speaking/endedAt 判断，不再用估算长窗口', () => {
  // 已入队（含合成等待）/正在播：speaking=true 整段都算
  assert.equal(isPlaybackActiveAt({ speaking: true, startedAt: 1_000, endedAt: null }, 500), true)
  assert.equal(isPlaybackActiveAt({ speaking: true, startedAt: 1_000, endedAt: null }, 99_999), true)
  // 真实 ended：结束后只留很短的管线尾音（默认 250ms），不是 1.5s 估算长窗
  const ended = { speaking: false, startedAt: 1_000, endedAt: 5_000 }
  assert.equal(REAL_PLAYBACK_TAIL_MS, 250)
  assert.equal(isPlaybackActiveAt(ended, 5_000), true)
  assert.equal(isPlaybackActiveAt(ended, 5_100), true)
  assert.equal(isPlaybackActiveAt(ended, 5_000 + REAL_PLAYBACK_TAIL_MS), true)
  assert.equal(isPlaybackActiveAt(ended, 5_000 + REAL_PLAYBACK_TAIL_MS + 1), false, '真实结束后超过短尾音立刻恢复收音')
  // 捕获时刻早于开始 1 秒以上不算这次播报
  assert.equal(isPlaybackActiveAt(ended, 1_000 - 1_001), false)
  // 没有回执字段/从未开始过：返回 false，由调用方回退估算窗
  assert.equal(isPlaybackActiveAt(undefined, 5_000), false)
  assert.equal(isPlaybackActiveAt({ speaking: false, startedAt: 1_000, endedAt: null }, 5_000), false)
  assert.equal(isPlaybackActiveAt({ speaking: false, startedAt: 1_000, endedAt: 5_000 }, 4_500, 0), true)
  assert.equal(isPlaybackActiveAt({ speaking: false, startedAt: 1_000, endedAt: 5_000 }, 5_001, 0), false)
})

test('isEchoOfSpoken：拼音 + 时间窗过滤播报回声，带新插话关键词的句子不丢', () => {
  const own = '这页还停在 dsh docker napcat，讲的是给 dsh-windows 加统一任务驱动层，支持中断续跑和完成度判定。Doctor Network 那套分阶段落地方案还在第二优先。'
  const spoken = [{ text: own, startedAt: 1_000, endedAt: 22_000 }]
  const during = { from: 8_000, to: 10_000 }
  // 真实事故：{"answer":...} 被念出后，ASR 把 dsh docker napcat 听成 DSH Documentation、dsh-windows 听成 DSH Window。
  assert.equal(isEchoOfSpoken('Answer这页还停在DSH Documentation, 讲的是给DSH Window. 你好。', spoken, during), true)
  assert.equal(isEchoOfSpoken('阶段落地方案的。', spoken, during), true)
  // 用户压着播报说出新指令：带唤醒词，而播报句里没有这个词 → 不是回声。
  assert.equal(isEchoOfSpoken('这页还停在DSH Documentation，小鲸鱼停一下', spoken, during, ['小鲸鱼', '退下']), false)
  // 播报句里本来就有的关键词不能当插话豁免。
  const ownKeyword = [{ text: '小鱼会帮你查天气', startedAt: 1_000, endedAt: 8_000 }]
  assert.equal(isEchoOfSpoken('小鱼会帮你查天气', ownKeyword, { from: 2_000, to: 4_000 }, ['小鱼']), true)
  // 播报结束 2 秒后的同一句不按回声处理（时间窗不重叠）。
  assert.equal(isEchoOfSpoken('阶段落地方案的。', spoken, { from: 24_000, to: 25_000 }), false)
  // 同音字仍判为回声；不足两个音节不按回声处理。
  const weather = [{ text: '我去查一下今天的天气', startedAt: 1_000, endedAt: 5_000 }]
  assert.equal(isEchoOfSpoken('我去差一下今天的天气', weather, { from: 2_000, to: 4_000 }), true)
  assert.equal(isEchoOfSpoken('好', weather, { from: 2_000, to: 4_000 }), false)
})
