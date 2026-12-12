import { test } from "node:test";
import assert from "node:assert/strict";
import { importDashboardUsage, mergeDashboardUsage, validateDashboardUsage } from "./dashboard-usage.mjs";
import { buildPublicUsage } from "./usage-utils.mjs";
import { createTokenUsageHandler } from "../server/token-usage.js";

const header = "Date,Cloud Agent ID,Automation ID,Product,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost";
const beforeMidnight = '2026-12-08T07:59:59.000Z,"private, ""session""",private,CusTor,grok-bot-default,0,10,20,5,35,Included';
const afterMidnight = "2026-12-08T08:00:00.000Z,private,,Cursor,claude-sonnet-5-5,1000,1000000,1000000,1000000,3001000,Included";
const nextDate = "2026-12-09T08:00:00.000Z,,,Cursor,private-model-identifier,0,1,0,0,6,Included";
const exported = (...rows) => [header, ...rows, ""].join("\r\n");

test("dashboard CSV preserves the reported count, groups on Pacific dates, and drops account fields", () => {
  const usage = importDashboardUsage([exported(beforeMidnight, beforeMidnight, afterMidnight, nextDate)]);
  assert.equal(usage.days[0].rows[0].date, "2026-12-07");
  assert.equal(usage.days[0].rows[0].totalTokens, 70);
  assert.equal(usage.days[0].rows[0].id, "grok-bot");
  assert.equal(usage.days[0].rows[1].date, "2026-12-08");
  assert.equal(usage.days[1].rows[0].model, "other");
  assert.doesNotMatch(JSON.stringify(usage), /private|Included|Cloud Agent/);
  assert.throws(() => importDashboardUsage([exported(afterMidnight.replace("3001000", "999"))]), /Invalid dashboard/);
  assert.throws(() => validateDashboardUsage({ ...usage, days: [usage.days[0], usage.days[0]] }), /Invalid dashboard/);
});

test("new dashboard exports replace overlapping UTC days and keep distinct days", () => {
  const usage = importDashboardUsage([exported(beforeMidnight, afterMidnight, nextDate)]);
  const updated = importDashboardUsage([exported(beforeMidnight)], usage);
  assert.equal(updated.days.length, 2);
  assert.equal(updated.days[0].rows.length, 1);
  assert.equal(updated.days[1].rows[0].totalTokens, 6);
  assert.deepEqual(importDashboardUsage([exported(beforeMidnight)], updated).days, updated.days);
});

test("dashboard totals preserve native prices and model attribution while tracking unsupported pricing", () => {
  const base = buildPublicUsage({ daily: [{
    date: "2026-12-08", agent: "codex", inputTokens: 60, outputTokens: 40, totalTokens: 100, totalCost: 8,
    modelBreakdowns: [{ modelName: "gpt-6.2-astra", inputTokens: 60, outputTokens: 40, cost: 8, tierBreakdowns: [
      { tier: "fast", inputTokens: 60, outputTokens: 40 },
    ] }],
  }] }, { codexAccount: { observedAt: "2026-12-09T19:00:00.000Z", daily: [{ date: "2026-12-08", tokens: 165 }] } });
  const usage = importDashboardUsage([exported(beforeMidnight, afterMidnight, nextDate)]);
  const snapshot = mergeDashboardUsage(base, usage);
  assert.deepEqual(snapshot.codexAccount, base.codexAccount);
  assert.deepEqual(snapshot.daily[1].codexModels, base.daily[0].codexModels);
  assert.equal(snapshot.totals.totalTokens, 3_001_141);
  assert.equal(snapshot.totals.totalCost.toFixed(6), "20.100060");
  assert.equal(snapshot.pricingGap.totalTokens, 1006);
  assert.equal(snapshot.agents.find(({ id }) => id === "grok-bot").totalCost, 0.00006);
  assert.equal(snapshot.agents.find(({ id }) => id === "cursor").cacheCreationTokens, 1000);
});

test("Grok Bot uses Grok 4.7 prices on whole requests at the long-context threshold", () => {
  const base = buildPublicUsage({ daily: [{
    date: "2026-12-08", inputTokens: 60, outputTokens: 40, totalTokens: 100, totalCost: 8,
  }] });
  const usage = importDashboardUsage([exported(
    "2026-12-08T08:00:00.000Z,,,Cursor,grok-bot-cua,20000,30000,150000,600,200600,Included",
    "2026-12-08T08:00:01.000Z,,,Cursor,grok-bot-cua,19999,30000,150000,601,200600,Included",
  )]);
  const row = usage.days[0].rows[0];
  assert.deepEqual(row.longContext, { inputTokens: 50_000, cacheReadTokens: 150_000, outputTokens: 600 });
  const grokCost = (data) => mergeDashboardUsage(base, data).agents.find(({ id }) => id === "grok-bot").totalCost;
  assert.equal(grokCost(usage), 0.535804);
  row.longContext.cacheReadTokens = row.cacheReadTokens + 1;
  assert.throws(() => validateDashboardUsage(usage), /Invalid dashboard/);
  delete row.longContext;
  assert.equal(grokCost(usage), 0.357204);
});

test("the API keeps each valid feed when the other feed is temporarily unavailable", async () => {
  const base = buildPublicUsage({ daily: [{
    date: "2026-12-08", inputTokens: 60, outputTokens: 40, totalTokens: 100, totalCost: 8,
  }] });
  const fallback = importDashboardUsage([exported(beforeMidnight)], undefined, "2026-12-08T08:00:00.000Z");
  const live = importDashboardUsage([exported(afterMidnight)], fallback, "2026-12-08T09:00:00.000Z");
  let time = 0;
  const handler = createTokenUsageHandler({
    fallback: base, dashboardFallback: fallback, now: () => time,
    fetchImpl: async (url) => {
      if (url.endsWith("/dashboard-usage.json")) return time ? { ok: false } : { ok: true, json: async () => live };
      return time ? { ok: true, json: async () => base } : { ok: false };
    },
  });
  async function query() {
    const headers = {};
    let body;
    const response = { setHeader(name, value) { headers[name] = value; }, end(value) { body = value; } };
    await handler({ method: "GET", headers: {} }, response);
    assert.equal(response.statusCode, 200);
    return { source: headers["X-Usage-Source"], snapshot: JSON.parse(body) };
  }
  const offline = await query();
  assert.equal(offline.source, "snapshot");
  assert.equal(offline.snapshot.totals.totalTokens, 3_001_100);
  time = 60_000;
  const online = await query();
  assert.equal(online.source, "live");
  assert.equal(online.snapshot.totals.totalTokens, 3_001_100);
});
