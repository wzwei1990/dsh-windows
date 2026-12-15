/** 主动发言与语音触发的闸门：纯函数判断，不碰屏幕/模型/语音。 */
export interface ProactiveDecisionConfig {
    proactiveEnabled: boolean;
    minSpeakScore?: number;
    minSpeakIntervalSeconds: number;
    maxSpeaksPerHour: number;
    quietHours: string;
    allowProcesses: string;
    blockedProcesses: string;
}
export interface DecisionState {
    lastSpokeAt: number;
    lastAttemptAt?: number;
    speakTimes: number[];
    attempts?: number[];
}
export interface Decision {
    allowed?: boolean;
    speak?: boolean;
    reason: string;
}
export declare function parseProcessList(raw: string): string[];
export declare function processAllowed(processName: string, allowRaw: string, blockRaw: string): boolean;
/** 当前时间是否落在任一静默区间内（支持跨零点）。 */
export declare function quietNow(raw: string, now?: Date): boolean;
/**
 * 主动发言触发闸门。真正“要不要开口”由隐藏 companion 会话调用 CUA 看屏幕后自行决定；
 * 这里只决定“允不允许唤醒它去检查一次”，避免无节制启动模型 turn。
 */
export declare function canTriggerProactive(state: DecisionState, config: ProactiveDecisionConfig, now?: number, processName?: string): {
    allowed: boolean;
    reason: string;
};
/** 兼容旧调用名。 */
export declare function decideProactive(observation: {
    speakScore: number;
    line: string;
}, state: DecisionState, config: ProactiveDecisionConfig, now?: number): Decision;
