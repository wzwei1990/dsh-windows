import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canTriggerProactive, decideProactive, parseProcessList, processAllowed, quietNow } from '../lib/decision.js'

const cfg = {
  proactiveEnabled: true,
  minSpeakScore: 70,
  minSpeakIntervalSeconds: 60,
  maxSpeaksPerHour: 2,
  quietHours: '',
  allowProcesses: '',
  blockedProcesses: 'keepass.exe, 1password.exe',
}
const noon = new Date(2026, 11, 15, 12, 0, 0).getTime()

test('主动发言默认关闭时永不触发', () => {
  const d = canTriggerProactive({ lastSpokeAt: 0, speakTimes: [] }, { ...cfg, proactiveEnabled: false }, noon)
  assert.deepEqual(d, { allowed: false, reason: 'proactive-off' })
})

test('触发闸门：间隔、冷却、每小时上限、静默、进程拦截', () => {
  const state = { lastSpokeAt: 0, lastAttemptAt: 0, speakTimes: [], attempts: [] }
  assert.equal(canTriggerProactive(state, cfg, noon).allowed, true)
  assert.equal(canTriggerProactive({ ...state, lastAttemptAt: noon - 30_000 }, cfg, noon).reason, 'interval')
  assert.equal(canTriggerProactive({ ...state, lastSpokeAt: noon - 30_000 }, cfg, noon).reason, 'cooldown')
  assert.equal(canTriggerProactive({ ...state, attempts: [noon - 10_000, noon - 20_000] }, cfg, noon).reason, 'hourly-limit')
  assert.equal(canTriggerProactive(state, { ...cfg, quietHours: '00:00-08:00' }, new Date(2026, 11, 15, 3, 0, 0).getTime()).reason, 'quiet-hours')
  assert.equal(canTriggerProactive(state, cfg, noon, 'keepass').reason, 'process-blocked')
  assert.equal(canTriggerProactive(state, { ...cfg, allowProcesses: 'game.exe' }, noon, 'chrome').reason, 'process-blocked')
  assert.equal(canTriggerProactive(state, { ...cfg, allowProcesses: 'game.exe' }, noon, 'game').allowed, true)
})

test('decideProactive 兼容旧评分语义', () => {
  const state = { lastSpokeAt: 0, speakTimes: [] }
  assert.equal(decideProactive({ speakScore: 90, line: '好球' }, state, cfg, noon).speak, true)
  assert.equal(decideProactive({ speakScore: 10, line: '好球' }, state, cfg, noon).reason, 'score-too-low')
  assert.equal(decideProactive({ speakScore: 90, line: '' }, state, cfg, noon).reason, 'empty-line')
})

test('静默时段支持跨零点', () => {
  assert.equal(quietNow('23:00-07:00', new Date(2026, 11, 15, 23, 30)), true)
  assert.equal(quietNow('23:00-07:00', new Date(2026, 11, 15, 6, 30)), true)
  assert.equal(quietNow('23:00-07:00', new Date(2026, 11, 15, 12, 0)), false)
})

test('进程白名单/黑名单', () => {
  assert.deepEqual(parseProcessList('Chrome.EXE, wechat; 1password.exe'), ['chrome', 'wechat', '1password'])
  assert.equal(processAllowed('keepass', '', cfg.blockedProcesses), false)
  assert.equal(processAllowed('chrome', 'chrome.exe, wechat', cfg.blockedProcesses), true)
  assert.equal(processAllowed('notepad', 'chrome.exe', cfg.blockedProcesses), false)
  assert.equal(processAllowed('notepad', '', cfg.blockedProcesses), true)
})
