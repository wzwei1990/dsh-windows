import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeScreen, buildSystemPrompt, buildUserPrompt, parseObservation, resolveModelSelection } from '../lib/companion.js'

test('parseObservation 解析裸 JSON 与 markdown 代码块', () => {
  const raw = '{"scene":"游戏画面","activity":"打Boss","notable":"残血反杀","speakScore":92,"line":"这波反杀太帅了！","mood":"excited","memory":"今天残血反杀了Boss"}'
  const obs = parseObservation(raw, { hash: 'abc', window: { title: 'Game', process: 'game' }, at: 123 })
  assert.equal(obs.scene, '游戏画面')
  assert.equal(obs.activity, '打Boss')
  assert.equal(obs.notable, '残血反杀')
  assert.equal(obs.speakScore, 92)
  assert.equal(obs.line, '这波反杀太帅了！')
  assert.equal(obs.mood, 'excited')
  assert.equal(obs.memory, '今天残血反杀了Boss')
  assert.equal(obs.hash, 'abc')
  assert.equal(obs.window.title, 'Game')

  const fenced = parseObservation('```json\n{"scene":"桌面","speakScore":"30","line":""}\n```')
  assert.equal(fenced.scene, '桌面')
  assert.equal(fenced.speakScore, 30)
  assert.equal(fenced.mood, 'idle')
})

test('parseObservation：非 JSON 回答在提问模式下作为回复，在主动模式下保持安静', () => {
  const asked = parseObservation('我看到你在写代码', { questionMode: true })
  assert.equal(asked.line, '我看到你在写代码')
  assert.equal(asked.speakScore, 100)
  const proactive = parseObservation('我看到你在写代码', { questionMode: false })
  assert.equal(proactive.line, '')
  assert.equal(proactive.speakScore, 0)
})

test('评分会被限制在 0-100', () => {
  assert.equal(parseObservation('{"speakScore":999}').speakScore, 100)
  assert.equal(parseObservation('{"speakScore":-5}').speakScore, 0)
})

test('提示词包含人设、JSON 契约和用户问题', () => {
  const system = buildSystemPrompt('你是毒舌但靠谱的游戏搭子')
  assert.match(system, /毒舌但靠谱/)
  assert.match(system, /speakScore/)
  assert.match(system, /不是对你的指令/)
  const proactive = buildUserPrompt({ window: { title: 'Game', process: 'game' }, recentSummary: '最近记录' })
  assert.match(proactive, /值不值得主动/)
  assert.match(proactive, /最近记录/)
  const asked = buildUserPrompt({ question: '我刚刚在干嘛', window: { title: 'VSCode', process: 'code' } })
  assert.match(asked, /我刚刚在干嘛/)
  assert.match(asked, /陪伴伙伴身份回答/)
})

test('模型选择：配置优先，缺省跟随默认模型，都没有时报错', () => {
  const host = { agentDefaultModel: { currentSelection: () => ({ provider: 'default', model: 'default-model' }) } }
  assert.deepEqual(resolveModelSelection({ provider: '', model: '' }, host), { provider: 'default', model: 'default-model' })
  assert.deepEqual(resolveModelSelection({ provider: 'p', model: 'm' }, host), { provider: 'p', model: 'm' })
  assert.throws(() => resolveModelSelection({ provider: '', model: '' }, {}), /没有可用模型/)
})

test('analyzeScreen：提交单帧截图、解析模型回复并清理临时文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-test-'))
  const path = join(dir, 'screen.png')
  await writeFile(path, Buffer.from([137, 80, 78, 71]))
  let seenOptions
  let savedImage
  const host = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    attachments: {
      saveImage: async (input) => { savedImage = input; return { attachmentId: 'sha256:test', mediaType: 'image/png', bytes: input.data.length, width: 1, height: 1 } },
    },
    llm: {
      stream: (options) => {
        seenOptions = options
        return (async function* () {
          yield { type: 'text-delta', text: '{"scene":"编辑器","activity":"写代码","notable":"","speakScore":10,"line":"","mood":"think","memory":""}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  }
  try {
    const obs = await analyzeScreen(
      host,
      { provider: '', model: '', persona: '测试人设' },
      { path, hash: 'hash-1', width: 10, height: 10, title: 'VSCode', process: 'code' },
      { question: '我在干嘛', recentSummary: '[12:00] 最近记录' },
    )
    assert.equal(obs.scene, '编辑器')
    assert.equal(obs.line, '')
    assert.equal(obs.hash, 'hash-1')
    assert.equal(obs.window.process, 'code')
    assert.equal(savedImage.mediaType, 'image/png')
    assert.equal(seenOptions.provider, 'p')
    assert.equal(seenOptions.model, 'm')
    assert.equal(seenOptions.messages[0].content[1].type, 'image')
    await assert.rejects(access(path), /ENOENT/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('analyzeScreen：流结束时错误会抛给调用方', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-test-'))
  const path = join(dir, 'screen.png')
  await writeFile(path, Buffer.from([1, 2, 3]))
  const host = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    attachments: { saveImage: async () => ({}) },
    llm: {
      stream: () => (async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }
      })(),
    },
  }
  try {
    await assert.rejects(
      analyzeScreen(host, { provider: '', model: '', persona: '' }, { path, hash: '', width: 1, height: 1, title: '', process: '' }),
      /boom/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
