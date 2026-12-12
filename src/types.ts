export type Category =
  | "Ingestion"
  | "Execution"
  | "MCP"
  | "Subagent"
  | "Conversation"
  | "Authoring"
  | "Reasoning"
  | "Other";

export interface TurnUsage {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

export interface ToolUseRef {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ContentBlock {
  kind: "tool_result" | "user_text" | "model_output";
  category: Category;
  toolName?: string;
  toolUseId?: string; // for tool_result: links to the originating tool_use
  label: string;
  chars: number;
  estTokens: number; // Math.round(chars / 4)
}

export interface AssistantTurn {
  index: number; // 0-based, main-chain assistant turns only
  contextTokens: number; // input + cacheCreation + cacheRead
  usage: TurnUsage;
  toolUses: ToolUseRef[];
  text: string; // concatenated text blocks
  thinking?: string; // concatenated thinking blocks (output-only; not kept in later context)
  enteringBlocks: ContentBlock[]; // content that entered context since the previous turn
}

export interface ToolCall {
  name: string;
  key: string;
  turn: number;
  durationMs: number | null;
  isError: boolean;
  errorReason: string;
  resultEstTokens: number;
}

export interface ParsedSession {
  sessionName: string;
  eventCount: number; // count of relevant (user/assistant) events
  turns: AssistantTurn[]; // main-chain assistant turns with usage
  sidechainTurnCount: number;
  toolCalls: ToolCall[];
  compactionTurns?: number[]; // turn indices where a recorded compaction took effect
}

export interface Timeline {
  series: number[];
  compactions: number[];
  peak: { turn: number; tokens: number };
  fixedOverhead: number;
}

export interface Spike {
  turn: number;
  deltaTokens: number;
  culpritCategory: Category;
  culpritLabel: string;
  culpritEstTokens: number;
  estimated: boolean;
}

export interface DeadWeightItem {
  kind: "redundant-reread" | "read-then-unreferenced";
  precise: boolean;
  label: string;
  detail: string;
  estTokens?: number;
}

export interface CategoryBreakdown {
  category: Category;
  tokens: number;
  pct: number;
  note: string;
}

export interface WindowBreakdownRow {
  label: string;
  tokens: number;
  pct: number;
  note: string;
}

export interface WindowBreakdown {
  turn: number;
  windowTokens: number;
  rows: WindowBreakdownRow[];
}

export interface ToolRollup {
  name: string;
  totalMs: number;
  count: number;
  avgMs: number;
  topTargets: { key: string; totalMs: number; count: number }[];
}

export interface FailureGroup {
  name: string;
  key: string;
  count: number;
  reason: string;
  turns: number[];
}

export interface TokenGroup {
  name: string;
  key: string;
  tokens: number;
  count: number;
}

export interface Insights {
  slowest: ToolRollup[];
  failures: FailureGroup[];
  tokenHogs: TokenGroup[];
  takeaways: string[];
}

export interface CrossToolRollup {
  name: string;
  totalMs: number;
  count: number;
  sessions: number;
  topTargets: { key: string; totalMs: number; count: number }[];
}

export interface CrossFailureGroup {
  name: string;
  key: string;
  count: number;
  sessions: number;
  reason: string;
}

export interface CrossTokenGroup {
  name: string;
  key: string;
  tokens: number;
  count: number;
  sessions: number;
}

export interface SessionSummary {
  path: string;
  peakTokens: number;
  turns: number;
}

export interface CrossSessionReport {
  sessionCount: number;
  projectCount: number;
  totalToolCalls: number;
  totalMs: number;
  totalResultTokens: number;
  slowest: CrossToolRollup[];
  failures: CrossFailureGroup[];
  tokenHogs: CrossTokenGroup[];
  heaviest: SessionSummary[];
}
