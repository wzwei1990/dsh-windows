/**
 * 轻量 VAD 状态机（无依赖）：输入每帧 RMS，输出语音起止。
 * 只做“有没有人说话”，不负责录音/转写。
 */
export interface VadOptions {
    /** 高于该 RMS 视为语音（16-bit PCM 归一化到 0~1） */
    threshold: number;
    /** 连续静音多少毫秒后判定说完 */
    silenceMs: number;
}
export interface VadState {
    speaking: boolean;
    silenceFor: number;
}
export declare function rms16le(buffer: Buffer): number;
export declare function vadStep(state: VadState, level: number, frameMs: number, options: VadOptions): {
    state: VadState;
    started: boolean;
    ended: boolean;
};
