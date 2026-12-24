import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vadStep } from '../lib/vad.js'
import { parseDshowAudioDevices } from '../lib/mic.js'

const options = { threshold: 0.02, silenceMs: 800 }
let state = { speaking: false, silenceFor: 0 }

const a = vadStep(state, 0.1, 100, options)
assert.equal(a.started, true)
state = a.state
for (let i = 0; i < 7; i += 1) state = vadStep(state, 0.001, 100, options).state
const end = vadStep(state, 0.001, 100, options)
assert.equal(end.ended, true)
console.log('vad ok')

test('parseDshowAudioDevices 只提取 DirectShow 音频设备（忽略视频/Alternative name）', () => {
  const output = [
    '[dshow @ 000] DirectShow video devices (some may be both video and audio devices)',
    '[dshow @ 000]  "HD User Facing"',
    '[dshow @ 000]     Alternative name "@device_pnp_\\\\?\\usb#vid_0408"',
    '[dshow @ 000] DirectShow audio devices',
    '[dshow @ 000]  "麦克风阵列 (Realtek(R) Audio)"',
    '[dshow @ 000]     Alternative name "@device_cm_{33D9A762}"',
    '[dshow @ 000]  "USB Mic"',
    'dummy: Immediate exit requested',
  ].join('\n')
  assert.deepEqual(parseDshowAudioDevices(output), ['麦克风阵列 (Realtek(R) Audio)', 'USB Mic'])
  assert.deepEqual(parseDshowAudioDevices(''), [])
})
