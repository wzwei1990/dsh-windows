/**
 * 快速陪看观察层：同步快照（画面帧 + 同一时间截止的滚动声音摘要/能量）→ 多模态快速模型 → 结构化观察/短评。
 *
 * 不走 CUA 工具循环、不创建隐藏会话、不写会话日志；定位类似 Open-LLM-VTuber / AIRI 的实时陪看回路：
 * 感知 → 轻量判断 → 值得才 companion_emit。重型 CUA Agent 只留给语音问答/操作。
 */
import type { ScreenContext } from './screen.js';
import type { SceneKind } from './watch-policy.js';
export interface ObserverModelConfig {
    provider: string;
    model: string;
    persona: string;
}
export interface ObservationResult {
    at: number;
    hash: string;
    width: number;
    height: number;
    process: string;
    title: string;
    scene: string;
    activity: string;
    notable: string;
    speakScore: number;
    line: string;
    mood: string;
    playbackState: PlaybackState;
    sceneKind: SceneKind;
    memory: string;
    audioText: string;
    audioEnergy: string;
}
export type PlaybackState = 'playing' | 'paused' | 'ended' | 'unknown';
export declare function asPlaybackState(value: unknown): PlaybackState;
export declare function asSceneKind(value: unknown): SceneKind;
export declare function inferSceneKindFromText(input: {
    scene?: string;
    activity?: string;
    notable?: string;
    process?: string;
    title?: string;
    playbackState?: PlaybackState;
}): SceneKind;
/** 模型没给播放状态时的兜底：结合画面描述识别“播完回到片头/结束画面”。 */
export declare function inferPlaybackStateFromText(input: {
    scene?: string;
    activity?: string;
    notable?: string;
}): PlaybackState;
export interface ObserverHostLike {
    llm?: {
        stream?(options: unknown): AsyncIterable<StreamChunkLike>;
    };
    attachments?: {
        saveImage?(input: {
            data: Uint8Array;
            mediaType: string;
            name?: string;
        }): Promise<unknown>;
    };
    agentDefaultModel?: {
        currentSelection?(): {
            provider?: string;
            model?: string;
            reasoningEffort?: string;
        } | undefined;
    };
}
export interface VoiceAnswerResult {
    at: number;
    answer: string;
    mood: string;
    delegate: boolean;
    /** 后台任务控制动作（由快速语音模型按用户原话分类；none=不控制任务） */
    taskAction: VoiceTaskAction;
}
export type VoiceTaskAction = 'none' | 'cancel' | 'pause' | 'resume' | 'retry' | 'revise';
export declare function asVoiceTaskAction(value: unknown): VoiceTaskAction;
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
export declare function extractJsonObject(raw: string): Record<string, unknown> | undefined;
export declare function buildObserverSystemPrompt(persona: string): string;
export declare function buildObserverUserPrompt(input: {
    time: Date;
    window: {
        title: string;
        process: string;
    };
    audioText?: string;
    audioEnergy?: string;
    recentSummary?: string;
    longTermMemories?: string;
    anchorTime?: string;
    screenChange?: string;
    recentObservations?: string;
    hasPreviousFrame?: boolean;
}): string;
export declare function parseObservation(raw: string, options?: {
    questionMode?: boolean;
    hash?: string;
    width?: number;
    height?: number;
    window?: {
        title: string;
        process: string;
    };
    at?: number;
    audioText?: string;
    audioEnergy?: string;
}): ObservationResult;
export declare function buildVoiceAnswerSystemPrompt(persona: string): string;
export declare function buildVoiceAnswerUserPrompt(input: {
    question: string;
    time: Date;
    audioText?: string;
    audioEnergy?: string;
    recentSummary?: string;
    latestObservation?: string;
    watchLog?: string;
    longTermMemories?: string;
    tasksSummary?: string;
}): string;
export declare function parseVoiceAnswer(raw: string, now?: number): VoiceAnswerResult;
export declare function resolveModelSelection(config: Pick<ObserverModelConfig, 'provider' | 'model'>, host: Pick<ObserverHostLike, 'agentDefaultModel'>): {
    provider: string;
    model: string;
};
export declare function analyzeObservation(host: ObserverHostLike, config: ObserverModelConfig, screen: ScreenContext, options?: {
    audioText?: string;
    audioEnergy?: string;
    recentSummary?: string;
    longTermMemories?: string;
    anchorTime?: string;
    screenChange?: string;
    recentObservations?: string;
    previousFramePath?: string;
    deleteScreen?: boolean;
    signal?: AbortSignal;
    now?: Date;
}): Promise<ObservationResult>;
/** 语音快速直答：实时截图 + 最近声音上下文 → 快速多模态模型（无 CUA 工具循环）。delegate=true 时调用方再交给重型隐藏会话。 */
export declare function answerVoiceQuestion(host: ObserverHostLike, config: ObserverModelConfig, screen: ScreenContext, options: {
    question: string;
    audioText?: string;
    audioEnergy?: string;
    recentSummary?: string;
    latestObservation?: string;
    watchLog?: string;
    longTermMemories?: string;
    tasksSummary?: string;
    signal?: AbortSignal;
    now?: Date;
}): Promise<VoiceAnswerResult>;
export {};
