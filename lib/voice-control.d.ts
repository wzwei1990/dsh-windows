/** 去掉转写里的唤醒词及开头标点（用于“小鲸鱼，现在几点” → “现在几点”）。 */
export declare function stripWakeWords(transcript: string, wakeSetting: string): string;
/** 是否是简短的“关闭/退下/闭嘴”类退出指令（避免把“怎么关闭这个窗口”误判为退出）。 */
export declare function isSleepCommand(transcript: string, wakeSetting: string): boolean;
/** 已唤醒状态下，距离上次语音超过 timeoutSeconds 秒则应自动回到待机；0=不自动休眠。 */
export declare function shouldAutoSleep(now: number, lastVoiceAt: number, timeoutSeconds: number): boolean;
