/** 去掉转写里的唤醒词及开头标点（用于“小鲸鱼，现在几点” → “现在几点”）。 */
export declare function stripWakeWords(transcript: string, wakeSetting: string): string;
/** 是否是简短的“关闭/退下/闭嘴”类退出指令（避免把“怎么关闭这个窗口”误判为退出）。 */
export declare function isSleepCommand(transcript: string, wakeSetting: string): boolean;
