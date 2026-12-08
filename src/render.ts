import {
  createCanvas,
  createSpring,
  drawBox,
  drawCanvas,
  inset,
  paint,
  split,
  text,
  truncate,
  type Canvas,
  type Frame,
  type Rect,
  type Spring,
  type StyleInput,
} from "tui";
import { formatTokens } from "./scan.ts";
import type { ScanResult, SessionRecord, TurnPoint } from "./types.ts";

// Distinct @fuzz_loop Avionics / Rack-Instrument Palette (Cyan / Copper / Mint / Violet / Coral)
const C = {
  text: "#e6edf3" as const,
  textSoft: "#b3c0c9" as const,
  muted: "#65747e" as const,
  dim: "#414e57" as const,
  border: "#222e36" as const,
  selectBg: "#121f28" as const,
  coralBg: "#2e1019" as const,
  cyanBg: "#0b2433" as const,
  cyan: "#38bdf8" as const,
  cyanBright: "#7dd3fc" as const,
  copper: "#f59e0b" as const,
  copperBright: "#fbbf24" as const,
  mint: "#2dd4bf" as const,
  violet: "#a78bfa" as const,
  coral: "#fb7185" as const,
  coralBright: "#fda4af" as const,
};

export interface HarnessUiState {
  selectedSession: number;
  publicMode: boolean;
  replayActive: boolean;
  replayPaused: boolean;
  replayProgress: number; // 0..1
  rowRects: Array<{ x: number; y: number; w: number; index: number }>;
}

export class HarnessRenderer {
  private barCanvas: Canvas = createCanvas("blocks");
  private chartCanvas: Canvas = createCanvas("blocks");
  private segSprings: Map<string, Spring> = new Map();

  private getSpring(key: string, target: number): number {
    let sp = this.segSprings.get(key);
    if (!sp) {
      sp = createSpring(0, { stiffness: 120, damping: 21 });
      this.segSprings.set(key, sp);
    }
    sp.to(target);
    return sp.value;
  }

  private updateSpring(frame: Frame, key: string, target: number): number {
    let sp = this.segSprings.get(key);
    if (!sp) {
      sp = createSpring(0, { stiffness: 120, damping: 21 });
      this.segSprings.set(key, sp);
    }
    sp.to(target);
    return sp.update(frame);
  }

  public resetSprings(): void {
    for (const sp of this.segSprings.values()) {
      sp.set(0);
    }
  }

  public render(frame: Frame, data: ScanResult, ui: HarnessUiState): void {
    const { rect } = frame;
    ui.rowRects = [];

    if (data.sessions.length > 0) {
      ui.selectedSession = Math.max(0, Math.min(data.sessions.length - 1, ui.selectedSession));
    }

    const compact = rect.columns < 96;
    const outer = inset(rect, compact ? [0, 1] : [1, 2]);
    if (outer.columns < 26 || outer.rows < 14) {
      text(frame, 1, 1, "Terminal too small — resize for harness", { fg: C.muted });
      return;
    }

    const activeSession = data.sessions[ui.selectedSession] ?? null;
    const curveSlice = activeSession ? pickCurveWindow(activeSession) : [];
    const visibleCount = ui.replayActive
      ? Math.max(1, Math.min(curveSlice.length, Math.floor(ui.replayProgress * curveSlice.length) + 1))
      : curveSlice.length;
    const visibleCurve = curveSlice.slice(0, visibleCount);

    // Detect if a real compaction drop happened in the last 3 visible turns during replay
    const recentCompact = ui.replayActive
      ? [...visibleCurve.slice(-4)].reverse().find((pt) => pt.compactedFrom > 0) ?? null
      : null;

    if (compact) {
      this.renderCompact(frame, outer, data, ui, activeSession, visibleCurve, curveSlice.length, recentCompact);
    } else {
      this.renderDesktop(frame, outer, data, ui, activeSession, visibleCurve, curveSlice.length, recentCompact);
    }
  }

  private renderHeader(
    frame: Frame,
    area: Rect,
    data: ScanResult,
    ui: HarnessUiState,
    recentCompact: TurnPoint | null,
    compact: boolean,
  ): void {
    const totalSess = data.claude.sessions + data.codex.sessions;
    const totalIn = data.claude.totalInput + data.codex.totalInput;
    const totalCacheRead = data.claude.cacheRead + data.codex.cacheRead;
    const cachePct = totalIn > 0 ? ((totalCacheRead / totalIn) * 100).toFixed(1) : "0.0";

    let x = area.x;
    x = text(frame, x, area.y, "HARNESS", { fg: C.text, bold: true }, area);
    x = text(frame, x, area.y, "  /  ", { fg: C.dim }, area);
    const sub = compact
      ? `claude + codex · ${totalSess}s`
      : `claude code + codex · ${totalSess} local sessions (${data.scanMs}ms scan)`;
    text(frame, x, area.y, sub, { fg: C.muted }, area);

    const badgeText = recentCompact
      ? `● COMPACT ${formatTokens(recentCompact.compactedFrom)} → ${formatTokens(recentCompact.contextTokens)}`
      : ui.replayActive && ui.replayProgress < 0.995
        ? `● REPLAY · ${Math.round(ui.replayProgress * 100)}%`
        : `● ${cachePct}% CACHE HIT`;
    const badgeStyle: StyleInput = recentCompact
      ? { fg: C.coralBright, bold: true }
      : ui.replayActive && ui.replayProgress < 0.995
        ? { fg: C.cyanBright, bold: true }
        : { fg: C.mint, bold: true };

    const bx = Math.max(area.x + 18, area.x + area.columns - badgeText.length);
    text(frame, bx, area.y, badgeText, badgeStyle, area);
  }

  private renderKpis(frame: Frame, area: Rect, data: ScanResult, compact: boolean): void {
    const totalIn = data.claude.totalInput + data.codex.totalInput;
    const totalCacheRead = data.claude.cacheRead + data.codex.cacheRead;
    const cachePct = totalIn > 0 ? ((totalCacheRead / totalIn) * 100).toFixed(1) : "0.0";
    const totalTurns = data.claude.turns + data.codex.turns;
    const totalCompacts = data.claude.compactions + data.codex.compactions;
    const topTool = data.tools[0];

    const cols = compact
      ? split(area, "columns", [-1, -1], 2)
      : split(area, "columns", [-1, -1, -1, -1], 2);

    const draw = (r: Rect, label: string, val: string, suf: string, col: `#${string}`) => {
      text(frame, r.x, r.y, label, { fg: C.muted }, r);
      const nx = text(frame, r.x, r.y + 1, val, { fg: col, bold: true }, r);
      if (suf) text(frame, nx + 1, r.y + 1, suf, { fg: C.muted }, r);
    };

    draw(cols[0]!, "TOKENS (LOCAL)", formatTokens(totalIn), `${formatTokens(data.claude.output + data.codex.output)} out`, C.text);
    draw(cols[1]!, "CACHE HIT RATE", `${cachePct}%`, `${formatTokens(totalCacheRead)} read`, C.mint);
    if (!compact && cols[2] && cols[3]) {
      draw(cols[2], "TURNS / COMPACTS", formatInt(totalTurns), `${totalCompacts} drops`, C.cyan);
      draw(
        cols[3],
        "TOP TOOL",
        topTool ? topTool.name : "—",
        topTool ? `${formatInt(topTool.count)} calls` : "",
        C.copper,
      );
    }
  }

  private renderSegmentedBar(frame: Frame, area: Rect, data: ScanResult): void {
    const cRead = data.claude.cacheRead;
    const xRead = data.codex.cacheRead;
    const cWrite = data.claude.cacheWrite + data.codex.cacheWrite;
    const other =
      Math.max(0, data.claude.totalInput - data.claude.cacheRead - data.claude.cacheWrite) +
      Math.max(0, data.codex.totalInput - data.codex.cacheRead - data.codex.cacheWrite) +
      data.claude.output +
      data.codex.output;
    const total = Math.max(1, cRead + xRead + cWrite + other);

    text(frame, area.x, area.y, "TOKENS, BY HARNESS & CACHE TIER", { fg: C.muted }, area);
    const rightTxt = `${data.totalFilesFound} logs on disk`;
    text(
      frame,
      Math.max(area.x + 24, area.x + area.columns - rightTxt.length),
      area.y,
      rightTxt,
      { fg: C.dim },
      area,
    );

    const barRect: Rect = {
      x: area.x,
      y: area.y + 1,
      columns: area.columns,
      rows: Math.min(2, Math.max(1, area.rows - 2)),
    };
    this.barCanvas.resize(barRect.columns, barRect.rows);
    this.barCanvas.clear();
    const w = this.barCanvas.width;
    const h = this.barCanvas.height;
    this.barCanvas.rect(0, 0, w, h, 0x131d24);

    const segs: Array<{ key: string; val: number; col: number; hex: `#${string}`; label: string }> = [
      { key: "cread", val: cRead, col: 0x38bdf8, hex: C.cyan, label: `claude cache ${formatTokens(cRead)}` },
      { key: "xread", val: xRead, col: 0xf59e0b, hex: C.copper, label: `codex cache ${formatTokens(xRead)}` },
      { key: "cwrite", val: cWrite, col: 0xa78bfa, hex: C.violet, label: `cache write ${formatTokens(cWrite)}` },
      { key: "other", val: other, col: 0x2dd4bf, hex: C.mint, label: `out+fresh ${formatTokens(other)}` },
    ];

    const maxPx = Math.floor(w * 0.96);
    let cursor = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      const target = Math.max(s.val > 0 ? 3 : 0, (s.val / total) * maxPx);
      const sw = Math.max(0, Math.round(this.updateSpring(frame, s.key, target)));
      if (sw > 0 && cursor < w) {
        const clamped = Math.min(sw, w - cursor);
        const drawW = Math.max(1, clamped - (i < segs.length - 1 ? 1 : 0));
        const topCol = blendColor(s.col, 0xffffff, 0.16);
        const botCol = blendColor(s.col, 0x000000, 0.22);
        for (let py = 0; py < h; py++) {
          const rc = py === 0 ? topCol : py === h - 1 ? botCol : s.col;
          this.barCanvas.rect(cursor, py, drawW, 1, rc);
        }
        cursor += clamped;
      }
    }
    drawCanvas(frame, barRect, this.barCanvas);

    const legY = barRect.y + barRect.rows;
    if (legY < area.y + area.rows) {
      let lx = area.x;
      for (const s of segs) {
        if (lx + s.label.length + 4 > area.x + area.columns) break;
        lx = text(frame, lx, legY, "■ ", { fg: s.hex }, area);
        lx = text(frame, lx, legY, s.label, { fg: C.muted }, area);
        lx += 2;
      }
    }
  }

  private renderDesktop(
    frame: Frame,
    outer: Rect,
    data: ScanResult,
    ui: HarnessUiState,
    activeSession: SessionRecord | null,
    visibleCurve: TurnPoint[],
    totalWindowLen: number,
    recentCompact: TurnPoint | null,
  ): void {
    const [hdr, kpi, bar, body, foot] = split(outer, "rows", [1, 2, 4, -1, 1], 1);
    this.renderHeader(frame, hdr!, data, ui, recentCompact, false);
    this.renderKpis(frame, kpi!, data, false);
    this.renderSegmentedBar(frame, bar!, data);

    const [leftRect, rightRect] = split(body!, "columns", [{ percent: 55, min: 48 }, -1], 2);
    this.renderLeftPanel(frame, leftRect!, data, ui, activeSession);

    const [chartRect, bottomRect] = split(rightRect!, "rows", [{ percent: 52, min: 10 }, -1], 1);
    this.renderContextChart(frame, chartRect!, activeSession, visibleCurve, totalWindowLen, ui, recentCompact);
    this.renderToolsOrEvents(frame, bottomRect!, data, visibleCurve, ui);

    this.renderFooter(frame, foot!, ui);
  }

  private renderCompact(
    frame: Frame,
    outer: Rect,
    data: ScanResult,
    ui: HarnessUiState,
    activeSession: SessionRecord | null,
    visibleCurve: TurnPoint[],
    totalWindowLen: number,
    recentCompact: TurnPoint | null,
  ): void {
    const [hdr, kpi, bar, chartRect, listRect, foot] = split(outer, "rows", [1, 2, 3, 9, -1, 1], 1);
    this.renderHeader(frame, hdr!, data, ui, recentCompact, true);
    this.renderKpis(frame, kpi!, data, true);
    this.renderSegmentedBar(frame, bar!, data);
    this.renderContextChart(frame, chartRect!, activeSession, visibleCurve, totalWindowLen, ui, recentCompact);

    const inner = drawBox(frame.cells, listRect!, {
      border: "rounded",
      style: frame.styles.style({ fg: C.border }),
      title: " SESSIONS ",
      titleStyle: frame.styles.style({ fg: C.muted }),
    });
    this.renderSessionRows(frame, inset(inner, [0, 1]), data, ui, true);
    this.renderFooter(frame, foot!, ui);
  }

  private renderLeftPanel(
    frame: Frame,
    area: Rect,
    data: ScanResult,
    ui: HarnessUiState,
    activeSession: SessionRecord | null,
  ): void {
    const inner = drawBox(frame.cells, area, {
      border: "rounded",
      style: frame.styles.style({ fg: C.border }),
      title: " HARNESSES & SESSIONS ",
      titleStyle: frame.styles.style({ fg: C.muted }),
    });
    const pad = inset(inner, [0, 1]);
    if (pad.rows < 10) return;

    const [cmpRect, sessRect, inspRect] = split(pad, "rows", [4, -1, 3], 1);
    this.renderHarnessComparison(frame, cmpRect!, data);
    this.renderSessionRows(frame, sessRect!, data, ui, false);
    this.renderInspectStrip(frame, inspRect!, activeSession, ui);
  }

  private renderHarnessComparison(frame: Frame, area: Rect, data: ScanResult): void {
    const rows = [data.claude, data.codex];
    const maxTok = Math.max(1, data.claude.totalInput, data.codex.totalInput);
    const barW = Math.max(8, Math.min(18, area.columns - 46));
    const barX = area.x + 14;
    const numX = barX + barW + 2;

    text(frame, area.x, area.y, "HARNESS", { fg: C.dim }, area);
    text(frame, numX, area.y, "SESS", { fg: C.dim }, area);
    text(frame, numX + 6, area.y, "TOKENS", { fg: C.dim }, area);
    text(frame, numX + 14, area.y, "CACHE", { fg: C.dim }, area);
    text(frame, numX + 21, area.y, "OUT", { fg: C.dim }, area);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const y = area.y + 1 + i;
      if (y >= area.y + area.rows) break;
      const col = r.harness === "claude" ? C.cyan : C.copper;
      text(frame, area.x, y, "■", { fg: col }, area);
      text(frame, area.x + 2, y, r.label.padEnd(11), { fg: C.textSoft, bold: true }, area);

      const filled = Math.max(r.totalInput > 0 ? 1 : 0, Math.round((r.totalInput / maxTok) * barW));
      const empty = Math.max(0, barW - filled);
      let bx = barX;
      if (filled > 0) bx = text(frame, bx, y, "━".repeat(filled), { fg: col }, area);
      if (empty > 0) text(frame, bx, y, "─".repeat(empty), { fg: C.border }, area);

      const cachePct = r.totalInput > 0 ? `${((r.cacheRead / r.totalInput) * 100).toFixed(0)}%` : "0%";
      text(frame, numX, y, String(r.sessions).padStart(4), { fg: C.text }, area);
      text(frame, numX + 6, y, formatTokens(r.totalInput).padStart(6), { fg: C.textSoft }, area);
      text(frame, numX + 14, y, cachePct.padStart(5), { fg: C.mint }, area);
      text(frame, numX + 21, y, formatTokens(r.output).padStart(6), { fg: C.muted }, area);
    }
  }

  private renderSessionRows(
    frame: Frame,
    area: Rect,
    data: ScanResult,
    ui: HarnessUiState,
    compact: boolean,
  ): void {
    if (area.rows < 2) return;
    text(frame, area.x, area.y, "LOCAL SESSIONS (BY DEPTH)", { fg: C.dim }, area);
    const rightCol = area.x + area.columns - (compact ? 12 : 26);
    if (!compact) {
      text(frame, rightCol, area.y, "TURNS", { fg: C.dim }, area);
      text(frame, rightCol + 7, area.y, "PEAK", { fg: C.dim }, area);
      text(frame, rightCol + 14, area.y, "CACHE", { fg: C.dim }, area);
      text(frame, rightCol + 21, area.y, "DROP", { fg: C.dim }, area);
    }

    const maxRows = area.rows - 1;
    const startIdx = Math.max(0, ui.selectedSession - Math.floor(maxRows / 2));
    const slice = data.sessions.slice(startIdx, startIdx + maxRows);

    for (let i = 0; i < slice.length; i++) {
      const sess = slice[i]!;
      const realIdx = startIdx + i;
      const y = area.y + 1 + i;
      const sel = realIdx === ui.selectedSession;
      const rowRect: Rect = { x: area.x, y, columns: area.columns, rows: 1 };
      ui.rowRects.push({ x: area.x, y, w: area.columns, index: realIdx });

      const bg: StyleInput = sel ? { bg: C.selectBg } : {};
      if (sel) paint(frame, rowRect, bg);

      const hCol = sess.harness === "claude" ? C.cyan : C.copper;
      const hTag = sess.harness === "claude" ? "CLD" : "CDX";
      let x = area.x;
      x = text(frame, x, y, sel ? "▸ " : "  ", { fg: hCol, ...bg }, rowRect);
      x = text(frame, x, y, `${hTag} `, { fg: hCol, bold: sel, ...bg }, rowRect);

      const label = ui.publicMode ? sess.publicLabel : `${sess.projectLabel} · ${sess.shortId}`;
      const labelBudget = Math.max(8, rightCol - x - 1);
      text(
        frame,
        x,
        y,
        truncate(label, labelBudget),
        { fg: sel ? C.text : C.textSoft, bold: sel, ...bg },
        rowRect,
      );

      if (compact) {
        const right = `${formatTokens(sess.peakContext)} ${sess.compactions > 0 ? `▼${sess.compactions}` : ""}`;
        text(
          frame,
          Math.max(x + 6, area.x + area.columns - right.length),
          y,
          right,
          { fg: sess.compactions > 0 ? C.coral : C.muted, ...bg },
          rowRect,
        );
      } else {
        const totIn = sess.inputTokens + sess.cacheReadTokens + sess.cacheWriteTokens;
        const cPct = totIn > 0 ? `${Math.round((sess.cacheReadTokens / totIn) * 100)}%` : "0%";
        text(frame, rightCol, y, String(sess.turns).padStart(5), { fg: C.textSoft, ...bg }, rowRect);
        text(frame, rightCol + 7, y, formatTokens(sess.peakContext).padStart(5), { fg: C.text, ...bg }, rowRect);
        text(frame, rightCol + 14, y, cPct.padStart(5), { fg: C.mint, ...bg }, rowRect);
        text(
          frame,
          rightCol + 21,
          y,
          (sess.compactions > 0 ? `▼${sess.compactions}` : "—").padStart(4),
          { fg: sess.compactions > 0 ? C.coral : C.dim, bold: sess.compactions > 0, ...bg },
          rowRect,
        );
      }
    }
  }

  private renderInspectStrip(
    frame: Frame,
    area: Rect,
    sess: SessionRecord | null,
    ui: HarnessUiState,
  ): void {
    text(frame, area.x, area.y, "─".repeat(area.columns), { fg: C.border }, area);
    if (!sess) return;
    const hCol = sess.harness === "claude" ? C.cyan : C.copper;
    const name = ui.publicMode ? sess.publicLabel : `${sess.projectLabel} (${sess.shortId})`;
    let x = area.x;
    x = text(frame, x, area.y + 1, "INSPECT  ", { fg: C.dim, bold: true }, area);
    x = text(frame, x, area.y + 1, `${name} `, { fg: hCol, bold: true }, area);
    text(
      frame,
      x,
      area.y + 1,
      truncate(
        `· ${sess.turns} turns · peak ${formatTokens(sess.peakContext)} · ${sess.compactions} compactions`,
        Math.max(6, area.columns - (x - area.x)),
      ),
      { fg: C.textSoft },
      area,
    );

    const line2 = `cache read ${formatTokens(sess.cacheReadTokens)} · write ${formatTokens(sess.cacheWriteTokens)} · out ${formatTokens(sess.outputTokens)} · top tool ${sess.topTool}`;
    text(frame, area.x + 9, area.y + 2, truncate(line2, area.columns - 9), { fg: C.muted }, area);
  }

  private renderContextChart(
    frame: Frame,
    area: Rect,
    sess: SessionRecord | null,
    visible: TurnPoint[],
    totalSlots: number,
    ui: HarnessUiState,
    recentCompact: TurnPoint | null,
  ): void {
    const inner = drawBox(frame.cells, area, {
      border: "rounded",
      style: frame.styles.style({ fg: C.border }),
      title: " CONTEXT OVER TURNS ",
      titleStyle: frame.styles.style({ fg: C.muted }),
    });
    const pad = inset(inner, [0, 1]);
    if (pad.columns < 16 || pad.rows < 5) return;
    if (!sess || visible.length === 0) {
      text(
        frame,
        pad.x,
        pad.y + Math.floor(pad.rows / 2),
        truncate("No ~/.claude or ~/.codex JSONL logs found yet.", pad.columns),
        { fg: C.muted },
        pad,
      );
      return;
    }

    const axisW = 6;
    const plotRect: Rect = {
      x: pad.x + axisW,
      y: pad.y + 1,
      columns: Math.max(4, pad.columns - axisW),
      rows: Math.max(3, pad.rows - 2),
    };

    const maxCtx = Math.max(100_000, ...visible.map((p) => p.contextTokens), sess.peakContext);
    const curPt = visible[visible.length - 1]!;
    const note = recentCompact
      ? `▼ auto-compact ${formatTokens(recentCompact.compactedFrom)} → ${formatTokens(recentCompact.contextTokens)}`
      : `${ui.publicMode ? sess.publicLabel : sess.projectLabel} · cur ${formatTokens(curPt.contextTokens)} · peak ${formatTokens(maxCtx)}`;
    text(
      frame,
      plotRect.x,
      pad.y,
      truncate(note, plotRect.columns),
      { fg: recentCompact ? C.coralBright : sess.harness === "claude" ? C.cyan : C.copper, bold: Boolean(recentCompact) },
      pad,
    );

    text(frame, pad.x, plotRect.y, formatTokens(maxCtx).padStart(5), { fg: C.dim }, pad);
    text(
      frame,
      pad.x,
      plotRect.y + Math.floor(plotRect.rows / 2),
      formatTokens(maxCtx / 2).padStart(5),
      { fg: C.dim },
      pad,
    );
    text(frame, pad.x, plotRect.y + plotRect.rows - 1, "    0", { fg: C.dim }, pad);

    this.chartCanvas.resize(plotRect.columns, plotRect.rows);
    this.chartCanvas.clear();
    const cw = this.chartCanvas.width;
    const ch = this.chartCanvas.height;

    const midY = Math.floor(ch / 2);
    for (let px = 0; px < cw; px += 2) {
      this.chartCanvas.set(px, midY, 0x1a2630);
    }

    const strokeCol = sess.harness === "claude" ? 0x38bdf8 : 0xf59e0b;
    const fillTop = sess.harness === "claude" ? 0x165e85 : 0x7a4b09;
    const fillBot = sess.harness === "claude" ? 0x071824 : 0x1f1303;

    const slots = Math.max(2, totalSlots);
    const xFor = (idx: number) => Math.min(cw - 1, Math.round((idx / Math.max(1, slots - 1)) * (cw - 1)));
    const yFor = (val: number) => {
      const norm = Math.max(0, Math.min(1, val / maxCtx));
      return Math.max(0, Math.min(ch - 1, Math.round((1 - norm) * (ch - 1))));
    };

    const maxPx = xFor(visible.length - 1);
    for (let px = 0; px <= maxPx; px++) {
      const fIdx = (px / Math.max(1, cw - 1)) * (slots - 1);
      const i0 = Math.min(visible.length - 1, Math.floor(fIdx));
      const i1 = Math.min(visible.length - 1, i0 + 1);
      const frac = fIdx - i0;
      const v = visible[i0]!.contextTokens * (1 - frac) + visible[i1]!.contextTokens * frac;
      const topY = yFor(v);
      for (let py = topY; py < ch; py++) {
        const depth = (py - topY) / Math.max(1, ch - topY);
        const col = py === topY ? strokeCol : blendColor(fillTop, fillBot, depth);
        this.chartCanvas.set(px, py, col);
      }
    }

    // Coral-red vertical cliff markers on real compactions
    for (let i = 0; i < visible.length; i++) {
      if (visible[i]!.compactedFrom > 0) {
        const mx = xFor(i);
        for (let py = 0; py < ch; py++) {
          if (py % 2 === 0) this.chartCanvas.set(mx, py, 0xfb7185);
        }
      }
    }

    drawCanvas(frame, plotRect, this.chartCanvas);

    const axisY = plotRect.y + plotRect.rows;
    if (axisY < pad.y + pad.rows) {
      const firstTurn = visible[0]!.turn;
      const lastTurn = visible[visible.length - 1]!.turn;
      text(frame, plotRect.x, axisY, `turn ${firstTurn}`, { fg: C.dim }, pad);
      const endLbl = `turn ${lastTurn}`;
      text(frame, plotRect.x + plotRect.columns - endLbl.length, axisY, endLbl, { fg: C.dim }, pad);
    }
  }

  private renderToolsOrEvents(
    frame: Frame,
    area: Rect,
    data: ScanResult,
    visible: TurnPoint[],
    ui: HarnessUiState,
  ): void {
    const title = ui.replayActive ? " TURN STREAM (REAL LOG) " : " TOP TOOLS (ALL SESSIONS) ";
    const inner = drawBox(frame.cells, area, {
      border: "rounded",
      style: frame.styles.style({ fg: C.border }),
      title,
      titleStyle: frame.styles.style({ fg: C.muted }),
    });
    const pad = inset(inner, [0, 1]);
    if (pad.rows < 2) return;

    if (ui.replayActive) {
      const tail = visible.slice(-pad.rows);
      for (let i = 0; i < tail.length; i++) {
        const pt = tail[i]!;
        const y = pad.y + i;
        const rowRect: Rect = { x: pad.x, y, columns: pad.columns, rows: 1 };
        const isComp = pt.compactedFrom > 0;
        const bg: StyleInput = isComp ? { bg: C.coralBg } : {};
        if (isComp) paint(frame, rowRect, bg);

        let x = pad.x;
        x = text(frame, x, y, `t${String(pt.turn).padEnd(4)} `, { fg: C.dim, ...bg }, rowRect);
        if (isComp) {
          text(
            frame,
            x,
            y,
            truncate(
              `▼ COMPACT  ${formatTokens(pt.compactedFrom)} → ${formatTokens(pt.contextTokens)}`,
              Math.max(8, pad.columns - 6),
            ),
            { fg: C.coralBright, bold: true, ...bg },
            rowRect,
          );
        } else {
          const tool = pt.toolHint ? `${pt.toolHint.padEnd(10)} ` : "assistant  ";
          const line = `▲ ${tool}${formatTokens(pt.contextTokens).padStart(5)} ctx  +${formatTokens(pt.output)} out`;
          text(
            frame,
            x,
            y,
            truncate(line, Math.max(8, pad.columns - 6)),
            { fg: C.textSoft, ...bg },
            rowRect,
          );
        }
      }
      return;
    }

    const maxCount = Math.max(1, data.tools[0]?.count ?? 1);
    const barW = Math.max(8, pad.columns - 26);
    for (let i = 0; i < Math.min(data.tools.length, pad.rows); i++) {
      const t = data.tools[i]!;
      const y = pad.y + i;
      const col = t.harness === "claude" ? C.cyan : C.copper;
      const tag = t.harness === "claude" ? "CLD" : "CDX";
      let x = pad.x;
      x = text(frame, x, y, `${tag} `, { fg: col }, pad);
      x = text(frame, x, y, truncate(t.name, 12).padEnd(13), { fg: C.textSoft }, pad);
      const fill = Math.max(1, Math.round((t.count / maxCount) * barW));
      const empty = Math.max(0, barW - fill);
      if (fill > 0) x = text(frame, x, y, "━".repeat(fill), { fg: col }, pad);
      if (empty > 0) x = text(frame, x, y, "─".repeat(empty), { fg: C.border }, pad);
      const cnt = formatInt(t.count);
      text(frame, pad.x + pad.columns - cnt.length, y, cnt, { fg: C.muted }, pad);
    }
  }

  private renderFooter(frame: Frame, area: Rect, ui: HarnessUiState): void {
    const modeTag = ui.publicMode ? "public:on" : "public:off";
    const help =
      area.columns < 72
        ? `↑↓ session  r replay  p ${modeTag}  q quit`
        : `↑↓ select session   r replay turns   space pause   p ${modeTag}   q quit`;
    text(frame, area.x, area.y, truncate(help, area.columns - 10), { fg: C.dim }, area);
    const d = new Date();
    const clk = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    text(frame, area.x + area.columns - clk.length, area.y, clk, { fg: C.muted }, area);
  }
}

/**
 * Picks a tight ~110-turn window around the first compaction cliff (or the last 110 turns)
 * so the context chart and 12s replay show dramatic, authentic compaction drops clearly.
 */
function pickCurveWindow(sess: SessionRecord): TurnPoint[] {
  const c = sess.curve;
  if (c.length <= 120) return c;
  const firstDrop = c.findIndex((p) => p.compactedFrom > 0);
  if (firstDrop >= 0) {
    const start = Math.max(0, firstDrop - 45);
    return c.slice(start, start + 120);
  }
  return c.slice(-120);
}

function formatInt(n: number): string {
  const s = String(Math.round(n));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s[i]!;
  }
  return out;
}

function blendColor(c1: number, c2: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const r1 = (c1 >> 16) & 0xff;
  const g1 = (c1 >> 8) & 0xff;
  const b1 = c1 & 0xff;
  const r2 = (c2 >> 16) & 0xff;
  const g2 = (c2 >> 8) & 0xff;
  const b2 = c2 & 0xff;
  const r = Math.round(r1 + (r2 - r1) * k);
  const g = Math.round(g1 + (g2 - g1) * k);
  const b = Math.round(b1 + (b2 - b1) * k);
  return (r << 16) | (g << 8) | b;
}
