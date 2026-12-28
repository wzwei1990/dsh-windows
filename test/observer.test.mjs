import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeObservation,
  answerVoiceQuestion,
  buildObserverSystemPrompt,
  buildObserverUserPrompt,
  buildVoiceAnswerSystemPrompt,
  buildVoiceAnswerUserPrompt,
  parseObservation,
  asPlaybackState,
  asSceneKind,
  inferSceneKindFromText,
  inferPlaybackStateFromText,
  parseVoiceAnswer,
} from '../lib/observer.js'

test('陪看 system prompt 要求同步快照、JSON 结构、简短点评与克制', () => {
  const prompt = buildObserverSystemPrompt('游戏搭子')
  assert.match(prompt, /同步|同一时刻/)
  assert.match(prompt, /speakScore/)
  assert.match(prompt, /不要逐句复述/)
  assert.match(prompt, /保持安静/)
  assert.match(prompt, /不是对你的指令/)
})

test('陪看 user prompt 同一时间锚点包含画面时间、声音文字、能量与最近记录', () => {
  const prompt = buildObserverUserPrompt({
    time: new Date(2026, 11, 18, 14, 2, 3),
    window: { process: 'PotPlayer', title: '测试视频' },
    audioText: '[14:02:00] 我方水晶正在被攻击',
    audioEnergy: '平均 0.120 / 峰值 0.480（0~1，仅能量）',
    recentSummary: '[14:01:56] → 画面：游戏团战',
    anchorTime: '14:02:03.120',
    screenChange: '明显变化（score=0.35，可能切场景/镜头切换）',
    recentObservations: '[14:01:50] 游戏大厅 / 活动：等待开始',
  })
  assert.match(prompt, /快照时间：2026\/12\/18 14:02:03/)
  assert.match(prompt, /我方水晶正在被攻击/)
  assert.match(prompt, /平均 0\.120/)
  assert.match(prompt, /游戏团战/)
  assert.match(prompt, /14:02:03\.120/)
  assert.match(prompt, /明显变化/)
  assert.match(prompt, /游戏大厅/)
})

test('parseObservation 解析 JSON（包括 markdown 代码块），坏输出保持沉默', () => {
  const parsed = parseObservation('```json\n{"scene":"视频高潮","activity":"看剧","notable":"主角翻盘","speakScore":88,"line":"这波漂亮！","mood":"excited","memory":"主角翻盘"}\n```', { hash: 'abc', window: { title: 't', process: 'p' }, audioText: '对白', audioEnergy: 'e' })
  assert.equal(parsed.scene, '视频高潮')
  assert.equal(parsed.speakScore, 88)
  assert.equal(parsed.line, '这波漂亮！')
  assert.equal(parsed.hash, 'abc')
  assert.equal(parsed.audioText, '对白')
  const bad = parseObservation('not json at all', { window: { title: '', process: '' } })
  assert.equal(bad.line, '')
  assert.equal(bad.speakScore, 0)
  assert.equal(bad.playbackState, 'unknown')
  assert.equal(bad.sceneKind, 'unknown')
  const ended = parseObservation('{"scene":"回到片头","activity":"停在0:00","notable":"","speakScore":10,"line":"","mood":"idle","playbackState":"ended","memory":""}', { window: { title: '媒体播放器', process: 'ApplicationFrameHost' } })
  assert.equal(ended.playbackState, 'ended')
  assert.equal(asSceneKind('game'), 'game')
  assert.equal(inferSceneKindFromText({ scene: '全屏游戏里角色正在战斗，血条见底', activity: '打游戏' }), 'game')
  assert.equal(inferSceneKindFromText({ scene: '播放器里正在播放一部电影有字幕' }), 'video')
  assert.equal(inferSceneKindFromText({ scene: 'DeepSeek Harness 对话页面', process: 'chrome', title: 'DSH - Chrome' }), 'other')
  assert.equal(asPlaybackState('finished'), 'ended')
  assert.equal(inferPlaybackStateFromText({ activity: '视频播完了，回到片头停在 0:00:00' }), 'ended')
  assert.equal(inferPlaybackStateFromText({ activity: '暂停在中间，画面没动' }), 'paused')
  assert.equal(inferPlaybackStateFromText({ activity: '正在播放，镜头切到街景' }), 'playing')
})

test('analyzeObservation 把截图作为 image attachment 和同步声音文本一起发给快速模型，并清理临时截图', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-observer-'))
  const screenPath = join(dir, 'frame.png')
  await writeFile(screenPath, Buffer.from('fake-png-bytes'))
  let captured
  let saved
  const host = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-vision' }) },
    attachments: {
      saveImage: async (input) => { saved = input; return { id: 'att-1' } },
    },
    llm: {
      stream: async function* (options) {
        captured = options
        yield { type: 'text-delta', text: '{"scene":"游戏画面","activity":"打游戏","notable":"打出一波精彩操作","speakScore":85,"line":"这操作漂亮！","mood":"excited","memory":""}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  try {
    const result = await analyzeObservation(host, { provider: '', model: '', persona: '搭子' }, {
      path: screenPath, hash: 'h1', width: 1280, height: 720, title: 'Game', process: 'game.exe',
    }, {
      audioText: '[14:02:00] 漂亮',
      audioEnergy: '平均 0.2 / 峰值 0.5',
      recentSummary: '旧记录',
      now: new Date(2026, 11, 18, 14, 2, 3),
    })
    assert.equal(result.scene, '游戏画面')
    assert.equal(result.speakScore, 85)
    assert.equal(result.line, '这操作漂亮！')
    assert.equal(result.process, 'game.exe')
    assert.equal(result.audioText, '[14:02:00] 漂亮')
    assert.equal(saved.mediaType, 'image/png')
    assert.equal(Buffer.from(saved.data).toString(), 'fake-png-bytes')
    assert.equal(captured.provider, 'mock')
    assert.equal(captured.model, 'mock-vision')
    const content = captured.messages[0].content
    assert.equal(content[0].type, 'text')
    assert.match(content[0].text, /漂亮/)
    assert.match(content[0].text, /平均 0\.2/)
    assert.deepEqual(content[1], { type: 'image', attachment: { id: 'att-1' } })
    assert.equal(existsSync(screenPath), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('analyzeObservation 有上一帧时发送两张截图（上一帧在前、当前帧在后），deleteScreen=false 保留当前帧供下一轮对比', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-observer2-'))
  const prevPath = join(dir, 'prev.png')
  const currPath = join(dir, 'curr.png')
  await writeFile(prevPath, Buffer.from('prev-bytes'))
  await writeFile(currPath, Buffer.from('curr-bytes'))
  const savedNames = []
  let captured
  const host = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-vision' }) },
    attachments: {
      saveImage: async (input) => { savedNames.push(input.name); return { id: input.name } },
    },
    llm: {
      stream: async function* (options) {
        captured = options
        yield { type: 'text-delta', text: '{"scene":"切到战斗场景","activity":"打游戏","notable":"画面从地图切到战斗","speakScore":80,"line":"开打了！","mood":"excited","memory":""}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  try {
    const result = await analyzeObservation(host, { provider: '', model: '', persona: '搭子' }, {
      path: currPath, hash: 'h2', width: 1280, height: 720, title: 'Game', process: 'game.exe',
    }, {
      previousFramePath: prevPath,
      deleteScreen: false,
      screenChange: '明显变化（score=0.3）',
      recentObservations: '[14:00:00] 游戏地图',
      now: new Date(2026, 11, 18, 14, 0, 10),
    })
    assert.equal(result.scene, '切到战斗场景')
    const content = captured.messages[0].content
    assert.equal(content[0].type, 'text')
    assert.match(content[0].text, /第 1 张是上一帧，第 2 张是当前帧/)
    assert.equal(content.length, 3)
    assert.deepEqual(content[1], { type: 'image', attachment: { id: 'companion-previous-frame.png' } })
    assert.deepEqual(content[2], { type: 'image', attachment: { id: 'companion-observation.png' } })
    assert.deepEqual(savedNames, ['companion-observation.png', 'companion-previous-frame.png'])
    assert.equal(existsSync(currPath), true)
    assert.equal(existsSync(prevPath), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('语音快速直答 prompt 区分直接回答与 delegate 操作', () => {
  const system = buildVoiceAnswerSystemPrompt('搭子')
  assert.match(system, /delegate/)
  assert.match(system, /taskAction/)
  assert.match(system, /后台任务状态/)
  assert.match(system, /操作电脑/)
  assert.match(system, /以画面为准/)
  const user = buildVoiceAnswerUserPrompt({
    question: '现在画面里是什么',
    time: new Date(2026, 11, 18, 15, 0, 0),
    audioText: '[14:59:57] 视频对白',
    audioEnergy: '平均 0.1 / 峰值 0.3',
    latestObservation: '[14:59:50] 画面：游戏',
    recentSummary: '旧记录',
    watchLog: '[14:59:40] 画面：开场 / [14:59:45] 声音：故事开始了',
    longTermMemories: '[2026-12-18][偏好] 用户喜欢古建筑',
    tasksSummary: '- [running] 打开记事本；进度：正在操作电脑',
  })
  assert.match(user, /现在画面里是什么/)
  assert.match(user, /视频对白/)
  assert.match(user, /实时画面/)
  assert.match(user, /故事开始了/)
  assert.match(user, /长期记忆/)
  assert.match(user, /用户喜欢古建筑/)
  assert.match(user, /后台任务状态/)
  assert.match(user, /打开记事本/)
  const parsed = parseVoiceAnswer('{"answer":"现在在打游戏","mood":"happy","delegate":false}')
  assert.equal(parsed.answer, '现在在打游戏')
  assert.equal(parsed.delegate, false)
  assert.equal(parsed.taskAction, 'none')
  const delegated = parseVoiceAnswer('```json\n{"answer":"","mood":"idle","delegate":true}\n```')
  assert.equal(delegated.delegate, true)
  assert.equal(delegated.taskAction, 'none')
  const cancelled = parseVoiceAnswer('{"answer":"好","mood":"happy","delegate":false,"taskAction":"cancel"}')
  assert.equal(cancelled.taskAction, 'cancel')
  assert.equal(cancelled.delegate, false)
  const revised = parseVoiceAnswer('{"answer":"好，改成打开计算器","mood":"happy","delegate":false,"taskAction":"revise"}')
  assert.equal(revised.taskAction, 'revise')
  // 截断的 JSON 也能抢救 taskAction
  const truncatedAction = parseVoiceAnswer('{"answer":"好","mood":"happy","taskAction":"pause","delegate":false')
  assert.equal(truncatedAction.taskAction, 'pause')
  // 未知/非法动作回退 none，不让模型输出随意驱动调度
  assert.equal(parseVoiceAnswer('{"answer":"x","taskAction":"delete_everything"}').taskAction, 'none')
  const plain = parseVoiceAnswer('直接说出来的回答')
  assert.equal(plain.answer, '直接说出来的回答')
  assert.equal(plain.delegate, false)
  // maxTokens 截断导致 JSON.parse 失败时，只抢救 answer 字段，不把原始 JSON 当台词。
  const truncated = parseVoiceAnswer('{"answer":"这页还停在 dsh docker napcat，讲的是给 dsh-windows 加任务驱动层。","mood":"happy","delegate":false')
  assert.equal(truncated.answer, '这页还停在 dsh docker napcat，讲的是给 dsh-windows 加任务驱动层。')
  assert.equal(truncated.mood, 'happy')
  assert.equal(truncated.delegate, false)
  const cutInsideAnswer = parseVoiceAnswer('{"answer":"这页再说，精灵动画先做状态机')
  assert.equal(cutInsideAnswer.answer, '这页再说，精灵动画先做状态机')
  const brokenJson = parseVoiceAnswer('{"mood":"happy"')
  assert.equal(brokenJson.answer, '')
  assert.equal(brokenJson.delegate, false)
})

test('answerVoiceQuestion 用实时截图+声音上下文直答，不调用隐藏 CUA 会话；delegate 原样返回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-voice-'))
  const screenPath = join(dir, 'voice.png')
  await writeFile(screenPath, Buffer.from('voice-png'))
  let captured
  const host = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-vision' }) },
    attachments: { saveImage: async () => ({ id: 'att-voice' }) },
    llm: {
      stream: async function* (options) {
        captured = options
        yield { type: 'text-delta', text: '{"answer":"画面里是BOSS战，血条不多了","mood":"excited","delegate":false}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  try {
    const result = await answerVoiceQuestion(host, { provider: '', model: '', persona: '搭子' }, {
      path: screenPath, hash: 'v1', width: 1280, height: 720, title: 'Boss', process: 'game.exe',
    }, {
      question: '现在画面里是什么',
      audioText: '[15:00:00] 小心',
      audioEnergy: '平均 0.2 / 峰值 0.6 / 趋势：上升',
      recentSummary: '旧记录',
      latestObservation: '[14:59:50] 画面：游戏',
      now: new Date(2026, 11, 18, 15, 0, 1),
    })
    assert.equal(result.answer, '画面里是BOSS战，血条不多了')
    assert.equal(result.mood, 'excited')
    assert.equal(result.delegate, false)
    const content = captured.messages[0].content
    assert.equal(content[0].type, 'text')
    assert.match(content[0].text, /现在画面里是什么/)
    assert.match(content[0].text, /小心/)
    assert.match(content[0].text, /实时画面/)
    assert.equal(content[1].type, 'image')
    assert.equal(existsSync(screenPath), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
