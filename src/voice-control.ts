/** 语音唤醒/退出短语的纯函数：便于测试，不依赖麦克风或模型。 */
import { parseSettingList } from './config.js'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 去掉转写里的唤醒词及开头标点（用于“小鲸鱼，现在几点” → “现在几点”）。 */
export function stripWakeWords(transcript: string, wakeSetting: string): string {
  let text = String(transcript ?? '')
  const words = parseSettingList(wakeSetting).sort((a, b) => b.length - a.length)
  for (const word of words) {
    text = text.replace(new RegExp(escapeRegExp(word), 'gi'), ' ')
  }
  return text.replace(/^[\s,，。.!！?？、:~～;；-]+/, '').replace(/\s+/g, ' ').trim()
}

const SLEEP_CORES = new Set([
  '关闭', '关掉', '退下', '闭嘴', '别说了', '不用了', '没事了', '安静',
  '停止', '停下', '停', '拜拜', '再见', '休眠', '退出', '睡吧', '走开', '消失', '不用回答了',
  'stop', 'shutup', 'sleep', 'bye', 'goodbye',
])

/** 是否是简短的“关闭/退下/闭嘴”类退出指令（避免把“怎么关闭这个窗口”误判为退出）。 */
export function isSleepCommand(transcript: string, wakeSetting: string): boolean {
  const stripped = stripWakeWords(transcript, wakeSetting)
  const compact = stripped.replace(/[\s,，。.!！?？、:~～;；]/g, '').toLowerCase()
  if (compact === '' || compact.length > 12) return false
  let core = compact
  // 去掉常见的礼貌/口语前后缀
  for (const prefix of ['你可以', '可以了', '现在', '好了', '行了', '那', '你', '请', '先', '就']) {
    if (core.startsWith(prefix) && core.length > prefix.length) core = core.slice(prefix.length)
  }
  core = core.replace(/(吧|了|啊|啦|呀|嘛|哦|咯)+$/g, '')
  return SLEEP_CORES.has(core)
}

/** 已唤醒状态下，距离上次语音超过 timeoutSeconds 秒则应自动回到待机；0=不自动休眠。 */
export function shouldAutoSleep(now: number, lastVoiceAt: number, timeoutSeconds: number): boolean {
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) return false
  if (!Number.isFinite(lastVoiceAt) || lastVoiceAt <= 0) return false
  return now - lastVoiceAt >= timeoutSeconds * 1000
}
