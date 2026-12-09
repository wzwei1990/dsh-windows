export interface WindowInfo {
    id: number;
    hwnd: number;
    process: string;
    title: string;
    width: number;
    height: number;
}
export declare function listWindows(): Promise<WindowInfo[]>;
export declare function activeWindow(): Promise<WindowInfo | undefined>;
export interface CaptureResult {
    path: string;
    hash: string;
    width: number;
    height: number;
    window: WindowInfo;
}
/** 截指定 HWND 窗口；最小化/尺寸为 0 时抛错。 */
export declare function captureWindow(win: WindowInfo, path: string): Promise<CaptureResult>;
export declare function screenshot(path: string): Promise<string>;
/** 只读窗口 UIA 控件树：返回“控件类型 | 文本”，最多 limit 条。 */
export declare function readWindowText(win: WindowInfo, limit?: number): Promise<string[]>;
export type SheetLayout = 1 | 2 | 4 | 6 | 9;
/** 把截图拼成联系表；布局 1/2/4/6/9，按格数自动补重复帧。 */
export declare function contactSheet(paths: string[], out: string, layout?: SheetLayout, labels?: string[]): Promise<string>;
