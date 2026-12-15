/** 主动发言决策：只做纯函数判断，方便单测，不直接碰屏幕/模型/语音。 */
export interface ProactiveDecisionConfig {
    proactiveEnabled: boolean;
    minSpeakScore: number;
    minSpeakIntervalSeconds: number;
    maxSpeaksPerHour: number;
    quietHours: string;
    allowProcesses: string;
    blockedProcesses: string;
}
export interface ProactiveObservation {
    speakScore: number;
    line: string;
}
export interface DecisionState {
    lastSpokeAt: number;
    speakTimes: number[];
}
export interface Decision {
    speak: boolean;
    reason: string;
}
export declare function parseProcessList(raw: string): string[];
export declare function processAllowed(processName: string, allowRaw: string, blockRaw: string): boolean;
/** 当前时间是否落在任一静默区间内（支持跨零点）。 */
export declare function quietNow(raw: string, now?: Date): boolean;
export declare function decideProactive(observation: ProactiveObservation, state: DecisionState, config: ProactiveDecisionConfig, now?: number): Decision;
