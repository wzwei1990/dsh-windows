import type { Context } from '@deepseek-ai/cordis';
import { Config } from './config.js';
import type { Config as ConfigShape } from './config.js';
export { Config };
export declare const name = "dsh-windows";
export declare const inject: string[];
/**
 * 配置先按只读方式接收：现有 windows_* 工具的行为不变，
 * 后续陪伴调度 / 进程白名单 / 输入注入再逐项消费这些开关。
 */
export declare function apply(ctx: Context, _config: ConfigShape): void;
