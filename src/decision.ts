/** 主动发言与语音触发的闸门：纯函数判断，不碰屏幕/模型/语音。 */

export interface ProactiveDecisionConfig {
  proactiveEnabled: boolean
  minSpeakScore?: number
  minSpeakIntervalSeconds: number
  maxSpeaksPerHour: number
  quietHours: string
  allowProcesses: string
  blockedProcesses: string
}

export interface DecisionState {
  lastSpokeAt: number
  lastAttemptAt?: number
  speakTimes: number[]
  attempts?: number[]
}

export interface Decision {
  allowed?: boolean
  speak?: boolean
  reason: string
}

function normalizeProcess(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.exe$/i, '')
}

export function parseProcessList(raw: string): string[] {
  return raw
    .split(/[,，;\s]+/)
    .map(normalizeProcess)
    .filter(item => item !== '')
}

export function processAllowed(processName: string, allowRaw: string, blockRaw: string): boolean {
  const name = normalizeProcess(processName)
  if (name === '') return true
  const blocked = parseProcessList(blockRaw)
  if (blocked.includes(name)) return false
  const allowed = parseProcessList(allowRaw)
  if (allowed.length === 0) return true
  return allowed.includes(name)
}

/** 当前时间是否落在任一静默区间内（支持跨零点）。 */
export function quietNow(raw: string, now = new Date()): boolean {
  const minute = now.getHours() * 60 + now.getMinutes()
  for (const part of raw.split(/[,，]/)) {
    const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part.trim())
    if (match === null) continue
    const start = Number(match[1]) * 60 + Number(match[2])
    const end = Number(match[3]) * 60 + Number(match[4])
    if (start <= end ? minute >= start && minute < end : minute >= start || minute < end) return true
  }
  return false
}

/**
 * 主动发言触发闸门。真正“要不要开口”由隐藏 companion 会话调用 CUA 看屏幕后自行决定；
 * 这里只决定“允不允许唤醒它去检查一次”，避免无节制启动模型 turn。
 */
export function canTriggerProactive(
  state: DecisionState,
  config: ProactiveDecisionConfig,
  now = Date.now(),
  processName = '',
): { allowed: boolean; reason: string } {
  if (!config.proactiveEnabled) return { allowed: false, reason: 'proactive-off' }
  if (quietNow(config.quietHours, new Date(now))) return { allowed: false, reason: 'quiet-hours' }
  if (!processAllowed(processName, config.allowProcesses, config.blockedProcesses)) {
    return { allowed: false, reason: 'process-blocked' }
  }
  const intervalMs = Math.max(10, config.minSpeakIntervalSeconds) * 1000
  if (state.lastAttemptAt !== undefined && state.lastAttemptAt > 0 && now - state.lastAttemptAt < intervalMs) {
    return { allowed: false, reason: 'interval' }
  }
  if (state.lastSpokeAt > 0 && now - state.lastSpokeAt < intervalMs) {
    return { allowed: false, reason: 'cooldown' }
  }
  const hourAgo = now - 60 * 60 * 1000
  const attempts = (state.attempts ?? state.speakTimes).filter(at => at > hourAgo).length
  if (attempts >= Math.max(1, config.maxSpeaksPerHour)) return { allowed: false, reason: 'hourly-limit' }
  return { allowed: true, reason: 'ok' }
}

/** 兼容旧调用名。 */
export function decideProactive(
  observation: { speakScore: number; line: string },
  state: DecisionState,
  config: ProactiveDecisionConfig,
  now = Date.now(),
): Decision {
  if (!config.proactiveEnabled) return { speak: false, reason: 'proactive-off' }
  const gate = canTriggerProactive(state, config, now)
  if (!gate.allowed) return { speak: false, reason: gate.reason }
  if (observation.line.trim() === '') return { speak: false, reason: 'empty-line' }
  if (!Number.isFinite(observation.speakScore)) return { speak: false, reason: 'invalid-score' }
  if (observation.speakScore < (config.minSpeakScore ?? 70)) return { speak: false, reason: 'score-too-low' }
  return { speak: true, reason: 'ok' }
}
