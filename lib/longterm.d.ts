/** 长期记忆：稳定事实/偏好/本场回放摘要，持久化到本地 JSON；有容量上限、去重、可检索、可删除。 */
export type LongTermKind = 'fact' | 'preference' | 'episode' | 'observation';
export interface LongTermEntry {
    id: string;
    at: number;
    kind: LongTermKind;
    text: string;
    title?: string;
    tags?: string[];
    importance: number;
    source?: string;
    /** 自动捕获的记忆先存本地缓存，等模型在 turn 内通过 companion_memory 同步到 dsh-mnemon。 */
    pending?: boolean;
}
export interface RememberInput {
    text: string;
    kind?: LongTermKind;
    title?: string;
    tags?: string[];
    importance?: number;
    source?: string;
    at?: number;
    maxChars?: number;
    pending?: boolean;
}
export declare class LongTermStore {
    readonly file: string;
    entries: LongTermEntry[];
    private readonly maxEntries;
    constructor(rootOrFile: string, maxEntries?: number);
    loadSync(): void;
    private saveSync;
    count(): number;
    remember(input: RememberInput): LongTermEntry | undefined;
    /** 关键词/时间/重要度综合召回；不依赖 embedding，完全本地。 */
    recall(query: string, options?: {
        limit?: number;
        kinds?: LongTermKind[];
    }): LongTermEntry[];
    list(limit?: number): LongTermEntry[];
    forget(id: string): boolean;
    markSynced(ids: string[]): void;
    pendingEntries(): LongTermEntry[];
    /** 同一视频标题在窗口期内重复“播放结束”时覆盖上一条 episode，避免每次重播都新增一条回忆。 */
    upsertEpisode(input: {
        title: string;
        text: string;
        at?: number;
        maxChars?: number;
        windowMs?: number;
    }): LongTermEntry | undefined;
    format(entries: LongTermEntry[]): string;
}
