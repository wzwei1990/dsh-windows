/**
 * 配置热读取：DSH 把设置写回 profile 的 cordis.patch.yml 后不会重新 apply 插件，
 * 所以自己盯着该文件里 `- id: dsh-windows` 的 config 块；文件 mtime 变了就重读，
 * 让“启用/主动发言/语音/人设”等开关保存后立即生效，无需重启。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG, resolveConfig } from './config.js';
const PLUGIN_ID = 'dsh-windows';
function candidateFiles() {
    const files = [];
    const profileDir = process.env.DSH_PROFILE_DIR;
    if (profileDir !== undefined && profileDir !== '') {
        // 活跃 profile 明确时只看它，避免测试或多 profile 时误读别的配置。
        return [join(profileDir, 'cordis.patch.yml')];
    }
    const homes = [
        process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : '',
        join(homedir(), '.dsh'),
    ].filter(home => home !== '');
    for (const home of [...new Set(homes)]) {
        const profiles = join(home, 'profiles');
        if (!existsSync(profiles))
            continue;
        let names = [];
        try {
            names = readdirSync(profiles);
        }
        catch {
            continue;
        }
        for (const name of names) {
            const file = join(profiles, name, 'cordis.patch.yml');
            if (existsSync(file) && !files.includes(file))
                files.push(file);
        }
    }
    return files;
}
function unquote(value) {
    const trimmed = value.trim();
    if (trimmed === '""' || trimmed === "''")
        return '';
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            return JSON.parse(trimmed);
        }
        catch {
            return trimmed.slice(1, -1);
        }
    }
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed;
}
/** 从 cordis.patch.yml 文本里抽出 dsh-windows 的扁平 config 键值。 */
export function parseWindowsBlock(text, pluginId = PLUGIN_ID) {
    const lines = text.split(/\r?\n/);
    let start = -1;
    for (let i = 0; i < lines.length; i += 1) {
        if (new RegExp('^\\s*-\\s*id:\\s*' + pluginId + '\\s*$').test(lines[i] ?? '')) {
            start = i;
            break;
        }
    }
    if (start < 0)
        return {};
    const result = {};
    let inConfig = false;
    for (let i = start + 1; i < Math.min(lines.length, start + 300); i += 1) {
        const line = lines[i] ?? '';
        if (/^-\s/.test(line))
            break;
        if (/^\s{2}config:\s*$/.test(line)) {
            inConfig = true;
            continue;
        }
        if (!inConfig)
            continue;
        const match = /^\s{4,}([\w-]+):\s*(.*)$/.exec(line);
        if (match === null) {
            if (line.trim() !== '' && !/^\s/.test(line))
                break;
            continue;
        }
        const key = match[1] ?? '';
        if (key === '')
            continue;
        result[key] = unquote(match[2] ?? '');
    }
    return result;
}
export class LiveConfig {
    current;
    file;
    mtime = 0;
    lastCheck = 0;
    constructor(initial) {
        this.current = initial;
        this.locate();
        // 强制第一次 get() 读取磁盘上的最新配置（宿主在 apply 时传的可能是旧值）
        this.mtime = 0;
    }
    locate() {
        for (const file of candidateFiles()) {
            try {
                const text = readFileSync(file, 'utf8');
                if (text.includes('- id: ' + PLUGIN_ID)) {
                    this.file = file;
                    try {
                        this.mtime = statSync(file).mtimeMs;
                    }
                    catch {
                        this.mtime = 0;
                    }
                    return;
                }
            }
            catch {
                // 尝试下一个 profile
            }
        }
    }
    get() {
        const now = Date.now();
        if (now - this.lastCheck >= 500) {
            this.lastCheck = now;
            this.refresh();
        }
        return this.current;
    }
    refresh() {
        if (this.file === undefined)
            this.locate();
        const file = this.file;
        if (file === undefined || !existsSync(file))
            return;
        let mtime = 0;
        try {
            mtime = statSync(file).mtimeMs;
        }
        catch {
            return;
        }
        if (mtime === this.mtime)
            return;
        this.mtime = mtime;
        let text = '';
        try {
            text = readFileSync(file, 'utf8');
        }
        catch {
            return;
        }
        const block = parseWindowsBlock(text);
        if (Object.keys(block).length === 0)
            return;
        const raw = { ...this.current };
        for (const [key, value] of Object.entries(block)) {
            if (key in DEFAULT_CONFIG)
                raw[key] = value;
        }
        this.current = resolveConfig(raw);
    }
}
