export interface LocalKwsInfo {
    enabled: boolean;
    reason?: string;
    phrases?: string[];
    modelDir?: string;
}
export interface LocalKwsHandle {
    feed: (frameS16: Buffer) => string | null;
    reset: () => void;
    close: () => void;
    info: () => LocalKwsInfo;
}
/** 导出供测试：把唤醒词设置转成 sherpa 关键词行。 */
export declare function keywordLinesFor(phrases: readonly string[], modelDir: string): string[];
/** 创建本地 KWS；不可用时返回 enabled:false 的句柄（调用方据此回退云端 ASR 文本唤醒）。 */
export declare function createLocalKws(options: {
    wakeWords: string;
    score?: number;
    threshold?: number;
    modelDir?: string;
}): LocalKwsHandle;
