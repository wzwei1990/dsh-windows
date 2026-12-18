/** 陪伴事件记忆：本地 JSONL 滚动记录，不保存截图，只保存观察摘要和说过的话。 */
export interface MemoryEntry {
    at: number;
    kind: 'voice' | 'system' | 'emit' | 'observe' | 'proactive' | 'text';
    process?: string;
    title?: string;
    scene?: string;
    activity?: string;
    notable?: string;
    line?: string;
    mood?: string;
    speakScore?: number;
    memory?: string;
    transcript?: string;
    spoke?: boolean;
}
export declare class MemoryStore {
    readonly file: string;
    entries: MemoryEntry[];
    private compacting;
    private loading;
    constructor(root: string);
    load(max?: number): Promise<void>;
    recent(limit?: number): MemoryEntry[];
    summary(limit?: number): string;
    append(entry: MemoryEntry): Promise<void>;
    private compactIfNeeded;
}
