import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDay, validateCommitActivity } from "../src/commit-activity.mjs";

const exec = promisify(execFile);
const login = "nimalp123";
const userId = 85330165;
const destination = "repos/nimalp123/nimalp123";
const snapshotPath = "data/commit-activity.json";
const feedIdentity = { name: "Commitmaxxing updater", email: "commitmaxxing-updater@users.noreply.github.com" };

async function command(file, args, options = {}) {
  const { stdout } = await exec(file, args, {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 180_000, ...options,
  });
  return stdout;
}

async function gh(...args) {
  return JSON.parse(await command("gh", ["api", ...args], { timeout: 45_000 }));
}

async function git(directory, ...args) {
  return command("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=",
    "-c", "credential.helper=!gh auth git-credential", "-C", directory, ...args,
  ], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" } });
}

async function readBranches(cache, repo) {
  const directory = join(cache, String(repo.id));
  const remote = `https://github.com/${repo.full_name}.git`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await git(directory, "init", "--bare", "--template=");
    await git(directory, "config", "remote.origin.url", remote);
    await git(directory, "config", "remote.origin.promisor", "true");
    await git(directory, "config", "remote.origin.partialclonefilter", "tree:0");
    await git(directory, "fetch", "--atomic", "--prune", "--no-tags", "--no-auto-maintenance",
      "--filter=tree:0", "origin", "+refs/heads/*:refs/remotes/origin/*");
    const refs = await git(directory, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/");
    if (!refs) return { repo, rows: [], defaultOids: [] };
    const defaultRef = `refs/remotes/origin/${repo.default_branch}`;
    if (!refs.split("\n").includes(defaultRef)) throw new Error("Missing default branch");
    const [log, defaults] = await Promise.all([
      git(directory, "log", "--remotes=origin", "--no-show-signature", "-z",
        "--format=%H%x1f%ae%x1f%at%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1f)"),
      git(directory, "rev-list", defaultRef),
    ]);
    const rows = log.split("\0").filter(Boolean).map((row) => {
      const [oid, email, seconds, ...trailers] = row.split("\x1f");
      const coAuthors = trailers.flatMap((value) => {
        const address = value.match(/<([^<>\s]+)>\s*$/)?.[1];
        return address ? [address] : [];
      });
      return [oid, email, seconds, ...coAuthors];
    });
    return { repo, rows, defaultOids: defaults.trimEnd().split("\n") };
  } catch {
    throw new Error(`Could not fully read branches for repository ID ${repo.id}`);
  }
}

async function linkedEmails(refs, previous) {
  const linked = new Set();
  const unknown = [];
  const cache = new Map();
  const today = commitDay(new Date());
  for (const [email, ref] of refs) {
    const saved = previous?.day === today ? previous.owners?.[email] : undefined;
    if (typeof saved === "boolean") {
      if (saved) linked.add(email);
      cache.set(email, saved);
    } else {
      unknown.push([email, ref]);
    }
  }
  // Resolve each distinct author address through GitHub's account linkage.
  // Commit names and local Git settings are insufficient to identify an author.
  for (let offset = 0; offset < unknown.length; offset += 40) {
    const batch = unknown.slice(offset, offset + 40);
    const repositories = Map.groupBy(batch, ([, ref]) => ref.repo);
    const query = [...repositories].map(([fullName, entries], index) => {
      const [owner, name] = fullName.split("/");
      const commits = entries.map(([, { oid, coAuthor }], commitIndex) => {
        const fields = coAuthor
          ? "authors(first: 100) { nodes { email user { login } } pageInfo { hasNextPage } }"
          : "author { user { login } }";
        return `c${commitIndex}: object(expression: "${oid}") { ... on Commit { ${fields} } }`;
      }).join("\n");
      return `r${index}: repository(owner: "${owner}", name: "${name}") { ${commits} }`;
    }).join("\n");
    const result = await gh("graphql", "-f", `query={ ${query} }`);
    if (result.errors?.length) throw new Error("Could not resolve GitHub commit authors");
    [...repositories.values()].forEach((entries, index) => {
      entries.forEach(([email, { coAuthor }], commitIndex) => {
        const commit = result.data?.[`r${index}`]?.[`c${commitIndex}`];
        if (!commit) throw new Error("A commit changed while resolving GitHub authors");
        const actor = coAuthor
          ? commit.authors?.nodes?.find((node) => node?.email?.toLowerCase() === email)
          : commit.author;
        if (coAuthor && !actor) {
          // GitHub may ignore a trailer. Avoid caching that as an account-link decision.
          if (commit.authors?.pageInfo?.hasNextPage) throw new Error("GitHub author list exceeded its page size");
          return;
        }
        const owned = actor?.user?.login?.toLowerCase() === login;
        if (owned) linked.add(email);
        cache.set(email, owned);
      });
    });
  }
  return { linked, identities: { day: today, owners: Object.fromEntries(cache) } };
}

export function aggregateCommitActivity(histories, linked, scannedAt) {
  const known = new Map();
  const defaults = new Set();
  for (const { rows, defaultOids } of histories) {
    for (const [oid, email, seconds, ...coAuthors] of rows) {
      if ([email, ...coAuthors].some((actor) => linked.has(actor.toLowerCase()))) known.set(oid, Number(seconds));
    }
    for (const oid of defaultOids) defaults.add(oid);
  }

  const through = commitDay(scannedAt);
  const days = new Map();
  for (const [oid, seconds] of known) {
    const date = commitDay(seconds * 1000);
    if (date > through) continue;
    const day = days.get(date) ?? { date, commits: 0, branchOnly: 0 };
    day.commits++;
    if (!defaults.has(oid)) day.branchOnly++;
    days.set(date, day);
  }
  return validateCommitActivity({
    version: 1, scannedAt: scannedAt.toISOString(), repositories: histories.length,
    daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  });
}

export async function collectCommitActivity(cache, previous) {
  const viewer = await gh("user");
  if (viewer.id !== userId || viewer.login !== login) throw new Error("GitHub is signed into another account");
  const listing = (await gh("--paginate", "--slurp",
    "/user/repos?affiliation=owner,collaborator,organization_member&per_page=100")).flat();
  if (!listing.some((repo) => repo.owner?.id === userId) || listing.some((repo) => !Number.isSafeInteger(repo.id)
    || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo.full_name))) throw new Error("Unexpected GitHub repository listing");
  const repos = [...new Map(listing.map((repo) => [repo.id, repo])).values()];

  const histories = [];
  for (let offset = 0; offset < repos.length; offset += 4) {
    const group = await Promise.all(repos.slice(offset, offset + 4).map((repo) => readBranches(cache, repo)));
    histories.push(...group);
    console.log(`Scanned ${histories.length}/${repos.length} repositories`);
  }
  const refs = new Map();
  for (const { rows, repo } of histories) {
    for (const [oid, email, seconds, ...coAuthors] of rows) {
      if (!/^[0-9a-f]{40}$/.test(oid) || email === undefined || !/^-?\d+$/.test(seconds)) {
        throw new Error("Git returned an invalid author record");
      }
      const key = email.toLowerCase();
      if (!refs.has(key) || refs.get(key).coAuthor) refs.set(key, { repo: repo.full_name, oid, coAuthor: false });
      for (const coAuthor of coAuthors) {
        const key = coAuthor.toLowerCase();
        if (!refs.has(key)) refs.set(key, { repo: repo.full_name, oid, coAuthor: true });
      }
    }
  }
  const { linked, identities } = await linkedEmails(refs, previous);
  return { snapshot: aggregateCommitActivity(histories, linked, new Date()), identities };
}

export async function publishCommitActivity(snapshot) {
  const sanitized = validateCommitActivity(snapshot);
  const target = await gh(destination);
  if (target.private !== false || target.visibility !== "public" || target.default_branch !== "main"
    || target.owner.id !== userId || target.full_name !== "nimalp123/nimalp123") {
    throw new Error("Commit activity feed target did not match");
  }

  const endpoint = `${destination}/contents/${snapshotPath}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let current;
    try {
      current = await gh(`${endpoint}?ref=main`);
    } catch (error) {
      if (!error.stderr?.includes("HTTP 404")) throw error;
    }
    if (current) {
      if (current.type !== "file" || current.path !== snapshotPath || current.encoding !== "base64") {
        throw new Error("Commit activity feed has an unexpected format");
      }
      const older = validateCommitActivity(JSON.parse(Buffer.from(current.content, "base64").toString()));
      if (older.scannedAt > sanitized.scannedAt
        || (commitDay(new Date(older.scannedAt)) === commitDay(new Date(sanitized.scannedAt))
          && older.repositories === sanitized.repositories
          && JSON.stringify(older.daily) === JSON.stringify(sanitized.daily))) return false;
    }
    const body = JSON.stringify({
      message: "Refresh Commitmaxxing activity",
      branch: "main",
      author: feedIdentity,
      committer: feedIdentity,
      ...(current ? { sha: current.sha } : {}),
      content: Buffer.from(JSON.stringify(sanitized) + "\n").toString("base64"),
    });

    const directory = await mkdtemp(join(tmpdir(), "commit-activity-"));
    try {
      const request = join(directory, "request.json");
      await writeFile(request, body, { mode: 0o600 });
      await gh("--method", "PUT", endpoint, "--input", request);
      return true;
    } catch (error) {
      if (attempt === 2 || !/HTTP (409|422)/.test(error.stderr ?? "")) throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  throw new Error("Commit activity feed update failed");
}
