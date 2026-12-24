import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_WATCH_POLICY, isPolicyWhitelisted, isSceneAllowed, loadWatchPolicySync, normalizeWatchPolicy, prefilterWatchCandidate, saveWatchPolicySync, watchPolicyFromSettings } from '../lib/watch-policy.js'

test('默认陪看策略只允许 video 和 game，other/unknown 不陪看', () => {
  const policy = DEFAULT_WATCH_POLICY
  assert.deepEqual(policy.scenes, ['video', 'game'])
  assert.equal(isSceneAllowed(policy, 'video'), true)
  assert.equal(isSceneAllowed(policy, 'game'), true)
  assert.equal(isSceneAllowed(policy, 'other'), false)
  assert.equal(isSceneAllowed(policy, 'unknown'), false)
  assert.equal(isSceneAllowed(normalizeWatchPolicy({ scenes: ['video', 'game', 'other'] }), 'other'), true)
})

test('设置页字段转陪看策略：支持中文逗号、白名单和空 scenes（不陪看）', () => {
  assert.deepEqual(watchPolicyFromSettings('video,game', '', ''), DEFAULT_WATCH_POLICY)
  const custom = watchPolicyFromSettings('video，other, bogus', 'Weixin，QQ', '哔哩哔哩')
  assert.deepEqual(custom.scenes, ['video', 'other'])
  assert.deepEqual(custom.allowProcesses, ['Weixin', 'QQ'])
  assert.deepEqual(custom.allowTitles, ['哔哩哔哩'])
  const none = watchPolicyFromSettings('', '', '')
  assert.deepEqual(none.scenes, [])
  assert.equal(isSceneAllowed(none, 'video'), false)
})

test('prefilterWatchCandidate 放行媒体播放器/视频页/未知游戏进程，直接跳过工作聊天浏览页面', () => {
  const policy = DEFAULT_WATCH_POLICY
  assert.equal(prefilterWatchCandidate(policy, 'ApplicationFrameHost', '媒体播放器').candidate, true)
  assert.equal(prefilterWatchCandidate(policy, 'chrome', '【4K】风景 - 哔哩哔哩_bilibili').candidate, true)
  assert.equal(prefilterWatchCandidate(policy, 'eldenring', 'ELDEN RING').candidate, true)
  assert.equal(prefilterWatchCandidate(policy, 'chrome', 'dsh docker napcat — DeepSeek Harness - Google Chrome').candidate, false)
  assert.equal(prefilterWatchCandidate(policy, 'Weixin', '微信').candidate, false)
  assert.equal(prefilterWatchCandidate(policy, 'wps', '报销单.xlsx').candidate, false)
  const whitelisted = normalizeWatchPolicy({ allowProcesses: ['Weixin'] })
  assert.equal(isPolicyWhitelisted(whitelisted, 'Weixin', '微信'), true)
  assert.equal(prefilterWatchCandidate(whitelisted, 'Weixin', '微信').candidate, true)
})

test('watch policy 持久化读写与归一化', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-watch-policy-'))
  try {
    const file = join(dir, 'policy.json')
    assert.deepEqual(loadWatchPolicySync(file), DEFAULT_WATCH_POLICY)
    saveWatchPolicySync(file, normalizeWatchPolicy({ scenes: ['game', 'VIDEO', 'bogus'], allowProcesses: ['Weixin', 'Weixin', ''], allowTitles: ['哔哩哔哩'] }))
    const loaded = loadWatchPolicySync(file)
    assert.deepEqual(loaded.scenes, ['game', 'video'])
    assert.deepEqual(loaded.allowProcesses, ['Weixin'])
    assert.deepEqual(loaded.allowTitles, ['哔哩哔哩'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
