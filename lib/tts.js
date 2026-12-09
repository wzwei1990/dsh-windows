export function ttsOf(ctx) {
    try {
        const service = ctx.get?.('dshTts');
        return service !== undefined && typeof service.speak === 'function' ? service : undefined;
    }
    catch {
        return undefined;
    }
}
