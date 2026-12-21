/** 修复旧版直调 CUA 时留下的「turn 外 PTC 派发日志」导致的会话损坏；只删除尾部无效的 tool/ptc-dispatch* 事件。 */
/** 逐帧解码 zstd JSONL（DSH 持久化是多帧格式，Node 的 zstdDecompressSync 默认只解第一帧）。 */
export declare function decodeZstdFrames(bytes: Buffer): Buffer;
export declare function decodeZstdFramesList(bytes: Buffer): Buffer[];
export interface LogCleanupResult {
    changed: boolean;
    text: string;
    removed: number;
    reason?: string;
}
/**
 * 只清理「最后一个合法事件之后、全部是 turn 外 tool/ptc-dispatch*」的损坏尾巴；
 * 如果坏事件后面夹杂其它事件，不擅自删改，交给上层报错/人工处理。
 */
export declare function cleanupCorruptPtcTail(text: string): LogCleanupResult;
export interface RepairResult {
    repaired: boolean;
    file?: string;
    removed?: number;
    backupPath?: string;
    reason?: string;
}
export declare function repairCompanionSessionFileSync(file: string): RepairResult;
export interface NoticeTrimResult {
    trimmed: boolean;
    removed: number;
    kept: number;
    archivePath?: string;
    reason?: string;
}
/**
 * 「电脑陪伴」会话的 notice 保留上限：只保留最近 maxNotices 条 dsh-windows-companion notice，
 * 更早的从会话日志中移除（不进入模型上下文），并在移除前归档到 archivePath（插件本地，不加载给模型）。
 * 同时保持 DSH 的 header 独立帧格式与事件 seq 连续。
 */
export declare function trimCompanionNoticesSync(file: string, maxNotices?: number, archivePath?: string): NoticeTrimResult;
/** 在 ~/.dsh/sessions 中查找指定隐藏会话的最新 v4 zstd 日志。 */
export declare function findCompanionSessionFileSync(root: string, sessionId: string): string | undefined;
