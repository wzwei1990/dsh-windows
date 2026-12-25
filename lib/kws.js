/**
 * 本地关键词唤醒（sherpa-onnx KeywordSpotter）。
 * 模型与词表转换思路来自 dsh-orb（MIT）：中文用 pinyin-pro 拆声母/韵母后写入 tokens 行。
 * 待机时在本地 PCM 上检测唤醒词，命中后才把该句话交给云端 ASR，其它环境语音不送 ASR。
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pinyin } from 'pinyin-pro';
import { parseSettingList } from './config.js';
const INITIAL_2 = ['zh', 'ch', 'sh'];
const INITIAL_1 = new Set(['b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w']);
function splitSyllable(syllable, tokens) {
    const candidates = [];
    if (INITIAL_2.some(initial => syllable.startsWith(initial)))
        candidates.push([syllable.slice(0, 2), syllable.slice(2)]);
    const first = syllable[0] ?? '';
    if (INITIAL_1.has(first))
        candidates.push([first, syllable.slice(1)]);
    candidates.push([syllable]);
    for (const candidate of candidates) {
        if (candidate.every(token => token !== '' && tokens.has(token)))
            return candidate;
    }
    throw new Error('cannot split syllable "' + syllable + '"');
}
function tokenizeKeyword(text, ctx, display = text) {
    const label = display.trim().replace(/\s+/g, '_');
    const tokens = [];
    const re = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+)|([A-Za-z][A-Za-z'-]*)/g;
    let last = 0;
    for (let match = re.exec(text); match !== null; match = re.exec(text)) {
        const gap = text.slice(last, match.index);
        if (/[^\s_]/.test(gap))
            throw new Error('unsupported character in "' + gap.trim() + '"');
        last = re.lastIndex;
        if (match[1]) {
            const syllables = pinyin(match[1], { toneType: 'symbol', type: 'array' });
            for (const syllable of syllables)
                tokens.push(...splitSyllable(syllable, ctx.tokens));
        }
        else {
            const word = (match[2] ?? '').toUpperCase();
            const bare = word.replace(/['-]/g, '');
            const phones = ctx.lexicon.get(word) ?? ctx.lexicon.get(bare) ?? segmentOov(bare, ctx.lexicon);
            if (phones === undefined)
                throw new Error('no pronunciation for "' + (match[2] ?? '') + '"');
            for (const phone of phones) {
                if (!ctx.tokens.has(phone))
                    throw new Error('phone "' + phone + '" is not in tokens.txt');
            }
            tokens.push(...phones);
        }
    }
    if (tokens.length === 0)
        throw new Error('empty wake phrase');
    return tokens.join(' ') + ' @' + label;
}
function segmentOov(word, lexicon) {
    const memo = new Map();
    const solve = (index, allowSingle) => {
        if (index === word.length)
            return [];
        const key = index + ':' + (allowSingle ? '1' : '0');
        if (memo.has(key))
            return memo.get(key);
        for (let len = word.length - index; len >= 1; len -= 1) {
            if (len === 1 && !allowSingle)
                continue;
            const piece = word.slice(index, index + len);
            const phones = lexicon.get(piece);
            if (phones === undefined)
                continue;
            const rest = solve(index + len, allowSingle);
            if (rest !== undefined) {
                const out = [...phones, ...rest];
                memo.set(key, out);
                return out;
            }
        }
        memo.set(key, undefined);
        return undefined;
    };
    return solve(0, false) ?? solve(0, true);
}
function loadTokens(file) {
    const tokens = new Set();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
        const token = line.trim().split(/\s+/)[0];
        if (token && !token.startsWith('<'))
            tokens.add(token);
    }
    return tokens;
}
function loadLexicon(file) {
    const lexicon = new Map();
    let text = '';
    try {
        text = readFileSync(file, 'utf8');
    }
    catch {
        return lexicon;
    }
    for (const line of text.split('\n')) {
        const parts = line.trim().split(/\s+/);
        const word = parts[0];
        if (word && parts.length >= 2)
            lexicon.set(word, parts.slice(1));
    }
    return lexicon;
}
function contextFromFiles(modelDir) {
    return {
        tokens: loadTokens(join(modelDir, 'tokens.txt')),
        lexicon: loadLexicon(join(modelDir, 'en.phone')),
    };
}
/** 导出供测试：把唤醒词设置转成 sherpa 关键词行。 */
export function keywordLinesFor(phrases, modelDir) {
    const ctx = contextFromFiles(modelDir);
    const lines = [];
    for (const phrase of phrases) {
        const text = phrase.trim();
        if (text === '')
            continue;
        try {
            lines.push(tokenizeKeyword(text, ctx));
        }
        catch {
            // 单个不支持的词不能拖垮其它唤醒词
        }
    }
    return lines;
}
function kwsFiles(dir) {
    const tag = 'chunk-8';
    const files = {
        encoder: join(dir, 'encoder-epoch-13-avg-2-' + tag + '-left-64.int8.onnx'),
        decoder: join(dir, 'decoder-epoch-13-avg-2-' + tag + '-left-64.onnx'),
        joiner: join(dir, 'joiner-epoch-13-avg-2-' + tag + '-left-64.int8.onnx'),
        tokens: join(dir, 'tokens.txt'),
    };
    if (!existsSync(files.encoder) || !existsSync(files.decoder) || !existsSync(files.joiner) || !existsSync(files.tokens))
        return undefined;
    return files;
}
function resolveModelDir(explicit) {
    const candidates = [];
    if (explicit !== undefined && explicit.trim() !== '')
        candidates.push(explicit.trim());
    const envDir = process.env.DSH_WINDOWS_KWS_DIR?.trim();
    if (envDir !== undefined && envDir !== '')
        candidates.push(envDir);
    try {
        const require = createRequire(import.meta.url);
        const pkg = require.resolve('dsh-orb-kws/package.json');
        candidates.push(join(dirname(pkg), 'kws'));
    }
    catch { /* 模型包未安装 */ }
    for (const dir of candidates) {
        if (kwsFiles(dir) !== undefined)
            return dir;
    }
    return undefined;
}
/** 创建本地 KWS；不可用时返回 enabled:false 的句柄（调用方据此回退云端 ASR 文本唤醒）。 */
export function createLocalKws(options) {
    const phrases = parseSettingList(options.wakeWords);
    const disabled = (reason) => ({
        feed: () => null,
        reset: () => undefined,
        close: () => undefined,
        info: () => ({ enabled: false, reason, phrases }),
    });
    if (phrases.length === 0)
        return disabled('wakeWord 为空，未启用本地唤醒');
    const dir = resolveModelDir(options.modelDir);
    if (dir === undefined)
        return disabled('未找到 dsh-orb-kws 模型文件（prebuilds/kws）');
    const files = kwsFiles(dir);
    if (files === undefined)
        return disabled('KWS 模型文件不完整: ' + dir);
    let sherpa;
    try {
        const require = createRequire(import.meta.url);
        sherpa = require('sherpa-onnx-node');
    }
    catch (error) {
        return disabled('sherpa-onnx-node 未安装或原生模块加载失败: ' + (error instanceof Error ? error.message : String(error)));
    }
    let lines = [];
    try {
        lines = keywordLinesFor(phrases, dir);
    }
    catch (error) {
        return disabled('唤醒词无法转成 KWS token: ' + (error instanceof Error ? error.message : String(error)));
    }
    if (lines.length === 0)
        return disabled('没有可被 KWS 识别的唤醒词（检查中文/英文与标点）');
    let keywordsFile = '';
    try {
        const tmpDir = join(tmpdir(), 'dsh-windows');
        mkdirSync(tmpDir, { recursive: true });
        keywordsFile = join(tmpDir, 'kws-keywords-' + process.pid + '-' + Date.now() + '.txt');
        writeFileSync(keywordsFile, lines.join('\n') + '\n', 'utf8');
        const spotter = new sherpa.KeywordSpotter({
            featConfig: { sampleRate: 16000, featureDim: 80 },
            modelConfig: {
                transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
                tokens: files.tokens,
                numThreads: 1,
                provider: 'cpu',
                debug: 0,
            },
            keywordsFile,
            keywordsScore: options.score ?? 1,
            keywordsThreshold: options.threshold ?? 0.25,
        });
        const stream = spotter.createStream();
        let closed = false;
        return {
            feed: (frameS16) => {
                if (closed || typeof stream.acceptWaveform !== 'function')
                    return null;
                const n = Math.floor(frameS16.length / 2);
                const samples = new Float32Array(n);
                for (let i = 0; i < n; i += 1)
                    samples[i] = frameS16.readInt16LE(i * 2) / 32768;
                stream.acceptWaveform({ sampleRate: 16000, samples });
                while (spotter.isReady(stream)) {
                    spotter.decode(stream);
                    const result = spotter.getResult(stream);
                    if (result.keyword !== undefined && result.keyword !== '') {
                        spotter.reset(stream);
                        return String(result.keyword);
                    }
                }
                return null;
            },
            reset: () => {
                if (!closed) {
                    try {
                        spotter.reset(stream);
                    }
                    catch { /* ignore */ }
                }
            },
            close: () => {
                if (closed)
                    return;
                closed = true;
                if (keywordsFile !== '') {
                    try {
                        rmSync(keywordsFile, { force: true });
                    }
                    catch { /* ignore */ }
                }
            },
            info: () => ({ enabled: true, phrases, modelDir: dir }),
        };
    }
    catch (error) {
        if (keywordsFile !== '') {
            try {
                rmSync(keywordsFile, { force: true });
            }
            catch { /* ignore */ }
        }
        return disabled('KWS 初始化失败: ' + (error instanceof Error ? error.message : String(error)));
    }
}
