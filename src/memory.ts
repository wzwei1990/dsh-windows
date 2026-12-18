/** 陪伴事件记忆：本地 JSONL 滚动记录，不保存截图，只保存观察摘要和说过的话。 */

import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface MemoryEntry {
  at: number
  kind: 'voice' | 'system' | 'emit' | 'observe' | 'proactive' | 'text'
  process?: string
  title?: string
  scene?: string
  activity?: string
  notable?: string
  line?: string
  mood?: string
  speakScore?: number
  memory?: string
  transcript?: string
  spoke?: boolean
}

const FILE_MAX_BYTES = 1024 * 1024
const FILE_KEEP_ROWS = 300
const MEMORY_KEEP = 60

export class MemoryStore {
  readonly file: string
  entries: MemoryEntry[] = []
  private compacting = false
  private loading: Promise<void> | undefined

  constructor(root: string) {
    this.file = join(root, 'companion-events.jsonl')
  }

  load(max = MEMORY_KEEP): Promise<void> {
    if (this.loading !== undefined) return this.loading
    this.loading = (async () => {
      try {
        const raw = await readFile(this.file, 'utf8')
        const rows = raw.split('\n').filter(line => line.trim() !== '').slice(-max)
        for (const line of rows) {
          try {
            const parsed = JSON.parse(line) as MemoryEntry
            if (parsed !== null && typeof parsed === 'object' && typeof parsed.at === 'number') {
              this.entries.push(parsed)
            }
          } catch {
            // 跳过坏行
          }
        }
        while (this.entries.length > MEMORY_KEEP) this.entries.shift()
      } catch {
        // 没有历史记录
      }
    })()
    return this.loading
  }

  recent(limit = 6): MemoryEntry[] {
    return this.entries.slice(-Math.max(0, limit))
  }

  summary(limit = 6): string {
    const rows = this.recent(limit)
    if (rows.length === 0) return '（暂无最近记录）'
    return rows.map(item => {
      const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })
      const where = [item.process, item.title].filter(Boolean).join(' | ')
      const what = [item.activity, item.notable, item.line].filter(Boolean).join(' / ')
      return `[${time}] ${where}${what === '' ? '' : ' → ' + what}`
    }).join('\n')
  }

  async append(entry: MemoryEntry): Promise<void> {
    this.entries.push(entry)
    while (this.entries.length > MEMORY_KEEP) this.entries.shift()
    try {
      await mkdir(dirname(this.file), { recursive: true })
      await appendFile(this.file, JSON.stringify(entry) + '\n', 'utf8')
      await this.compactIfNeeded()
    } catch {
      // 记忆落盘失败不影响当前对话
    }
  }

  private async compactIfNeeded(): Promise<void> {
    if (this.compacting) return
    this.compacting = true
    try {
      const info = await stat(this.file)
      if (info.size <= FILE_MAX_BYTES) return
      const raw = await readFile(this.file, 'utf8')
      const lines = raw.split('\n').filter(line => line.trim() !== '').slice(-FILE_KEEP_ROWS)
      const tmp = this.file + '.tmp'
      await writeFile(tmp, lines.join('\n') + '\n', 'utf8')
      await rename(tmp, this.file)
    } catch {
      // 轮转失败不影响记录
    } finally {
      this.compacting = false
    }
  }
}
