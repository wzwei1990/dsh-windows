/**
 * dsh-windows 插件配置（schemastery 校验，全部 volatile，可在 Web 设置页实时改）。
 *
 * 这些字段只描述"允不允许、多久一次、对谁生效"，
 * 具体工具实现（windows_*）仍然各自读自己的默认值；apply 先按只读方式接收本配置。
 */
import z from '@deepseek-ai/schemastery';
export interface Config {
    /** 总开关：关掉后桌面观察 / 陪伴不再工作（插件仍加载，随时可开）。 */
    enabled: boolean;
    /** 陪伴主动观察：允许在频率与静默时段都满足时主动看一眼桌面。 */
    companionEnabled: boolean;
    /** 两次主动观察之间的最小间隔（分钟）。 */
    companionMinMinutes: number;
    /** 每小时最多主动观察几次。 */
    companionMaxPerHour: number;
    /** 静默时段，如 "00:00-08:00"；留空=不限。 */
    companionQuietHours: string;
    /** 窗口进程白名单（逗号分隔）；留空=只读模式，不限制观察。 */
    allowProcesses: string;
    /** 键鼠输入总开关；当前还没有输入工具，先留着。 */
    allowInput: boolean;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    companionEnabled: z<boolean, boolean, "volatile-defined">;
    companionMinMinutes: z<number, number, "volatile-defined">;
    companionMaxPerHour: z<number, number, "volatile-defined">;
    companionQuietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    allowInput: z<boolean, boolean, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    companionEnabled: z<boolean, boolean, "volatile-defined">;
    companionMinMinutes: z<number, number, "volatile-defined">;
    companionMaxPerHour: z<number, number, "volatile-defined">;
    companionQuietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    allowInput: z<boolean, boolean, "volatile-defined">;
}>>, "plain">;
