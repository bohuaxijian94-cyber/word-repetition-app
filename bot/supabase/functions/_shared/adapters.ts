// Real connections: Supabase database, LINE Messaging API, Claude API.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { type Ai, type Db, type Faq, type Line, buildAiRequest, parseAiText } from "./core.ts";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;

export function makeDb(): Db {
  const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const must = <T>(r: { data: T; error: unknown }) => { if (r.error) throw r.error; return r.data; };
  return {
    async activeFaqs() {
      return must(await sb.from("faq").select("id,keywords,question,answer").eq("active", true).order("id")) as Faq[];
    },
    async getSetting(key) {
      const d = must(await sb.from("settings").select("value").eq("key", key).maybeSingle()) as { value: string } | null;
      return d?.value ?? null;
    },
    async setSetting(key, value) {
      must(await sb.from("settings").upsert({ key, value, updated_at: new Date().toISOString() }));
    },
    async logMessage(row) {
      must(await sb.from("line_messages").insert(row));
    },
    async countInboundToday(lineUserId) {
      // "Today" in Japan time.
      const jst = new Date(Date.now() + 9 * 3600e3);
      const start = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - 9 * 3600e3).toISOString();
      const r = await sb.from("line_messages").select("id", { count: "exact", head: true })
        .eq("line_user_id", lineUserId).eq("direction", "in").gte("created_at", start);
      if (r.error) throw r.error;
      return r.count ?? 0;
    },
    async upsertOrder(row) {
      must(await sb.from("orders").upsert(row, { onConflict: "stripe_session_id", ignoreDuplicates: true }));
      const d = must(await sb.from("orders").select("notified").eq("stripe_session_id", row.stripe_session_id as string).single()) as { notified: boolean };
      return { notified: d.notified };
    },
    async markOrderNotified(sessionId) {
      must(await sb.from("orders").update({ notified: true }).eq("stripe_session_id", sessionId));
    },
  };
}

export function makeLine(): Line {
  const base = env("LINE_API_BASE", "https://api.line.me");
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${env("LINE_CHANNEL_ACCESS_TOKEN")}` };
  const msgs = (texts: string[]) => texts.slice(0, 5).map((t) => ({ type: "text", text: t.slice(0, 5000) }));
  const send = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`LINE ${path} ${r.status} ${await r.text()}`);
  };
  return {
    reply: (replyToken, texts) => send("/v2/bot/message/reply", { replyToken, messages: msgs(texts) }),
    push: (to, texts) => send("/v2/bot/message/push", { to, messages: msgs(texts) }),
    async displayName(userId) {
      const r = await fetch(`${base}/v2/bot/profile/${encodeURIComponent(userId)}`, { headers });
      if (!r.ok) return null;
      return (await r.json()).displayName ?? null;
    },
  };
}

// Returns null when no API key is set: the bot then answers from the FAQ keywords only.
export function makeAi(): Ai | null {
  const key = env("ANTHROPIC_API_KEY");
  if (!key) return null;
  const base = env("ANTHROPIC_API_BASE", "https://api.anthropic.com");
  const model = env("CLAUDE_MODEL", "claude-haiku-5-5");
  return {
    async answer(question, faqs) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const r = await fetch(`${base}/v1/messages`, {
          method: "POST", signal: ctl.signal,
          headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
          body: JSON.stringify(buildAiRequest(question, faqs, model)),
        });
        if (!r.ok) { console.error("claude", r.status, await r.text()); return null; }
        const j = await r.json();
        const text = (j.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
        return parseAiText(text);
      } finally { clearTimeout(timer); }
    },
  };
}
