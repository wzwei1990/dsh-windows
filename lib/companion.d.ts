/**
 * 陪伴编排层：管理隐藏的语音/主动陪伴 DSH 会话。
 *
 * - 文字聊天：留在用户当前 DSH 会话，插件不复制、不改写该会话存储；
 * - 语音/主动陪伴/视频陪看：统一使用持久会话 `windows-companion-voice`（显示名「电脑陪伴」），由 DSH session store 保存；
 *   插件只负责创建/恢复会话、注入 prompt、以 notice 形式追加陪伴记录（语音/陪看/主动发言），
 *   并让它在需要时用 CUA 看屏幕/操作、用 companion_emit 说话。保留 session id 以沿用已授权的 CUA 应用权限。
 * - 同时保留 companionRoot/companion-events.jsonl 的轻量事件记忆给模型回顾。
 */
import type { Context } from '@deepseek-ai/cordis';
export declare const VOICE_SESSION_ID = "windows-companion-voice";
export interface CompanionAgentLike {
    followup(message: unknown): Promise<unknown> | void;
    whenIdle?(): Promise<unknown>;
    status?: 'idle' | 'running';
    cancel?(cause: {
        kind: 'user';
    }): void;
    inbox?: {
        clear?(): void;
    };
    session?: unknown;
}
export interface CompanionHandle {
    agent: CompanionAgentLike;
    sessionId: string;
    cwd: string;
    dispose?: () => Promise<void>;
    workspace?: {
        title: string;
        path: string;
        attached: boolean;
    };
}
export interface CompanionSessionOptions {
    root: string;
    provider?: string;
    model?: string;
    preset?: string;
    workspaceTitle?: string;
    log?: (message: string) => void;
}
export interface TtsServiceLike {
    speak?(text: string, options?: {
        source?: string;
        rate?: number;
        volume?: number;
    }): Promise<unknown>;
    transcribe?(path: string, options?: {
        language?: string;
    }): Promise<{
        text?: string;
        elapsedMs?: number;
        provider?: string;
    }>;
    clear?(): unknown;
}
export declare function companionWorkspace(root: string): string;
export declare function buildVoicePrompt(input: {
    persona: string;
    transcript: string;
    memorySummary?: string;
    audioContext?: string;
    observationSummary?: string;
    watchLog?: string;
    longTermMemories?: string;
}): string;
export declare function buildProactivePrompt(input: {
    persona: string;
    memorySummary?: string;
    audioContext?: string;
}): string;
export declare function buildSystemAudioPrompt(input: {
    persona: string;
    transcript: string;
    memorySummary?: string;
}): string;
/** 创建/恢复隐藏的语音陪伴会话（持久 session id = windows-companion-voice）。 */
export declare function ensureCompanionAgent(ctx: Context, opts: CompanionSessionOptions): Promise<CompanionHandle | undefined>;
/** 给隐藏语音陪伴会话追加一条输入（不进入当前文字会话）。 */
export declare function sendCompanionPrompt(handle: CompanionHandle, prompt: string): Promise<void>;
/**
 * 把一条陪伴记录（语音问答/陪看画面/主动发言/电脑声音）以 notice 上下文消息追加到统一的陪伴会话，
 * 这样「电脑陪伴」会话页面能看到完整时间线；只追加记录，不触发模型回复。
 */
export declare function appendCompanionRecord(handle: CompanionHandle, record: {
    summary: string;
    text: string;
}): boolean;
export declare function resolveTts(host: unknown): TtsServiceLike | undefined;
export declare function speakText(host: unknown, text: string): Promise<{
    ok: boolean;
    message: string;
}>;
export declare function transcribeAudio(host: unknown, path: string): Promise<string>;
export declare function clearTts(host: unknown): void;
