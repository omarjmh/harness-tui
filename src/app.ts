import { runApp } from "tui";
import { HarnessRenderer, type HarnessUiState } from "./render.ts";
import { scanLocalHarnesses } from "./scan.ts";

const REPLAY_DURATION_MS = 12_000;

interface CliOpts {
  replay: boolean;
  publicMode: boolean;
  limit: number;
}

function parseArgs(argv: string[]): CliOpts {
  let replay = false;
  let publicMode = false;
  let limit = 60;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--replay" || a === "-r") {
      replay = true;
    } else if (a === "--public" || a === "--redact" || a === "-p") {
      publicMode = true;
    } else if (a === "--limit" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) limit = Math.min(200, Math.floor(n));
    } else if (a === "-h" || a === "--help") {
      console.log(
        [
          "harness — Local Claude Code + Codex session & cache profiler (tui-sdk + scriptc)",
          "",
          "Usage:",
          "  harness                  Scan local ~/.claude and ~/.codex JSONL logs",
          "  harness --replay         Replay the selected real session turn-by-turn",
          "  harness --public         Anonymize local folder names for screenshots/video",
          "  harness --limit N        Max recent sessions per harness (default: 60)",
          "",
          "Keys:",
          "  ↑ / ↓ or click   Select session",
          "  r                Replay selected session turn-by-turn",
          "  space            Pause / resume replay",
          "  p                Toggle public (anonymized) project labels",
          "  q / ctrl+c       Quit",
        ].join("\n"),
      );
      process.exit(0);
    }
  }
  return { replay, publicMode, limit };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const data = scanLocalHarnesses(opts.limit);

  let replayStartMs = Date.now();
  const ui: HarnessUiState = {
    selectedSession: 0,
    publicMode: opts.publicMode,
    replayActive: opts.replay,
    replayPaused: false,
    replayProgress: opts.replay ? 0 : 1,
    rowRects: [],
  };

  const renderer = new HarnessRenderer();

  const app = runApp({
    mouse: { motion: false },
    view: (frame) => {
      if (ui.replayActive && !ui.replayPaused) {
        ui.replayProgress = Math.min(1, (Date.now() - replayStartMs) / REPLAY_DURATION_MS);
        if (ui.replayProgress < 1) {
          frame.animate();
        }
      }
      renderer.render(frame, data, ui);
    },
    keys: (key) => {
      if (key.base === "q" || (key.ctrl && key.base === "c")) {
        app.stop();
        return true;
      }
      if (key.name === "mouse" && key.mouse) {
        if (key.mouse.action === "press" && key.mouse.button === "left") {
          for (const r of ui.rowRects) {
            if (key.mouse.y === r.y && key.mouse.x >= r.x && key.mouse.x < r.x + r.w) {
              ui.selectedSession = r.index;
              if (ui.replayActive) {
                replayStartMs = Date.now();
                ui.replayProgress = 0;
              }
              app.redraw();
              return true;
            }
          }
        }
        return false;
      }
      if (key.name === "up" || key.base === "k") {
        ui.selectedSession = Math.max(0, ui.selectedSession - 1);
        if (ui.replayActive) {
          replayStartMs = Date.now();
          ui.replayProgress = 0;
        }
        app.redraw();
        return true;
      }
      if (key.name === "down" || key.base === "j") {
        ui.selectedSession = Math.min(Math.max(0, data.sessions.length - 1), ui.selectedSession + 1);
        if (ui.replayActive) {
          replayStartMs = Date.now();
          ui.replayProgress = 0;
        }
        app.redraw();
        return true;
      }
      if (key.base === "r") {
        ui.replayActive = true;
        ui.replayPaused = false;
        replayStartMs = Date.now();
        ui.replayProgress = 0;
        renderer.resetSprings();
        app.redraw();
        return true;
      }
      if ((key.base === " " || key.text === " ") && ui.replayActive) {
        if (ui.replayPaused) {
          ui.replayPaused = false;
          replayStartMs = Date.now() - ui.replayProgress * REPLAY_DURATION_MS;
        } else {
          ui.replayPaused = true;
        }
        app.redraw();
        return true;
      }
      if (key.base === "p") {
        ui.publicMode = !ui.publicMode;
        app.redraw();
        return true;
      }
      return false;
    },
  });

  const timer = setInterval(() => {
    if (!ui.replayActive) app.redraw();
  }, 1000);

  const code = await app.done();
  clearInterval(timer);
  process.exit(code);
}

void main();
