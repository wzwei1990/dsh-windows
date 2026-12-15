export interface MicVadOptions {
    device?: string;
    threshold?: number;
    silenceMs?: number;
    /** 检测到开始说话（用于打断正在播放的 TTS） */
    onSpeechStart?: () => void;
    /** 说完一段后回调 wav 路径 */
    onSegment: (path: string, ms: number) => void;
    log?: (message: string) => void;
}
/** 持续采麦克风，用 VAD 切出“一句话”的 wav；返回停止函数。 */
export declare function startMicVad(options: MicVadOptions): {
    stop: () => void;
};
