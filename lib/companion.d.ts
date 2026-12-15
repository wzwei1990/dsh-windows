/**
 * 陪伴大脑：单帧屏幕 → 多模态模型 → 结构化观察/台词。
 *
 * 不创建隐藏会话、不调用 mnemon；事件记忆由 memory.ts 落在本地 JSONL。
 * 模型走 DSH 的 llm 服务（provider/model 可由配置覆盖，缺省跟随 DSH 默认模型）。
 */
import type { ScreenContext } from './screen.js';
export interface CompanionModelConfig {
    provider: string;
    model: string;
    persona: string;
}
export interface CompanionObservation {
    at: number;
    hash: string;
    window: {
        title: string;
        process: string;
    };
    scene: string;
    activity: string;
    notable: string;
    speakScore: number;
    line: string;
    mood: string;
    memory: string;
}
interface StreamChunkLike {
    type?: string;
    text?: string;
    block?: {
        type?: string;
        text?: string;
    };
    reason?: {
        kind?: string;
        failure?: {
            message?: string;
            code?: string;
        };
    };
}
interface AttachmentServiceLike {
    saveImage?(input: {
        data: Uint8Array;
        mediaType: string;
        name?: string;
    }): Promise<unknown>;
}
interface DefaultModelLike {
    currentSelection?(): {
        provider?: string;
        model?: string;
        reasoningEffort?: string;
    } | undefined;
}
interface LlmServiceLike {
    stream?(options: unknown): AsyncIterable<StreamChunkLike>;
}
export interface CompanionHostLike {
    attachments?: AttachmentServiceLike;
    agentDefaultModel?: DefaultModelLike;
    llm?: LlmServiceLike;
}
interface TtsServiceLike {
    speak?(text: string, options?: {
        source?: string;
        rate?: number;
        volume?: number;
    }): Promise<unknown>;
}
export declare function buildSystemPrompt(persona: string): string;
export declare function buildUserPrompt(options: {
    question?: string;
    window: {
        title: string;
        process: string;
    };
    recentSummary?: string;
    now?: Date;
}): string;
export declare function parseObservation(raw: string, options?: {
    questionMode?: boolean;
    hash?: string;
    window?: {
        title: string;
        process: string;
    };
    at?: number;
}): CompanionObservation;
export declare function resolveModelSelection(config: Pick<CompanionModelConfig, 'provider' | 'model'>, host: Pick<CompanionHostLike, 'agentDefaultModel'>): {
    provider: string;
    model: string;
};
export declare function analyzeScreen(host: CompanionHostLike, config: CompanionModelConfig, screen: ScreenContext, options?: {
    question?: string;
    recentSummary?: string;
    signal?: AbortSignal;
    now?: Date;
}): Promise<CompanionObservation>;
export declare function resolveTts(host: unknown): TtsServiceLike | undefined;
export declare function speakText(host: unknown, text: string): Promise<{
    ok: boolean;
    message: string;
}>;
export {};
