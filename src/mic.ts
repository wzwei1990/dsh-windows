import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { rms16le, vadStep, type VadState } from './vad.js'

const SAMPLE_RATE = 16_000
const FRAME_MS = 100
const FRAME_BYTES = (SAMPLE_RATE * FRAME_MS) / 1000 * 2

function wavOf(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

export interface MicVadOptions {
  device?: string
  threshold?: number
  silenceMs?: number
  /** 最短有效发声时长（毫秒）；短噪声不写入/不回调 ASR；默认 250，0=不限制 */
  minVoicedMs?: number
  /** 检测到开始说话（用于打断正在播放的 TTS） */
  onSpeechStart?: () => void
  /** 说完一段后回调 wav 路径 */
  onSegment: (path: string, ms: number) => void
  /** 每帧音频电平（0~1，便于状态诊断，确认麦克风真的有数据） */
  onLevel?: (level: number, at: number) => void
  /** 采集进程意外退出（调用方可用于更新状态/延迟重试） */
  onExit?: (message: string) => void
  log?: (message: string) => void
}

export interface MicVadHandle {
  stop: () => void
  /** 实际使用的 DirectShow 设备名（空=没找到设备） */
  device: string
  isRunning: () => boolean
}

/** 解析 ffmpeg `-list_devices true -f dshow -i dummy` 输出里的音频设备名。 */
export function parseDshowAudioDevices(output: string): string[] {
  const devices: string[] = []
  let inAudio = false
  for (const line of output.split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) { inAudio = true; continue }
    if (/DirectShow video devices/i.test(line)) { inAudio = false; continue }
    if (!inAudio || /Alternative name/i.test(line)) continue
    const match = /"([^"]+)"/.exec(line)
    if (match?.[1] !== undefined && match[1].trim() !== '' && !devices.includes(match[1].trim())) devices.push(match[1].trim())
  }
  return devices
}

/** 枚举本机 DirectShow 音频输入设备。Windows 上 ffmpeg dshow 的 `audio=default` 不是有效设备名。 */
export function listDshowAudioDevices(): string[] {
  try {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8_000,
    })
    const output = String(result.stderr ?? '') + '\n' + String(result.stdout ?? '')
    return parseDshowAudioDevices(output)
  } catch {
    return []
  }
}

/** 持续采麦克风，用 VAD 切出“一句话”的 wav；返回停止函数。 */
export function startMicVad(options: MicVadOptions): MicVadHandle {
  const configured = options.device?.trim() ?? ''
  let device = configured !== '' && configured.toLowerCase() !== 'default' ? configured : ''
  if (device === '') {
    const available = listDshowAudioDevices()
    device = available[0] ?? ''
  }
  if (device === '') {
    const message = '没有找到可用的麦克风设备（ffmpeg DirectShow 未枚举到音频输入）；请在设置页填写 voiceDevice 或检查系统录音权限'
    options.log?.(message)
    return { stop: () => undefined, device: '', isRunning: () => false }
  }
  const args = ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', 'audio=' + device]
  args.push('-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1')
  const child: ChildProcess = spawn('ffmpeg', args, { windowsHide: true })
  let vad: VadState = { speaking: false, silenceFor: 0 }
  let pending = Buffer.alloc(0)
  let speech = Buffer.alloc(0)
  let speechMs = 0
  let voicedMs = 0
  let stopped = false
  let running = true
  let stderrText = ''
  let reportedError = false

  const handleFrame = (frame: Buffer): void => {
    const level = rms16le(frame)
    const threshold = options.threshold ?? 0.015
    const minVoicedMs = Math.max(0, options.minVoicedMs ?? 250)
    try { options.onLevel?.(level, Date.now()) } catch { /* 忽略状态回调异常 */ }
    const result = vadStep(vad, level, FRAME_MS, {
      threshold,
      silenceMs: options.silenceMs ?? 800,
    })
    vad = result.state
    if (result.started) {
      try { options.onSpeechStart?.() } catch { /* 忽略打断回调异常 */ }
      speech = Buffer.from(frame)
      speechMs = FRAME_MS
      voicedMs = level >= threshold ? FRAME_MS : 0
      return
    }
    if (vad.speaking) {
      speech = Buffer.concat([speech, frame])
      speechMs += FRAME_MS
      if (level >= threshold) voicedMs += FRAME_MS
      if (speechMs >= 20_000) {
        speechMs = 0
      }
      return
    }
    if (result.ended && speech.length > 0) {
      const enough = voicedMs >= minVoicedMs
      const path = join(tmpdir(), 'dsh-windows', 'mic-seg-' + Date.now() + '.wav')
      const wav = wavOf(speech)
      speech = Buffer.alloc(0)
      if (enough) {
        void mkdir(dirname(path), { recursive: true })
          .then(() => writeFile(path, wav))
          .then(() => options.onSegment(path, speechMs))
          .catch(() => undefined)
      }
      speechMs = 0
      voicedMs = 0
    }
  }

  child.stdout?.on('data', (chunk: Buffer) => {
    if (stopped) return
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= FRAME_BYTES) {
      handleFrame(pending.subarray(0, FRAME_BYTES))
      pending = pending.subarray(FRAME_BYTES)
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stopped) return
    stderrText = (stderrText + chunk.toString('utf8')).slice(-1200)
  })
  const reportExit = (message: string): void => {
    if (stopped || reportedError) return
    reportedError = true
    running = false
    options.log?.(message)
    try { options.onExit?.(message) } catch { /* 忽略回调异常 */ }
  }
  child.on('error', error => reportExit('麦克风启动失败: ' + error.message))
  child.on('exit', (code, signal) => {
    if (stopped) return
    const detail = stderrText.trim().replace(/\s+/g, ' ').slice(0, 400)
    reportExit('麦克风采集进程退出（code=' + String(code) + (signal === null ? '' : ', signal=' + signal) + '）' + (detail === '' ? '' : ': ' + detail))
  })

  return {
    stop: () => {
      stopped = true
      running = false
      try { child.kill() } catch { /* ignore */ }
    },
    device,
    isRunning: () => running && !stopped,
  }
}
