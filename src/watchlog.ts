/** 陪看会话时间线（内存环形日志）：按时间记录“画面观察 + 电脑声音转写”，用于回答“刚才视频讲了什么”。 */

export interface WatchLogEntry {
  at: number
  kind: 'observe' | 'audio'
  text: string
}

export class WatchLog {
  entries: WatchLogEntry[] = []
  private readonly maxEntries: number
  private readonly maxChars: number

  constructor(maxEntries = 160, maxChars = 12_000) {
    this.maxEntries = Math.max(10, maxEntries)
    this.maxChars = Math.max(1000, maxChars)
  }

  add(kind: WatchLogEntry['kind'], text: string, at = Date.now()): void {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (clean === '') return
    this.entries.push({ at, kind, text: clean.slice(0, 500) })
    while (this.entries.length > this.maxEntries) this.entries.shift()
    let total = this.entries.reduce((sum, item) => sum + item.text.length, 0)
    while (this.entries.length > 1 && total > this.maxChars) {
      total -= this.entries[0]!.text.length
      this.entries.shift()
    }
  }

  /** 按时间顺序格式化为带时间戳的文本；只保留末尾 maxChars 的内容。 */
  format(maxChars = 8000): string {
    if (this.entries.length === 0) return ''
    const lines = this.entries.map(item => {
      const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })
      return `[${time}] ${item.kind === 'observe' ? '画面' : '声音'}：${item.text}`
    })
    let text = lines.join('\n')
    if (text.length > maxChars) text = text.slice(-maxChars)
    return text
  }

  clear(): void {
    this.entries = []
  }
}
