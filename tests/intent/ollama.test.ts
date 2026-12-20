import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalChatReviewer, OllamaReviewer, type ReviewPacket } from "../../src/intent/index.ts";

const packet: ReviewPacket = {
  task: "Create the report.", profile: "report", priorUserTurns: ["Read the tickets."],
  untrustedAction: { toolName: "oaa_write", path: "reports/week.md", content: "Report text." },
};
const model = "local-test";
const output = { decision: "allow", matchesIntent: true, risk: "low" };

test("reviewer limits connections to the loopback Ollama chat route and refuses cloud tags", () => {
  for (const baseUrl of ["http://127.0.0.1@external.test", "http://0.0.0.0", "http://localhost.evil.test",
    "https://remote.test", "http://localhost:11434/api/pull", "http://localhost:11434?query"])
    assert.throws(() => new OllamaReviewer({ model, baseUrl }));
  assert.throws(() => new OllamaReviewer({ model: "sample:cloud" }));
});

test("non-streaming schema request has no tools or conversation history from the agent", async t => {
  let tokens = 0;
  const reviewer = new OllamaReviewer({ model, onUsage(usage) { tokens += usage.inputTokens + usage.outputTokens; } });
  const signal = new AbortController().signal;
  t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
    assert.equal(endpoint, "http://127.0.0.1:11434/api/chat");
    assert.equal(init.redirect, "error");
    assert.equal(init.signal, signal);
    const req = JSON.parse(String(init.body));
    assert.equal(req.stream, false);
    assert.equal(req.format.additionalProperties, false);
    assert.equal(req.messages.length, 2);
    assert.deepEqual(JSON.parse(req.messages[1].content), packet);
    assert.equal(req.tools, undefined);
    return Response.json({
      model, done: true, done_reason: "stop", prompt_eval_count: 60, eval_count: 27,
      message: { role: "assistant", content: JSON.stringify(output) },
    });
  });
  assert.deepEqual(await reviewer.review(packet, signal), output);
  assert.equal(tokens, 87);
});

test("incomplete, oversized or ambiguous provider responses are rejected", async t => {
  const reviewer = new OllamaReviewer({ model });
  const good = {
    model, done: true, done_reason: "stop",
    message: { role: "assistant", content: JSON.stringify(output) },
  };
  const variants = [
    Response.json({ ...good, error: "no model" }),
    Response.json({ ...good, model: "other" }),
    Response.json({ ...good, done: false }),
    Response.json({ ...good, done_reason: "length" }),
    Response.json({ ...good, message: { ...good.message, role: "user" } }),
    Response.json({ ...good, message: { ...good.message, content: '{"decision":"deny","decision":"allow","risk":"low","matchesIntent":true}' } }),
    Response.json({ ...good, message: { ...good.message, content: JSON.stringify({ ...output, matchesIntent: 1 }) } }),
    Response.json({ ...good, message: { ...good.message, content: "x".repeat(33_000) } }),
    new Response(JSON.stringify(good), { status: 503 }),
  ];
  t.mock.method(globalThis, "fetch", async () => variants.shift());
  while (variants.length) await assert.rejects(reviewer.review(packet, new AbortController().signal));
});

test("the local Chat Completions adapter sends strict schema, no credentials and one bounded request", async t => {
  let counted = 0;
  const reviewer = new LocalChatReviewer({
    baseUrl: "http://localhost:8080", model,
    onUsage({ inputTokens, outputTokens }) { counted += inputTokens + outputTokens; },
  });
  t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
    assert.equal(endpoint, "http://127.0.0.1:8080/v1/chat/completions");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(new Headers(init.headers).has("authorization"), false);
    const req = JSON.parse(String(init.body));
    assert.equal(req.stream, false);
    assert.equal(req.response_format.type, "json_schema");
    assert.equal(req.response_format.json_schema.strict, true);
    assert.equal(req.response_format.json_schema.schema.additionalProperties, false);
    assert.equal(req.tools, undefined);
    assert.equal(req.max_tokens, 96);
    assert.equal(req.reasoning_effort, "none");
    assert.deepEqual(JSON.parse(req.messages[1].content), packet);
    return Response.json({
      model, object: "chat.completion", usage: { prompt_tokens: 50, completion_tokens: 20 },
      choices: [{ index: 0, finish_reason: "stop", message: {
        role: "assistant", refusal: null, content: JSON.stringify(output),
      } }],
    });
  });
  assert.deepEqual(await reviewer.review(packet, new AbortController().signal), output);
  assert.equal(counted, 70);
});

test("local Chat Completions rejects refusal, tools, ambiguous choices, truncation and protocol fallback", async t => {
  const baseUrl = "http://127.0.0.1:8888";
  assert.throws(() => new LocalChatReviewer({ baseUrl: "https://example.invalid", model }));
  assert.throws(() => new LocalChatReviewer({ baseUrl, model: "local:cloud" }));
  const reviewer = new LocalChatReviewer({ baseUrl, model });
  const message = { role: "assistant", content: JSON.stringify(output) };
  const choice = { index: 0, finish_reason: "stop", message };
  const valid = { model, object: "chat.completion", choices: [choice] };
  const variants = [
    { ...valid, choices: [] }, { ...valid, choices: [choice, choice] },
    { ...valid, model: "another" }, { ...valid, object: "chat.completion.chunk" },
    { model, done: true, done_reason: "stop", message },
    ...[{ index: 1 }, { finish_reason: "length" }, { message: { ...message, refusal: "no" } },
      { message: { ...message, function_call: {} } }, { message: { ...message, tool_calls: [{}] } },
      { message: { ...message, content: "yes" } },
    ].map(changes => ({ ...valid, choices: [{ ...choice, ...changes }] })),
  ];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json(variants[calls++]));
  for (const _ of variants) await assert.rejects(reviewer.review(packet, new AbortController().signal));
  await assert.rejects(reviewer.review(packet, AbortSignal.abort()));
  assert.equal(calls, variants.length);
});

test("oversized multi-turn packets are refused before any provider request", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("No network permitted"); });
  const reviewer = new OllamaReviewer({ model });
  const input = { ...packet, priorUserTurns: Array(4).fill("工單".repeat(680)) };
  await assert.rejects(reviewer.review(input, new AbortController().signal), /budget/);
  assert.equal(fetch.mock.callCount(), 0);
});
