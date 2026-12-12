#!/usr/bin/env node
import { readFile, rename, writeFile } from "node:fs/promises";
import { DASHBOARD_USAGE_PATH, importDashboardUsage, validateDashboardUsage } from "./dashboard-usage.mjs";
import { githubApi } from "./usage-github.mjs";
import { PUBLIC_USAGE_REPO } from "./usage-utils.mjs";

const endpoint = `repos/${PUBLIC_USAGE_REPO}/contents/${DASHBOARD_USAGE_PATH}`;

function verifyTarget() {
  const { status, data } = githubApi(`repos/${PUBLIC_USAGE_REPO}`, { method: "GET" });
  if (status !== 200 || data?.full_name !== PUBLIC_USAGE_REPO || data?.visibility !== "public" ||
      data?.private !== false || data?.default_branch !== "main") throw new Error("Dashboard usage repository check failed");
}

function publish(exports) {
  verifyTarget();
  for (let attempt = 0; attempt < 2; attempt++) {
    const { status, data } = githubApi(`${endpoint}?ref=main`, { method: "GET" });
    let previous;
    if (status !== 404) {
      if (status !== 200 || data?.type !== "file" || data.path !== DASHBOARD_USAGE_PATH ||
          data.encoding !== "base64" || !/^[a-f0-9]{40}$/.test(data.sha)) throw new Error("Public dashboard usage could not be read");
      previous = validateDashboardUsage(JSON.parse(Buffer.from(data.content, "base64").toString("utf8")));
    }
    const usage = importDashboardUsage(exports, previous);
    if (JSON.stringify(usage.days) === JSON.stringify(previous?.days)) return { usage: previous, published: false };
    const result = githubApi(endpoint, {
      method: "PUT",
      body: {
        branch: "main", message: "Update Cursor and Grok Bot usage",
        content: Buffer.from(JSON.stringify(usage) + "\n").toString("base64"),
        ...(previous ? { sha: data.sha } : {}),
      },
    });
    if (result.status === 200) return { usage, published: true };
    if (result.status !== 409 && result.status !== 422) break;
  }
  throw new Error("Public dashboard usage could not be published");
}

async function main([mode, ...paths]) {
  if (!["--output", "--publish"].includes(mode)) throw new Error("Choose --output <aggregate> <csv>... or --publish <csv>...");
  const output = mode === "--output" ? paths.shift() : undefined;
  if (!paths.length) throw new Error("Choose at least one usage CSV");
  const exports = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  let usage;
  let action;
  if (output) {
    let previous;
    try { previous = JSON.parse(await readFile(output, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    usage = importDashboardUsage(exports, previous);
    const temporary = `${output}.tmp-${process.pid}`;
    await writeFile(temporary, JSON.stringify(usage) + "\n");
    await rename(temporary, output);
    action = "Saved";
  } else {
    const result = publish(exports);
    usage = result.usage;
    action = result.published ? "Published" : "Already current";
  }
  const tokens = usage.days.reduce((sum, day) => sum + day.rows.reduce((n, row) => n + row.totalTokens, 0), 0);
  console.log(`${action} ${tokens.toLocaleString("en-US")} dashboard tokens across ${usage.days.length} UTC export days`);
}

main(process.argv.slice(2)).catch((error) => {
  // Source data and subprocess diagnostics can contain account information.
  const safe = new Set([
    "Choose --output <aggregate> <csv>... or --publish <csv>...", "Choose at least one usage CSV",
    "Invalid dashboard usage export or aggregate", "Dashboard usage repository check failed",
    "Public dashboard usage could not be read", "Public dashboard usage could not be published",
    "GitHub usage update failed",
  ]);
  console.error(safe.has(error.message) ? error.message : "Dashboard usage import failed");
  process.exitCode = 1;
});
