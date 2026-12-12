export const USAGE_VERSION = "20.1.3";
export const USAGE_TIMEZONE = "America/Los_Angeles";
export const USAGE_SCOPE = "Local CLI usage on Nimal’s MacBook";
const CLOUD_USAGE_SCOPE = "Local CLI and recorded Claude Code Cloud usage";
export const PUBLIC_USAGE_REPO = "nimalp123/nimalp123";
export const PUBLIC_USAGE_PATH = "data/token-usage.json";

const agents = new Set([
  "claude", "codex", "antigravity", "grok", "hermes", "kimi", "opencode", "other", "cursor", "grok-bot",
]);
export const USAGE_METRICS = [
  "inputTokens", "outputTokens", "cacheCreationTokens", "cacheReadTokens",
  "totalTokens", "totalCost",
];
const components = USAGE_METRICS.slice(0, 4);
const codexSpeeds = new Set(["standard", "fast", "ultrafast", "flex", "batch", "unknown"]);
const accountModels = /^(?:gpt-[0-9][a-z0-9.-]{0,79}|other)$/;

function invalid() {
  throw new Error("Invalid usage data");
}

function number(value, cost = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 ||
      (!cost && !Number.isSafeInteger(value))) invalid();
  return value;
}

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid();
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid();
  return value;
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) invalid();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) invalid();
  return value;
}

export function sanitizeCodexAccount(value) {
  const observedAt = timestamp(value?.observedAt);
  if (!Array.isArray(value.daily) || !value.daily.length || value.daily.length > 3660) invalid();
  const daily = value.daily.map((row) => ({ date: date(row?.date), tokens: number(row?.tokens) }))
    .sort((first, second) => first.date.localeCompare(second.date));
  if (new Set(daily.map((row) => row.date)).size !== daily.length) invalid();
  const totalTokens = number(daily.reduce((total, row) => total + row.tokens, 0));
  const modelActivity = value.modelActivity === undefined ? undefined : sanitizeCodexModelActivity(value.modelActivity);
  return { observedAt, totalTokens, daily, ...(modelActivity ? { modelActivity } : {}) };
}

function sanitizeCodexModelActivity(daily) {
  if (!Array.isArray(daily) || daily.length > 30) invalid();
  const result = daily.map((row) => {
    const day = date(row?.date);
    if (!Array.isArray(row.models) || !row.models.length || row.models.length > 100) invalid();
    const models = row.models.map((item) => {
      const { model, speed, share } = item ?? {};
      if (typeof model !== "string" || !accountModels.test(model) || !codexSpeeds.has(speed) ||
          number(share, true) <= 0 || share > 100) invalid();
      return { model, speed, share };
    });
    if (new Set(models.map(({ model, speed }) => `${model}:${speed}`)).size !== models.length ||
        Math.abs(models.reduce((sum, model) => sum + model.share, 0) - 100) > 0.01) invalid();
    models.sort((a, b) => b.share - a.share || a.model.localeCompare(b.model) || a.speed.localeCompare(b.speed));
    return { date: day, models };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (new Set(result.map((row) => row.date)).size !== result.length) invalid();
  return result;
}

export function collectCodexModelActivity(value) {
  if (value?.units !== "percent" || !Array.isArray(value.data) || value.data.length > 30) invalid();
  const result = [];
  for (const day of value.data) {
    if (!Array.isArray(day?.models)) invalid();
    const rows = new Map();
    for (const item of day.models) {
      const amount = number(item?.credits, true);
      if (amount === 0) continue;
      const model = typeof item.model === "string" && accountModels.test(item.model) ? item.model : "other";
      const speed = codexSpeeds.has(item.speed) ? item.speed : "unknown";
      const key = `${model}:${speed}`;
      const prior = rows.get(key)?.amount ?? 0;
      rows.set(key, { model, speed, amount: prior + amount });
    }
    if (!rows.size) continue;
    const total = [...rows.values()].reduce((sum, row) => sum + row.amount, 0);
    const models = [...rows.values()].map(({ model, speed, amount }) => ({
      model, speed, share: Number((amount / total * 100).toFixed(6)),
    })).filter(({ share }) => share > 0);
    result.push({ date: day.date, models });
  }
  return sanitizeCodexModelActivity(result);
}

function sanitizeRecordedCodexModels(value, totals) {
  if (!Array.isArray(value) || value.length > 100) invalid();
  const models = value.map((item) => {
    const { model, tokens, estimatedCost, speeds } = item ?? {};
    if (modelNames([model]).length !== 1 || !Array.isArray(speeds)) invalid();
    const grouped = speeds.map((entry) => {
      const { speed, tokens } = entry ?? {};
      if (!codexSpeeds.has(speed)) invalid();
      return { speed, tokens: number(tokens) };
    }).sort((a, b) => a.speed.localeCompare(b.speed));
    if (new Set(grouped.map(({ speed }) => speed)).size !== grouped.length ||
        grouped.reduce((sum, entry) => sum + entry.tokens, 0) > number(tokens)) invalid();
    return { model, tokens, estimatedCost: number(estimatedCost, true), speeds: grouped };
  }).sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
  const estimatedCost = models.reduce((sum, model) => sum + model.estimatedCost, 0);
  if (new Set(models.map(({ model }) => model)).size !== models.length ||
      models.reduce((sum, model) => sum + model.tokens, 0) > totals.totalTokens ||
      estimatedCost - totals.totalCost > Math.max(1e-7, totals.totalCost * 1e-10)) invalid();
  return models;
}

function recordedCodexModels(entry, totals) {
  if (!Array.isArray(entry.modelBreakdowns)) return;
  const tokens = (row) => components.reduce((sum, key) => sum + number(row[key] ?? 0), 0);
  return sanitizeRecordedCodexModels(entry.modelBreakdowns.map((model) => {
    if (!model || (model.tierBreakdowns !== undefined && !Array.isArray(model.tierBreakdowns))) invalid();
    return {
      model: model.modelName, tokens: tokens(model), estimatedCost: model.cost,
      speeds: (model.tierBreakdowns ?? []).map((tier) => {
        if (!tier) invalid();
        return { speed: codexSpeeds.has(tier.tier) ? tier.tier : "unknown", tokens: tokens(tier) };
      }),
    };
  }), totals);
}

function metrics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return Object.fromEntries(USAGE_METRICS.map((key) => [key, number(
    value[key] ?? (key === "cacheCreationTokens" || key === "cacheReadTokens" ? 0 : undefined),
    key === "totalCost",
  )]));
}

function zero() {
  return Object.fromEntries(USAGE_METRICS.map((key) => [key, 0]));
}

function add(target, value) {
  for (const key of USAGE_METRICS) target[key] = number(target[key] + value[key], key === "totalCost");
}

function equalMetrics(first, second) {
  for (const key of USAGE_METRICS) {
    const tolerance = key === "totalCost" ? Math.max(0.0000001, first[key] * 1e-10) : 0;
    if (Math.abs(first[key] - second[key]) > tolerance) invalid();
  }
}

function agentId(value) {
  return agents.has(value) ? value : "other";
}

function modelNames(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) invalid();
  for (const name of value) {
    // ccusage emits model identifiers, including provider/model namespaces.
    // Reject malformed labels rather than publishing paths, URLs, or free text.
    if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+/@-]{0,199}$/.test(name) ||
        name.split("/").some((part) => part === ".." || part === "." || part === "")) invalid();
  }
  return [...new Set(value)].sort();
}

function recordedModels(value) {
  const lists = [modelNames(value.models), modelNames(value.modelsUsed)];
  if (value.modelBreakdowns !== undefined) {
    if (!Array.isArray(value.modelBreakdowns)) invalid();
    lists.push(modelNames(value.modelBreakdowns.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid();
      return entry.modelName;
    })));
  }
  const available = lists.filter((list) => list !== undefined);
  return available.length ? [...new Set(available.flat())].sort() : undefined;
}

function sortedAgents(map) {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, counts]) => ({
    id, ...counts, ...(counts.models === undefined ? {} : { models: [...counts.models] }),
  }));
}

function mergeAgent(map, id, counts, models = counts.models) {
  if (!map.has(id)) map.set(id, zero());
  const target = map.get(id);
  add(target, counts);
  if (models !== undefined) target.models = [...new Set([...(target.models ?? []), ...models])].sort();
}

function unpricedTokens(row, unpriced) {
  // The aggregate and agent breakdowns describe the same usage. Read exactly one.
  const breakdowns = Array.isArray(row.modelBreakdowns)
    ? row.modelBreakdowns
    : Array.isArray(row.agents)
      ? row.agents.flatMap((entry) => entry.modelBreakdowns ?? [])
      : [];
  if (!Array.isArray(breakdowns)) invalid();
  let result = 0;
  for (const breakdown of breakdowns) {
    if (!breakdown || typeof breakdown.modelName !== "string") invalid();
    const tokens = components.reduce((sum, key) => sum + number(breakdown[key] ?? 0), 0);
    number(tokens);
    if (unpriced.has(breakdown.modelName)) result = number(result + tokens);
  }
  return result;
}

/** Build public data from an allowlist: usage, agent IDs, and authorized model identifiers. */
export function buildPublicUsage(input, {
  generatedAt = new Date().toISOString(),
  version = USAGE_VERSION,
  claudeCloud = false,
  codexAccount,
} = {}) {
  if (!input || !Array.isArray(input.daily) || input.daily.length === 0 ||
      typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) invalid();
  timestamp(generatedAt);
  const unpricedNames = input.totals?.unpricedModels ?? [];
  if (!Array.isArray(unpricedNames) || unpricedNames.some((value) => typeof value !== "string")) invalid();
  const unpriced = new Set(unpricedNames);
  const days = new Map();
  let gapTokens = 0;
  for (const row of input.daily) {
    if (!row || typeof row !== "object") invalid();
    const day = date(row.period ?? row.date);
    const counts = metrics(row);
    const grouped = new Map();
    let codexModels;
    const hasAgents = Array.isArray(row.agents) && row.agents.length > 0;
    if (row.agents !== undefined && !Array.isArray(row.agents)) invalid();
    if (hasAgents) {
      const sum = zero();
      for (const entry of row.agents) {
        const values = metrics(entry);
        add(sum, values);
        const id = agentId(entry.agent ?? entry.id);
        if (id === "codex") codexModels = recordedCodexModels(entry, values);
        mergeAgent(grouped, id, values, recordedModels(entry));
      }
      equalMetrics(counts, sum);
    } else {
      const id = agentId(row.agent ?? "claude");
      if (id === "codex") codexModels = recordedCodexModels(row, counts);
      mergeAgent(grouped, id, counts, recordedModels(row));
    }
    const rawAgent = typeof row.agent === "string" ? row.agent : "claude";
    const aggregate = hasAgents || rawAgent === "all";
    if (!days.has(day)) days.set(day, { counts: zero(), agents: new Map(), aggregate: false, rawAgents: new Set() });
    const target = days.get(day);
    // Multiple distinct agent rows are valid; repeated aggregate/agent rows are ambiguous.
    if (target.rawAgents.size && (aggregate || target.aggregate || target.rawAgents.has(rawAgent))) invalid();
    target.rawAgents.add(rawAgent);
    target.aggregate ||= aggregate;
    add(target.counts, counts);
    for (const [id, values] of grouped) mergeAgent(target.agents, id, values);
    if (row.codexModels !== undefined || codexModels !== undefined) {
      const codex = grouped.get("codex");
      if (!codex) invalid();
      target.codexModels = row.codexModels === undefined ? codexModels : sanitizeRecordedCodexModels(row.codexModels, codex);
    }
    gapTokens = number(gapTokens + unpricedTokens(row, unpriced));
  }
  const totals = zero();
  const allAgents = new Map();
  const daily = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, values]) => {
    add(totals, values.counts);
    for (const [id, counts] of values.agents) mergeAgent(allAgents, id, counts);
    return { date: day, ...values.counts, agents: sortedAgents(values.agents),
      ...(values.codexModels === undefined ? {} : { codexModels: values.codexModels }) };
  });
  if (input.totals && USAGE_METRICS.every((key) => input.totals[key] !== undefined)) {
    equalMetrics(totals, metrics(input.totals));
  }
  return {
    schemaVersion: 1,
    generatedAt,
    timezone: USAGE_TIMEZONE,
    source: { tool: "ccusage", version, scope: claudeCloud ? CLOUD_USAGE_SCOPE : USAGE_SCOPE },
    ...(claudeCloud ? { claudeCloud: true } : {}),
    ...(codexAccount ? { codexAccount: sanitizeCodexAccount(codexAccount) } : {}),
    coverage: { from: daily[0].date, through: daily.at(-1).date },
    pricingGap: { modelCount: unpriced.size, totalTokens: gapTokens },
    totals,
    agents: sortedAgents(allAgents),
    daily,
  };
}

/** Revalidate public snapshots and reconstruct them instead of forwarding unknown fields. */
export function validatePublicUsage(input) {
  if (!input || input.schemaVersion !== 1 || input.timezone !== USAGE_TIMEZONE ||
      input.source?.tool !== "ccusage" || !Array.isArray(input.agents) ||
      (input.claudeCloud !== undefined && input.claudeCloud !== true)) invalid();
  const output = buildPublicUsage({
    // Raw collector fields cannot become public labels through validation.
    daily: Array.isArray(input.daily) ? input.daily.map((row) => {
      if (!row || typeof row !== "object" || !Array.isArray(row.agents)) invalid();
      return {
        date: row.date,
        ...metrics(row),
        ...(row.codexModels === undefined ? {} : { codexModels: row.codexModels }),
        agents: row.agents.map((entry) => {
          if (!entry || typeof entry !== "object" || !agents.has(entry.id)) invalid();
          const models = modelNames(entry.models);
          return { id: entry.id, ...metrics(entry), ...(models === undefined ? {} : { models }) };
        }),
      };
    }) : undefined,
    totals: input.totals,
  }, {
    generatedAt: input.generatedAt, version: input.source.version, claudeCloud: input.claudeCloud,
    codexAccount: input.codexAccount === undefined ? undefined : sanitizeCodexAccount(input.codexAccount),
  });
  if (input.codexAccount && input.codexAccount.totalTokens !== output.codexAccount.totalTokens) invalid();
  if (input.dashboardUsage !== undefined) {
    output.dashboardUsage = {
      importedAt: timestamp(input.dashboardUsage?.importedAt),
      through: date(input.dashboardUsage?.through),
    };
  }
  equalMetrics(output.totals, metrics(input.totals));
  if (input.coverage?.from !== output.coverage.from || input.coverage?.through !== output.coverage.through) invalid();
  const providedAgents = new Map();
  for (const entry of input.agents) {
    if (!entry || !agents.has(entry.id) || providedAgents.has(entry.id)) invalid();
    const models = modelNames(entry.models);
    providedAgents.set(entry.id, { ...metrics(entry), ...(models === undefined ? {} : { models }) });
  }
  if (providedAgents.size !== output.agents.length) invalid();
  for (const entry of output.agents) {
    if (!providedAgents.has(entry.id)) invalid();
    const provided = providedAgents.get(entry.id);
    equalMetrics(entry, provided);
    if (provided.models !== undefined && JSON.stringify(provided.models) !== JSON.stringify(entry.models ?? [])) invalid();
  }
  const modelCount = number(input.pricingGap?.modelCount);
  const totalTokens = number(input.pricingGap?.totalTokens);
  const componentTotal = components.reduce((sum, key) => sum + output.totals[key], 0);
  const gapLimit = output.dashboardUsage ? Math.max(output.totals.totalTokens, componentTotal) : componentTotal;
  if (totalTokens > gapLimit || (modelCount === 0 && totalTokens !== 0)) invalid();
  output.pricingGap = { modelCount, totalTokens };
  return output;
}

export function sameUsage(first, second) {
  const { generatedAt: _first, ...a } = validatePublicUsage(first);
  const { generatedAt: _second, ...b } = validatePublicUsage(second);
  return JSON.stringify(a) === JSON.stringify(b);
}

export function serializeUsage(value) {
  return `${JSON.stringify(validatePublicUsage(value), null, 2)}\n`;
}

/** A narrow public-file publisher. Callers cannot override its repository, branch, or path. */
export async function publishPublicUsage(snapshot, { api } = {}) {
  if (typeof api !== "function") throw new Error("GitHub API is not configured");
  const sanitized = validatePublicUsage(snapshot);
  async function verifyPublicTarget() {
    const result = await api(`repos/${PUBLIC_USAGE_REPO}`, { method: "GET" });
    if (result.status !== 200 || result.data?.full_name !== PUBLIC_USAGE_REPO ||
        result.data?.private !== false || result.data?.visibility !== "public" ||
        result.data?.default_branch !== "main") throw new Error("Public usage repository check failed");
  }
  async function existing() {
    const result = await api(`repos/${PUBLIC_USAGE_REPO}/contents/${PUBLIC_USAGE_PATH}?ref=main`, { method: "GET" });
    if (result.status === 404) return undefined;
    if (result.status !== 200 || result.data?.type !== "file" || result.data?.path !== PUBLIC_USAGE_PATH ||
        result.data?.encoding !== "base64" || !/^[a-f0-9]{40}$/.test(result.data?.sha ?? "")) {
      throw new Error("Public usage snapshot could not be read");
    }
    let data;
    try { data = JSON.parse(Buffer.from(result.data.content, "base64").toString("utf8")); }
    catch { throw new Error("Public usage snapshot is invalid"); }
    return { sha: result.data.sha, data: validatePublicUsage(data) };
  }
  await verifyPublicTarget();
  let current = await existing();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (current && sameUsage(current.data, sanitized)) return { changed: false };
    await verifyPublicTarget();
    const body = {
      message: "Update token usage snapshot",
      branch: "main",
      content: Buffer.from(serializeUsage(sanitized)).toString("base64"),
      ...(current ? { sha: current.sha } : {}),
    };
    const result = await api(`repos/${PUBLIC_USAGE_REPO}/contents/${PUBLIC_USAGE_PATH}`, { method: "PUT", body });
    if (result.status === 200 || result.status === 201) return { changed: true };
    if (attempt === 0 && (result.status === 409 || result.status === 422)) {
      await verifyPublicTarget();
      current = await existing();
    } else throw new Error("Public usage snapshot could not be published");
  }
  throw new Error("Public usage snapshot could not be published");
}
