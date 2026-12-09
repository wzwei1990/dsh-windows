import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vadStep } from '../lib/vad.js'

const options = { threshold: 0.02, silenceMs: 800 }
let state = { speaking: false, silenceFor: 0 }

const a = vadStep(state, 0.1, 100, options)
assert.equal(a.started, true)
state = a.state
for (let i = 0; i < 7; i += 1) state = vadStep(state, 0.001, 100, options).state
const end = vadStep(state, 0.001, 100, options)
assert.equal(end.ended, true)
console.log('vad ok')
