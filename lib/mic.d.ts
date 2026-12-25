import { type LocalKwsInfo } from './kws.js';
export interface MicVadOptions {
    device?: string;
    threshold?: number;
    silenceMs?: number;
    /** 最短有效发声时长（毫秒）；短噪声不写入/不回调 ASR；默认 250，0=不限制 */
    minVoicedMs?: number;
    /** 检测到开始说话（用于打断正在播放的 TTS） */
    onSpeechStart?: () => void;
    /** 说完一段后回调 wav 路径 */
    onSegment: (path: string, ms: number) => void;
    /** 每帧音频电平（0~1，便于状态诊断，确认麦克风真的有数据） */
    onLevel?: (level: number, at: number) => void;
    /** 采集进程意外退出（调用方可用于更新状态/延迟重试） */
    onExit?: (message: string) => void;
    /** 可选的 Windows WASAPI+WebRTC AEC3 采集程序路径；默认自动找包内 prebuilds */
    captureBinary?: string;
    /** 本地关键词唤醒词（逗号分隔）；非空且模型可用时，待机只把命中唤醒词的语音送 ASR */
    kwsWakeWords?: string;
    /** 本地 KWS 命中唤醒词（在 VAD 切句/ASR 之前） */
    onLocalWake?: (label: string) => void;
    log?: (message: string) => void;
}
export interface MicCaptureInfo {
    backend: 'wasapi-aec3' | 'dshow';
    device: string;
    aec: boolean;
    outputDevice: string | null;
    note?: string;
}
export interface MicVadHandle {
    stop: () => void;
    /** 实际使用的 DirectShow 设备名（空=没找到设备） */
    device: string;
    isRunning: () => boolean;
    captureInfo: () => MicCaptureInfo;
    /** 同步当前是否已唤醒：false=待机（本地 KWS 门控送 ASR），true=连续对话（所有语音送 ASR） */
    setAwake: (awake: boolean) => void;
    /** 本地 KWS 状态（未配置/不可用时为 null 或 enabled:false） */
    kwsInfo: () => LocalKwsInfo | null;
}
/** 解析 ffmpeg `-list_devices true -f dshow -i dummy` 输出里的音频设备名。 */
export declare function parseDshowAudioDevices(output: string): string[];
/** 枚举本机 DirectShow 音频输入设备。Windows 上 ffmpeg dshow 的 `audio=default` 不是有效设备名。 */
export declare function listDshowAudioDevices(): string[];
export declare function resolveAecCaptureBinary(): string | undefined;
/** 持续采麦克风，用 VAD 切出“一句话”的 wav；返回停止函数。
 * Windows 默认优先使用 WASAPI loopback + WebRTC AEC3 原生采集（消除扬声器 TTS 回声），
 * 程序缺失/启动失败时自动回退 ffmpeg DirectShow 采集。 */
export declare function startMicVad(options: MicVadOptions): MicVadHandle;
