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
  kind: "tool_result" | "user_text";
  toolName?: string;
  toolUseId?: string; // for tool_result: links to the originating tool_use
  label: string; // e.g. "Read server.log", "Bash \"npm test\"", "user message"
  chars: number;
  estTokens: number; // Math.round(chars / 4)
}

export interface AssistantTurn {
  index: number; // 0-based, main-chain assistant turns only
  contextTokens: number; // input + cacheCreation + cacheRead
  usage: TurnUsage;
  toolUses: ToolUseRef[];
  text: string; // concatenated text blocks
  enteringBlocks: ContentBlock[]; // content that entered context since the previous turn
}

export interface ParsedSession {
  sessionName: string;
  eventCount: number; // count of relevant (user/assistant) events
  turns: AssistantTurn[]; // main-chain assistant turns with usage
  sidechainTurnCount: number;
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
