import type { Context } from '@deepseek-ai/cordis';
export interface CompanionHandle {
    agent: {
        followup(message: unknown): Promise<unknown>;
        whenIdle?(): Promise<unknown>;
        session?: {
            id?: unknown;
        };
    };
    sessionId: string;
    cwd: string;
}
export declare function companionWorkspace(root: string): string;
/** 创建/恢复 dsh-windows 自己的 companion 会话（不走 dsh-napcat）。 */
export declare function ensureCompanionAgent(ctx: Context, opts: {
    root: string;
    provider?: string;
    model?: string;
    preset?: string;
    log?: (message: string) => void;
}): Promise<CompanionHandle | undefined>;
export declare function askCompanion(handle: CompanionHandle, prompt: string, imagePath?: string, ctx?: Context): Promise<void>;
