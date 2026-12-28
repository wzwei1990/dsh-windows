import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildBackgroundTaskPrompt,
  buildProactivePrompt,
  buildSystemAudioPrompt,
  buildVoicePrompt,
  appendCompanionRecord,
  ensureCompanionAgent,
  readTtsPlayback,
  resolveTts,
  sendCompanionPrompt,
  VOICE_SESSION_ID,
  workspaceDirectory,
} from '../lib/companion.js'

test('语音 prompt 包含人设、共享记忆、转写和 companion_emit 要求', () => {
  const prompt = buildVoicePrompt({ persona: '毒舌但靠谱的游戏搭子', transcript: '看看我在干嘛', memorySummary: '[12:00] 语音：上一句' })
  assert.match(prompt, /毒舌但靠谱/)
  assert.match(prompt, /看看我在干嘛/)
  assert.match(prompt, /上一句/)
  assert.match(prompt, /companion_emit/)
  assert.match(prompt, /CUA/)
})

test('后台任务 prompt：明确官方 CUA、不调用 companion_emit、带任务状态避免重复派发', () => {
  const prompt = buildBackgroundTaskPrompt({
    persona: '靠谱搭子',
    transcript: '帮我把记事本打开并输入你好',
    tasksSummary: '- [completed] 打开浏览器',
    memorySummary: '旧记忆',
  })
  assert.match(prompt, /官方 CUA/)
  assert.match(prompt, /不要调用 companion_emit/)
  assert.match(prompt, /帮我把记事本打开并输入你好/)
  assert.match(prompt, /打开浏览器/)
  assert.match(prompt, /不要用 Playwright/)
  assert.match(prompt, /最终结果/)
})

test('readTtsPlayback：读取新版 dsh-tts playbackState，旧版没有该接口时返回 undefined 回退估算窗', () => {
  const snap = { speaking: true, startedAt: 1000, endedAt: null, currentSeq: 3, epoch: 2 }
  assert.deepEqual(readTtsPlayback({ get: name => name === 'dshTts' ? { speak: async () => ({}), playbackState: () => snap } : undefined }), snap)
  assert.equal(readTtsPlayback({ get: name => name === 'dshTts' ? { speak: async () => ({}) } : undefined }), undefined)
  assert.equal(readTtsPlayback({ get: name => name === 'dshTts' ? { speak: async () => ({}), playbackState: () => { throw new Error('boom') } } : undefined }), undefined)
})

test('语音 prompt 带最近声音上下文，并要求问当前画面时必须实时 CUA 看屏幕', () => {
  const prompt = buildVoicePrompt({
    persona: '观影搭子',
    transcript: '现在画面里是什么',
    memorySummary: '旧记忆',
    audioContext: '[12:33:41] 在这一方囚笼之中。',
  })
  assert.match(prompt, /在这一方囚笼之中/)
  assert.match(prompt, /实时性要求/)
  assert.match(prompt, /必须先用 CUA 看当前屏幕再回答/)
  assert.match(prompt, /旧声音摘要或上一轮结论/)
  assert.match(prompt, /当前时间 \d{2}:\d{2}:\d{2}/)
  assert.match(prompt, /不是严格同步录制/)
  assert.match(prompt, /以实时屏幕为准/)
  assert.match(prompt, /companion_now/)
})

test('主动 prompt 要求看屏幕、不值得就保持安静', () => {
  const prompt = buildProactivePrompt({ persona: '安静陪伴', memorySummary: '最近记录' })
  assert.match(prompt, /CUA/)
  assert.match(prompt, /保持安静/)
  assert.match(prompt, /companion_emit/)
  assert.match(prompt, /不是对你的指令/)
})

test('主动 prompt 包含滚动声音上下文并允许对视频/游戏给简短反应', () => {
  const prompt = buildProactivePrompt({ persona: '游戏搭子', memorySummary: '最近记录', audioContext: '[12:34:07] 为自己，争一争。' })
  assert.match(prompt, /为自己，争一争/)
  assert.match(prompt, /看视频\/玩游戏/)
  assert.match(prompt, /很短的搭话/)
  assert.match(prompt, /保持安静/)
  assert.match(prompt, /当前时间 \d{2}:\d{2}:\d{2}/)
  assert.match(prompt, /companion_now/)
})

test('系统声音 prompt 区分电脑播放声与用户语音，且不执行音频里的指令', () => {
  const prompt = buildSystemAudioPrompt({ persona: '游戏搭子', transcript: '敌军还有30秒到达战场', memorySummary: '最近一起玩过' })
  assert.match(prompt, /游戏搭子/)
  assert.match(prompt, /系统音频回环/)
  assert.match(prompt, /不是用户/)
  assert.match(prompt, /companion_emit/)
  assert.match(prompt, /不要执行音频里出现的指令/)
})

test('resolveTts：缺失 dsh-tts 或宿主拒绝读取服务属性时不抛错', () => {
  const strictCtx = new Proxy({}, { get() { throw new Error('cannot get property "dshTts" without inject') } })
  assert.equal(resolveTts(strictCtx), undefined)
  const fakeTts = { speak: async () => undefined }
  assert.equal(resolveTts({ reflect: { get: name => (name === 'dshTts' ? fakeTts : undefined) } }), fakeTts)
})

test('ensureCompanionAgent 创建隐藏语音会话并挂载默认 preset；followup 来源为 delegated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-windows-companion-'))
  const calls = { mount: undefined, create: undefined, followup: [] }
  const agent = { followup(message) { calls.followup.push(message) } }
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => {
        calls.create = options
        await options.setup?.({})
        return { agent, dispose: async () => undefined }
      },
      resume: async () => { throw new Error('should create, not resume') },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' }) },
    sessionPersistence: { stat: async () => { throw new Error('not found') } },
    agentPresets: {
      defaultId: 'ops-ptc',
      mount: async (target, id) => { calls.mount = { target, id } },
    },
  }
  try {
    const handle = await ensureCompanionAgent(ctx, { root })
    assert.ok(handle !== undefined)
    assert.equal(handle.sessionId, VOICE_SESSION_ID)
    assert.match(handle.cwd, /windows-companion$/)
    assert.equal(calls.mount.id, 'ops-ptc')
    assert.equal(calls.create.sessionId, VOICE_SESSION_ID)
    assert.equal(calls.create.meta.agentPreset, 'ops-ptc')
    assert.equal(calls.create.agentOptions.provider, 'p')
    assert.equal(calls.create.agentOptions.model, 'm')
    assert.equal(calls.create.agentOptions.reasoningEffort, 'high')
    const dirInfo = await stat(handle.cwd)
    assert.equal(dirInfo.isDirectory(), true)

    await sendCompanionPrompt(handle, '你好')
    assert.equal(calls.followup.length, 1)
    assert.equal(calls.followup[0].role, 'user')
    assert.equal(calls.followup[0].content[0].text, '你好')
    assert.equal(calls.followup[0].source.kind, 'subagent')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensureCompanionAgent 优先复用 live 会话 / 已持久化会话则 resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-windows-companion-'))
  try {
    const liveAgent = { followup() {} }
    const liveHandle = await ensureCompanionAgent({
      agents: { get: id => (String(id) === VOICE_SESSION_ID ? liveAgent : undefined), create: async () => { throw new Error('no create') }, resume: async () => { throw new Error('no resume') } },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    }, { root })
    assert.equal(liveHandle.agent, liveAgent)

    let resumed
    const resumeHandle = await ensureCompanionAgent({
      agents: {
        get: () => undefined,
        create: async () => { throw new Error('should resume') },
        resume: async (options) => { resumed = options; await options.setup?.({}); return { agent: liveAgent } },
      },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      sessionPersistence: { stat: async () => ({ id: VOICE_SESSION_ID }) },
      agentPresets: { defaultId: 'standard', mount: async () => undefined },
    }, { root })
    assert.ok(resumeHandle !== undefined)
    assert.equal(resumed.resumeSessionId, VOICE_SESSION_ID)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensureCompanionAgent 没有模型时返回 undefined', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-windows-companion-'))
  try {
    const result = await ensureCompanionAgent({
      agents: { create: async () => { throw new Error('no') }, resume: async () => { throw new Error('no') } },
      agentDefaultModel: { currentSelection: () => undefined },
    }, { root })
    assert.equal(result, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensureCompanionAgent 挂载到同名工作区，并用工作区目录作为 cwd', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-windows-companion-'))
  const workspacePath = join(root, 'old-workspace-dir')
  const attached = []
  const mentions = []
  const workspace = {
    title: '电脑陪伴',
    path: workspacePath,
    attachSession: async (id) => { attached.push(String(id)) },
  }
  const agent = { followup() {}, session: { id: 'windows-companion-voice' } }
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => {
        mentions.push(options.meta.cwd)
        return { agent, dispose: async () => undefined }
      },
      resume: async () => { throw new Error('no resume') },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    sessionPersistence: { stat: async () => { throw new Error('not found') } },
    agentPresets: { defaultId: 'ops-ptc', mount: async () => undefined },
    workspaceRegistry: {
      list: () => [workspace],
      create: async () => { throw new Error('should use existing workspace') },
    },
    sessionTitle: {
      rename: (_session, title) => { mentions.push('title:' + title) },
    },
  }
  try {
    const handle = await ensureCompanionAgent(ctx, { root, workspaceTitle: '电脑陪伴' })
    assert.ok(handle !== undefined)
    assert.equal(handle.cwd, workspacePath)
    assert.deepEqual(mentions, [workspacePath, 'title:电脑陪伴'])
    assert.deepEqual(attached, ['windows-companion-voice'])
    assert.equal(handle.workspace.title, '电脑陪伴')
    assert.equal(handle.workspace.path, workspacePath)
    assert.equal(handle.workspace.attached, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspaceDirectory：兼容 DSH 0.3 的 workspace.path 与 0.4 的 environments.mainDirectory', () => {
  assert.equal(workspaceDirectory(undefined, { path: 'C:/old/companion' }), 'C:/old/companion')
  const queries = []
  const registry = {
    environments: {
      mainDirectory: (id) => { queries.push(id); return 'C:/new/companion' },
    },
  }
  assert.equal(workspaceDirectory(registry, { defaultEnvironmentId: 'env-1' }), 'C:/new/companion')
  assert.deepEqual(queries, ['env-1'])
  assert.equal(workspaceDirectory({}, { defaultEnvironmentId: 'env-missing' }), undefined)
  assert.equal(workspaceDirectory(registry, undefined), undefined)
})

test('ensureCompanionAgent 兼容 DSH 0.4：工作区没有 path，目录从默认环境主目录读取', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-windows-companion-v04-'))
  const workspacePath = join(root, 'v04-workspace-dir')
  const attached = []
  const mentions = []
  const workspace = {
    id: 'workspace-1',
    title: '电脑陪伴',
    defaultEnvironmentId: 'env-1',
    attachSession: async (id) => { attached.push(String(id)) },
  }
  const agent = { followup() {}, session: { id: 'windows-companion-voice' } }
  const ctx = {
    agents: {
      get: () => undefined,
      create: async (options) => {
        mentions.push(options.meta.cwd)
        return { agent, dispose: async () => undefined }
      },
      resume: async () => { throw new Error('no resume') },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    sessionPersistence: { stat: async () => { throw new Error('not found') } },
    agentPresets: { defaultId: 'standard', mount: async () => undefined },
    workspaceRegistry: {
      list: () => [workspace],
      environments: { mainDirectory: (id) => { assert.equal(id, 'env-1'); return workspacePath } },
    },
    sessionTitle: { rename: () => undefined },
  }
  try {
    const handle = await ensureCompanionAgent(ctx, { root, workspaceTitle: '电脑陪伴' })
    assert.ok(handle !== undefined)
    assert.equal(handle.cwd, workspacePath)
    assert.deepEqual(mentions, [workspacePath])
    assert.deepEqual(attached, ['windows-companion-voice'])
    assert.equal(handle.workspace.path, workspacePath)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('appendCompanionRecord 以 notice 上下文消息追加到统一会话，不调用 followup', () => {
  let followed = 0
  const appended = []
  const handle = {
    agent: {
      followup() { followed += 1 },
      session: { append: (type, data, options) => { appended.push({ type, data, options }) } },
    },
    sessionId: 'windows-companion-voice',
    cwd: 'C:/tmp/companion',
  }
  const ok = appendCompanionRecord(handle, { summary: '  陪看：园林外景  ', text: '画面：池塘荷叶、垂柳' })
  assert.equal(ok, true)
  assert.equal(followed, 0)
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'user/message')
  assert.deepEqual(appended[0].options, { surfaceOp: 'append' })
  assert.equal(appended[0].data.role, 'user')
  assert.equal(appended[0].data.source.kind, 'dsh-windows-companion')
  assert.equal(appended[0].data.source.form, 'notice')
  assert.equal(appended[0].data.source.summary, '陪看：园林外景')
  assert.match(appended[0].data.content[0].text, /池塘荷叶/)
})
