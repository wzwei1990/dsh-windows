/** 语音唤醒/退出短语的纯函数：便于测试，不依赖麦克风或模型。 */
import { parseSettingList } from './config.js';
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** 去掉转写里的唤醒词及开头标点（用于“小鲸鱼，现在几点” → “现在几点”）。 */
export function stripWakeWords(transcript, wakeSetting) {
    let text = String(transcript ?? '');
    const words = parseSettingList(wakeSetting).sort((a, b) => b.length - a.length);
    for (const word of words) {
        text = text.replace(new RegExp(escapeRegExp(word), 'gi'), ' ');
    }
    return text.replace(/^[\s,，。.!！?？、:~～;；-]+/, '').replace(/\s+/g, ' ').trim();
}
const SLEEP_CORES = new Set([
    '关闭', '关掉', '退下', '闭嘴', '别说了', '不用了', '没事了', '安静',
    '停止', '停下', '停', '拜拜', '再见', '休眠', '退出', '睡吧', '走开', '消失', '不用回答了',
    'stop', 'shutup', 'sleep', 'bye', 'goodbye',
]);
/** 是否是简短的“关闭/退下/闭嘴”类退出指令（避免把“怎么关闭这个窗口”误判为退出）。 */
export function isSleepCommand(transcript, wakeSetting) {
    const stripped = stripWakeWords(transcript, wakeSetting);
    const compact = stripped.replace(/[\s,，。.!！?？、:~～;；]/g, '').toLowerCase();
    if (compact === '' || compact.length > 12)
        return false;
    let core = compact;
    // 去掉常见的礼貌/口语前后缀
    for (const prefix of ['你可以', '可以了', '现在', '好了', '行了', '那', '你', '请', '先', '就']) {
        if (core.startsWith(prefix) && core.length > prefix.length)
            core = core.slice(prefix.length);
    }
    core = core.replace(/(吧|了|啊|啦|呀|嘛|哦|咯)+$/g, '');
    return SLEEP_CORES.has(core);
}
/** 已唤醒状态下，距离上次语音超过 timeoutSeconds 秒则应自动回到待机；0=不自动休眠。 */
export function shouldAutoSleep(now, lastVoiceAt, timeoutSeconds) {
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)
        return false;
    if (!Number.isFinite(lastVoiceAt) || lastVoiceAt <= 0)
        return false;
    return now - lastVoiceAt >= timeoutSeconds * 1000;
}
function normalizeEchoText(text) {
    return String(text ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}
function charBigrams(text) {
    if (text.length < 2)
        return text === '' ? [] : [text];
    const result = [];
    for (let i = 0; i < text.length - 1; i += 1)
        result.push(text.slice(i, i + 2));
    return result;
}
/** 转写是否像最近自己朗读过的话（防止麦克风把扬声器里的 TTS 当成用户语音）。 */
export function isEchoOfOwnVoice(transcript, ownLines) {
    const heard = normalizeEchoText(transcript);
    if (heard === '')
        return false;
    const heardBigrams = new Set(charBigrams(heard));
    for (const line of ownLines) {
        const own = normalizeEchoText(line);
        if (own.length < 2)
            continue;
        // 整句包含（ASR 确切转写）或长句高度相似（ASR 有少量错字）
        if (heard.includes(own) || own.includes(heard))
            return true;
        if (own.length < 4 || heard.length < 4)
            continue;
        const ownBigrams = new Set(charBigrams(own));
        let overlap = 0;
        for (const gram of heardBigrams)
            if (ownBigrams.has(gram))
                overlap += 1;
        const dice = (2 * overlap) / (heardBigrams.size + ownBigrams.size);
        if (dice >= 0.55)
            return true;
    }
    return false;
}
