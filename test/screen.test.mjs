import assert from 'node:assert/strict'
import { test } from 'node:test'
import { screenChangeScore } from '../lib/screen.js'

test('screenChangeScore：相同网格 0，全黑到全白 1，空/长度不一致按最大变化处理', () => {
  const dark = Array(64).fill(0)
  const bright = Array(64).fill(255)
  assert.equal(screenChangeScore(dark, dark), 0)
  assert.equal(screenChangeScore(dark, bright), 1)
  assert.equal(screenChangeScore([], []), 1)
  assert.equal(screenChangeScore([0, 0], [0]), 1)
  const half = Array(64).fill(128)
  assert.equal(screenChangeScore(dark, half), 0.502)
})
