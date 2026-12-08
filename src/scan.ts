import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  HarnessKind,
  HarnessSummary,
  ScanResult,
  SessionRecord,
  ToolCount,
  TurnPoint,
} from "./types.ts";

interface FileEntry {
  path: string;
  mtimeMs: number;
  size: number;
  harness: HarnessKind;
}

function collectJsonl(dir: string, harness: HarnessKind, maxDepth: number, out: FileEntry[]): void {
  if (maxDepth < 0 || !existsSync(dir)) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        collectJsonl(full, harness, maxDepth - 1, out);
      } else if (st.isFile() && name.endsWith(".jsonl") && st.size > 512 && st.size < 80 * 1024 * 1024) {
        out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size, harness });
      }
    } catch {
      // skip unreadable entries
    }
  }
}

function cleanClaudeProject(dirName: string): string {
  // e.g. "-Users-dev-projects-my-app" -> "my-app"
  const parts = dirName.split("-").filter((p) => p.length > 0);
  if (parts.length === 0) return "workspace";
  const last = parts[parts.length - 1] ?? "workspace";
  if (parts.length >= 2 && (last === "tools" || last === "main" || last === "worktrees")) {
    return parts[parts.length - 2] ?? last;
  }
  return last;
}

function parseClaudeFile(
  entry: FileEntry,
  globalTools: Map<string, number>,
  publicIdx: number,
): SessionRecord | null {
  let content: string;
  try {
    content = readFileSync(entry.path, "utf8");
  } catch {
    return null;
  }

  const lines = content.split("\n");
  const curve: TurnPoint[] = [];
  const localTools = new Map<string, number>();

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let peakContext = 0;
  let compactions = 0;
  let prevCtx = 0;
  let pendingTool = "";

  for (const line of lines) {
    if (line.length < 20) continue;
    const hasUsage = line.indexOf('"usage"') !== -1;
    const hasTool = line.indexOf('"tool_use"') !== -1;
    if (!hasUsage && !hasTool) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const msg = obj.message as Record<string, unknown> | undefined;
    if (!msg || typeof msg !== "object") continue;

    if (hasTool && Array.isArray(msg.content)) {
      for (const blk of msg.content) {
        if (blk && typeof blk === "object") {
          const rec = blk as Record<string, unknown>;
          if (rec.type === "tool_use" && typeof rec.name === "string" && rec.name.length > 0) {
            const tName = rec.name.startsWith("mcp__") ? "MCP" : rec.name;
            pendingTool = tName;
            localTools.set(tName, (localTools.get(tName) ?? 0) + 1);
            globalTools.set(`claude:${tName}`, (globalTools.get(`claude:${tName}`) ?? 0) + 1);
          }
        }
      }
    }

    if (hasUsage && msg.usage && typeof msg.usage === "object") {
      const u = msg.usage as Record<string, unknown>;
      const inp = Number(u.input_tokens ?? 0) || 0;
      const cRead = Number(u.cache_read_input_tokens ?? 0) || 0;
      const cWrite = Number(u.cache_creation_input_tokens ?? 0) || 0;
      const out = Number(u.output_tokens ?? 0) || 0;
      const ctx = inp + cRead + cWrite;
      if (ctx <= 0 && out <= 0) continue;

      inputTokens += inp;
      cacheReadTokens += cRead;
      cacheWriteTokens += cWrite;
      outputTokens += out;
      if (ctx > peakContext) peakContext = ctx;

      let compactedFrom = 0;
      if (prevCtx >= 75_000 && ctx > 0 && ctx < prevCtx * 0.58) {
        compactions += 1;
        compactedFrom = prevCtx;
      }
      prevCtx = ctx;

      curve.push({
        turn: curve.length + 1,
        contextTokens: ctx,
        cacheRead: cRead,
        cacheWrite: cWrite,
        output: out,
        compactedFrom,
        toolHint: pendingTool,
      });
      pendingTool = "";
    }
  }

  if (curve.length === 0) return null;

  let topTool = "Bash";
  let topCount = 0;
  for (const [k, v] of localTools) {
    if (v > topCount) {
      topCount = v;
      topTool = k;
    }
  }

  const base = basename(entry.path, ".jsonl");
  const shortId = base.slice(0, 6);
  const proj = cleanClaudeProject(basename(dirname(entry.path)));

  return {
    id: base,
    shortId,
    harness: "claude",
    projectLabel: proj,
    publicLabel: `claude-${String(publicIdx).padStart(2, "0")}/${shortId}`,
    mtimeMs: entry.mtimeMs,
    turns: curve.length,
    peakContext,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens: 0,
    compactions,
    topTool,
    curve,
  };
}

function parseCodexFile(
  entry: FileEntry,
  globalTools: Map<string, number>,
  publicIdx: number,
): SessionRecord | null {
  let content: string;
  try {
    content = readFileSync(entry.path, "utf8");
  } catch {
    return null;
  }

  const lines = content.split("\n");
  const curve: TurnPoint[] = [];
  const localTools = new Map<string, number>();

  let lastTotIn = 0;
  let lastTotCacheRead = 0;
  let lastTotCacheWrite = 0;
  let lastTotOut = 0;
  let lastTotReason = 0;
  let peakContext = 0;
  let compactions = 0;
  let prevCtx = 0;
  let pendingTool = "";

  for (const line of lines) {
    if (line.length < 20) continue;
    const isTok = line.indexOf('"token_count"') !== -1;
    const isTool =
      line.indexOf('"custom_tool_call"') !== -1 || line.indexOf('"function_call"') !== -1;
    if (!isTok && !isTool) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const p = obj.payload as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object") continue;
    const pt = p.type;

    if ((pt === "custom_tool_call" || pt === "function_call") && typeof p.name === "string") {
      const tName = p.name;
      pendingTool = tName;
      localTools.set(tName, (localTools.get(tName) ?? 0) + 1);
      globalTools.set(`codex:${tName}`, (globalTools.get(`codex:${tName}`) ?? 0) + 1);
      continue;
    }

    if (pt === "token_count" && p.info && typeof p.info === "object") {
      const info = p.info as Record<string, unknown>;
      const tot = info.total_token_usage as Record<string, unknown> | undefined;
      const last = info.last_token_usage as Record<string, unknown> | undefined;
      if (!tot || typeof tot !== "object") continue;

      const curTotIn = Number(tot.input_tokens ?? 0) || 0;
      const curTotCacheRead = Number(tot.cached_input_tokens ?? 0) || 0;
      const curTotCacheWrite = Number(tot.cache_write_input_tokens ?? 0) || 0;
      const curTotOut = Number(tot.output_tokens ?? 0) || 0;
      const curTotReason = Number(tot.reasoning_output_tokens ?? 0) || 0;

      // Skip duplicate token_count emissions with identical total
      if (curTotIn === lastTotIn && curTotOut === lastTotOut) continue;

      lastTotIn = curTotIn;
      lastTotCacheRead = curTotCacheRead;
      lastTotCacheWrite = curTotCacheWrite;
      lastTotOut = curTotOut;
      lastTotReason = curTotReason;

      const ctx = last ? Number(last.input_tokens ?? 0) || 0 : curTotIn;
      const cRead = last ? Number(last.cached_input_tokens ?? 0) || 0 : curTotCacheRead;
      const cWrite = last ? Number(last.cache_write_input_tokens ?? 0) || 0 : curTotCacheWrite;
      const out = last ? Number(last.output_tokens ?? 0) || 0 : curTotOut;

      if (ctx > peakContext) peakContext = ctx;
      let compactedFrom = 0;
      if (prevCtx >= 75_000 && ctx > 0 && ctx < prevCtx * 0.58) {
        compactions += 1;
        compactedFrom = prevCtx;
      }
      prevCtx = ctx;

      curve.push({
        turn: curve.length + 1,
        contextTokens: ctx,
        cacheRead: cRead,
        cacheWrite: cWrite,
        output: out,
        compactedFrom,
        toolHint: pendingTool,
      });
      pendingTool = "";
    }
  }

  if (curve.length === 0 || lastTotIn <= 0) return null;

  let topTool = "exec";
  let topCount = 0;
  for (const [k, v] of localTools) {
    if (v > topCount) {
      topCount = v;
      topTool = k;
    }
  }

  const base = basename(entry.path, ".jsonl");
  const shortId = base.slice(-6);

  return {
    id: base,
    shortId,
    harness: "codex",
    projectLabel: `rollout-${shortId}`,
    publicLabel: `codex-${String(publicIdx).padStart(2, "0")}/${shortId}`,
    mtimeMs: entry.mtimeMs,
    turns: curve.length,
    peakContext,
    inputTokens: Math.max(0, lastTotIn - lastTotCacheRead - lastTotCacheWrite),
    cacheReadTokens: lastTotCacheRead,
    cacheWriteTokens: lastTotCacheWrite,
    outputTokens: lastTotOut,
    reasoningTokens: lastTotReason,
    compactions,
    topTool,
    curve,
  };
}

export function scanLocalHarnesses(maxPerHarness = 60): ScanResult {
  const t0 = Date.now();
  const home = homedir();
  const claudeBase = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const codexBase = process.env.CODEX_HOME || join(home, ".codex");
  const claudeFiles: FileEntry[] = [];
  const codexFiles: FileEntry[] = [];

  collectJsonl(join(claudeBase, "projects"), "claude", 2, claudeFiles);
  collectJsonl(join(codexBase, "sessions"), "codex", 4, codexFiles);

  claudeFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  codexFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const globalTools = new Map<string, number>();
  const sessions: SessionRecord[] = [];

  const claudeSum: HarnessSummary = {
    harness: "claude",
    label: "claude code",
    sessions: 0,
    turns: 0,
    totalInput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
    compactions: 0,
    topTool: "Bash",
  };
  const codexSum: HarnessSummary = {
    harness: "codex",
    label: "codex",
    sessions: 0,
    turns: 0,
    totalInput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
    compactions: 0,
    topTool: "exec",
  };

  let cIdx = 1;
  for (const f of claudeFiles.slice(0, maxPerHarness)) {
    const rec = parseClaudeFile(f, globalTools, cIdx);
    if (!rec) continue;
    cIdx += 1;
    sessions.push(rec);
    claudeSum.sessions += 1;
    claudeSum.turns += rec.turns;
    claudeSum.totalInput += rec.inputTokens + rec.cacheReadTokens + rec.cacheWriteTokens;
    claudeSum.cacheRead += rec.cacheReadTokens;
    claudeSum.cacheWrite += rec.cacheWriteTokens;
    claudeSum.output += rec.outputTokens;
    claudeSum.compactions += rec.compactions;
  }

  let xIdx = 1;
  for (const f of codexFiles.slice(0, maxPerHarness)) {
    const rec = parseCodexFile(f, globalTools, xIdx);
    if (!rec) continue;
    xIdx += 1;
    sessions.push(rec);
    codexSum.sessions += 1;
    codexSum.turns += rec.turns;
    codexSum.totalInput += rec.inputTokens + rec.cacheReadTokens + rec.cacheWriteTokens;
    codexSum.cacheRead += rec.cacheReadTokens;
    codexSum.cacheWrite += rec.cacheWriteTokens;
    codexSum.output += rec.outputTokens;
    codexSum.reasoning += rec.reasoningTokens;
    codexSum.compactions += rec.compactions;
  }

  // Interleave top Claude and Codex sessions so both harnesses are immediately visible & browsable
  const claudeSess = sessions
    .filter((s) => s.harness === "claude")
    .sort((a, b) => b.compactions * 200 + b.turns - (a.compactions * 200 + a.turns));
  const codexSess = sessions
    .filter((s) => s.harness === "codex")
    .sort((a, b) => b.compactions * 200 + b.turns - (a.compactions * 200 + a.turns));

  const mergedSessions: SessionRecord[] = [];
  let ci = 0;
  let xi = 0;
  while (ci < claudeSess.length || xi < codexSess.length) {
    for (let k = 0; k < 2 && ci < claudeSess.length; k++) {
      mergedSessions.push(claudeSess[ci++]!);
    }
    if (xi < codexSess.length) {
      mergedSessions.push(codexSess[xi++]!);
    }
  }
  sessions.length = 0;
  for (const s of mergedSessions) sessions.push(s);

  const tools: ToolCount[] = [];
  let cTop = "Bash";
  let cTopN = 0;
  let xTop = "exec";
  let xTopN = 0;

  for (const [key, count] of globalTools) {
    const sep = key.indexOf(":");
    const harness = key.slice(0, sep) as HarnessKind;
    const name = key.slice(sep + 1);
    tools.push({ name, harness, count });
    if (harness === "claude" && count > cTopN) {
      cTopN = count;
      cTop = name;
    } else if (harness === "codex" && count > xTopN) {
      xTopN = count;
      xTop = name;
    }
  }
  claudeSum.topTool = cTop;
  codexSum.topTool = xTop;
  tools.sort((a, b) => b.count - a.count);

  return {
    scanMs: Math.max(1, Date.now() - t0),
    totalFilesFound: claudeFiles.length + codexFiles.length,
    claude: claudeSum,
    codex: codexSum,
    sessions,
    tools: tools.slice(0, 12),
  };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(Math.round(n));
}
