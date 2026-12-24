/** 陪看场景策略：默认只陪看视频与游戏，其它办公/聊天/开发窗口安静待机；可按用户命令动态修改并持久化。 */
export type WatchScene = 'video' | 'game' | 'other';
export type SceneKind = WatchScene | 'unknown';
export interface WatchPolicy {
    scenes: WatchScene[];
    allowProcesses: string[];
    allowTitles: string[];
}
export declare const DEFAULT_WATCH_POLICY: WatchPolicy;
export declare function normalizeWatchPolicy(input: unknown, fallback?: WatchPolicy): WatchPolicy;
export declare function loadWatchPolicySync(file: string): WatchPolicy;
export declare function saveWatchPolicySync(file: string, policy: WatchPolicy): void;
/** 用户白名单：进程名或标题片段命中就允许（可在非 video/game 场景显式放行，如微信）。 */
export declare function isPolicyWhitelisted(policy: WatchPolicy, process: string, title: string): boolean;
export interface PrefilterResult {
    candidate: boolean;
    reason: string;
}
/**
 * 截图前的轻量预筛：媒体播放器/视频站点标题/白名单直接进入观察；明显办公聊天开发窗口直接跳过；
 * 未知进程（可能是游戏）放行给画面模型做 sceneKind 分类，再由策略门决定是否真的记录/发言。
 */
export declare function prefilterWatchCandidate(policy: WatchPolicy, process: string, title: string): PrefilterResult;
export declare function isSceneAllowed(policy: WatchPolicy, scene: SceneKind): boolean;
/** 从设置页的三个逗号分隔字段构造陪看策略（空 scenes = 不陪看任何场景）。 */
export declare function watchPolicyFromSettings(scenes: string, allowProcesses: string, allowTitles: string): WatchPolicy;
