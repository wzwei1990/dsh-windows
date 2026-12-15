/** 主动发言决策：只做纯函数判断，方便单测，不直接碰屏幕/模型/语音。 */
function normalizeProcess(raw) {
    return raw.trim().toLowerCase().replace(/\.exe$/i, '');
}
export function parseProcessList(raw) {
    return raw
        .split(/[,，;\s]+/)
        .map(normalizeProcess)
        .filter(item => item !== '');
}
export function processAllowed(processName, allowRaw, blockRaw) {
    const name = normalizeProcess(processName);
    if (name === '')
        return true;
    const blocked = parseProcessList(blockRaw);
    if (blocked.includes(name))
        return false;
    const allowed = parseProcessList(allowRaw);
    if (allowed.length === 0)
        return true;
    return allowed.includes(name);
}
/** 当前时间是否落在任一静默区间内（支持跨零点）。 */
export function quietNow(raw, now = new Date()) {
    const minute = now.getHours() * 60 + now.getMinutes();
    for (const part of raw.split(/[,，]/)) {
        const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part.trim());
        if (match === null)
            continue;
        const start = Number(match[1]) * 60 + Number(match[2]);
        const end = Number(match[3]) * 60 + Number(match[4]);
        if (start <= end ? minute >= start && minute < end : minute >= start || minute < end)
            return true;
    }
    return false;
}
export function decideProactive(observation, state, config, now = Date.now()) {
    if (!config.proactiveEnabled)
        return { speak: false, reason: 'proactive-off' };
    if (quietNow(config.quietHours, new Date(now)))
        return { speak: false, reason: 'quiet-hours' };
    if (observation.line.trim() === '')
        return { speak: false, reason: 'empty-line' };
    if (!Number.isFinite(observation.speakScore))
        return { speak: false, reason: 'invalid-score' };
    if (observation.speakScore < config.minSpeakScore)
        return { speak: false, reason: 'score-too-low' };
    const minIntervalMs = Math.max(10, config.minSpeakIntervalSeconds) * 1000;
    if (state.lastSpokeAt > 0 && now - state.lastSpokeAt < minIntervalMs) {
        return { speak: false, reason: 'cooldown' };
    }
    const hourAgo = now - 60 * 60 * 1000;
    const spokeThisHour = state.speakTimes.filter(at => at > hourAgo).length;
    if (spokeThisHour >= Math.max(1, config.maxSpeaksPerHour)) {
        return { speak: false, reason: 'hourly-limit' };
    }
    return { speak: true, reason: 'ok' };
}
