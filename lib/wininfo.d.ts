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
/** 判断一个观察窗口是否属于看视频/媒体场景（用于把陪看时间线限定在视频内容，不混入浏览器/开发页面）。 */
export declare function isMediaWindow(process: string, title: string): boolean;
/** 判断一次观察是否真的来自用户指定的陪看窗口（最小化/回退整屏截到其它窗口时不算）。 */
export declare function isTargetWindowMatch(process: string, title: string, target: TargetWindowInfo): boolean;
export declare function cuaAppIdForWindow(process: string, title: string): string | undefined;
/** 按用户命令查询窗口（标题/进程名片段，匹配越精确越靠前；同分时大的窗口优先）。 */
export declare function resolveWindowQuery(query: string, windows: WindowCandidate[]): TargetWindowInfo[];
export interface WindowScan {
    foreground: ActiveWindowInfo;
    windows: WindowCandidate[];
}
/** 一次 PowerShell 扫描：前台窗口 + 所有可见未最小化窗口（用于列出/按命令定位目标窗口）。 */
export declare function scanWindows(): Promise<WindowScan>;
