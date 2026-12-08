# harness-tui

A fast, zero-dependency, local-only terminal profiler for **Claude Code** and **Codex** sessions—written in TypeScript with [`tui`](https://tui-sdk.dev) and compiled to a single **1.6 MB** native binary with `scriptc`.

![harness-tui demo](docs/demo.gif)

Scans `~/.claude/projects/**/*.jsonl` and `~/.codex/sessions/**/*.jsonl` directly on disk (no API keys, no background daemon, zero network calls).

## What it shows

- **Claude Code vs. Codex side-by-side:** total tokens, **prompt cache hit rate**, cache write overhead, output/reasoning tokens, and compaction count.
- **Real context curves & compaction cliffs:** pick any local session to inspect its turn-by-turn context window and exact auto-compact drops (`▼`).
- **Tool call breakdown:** real tool frequencies across harnesses (`Bash`, `exec`, `Read`, `Write`, `Edit`, `Grep`, `Agent`, `MCP`).
- **Privacy mode (`--public` / `p`):** anonymizes local folder names to `claude-01/a41f` / `codex-01/df49` for safe screenshots and recordings.
- **Responsive:** full 2-column desktop cockpit (`>= 96 cols`) and compact mobile layout (`< 96 cols`) for Rex on iPhone.

## Run & Build

```bash
npm install
npm install-scripts approve scriptc
npm run build         # compiles standalone native ./harness binary
./harness             # scan local Claude Code + Codex logs
./harness --public    # anonymize project folder names
./harness --replay    # replay selected session turn-by-turn
```

## Controls

- `↑` / `↓` or click — select session
- `r` — replay selected session turn-by-turn
- `space` — pause / resume replay
- `p` — toggle anonymized public labels
- `q` / `ctrl+c` — quit
