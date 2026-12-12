import { spawn } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { collectCodexModelActivity, sanitizeCodexAccount } from "./usage-utils.mjs";

const tokenFields = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
const cacheFields = ["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"];
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isId = (value) => typeof value === "string" && /^[a-z0-9_-]{1,160}$/i.test(value);
const isDateTime = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));

function readCounts(source, fields) {
  if (!source || fields.some((key) => !isCount(source[key] ?? 0))) return;
  return Object.fromEntries(fields.map((key) => [key, source[key] ?? 0]));
}

// Keep only the fields ccusage needs for pricing and deduplication. Never
// persist cloud transcript content or session titles.
export function claudeUsageRow(entry) {
  const message = entry?.message;
  if (entry?.type !== "assistant" || entry.isApiErrorMessage || !isDateTime(entry.timestamp) ||
      !isId(message?.id) || !isId(entry.sessionId) || !message.usage ||
      typeof message.model !== "string" || !/^claude-[a-z0-9.-]+$/i.test(message.model)) return;
  const usage = readCounts(message.usage, tokenFields);
  if (!usage || !tokenFields.some((key) => usage[key] > 0)) return;
  const cache = readCounts(message.usage.cache_creation, cacheFields);
  if (cache) usage.cache_creation = cache;
  if (["standard", "fast"].includes(message.usage.speed)) usage.speed = message.usage.speed;
  if (Array.isArray(message.usage.iterations)) {
    usage.iterations = message.usage.iterations
      .filter((iteration) => ["message", "advisor_message"].includes(iteration?.type))
      .map((iteration) => {
        const split = readCounts(iteration.cache_creation, cacheFields);
        return { type: iteration.type, ...(split ? { cache_creation: split } : {}) };
      });
  }
  return {
    type: "assistant",
    timestamp: new Date(entry.timestamp).toISOString(),
    sessionId: entry.sessionId,
    ...(isId(entry.uuid) ? { uuid: entry.uuid } : {}),
    ...(isId(entry.requestId) ? { requestId: entry.requestId } : {}),
    ...(typeof entry.isSidechain === "boolean" ? { isSidechain: entry.isSidechain } : {}),
    message: { id: message.id, model: message.model, usage },
  };
}

function rowKey(row) {
  return row.requestId
    ? [row.message.id, row.requestId].join(":")
    : [row.message.id, row.sessionId, row.timestamp].join(":");
}

const tokenCount = (row) => tokenFields.reduce((sum, key) => sum + row.message.usage[key], 0);

export function mergeClaudeRows(previous, entries) {
  const rows = new Map(previous.map((row) => [rowKey(row), row]));
  for (const entry of entries) {
    const row = claudeUsageRow(entry);
    if (!row) continue;
    const key = rowKey(row);
    const old = rows.get(key);
    if (!old || tokenCount(row) > tokenCount(old) ||
        (tokenCount(row) === tokenCount(old) && row.timestamp < old.timestamp)) rows.set(key, row);
  }
  return [...rows.values()];
}

function openCli(command, args, responseId) {
  const child = spawn(command, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  let stopped = false;
  let sequence = 0;
  const pending = new Map();
  const deadline = setTimeout(() => close(), 300_000);
  function close() {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    lines.close();
    child.kill();
    for (const item of pending.values()) item.reject(new Error("Usage client closed"));
    pending.clear();
  }
  child.on("error", close);
  child.on("exit", close);
  child.stdin.on("error", close);
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); }
    catch { return; }
    const id = responseId(message);
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    item.resolve(message);
  });
  const notify = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  return {
    close,
    notify,
    request: (message) => new Promise((resolve, reject) => {
      if (stopped) return reject(new Error("Usage client closed"));
      const id = ++sequence;
      const timer = setTimeout(() => close(), 32_000);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      notify(message(id));
    }),
  };
}

async function readCache(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function savePrivate(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, value, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

async function claudePages(request, query, key, onPage) {
  const seen = new Set();
  let cursor;
  do {
    const page = await request({ ...query, ...(cursor ? { cursor } : {}) });
    if (page?.status !== "ok" || !Array.isArray(page[key])) throw new Error("Claude usage page unavailable");
    onPage(page[key]);
    cursor = page.next_cursor;
    if (page.truncated || (cursor && (typeof cursor !== "string" || seen.has(cursor) || seen.size >= 100))) {
      throw new Error("Claude usage pagination incomplete");
    }
    seen.add(cursor);
  } while (cursor);
}

async function syncClaude(directory) {
  const cachePath = join(directory, "claude.json");
  const cache = await readCache(cachePath, {});
  const sessions = new Map();
  const cli = openCli("claude", [
    "--print", "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--no-session-persistence", "--tools", "", "--setting-sources", "", "--strict-mcp-config",
  ], (message) => message.type === "control_response" ? Number(message.response?.request_id) : undefined);
  const request = async (request) => {
    const message = await cli.request((id) => ({ type: "control_request", request_id: String(id), request }));
    if (message.response?.subtype !== "success") throw new Error("Claude usage request failed");
    return message.response.response;
  };
  let errors = 0;
  try {
    await request({ subtype: "initialize" });
    for (const filter of [{}, { only_archived: true }, { only_runs: true }]) {
      await claudePages(request, { subtype: "list_cloud_sessions", ...filter }, "sessions", (page) => {
        for (const session of page) {
          if (["anthropic_cloud", "byoc", "snap"].includes(session.environment_kind) &&
              isId(session.id) && session.id.startsWith("session_")) sessions.set(session.id, session);
        }
      }).catch(() => { errors++; });
    }
    for (const session of sessions.values()) {
      const existing = cache[session.id];
      if (existing && isDateTime(session.updated_at) && existing.updatedAt === session.updated_at) continue;
      let rows = existing?.rows ?? [];
      try {
        await claudePages(request, { subtype: "get_cloud_session_transcript", session_id: session.id, limit: 250 },
          "entries", (entries) => { rows = mergeClaudeRows(rows, entries); });
        cache[session.id] = { updatedAt: session.updated_at, rows };
      } catch {
        if (rows.length) cache[session.id] = { rows };
        errors++;
      }
    }
  } catch {
    errors++;
  } finally {
    cli.close();
  }
  if (errors) console.warn("Claude Cloud usage was partially unavailable. Keeping usage already collected.");
  if (sessions.size) await savePrivate(cachePath, JSON.stringify(cache));
  const rows = Object.values(cache).flatMap((session) => session.rows);
  if (!rows.length) return;
  const project = join(directory, "claude", "projects", "hosted");
  await mkdir(project, { recursive: true, mode: 0o700 });
  await savePrivate(join(project, "hosted.jsonl"), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  return join(directory, "claude");
}

async function readCodexModelActivity(cli) {
  const { result } = await cli.request((id) => ({
    id, method: "getAuthStatus", params: { includeToken: true, refreshToken: false },
  }));
  const token = result?.authToken;
  if (result?.authMethod !== "chatgpt" || typeof token !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
    throw new Error("Codex dashboard authentication unavailable");
  }
  const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
  const account = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
  if (typeof account !== "string" || !isId(account)) throw new Error("Codex dashboard account unavailable");
  const day = new Date();
  const url = new URL("https://chatgpt.com/backend-api/wham/usage/daily-token-usage-breakdown");
  url.searchParams.set("end_date", day.toISOString().slice(0, 10));
  day.setUTCDate(day.getUTCDate() - 29);
  url.searchParams.set("start_date", day.toISOString().slice(0, 10));
  url.searchParams.set("group_by", "day");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, "ChatGPT-Account-Id": account },
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Codex dashboard usage unavailable");
  return collectCodexModelActivity(await response.json());
}

async function syncCodex(directory) {
  const cachePath = join(directory, "codex.json");
  const previous = await readCache(cachePath);
  const cli = openCli("codex", ["app-server", "--listen", "stdio://"], (message) => message.id);
  try {
    const initialized = await cli.request((id) => ({
      id, method: "initialize", params: {
        clientInfo: { name: "tokenmaxxing", title: "Tokenmaxxing", version: "1.0.0" },
        capabilities: { experimentalApi: true },
      },
    }));
    if (initialized.error) throw new Error("Codex usage client failed");
    cli.notify({ method: "initialized" });
    const { result } = await cli.request((id) => ({ id, method: "account/usage/read" }));
    const modelActivity = await readCodexModelActivity(cli).catch(() => {
      console.warn("Codex model activity was unavailable. Keeping usage already collected.");
      return previous?.modelActivity;
    });
    const fresh = sanitizeCodexAccount({
      observedAt: new Date().toISOString(),
      daily: result?.dailyUsageBuckets?.map(({ startDate, tokens }) => ({ date: startDate, tokens })),
      modelActivity,
    });
    if (JSON.stringify(previous?.daily) === JSON.stringify(fresh.daily) &&
        JSON.stringify(previous?.modelActivity) === JSON.stringify(fresh.modelActivity)) return previous;
    await savePrivate(cachePath, JSON.stringify(fresh));
    return fresh;
  } catch {
    console.warn("Codex account usage was unavailable. Keeping usage already collected.");
    return previous;
  } finally {
    cli.close();
  }
}

export async function collectCloudUsage(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const [claude, codexAccount] = await Promise.all([syncClaude(directory), syncCodex(directory)]);
  if (!claude) return { codexAccount };
  const roots = process.env.CLAUDE_CONFIG_DIR?.trim() ||
    (await Promise.all([
      join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "claude"),
      join(homedir(), ".claude"),
    ].map(async (root) => (await stat(join(root, "projects")).catch(() => null))?.isDirectory() ? root : null)))
      .filter(Boolean).join(",");
  return { claude: [roots, claude].filter(Boolean).join(","), codexAccount };
}
