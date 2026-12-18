import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WatchLog } from '../lib/watchlog.js'

test('WatchLog 按时间记录画面/声音，format 带时间戳与类型并保留末尾', () => {
  const log = new WatchLog(10, 1000)
  const t = new Date(2026, 11, 18, 14, 0, 0).getTime()
  log.add('observe', '画面：开场', t)
  log.add('audio', '声音：故事开始了', t + 1000)
  const text = log.format()
  assert.match(text, /画面：开场/)
  assert.match(text, /声音：故事开始了/)
  assert.match(text, /14:00:00/)
  for (let i = 0; i < 9; i += 1) log.add('observe', i === 8 ? '画面：第二幕' : '画面：经过 ' + String(i), t + 2000 + i)
  const limited = log.format()
  assert.equal(limited.includes('开场'), false)
  assert.match(limited, /第二幕/)
  assert.match(limited, /故事开始了/)
})

test('WatchLog 忽略空白并限制总字符数', () => {
  const log = new WatchLog(10, 1000)
  log.add('observe', '   ')
  assert.equal(log.entries.length, 0)
  log.add('observe', 'a'.repeat(600).slice(0, 500))
  log.add('audio', 'b'.repeat(500))
  const total = log.entries.reduce((sum, item) => sum + item.text.length, 0)
  assert.ok(total <= 1000)
  assert.equal(log.entries.length, 2)
})
