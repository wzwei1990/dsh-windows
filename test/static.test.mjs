import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function mockCtx() {
  const tools = []
  let llmCalls = 0
  let dispose
  const ctx = {
    tools: { register(tool) { tools.push(tool); return () => {} } },
    llm: { stream() { llmCalls += 1; throw new Error('默认静止状态不应调用模型') } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-vision' }) },
    attachments: { saveImage: async () => ({ attachmentId: 'sha256:test' }) },
    effect(fn) { dispose = fn() },
  }
  return { ctx, tools, get llmCalls() { return llmCalls }, dispose: () => dispose?.() }
}

test('主动发言默认关闭：注册工具但保持静止，不调用模型', async () => {
  const mock = mockCtx()
  apply(mock.ctx, { enabled: true, companionRoot: join(tmpdir(), 'dsh-windows-test') })
  await sleep(1200)
  assert.equal(mock.llmCalls, 0)
  assert.deepEqual(mock.tools.map(tool => tool.name), [
    'companion_look', 'companion_say', 'companion_status', 'companion_set_proactive',
  ])
  const statusTool = mock.tools.find(tool => tool.name === 'companion_status')
  const status = JSON.parse(await statusTool.execute({}, { signal: new AbortController().signal }))
  assert.equal(status.proactiveEnabled, false)
  assert.equal(status.proactiveEffective, false)
  assert.equal(status.enabled, true)
  mock.dispose()
})

test('总开关关闭时 companion_look 不截屏、不调模型', async () => {
  const mock = mockCtx()
  apply(mock.ctx, { enabled: false, companionRoot: join(tmpdir(), 'dsh-windows-test') })
  const lookTool = mock.tools.find(tool => tool.name === 'companion_look')
  const result = await lookTool.execute({ question: '在干嘛' }, { signal: new AbortController().signal })
  assert.match(result, /关闭/)
  assert.equal(mock.llmCalls, 0)
  mock.dispose()
})
