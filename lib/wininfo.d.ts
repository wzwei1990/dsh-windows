/** 轻量窗口信息查询：前台窗口、可见窗口枚举（用于进程规则与媒体播放器窗口定位），不截屏、不读界面。 */
export interface ActiveWindowInfo {
    title: string;
    process: string;
}
export interface WindowCandidate {
    process: string;
    title: string;
    width: number;
    height: number;
}
export interface TargetWindowInfo extends ActiveWindowInfo {
    cuaAppId?: string;
}
export declare function activeProcessName(): Promise<string>;
export declare function activeWindowInfo(): Promise<ActiveWindowInfo>;
/** 纯函数：优先选最大的可见媒体播放器窗口；没有则回退当前前台窗口。 */
export declare function pickTargetWindow(windows: WindowCandidate[], foreground: ActiveWindowInfo): TargetWindowInfo;
/** 一次 PowerShell 扫描：前台窗口 + 所有可见未最小化窗口（用于优先寻找媒体播放器窗口）。 */
export declare function findObservationTargetWindow(): Promise<TargetWindowInfo>;
