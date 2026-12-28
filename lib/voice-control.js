/** 语音唤醒/退出短语的纯函数：便于测试，不依赖麦克风或模型。 */
import { parseSettingList } from './config.js';
import { pinyin } from 'pinyin-pro';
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
/** 取唤醒词之后的指令正文：朗读中插话时，唤醒词之前可能混入上一句 TTS 的回声残片，不能带进新问题。 */
export function instructionAfterWakeWord(transcript, wakeSetting) {
    const text = String(transcript ?? '');
    const words = parseSettingList(wakeSetting).sort((a, b) => b.length - a.length);
    const lower = text.toLowerCase();
    let first = -1;
    for (const word of words) {
        const at = lower.indexOf(word.toLowerCase());
        if (at >= 0 && (first < 0 || at < first))
            first = at;
    }
    if (first < 0)
        return stripWakeWords(text, wakeSetting);
    const matched = words.find(word => lower.indexOf(word.toLowerCase()) === first) ?? words[0] ?? '';
    return stripWakeWords(text.slice(first + matched.length), wakeSetting);
}
export const SLEEP_CORES = new Set([
    '关闭', '关掉', '退下', '闭嘴', '别说了', '不用了', '没事了', '安静',
    '停止', '停下', '停', '停一下', '停一停', '先停', '先停一下', '先别说了', '不用说了', '打断', '打断一下',
    '拜拜', '再见', '休眠', '退出', '睡吧', '走开', '消失', '不用回答了',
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
    // “别说了 / 先别说了 / 不用说了”里的“了”是词的一部分，先按原样匹配，再尝试去掉句末语气词。
    if (SLEEP_CORES.has(core))
        return true;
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
/**
 * 从（即使被截断的）JSON 文本里取出某个字符串字段。
 * 快速直答模型偶尔会在 maxTokens 截断处吐出半个 JSON；只靠 JSON.parse 会把原始 JSON 当台词朗读。
 */
export function extractJsonStringField(raw, field) {
    const text = String(raw ?? '');
    const match = new RegExp(`"${field}"\\s*:\\s*"`).exec(text);
    if (match === null)
        return undefined;
    let index = match.index + match[0].length;
    let output = '';
    while (index < text.length) {
        const ch = text[index];
        if (ch === '"')
            return output.trim();
        if (ch !== '\\') {
            output += ch;
            index += 1;
            continue;
        }
        const next = text[index + 1];
        if (next === undefined)
            break;
        if (next === 'u') {
            const hex = text.slice(index + 2, index + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                output += String.fromCharCode(parseInt(hex, 16));
                index += 6;
                continue;
            }
        }
        if (next === 'n')
            output += '\n';
        else if (next === 'r')
            output += '\r';
        else if (next === 't')
            output += '\t';
        else if (next === 'b')
            output += '\b';
        else if (next === 'f')
            output += '\f';
        else
            output += next;
        index += 2;
    }
    // 没等到收尾引号：说明模型输出被截断，但已读到的台词仍可用。
    return output.trim() === '' ? undefined : output.trim();
}
/** 不把模型包在 {"answer":...} 里的原始 JSON 当成台词朗读；能解出 answer 就取它。 */
export function normalizeSpokenLine(raw) {
    const text = String(raw ?? '').trim();
    if (text === '')
        return '';
    if (/"answer"\s*:/.test(text)) {
        const answer = extractJsonStringField(text, 'answer');
        if (answer !== undefined)
            return answer;
    }
    return text;
}
export const TTS_TAIL_GUARD_MS = 1500;
/** 真实播放 ended/stopped 之后只留很短的输出管线尾音（不再用 1.5s 估算长尾）。 */
export const REAL_PLAYBACK_TAIL_MS = 250;
/**
 * 按 dsh-tts 的真实播放回执判断「at 这个时刻是否处于朗读/尾音窗口」。
 * - speaking=true：已入队（含合成等待）到真正播完/被停止，整段都算；
 * - speaking=false：以真实的 endedAt 为准，只在结束后保留很短的管线尾音；
 * - 没有回执字段或时间无效：返回 false（调用方回退到估算保护窗）。
 */
export function isPlaybackActiveAt(snapshot, at, tailMs = REAL_PLAYBACK_TAIL_MS) {
    if (snapshot === undefined)
        return false;
    if (snapshot.speaking === true)
        return true;
    const startedAt = snapshot.startedAt;
    const endedAt = snapshot.endedAt;
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt))
        return false;
    if (typeof endedAt !== 'number' || !Number.isFinite(endedAt))
        return false;
    return at >= startedAt - 1_000 && at <= endedAt + Math.max(0, tailMs);
}
/**
 * TTS 朗读期间（含尾音）的麦克风保护窗。
 * 即使 WASAPI AEC3 生效，也挡住朗读期的麦克风片段：AEC 消不干净时残余回声会被 ASR 听成新提问，
 * 再触发朗读，形成自问自答的嵌套循环。宁可让用户等这句话说完，也不让宠物把自己的话当问题。
 */
export function ttsGuardMs(text, durationMs) {
    const chars = Array.from(String(text ?? '').trim()).length;
    const estimate = Math.max(3000, chars * 350);
    const measured = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    return Math.max(estimate, measured) + TTS_TAIL_GUARD_MS;
}
function lcsLength(a, b) {
    const dp = new Uint16Array(b.length + 1);
    for (let i = 1; i <= a.length; i += 1) {
        let diagonal = 0;
        for (let j = 1; j <= b.length; j += 1) {
            const saved = dp[j];
            if (a[i - 1] === b[j - 1])
                dp[j] = diagonal + 1;
            else
                dp[j] = Math.max(dp[j], dp[j - 1]);
            diagonal = saved;
        }
    }
    return dp[b.length];
}
/** 中文转无声调拼音音节，拉丁/数字按连续词整体算一个音节；用于容忍 ASR 同音字与少量错字。 */
function echoSyllables(text) {
    const normalized = normalizeEchoText(text);
    if (normalized === '')
        return [];
    const raw = pinyin(normalized, { toneType: 'none', type: 'array', nonZh: 'consecutive' });
    const out = [];
    for (const piece of raw) {
        if (typeof piece !== 'string' || piece === '')
            continue;
        const value = piece.toLowerCase();
        if (/^[a-z0-9]+$/.test(value)) {
            out.push(value);
            continue;
        }
        // pinyin-pro 对连续非中文可能保留原样（含残留符号），按词拆开。
        for (const word of value.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)) {
            if (word !== '')
                out.push(word);
        }
    }
    return out;
}
/**
 * 参考 dsh-orb（MIT）的文字回声过滤：
 * 只看和这句发声时间窗重叠的最近 TTS 播报句（再向前留 500ms），转成拼音音节求 LCS。
 * LCS 占转写音节数 >= 0.6 判为回声；不足 2 个音节不按回声处理。
 * 如果用户这句带出了播报句里没有的唤醒/插话关键词或退下口令，就不是回声——那是用户在压着播报说话。
 */
export function isEchoOfSpoken(utterance, spoken, window, commands = []) {
    const heard = echoSyllables(utterance);
    if (heard.length < 2)
        return false;
    const overlapping = spoken.filter(line => line.startedAt <= window.to && (line.endedAt ?? Number.POSITIVE_INFINITY) >= window.from - 500);
    if (overlapping.length === 0)
        return false;
    const heardNorm = normalizeEchoText(utterance);
    const hasOwnCommand = commands.some(command => {
        const cmd = normalizeEchoText(command);
        return cmd !== '' && heardNorm.includes(cmd)
            && !overlapping.some(line => normalizeEchoText(line.text).includes(cmd));
    });
    if (hasOwnCommand)
        return false;
    for (const line of overlapping) {
        const own = echoSyllables(line.text);
        if (own.length < 2)
            continue;
        const shared = lcsLength(heard, own);
        if (shared / heard.length >= 0.6)
            return true;
    }
    return false;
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
        // ASR 把长回答听成碎片、还夹了错字时（如 dsh-windows → DSH Window），
        // Dice 会被长句稀释；只要听写里的绝大多数二连字都来自刚说过的内容，也算回声。
        const coverage = overlap / heardBigrams.size;
        if (heardBigrams.size >= 4 && overlap >= 4 && coverage >= 0.5)
            return true;
    }
    return false;
}
