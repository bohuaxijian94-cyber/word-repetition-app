// deno test -A bot/test/core_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  type Ai, type Db, type Faq, type Line,
  handleLineEvents, handleStripeEvent, lineSignatureOk, matchFaq, parseAiText, stripeSignatureOk,
} from "../supabase/functions/_shared/core.ts";

const FAQS: Faq[] = [
  { id: 1, keywords: ["無料", "料金"], question: "無料？", answer: "無料です" },
  { id: 2, keywords: ["解約", "キャンセル"], question: "解約", answer: "解約ページへ" },
  { id: 3, keywords: ["iphone", "ホーム画面"], question: "iPhone", answer: "使えます" },
];

function fakes(settings: Record<string, string> = {}) {
  const log: Array<Record<string, unknown>> = [];
  const replies: Array<{ token: string; texts: string[] }> = [];
  const pushes: Array<{ to: string; texts: string[] }> = [];
  const orders = new Map<string, Record<string, unknown>>();
  const s = { greeting: "ようこそ", escalation_reply: "担当者から返信します", ...settings };
  const db: Db = {
    activeFaqs: async () => FAQS,
    getSetting: async (k) => (s as Record<string, string>)[k] ?? null,
    setSetting: async (k, v) => { (s as Record<string, string>)[k] = v; },
    logMessage: async (r) => { log.push(r); },
    countInboundToday: async (u) => log.filter((r) => r.line_user_id === u && r.direction === "in").length,
    upsertOrder: async (r) => {
      const id = r.stripe_session_id as string;
      if (!orders.has(id)) orders.set(id, { ...r, notified: false });
      return { notified: orders.get(id)!.notified as boolean };
    },
    markOrderNotified: async (id) => { orders.get(id)!.notified = true; },
  };
  const line: Line = {
    reply: async (token, texts) => { replies.push({ token, texts }); },
    push: async (to, texts) => { pushes.push({ to, texts }); },
    displayName: async () => "山田",
  };
  return { db, line, log, replies, pushes, orders, s };
}
const msg = (text: string, userId = "Ucust", token = "rt") => ({ type: "message", replyToken: token, source: { type: "user", userId }, message: { type: "text", text } });

Deno.test("LINE signature: right secret passes, wrong secret and missing header fail", async () => {
  const body = '{"events":[]}';
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("sec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))));
  assert(await lineSignatureOk("sec", body, sig));
  assert(!(await lineSignatureOk("other", body, sig)));
  assert(!(await lineSignatureOk("sec", body + " ", sig)));
  assert(!(await lineSignatureOk("sec", body, null)));
});

Deno.test("Stripe signature: valid, tampered, too old", async () => {
  const body = '{"id":"evt"}', t = 1_800_000_000;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_x"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hex = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)))].map((x) => x.toString(16).padStart(2, "0")).join("");
  assert(await stripeSignatureOk("whsec_x", body, `t=${t},v1=${hex}`, t + 10));
  assert(!(await stripeSignatureOk("whsec_x", body + "x", `t=${t},v1=${hex}`, t + 10)));
  assert(!(await stripeSignatureOk("whsec_x", body, `t=${t},v1=${hex}`, t + 1000)));
});

Deno.test("FAQ keyword match ignores width and case", () => {
  assertEquals(matchFaq("ＩＰＨＯＮＥでも使える？", FAQS)?.id, 3);
  assertEquals(matchFaq("解約したいです", FAQS)?.id, 2);
  assertEquals(matchFaq("こんにちは", FAQS), null);
});

Deno.test("follow sends the greeting", async () => {
  const f = fakes();
  await handleLineEvents([{ type: "follow", replyToken: "r1", source: { type: "user", userId: "U1" } }], { ...f, ai: null, ownerSetupCode: "" });
  assertEquals(f.replies, [{ token: "r1", texts: ["ようこそ"] }]);
});

Deno.test("without AI: keyword hit is answered, miss is escalated to the owner", async () => {
  const f = fakes({ owner_line_user_id: "Uowner" });
  await handleLineEvents([msg("料金はいくら？", "Uc", "a")], { ...f, ai: null, ownerSetupCode: "" });
  await handleLineEvents([msg("駐車場はありますか", "Uc", "b")], { ...f, ai: null, ownerSetupCode: "" });
  assertEquals(f.replies[0].texts, ["無料です"]);
  assertEquals(f.replies[1].texts, ["担当者から返信します"]);
  assertEquals(f.pushes.length, 1);
  assertEquals(f.pushes[0].to, "Uowner");
  assert(f.pushes[0].texts[0].includes("駐車場はありますか") && f.pushes[0].texts[0].includes("山田"));
});

Deno.test("with AI: AI answer is used; AI escalation is respected even if a keyword matches", async () => {
  const f = fakes({ owner_line_user_id: "Uowner" });
  let calls = 0;
  const ai: Ai = { answer: async (q) => { calls++; return q.includes("返金") ? { answer: "", escalate: true, faq_id: null } : { answer: "AIの答え", escalate: false, faq_id: 1 }; } };
  await handleLineEvents([msg("無料ですか")], { ...f, ai, ownerSetupCode: "" });
  await handleLineEvents([msg("解約して返金してほしい")], { ...f, ai, ownerSetupCode: "" });
  assertEquals(calls, 2);
  assertEquals(f.replies.map((r) => r.texts[0]), ["AIの答え", "担当者から返信します"]);
  assertEquals(f.pushes.length, 1);
  assertEquals(f.log.find((r) => r.handled_by === "ai")?.faq_id, 1);
});

Deno.test("AI failure falls back to keywords", async () => {
  const f = fakes();
  const ai: Ai = { answer: async () => { throw new Error("timeout"); } };
  await handleLineEvents([msg("iPhoneでも？")], { ...f, ai, ownerSetupCode: "" });
  assertEquals(f.replies[0].texts, ["使えます"]);
});

Deno.test("AI stops after the daily limit per person", async () => {
  const f = fakes();
  let calls = 0;
  const ai: Ai = { answer: async () => { calls++; return { answer: "ok", escalate: false, faq_id: null }; } };
  for (let i = 0; i < 35; i++) await handleLineEvents([msg(`質問${i}`, "Uspam", `t${i}`)], { ...f, ai, ownerSetupCode: "" });
  assertEquals(calls, 30);
});

Deno.test("owner registration needs the right code; owner messages are not answered", async () => {
  const f = fakes();
  await handleLineEvents([msg("オーナー登録 wrongcode", "Uo", "x")], { ...f, ai: null, ownerSetupCode: "secret-1234" });
  assertEquals(f.s["owner_line_user_id" as keyof typeof f.s], undefined);
  await handleLineEvents([msg("オーナー登録 secret-1234", "Uo", "y")], { ...f, ai: null, ownerSetupCode: "secret-1234" });
  assertEquals((f.s as Record<string, string>).owner_line_user_id, "Uo");
  assert(!f.log.some((r) => String(r.text).includes("secret-1234")));
  const before = f.replies.length;
  await handleLineEvents([msg("料金は？", "Uo", "z")], { ...f, ai: null, ownerSetupCode: "secret-1234" });
  assertEquals(f.replies.length, before);
});

Deno.test("short setup code is refused", async () => {
  const f = fakes();
  await handleLineEvents([msg("オーナー登録 abc", "Uo")], { ...f, ai: null, ownerSetupCode: "abc" });
  assertEquals((f.s as Record<string, string>).owner_line_user_id, undefined);
});

Deno.test("non-text message gets a polite reply", async () => {
  const f = fakes();
  await handleLineEvents([{ type: "message", replyToken: "s", source: { type: "user", userId: "U" }, message: { type: "sticker" } }], { ...f, ai: null, ownerSetupCode: "" });
  assertEquals(f.replies.length, 1);
});

const checkout = (id = "cs_test_1") => ({
  type: "checkout.session.completed",
  data: { object: { id, livemode: false, metadata: { plan: "event" }, amount_total: 3000, currency: "jpy",
    customer_details: { email: "a@example.com", name: "佐藤", phone: "+819000000000" },
    custom_fields: [{ key: "shopname", text: { value: "焼きそば屋" } }, { key: "eventdate", text: { value: "1/10 公園" } }] } },
});

Deno.test("Stripe: order saved, owner notified once, resent event not notified twice", async () => {
  const f = fakes({ owner_line_user_id: "Uowner" });
  await handleStripeEvent(checkout(), f);
  const again = await handleStripeEvent(checkout(), f);
  assertEquals(f.orders.size, 1);
  assertEquals(f.pushes.length, 1);
  assertEquals(again.duplicate, true);
  const t = f.pushes[0].texts[0];
  assert(t.includes("イベントサポート") && t.includes("¥3,000") && t.includes("焼きそば屋") && t.includes("1/10 公園") && t.includes("（テスト）"));
});

Deno.test("Stripe: if the first notification failed, the resend notifies", async () => {
  const f = fakes({ owner_line_user_id: "Uowner" });
  const broken = { ...f.line, push: async () => { throw new Error("LINE down"); } };
  await handleStripeEvent(checkout("cs_2"), { db: f.db, line: broken }).catch(() => {});
  await handleStripeEvent(checkout("cs_2"), f);
  assertEquals(f.pushes.length, 1);
});

Deno.test("Stripe: other events are ignored", async () => {
  const f = fakes();
  assertEquals((await handleStripeEvent({ type: "invoice.paid" }, f)).handled, false);
});

Deno.test("AI JSON parsing tolerates text around it and rejects bad shapes", () => {
  assertEquals(parseAiText('はい {"answer":"A","escalate":false,"faq_id":2} 以上'), { answer: "A", escalate: false, faq_id: 2 });
  assertEquals(parseAiText('{"answer":"A"}'), null);
  assertEquals(parseAiText("JSONなし"), null);
});
