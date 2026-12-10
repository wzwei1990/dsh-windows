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
    /** 后台观察开关（截图/记录），默认关闭。 */
    observeEnabled: boolean;
    /** 允许主动搭话：后台观察独立运行，此开关只控制是否开口。 */
    companionEnabled: boolean;
    /** 后台观察间隔（秒）。 */
    companionObserveSeconds: number;
    /** companion 工作区根目录；空=~/.dsh/dsh-windows。 */
    companionRoot: string;
    /** companion 会话模型（空=DSH 默认）。 */
    companionProvider: string;
    companionModel: string;
    /** 搭话时是否附当前截图（只当前一帧）。 */
    companionSendImage: boolean;
    /** mnemon 记忆空间 id；空=不启用长期记忆。 */
    companionSpaceId: string;
    /** 麦克风模式：off / vad（连续监听，检测到说话才录）。 */
    micMode: string;
    /** 麦克风设备名；空=自动选。 */
    micDevice: string;
    /** 两次主动搭话之间的最小间隔（分钟）。 */
    companionMinMinutes: number;
    /** 每小时最多主动搭话几次。 */
    companionMaxPerHour: number;
    /** 基础概率：每小时期望搭话次数。 */
    companionRatePerHour: number;
    /** 静默时段，如 "00:00-08:00"；留空=不限。 */
    companionQuietHours: string;
    /** 窗口进程白名单（逗号分隔）；留空=只读模式，不限制观察。 */
    allowProcesses: string;
    /** 键鼠输入总开关；当前还没有输入工具，先留着。 */
    allowInput: boolean;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    observeEnabled: z<boolean, boolean, "volatile-defined">;
    companionEnabled: z<boolean, boolean, "volatile-defined">;
    companionObserveSeconds: z<number, number, "volatile-defined">;
    companionRoot: z<string, string, "volatile-defined">;
    companionProvider: z<string, string, "volatile-defined">;
    companionModel: z<string, string, "volatile-defined">;
    companionSendImage: z<boolean, boolean, "volatile-defined">;
    companionSpaceId: z<string, string, "volatile-defined">;
    micMode: z<"off" | "vad", "off" | "vad", "volatile-defined">;
    micDevice: z<string, string, "volatile-defined">;
    companionMinMinutes: z<number, number, "volatile-defined">;
    companionMaxPerHour: z<number, number, "volatile-defined">;
    companionRatePerHour: z<number, number, "volatile-defined">;
    companionQuietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    allowInput: z<boolean, boolean, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    observeEnabled: z<boolean, boolean, "volatile-defined">;
    companionEnabled: z<boolean, boolean, "volatile-defined">;
    companionObserveSeconds: z<number, number, "volatile-defined">;
    companionRoot: z<string, string, "volatile-defined">;
    companionProvider: z<string, string, "volatile-defined">;
    companionModel: z<string, string, "volatile-defined">;
    companionSendImage: z<boolean, boolean, "volatile-defined">;
    companionSpaceId: z<string, string, "volatile-defined">;
    micMode: z<"off" | "vad", "off" | "vad", "volatile-defined">;
    micDevice: z<string, string, "volatile-defined">;
    companionMinMinutes: z<number, number, "volatile-defined">;
    companionMaxPerHour: z<number, number, "volatile-defined">;
    companionRatePerHour: z<number, number, "volatile-defined">;
    companionQuietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    allowInput: z<boolean, boolean, "volatile-defined">;
}>>, "plain">;
