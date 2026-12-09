# dsh-windows

Windows desktop control for DeepSeek Harness — **first phase: read-only screen awareness**.

> Status: early skeleton. Current tools only list windows and take screenshots. No input injection yet.

## Why

The roadmap is:

1. **See + companion chat** — window list, screenshots, OCR/UIA read; proactive chat with frequency control.
2. **Operate desktop apps** — QQ / WeChat read first, then confirmed sends.
3. **Play games** — screenshot → action policy → keyboard/mouse, single-player only.

This plugin is the shared Windows I/O layer. Model adapters (DeepSeek V4.1 Flash, Lumine2, local VLMs) are separate.

## Safety

- Read-only by default.
- Input injection is not implemented yet.
- Per-process allowlist / confirmation / audit will gate every write phase.
- No anti-cheat / online-game automation.

## Tools (phase 1)

| Tool | Description |
| --- | --- |
| `windows_list` | List visible top-level windows with title and process |
| `windows_screenshot` | Capture the full virtual screen or a specific window to a PNG file |
| `windows_active` | Return the current foreground window |

## Development

```bash
npm install
npm run build
npm test
```

Requires Windows 10/11 and PowerShell 5.1+.

## License

MIT
