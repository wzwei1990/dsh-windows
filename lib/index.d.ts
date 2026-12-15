/**
 * dsh-windows：桌面 AI 陪伴插件（Obeebee 类体验的 MVP 版）。
 *
 * 定位：常驻感知 + 主动发言 + 语音输出 + 记忆；真正的键鼠操作交给 DSH 内置 CUA。
 * 默认主动发言关闭：不问就保持静止，不后台截图、不调用模型、不朗读；
 * 用户/主 Agent 调 companion_look 时才看一帧并回应。
 */
import type { Context } from '@deepseek-ai/cordis';
import { Config, type Config as ConfigShape } from './config.js';
export { Config };
export declare const name = "dsh-windows";
export declare const inject: string[];
export declare function apply(ctx: Context, inputConfig?: ConfigShape): void;
