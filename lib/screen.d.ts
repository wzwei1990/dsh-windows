/** 单帧屏幕感知：只截当前主屏一帧和前台窗口信息，不做联系表/连续截图压缩。 */
export interface ScreenContext {
    path: string;
    hash: string;
    width: number;
    height: number;
    title: string;
    process: string;
}
export declare function captureScreenContext(path: string, maxEdge?: number): Promise<ScreenContext>;
