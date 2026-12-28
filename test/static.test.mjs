import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function mockCtx(options = {}) {
  const tools = []
  const created = []
  let dispose
  let speakCalls = 0
  const speakTexts = []
  let petCalls = 0
  let transcriptCalls = 0
  const handlers = new Map()
  const tts = {
    speak: async (text) => { speakCalls += 1; speakTexts.push(text); return { durationMs: 1234 } },
    transcribe: async () => { transcriptCalls += 1; return { text: '语音测试' } },
    clear: () => undefined,
    ...(options.ttsExtra ?? {}),
  }
  const ctx = {
    reflect: { get: name => (name === 'dshTts' ? tts : name === 'sessionController' ? options.sessionController : undefined) },
    get: name => (name === 'sessionController' ? options.sessionController : undefined),
    on(name, handler) { handlers.set(name, handler); return () => { handlers.delete(name) } },
    tools: {
      register(tool) { tools.push(tool); return () => {} },
      execute: async (input) => {
        const call = input.calls[0]
        if (call.name === 'pet_react') petCalls += 1
        return { results: [{ callId: call.id, result: { content: [] } }] }
      },
    },
    agents: {
      get: () => options.liveAgent,
      create: async (input) => {
        created.push(input)
        return { agent: { followup() {} }, dispose: async () => undefined }
      },
      resume: async () => ({ agent: { followup() {} } }),
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-vision' }) },
    agentPresets: { defaultId: 'standard', mount: async () => undefined },
    sessionPersistence: { stat: async () => { throw new Error('not found') } },
    effect(fn) { dispose = fn() },
  }
  return {
    ctx, tools, created, handlers,
    get speakCalls() { return speakCalls },
    get speakTexts() { return speakTexts },
    get petCalls() { return petCalls },
    get transcriptCalls() { return transcriptCalls },
    dispose: () => dispose?.(),
  }
}

async function withTempProfile(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-test-'))
  const oldDir = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = dir
  try {
    return await fn(dir)
  } finally {
    if (oldDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = oldDir
    await rm(dir, { recursive: true, force: true })
  }
}

test('插件总开关关闭：全部静默，注册新工具，不创建隐藏会话', async () => {
  await withTempProfile(async (dir) => {
    const mock = mockCtx()
    try {
      apply(mock.ctx, { enabled: false, companionRoot: join(dir, 'root') })
      await sleep(1200)
      assert.equal(mock.created.length, 0)
      assert.deepEqual(mock.tools.map(tool => tool.name), [
        'companion_emit', 'companion_recent', 'companion_memory', 'companion_status', 'companion_task', 'companion_now', 'companion_observe', 'companion_watch_policy', 'companion_watch_window', 'companion_set_proactive',
      ])
      const statusTool = mock.tools.find(tool => tool.name === 'companion_status')
      const status = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
      assert.equal(status.enabled, false)
      assert.equal(status.proactiveEnabled, false)
      assert.equal(status.proactiveEffective, false)
      assert.equal(status.voiceListening, false)
      assert.equal(status.systemAudioListening, false)
      assert.equal(status.voiceSession.id, 'windows-companion-voice')
      assert.equal(status.ttsAvailable, true)
      assert.equal(status.asrAvailable, true)
      assert.equal(mock.speakCalls, 0)
    } finally {
      mock.dispose()
    }
  })
})

test('companion_emit：经 dsh-tts 朗读 + pet_react 表情 + 写入共享记忆', async () => {
  await withTempProfile(async (dir) => {
    const mock = mockCtx()
    try {
      apply(mock.ctx, { enabled: true, voiceEnabled: true, companionRoot: join(dir, 'root') })
      const emitTool = mock.tools.find(tool => tool.name === 'companion_emit')
      const result = await emitTool.execute({ text: '这波漂亮', emotion: 'excited' }, { signal: new AbortController().signal })
      assert.match(result, /这波漂亮/)
      assert.equal(mock.speakCalls, 1)
      assert.equal(mock.petCalls, 1)
      const recentTool = mock.tools.find(tool => tool.name === 'companion_recent')
      const recent = await recentTool.execute({ limit: 5 }, { signal: new AbortController().signal })
      assert.match(recent, /这波漂亮/)
      const saved = await readFile(join(dir, 'root', 'companion-events.jsonl'), 'utf8')
      assert.match(saved, /这波漂亮/)
    } finally {
      mock.dispose()
    }
  })
})

test('总开关关闭时 companion_emit 不朗读不写记忆', async () => {
  await withTempProfile(async (dir) => {
    const mock = mockCtx()
    try {
      apply(mock.ctx, { enabled: false, companionRoot: join(dir, 'root') })
      const emitTool = mock.tools.find(tool => tool.name === 'companion_emit')
      const result = await emitTool.execute({ text: '你好' }, { signal: new AbortController().signal })
      assert.match(result, /关闭/)
      assert.equal(mock.speakCalls, 0)
      assert.equal(mock.petCalls, 0)
    } finally {
      mock.dispose()
    }
  })
})

test('companion_emit：模型误传 {"answer":...} 时只朗读 answer，并设置朗读期麦克风保护窗', async () => {
  await withTempProfile(async (dir) => {
    const mock = mockCtx()
    try {
      apply(mock.ctx, { enabled: true, voiceEnabled: true, companionRoot: join(dir, 'root') })
      const emitTool = mock.tools.find(tool => tool.name === 'companion_emit')
      const startedAt = Date.now()
      const result = await emitTool.execute({
        text: '{"answer":"先做状态机，口型后面再说。","mood":"happy","delegate":false',
        emotion: 'happy',
      }, { signal: new AbortController().signal })
      assert.match(result, /台词：先做状态机，口型后面再说。/)
      assert.doesNotMatch(mock.speakTexts.join('\n'), /"answer"|delegate/)
      assert.deepEqual(mock.speakTexts, ['先做状态机，口型后面再说。'])
      const saved = await readFile(join(dir, 'root', 'companion-events.jsonl'), 'utf8')
      assert.match(saved, /先做状态机/)
      assert.doesNotMatch(saved, /\\"answer\\"|delegate/)
      const statusTool = mock.tools.find(tool => tool.name === 'companion_status')
      const status = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
      assert.ok(status.ttsSuppressUntil >= startedAt + 3000, '朗读开始即应进入麦克风保护窗，即使 AEC 生效')
    } finally {
      mock.dispose()
    }
  })
})

test('总开关关闭时即使主动发言=true 也完全静默：不听电脑声音、不听麦克风、不创建隐藏会话', async () => {
  await withTempProfile(async (dir) => {
    const mock = mockCtx()
    try {
      apply(mock.ctx, { enabled: false, proactiveEnabled: true, companionRoot: join(dir, 'root') })
      await sleep(1200)
      assert.equal(mock.created.length, 0)
      const statusTool = mock.tools.find(tool => tool.name === 'companion_status')
      const status = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
      assert.equal(status.proactiveEffective, false)
      assert.equal(status.proactiveOverride, null)
      assert.equal(status.systemAudioEffective, false)
      assert.equal(status.systemAudioListening, false)
      assert.equal(status.voiceListening, false)
      assert.equal(status.systemAudioRecentEntries, 0)
      assert.equal(status.observer.intervalSeconds, 12)
      assert.equal(status.observer.sceneChangeIntervalSeconds, 6)
      assert.equal(status.observer.lastChangeScore, 0)
      const nowTool = mock.tools.find(tool => tool.name === 'companion_now')
      const nowText = await nowTool.execute({}, { signal: new AbortController().signal })
      assert.match(nowText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \([+-]\d{2}:\d{2}\)$/)
    } finally {
      mock.dispose()
    }
  })
})

test('真实播放回执：dsh-tts 提供 playbackState 时用真实窗口替代按字数估算的长保护窗', async () => {
  await withTempProfile(async (dir) => {
    const startedAt = Date.now()
    const snap = { speaking: true, currentSeq: 1, startedAt, endedAt: null, queuedCount: 1, epoch: 0 }
    const mock = mockCtx({ ttsExtra: { playbackState: () => snap } })
    try {
      apply(mock.ctx, { enabled: true, voiceEnabled: true, companionRoot: join(dir, 'root') })
      const emitTool = mock.tools.find(tool => tool.name === 'companion_emit')
      const longText = '这是一段很长的台词用来确认接入真实播放回执之后不会按每个字三百五十毫秒估算出几十秒的保护窗口'
      const emitStartedAt = Date.now()
      await emitTool.execute({ text: longText, emotion: 'happy' }, { signal: new AbortController().signal })
      const statusTool = mock.tools.find(tool => tool.name === 'companion_status')
      const status = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
      assert.equal(status.ttsPlayback?.speaking, true)
      assert.ok(typeof status.ttsSuppressUntil === 'number')
      assert.ok(status.ttsSuppressUntil < startedAt + 4000, '不再写死字数×350+1500 的长窗，只留合成等待短窗')
      assert.ok(status.ttsSuppressUntil >= emitStartedAt + 2500, '合成等待期仍有本地短保护窗')

      // 真实 ended：快照立刻反映 speaking=false 和 endedAt，后续判断不再受旧的估算窗影响
      snap.speaking = false
      snap.endedAt = Date.now()
      const after = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
      assert.equal(after.ttsPlayback.speaking, false)
      assert.equal(after.ttsPlayback.endedAt, snap.endedAt)
    } finally {
      mock.dispose()
    }
  })
})

test('companion_task：后台任务走官方 sessionController prompt(queue)，事件闭环后状态/证据/语音通知齐备', async () => {
  await withTempProfile(async (dir) => {
    const calls = { created: [], prompts: [], cancels: [] }
    const sessionController = {
      create: async (request) => { calls.created.push(request); return { sessionId: request.sessionId } },
      prompt: async (request) => { calls.prompts.push(request); return { accepted: true } },
      cancel: async (request) => { calls.cancels.push(request); return { accepted: true } },
    }
    const mock = mockCtx({ sessionController })
    try {
      apply(mock.ctx, { enabled: true, voiceEnabled: true, companionRoot: join(dir, 'root') })
      const taskTool = mock.tools.find(tool => tool.name === 'companion_task')
      assert.ok(taskTool)
      const dispatched = JSON.parse(await taskTool.execute({ action: 'dispatch', prompt: '帮我把记事本打开并输入你好', title: '打开记事本' }, { signal: new AbortController().signal }))
      assert.equal(dispatched.ok, true)
      await sleep(30)
      assert.equal(calls.created.length, 1, '首次应先创建任务会话')
      assert.equal(calls.created[0].sessionId, 'windows-companion-tasks')
      assert.equal(calls.prompts.length, 1)
      assert.equal(calls.prompts[0].sessionId, 'windows-companion-tasks')
      assert.equal(calls.prompts[0].mode, 'queue')
      assert.match(calls.prompts[0].content[0].text, /官方 CUA/)
      const handler = mock.handlers.get('session/event')
      assert.equal(typeof handler, 'function')
      const session = { id: 'windows-companion-tasks' }
      handler(session, {
        type: 'tool/ptc-dispatch', time: Date.now(),
        data: { subCallId: 'c1', parentCallId: 'root', rootCallId: 'root', name: 'cua', arguments: { code: 'click' }, isError: false, content: [{ type: 'text', text: 'ok' }] },
      })
      handler(session, {
        type: 'assistant/message', time: Date.now(),
        data: { message: { content: [{ type: 'text', text: '已经打开记事本并输入了你好。' }] } },
      })
      const running = JSON.parse(await taskTool.execute({ action: 'status' }, { signal: new AbortController().signal }))
      assert.equal(running.active.id, dispatched.task.id)
      assert.equal(running.tasks[0].status, 'running')
      handler(session, { type: 'turn/end', time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
      await sleep(30)
      const final = JSON.parse(await taskTool.execute({ action: 'status', taskId: dispatched.task.id }, { signal: new AbortController().signal }))
      assert.equal(final.task.status, 'completed')
      assert.equal(final.task.result, '已经打开记事本并输入了你好。')
      assert.equal(final.task.cua.hasSuccessfulCua, true)
      assert.equal(final.task.cua.succeeded, 1)
      assert.ok(mock.speakTexts.some(text => text.includes('打开了记事本') || text.includes('完成了')))
      const status = JSON.parse(await mock.tools.find(tool => tool.name === 'companion_status').execute({}, { signal: new AbortController().signal }))
      assert.equal(status.tasks.counts.completed, 1)
      assert.equal(status.ttsPlayback, null, 'mock dsh-tts 没有 playbackState 时状态里为 null')
    } finally {
      mock.dispose()
    }
  })
})
