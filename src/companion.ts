import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'

export interface CompanionHandle {
  agent: { followup(message: unknown): Promise<unknown>; whenIdle?(): Promise<unknown>; session?: { id?: unknown } }
  sessionId: string
  cwd: string
}

export function companionWorkspace(root: string): string {
  return join(root, 'windows-companion')
}

/** 创建/恢复 dsh-windows 自己的 companion 会话（不走 dsh-napcat）。 */
export async function ensureCompanionAgent(
  ctx: Context,
  opts: { root: string; provider?: string; model?: string; preset?: string; log?: (message: string) => void },
): Promise<CompanionHandle | undefined> {
  const cwd = companionWorkspace(opts.root)
  await mkdir(join(cwd, 'frames'), { recursive: true })
  await mkdir(join(cwd, 'audio'), { recursive: true })
  await mkdir(join(cwd, 'notes'), { recursive: true })

  const host = ctx as unknown as {
    agents?: {
      get?(id: unknown): unknown
      resume?(options: unknown): Promise<CompanionHandle>
      create?(options: unknown): Promise<CompanionHandle>
    }
    agentDefaultModel?: { currentSelection?(): { provider?: string; model?: string; reasoningEffort?: string } | undefined }
    sessionPersistence?: { stat?(id: unknown): Promise<unknown> }
    agentPresets?: { mount?(target: unknown, id?: string): Promise<unknown> }
  }
  const agents = host.agents
  if (agents?.resume === undefined || agents.create === undefined) {
    opts.log?.('宿主没有 agents，无法创建 companion 会话')
    return undefined
  }
  const sessionId = String(SessionId('windows-companion'))
  const live = agents.get?.(sessionId) as CompanionHandle['agent'] | undefined
  if (live !== undefined) return { agent: live, sessionId, cwd }

  const selection = host.agentDefaultModel?.currentSelection?.()
  const provider = opts.provider?.trim() !== '' && opts.provider !== undefined ? opts.provider : selection?.provider
  const model = opts.model?.trim() !== '' && opts.model !== undefined ? opts.model : selection?.model
  if (provider === undefined || model === undefined) {
    opts.log?.('没有可用模型，无法创建 companion 会话（先配 DSH 默认模型）')
    return undefined
  }
  const agentOptions = { provider, model, ...(selection?.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }) }
  const preset = opts.preset?.trim() !== '' && opts.preset !== undefined ? opts.preset : undefined
  const setup = async (agentCtx: unknown): Promise<void> => {
    if (preset !== undefined && host.agentPresets?.mount !== undefined) {
      await host.agentPresets.mount(agentCtx, preset).catch(() => undefined)
    }
  }
  const exists = host.sessionPersistence?.stat === undefined ? false : (await host.sessionPersistence.stat(sessionId).catch(() => undefined)) !== undefined
  const meta = { cwd, ...(preset === undefined ? {} : { agentPreset: preset }) }
  const handle = exists
    ? await agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
    : await agents.create({ sessionId, meta, agentOptions, setup })
  return { agent: handle.agent, sessionId, cwd }
}

export async function askCompanion(handle: CompanionHandle, prompt: string, imagePath?: string, ctx?: Context): Promise<void> {
  const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }]
  if (imagePath !== undefined && ctx !== undefined) {
    try {
      const data = await readFile(imagePath)
      const attachments = (ctx as unknown as { get?(name: string): unknown; attachments?: unknown }).get?.('attachments')
        ?? (ctx as unknown as { attachments?: unknown }).attachments
      const saveImage = (attachments as { saveImage?(input: { data: Buffer; mediaType: string; name?: string }): Promise<unknown> } | undefined)?.saveImage
      if (saveImage !== undefined) {
        const attachment = await saveImage({ data, mediaType: 'image/png', name: 'companion-frame.png' })
        content.push({ type: 'image', attachment })
      }
    } catch {
      // 附图失败退回纯文字
    }
  }
  await handle.agent.followup(createUserMessage({
    content: content as never,
    source: { kind: 'user' },
  }))
}
