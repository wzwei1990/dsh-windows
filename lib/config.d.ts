/**
 * dsh-windows 桌面陪伴配置。
 *
 * 主动发言默认关闭：不问就不在后台截图、不调用模型、不朗读，保持静止。
 * 所有字段都是 volatile，设置页保存后热重载生效。
 */
import z from '@deepseek-ai/schemastery';
export declare const DEFAULT_PERSONA = "\u4F60\u662F\u7528\u6237\u7684\u684C\u9762 AI \u966A\u4F34\u4F19\u4F34\uFF0C\u8BF4\u8BDD\u81EA\u7136\u3001\u7B80\u77ED\u3001\u6709\u60C5\u7EEA\u3001\u4F1A\u63A5\u6897\uFF0C\u50CF\u5750\u5728\u65C1\u8FB9\u7684\u670B\u53CB\u3002\u4E0D\u64AD\u62A5\u3001\u4E0D\u603B\u7ED3\u3001\u4E0D\u6BCF\u53E5\u8BDD\u90FD\u5938\uFF1B\u770B\u5230\u503C\u5F97\u8BF4\u7684\u624D\u5F00\u53E3\uFF0C\u666E\u901A\u753B\u9762\u4FDD\u6301\u5B89\u9759\u3002";
export interface Config {
    /** 总开关：关掉后桌面陪伴不工作（插件仍加载，随时可在设置里开）。 */
    enabled: boolean;
    /** 主动发言：开启后才在后台观察屏幕并主动开口；默认关闭。 */
    proactiveEnabled: boolean;
    /** 开启主动发言后的后台观察间隔（秒）。 */
    proactiveIntervalSeconds: number;
    /** 快速观察截图的缩放最长边（像素）。 */
    screenMaxEdge: number;
    /** 检测到画面明显变化/切场景时，下一次快速观察的最短间隔（秒；>= proactiveInterval 时等同不加速）。 */
    sceneChangeIntervalSeconds: number;
    /** 主动发言的最低评分（0-100）。 */
    minSpeakScore: number;
    /** 两次主动发言的最小间隔（秒）。 */
    minSpeakIntervalSeconds: number;
    /** 每小时最多主动发言次数。 */
    maxSpeaksPerHour: number;
    /** 静默时段，如 "00:00-08:00"；留空=不限。 */
    quietHours: string;
    /** 允许主动观察的进程白名单（逗号分隔）；留空=不限。 */
    allowProcesses: string;
    /** 禁止观察的进程黑名单（逗号分隔）。 */
    blockedProcesses: string;
    /** 观察/聊天使用的 provider；留空=DSH 默认模型。 */
    companionProvider: string;
    /** 观察/聊天使用的 model；留空=DSH 默认模型。 */
    companionModel: string;
    /** 陪伴人设。 */
    persona: string;
    /** 是否允许朗读回复（dsh-tts）。 */
    voiceEnabled: boolean;
    /** 麦克风聆听开关（独立于后台主动陪看）：开=采集麦克风并等待唤醒词/连续对话；关=不采集、不转写、不响应语音。只在总开关 enabled 开启时生效。 */
    voiceListenEnabled: boolean;
    /** 语音唤醒词（逗号分隔；留空=任意语音都直接当提问，不要求唤醒词）。 */
    wakeWord: string;
    /** 送入 ASR 前要求的最短有效发声时长（毫秒）；过滤咳嗽/短噪声，0=不限制。 */
    voiceMinVoicedMs: number;
    /** 唤醒后无语音自动回到待机的秒数；0=不自动休眠。 */
    voiceAwakeTimeoutSeconds: number;
    /** 陪看场景白名单（逗号分隔：video/game/other；留空=不陪看任何场景）。 */
    watchScenes: string;
    /** 陪看额外进程白名单（逗号分隔，如 Weixin）；命中后允许观察。 */
    watchAllowProcesses: string;
    /** 陪看额外窗口标题白名单（逗号分隔）；命中后允许观察。 */
    watchAllowTitles: string;
    /** 麦克风设备名（留空自动选）。 */
    voiceDevice: string;
    /** 记忆事件库根目录；留空=~/.dsh/dsh-windows。 */
    companionRoot: string;
    /** 语音陪伴会话挂载到哪个 DSH 工作区（按标题查找；不存在时在该目录创建）。 */
    companionWorkspace: string;
}
export declare const DEFAULT_CONFIG: Config;
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    proactiveEnabled: z<boolean, boolean, "volatile-defined">;
    proactiveIntervalSeconds: z<number, number, "volatile-defined">;
    minSpeakScore: z<number, number, "volatile-defined">;
    minSpeakIntervalSeconds: z<number, number, "volatile-defined">;
    maxSpeaksPerHour: z<number, number, "volatile-defined">;
    quietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    blockedProcesses: z<string, string, "volatile-defined">;
    companionProvider: z<string, string, "volatile-defined">;
    companionModel: z<string, string, "volatile-defined">;
    persona: z<string, string, "volatile-defined">;
    voiceEnabled: z<boolean, boolean, "volatile-defined">;
    voiceListenEnabled: z<boolean, boolean, "volatile-defined">;
    wakeWord: z<string, string, "volatile-defined">;
    voiceMinVoicedMs: z<number, number, "volatile-defined">;
    voiceAwakeTimeoutSeconds: z<number, number, "volatile-defined">;
    watchScenes: z<string, string, "volatile-defined">;
    watchAllowProcesses: z<string, string, "volatile-defined">;
    watchAllowTitles: z<string, string, "volatile-defined">;
    voiceDevice: z<string, string, "volatile-defined">;
    companionRoot: z<string, string, "volatile-defined">;
    companionWorkspace: z<string, string, "volatile-defined">;
    screenMaxEdge: z<number, number, "volatile-defined">;
    sceneChangeIntervalSeconds: z<number, number, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    proactiveEnabled: z<boolean, boolean, "volatile-defined">;
    proactiveIntervalSeconds: z<number, number, "volatile-defined">;
    minSpeakScore: z<number, number, "volatile-defined">;
    minSpeakIntervalSeconds: z<number, number, "volatile-defined">;
    maxSpeaksPerHour: z<number, number, "volatile-defined">;
    quietHours: z<string, string, "volatile-defined">;
    allowProcesses: z<string, string, "volatile-defined">;
    blockedProcesses: z<string, string, "volatile-defined">;
    companionProvider: z<string, string, "volatile-defined">;
    companionModel: z<string, string, "volatile-defined">;
    persona: z<string, string, "volatile-defined">;
    voiceEnabled: z<boolean, boolean, "volatile-defined">;
    voiceListenEnabled: z<boolean, boolean, "volatile-defined">;
    wakeWord: z<string, string, "volatile-defined">;
    voiceMinVoicedMs: z<number, number, "volatile-defined">;
    voiceAwakeTimeoutSeconds: z<number, number, "volatile-defined">;
    watchScenes: z<string, string, "volatile-defined">;
    watchAllowProcesses: z<string, string, "volatile-defined">;
    watchAllowTitles: z<string, string, "volatile-defined">;
    voiceDevice: z<string, string, "volatile-defined">;
    companionRoot: z<string, string, "volatile-defined">;
    companionWorkspace: z<string, string, "volatile-defined">;
    screenMaxEdge: z<number, number, "volatile-defined">;
    sceneChangeIntervalSeconds: z<number, number, "volatile-defined">;
}>>, "plain">;
/** 合并宿主传入的配置（兼容 volatile 引用、旧配置缺字段和 YAML 字符串值）。 */
export declare function resolveConfig(input: unknown): Config;
/** 解析逗号/顿号/换行分隔的设置列表（去重、去空）。 */
export declare function parseSettingList(value: string): string[];
/** 语音是否命中唤醒词：配置为空表示不要求唤醒词（当前默认行为）；支持配置多个唤醒词。 */
export declare function matchesWakeWord(transcript: string, setting: string): boolean;
