/**
 * 实验性 CUA 窗口截图通道：
 * 直接以隐藏陪伴 Agent 的身份调用 cua_run_code（固定程序，不经 LLM 决策），
 * 用 CUA 的窗口级 getScreenshot 截当前前台窗口（被其他窗口部分遮挡也能截窗口本身）。
 * 失败/未授权/超时由调用方回退到整屏截图。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CompanionHandle } from './companion.js';
import { type ScreenContext } from './screen.js';
import { type TargetWindowInfo } from './wininfo.js';
export interface CuaShotMeta {
    ok: boolean;
    error?: string;
    path?: string;
    width?: number;
    height?: number;
    title?: string;
    appName?: string;
}
/** 解析 cua_run_code 输出文本里的标记 JSON（也兼容 inspect 前后带其它文字）。 */
export declare function parseCuaShotOutput(text: string): CuaShotMeta;
export declare function buildCuaCaptureProgram(info: TargetWindowInfo): string;
/** 从 tools.execute 批量结果里收集 cua_run_code 的程序输出（优先 value.logs，其次 content 文本块）。 */
export declare function collectCuaOutputText(batch: unknown): string;
export interface CuaCaptureOptions {
    /** 测试注入用；缺省取当前前台窗口 */
    info?: TargetWindowInfo;
    timeoutMs?: number;
    /** 交付给多模态模型前的最长边（降采样，减小上传体积与模型延迟） */
    maxEdge?: number;
}
/** 用隐藏陪伴 Agent 的 CUA 能力截当前前台窗口，写入 destPath 并返回统一 ScreenContext。 */
export declare function captureWindowViaCua(ctx: Context, handle: CompanionHandle, destPath: string, options?: CuaCaptureOptions): Promise<ScreenContext>;
