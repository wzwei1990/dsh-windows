/** dsh-tts 暴露的服务（只依赖 speak/clear/status）。 */
export interface DshTtsService {
    speak?: (text: string, options?: Record<string, unknown>) => Promise<unknown> | unknown;
    clear?: () => unknown;
    status?: () => unknown;
}
export declare function ttsOf(ctx: {
    get?: (name: string) => unknown;
}): DshTtsService | undefined;
