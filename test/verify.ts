import { createTestApp } from "tui";
import { HarnessRenderer, type HarnessUiState } from "../src/render.ts";
import { scanLocalHarnesses } from "../src/scan.ts";

const data = scanLocalHarnesses(40);
console.log(`Scanned ${data.claude.sessions} claude + ${data.codex.sessions} codex sessions in ${data.scanMs}ms`);

function dump(label: string, cols: number, rows: number, replay: boolean, progress: number) {
  const renderer = new HarnessRenderer();
  const ui: HarnessUiState = {
    selectedSession: 0,
    publicMode: true,
    replayActive: replay,
    replayPaused: false,
    replayProgress: progress,
    rowRects: [],
  };
  const app = createTestApp({
    columns: cols,
    rows,
    view: (f) => renderer.render(f, data, ui),
  });
  for (let i = 0; i < 30; i++) app.advance(16);
  console.log(`\n========== ${label} (${cols}x${rows}) ==========`);
  console.log(app.screen().join("\n"));
}

dump("DESKTOP PUBLIC STATIC", 132, 38, false, 1);
dump("DESKTOP PUBLIC REPLAY 45%", 132, 38, true, 0.45);
dump("IPHONE COMPACT", 58, 34, false, 1);
