// LINE Messaging API webhook: answers questions automatically and hands the rest to the owner.
import { handleLineEvents, lineSignatureOk } from "../_shared/core.ts";
import { makeAi, makeDb, makeLine } from "../_shared/adapters.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  if (!(await lineSignatureOk(Deno.env.get("LINE_CHANNEL_SECRET") ?? "", body, req.headers.get("x-line-signature")))) {
    return new Response("bad signature", { status: 401 });
  }
  try {
    const { events = [] } = JSON.parse(body);
    await handleLineEvents(events, { db: makeDb(), line: makeLine(), ai: makeAi(), ownerSetupCode: Deno.env.get("OWNER_SETUP_CODE") ?? "" });
  } catch (e) {
    console.error("line-webhook", e);
  }
  // Always 200 once the signature is good, so LINE does not resend the same message.
  return new Response("ok");
});
