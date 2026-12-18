/** 陪看会话时间线（内存环形日志）：按时间记录“画面观察 + 电脑声音转写”，用于回答“刚才视频讲了什么”。 */
export interface WatchLogEntry {
    at: number;
    kind: 'observe' | 'audio';
    text: string;
}
export declare class WatchLog {
    entries: WatchLogEntry[];
    private readonly maxEntries;
    private readonly maxChars;
    constructor(maxEntries?: number, maxChars?: number);
    add(kind: WatchLogEntry['kind'], text: string, at?: number): void;
    /** 按时间顺序格式化为带时间戳的文本；只保留末尾 maxChars 的内容。 */
    format(maxChars?: number): string;
    clear(): void;
}
