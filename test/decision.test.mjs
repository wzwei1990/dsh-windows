import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideProactive, parseProcessList, processAllowed, quietNow } from '../lib/decision.js'

const cfg = {
  proactiveEnabled: true,
  minSpeakScore: 70,
  minSpeakIntervalSeconds: 60,
  maxSpeaksPerHour: 2,
  quietHours: '',
  allowProcesses: '',
  blockedProcesses: 'keepass.exe, 1password.exe',
}
const obs = { speakScore: 85, line: '这波操作漂亮' }
const noon = new Date(2026, 11, 15, 12, 0, 0).getTime()

test('主动发言默认关闭时永不发言', () => {
  const d = decideProactive(obs, { lastSpokeAt: 0, speakTimes: [] }, { ...cfg, proactiveEnabled: false }, noon)
  assert.deepEqual(d, { speak: false, reason: 'proactive-off' })
})

test('评分不足/空台词/冷却/每小时上限/静默时段', () => {
  assert.equal(decideProactive({ ...obs, speakScore: 20 }, { lastSpokeAt: 0, speakTimes: [] }, cfg, noon).reason, 'score-too-low')
  assert.equal(decideProactive({ ...obs, line: '  ' }, { lastSpokeAt: 0, speakTimes: [] }, cfg, noon).reason, 'empty-line')
  assert.equal(decideProactive(obs, { lastSpokeAt: noon - 30_000, speakTimes: [] }, cfg, noon).reason, 'cooldown')
  assert.equal(decideProactive(obs, { lastSpokeAt: noon - 120_000, speakTimes: [noon - 10_000, noon - 20_000] }, cfg, noon).reason, 'hourly-limit')
  const quiet = decideProactive(obs, { lastSpokeAt: 0, speakTimes: [] }, { ...cfg, quietHours: '00:00-08:00' }, new Date(2026, 11, 15, 3, 0, 0).getTime())
  assert.equal(quiet.reason, 'quiet-hours')
  assert.equal(decideProactive(obs, { lastSpokeAt: 0, speakTimes: [] }, cfg, noon).speak, true)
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
