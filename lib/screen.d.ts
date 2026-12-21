/** 快速感知用的只读单帧截屏：只截主屏一帧 + 前台窗口信息，不用于键鼠操作（操作仍走 DSH CUA）。 */
export interface ScreenContext {
    path: string;
    hash: string;
    width: number;
    height: number;
    title: string;
    process: string;
    /** 8x8 灰度缩略网格（0~255），用于快速判断画面变化/场景切换 */
    grid: number[];
}
/** 两次 8x8 灰度网格的平均绝对差（0~1）；越大表示画面变化越大 */
export declare function screenChangeScore(previous: number[], next: number[]): number;
export declare function captureScreenContext(path: string, maxEdge?: number): Promise<ScreenContext>;
/** 从已有图片文件（如 CUA 截图）计算 hash + 8x8 灰度网格，构造统一 ScreenContext。 */
export declare function screenContextFromImage(path: string, width: number, height: number, title: string, process: string, maxEdge?: number): Promise<ScreenContext>;
