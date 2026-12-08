export type HarnessKind = "claude" | "codex";

export interface TurnPoint {
  turn: number;
  contextTokens: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  compactedFrom: number; // > 0 when a compaction cliff dropped from this value
  toolHint: string;
}

export interface SessionRecord {
  id: string;
  shortId: string;
  harness: HarnessKind;
  projectLabel: string;
  publicLabel: string;
  mtimeMs: number;
  turns: number;
  peakContext: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  compactions: number;
  topTool: string;
  curve: TurnPoint[];
}

export interface HarnessSummary {
  harness: HarnessKind;
  label: string;
  sessions: number;
  turns: number;
  totalInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  compactions: number;
  topTool: string;
}

export interface ToolCount {
  name: string;
  harness: HarnessKind;
  count: number;
}

export interface ScanResult {
  scanMs: number;
  totalFilesFound: number;
  claude: HarnessSummary;
  codex: HarnessSummary;
  sessions: SessionRecord[];
  tools: ToolCount[];
}
