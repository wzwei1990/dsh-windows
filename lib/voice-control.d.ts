/** 去掉转写里的唤醒词及开头标点（用于“小鲸鱼，现在几点” → “现在几点”）。 */
export declare function stripWakeWords(transcript: string, wakeSetting: string): string;
/** 取唤醒词之后的指令正文：朗读中插话时，唤醒词之前可能混入上一句 TTS 的回声残片，不能带进新问题。 */
export declare function instructionAfterWakeWord(transcript: string, wakeSetting: string): string;
export declare const SLEEP_CORES: Set<string>;
/** 是否是简短的“关闭/退下/闭嘴”类退出指令（避免把“怎么关闭这个窗口”误判为退出）。 */
export declare function isSleepCommand(transcript: string, wakeSetting: string): boolean;
/** 已唤醒状态下，距离上次语音超过 timeoutSeconds 秒则应自动回到待机；0=不自动休眠。 */
export declare function shouldAutoSleep(now: number, lastVoiceAt: number, timeoutSeconds: number): boolean;
/**
 * 从（即使被截断的）JSON 文本里取出某个字符串字段。
 * 快速直答模型偶尔会在 maxTokens 截断处吐出半个 JSON；只靠 JSON.parse 会把原始 JSON 当台词朗读。
 */
export declare function extractJsonStringField(raw: string, field: string): string | undefined;
/** 不把模型包在 {"answer":...} 里的原始 JSON 当成台词朗读；能解出 answer 就取它。 */
export declare function normalizeSpokenLine(raw: string): string;
export declare const TTS_TAIL_GUARD_MS = 1500;
/** 真实播放 ended/stopped 之后只留很短的输出管线尾音（不再用 1.5s 估算长尾）。 */
export declare const REAL_PLAYBACK_TAIL_MS = 250;
export interface PlaybackSnapshotLike {
    speaking?: boolean;
    startedAt?: number | null;
    endedAt?: number | null;
    currentSeq?: number | null;
    queuedCount?: number;
}
/**
 * 按 dsh-tts 的真实播放回执判断「at 这个时刻是否处于朗读/尾音窗口」。
 * - speaking=true：已入队（含合成等待）到真正播完/被停止，整段都算；
 * - speaking=false：以真实的 endedAt 为准，只在结束后保留很短的管线尾音；
 * - 没有回执字段或时间无效：返回 false（调用方回退到估算保护窗）。
 */
export declare function isPlaybackActiveAt(snapshot: PlaybackSnapshotLike | undefined, at: number, tailMs?: number): boolean;
/**
 * TTS 朗读期间（含尾音）的麦克风保护窗。
 * 即使 WASAPI AEC3 生效，也挡住朗读期的麦克风片段：AEC 消不干净时残余回声会被 ASR 听成新提问，
 * 再触发朗读，形成自问自答的嵌套循环。宁可让用户等这句话说完，也不让宠物把自己的话当问题。
 */
export declare function ttsGuardMs(text: string, durationMs?: number): number;
export interface SpokenLine {
    readonly text: string;
    readonly startedAt: number;
    /** 还在播时为 undefined */
    endedAt?: number;
}
/**
 * 参考 dsh-orb（MIT）的文字回声过滤：
 * 只看和这句发声时间窗重叠的最近 TTS 播报句（再向前留 500ms），转成拼音音节求 LCS。
 * LCS 占转写音节数 >= 0.6 判为回声；不足 2 个音节不按回声处理。
 * 如果用户这句带出了播报句里没有的唤醒/插话关键词或退下口令，就不是回声——那是用户在压着播报说话。
 */
export declare function isEchoOfSpoken(utterance: string, spoken: readonly SpokenLine[], window: {
    readonly from: number;
    readonly to: number;
}, commands?: readonly string[]): boolean;
/** 转写是否像最近自己朗读过的话（防止麦克风把扬声器里的 TTS 当成用户语音）。 */
export declare function isEchoOfOwnVoice(transcript: string, ownLines: string[]): boolean;
