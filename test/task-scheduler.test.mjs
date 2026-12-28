import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const flush = async () => {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

function mockController() {
  const calls = { ensured: [], created: [], prompts: [], cancels: [] }
  const controller = {
    create(request) { calls.created.push(request); return { sessionId: request.sessionId } },
    prompt(request, signal) {
      assert.ok(signal instanceof AbortSignal, '真实 sessionController.prompt 要求 AbortSignal，不能缺参数')
      calls.prompts.push(request)
      return { accepted: true }
    },
    cancel(request) { calls.cancels.push(request); return { accepted: true } },
  }
  const ensureSession = async (_controller, sessionId) => { calls.ensured.push(sessionId) }
  return { controller, ensureSession, calls }
}

async function setupRunner(options = {}) {
  const { TaskStore, TaskRunner, TASK_SESSION_ID } = await import('../lib/task-scheduler.js')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-task-test-'))
  const store = new TaskStore(join(dir, 'companion-tasks.json'))
  store.loadSync()
  const mock = mockController()
  const notifications = []
  let now = 10_000
  const runner = new TaskRunner({
    store,
    controller: () => mock.controller,
    sessionId: TASK_SESSION_ID,
    ensureSession: mock.ensureSession,
    notify: (task, outcome) => { notifications.push({ task, outcome }) },
    now: () => now,
    createId: (() => { let n = 0; return () => 'task-test-' + (++n) })(),
    createRequestId: (() => { let n = 0; return () => 'req-test-' + (++n) })(),
    cancelWaitMs: 500,
    ...options,
  })
  const setNow = (value) => { now = value }
  return { dir, store, runner, mock, notifications, setNow, TASK_SESSION_ID }
}

async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true })
}

test('任务调度：派发走官方 sessionController prompt(queue)，事件流跟踪步骤与真实 CUA 证据，完成后通知一次', async () => {
  const { dir, store, runner, mock, notifications, TASK_SESSION_ID } = await setupRunner()
  try {
    const task = runner.enqueue({ prompt: '请打开记事本并输入你好', title: '打开记事本', source: 'voice' })
    assert.equal(task.status, 'queued')
    await flush()
    assert.equal(mock.calls.ensured.length, 1)
    assert.equal(mock.calls.prompts.length, 1)
    assert.equal(mock.calls.prompts[0].sessionId, TASK_SESSION_ID)
    assert.equal(mock.calls.prompts[0].mode, 'queue')
    assert.equal(mock.calls.prompts[0].content[0].text, '请打开记事本并输入你好')
    assert.equal(runner.activeTaskId, task.id)
    assert.equal(store.get(task.id).status, 'running')

    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/start', time: 10_100, data: { turn: 1 } })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'tool/call', time: 10_200,
      data: { callId: 'call-1', name: 'cua_run_code', arguments: JSON.stringify({ code: 'await cua.click(...)' }) },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'tool/ptc-dispatch-start', time: 10_300,
      data: { rootCallId: 'call-1', parentCallId: 'call-1', subCallId: 'call-1:ptc:1', name: 'cua', arguments: { code: 'click' } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'tool/ptc-dispatch', time: 10_800,
      data: { rootCallId: 'call-1', parentCallId: 'call-1', subCallId: 'call-1:ptc:1', name: 'cua', arguments: { code: 'click' }, isError: false, content: [{ type: 'text', text: 'clicked' }] },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'tool/result', time: 10_900,
      data: { turn: 1, step: 1, message: { toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: '程序执行完成' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 11_000,
      data: { message: { content: [{ type: 'text', text: '已经打开记事本，并输入了“你好”。' }] } },
    })
    let current = store.get(task.id)
    assert.equal(current.status, 'running')
    assert.equal(current.result, '已经打开记事本，并输入了“你好”。')
    assert.equal(current.cua.requested, 1)
    assert.equal(current.cua.succeeded, 1)
    assert.equal(current.cua.hasSuccessfulCua, true)
    const cuaStep = current.steps.find(step => step.id === 'call-1:ptc:1')
    assert.equal(cuaStep?.status, 'ok')
    assert.equal(cuaStep?.kind, 'cua')
    const outerStep = current.steps.find(step => step.id === 'call-1')
    assert.equal(outerStep?.status, 'ok')

    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 11_100, data: { turn: 1, reason: { kind: 'completed' } } })
    current = store.get(task.id)
    assert.equal(current.status, 'completed')
    assert.equal(current.result, '已经打开记事本，并输入了“你好”。')
    assert.equal(current.notified, true)
    assert.equal(runner.activeTaskId, null)
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].outcome, 'completed')
    assert.equal(notifications[0].task.id, task.id)
  } finally {
    await cleanup(dir)
  }
})

test('任务失败：官方权限错误被归类并保留下一步；CUA 失败回执计入证据', async () => {
  const { dir, store, runner, notifications, TASK_SESSION_ID } = await setupRunner()
  try {
    const task = runner.enqueue({ prompt: '帮我关掉微信', title: '关闭微信' })
    await flush()
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'tool/ptc-dispatch', time: 20_000,
      data: { subCallId: 'p1', name: 'cua', arguments: {}, isError: true, content: [{ type: 'text', text: 'APP_ACCESS_DENIED: app not granted' }] },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'turn/end', time: 20_100,
      data: { reason: { kind: 'error', error: { code: 'APP_ACCESS_DENIED', message: 'APP_ACCESS_DENIED: app not granted' } } },
    })
    const current = store.get(task.id)
    assert.equal(current.status, 'failed')
    assert.equal(current.cua.failed, 1)
    assert.equal(current.cua.hasSuccessfulCua, false)
    assert.match(current.cua.lastError, /APP_ACCESS_DENIED/)
    assert.equal(current.errorCode, 'APP_ACCESS_DENIED')
    assert.match(current.errorNextStep, /授权/)
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].outcome, 'failed')
  } finally {
    await cleanup(dir)
  }
})

test('取消：等官方 turn/end 才结束，旧轮迟到正文和工具事件全部静音，且不会与新任务重叠', async () => {
  const { dir, store, runner, mock, notifications, TASK_SESSION_ID } = await setupRunner()
  try {
    const first = runner.enqueue({ prompt: '打开浏览器', title: '打开浏览器' })
    await flush()
    assert.equal(store.get(first.id).status, 'running')
    const second = runner.enqueue({ prompt: '然后打开计算器', title: '打开计算器' })
    await flush()
    assert.equal(store.get(second.id).status, 'queued', '同一时刻只跑一个桌面任务，第二个排队')
    assert.equal(mock.calls.prompts.length, 1)

    const cancelling = runner.cancelTask(first.id)
    await flush()
    assert.equal(mock.calls.cancels.length, 1)
    assert.equal(store.get(first.id).status, 'running', '官方 turn 还没结束，仍在收敛')
    assert.equal(store.get(second.id).status, 'queued', '取消后必须等 turn/end，不能立即派发下一个')
    assert.equal(mock.calls.prompts.length, 1)

    // 取消请求之后旧轮迟到的回复/工具调用
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 30_000,
      data: { message: { content: [{ type: 'text', text: '旧任务的迟到回复，不该被记录' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'tool/call', time: 30_050, data: { callId: 'late', name: 'cua', arguments: '{}' } })
    assert.equal(store.get(first.id).result, undefined)
    assert.equal(store.get(first.id).steps.length, 0)

    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 30_100, data: { reason: { kind: 'aborted' } } })
    const result = await cancelling
    await flush()
    assert.equal(result.ok, true)
    assert.equal(store.get(first.id).status, 'cancelled')
    assert.equal(store.get(first.id).result, undefined)
    assert.equal(notifications.length, 0, '用户主动取消不播报完成/失败通知')
    // 旧轮结束后才派发第二个任务
    assert.equal(mock.calls.prompts.length, 2)
    assert.equal(store.get(second.id).status, 'running')
    assert.equal(mock.calls.prompts[1].content[0].text, '然后打开计算器')
  } finally {
    await cleanup(dir)
  }
})

test('改口：运行中收到新要求先取消旧轮并等 turn/end，再把新要求追加到同一任务重新派发；旧轮迟到正文不污染', async () => {
  const { dir, store, runner, mock, notifications, TASK_SESSION_ID } = await setupRunner()
  try {
    const task = runner.enqueue({ prompt: '打开记事本写周报', title: '写周报' })
    await flush()
    const revising = runner.reviseTask(task.id, '改成打开计算器')
    await flush()
    assert.equal(mock.calls.cancels.length, 1)
    assert.equal(store.get(task.id).status, 'running')
    assert.equal(store.get(task.id).prompt, '打开记事本写周报', '旧轮结束前不能改正在执行的 prompt')
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 40_000,
      data: { message: { content: [{ type: 'text', text: '还在写旧周报' }] } },
    })
    assert.equal(store.get(task.id).result, undefined)
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 40_100, data: { reason: { kind: 'aborted' } } })
    const result = await revising
    await flush()
    assert.equal(result.ok, true)
    const afterRevise = store.get(task.id)
    assert.equal(afterRevise.attempts, 2)
    assert.equal(afterRevise.status, 'running')
    assert.match(afterRevise.prompt, /打开记事本写周报/)
    assert.match(afterRevise.prompt, /【用户补充 \/ 修改要求】改成打开计算器/)
    assert.deepEqual(afterRevise.revisions, ['改成打开计算器'])
    assert.equal(mock.calls.prompts.length, 2)
    assert.match(mock.calls.prompts[1].content[0].text, /改成打开计算器/)
    assert.notEqual(mock.calls.prompts[0].requestId, mock.calls.prompts[1].requestId)

    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 40_500,
      data: { message: { content: [{ type: 'text', text: '旧周报残留' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 41_000,
      data: { message: { content: [{ type: 'text', text: '已经改成打开计算器了。' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 41_100, data: { reason: { kind: 'completed' } } })
    assert.equal(store.get(task.id).status, 'completed')
    assert.equal(store.get(task.id).result, '已经改成打开计算器了。')
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].outcome, 'completed')
  } finally {
    await cleanup(dir)
  }
})

test('暂停/继续/重试：暂停保留任务，继续重新入队执行；失败后可重试', async () => {
  const { dir, store, runner, mock, TASK_SESSION_ID } = await setupRunner()
  try {
    const task = runner.enqueue({ prompt: '整理桌面图标', title: '整理桌面' })
    await flush()
    const pausing = runner.pauseTask(task.id)
    await flush()
    assert.equal(mock.calls.cancels.length, 1)
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 50_000, data: { reason: { kind: 'aborted' } } })
    const pausedResult = await pausing
    await flush()
    assert.equal(pausedResult.ok, true)
    assert.equal(store.get(task.id).status, 'paused')
    assert.equal(runner.activeTaskId, null)

    const resumed = await runner.resumeTask(task.id)
    await flush()
    assert.equal(resumed.ok, true)
    assert.equal(store.get(task.id).status, 'running')
    assert.equal(store.get(task.id).attempts, 2)
    assert.equal(mock.calls.prompts.length, 2)

    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 50_200, data: { reason: { kind: 'error', error: { message: '超时了 timeout' } } } })
    assert.equal(store.get(task.id).status, 'failed')
    assert.equal(store.get(task.id).errorCode, 'TIMEOUT')
    const retried = await runner.retryTask(task.id)
    await flush()
    assert.equal(retried.ok, true)
    assert.equal(store.get(task.id).status, 'running')
    assert.equal(store.get(task.id).attempts, 3)
    assert.equal(store.get(task.id).error, undefined)
  } finally {
    await cleanup(dir)
  }
})

test('持久化：重启后 running/waiting 改成 paused 并提示可继续/重试，queued 保留；任务文件可读', async () => {
  const { TaskStore, TASK_SESSION_ID } = await import('../lib/task-scheduler.js')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-task-store-'))
  try {
    const file = join(dir, 'companion-tasks.json')
    const write = async (task) => {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      raw.tasks.push(task)
      await writeFile(file, JSON.stringify(raw), 'utf8')
    }
    await writeFile(file, JSON.stringify({ version: 1, tasks: [] }), 'utf8')
    const base = { createdAt: 1, updatedAt: 2, attempts: 1, progress: 'x', steps: [], cua: { requested: 0, succeeded: 0, failed: 0, hasSuccessfulCua: false }, source: 'tool', prompt: 'p', title: 't' }
    await write({ ...base, id: 'a', status: 'running', sessionId: TASK_SESSION_ID })
    await write({ ...base, id: 'b', status: 'waiting' })
    await write({ ...base, id: 'c', status: 'queued' })
    await write({ ...base, id: 'd', status: 'paused' })
    const store = new TaskStore(file, () => 99_999)
    store.loadSync()
    const tasks = new Map(store.list().map(t => [t.id, t]))
    assert.equal(tasks.get('a').status, 'paused')
    assert.match(tasks.get('a').note, /重启/)
    assert.equal(tasks.get('a').endedAt, 99_999)
    assert.equal(tasks.get('b').status, 'paused')
    assert.match(tasks.get('b').note, /重启/)
    assert.equal(tasks.get('c').status, 'queued')
    assert.equal(tasks.get('d').status, 'paused')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.version, 1)
    assert.equal(saved.tasks.find(t => t.id === 'a').status, 'paused')
  } finally {
    await cleanup(dir)
  }
})

test('TaskRunner 重启恢复：持久化里的 paused 任务不会自动重放，resumeTask 才继续', async () => {
  const { TaskStore, TaskRunner, TASK_SESSION_ID } = await import('../lib/task-scheduler.js')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-task-recover-'))
  try {
    const file = join(dir, 'companion-tasks.json')
    const store1 = new TaskStore(file)
    store1.loadSync()
    store1.add({
      id: 'task-r', title: '重启任务', prompt: '继续做完', status: 'paused', createdAt: 1, updatedAt: 2, attempts: 1,
      progress: '已暂停', steps: [], cua: { requested: 0, succeeded: 0, failed: 0, hasSuccessfulCua: false }, source: 'voice',
    })
    const mock = mockController()
    const store2 = new TaskStore(file)
    const runner = new TaskRunner({ store: store2, controller: () => mock.controller, sessionId: TASK_SESSION_ID, ensureSession: mock.ensureSession })
    store2.loadSync()
    runner.resumeQueue()
    await flush()
    assert.equal(mock.calls.prompts.length, 0, 'paused 任务不自动重放，避免重复操作电脑')
    assert.equal(store2.get('task-r').status, 'paused')
    const res = await runner.resumeTask('task-r')
    await flush()
    assert.equal(res.ok, true)
    assert.equal(store2.get('task-r').status, 'running')
    assert.equal(mock.calls.prompts.length, 1)
  } finally {
    await cleanup(dir)
  }
})

test('等待态：官方 wait 返回 input-required 时任务标记 waiting，审批/回答后仍由 turn/end 正常收尾', async () => {
  const { TaskStore, TaskRunner, TASK_SESSION_ID } = await import('../lib/task-scheduler.js')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-task-waiting-'))
  try {
    const store = new TaskStore(join(dir, 'tasks.json'))
    store.loadSync()
    const calls = { prompts: [], cancels: [] }
    let signalWaitInput
    let waitCount = 0
    const controller = {
      prompt: async (request) => { calls.prompts.push(request); return { accepted: true } },
      cancel: async (request) => { calls.cancels.push(request); return { accepted: true } },
      wait: (request, signal) => {
        waitCount += 1
        if (waitCount === 1) {
          return new Promise((resolve) => { signalWaitInput = () => resolve({ reason: 'input-required', state: {}, output: {} }) })
        }
        return new Promise((resolve) => {
          if (signal?.aborted) resolve({ reason: 'timeout', state: {}, output: {} })
          else signal?.addEventListener('abort', () => resolve({ reason: 'timeout', state: {}, output: {} }), { once: true })
        })
      },
    }
    const runner = new TaskRunner({ store, controller: () => controller, sessionId: TASK_SESSION_ID, ensureSession: async () => {}, cancelWaitMs: 200 })
    const task = runner.enqueue({ prompt: '需要确认的任务', title: '需要确认' })
    await flush()
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/start', time: 1, data: { turn: 1 } })
    await flush()
    assert.equal(waitCount, 1, '收到 turn/start 后才开始 wait 观察')
    signalWaitInput()
    await flush()
    assert.equal(store.get(task.id).status, 'waiting')
    assert.match(store.get(task.id).note, /等待/)
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 2,
      data: { message: { content: [{ type: 'text', text: '已完成需要确认的操作。' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 3, data: { reason: { kind: 'completed' } } })
    await flush()
    assert.equal(store.get(task.id).status, 'completed')
    assert.equal(store.get(task.id).result, '已完成需要确认的操作。')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('口头完成但没有任何工具调用：结果保留但 note 明确提示没有执行证据', async () => {
  const { dir, store, runner, TASK_SESSION_ID } = await setupRunner()
  try {
    const task = runner.enqueue({ prompt: '帮我打开记事本', title: '打开记事本' })
    await flush()
    runner.handleSessionEvent(TASK_SESSION_ID, {
      type: 'assistant/message', time: 60_000,
      data: { message: { content: [{ type: 'text', text: '已经帮你打开记事本了。' }] } },
    })
    runner.handleSessionEvent(TASK_SESSION_ID, { type: 'turn/end', time: 60_100, data: { reason: { kind: 'completed' } } })
    const done = store.get(task.id)
    assert.equal(done.status, 'completed')
    assert.equal(done.cua.requested, 0)
    assert.equal(done.steps.length, 0)
    assert.match(done.note, /没有调用任何工具/)
  } finally {
    await cleanup(dir)
  }
})
