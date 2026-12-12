import assert from "node:assert/strict";
import test from "node:test";
import { claudeUsageRow, mergeClaudeRows } from "./cloud-usage.mjs";

function assistant(output, timestamp = "2026-12-01T08:00:00.000Z") {
  return {
    type: "assistant", timestamp, requestId: "req_1", sessionId: "session_1", cwd: "/private",
    message: {
      id: "msg_1", model: "claude-opus-4-8", content: "private response",
      usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 100 },
    },
  };
}

test("cloud collection keeps the final usage for a streamed response and drops transcript content", () => {
  const partial = assistant(5);
  const final = assistant(20, "2026-12-01T08:00:01.000Z");
  const existing = mergeClaudeRows([], [partial, final]);
  const rows = mergeClaudeRows(existing, [partial, final, { ...final, requestId: "req_2" }]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].requestId, "req_1");
  assert.equal(rows[0].message.usage.output_tokens, 20);
  assert.equal(rows[0].message.usage.cache_creation_input_tokens, 0);
  assert.equal(JSON.stringify(rows).includes("private"), false);
  assert.equal(claudeUsageRow(assistant(-1)), undefined);
  assert.equal(claudeUsageRow(assistant(20, "missing")), undefined);
});
