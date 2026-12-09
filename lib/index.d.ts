import type { Context } from '@deepseek-ai/cordis';
import { Config } from './config.js';
import type { Config as ConfigShape } from './config.js';
export { Config };
export declare const name = "dsh-windows";
export declare const inject: string[];
export declare function apply(ctx: Context, inputConfig: ConfigShape): void;
