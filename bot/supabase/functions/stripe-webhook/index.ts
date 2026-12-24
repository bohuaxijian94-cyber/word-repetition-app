// Stripe webhook: saves each completed checkout and tells the owner on LINE.
import { handleStripeEvent, stripeSignatureOk } from "../_shared/core.ts";
import { makeDb, makeLine } from "../_shared/adapters.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  if (!(await stripeSignatureOk(Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "", body, req.headers.get("stripe-signature")))) {
    return new Response("bad signature", { status: 400 });
  }
  try {
    const result = await handleStripeEvent(JSON.parse(body), { db: makeDb(), line: makeLine() });
    return Response.json(result);
  } catch (e) {
    console.error("stripe-webhook", e);
    // 500 makes Stripe retry later; saving the order twice is prevented by the unique session id.
    return new Response("error", { status: 500 });
  }
});
