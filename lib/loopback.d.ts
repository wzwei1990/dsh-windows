/**
 * 独立的系统音频回环通道：用 Windows WASAPI loopback 采集默认播放设备的声音
 * （游戏/视频/系统声音），与麦克风通道完全分开。
 *
 * 本机不依赖 Stereo Mix 或第三方虚拟声卡：首次使用时把内嵌的 C# 助手用系统自带的
 * csc.exe 编译到临时目录并缓存；助手把默认输出设备的声音转成 16k 单声道 s16le PCM
 * 从 stdout 吐出，这里复用 VAD 切成段，再交给 dsh-tts ASR → 隐藏语音陪伴会话。
 */
export interface SystemAudioVadOptions {
    threshold?: number;
    silenceMs?: number;
    maxSegmentMs?: number;
    /** 每个 100ms PCM 帧的音量（0~1），用于同步观察时的声音能量摘要 */
    onLevel?: (level: number, at: number) => void;
    /** 切出一段系统声音 wav 时回调 */
    onSegment: (path: string, ms: number) => void;
    onError?: (message: string) => void;
    log?: (message: string) => void;
}
/** 启动系统音频回环 VAD；返回 stop()。编译/采集失败会走 onError/log，不会抛出未处理异常。 */
export declare function startSystemAudioVad(options: SystemAudioVadOptions): {
    stop: () => void;
};
