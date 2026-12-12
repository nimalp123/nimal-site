export type UsageMetrics = {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  totalCost: number;
};

export type UsageAgent = UsageMetrics & { id: string; models?: string[] };
export type CodexSpeed = "standard" | "fast" | "ultrafast" | "flex" | "batch" | "unknown";
export type CodexRecordedModel = {
  model: string;
  tokens: number;
  estimatedCost: number;
  speeds: { speed: CodexSpeed; tokens: number }[];
};
export type CodexAccount = {
  observedAt: string;
  totalTokens: number;
  daily: { date: string; tokens: number }[];
  modelActivity?: { date: string; models: { model: string; speed: CodexSpeed; share: number }[] }[];
};
export type UsageDay = UsageMetrics & { date: string; agents: UsageAgent[]; codexModels?: CodexRecordedModel[] };
export type UsageSnapshot = {
  schemaVersion: 1;
  generatedAt: string;
  timezone: string;
  source: { tool: string; version: string; scope: string };
  claudeCloud?: true;
  codexAccount?: CodexAccount;
  dashboardUsage?: { importedAt: string; through: string };
  coverage: { from: string; through: string };
  pricingGap: { modelCount: number; totalTokens: number };
  totals: UsageMetrics;
  agents: UsageAgent[];
  daily: UsageDay[];
};
