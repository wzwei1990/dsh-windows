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
| `windows_screenshot` | Capture the full screen to a PNG file |
| `windows_capture` | Capture a specific window (or full screen), return path + size + sha256 fingerprint; supports `compareHash` change detection |
| `windows_ocr` | Local Windows OCR on a screenshot path |
| `windows_text` | Read a window's UI Automation control text (titles/lists/buttons), read-only |
| `windows_context` | One call: window + screenshot + hash + UIA text (companion/game loop entry) |
| `windows_wait_change` | Wait until the window changes (up to 30s default), return new shot/hash/text |
| `windows_recent` | Query the rolling 5-minute observation buffer (for "what did that NPC just say") |
| `windows_microphones` | List microphone device names |
| `windows_listen` | Record microphone audio to wav (default 8s); transcribe with `tts_transcribe` |
| `windows_heard` | List recent VAD speech segments (wav paths) for `tts_transcribe` |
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
