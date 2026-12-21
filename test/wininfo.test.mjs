import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMediaWindow, isTargetWindowMatch, resolveWindowQuery } from '../lib/wininfo.js'

test('resolveWindowQuery 按用户命令匹配标题/进程，标题精确优先，并映射 Windows 媒体播放器 CUA appId', () => {
  const windows = [
    { process: 'chrome', title: 'Chrome', width: 2560, height: 1400 },
    { process: 'chrome', title: '哔哩哔哩 - Google Chrome', width: 1800, height: 1000 },
    { process: 'ApplicationFrameHost', title: '媒体播放器', width: 1600, height: 900 },
    { process: 'vlc', title: 'sample.mkv - VLC', width: 800, height: 500 },
  ]
  const player = resolveWindowQuery('媒体播放器', windows)
  assert.equal(player.length, 1)
  assert.equal(player[0].process, 'ApplicationFrameHost')
  assert.equal(player[0].cuaAppId, 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic')
  const bili = resolveWindowQuery('哔哩哔哩', windows)
  assert.equal(bili[0].title, '哔哩哔哩 - Google Chrome')
  const vlc = resolveWindowQuery('vlc', windows)
  assert.equal(vlc[0].process, 'vlc')
  assert.equal(resolveWindowQuery('no-such-window', windows).length, 0)
  assert.equal(resolveWindowQuery('  ', windows).length, 0)
})

test('isMediaWindow 识别媒体播放器/视频页面，不把普通浏览器页面算进陪看时间线', () => {
  assert.equal(isMediaWindow('ApplicationFrameHost', '媒体播放器'), true)
  assert.equal(isMediaWindow('Microsoft.Media.Player', ''), true)
  assert.equal(isMediaWindow('vlc', 'sample.mkv'), true)
  assert.equal(isMediaWindow('chrome', '【4K】风景喷泉 - 哔哩哔哩_bilibili'), true)
  assert.equal(isMediaWindow('chrome', 'dsh docker napcat — DeepSeek Harness - Google Chrome'), false)
  assert.equal(isMediaWindow('powershell', '管理员: Windows PowerShell'), false)
})

test('isTargetWindowMatch 只认用户指定的窗口；最小化回退到 Chrome 时不算陪看目标', () => {
  const player = { process: 'ApplicationFrameHost', title: '媒体播放器', cuaAppId: 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic' }
  assert.equal(isTargetWindowMatch('ApplicationFrameHost', '媒体播放器', player), true)
  assert.equal(isTargetWindowMatch('chrome', 'dsh docker napcat — DeepSeek Harness - Google Chrome', player), false)
  assert.equal(isTargetWindowMatch('ApplicationFrameHost', '设置', player), false)
  const chromeWindow = { process: 'chrome', title: '哔哩哔哩 - Google Chrome' }
  assert.equal(isTargetWindowMatch('chrome', '哔哩哔哩 - Google Chrome', chromeWindow), true)
})
