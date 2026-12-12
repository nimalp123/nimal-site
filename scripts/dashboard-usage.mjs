import { USAGE_METRICS, USAGE_TIMEZONE, buildPublicUsage, validatePublicUsage } from "./usage-utils.mjs";

export const DASHBOARD_USAGE_PATH = "data/dashboard-usage.json";
const pacificDate = new Intl.DateTimeFormat("en-CA", { timeZone: USAGE_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const dashboardAgents = new Set(["cursor", "grok-bot"]);
const grokLongContextThreshold = 200_000;
const publicModels = new Set([
  "claude-sonnet-5-5", "cursor-grok-4.6-xhigh-fast", "gemini-2.5-flash",
  "gpt-5-high", "gpt-5.6-luna-high", "grok-4.7-xhigh-fast", "jev-1.14.0",
  "grok-bot-1p6t-cua-s120", "grok-bot-automation", "grok-bot-cua",
  "grok-bot-default", "grok-bot-fp4-tailpatch-v3-medium", "grok-bot-voice-copy", "other",
]);
const columns = [
  "Date", "Model", "Input (w/ Cache Write)", "Input (w/o Cache Write)", "Cache Read", "Output Tokens", "Total Tokens",
];

function invalid() {
  throw new Error("Invalid dashboard usage export or aggregate");
}

function calendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      new Date(value).toJSON()?.slice(0, 10) !== value) invalid();
  return value;
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function csvRows(csv) {
  // Match fields separately from delimiters so quoted cells can contain commas or line breaks.
  const fields = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/gy;
  const rows = [];
  let cursor = 0;
  let row = [];
  while (cursor < csv.length) {
    const match = fields.exec(csv);
    if (!match || match.index !== cursor || !match[0].length) invalid();
    const [, raw, delimiter] = match;
    row.push(raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw);
    cursor = fields.lastIndex;
    if (delimiter !== ",") {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push([...row, ""]);
  return rows;
}

export function validateDashboardUsage(input) {
  if (input?.schemaVersion !== 1 || typeof input.importedAt !== "string" ||
      new Date(input.importedAt).toJSON() !== input.importedAt ||
      !Array.isArray(input.days) || !input.days.length) invalid();
  const days = input.days.map(({ utcDate, rows }) => {
    calendarDate(utcDate);
    if (!Array.isArray(rows)) invalid();
    const previousDate = new Date(Date.parse(utcDate) - 86_400_000).toISOString().slice(0, 10);
    const clean = rows.map(({ date, id, model, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens, longContext }) => {
      if ((date !== previousDate && date !== utcDate) || !dashboardAgents.has(id) || !publicModels.has(model)) invalid();
      const parts = [inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens].map(count);
      if (parts.reduce((sum, value) => sum + value, 0) > count(totalTokens) || totalTokens === 0) invalid();
      const row = { date, id, model, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens };
      if (longContext !== undefined) {
        const longInput = count(longContext?.inputTokens);
        const longCacheRead = count(longContext?.cacheReadTokens);
        const longOutput = count(longContext?.outputTokens);
        if (id !== "grok-bot" || longInput + longCacheRead < grokLongContextThreshold ||
            longInput > inputTokens + cacheCreationTokens || longCacheRead > cacheReadTokens || longOutput > outputTokens) invalid();
        row.longContext = { inputTokens: longInput, cacheReadTokens: longCacheRead, outputTokens: longOutput };
      }
      return row;
    });
    if (new Set(clean.map((row) => `${row.date}/${row.id}/${row.model}`)).size !== clean.length) invalid();
    return { utcDate, rows: clean };
  });
  if (new Set(days.map((day) => day.utcDate)).size !== days.length) invalid();
  return { schemaVersion: 1, importedAt: input.importedAt, days: days.sort((a, b) => a.utcDate.localeCompare(b.utcDate)) };
}

export function importDashboardUsage(exports, previous, importedAt = new Date().toISOString()) {
  const days = new Map(previous ? validateDashboardUsage(previous).days.map((day) => [day.utcDate, day]) : []);
  for (const csv of exports) {
    const [header, ...records] = csvRows(csv.replace(/^\uFEFF/, ""));
    if (!header || new Set(header).size !== header.length || !columns.every((name) => header.includes(name))) invalid();
    const positions = new Map(header.map((name, index) => [name, index]));
    const current = new Map();
    for (const record of records) {
      if (record.length === 1 && record[0] === "") continue;
      if (record.length !== header.length) invalid();
      const get = (name) => record[positions.get(name)];
      const stamp = get("Date");
      const instant = new Date(stamp);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(stamp) ||
          instant.toJSON()?.slice(0, 10) !== stamp.slice(0, 10)) invalid();
      const utcDate = instant.toISOString().slice(0, 10);
      if (!current.has(utcDate)) current.set(utcDate, new Map());
      const date = pacificDate.format(instant);
      const label = get("Model");
      const product = get("Product")?.toLowerCase();
      // Grok Bot aliases are present even when the dashboard labels the product Cursor.
      const id = label.startsWith("grok-bot-") || product === "grok bot" ? "grok-bot" : "cursor";
      // The local Grok Build collector already handles that product.
      if (id === "cursor" && product === "grok build") continue;
      const [cacheCreationTokens, inputTokens, cacheReadTokens, outputTokens, totalTokens] =
        columns.slice(2).map((name) => {
          const field = get(name);
          if (!/^\d*$/.test(field)) invalid();
          return count(Number(field));
        });
      if (!totalTokens && !cacheCreationTokens && !inputTokens && !cacheReadTokens && !outputTokens) continue;
      if (inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens > totalTokens) invalid();
      const model = publicModels.has(label) ? label : "other";
      const key = `${date}/${id}/${model}`;
      const rows = current.get(utcDate);
      const group = rows.get(key) ?? { date, id, model, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0 };
      const metrics = { inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens };
      for (const [name, value] of Object.entries(metrics)) group[name] = count(group[name] + value);
      const uncachedInput = inputTokens + cacheCreationTokens;
      if (id === "grok-bot" && uncachedInput + cacheReadTokens >= grokLongContextThreshold) {
        const long = group.longContext ??= { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
        long.inputTokens += uncachedInput;
        long.cacheReadTokens += cacheReadTokens;
        long.outputTokens += outputTokens;
      }
      rows.set(key, group);
    }
    if (!current.size) invalid();
    // Whole UTC export days replace earlier imports. A UTC day can span two Pacific dates.
    for (const [utcDate, rows] of current) {
      days.set(utcDate, { utcDate, rows: [...rows].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row) });
    }
  }
  return validateDashboardUsage({ schemaVersion: 1, importedAt, days: [...days.values()] });
}

function dashboardPrice(row) {
  const { id, model, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens } = row;
  const remainder = totalTokens - inputTokens - outputTokens - cacheCreationTokens - cacheReadTokens;
  if (id === "grok-bot") {
    // Apply Grok 4.7 xhigh as an estimate for every alias. Cache writes use the uncached input rate.
    // Long-context rates double the standard token rates. Legacy exports have only standard-rate totals.
    const long = row.longContext;
    const fresh = inputTokens + cacheCreationTokens + (long?.inputTokens ?? 0);
    const cached = cacheReadTokens + (long?.cacheReadTokens ?? 0);
    const generated = outputTokens + (long?.outputTokens ?? 0);
    return { totalCost: (2 * fresh + 0.5 * cached + 6 * generated) / 1e6, gap: remainder };
  }
  if (model === "claude-sonnet-5-5") {
    // The export omits cache write duration, so only price the other token types.
    return { totalCost: (2 * inputTokens + 0.1 * cacheReadTokens + 10 * outputTokens) / 1e6,
      gap: remainder + cacheCreationTokens };
  }
  return { totalCost: 0, gap: totalTokens };
}

export function mergeDashboardUsage(base, input) {
  const dashboard = validateDashboardUsage(input);
  const days = new Map(base.daily.map((day) => [day.date, { ...day, agents: [...day.agents] }]));
  if (base.agents.some(({ id }) => dashboardAgents.has(id))) invalid();
  const dailyAgents = new Map();
  let unpricedTokens = 0;
  const unpricedModels = new Set();
  const zero = Object.fromEntries(USAGE_METRICS.map((name) => [name, 0]));
  for (const { rows } of dashboard.days) {
    for (const row of rows) {
      const { date, id, model } = row;
      const key = `${date}/${id}`;
      if (!days.has(date)) days.set(date, { date, ...zero, agents: [] });
      const day = days.get(date);
      if (!dailyAgents.has(key)) {
        const agent = { id, ...zero, models: [] };
        dailyAgents.set(key, agent);
        day.agents.push(agent);
      }
      const agent = dailyAgents.get(key);
      if (!agent.models.includes(model)) agent.models.push(model);
      const { totalCost, gap } = dashboardPrice(row);
      if (gap) unpricedModels.add(model);
      unpricedTokens += gap;
      for (const name of USAGE_METRICS) {
        const increment = name === "totalCost" ? totalCost : row[name];
        agent[name] += increment;
        day[name] += increment;
      }
    }
  }
  return validatePublicUsage({
    ...buildPublicUsage({ daily: [...days.values()] }, {
      generatedAt: base.generatedAt, version: base.source.version,
      claudeCloud: base.claudeCloud, codexAccount: base.codexAccount,
    }),
    dashboardUsage: {
      importedAt: dashboard.importedAt,
      through: dashboard.days.flatMap(({ rows }) => rows.map(({ date }) => date)).sort().at(-1) ?? dashboard.days.at(-1).utcDate,
    },
    pricingGap: {
      modelCount: base.pricingGap.modelCount + unpricedModels.size,
      totalTokens: base.pricingGap.totalTokens + unpricedTokens,
    },
  });
}
