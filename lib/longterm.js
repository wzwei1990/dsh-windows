/** 长期记忆：稳定事实/偏好/本场回放摘要，持久化到本地 JSON；有容量上限、去重、可检索、可删除。 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const MAX_ENTRIES = 400;
const DEFAULT_MAX_CHARS = 400;
function normalizeText(text) {
    return text.replace(/\s+/g, ' ').trim();
}
function charBigrams(text) {
    const compact = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
    const out = new Set();
    for (let i = 0; i < compact.length - 1; i += 1)
        out.add(compact.slice(i, i + 2));
    return [...out];
}
export class LongTermStore {
    file;
    entries = [];
    maxEntries;
    constructor(rootOrFile, maxEntries = MAX_ENTRIES) {
        this.file = rootOrFile.toLowerCase().endsWith('.json') ? rootOrFile : join(rootOrFile, 'companion-longterm.json');
        this.maxEntries = Math.max(20, maxEntries);
    }
    loadSync() {
        try {
            const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
            if (!Array.isArray(parsed.entries))
                return;
            this.entries = [];
            for (const raw of parsed.entries) {
                if (raw === null || typeof raw !== 'object')
                    continue;
                const item = raw;
                if (typeof item.id !== 'string' || typeof item.text !== 'string' || typeof item.at !== 'number')
                    continue;
                if (item.kind !== 'fact' && item.kind !== 'preference' && item.kind !== 'episode' && item.kind !== 'observation')
                    continue;
                this.entries.push({
                    id: item.id,
                    at: item.at,
                    kind: item.kind,
                    text: item.text,
                    ...(typeof item.title === 'string' && item.title !== '' ? { title: item.title } : {}),
                    ...(Array.isArray(item.tags) ? { tags: item.tags.filter((tag) => typeof tag === 'string').slice(0, 8) } : {}),
                    importance: Math.max(1, Math.min(5, Math.round(Number(item.importance) || 3))),
                    ...(typeof item.source === 'string' ? { source: item.source } : {}),
                    ...(item.pending === true ? { pending: true } : {}),
                });
            }
            this.entries = this.entries.slice(-this.maxEntries);
        }
        catch {
            this.entries = [];
        }
    }
    saveSync() {
        try {
            mkdirSync(dirname(this.file), { recursive: true });
            const temp = this.file + '.tmp';
            writeFileSync(temp, JSON.stringify({ version: 1, entries: this.entries }, null, 2) + '\n', 'utf8');
            renameSync(temp, this.file);
        }
        catch {
            // 持久化失败不影响内存中的本次长期记忆
        }
    }
    count() {
        return this.entries.length;
    }
    remember(input) {
        const maxChars = Math.max(20, Math.min(2000, input.maxChars ?? DEFAULT_MAX_CHARS));
        const text = normalizeText(input.text).slice(0, maxChars);
        if (text === '')
            return undefined;
        const kind = input.kind ?? 'fact';
        const title = input.title === undefined ? undefined : normalizeText(input.title).slice(0, 80);
        const key = (kind + '|' + (title ?? '') + '|' + text).toLowerCase();
        const existing = this.entries.find(entry => (entry.kind + '|' + (entry.title ?? '') + '|' + entry.text).toLowerCase() === key);
        if (existing !== undefined) {
            existing.at = input.at ?? Date.now();
            existing.importance = Math.max(existing.importance, Math.max(1, Math.min(5, Math.round(input.importance ?? 3))));
            this.saveSync();
            return existing;
        }
        const entry = {
            id: 'lt_' + createHash('sha256').update(key + '|' + String(input.at ?? Date.now())).digest('hex').slice(0, 12),
            at: input.at ?? Date.now(),
            kind,
            text,
            importance: Math.max(1, Math.min(5, Math.round(input.importance ?? 3))),
            ...(title === undefined || title === '' ? {} : { title }),
            ...(input.tags === undefined ? {} : { tags: input.tags.map(tag => normalizeText(tag)).filter(tag => tag !== '').slice(0, 8) }),
            ...(input.source === undefined ? {} : { source: input.source }),
            ...(input.pending === true ? { pending: true } : {}),
        };
        this.entries.push(entry);
        if (this.entries.length > this.maxEntries) {
            // 满时优先淘汰“重要度低且更旧”的记录，保留高光/偏好。
            const sorted = this.entries.slice().sort((a, b) => (a.importance - b.importance) || (a.at - b.at));
            const drop = new Set(sorted.slice(0, this.entries.length - this.maxEntries).map(item => item.id));
            this.entries = this.entries.filter(item => !drop.has(item.id));
        }
        this.saveSync();
        return entry;
    }
    /** 关键词/时间/重要度综合召回；不依赖 embedding，完全本地。 */
    recall(query, options = {}) {
        const limit = Math.max(1, Math.min(30, Math.floor(options.limit ?? 5)));
        const candidates = options.kinds === undefined ? this.entries : this.entries.filter(entry => options.kinds.includes(entry.kind));
        const q = normalizeText(query);
        const bigrams = charBigrams(q);
        const now = Date.now();
        const scored = candidates.map(entry => {
            const haystack = [entry.title ?? '', entry.text, ...(entry.tags ?? [])].join(' ').toLowerCase();
            let score = 0;
            if (q !== '' && haystack.includes(q.toLowerCase()))
                score += 8;
            for (const gram of bigrams)
                if (haystack.includes(gram))
                    score += 1.5;
            score += entry.importance * 0.8;
            const ageDays = Math.max(0, (now - entry.at) / 86_400_000);
            score += Math.max(0, 2 - ageDays / 14);
            if (entry.kind === 'preference' || entry.kind === 'fact')
                score += 0.8;
            return { entry, score };
        });
        scored.sort((a, b) => (b.score - a.score) || (b.entry.at - a.entry.at));
        const hasQuery = q !== '';
        return scored
            .filter(item => !hasQuery || item.score > item.entry.importance * 0.8 + 1 || bigrams.length === 0)
            .slice(0, limit)
            .map(item => item.entry);
    }
    list(limit = 20) {
        const n = Math.max(1, Math.min(100, Math.floor(limit)));
        return this.entries.slice(-n).reverse();
    }
    forget(id) {
        const before = this.entries.length;
        this.entries = this.entries.filter(entry => entry.id !== id);
        if (this.entries.length === before)
            return false;
        this.saveSync();
        return true;
    }
    markSynced(ids) {
        if (ids.length === 0)
            return;
        const set = new Set(ids);
        let changed = false;
        for (const entry of this.entries) {
            if (set.has(entry.id) && entry.pending === true) {
                delete entry.pending;
                changed = true;
            }
        }
        if (changed)
            this.saveSync();
    }
    pendingEntries() {
        return this.entries.filter(entry => entry.pending === true);
    }
    /** 同一视频标题在窗口期内重复“播放结束”时覆盖上一条 episode，避免每次重播都新增一条回忆。 */
    upsertEpisode(input) {
        const at = input.at ?? Date.now();
        const title = normalizeText(input.title).slice(0, 80);
        const windowMs = input.windowMs ?? 2 * 60 * 60 * 1000;
        const existing = [...this.entries].reverse().find(entry => entry.kind === 'episode' && (entry.title ?? '') === title && at - entry.at <= windowMs && at >= entry.at);
        if (existing === undefined) {
            return this.remember({ text: input.text, kind: 'episode', title, tags: ['episode'], importance: 4, source: 'playback-ended', at, maxChars: input.maxChars ?? 900, pending: true });
        }
        const text = normalizeText(input.text).slice(0, Math.max(20, Math.min(2000, input.maxChars ?? 900)));
        if (text === '')
            return existing;
        existing.text = text;
        existing.at = at;
        existing.pending = true;
        this.saveSync();
        return existing;
    }
    format(entries) {
        if (entries.length === 0)
            return '';
        return entries.map(entry => {
            const time = new Date(entry.at).toLocaleDateString('zh-CN');
            const label = entry.kind === 'preference' ? '偏好' : entry.kind === 'episode' ? '共同回忆' : entry.kind === 'fact' ? '事实' : '印象';
            const title = entry.title !== undefined && entry.title !== '' ? '《' + entry.title + '》' : '';
            return `[${time}][${label}]${title} ${entry.text}`;
        }).join('\n');
    }
}
