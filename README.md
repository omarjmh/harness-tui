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

**Requirements:** Node.js 24+ (for direct TypeScript execution via `npm run dev`). Native binary compilation (`npm run build` via `scriptc`) also requires `clang` (macOS Xcode CLT or `apt install clang lld` on Linux).

```bash
git clone https://github.com/omarjmh/harness-tui.git
cd harness-tui
npm install
npm run dev           # run directly on Node 24+

# Optional: compile to a standalone ~1.6 MB native binary
npm run build         # if npm 11 prompts for scriptc postinstall: npm install-scripts approve scriptc
./harness             # scan local Claude Code + Codex logs (~/.claude, ~/.codex)
./harness --public    # anonymize project folder names
./harness --replay    # replay selected session turn-by-turn
```

Respects `CLAUDE_CONFIG_DIR` and `CODEX_HOME` if set. Works with Claude Code only, Codex only, or both.

## Controls

- `↑` / `↓` or click — select session
- `r` — replay selected session turn-by-turn
- `space` — pause / resume replay
- `p` — toggle anonymized public labels
- `q` / `ctrl+c` — quit
