import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickTargetWindow } from '../lib/wininfo.js'

test('pickTargetWindow 优先选择最大的可见媒体播放器窗口，并映射 Windows 媒体播放器 CUA appId', () => {
  const windows = [
    { process: 'chrome', title: 'Chrome', width: 2560, height: 1400 },
    { process: 'vlc', title: 'sample.mkv - VLC', width: 800, height: 500 },
    { process: 'Microsoft.Media.Player', title: '媒体播放器', width: 1600, height: 900 },
  ]
  const picked = pickTargetWindow(windows, { process: 'chrome', title: 'Chrome' })
  assert.equal(picked.process, 'Microsoft.Media.Player')
  assert.equal(picked.title, '媒体播放器')
  assert.equal(picked.cuaAppId, 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic')
})

test('pickTargetWindow 没有媒体播放器窗口时回退前台窗口', () => {
  const picked = pickTargetWindow([
    { process: 'chrome', title: 'Chrome', width: 2000, height: 1000 },
    { process: 'notepad++', title: 'notes', width: 800, height: 500 },
  ], { process: 'chrome', title: 'Chrome - video' })
  assert.equal(picked.process, 'chrome')
  assert.equal(picked.title, 'Chrome - video')
  assert.equal(picked.cuaAppId, undefined)
})
