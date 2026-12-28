/**
 * 桌面任务调度层（2026-12-28，参考 550W-MOSS-Live 的 scheduler/driver 思路，不复用其素材与浏览器池）。
 *
 * 语音问答只负责快速直答或派发后台任务；真正需要多步操作电脑的请求进入这里：
 * - 任务持久化（companion-tasks.json）：状态、进度、工具步骤、CUA 证据、结果/错误；
 * - 通过 DSH 官方 sessionController 的 prompt/cancel/wait 语义驱动独立任务会话；
 * - 订阅 session/event 更新步骤与真实 CUA 结果（tool/call、tool/ptc-dispatch、tool/result）；
 * - 同一时刻只执行一个桌面任务（避免多个任务抢鼠标键盘），其余排队；
 * - “退下/安静”只停播报，不取消后台任务；只有明确取消/暂停/改口才动任务；
 * - 取消/改口后等官方 turn/end 再派发下一条，旧轮迟到的正文全部忽略、不污染新任务。
 */
export type TaskStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type TaskStepStatus = 'running' | 'ok' | 'error' | 'cancelled';
export type TaskCancelIntent = 'cancel' | 'pause' | 'revise';
export interface TaskStep {
    id: string;
    name: string;
    kind: 'tool' | 'cua' | 'job' | 'other';
    status: TaskStepStatus;
    startedAt: number;
    finishedAt?: number;
    summary?: string;
    error?: string;
}
export interface CuaEvidence {
    /** 实际进入执行的官方 cua 调用数（含 cua_run_code 内部的 cua 子调用；仅发起不算成功） */
    requested: number;
    succeeded: number;
    failed: number;
    lastCuaAt?: number;
    lastTool?: string;
    lastError?: string;
    /** 至少一次官方 cua 调用真实成功，才为 true */
    hasSuccessfulCua: boolean;
}
export interface CompanionTask {
    id: string;
    title: string;
    prompt: string;
    status: TaskStatus;
    createdAt: number;
    updatedAt: number;
    startedAt?: number;
    endedAt?: number;
    attempts: number;
    requestId?: string;
    sessionId?: string;
    progress: string;
    steps: TaskStep[];
    result?: string;
    error?: string;
    errorCode?: string;
    errorNextStep?: string;
    cua: CuaEvidence;
    note?: string;
    notified?: boolean;
    source: 'voice' | 'tool';
    /** 当前取消/暂停/改口的意图；turn/end 时据此决定下一状态 */
    cancelIntent?: TaskCancelIntent;
    /** 改口时待应用的新要求 */
    pendingRevision?: string;
    /** 已经追加进 prompt 的改口记录（便于 UI/排查） */
    revisions?: string[];
}
export interface TaskStoreFile {
    version: 1;
    tasks: CompanionTask[];
}
export interface TaskErrorInfo {
    code: string;
    nextStep: string;
}
export declare const TASK_SESSION_ID = "windows-companion-tasks";
export declare function emptyCuaEvidence(): CuaEvidence;
export declare function truncateText(value: string, max: number): string;
/** 把 LLM/工具的 content blocks 拼成可读纯文本（跳过 thinking/reasoning）。 */
export declare function textFromContent(content: unknown, max?: number): string;
/** 从事件 data 里提取助手回复正文。兼容当前 data.message.content 与旧测试里的 payload.message.content。 */
export declare function extractAssistantText(data: unknown, max?: number): string;
/** 把工具/权限错误归类并给出下一步（来源：DSH/官方 CUA 的常见错误码）。 */
export declare function classifyTaskError(error: string | undefined, code?: string): TaskErrorInfo;
/** 根据任务提示词生成短标题。 */
export declare function makeTaskTitle(prompt: string, fallback?: string): string;
/** 从事件里挑出用于步骤摘要的参数文本（去掉换行，限长）。 */
export declare function summarizeToolArgs(name: string, args: unknown): string;
export declare function describeTool(name: string): string;
/** 任务持久化：`<companionRoot>/companion-tasks.json`。 */
export declare class TaskStore {
    private readonly file;
    private readonly now;
    private tasks;
    private loaded;
    constructor(file: string, now?: () => number);
    get path(): string;
    loadSync(): void;
    ensureLoaded(): void;
    list(): CompanionTask[];
    /** 返回内部可变对象（TaskRunner 自己持有引用；谨慎外部修改）。 */
    getMutable(id: string): CompanionTask | undefined;
    get(id: string): CompanionTask | undefined;
    add(task: CompanionTask): void;
    saveSync(): void;
}
export interface SessionControllerLike {
    create?(request: {
        sessionId?: string;
        cwd?: string;
        agentPreset?: string;
    }): Promise<unknown> | unknown;
    prompt?(request: Record<string, unknown>, signal?: AbortSignal): Promise<{
        accepted?: boolean;
    } | unknown>;
    cancel?(request: {
        sessionId: string;
    }): {
        accepted?: boolean;
    } | unknown;
    wait?(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
    state?(request: {
        sessionId: string;
    }, signal?: AbortSignal): Promise<unknown>;
}
export interface TaskRunnerOptions {
    store: TaskStore;
    controller: () => SessionControllerLike | undefined;
    sessionId?: string;
    /** 首次派发前确保任务会话存在（冷启动 create）；已有持久会话时自己应跳过 create。 */
    ensureSession?: (controller: SessionControllerLike, sessionId: string) => Promise<void>;
    /** 任务完成/失败通知（由上层转成 TTS/companion_emit）；取消/暂停不通知。 */
    notify?: (task: CompanionTask, outcome: 'completed' | 'failed') => void | Promise<void>;
    log?: (message: string) => void;
    now?: () => number;
    createId?: () => string;
    createRequestId?: () => string;
    /** 取消/暂停/改口等待官方 turn/end 的最长时间（毫秒，默认 3000） */
    cancelWaitMs?: number;
}
export interface TaskActionResult {
    ok: boolean;
    message: string;
    task?: CompanionTask;
}
export interface ActiveTaskState {
    taskId: string;
    requestId: string;
    cancelIntent?: TaskCancelIntent;
    pendingRevision?: string;
    done: Promise<void>;
    resolveDone: () => void;
    watchStarted?: boolean;
    watchAbort?: AbortController;
}
export declare class TaskRunner {
    private readonly options;
    private readonly store;
    private readonly sessionId;
    private readonly now;
    private readonly createId;
    private readonly createRequestId;
    private readonly cancelWaitMs;
    private active;
    private disposed;
    constructor(options: TaskRunnerOptions);
    /** 插件启动时调用：补启持久化里遗留的 queued 任务。 */
    resumeQueue(): void;
    dispose(): void;
    get activeTaskId(): string | null;
    /** 派发一个新任务（排队，异步执行）。 */
    enqueue(input: {
        prompt: string;
        title?: string;
        source?: 'voice' | 'tool';
        sessionId?: string;
    }): CompanionTask;
    /** 选择当前要操作的任务：指定 id 优先，否则取活动任务，否则取最近一个未完成任务。 */
    private pickTarget;
    private waitForIdle;
    cancelTask(id?: string): Promise<TaskActionResult>;
    pauseTask(id?: string): Promise<TaskActionResult>;
    reviseTask(id: string | undefined, instruction: string): Promise<TaskActionResult>;
    resumeTask(id?: string): Promise<TaskActionResult>;
    retryTask(id?: string): Promise<TaskActionResult>;
    /** 插件卸载时取消官方活动回合（不等待回执）。 */
    cancelForShutdown(): void;
    private requestCancel;
    private pump;
    private startTask;
    /** 由插件全局 session/event 监听转发进来。 */
    handleSessionEvent(sessionId: string, event: unknown): void;
    private addStep;
    /**
     * 用官方 sessionController.wait 被动观察等待输入（审批/提问）状态；
     * 只在收到官方 turn/start 后启动，避免在 prompt 进入 inbox 前把初始 idle 误判为完成。
     * 完成仍以官方 turn/end 事件为准；该观察只更新进度/等待态。
     */
    private startWatcher;
    private finalize;
    /** 给语音快速模型/状态接口用的精简任务摘要。 */
    summary(): {
        active: {
            id: string;
            title: string;
            status: TaskStatus;
            progress: string;
        } | null;
        counts: Record<TaskStatus, number>;
        tasks: Array<{
            id: string;
            title: string;
            status: TaskStatus;
            progress: string;
            result?: string;
            error?: string;
            note?: string;
            created_at: number;
            updated_at: number;
        }>;
    };
}
export declare function appendRevision(prompt: string, revision: string): string;
