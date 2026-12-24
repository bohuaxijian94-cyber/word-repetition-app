// deno test -A bot/test/adapters_test.ts — LINE and Claude calls against local fake servers.
import { assert, assertEquals } from "jsr:@std/assert@1";

const seen: Array<{ path: string; auth: string | null; body: any }> = [];
const server = Deno.serve({ port: 8787, onListen() {} }, async (req) => {
  const url = new URL(req.url);
  const body = req.method === "POST" ? await req.json() : null;
  seen.push({ path: url.pathname, auth: req.headers.get("authorization") ?? req.headers.get("x-api-key"), body });
  if (url.pathname.startsWith("/v2/bot/profile/")) return Response.json({ displayName: "田中" });
  if (url.pathname === "/v1/messages") return Response.json({ content: [{ type: "text", text: '{"answer":"無料です","escalate":false,"faq_id":1}' }] });
  return Response.json({});
});

Deno.env.set("LINE_API_BASE", "http://127.0.0.1:8787");
Deno.env.set("LINE_CHANNEL_ACCESS_TOKEN", "tok");
Deno.env.set("ANTHROPIC_API_BASE", "http://127.0.0.1:8787");
Deno.env.set("ANTHROPIC_API_KEY", "sk-test");
const { makeLine, makeAi } = await import("../supabase/functions/_shared/adapters.ts");

Deno.test({ name: "LINE reply/push/profile and Claude request shapes", sanitizeResources: false, sanitizeOps: false, async fn() {
  const line = makeLine();
  await line.reply("RT", ["こんにちは"]);
  await line.push("Uowner", ["通知"]);
  assertEquals(await line.displayName("Ux"), "田中");
  assertEquals(seen[0], { path: "/v2/bot/message/reply", auth: "Bearer tok", body: { replyToken: "RT", messages: [{ type: "text", text: "こんにちは" }] } });
  assertEquals(seen[1].body, { to: "Uowner", messages: [{ type: "text", text: "通知" }] });

  const ai = makeAi()!;
  const a = await ai.answer("無料？", [{ id: 1, keywords: ["無料"], question: "無料？", answer: "はい" }]);
  assertEquals(a, { answer: "無料です", escalate: false, faq_id: 1 });
  const req = seen.find((s) => s.path === "/v1/messages")!;
  assertEquals(req.auth, "sk-test");
  assertEquals(req.body.model, "claude-haiku-5-5");
  assert(req.body.system.includes("[1] Q: 無料？"));
  await server.shutdown();
}});
