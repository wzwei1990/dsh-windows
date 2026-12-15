/**
 * 配置热读取：DSH 把设置写回 profile 的 cordis.patch.yml 后不会重新 apply 插件，
 * 所以自己盯着该文件里 `- id: dsh-windows` 的 config 块；文件 mtime 变了就重读，
 * 让“启用/主动发言/语音/人设”等开关保存后立即生效，无需重启。
 */
import { type Config } from './config.js';
/** 从 cordis.patch.yml 文本里抽出 dsh-windows 的扁平 config 键值。 */
export declare function parseWindowsBlock(text: string, pluginId?: string): Record<string, string>;
export declare class LiveConfig {
    private current;
    private file;
    private mtime;
    private lastCheck;
    constructor(initial: Config);
    private locate;
    get(): Config;
    private refresh;
}
