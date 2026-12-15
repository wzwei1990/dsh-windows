import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../lib/config.js'
import { LiveConfig, parseWindowsBlock } from '../lib/liveconfig.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const YAML = `# test
- id: dsh-windows
  name: dsh-windows
  config:
    enabled: true
    proactiveEnabled: false
    voiceEnabled: true
    quietHours: 00:00-08:00
    persona: '你好：陪伴'
    blockedProcesses: keepass.exe,1password.exe
- insert:
    - id: next
`

test('parseWindowsBlock 解析扁平配置与引号', () => {
  const block = parseWindowsBlock(YAML)
  assert.equal(block.enabled, 'true')
  assert.equal(block.proactiveEnabled, 'false')
  assert.equal(block.persona, '你好：陪伴')
  assert.equal(block.quietHours, '00:00-08:00')
  assert.equal(block.blockedProcesses, 'keepass.exe,1password.exe')
  assert.equal('next' in block, false)
})

test('LiveConfig 首次读取会采用磁盘新配置，并在文件变化后热更新', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-windows-live-'))
  const oldDir = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = dir
  try {
    const file = join(dir, 'cordis.patch.yml')
    await writeFile(file, YAML, 'utf8')
    const live = new LiveConfig(resolveConfig({ enabled: false, proactiveEnabled: false }))
    const first = live.get()
    assert.equal(first.enabled, true)
    assert.equal(first.proactiveEnabled, false)
    assert.equal(first.persona, '你好：陪伴')
    assert.equal(first.blockedProcesses, 'keepass.exe,1password.exe')

    await sleep(20)
    await writeFile(file, YAML.replace('proactiveEnabled: false', 'proactiveEnabled: true').replace('voiceEnabled: true', 'voiceEnabled: false'), 'utf8')
    await sleep(550)
    const second = live.get()
    assert.equal(second.proactiveEnabled, true)
    assert.equal(second.voiceEnabled, false)
  } finally {
    if (oldDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = oldDir
    await rm(dir, { recursive: true, force: true })
  }
})
