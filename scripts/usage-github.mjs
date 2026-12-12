import { spawnSync } from "node:child_process";

export function githubApi(endpoint, { method, body }) {
  const args = ["api", "--method", method, endpoint, "-H", "Accept: application/vnd.github+json"];
  if (body) args.push("--input", "-");
  const result = spawnSync("gh", args, {
    encoding: "utf8", input: body ? JSON.stringify(body) : undefined,
    maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
  });
  if (result.status !== 0) {
    const status = Number(result.stderr?.match(/HTTP (\d{3})/)?.[1]);
    if ([404, 409, 422].includes(status)) return { status };
    throw new Error("GitHub usage update failed");
  }
  let data;
  try { data = JSON.parse(result.stdout); }
  catch { throw new Error("GitHub usage response was invalid"); }
  return { status: 200, data };
}
