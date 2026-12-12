import { createHash } from "node:crypto";
import { PUBLIC_USAGE_REPO, validatePublicUsage } from "../scripts/usage-utils.mjs";
import { DASHBOARD_USAGE_PATH, mergeDashboardUsage, validateDashboardUsage } from "../scripts/dashboard-usage.mjs";

const upstream = "https://raw.githubusercontent.com/nimalp123/nimalp123/main/data/token-usage.json";
const dashboardUpstream = `https://raw.githubusercontent.com/${PUBLIC_USAGE_REPO}/main/${DASHBOARD_USAGE_PATH}`;
const cacheDuration = 60_000;

export function createTokenUsageHandler({
  fetchImpl = fetch, now = Date.now, fallback, dashboardFallback,
} = {}) {
  let snapshot = fallback ? validatePublicUsage(fallback) : undefined;
  let dashboard = dashboardFallback ? validateDashboardUsage(dashboardFallback) : undefined;
  let cached;
  let pending;

  function value(data, source) {
    const body = JSON.stringify(validatePublicUsage(data));
    return {
      body, source, checkedAt: now(),
      etag: `"${createHash("sha256").update(body).digest("hex")}"`,
    };
  }

  async function fetchUsage(url, validate) {
    const response = await fetchImpl(url, {
      method: "GET", headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error("Usage upstream unavailable");
    return validate(await response.json());
  }

  async function refresh() {
    const [native, imported] = await Promise.allSettled([
      fetchUsage(upstream, validatePublicUsage),
      dashboard && fetchUsage(dashboardUpstream, validateDashboardUsage),
    ]);
    if (native.status === "fulfilled") snapshot = native.value;
    if (imported.status === "fulfilled" && imported.value && imported.value.importedAt >= dashboard.importedAt) {
      dashboard = imported.value;
    }
    // Each feed can continue using its last valid data during an upstream outage.
    if (!snapshot) throw new Error("Usage unavailable");
    cached = value(dashboard ? mergeDashboardUsage(snapshot, dashboard) : snapshot,
      native.status === "fulfilled" ? "live" : "snapshot");
    return cached;
  }

  return async function tokenUsage(request, response) {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.statusCode = 405;
      response.setHeader("Allow", "GET, HEAD");
      response.setHeader("Cache-Control", "no-store");
      response.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      if (!cached || now() - cached.checkedAt >= cacheDuration) {
        pending ??= refresh().finally(() => { pending = undefined; });
        await pending;
      }
      response.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=60");
      response.setHeader("ETag", cached.etag);
      response.setHeader("X-Usage-Source", cached.source);
      if (request.headers?.["if-none-match"] === cached.etag) {
        response.statusCode = 304;
        response.end();
      } else {
        response.statusCode = 200;
        response.end(request.method === "HEAD" ? undefined : cached.body);
      }
    } catch {
      response.statusCode = 503;
      response.setHeader("Cache-Control", "no-store");
      response.end(request.method === "HEAD" ? undefined : JSON.stringify({ error: "Usage temporarily unavailable" }));
    }
  };
}
