/**
 * 轻量 VAD 状态机（无依赖）：输入每帧 RMS，输出语音起止。
 * 只做“有没有人说话”，不负责录音/转写。
 */
export interface VadOptions {
  /** 高于该 RMS 视为语音（16-bit PCM 归一化到 0~1） */
  threshold: number
  /** 连续静音多少毫秒后判定说完 */
  silenceMs: number
}

export interface VadState {
  speaking: boolean
  silenceFor: number
}

export function rms16le(buffer: Buffer): number {
  if (buffer.length < 2) return 0
  let sum = 0
  const samples = Math.floor(buffer.length / 2)
  for (let i = 0; i < samples; i += 1) {
    const value = buffer.readInt16LE(i * 2) / 32768
    sum += value * value
  }
  return Math.sqrt(sum / samples)
}

export function vadStep(state: VadState, level: number, frameMs: number, options: VadOptions): { state: VadState; started: boolean; ended: boolean } {
  const voiced = level >= options.threshold
  if (voiced) {
    return { state: { speaking: true, silenceFor: 0 }, started: !state.speaking, ended: false }
  }
  if (!state.speaking) return { state, started: false, ended: false }
  const silenceFor = state.silenceFor + frameMs
  if (silenceFor >= options.silenceMs) {
    return { state: { speaking: false, silenceFor: 0 }, started: false, ended: true }
  }
  return { state: { speaking: true, silenceFor }, started: false, ended: false }
}
