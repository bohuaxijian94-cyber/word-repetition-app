// Logic shared by the two webhooks. Everything that talks to the outside world
// (database, LINE, Claude) is passed in, so the logic can be tested with fakes.

export type Faq = { id: number; keywords: string[]; question: string; answer: string };

export interface Db {
  activeFaqs(): Promise<Faq[]>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  logMessage(row: { line_user_id: string; direction: "in" | "out"; text: string; handled_by?: string | null; faq_id?: number | null }): Promise<void>;
  countInboundToday(lineUserId: string): Promise<number>;
  upsertOrder(row: Record<string, unknown>): Promise<{ notified: boolean }>;
  markOrderNotified(sessionId: string): Promise<void>;
}

export interface Line {
  reply(replyToken: string, texts: string[]): Promise<void>;
  push(to: string, texts: string[]): Promise<void>;
  displayName(userId: string): Promise<string | null>;
}

export type AiAnswer = { answer: string; escalate: boolean; faq_id: number | null };
export interface Ai { answer(question: string, faqs: Faq[]): Promise<AiAnswer | null> }

// ---------- signatures ----------
const enc = new TextEncoder();

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const hex = (u: Uint8Array) => [...u].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function lineSignatureOk(secret: string, body: string, signature: string | null): Promise<boolean> {
  if (!secret || !signature) return false;
  return sameBytes(enc.encode(b64(await hmac(secret, body))), enc.encode(signature));
}

// Stripe-Signature: t=<unix>,v1=<hex>[,v1=...]
export async function stripeSignatureOk(secret: string, body: string, header: string | null, nowSec = Math.floor(Date.now() / 1000), tolerance = 300): Promise<boolean> {
  if (!secret || !header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(nowSec - Number(t)) > tolerance) return false;
  const expected = enc.encode(hex(await hmac(secret, `${t}.${body}`)));
  return sigs.some((s) => sameBytes(expected, enc.encode(s)));
}

// ---------- FAQ matching (free path) ----------
const norm = (s: string) => s.normalize("NFKC").toLowerCase();

export function matchFaq(text: string, faqs: Faq[]): Faq | null {
  const t = norm(text);
  let best: Faq | null = null, bestScore = 0;
  for (const f of faqs) {
    const score = f.keywords.filter((k) => t.includes(norm(k))).length;
    if (score > bestScore) { best = f; bestScore = score; }
  }
  return best;
}

// ---------- LINE webhook ----------
export const DAILY_AI_LIMIT = 30;
const FALLBACK_ESCALATION = "ご質問ありがとうございます。担当者が確認して、1日以内にこのトークでお返事します。";

type LineEvent = {
  type: string;
  replyToken?: string;
  source?: { type: string; userId?: string };
  message?: { type: string; text?: string };
};

export async function handleLineEvents(events: LineEvent[], deps: { db: Db; line: Line; ai: Ai | null; ownerSetupCode: string }) {
  const { db, line, ai, ownerSetupCode } = deps;
  for (const ev of events) {
    const userId = ev.source?.userId;
    if (!userId || !ev.replyToken) continue;

    if (ev.type === "follow") {
      const greeting = (await db.getSetting("greeting")) ?? "友だち追加ありがとうございます。";
      await line.reply(ev.replyToken, [greeting]);
      await db.logMessage({ line_user_id: userId, direction: "out", text: greeting, handled_by: "greeting" });
      continue;
    }
    if (ev.type !== "message" || !ev.message) continue;

    if (ev.message.type !== "text" || !ev.message.text) {
      const t = "ありがとうございます。ご質問は文字で送ってください。";
      await line.reply(ev.replyToken, [t]);
      await db.logMessage({ line_user_id: userId, direction: "in", text: `[${ev.message.type}]`, handled_by: "system" });
      continue;
    }

    const text = ev.message.text.trim();
    const owner = await db.getSetting("owner_line_user_id");

    // The owner registers once by sending: オーナー登録 <code>
    const reg = text.match(/^オーナー登録\s+(\S+)$/);
    if (reg) {
      const ok = ownerSetupCode.length >= 8 && reg[1] === ownerSetupCode;
      if (ok) await db.setSetting("owner_line_user_id", userId);
      const t = ok ? "オーナーとして登録しました。答えられない質問と、新しい申し込みをここにお知らせします。" : "登録できませんでした。コードを確かめてください。";
      await line.reply(ev.replyToken, [t]);
      await db.logMessage({ line_user_id: userId, direction: "in", text: "オーナー登録（コードは記録しません）", handled_by: "owner" });
      continue;
    }
    if (owner && userId === owner) {
      // Messages from the owner are not answered by the bot.
      await db.logMessage({ line_user_id: userId, direction: "in", text, handled_by: "owner" });
      continue;
    }

    await db.logMessage({ line_user_id: userId, direction: "in", text });
    const faqs = await db.activeFaqs();
    const aiOn = ai && (await db.getSetting("ai_enabled")) !== "false" && (await db.countInboundToday(userId)) <= DAILY_AI_LIMIT;

    let result: AiAnswer | null = null;
    let by: "faq" | "ai" | "escalated" = "escalated";
    if (aiOn) {
      result = await ai!.answer(text, faqs).catch(() => null);
      if (result && !result.escalate && result.answer) by = "ai";
    }
    // Keyword matching only when the AI is off or failed. When the AI chose to hand a
    // question to a person (a complaint, a refund), that choice stands.
    if (!result) {
      const hit = matchFaq(text, faqs);
      if (hit) { result = { answer: hit.answer, escalate: false, faq_id: hit.id }; by = "faq"; }
    }

    if (by !== "escalated" && result) {
      await line.reply(ev.replyToken, [result.answer]);
      await db.logMessage({ line_user_id: userId, direction: "out", text: result.answer, handled_by: by, faq_id: result.faq_id });
      continue;
    }

    const esc = (await db.getSetting("escalation_reply")) ?? FALLBACK_ESCALATION;
    await line.reply(ev.replyToken, [esc]);
    await db.logMessage({ line_user_id: userId, direction: "out", text: esc, handled_by: "escalated" });
    if (owner) {
      const name = (await line.displayName(userId).catch(() => null)) ?? "お客さま";
      await line.push(owner, [`【要返信】${name}さんから質問です。\n「${text.slice(0, 400)}」\n\nLINE公式アカウントのアプリの「チャット」から返信してください。`]);
    }
  }
}

// ---------- Stripe webhook ----------
const yen = (n: number | null | undefined) => (n == null ? "-" : `¥${n.toLocaleString("ja-JP")}`);

// deno-lint-ignore no-explicit-any
export async function handleStripeEvent(event: any, deps: { db: Db; line: Line }) {
  if (event?.type !== "checkout.session.completed") return { handled: false };
  const s = event.data.object;
  // deno-lint-ignore no-explicit-any
  const field = (k: string) => (s.custom_fields ?? []).find((f: any) => f.key === k)?.text?.value ?? null;
  const row = {
    stripe_session_id: s.id,
    livemode: !!s.livemode,
    plan: s.metadata?.plan ?? null,
    amount_total: s.amount_total ?? null,
    currency: s.currency ?? null,
    customer_email: s.customer_details?.email ?? null,
    customer_name: s.customer_details?.name ?? null,
    phone: s.customer_details?.phone ?? null,
    shop_name: field("shopname"),
    event_info: field("eventdate"),
  };
  // Saved once per checkout session. A resent event still notifies if the first try failed.
  const { notified } = await deps.db.upsertOrder(row);
  if (notified) return { handled: true, duplicate: true };

  const owner = await deps.db.getSetting("owner_line_user_id");
  if (owner) {
    const plan = row.plan === "standard" ? "スタンダード（月額）" : row.plan === "event" ? "イベントサポート" : (row.plan ?? "不明");
    const lines = [
      `【新しい申し込み】${row.livemode ? "" : "（テスト）"}`,
      `プラン：${plan}　${yen(row.amount_total)}`,
      `お店：${row.shop_name ?? "-"}`,
      row.event_info ? `イベント：${row.event_info}` : null,
      `お名前：${row.customer_name ?? "-"}`,
      `電話：${row.phone ?? "-"}`,
      `メール：${row.customer_email ?? "-"}`,
      "3日以内に連絡してください。",
    ].filter(Boolean).join("\n");
    await deps.line.push(owner, [lines]);
    await deps.db.markOrderNotified(row.stripe_session_id);
  }
  return { handled: true, duplicate: false };
}

// ---------- Claude prompt ----------
export function buildAiRequest(question: string, faqs: Faq[], model: string) {
  const kb = faqs.map((f) => `[${f.id}] Q: ${f.question}\nA: ${f.answer}`).join("\n\n");
  const system = `あなたは、スマホのレジアプリ「タップレジ」のLINE窓口です。屋台・マルシェ・フリマなどの出店者さんからの質問に、日本語で答えます。

答えてよいのは、下の「よくある質問」に書いてあることだけです。書いていないこと（新しい機能の予定、値引き、日程の約束、個別の設定の手伝い、苦情、返金、不具合の報告）は、自分で答えず escalate を true にしてください。分からないときも escalate を true にします。

答え方：やさしい言葉で、3〜5文以内。絵文字は使わない。URLはよくある質問にあるものだけを使う。

必ず次のJSONだけを返してください（前後に文字を書かない）：
{"answer": "お客さんへの返事", "escalate": true か false, "faq_id": 使ったよくある質問の番号 または null}

よくある質問：
${kb}`;
  return { model, max_tokens: 600, system, messages: [{ role: "user", content: question.slice(0, 1000) }] };
}

export function parseAiText(text: string): AiAnswer | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (typeof j.answer !== "string" || typeof j.escalate !== "boolean") return null;
    return { answer: j.answer.slice(0, 1500), escalate: j.escalate, faq_id: Number.isInteger(j.faq_id) ? j.faq_id : null };
  } catch { return null; }
}
