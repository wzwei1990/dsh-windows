import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listWindows } from '../lib/windows.js'

test('listWindows 返回带标题的窗口', async () => {
  const rows = await listWindows()
  assert.ok(Array.isArray(rows))
  for (const row of rows) {
    assert.equal(typeof row.title, 'string')
    assert.notEqual(row.title, '')
    assert.equal(typeof row.process, 'string')
  }
})
