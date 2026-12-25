import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLocalKws, keywordLinesFor } from '../lib/kws.js'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const modelDir = join(dirname(require.resolve('dsh-orb-kws/package.json')), 'kws')

test('KWS 唤醒词转 token：小鲸鱼/小金鱼/小京鱼都能生成关键词行', () => {
  const lines = keywordLinesFor(['小鲸鱼', '小金鱼', '小京鱼', '小鲸鱼🙂好'], modelDir)
  assert.equal(lines.length, 3)
  assert.ok(lines[0].includes('@小鲸鱼'))
  assert.ok(lines[1].includes('@小金鱼'))
  assert.ok(lines[2].includes('@小京鱼'))
  assert.ok(lines.every(line => line.split(' ').length >= 6))
})

test('本地 KWS 可初始化并能处理静音帧不误触发', () => {
  const kws = createLocalKws({ wakeWords: '小鲸鱼,小金鱼,小京鱼' })
  try {
    const info = kws.info()
    assert.equal(info.enabled, true)
    assert.deepEqual(info.phrases, ['小鲸鱼', '小金鱼', '小京鱼'])
    const silence = Buffer.alloc(3200)
    for (let i = 0; i < 20; i += 1) assert.equal(kws.feed(silence), null)
  } finally {
    kws.close()
  }
})

test('wakeWord 为空时本地 KWS 不启用', () => {
  const kws = createLocalKws({ wakeWords: '' })
  assert.equal(kws.info().enabled, false)
  assert.match(kws.info().reason ?? '', /wakeWord/)
  assert.equal(kws.feed(Buffer.alloc(3200)), null)
  kws.close()
})
