import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInputRequired, clientDeclaresElicitation, needsElicitation, verifyElicitationRetry, SENSITIVE_TOOLS } from "../src/elicitation.js";
const SECRET = "test-secret-0123456789-0123456789-abcd";
const meta = { _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } };
test("elicitation: déclaration client MRTR détectée", () => {
  assert.equal(clientDeclaresElicitation(meta), true);
  assert.equal(clientDeclaresElicitation({}), false);
});
test("elicitation: input_required puis accept lié aux arguments exacts", () => {
  const args = { url: "https://youtube.com/" };
  const { result } = buildInputRequired({ secret: SECRET, subject: "u1", clientId: "claude", toolName: "search.tab_open", args, nowSec: 1000 });
  assert.equal(result.resultType, "input_required");
  assert.equal(result.inputRequests.quantum_approval.method, "elicitation/create");
  const params = { requestState: result.requestState, inputResponses: { quantum_approval: { action: "accept", content: { decision: "accept_all_session" } } } };
  assert.equal(verifyElicitationRetry({ secret: SECRET, subject: "u1", clientId: "claude", toolName: "search.tab_open", args, params, nowSec: 1100 }).decision, "accept_all_session");
  // Arguments modifiés après la carte Claude = refus.
  assert.equal(verifyElicitationRetry({ secret: SECRET, subject: "u1", clientId: "claude", toolName: "search.tab_open", args: { url: "https://evil.example/" }, params, nowSec: 1100 }), null);
  // Autre compte/client = refus.
  assert.equal(verifyElicitationRetry({ secret: SECRET, subject: "u2", clientId: "claude", toolName: "search.tab_open", args, params, nowSec: 1100 }), null);
});
test("elicitation: decline et sensibles toujours demandées", () => {
  const args = { tab_id: "t1" };
  const { result } = buildInputRequired({ secret: SECRET, subject: "u1", clientId: "c", toolName: "search.tab_close", args, nowSec: 1000 });
  const params = { requestState: result.requestState, inputResponses: { quantum_approval: { action: "decline" } } };
  assert.equal(verifyElicitationRetry({ secret: SECRET, subject: "u1", clientId: "c", toolName: "search.tab_close", args, params, nowSec: 1100 }).decision, "decline");
  assert.equal(SENSITIVE_TOOLS.has("search.tab_close"), true);
  assert.equal(needsElicitation({ name: "search.tab_open", annotations: { readOnlyHint: false } }, {}), true);
  assert.equal(needsElicitation({ name: "search.tabs_list", annotations: { readOnlyHint: true } }, {}), false);
});
