import assert from "node:assert/strict";
import test from "node:test";
import { aggregateCommitActivity } from "./commit-activity-collector.mjs";
import { commitDay, validateCommitActivity } from "../src/commit-activity.mjs";

test("deduplicates exact IDs globally and checks default reachability across repositories", () => {
  const joined = ["1".repeat(40), "OWNER@example.com", "1796457600"];
  const branch = ["2".repeat(40), "owner@example.com", "1796457600"];
  const sameSecond = ["3".repeat(40), "owner@example.com", "1796457600"];
  const coAuthored = ["5".repeat(40), "other@example.com", "1796457600", "Owner@example.com"];
  const other = ["4".repeat(40), "other@example.com", "1796457600"];
  const histories = [
    { rows: [joined, branch, sameSecond, coAuthored, other, branch], defaultOids: [] },
    { rows: [joined, branch, coAuthored], defaultOids: [joined[0]] },
  ];
  const snapshot = aggregateCommitActivity(histories, new Set(["owner@example.com"]), new Date("2026-12-11T00:00:00.000Z"));
  assert.deepEqual(snapshot.daily, [{ date: commitDay(1796457600 * 1000), commits: 4, branchOnly: 3 }]);
  assert.equal(snapshot.repositories, 2);
});

test("groups by Pacific author date and allows only aggregate public fields", () => {
  assert.equal(commitDay(new Date("2026-07-11T06:59:00.000Z")), "2026-07-10");
  assert.equal(commitDay(new Date("2026-12-11T07:59:00.000Z")), "2026-12-10");
  const input = {
    version: 1, scannedAt: "2026-12-11T09:00:00.000Z", repositories: 1,
    email: "private@example.com", daily: [{ date: "2026-12-11", commits: 2, branchOnly: 1, sha: "private" }],
  };
  assert.deepEqual(validateCommitActivity(input), {
    version: 1, scannedAt: input.scannedAt, repositories: 1,
    daily: [{ date: "2026-12-11", commits: 2, branchOnly: 1 }],
  });
  assert.throws(() => validateCommitActivity({ ...input, daily: [...input.daily, ...input.daily] }));
  assert.throws(() => validateCommitActivity({ ...input, daily: [{ ...input.daily[0], branchOnly: 3 }] }));
});
