import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LongTermStore } from '../lib/longterm.js'

test('LongTermStore 记住偏好/事实，去重并按关键词召回；可删除和重启恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-longterm-'))
  try {
    const file = join(dir, 'companion-longterm.json')
    const store = new LongTermStore(file)
    store.loadSync()
    const pref = store.remember({ text: '用户喜欢看古建筑 3D 场景还原和园林航拍', kind: 'preference', importance: 5 })
    const fact = store.remember({ text: '用户最爱的视频 UP 主是数字生命卡兹克', kind: 'fact', importance: 4 })
    assert.ok(pref && fact)
    assert.equal(store.count(), 2)
    // 完全相同内容不重复增长
    store.remember({ text: '用户喜欢看古建筑 3D 场景还原和园林航拍', kind: 'preference', importance: 5 })
    assert.equal(store.count(), 2)
    const hits = store.recall('古建筑 园林', { limit: 3 })
    assert.equal(hits[0].id, pref.id)
    assert.match(store.format(hits), /古建筑/)
    const episode = store.remember({ text: '[15:46] 画面：石拱门废墟\n[15:47] 画面：正大光明殿\n[15:48] 画面：湖心岛航拍', kind: 'episode', title: '媒体播放器', importance: 4 })
    assert.ok(episode)
    assert.equal(store.recall('湖心岛', { limit: 2 })[0].kind, 'episode')
    const reloaded = new LongTermStore(file)
    reloaded.loadSync()
    assert.equal(reloaded.count(), 3)
    assert.equal(reloaded.forget(pref.id), true)
    assert.equal(reloaded.count(), 2)
    assert.equal(reloaded.forget('no-such-id'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LongTermStore 满容量时优先淘汰低重要度旧记忆，保留高重要度偏好', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-longterm-cap-'))
  try {
    const store = new LongTermStore(join(dir, 'companion-longterm.json'), 20)
    store.remember({ text: '重要的偏好：喜欢古建筑', kind: 'preference', importance: 5, at: 1 })
    for (let i = 0; i < 30; i += 1) {
      store.remember({ text: '普通印象 ' + String(i), kind: 'observation', importance: 2, at: 1000 + i })
    }
    assert.equal(store.count(), 20)
    assert.ok(store.entries.some(entry => entry.text === '重要的偏好：喜欢古建筑'))
    assert.equal(store.entries.some(entry => entry.text === '普通印象 0'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LongTermStore 自动捕获的 pending 记录可标记为已同步到 mnemon', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-longterm-pending-'))
  try {
    const file = join(dir, 'companion-longterm.json')
    const store = new LongTermStore(file)
    const a = store.remember({ text: '用户喜欢古建筑', kind: 'preference', pending: true })
    const b = store.remember({ text: '用户看了古建筑视频', kind: 'episode', pending: true })
    assert.equal(store.pendingEntries().length, 2)
    store.markSynced([a.id])
    assert.equal(store.pendingEntries().length, 1)
    assert.equal(store.pendingEntries()[0].id, b.id)
    const reloaded = new LongTermStore(file)
    reloaded.loadSync()
    assert.equal(reloaded.pendingEntries().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LongTermStore.upsertEpisode 同一视频标题在窗口期内覆盖旧回忆，不重复堆积', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-longterm-episode-'))
  try {
    const store = new LongTermStore(join(dir, 'companion-longterm.json'))
    const first = store.upsertEpisode({ title: '媒体播放器', text: '第一版摘要：看完了古建筑视频', at: 1000 })
    assert.ok(first)
    const second = store.upsertEpisode({ title: '媒体播放器', text: '更新版摘要：古建筑 + 园林航拍', at: 2000 })
    assert.equal(second.id, first.id)
    assert.equal(store.entries.filter(entry => entry.kind === 'episode').length, 1)
    assert.match(store.entries[0].text, /古建筑 \+ 园林航拍/)
    // 超过窗口期应作为新的回忆
    store.upsertEpisode({ title: '媒体播放器', text: '第二天看的新视频', at: 2000 + 3 * 60 * 60 * 1000 })
    assert.equal(store.entries.filter(entry => entry.kind === 'episode').length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
