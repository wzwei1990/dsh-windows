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
  let petCalls = 0
  let transcriptCalls = 0
  const tts = {
    speak: async () => { speakCalls += 1 },
    transcribe: async () => { transcriptCalls += 1; return { text: '语音测试' } },
    clear: () => undefined,
  }
  const ctx = {
    reflect: { get: name => (name === 'dshTts' ? tts : undefined) },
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
    ctx, tools, created,
    get speakCalls() { return speakCalls },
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
        'companion_emit', 'companion_recent', 'companion_memory', 'companion_status', 'companion_now', 'companion_observe', 'companion_watch_policy', 'companion_watch_window', 'companion_set_proactive',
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
