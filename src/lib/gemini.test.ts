import assert from "node:assert/strict";
import test from "node:test";
import { generateCaption } from "./gemini";

const input = { topic: "product launch", tone: "professional", platform: "general" };

test("Gemini caption requests", async (t) => {
  const original = process.env;
  process.env = { ...original, AI_API_KEY: ' "demo-key"\n', AI_MODEL: " models/gemini-test " };
  t.after(() => { process.env = original; });
  const log = t.mock.method(console, "error", () => {});
  const client = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent");
    assert.deepEqual(init.headers, { "Content-Type": "application/json", "x-goog-api-key": "demo-key" });
    const body = JSON.parse(String(init.body));
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.match(body.contents[0].parts[0].text, /Write a social media caption about: product launch/);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ draft: " draft " }) }] } }] });
  });
  assert.deepEqual(await generateCaption(input, "req_ok"), { draft: "draft", model: "gemini-test" });

  client.mock.mockImplementation(async () => new Response("demo-key", { status: 401 }));
  await assert.rejects(generateCaption(input, "req_failed"), {
    status: 502, message: "AI provider returned HTTP 401.",
  });
  assert.deepEqual(log.mock.calls[0].arguments[1], {
    requestId: "req_failed", model: "gemini-test", status: 401,
  });

  for (const key of ["", "  ", "bad\nkey", "Bearer demo-key"]) {
    process.env.AI_API_KEY = key;
    await assert.rejects(generateCaption(input, "req_bad"), { status: 503 });
  }
  process.env.AI_API_KEY = "demo-key";
  process.env.AI_MODEL = "other-provider";
  await assert.rejects(generateCaption(input, "req_model"), { status: 503 });
  assert.equal(client.mock.callCount(), 2);
});

test("Wisdom chat returns clean mobile text and rejects broken JSON", async (t) => {
  const original = process.env;
  process.env = { ...original, AI_API_KEY: "demo-key", AI_MODEL: "gemini-test" };
  t.after(() => { process.env = original; });
  const chat = { ...input, topic: "[chat] Give me two ideas" };
  let text = JSON.stringify({
    draft: "Here is a concise, professional draft for your post.\n\n***\n\n**Caption:**\n\nIdeas 💡\n\n1. **Tip:** Share a win.\n2. **Story:** Show your process.\n\n#MyBrand",
  });
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.contents[0].parts[0].text, "Tone: professional\nPlatform: general\nGive me two ideas");
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  });
  assert.equal((await generateCaption(chat, "req_chat")).draft,
    "Ideas 💡\n\n1. Tip: Share a win.\n2. Story: Show your process.\n\n#MyBrand");
  text = '{"draft":"unfinished';
  await assert.rejects(generateCaption(chat, "req_invalid"), { status: 502 });
});
