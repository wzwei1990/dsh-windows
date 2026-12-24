/**
 * dsh-windows 桌面陪伴配置。
 *
 * 主动发言默认关闭：不问就不在后台截图、不调用模型、不朗读，保持静止。
 * 所有字段都是 volatile，设置页保存后热重载生效。
 */

import z from '@deepseek-ai/schemastery'

export const DEFAULT_PERSONA =
  '你是用户的桌面 AI 陪伴伙伴，说话自然、简短、有情绪、会接梗，像坐在旁边的朋友。不播报、不总结、不每句话都夸；看到值得说的才开口，普通画面保持安静。'

export interface Config {
  /** 总开关：关掉后桌面陪伴不工作（插件仍加载，随时可在设置里开）。 */
  enabled: boolean
  /** 主动发言：开启后才在后台观察屏幕并主动开口；默认关闭。 */
  proactiveEnabled: boolean
  /** 开启主动发言后的后台观察间隔（秒）。 */
  proactiveIntervalSeconds: number
  /** 快速观察截图的缩放最长边（像素）。 */
  screenMaxEdge: number
  /** 检测到画面明显变化/切场景时，下一次快速观察的最短间隔（秒；>= proactiveInterval 时等同不加速）。 */
  sceneChangeIntervalSeconds: number
  /** 主动发言的最低评分（0-100）。 */
  minSpeakScore: number
  /** 两次主动发言的最小间隔（秒）。 */
  minSpeakIntervalSeconds: number
  /** 每小时最多主动发言次数。 */
  maxSpeaksPerHour: number
  /** 静默时段，如 "00:00-08:00"；留空=不限。 */
  quietHours: string
  /** 允许主动观察的进程白名单（逗号分隔）；留空=不限。 */
  allowProcesses: string
  /** 禁止观察的进程黑名单（逗号分隔）。 */
  blockedProcesses: string
  /** 观察/聊天使用的 provider；留空=DSH 默认模型。 */
  companionProvider: string
  /** 观察/聊天使用的 model；留空=DSH 默认模型。 */
  companionModel: string
  /** 陪伴人设。 */
  persona: string
  /** 是否允许朗读回复（dsh-tts）。 */
  voiceEnabled: boolean
  /** 麦克风聆听开关（独立于后台主动陪看）：开=采集麦克风并等待唤醒词/连续对话；关=不采集、不转写、不响应语音。只在总开关 enabled 开启时生效。 */
  voiceListenEnabled: boolean
  /** 语音唤醒词（逗号分隔；留空=任意语音都直接当提问，不要求唤醒词）。 */
  wakeWord: string
  /** 送入 ASR 前要求的最短有效发声时长（毫秒）；过滤咳嗽/短噪声，0=不限制。 */
  voiceMinVoicedMs: number
  /** 唤醒后无语音自动回到待机的秒数；0=不自动休眠。 */
  voiceAwakeTimeoutSeconds: number
  /** 陪看场景白名单（逗号分隔：video/game/other；留空=不陪看任何场景）。 */
  watchScenes: string
  /** 陪看额外进程白名单（逗号分隔，如 Weixin）；命中后允许观察。 */
  watchAllowProcesses: string
  /** 陪看额外窗口标题白名单（逗号分隔）；命中后允许观察。 */
  watchAllowTitles: string
  /** 麦克风设备名（留空自动选）。 */
  voiceDevice: string
  /** 记忆事件库根目录；留空=~/.dsh/dsh-windows。 */
  companionRoot: string
  /** 语音陪伴会话挂载到哪个 DSH 工作区（按标题查找；不存在时在该目录创建）。 */
  companionWorkspace: string
}

export const DEFAULT_CONFIG: Config = {
  enabled: true,
  proactiveEnabled: false,
  proactiveIntervalSeconds: 12,
  minSpeakScore: 70,
  minSpeakIntervalSeconds: 25,
  maxSpeaksPerHour: 12,
  quietHours: '00:00-08:00',
  allowProcesses: '',
  blockedProcesses: 'keepass.exe,1password.exe,bitwarden.exe',
  companionProvider: '',
  companionModel: '',
  persona: DEFAULT_PERSONA,
  voiceEnabled: true,
  voiceListenEnabled: true,
  wakeWord: '小鲸鱼,小金鱼,小京鱼',
  voiceMinVoicedMs: 250,
  voiceAwakeTimeoutSeconds: 60,
  watchScenes: 'video,game',
  watchAllowProcesses: '',
  watchAllowTitles: '',
  voiceDevice: '',
  companionRoot: '',
  companionWorkspace: '电脑陪伴',
  screenMaxEdge: 1280,
  sceneChangeIntervalSeconds: 6,
}

export const Config = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled)
    .description('总开关：关闭后桌面陪伴不工作').volatile(),
  proactiveEnabled: z.boolean().default(DEFAULT_CONFIG.proactiveEnabled)
    .description('主动发言：开=后台定时截屏+听电脑/游戏声音+语音提问+值得时主动搭话；关=不后台看/听/不主动说话，只保留语音唤醒提问').volatile(),
  proactiveIntervalSeconds: z.number().default(DEFAULT_CONFIG.proactiveIntervalSeconds)
    .description('后台陪看采样间隔（秒，默认 12，范围 5~300）：截屏 + 最近声音摘要同步送快速模型').volatile(),
  minSpeakScore: z.number().default(DEFAULT_CONFIG.minSpeakScore)
    .description('主动发言最低评分（0-100，默认 70）').volatile(),
  minSpeakIntervalSeconds: z.number().default(DEFAULT_CONFIG.minSpeakIntervalSeconds)
    .description('两次主动发言冷却（秒，默认 25）：采样可以更频繁，但开口受此冷却限制').volatile(),
  maxSpeaksPerHour: z.number().default(DEFAULT_CONFIG.maxSpeaksPerHour)
    .description('每小时最多主动发言次数（默认 12）').volatile(),
  quietHours: z.string().default(DEFAULT_CONFIG.quietHours)
    .description('主动发言静默时段，如 00:00-08:00；留空=不限').volatile(),
  allowProcesses: z.string().default(DEFAULT_CONFIG.allowProcesses)
    .description('允许主动观察的进程白名单，逗号分隔；留空=不限').volatile(),
  blockedProcesses: z.string().default(DEFAULT_CONFIG.blockedProcesses)
    .description('禁止观察的进程黑名单，逗号分隔（密码管理器/银行等）').volatile(),
  companionProvider: z.string().default(DEFAULT_CONFIG.companionProvider)
    .description('陪伴模型 provider（留空=DSH 默认模型）').volatile(),
  companionModel: z.string().default(DEFAULT_CONFIG.companionModel)
    .description('陪伴模型 model（留空=DSH 默认模型）').volatile(),
  persona: z.string().default(DEFAULT_CONFIG.persona)
    .description('陪伴人设：性格、说话风格和边界').volatile(),
  voiceEnabled: z.boolean().default(DEFAULT_CONFIG.voiceEnabled)
    .description('是否允许用 dsh-tts 朗读回复（默认开）').volatile(),
  voiceListenEnabled: z.boolean().default(DEFAULT_CONFIG.voiceListenEnabled)
    .description('麦克风聆听开关（默认开）：开=采集麦克风、待机等唤醒词并支持连续对话；关=不采集麦克风、不送 ASR、不响应语音（省资源/保护隐私）。只在总开关 enabled 开启时生效，独立于主动发言').volatile(),
  wakeWord: z.string().default(DEFAULT_CONFIG.wakeWord)
    .description('语音唤醒词（逗号分隔多个，默认「小鲸鱼,小金鱼,小京鱼」以容忍同音识别；留空=不启用唤醒词，任何语音直接当提问）。叫醒后可以连续对话，说「关闭/退下/闭嘴」等退出词后重新待机').volatile(),
  voiceMinVoicedMs: z.number().default(DEFAULT_CONFIG.voiceMinVoicedMs)
    .description('送入 ASR 前要求的最短有效发声时长（毫秒，默认 250）：过滤咳嗽/碰撞等短噪声，减少无意义 ASR 调用；0=不限制').volatile(),
  voiceAwakeTimeoutSeconds: z.number().default(DEFAULT_CONFIG.voiceAwakeTimeoutSeconds)
    .description('唤醒后连续对话多少秒没有语音就自动回到待机（默认 60 秒；0=不自动休眠）').volatile(),
  watchScenes: z.string().default(DEFAULT_CONFIG.watchScenes)
    .description('陪看场景白名单，逗号分隔：video（视频）、game（游戏）、other（其他）；留空=不陪看任何场景').volatile(),
  watchAllowProcesses: z.string().default(DEFAULT_CONFIG.watchAllowProcesses)
    .description('陪看额外允许的进程白名单，逗号分隔（如 Weixin）；命中后允许观察').volatile(),
  watchAllowTitles: z.string().default(DEFAULT_CONFIG.watchAllowTitles)
    .description('陪看额外允许的窗口标题片段，逗号分隔；命中后允许观察').volatile(),
  voiceDevice: z.string().default(DEFAULT_CONFIG.voiceDevice)
    .description('麦克风设备名（留空自动选）').volatile(),
  companionRoot: z.string().default(DEFAULT_CONFIG.companionRoot)
    .description('陪伴事件记忆目录（留空=~/.dsh/dsh-windows）').volatile(),
  companionWorkspace: z.string().default(DEFAULT_CONFIG.companionWorkspace)
    .description('语音陪伴会话挂载的工作区标题（默认：电脑陪伴）').volatile(),
  screenMaxEdge: z.number().default(DEFAULT_CONFIG.screenMaxEdge)
    .description('快速观察截图的缩放最长边像素（默认 1280，范围 640~1920）').volatile(),
  sceneChangeIntervalSeconds: z.number().default(DEFAULT_CONFIG.sceneChangeIntervalSeconds)
    .description('画面明显变化/疑似切场景时下一次观察的加速间隔（秒，默认 6，范围 5~300；不小于 proactiveIntervalSeconds 时等同关闭加速）').volatile(),
})

/** 合并宿主传入的配置（兼容 volatile 引用、旧配置缺字段和 YAML 字符串值）。 */
export function resolveConfig(input: unknown): Config {
  const merged: Record<string, unknown> = { ...DEFAULT_CONFIG }
  if (input === null || typeof input !== 'object') return merged as unknown as Config
  const source = input as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    let raw = source[key]
    const ref = raw as { get?: () => unknown } | undefined
    if (typeof ref?.get === 'function') raw = ref.get()
    if (raw === undefined || raw === null) continue
    const fallback = (DEFAULT_CONFIG as unknown as Record<string, unknown>)[key]
    if (typeof fallback === 'boolean') {
      if (typeof raw === 'boolean') merged[key] = raw
      else if (raw === 'true') merged[key] = true
      else if (raw === 'false') merged[key] = false
    } else if (typeof fallback === 'number') {
      const value = typeof raw === 'number' ? raw : Number(raw)
      if (Number.isFinite(value)) merged[key] = value
    } else if (typeof fallback === 'string') {
      if (typeof raw === 'string') merged[key] = raw
      else if (typeof raw === 'number' || typeof raw === 'boolean') merged[key] = String(raw)
    }
  }
  return merged as unknown as Config
}

/** 解析逗号/顿号/换行分隔的设置列表（去重、去空）。 */
export function parseSettingList(value: string): string[] {
  return [...new Set(String(value ?? '').split(/[,，、\n]+/).map(item => item.trim()).filter(item => item !== ''))]
}

/** 语音是否命中唤醒词：配置为空表示不要求唤醒词（当前默认行为）；支持配置多个唤醒词。 */
export function matchesWakeWord(transcript: string, setting: string): boolean {
  const words = parseSettingList(setting)
  if (words.length === 0) return true
  const heard = String(transcript ?? '').toLowerCase()
  if (heard.trim() === '') return false
  return words.some(word => heard.includes(word.toLowerCase()))
}
