import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectCommitActivity, publishCommitActivity } from "./commit-activity-collector.mjs";

const cache = fileURLToPath(new URL("../local-data/commit-activity/", import.meta.url));
const identityPath = resolve(cache, "identities.json");
const publish = process.argv.includes("--publish");
const output = process.argv.find((arg) => arg.startsWith("--output="))?.slice("--output=".length);

async function atomicWrite(path, data) {
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(data)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

try {
  if (!publish && !output) throw new Error("Choose --publish or --output=path");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const previous = await readFile(identityPath, "utf8").then(JSON.parse).catch(() => undefined);
  const { snapshot, identities } = await collectCommitActivity(cache, previous);
  await atomicWrite(identityPath, identities);
  if (output) await atomicWrite(resolve(output), snapshot);
  if (publish) console.log(await publishCommitActivity(snapshot) ? "Updated public activity feed" : "Public activity feed is current");
  console.log(`${snapshot.daily.reduce((sum, day) => sum + day.commits, 0)} unique commits across ${snapshot.repositories} repositories`);
} catch (error) {
  // Child-process errors can carry private Git output or request parameters.
  console.error(error.cmd ? "GitHub activity request failed" : error.message);
  process.exitCode = 1;
}
