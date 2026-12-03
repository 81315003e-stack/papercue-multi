import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const m = src.match(/\/\/ ---- BEGIN sse-parse ----\r?\n([\s\S]*?)\/\/ ---- END sse-parse ----/);
assert.ok(m, "sse-parse marker block not found in app.js");

const { parseSseLine, httpErrorCode, readSse } = new Function(
  m[1] + "\nreturn { parseSseLine, httpErrorCode, readSse };"
)();

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log("PASS:", name);
}

// 1. parseSseLine - anthropic
await test("anthropic: content_block_delta text_delta", () => {
  const line = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}';
  assert.deepEqual(parseSseLine("anthropic", line), { text: "Hello" });
});

await test("anthropic: error event", () => {
  const line = 'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
  assert.deepEqual(parseSseLine("anthropic", line), { error: "Overloaded" });
});

await test("anthropic: non-data lines ignored", () => {
  assert.deepEqual(parseSseLine("anthropic", "event: content_block_delta"), {});
  assert.deepEqual(parseSseLine("anthropic", ": keep-alive"), {});
  assert.deepEqual(parseSseLine("anthropic", ""), {});
});

// 2. parseSseLine - openrouter
await test("openrouter: normal delta", () => {
  const line = 'data: {"id":"gen-1","choices":[{"delta":{"content":"你好"}}]}';
  assert.deepEqual(parseSseLine("openrouter", line), { text: "你好" });
});

await test("openrouter: delta.content is null or empty", () => {
  assert.deepEqual(
    parseSseLine("openrouter", 'data: {"choices":[{"delta":{"role":"assistant","content":null}}]}'),
    {}
  );
  assert.deepEqual(
    parseSseLine("openrouter", 'data: {"choices":[{"delta":{"content":""}}]}'),
    {}
  );
});

await test("openrouter: comment line (: OPENROUTER PROCESSING)", () => {
  assert.deepEqual(parseSseLine("openrouter", ": OPENROUTER PROCESSING"), {});
});

await test("openrouter: data: [DONE]", () => {
  assert.deepEqual(parseSseLine("openrouter", "data: [DONE]"), { done: true });
});

await test("openrouter: chunk with error field", () => {
  const line = 'data: {"error":{"code":502,"message":"Upstream provider error"}}';
  assert.deepEqual(parseSseLine("openrouter", line), { error: "Upstream provider error" });
});

await test("openrouter: malformed JSON line ignored", () => {
  assert.deepEqual(parseSseLine("openrouter", "data: {broken json"), {});
});

// 3. httpErrorCode
await test("httpErrorCode: anthropic 401/402/429/500", () => {
  assert.equal(httpErrorCode("anthropic", 401), "bad_key");
  assert.equal(httpErrorCode("anthropic", 402), "api_error");
  assert.equal(httpErrorCode("anthropic", 429), "rate_limited");
  assert.equal(httpErrorCode("anthropic", 500), "api_error");
});

await test("httpErrorCode: openrouter 401/402/429/500", () => {
  assert.equal(httpErrorCode("openrouter", 401), "bad_key");
  assert.equal(httpErrorCode("openrouter", 402), "no_credit");
  assert.equal(httpErrorCode("openrouter", 429), "rate_limited");
  assert.equal(httpErrorCode("openrouter", 500), "api_error");
});

// 4. Full OpenRouter stream via fake fetch with chunks split mid-JSON (and mid-UTF-8)
await test("openrouter: fake fetch streaming with mid-JSON chunk splits", async () => {
  const enc = new TextEncoder();
  const payload = [
    ": OPENROUTER PROCESSING\n",
    'data: {"choices":[{"delta":{"role":"assistant","content":null}}]}\n',
    'data: {"choices":[{"delta":{"content":"這篇"}}]}\n',
    'data: {"choices":[{"delta":{"content":"論文使用"}}]}\n',
    'data: {"choices":[{"delta":{"content":" LoRA。"}}]}\n',
    "data: [DONE]\n"
  ].join("");
  const bytes = enc.encode(payload);

  // Deliberately slice in small irregular chunks that cut right through JSON and UTF-8 bytes
  const slices = [];
  for (let i = 0; i < bytes.length; i += 17) {
    slices.push(bytes.slice(i, i + 17));
  }

  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (const chunk of slices) controller.enqueue(chunk);
        controller.close();
      }
    })
  });

  const res = await fakeFetch("https://openrouter.ai/api/v1/chat/completions");
  const updates = [];
  const full = await readSse("openrouter", res.body, ({ text }) => updates.push(text));

  assert.equal(full, "這篇論文使用 LoRA。");
  assert.deepEqual(updates, ["這篇", "這篇論文使用", "這篇論文使用 LoRA。"]);
});

await test("openrouter: mid-stream error throws api_error", async () => {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n'));
      controller.enqueue(enc.encode('data: {"error":{"message":"Provider disconnected"}}\n'));
      controller.close();
    }
  });
  await assert.rejects(
    () => readSse("openrouter", body),
    (err) => err && err.code === "api_error" && err.message === "Provider disconnected"
  );
});

console.log(`\nAll ${passed} tests passed.`);
