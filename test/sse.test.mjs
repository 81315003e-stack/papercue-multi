import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const m = src.match(/\/\/ ---- BEGIN sse-parse ----\r?\n([\s\S]*?)\/\/ ---- END sse-parse ----/);
assert.ok(m, "sse-parse marker block not found in app.js");

const { buildRequest, extractErrorMessage, httpErrorCode, parseSseLine, readSse } = new Function(
  m[1] + "\nreturn { buildRequest, extractErrorMessage, httpErrorCode, parseSseLine, readSse };"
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

// 3. parseSseLine - openai
await test("openai: normal delta", () => {
  const line = 'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"Hi there"}}]}';
  assert.deepEqual(parseSseLine("openai", line), { text: "Hi there" });
});

await test("openai: delta.content is null or empty", () => {
  assert.deepEqual(
    parseSseLine("openai", 'data: {"choices":[{"delta":{"role":"assistant","content":null}}]}'),
    {}
  );
  assert.deepEqual(
    parseSseLine("openai", 'data: {"choices":[{"delta":{"content":""}}]}'),
    {}
  );
});

await test("openai: comment line ignored", () => {
  assert.deepEqual(parseSseLine("openai", ": keep-alive"), {});
});

await test("openai: data: [DONE]", () => {
  assert.deepEqual(parseSseLine("openai", "data: [DONE]"), { done: true });
});

await test("openai: chunk with error field", () => {
  const line = 'data: {"error":{"type":"server_error","message":"Internal error"}}';
  assert.deepEqual(parseSseLine("openai", line), { error: "Internal error" });
});

await test("openai: malformed JSON line ignored", () => {
  assert.deepEqual(parseSseLine("openai", "data: {broken json"), {});
});

// 4. parseSseLine - gemini
await test("gemini: normal text part", () => {
  const line = 'data: {"candidates":[{"content":{"parts":[{"text":"你好世界"}]}}]}';
  assert.deepEqual(parseSseLine("gemini", line), { text: "你好世界" });
});

await test("gemini: multiple parts concatenated", () => {
  const line = 'data: {"candidates":[{"content":{"parts":[{"text":"第一段"},{"text":"第二段"}]}}]}';
  assert.deepEqual(parseSseLine("gemini", line), { text: "第一段第二段" });
});

await test("gemini: thought:true parts skipped", () => {
  const mixed = 'data: {"candidates":[{"content":{"parts":[{"text":"內部思考","thought":true},{"text":"正式回答"},{"text":"補充","thought":false}]}}]}';
  assert.deepEqual(parseSseLine("gemini", mixed), { text: "正式回答補充" });

  const onlyThought = 'data: {"candidates":[{"content":{"parts":[{"text":"只有思考","thought":true}]}}]}';
  assert.deepEqual(parseSseLine("gemini", onlyThought), {});
});

await test("gemini: error field", () => {
  const line = 'data: {"error":{"code":500,"message":"Model overloaded"}}';
  assert.deepEqual(parseSseLine("gemini", line), { error: "Model overloaded" });
});

await test("gemini: promptFeedback.blockReason", () => {
  const line = 'data: {"promptFeedback":{"blockReason":"SAFETY"}}';
  assert.deepEqual(parseSseLine("gemini", line), { error: "內容被 Gemini 安全機制擋下（SAFETY）" });
});

await test("gemini: empty candidates ignored", () => {
  assert.deepEqual(parseSseLine("gemini", 'data: {"candidates":[]}'), {});
  assert.deepEqual(parseSseLine("gemini", 'data: {"candidates":[{}]}'), {});
});

await test("gemini: malformed JSON line ignored", () => {
  assert.deepEqual(parseSseLine("gemini", "data: {not valid json"), {});
});

// 5. httpErrorCode - all 4 providers × 401/402/429/400/403/500
await test("httpErrorCode: openrouter 401/402/429/400/403/500", () => {
  assert.equal(httpErrorCode("openrouter", 401, null), "bad_key");
  assert.equal(httpErrorCode("openrouter", 402, null), "no_credit");
  assert.equal(httpErrorCode("openrouter", 429, null), "rate_limited");
  assert.equal(httpErrorCode("openrouter", 400, null), "api_error");
  assert.equal(httpErrorCode("openrouter", 403, null), "api_error");
  assert.equal(httpErrorCode("openrouter", 500, null), "api_error");
});

await test("httpErrorCode: openai 401/402/429/400/403/500 + insufficient_quota", () => {
  assert.equal(httpErrorCode("openai", 401, null), "bad_key");
  assert.equal(httpErrorCode("openai", 402, null), "api_error");
  assert.equal(httpErrorCode("openai", 429, null), "rate_limited");
  assert.equal(httpErrorCode("openai", 429, { error: { code: "rate_limit_exceeded" } }), "rate_limited");
  assert.equal(httpErrorCode("openai", 429, { error: { code: "insufficient_quota" } }), "no_credit");
  assert.equal(httpErrorCode("openai", 429, { error: { type: "insufficient_quota" } }), "no_credit");
  assert.equal(httpErrorCode("openai", 400, null), "api_error");
  assert.equal(httpErrorCode("openai", 403, null), "api_error");
  assert.equal(httpErrorCode("openai", 500, null), "api_error");
});

await test("httpErrorCode: gemini 401/402/429/400/403/500 + API_KEY_INVALID", () => {
  assert.equal(httpErrorCode("gemini", 401, null), "bad_key");
  assert.equal(httpErrorCode("gemini", 402, null), "api_error");
  assert.equal(httpErrorCode("gemini", 429, null), "rate_limited");
  assert.equal(httpErrorCode("gemini", 400, null), "api_error");
  assert.equal(httpErrorCode("gemini", 400, { error: { message: "Invalid argument" } }), "api_error");
  assert.equal(
    httpErrorCode("gemini", 400, { error: { message: "API key not valid. Please pass a valid API key." } }),
    "bad_key"
  );
  assert.equal(
    httpErrorCode("gemini", 400, {
      error: { message: "Bad request", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] }
    }),
    "bad_key"
  );
  assert.equal(
    httpErrorCode("gemini", 400, [{ error: { message: "API key not valid." } }]),
    "bad_key"
  );
  assert.equal(httpErrorCode("gemini", 403, null), "bad_key");
  assert.equal(httpErrorCode("gemini", 500, null), "api_error");
});

await test("httpErrorCode: anthropic 401/402/429/400/403/500", () => {
  assert.equal(httpErrorCode("anthropic", 401, null), "bad_key");
  assert.equal(httpErrorCode("anthropic", 402, null), "api_error");
  assert.equal(httpErrorCode("anthropic", 429, null), "rate_limited");
  assert.equal(httpErrorCode("anthropic", 400, null), "api_error");
  assert.equal(httpErrorCode("anthropic", 403, null), "api_error");
  assert.equal(httpErrorCode("anthropic", 500, null), "api_error");
});

await test("extractErrorMessage handles standard and array-wrapped error bodies", () => {
  assert.equal(extractErrorMessage({ error: { message: "Bad key" } }), "Bad key");
  assert.equal(extractErrorMessage([{ error: { message: "Gemini SSE error" } }]), "Gemini SSE error");
  assert.equal(extractErrorMessage({ error: "plain error" }), "plain error");
  assert.equal(extractErrorMessage(null), "");
});

// 6. buildRequest - all 4 providers
await test("buildRequest: openrouter", () => {
  const r = buildRequest("openrouter", "sk-or-test", "anthropic/claude-haiku-5.5", "hello", "https://example.com");
  assert.equal(r.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(r.headers["Content-Type"], "application/json");
  assert.equal(r.headers["Authorization"], "Bearer sk-or-test");
  assert.equal(r.headers["HTTP-Referer"], "https://example.com");
  assert.equal(r.headers["X-Title"], "PaperCue");
  assert.deepEqual(r.body, {
    model: "anthropic/claude-haiku-5.5",
    max_tokens: 4000,
    stream: true,
    messages: [{ role: "user", content: "hello" }]
  });
});

await test("buildRequest: openai", () => {
  const r = buildRequest("openai", "sk-test", "gpt-5.6-luna", "hello", "https://example.com");
  assert.equal(r.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(r.headers["Content-Type"], "application/json");
  assert.equal(r.headers["Authorization"], "Bearer sk-test");
  assert.equal("max_tokens" in r.body, false);
  assert.equal("temperature" in r.body, false);
  assert.deepEqual(r.body, {
    model: "gpt-5.6-luna",
    stream: true,
    max_completion_tokens: 4000,
    messages: [{ role: "user", content: "hello" }]
  });
});

await test("buildRequest: gemini (key in header, not URL; model name encoded)", () => {
  const key = "AIzaTestKey123";
  const r = buildRequest("gemini", key, "gemini-3.5-flash-lite", "hello", "https://example.com");
  assert.equal(
    r.url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse"
  );
  assert.equal(r.url.includes(key), false);
  assert.equal(r.headers["Content-Type"], "application/json");
  assert.equal(r.headers["x-goog-api-key"], key);
  assert.deepEqual(r.body, {
    contents: [{ role: "user", parts: [{ text: "hello" }] }],
    generationConfig: { maxOutputTokens: 4000 }
  });

  const encoded = buildRequest("gemini", key, "custom/model name?v=1", "hi");
  assert.equal(
    encoded.url,
    "https://generativelanguage.googleapis.com/v1beta/models/custom%2Fmodel%20name%3Fv%3D1:streamGenerateContent?alt=sse"
  );
  assert.equal(encoded.url.includes(key), false);
});

await test("buildRequest: anthropic", () => {
  const r = buildRequest("anthropic", "sk-ant-test", "claude-haiku-5-5", "hello", "https://example.com");
  assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r.headers["content-type"], "application/json");
  assert.equal(r.headers["x-api-key"], "sk-ant-test");
  assert.equal(r.headers["anthropic-version"], "2023-06-01");
  assert.equal(r.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.deepEqual(r.body, {
    model: "claude-haiku-5-5",
    max_tokens: 4000,
    stream: true,
    messages: [{ role: "user", content: "hello" }]
  });
});

// 7. readSse - OpenRouter streaming with mid-JSON splits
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

// 8. readSse - Gemini streaming with mid-JSON splits & thought filtering
await test("gemini: fake stream split mid-JSON assembles full text without [DONE]", async () => {
  const enc = new TextEncoder();
  const payload = [
    'data: {"candidates":[{"content":{"parts":[{"text":"先想一下","thought":true}]}}]}\r\n\r\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"謝謝您的提問，"}]}}]}\r\n\r\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"思考片段","thought":true},{"text":"這篇論文"},{"text":"採用兩階段訓練。"}]},"finishReason":"STOP"}]}\r\n\r\n'
  ].join("");
  const bytes = enc.encode(payload);

  const slices = [];
  for (let i = 0; i < bytes.length; i += 19) {
    slices.push(bytes.slice(i, i + 19));
  }

  const body = new ReadableStream({
    start(controller) {
      for (const chunk of slices) controller.enqueue(chunk);
      controller.close();
    }
  });

  const updates = [];
  const full = await readSse("gemini", body, ({ text }) => updates.push(text));

  assert.equal(full, "謝謝您的提問，這篇論文採用兩階段訓練。");
  assert.deepEqual(updates, ["謝謝您的提問，", "謝謝您的提問，這篇論文採用兩階段訓練。"]);
});

await test("gemini: promptFeedback.blockReason throws api_error in readSse", async () => {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(enc.encode('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n'));
      controller.close();
    }
  });
  await assert.rejects(
    () => readSse("gemini", body),
    (err) => err && err.code === "api_error" && err.message === "內容被 Gemini 安全機制擋下（SAFETY）"
  );
});


// truncation detection & max token override
await test("buildRequest: maxTokens override applies to all providers", () => {
  assert.equal(buildRequest("anthropic", "k", "m", "p", "", 16000).body.max_tokens, 16000);
  assert.equal(buildRequest("openrouter", "k", "m", "p", "", 16000).body.max_tokens, 16000);
  assert.equal(buildRequest("openai", "k", "m", "p", "", 16000).body.max_completion_tokens, 16000);
  assert.equal(buildRequest("gemini", "k", "m", "p", "", 16000).body.generationConfig.maxOutputTokens, 16000);
});
await test("parseSseLine: truncation flags", () => {
  assert.deepEqual(parseSseLine("anthropic", 'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}'), { truncated: true });
  assert.deepEqual(parseSseLine("anthropic", 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}'), {});
  assert.deepEqual(parseSseLine("openai", 'data: {"choices":[{"delta":{"content":"x"},"finish_reason":"length"}]}'), { text: "x", truncated: true });
  assert.deepEqual(parseSseLine("openrouter", 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}'), { truncated: true });
  assert.deepEqual(parseSseLine("gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"y"}]},"finishReason":"MAX_TOKENS"}]}'), { text: "y", truncated: true });
  assert.deepEqual(parseSseLine("gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"y"}]},"finishReason":"STOP"}]}'), { text: "y" });
});
await test("readSse: sets meta.truncated", async () => {
  const lines = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"[{\\"q\\":"}}\n' +
    'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n';
  const enc = new TextEncoder().encode(lines);
  const body = new ReadableStream({ start(c){ c.enqueue(enc); c.close(); } });
  const meta = { truncated: false };
  const text = await readSse("anthropic", body, null, meta);
  assert.equal(text, '[{"q":');
  assert.equal(meta.truncated, true);
});

console.log(`\nAll ${passed} tests passed.`);
