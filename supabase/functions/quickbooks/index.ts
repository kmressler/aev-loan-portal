// quickbooks: direct link to QuickBooks Online, one company per lender (AEV, AHE).
// Signed-in admins, managers, editors and accountants only. The browser never sees a QuickBooks token.
// Secrets: INTUIT_CLIENT_ID, INTUIT_CLIENT_SECRET (required), INTUIT_ENV ("production" or "sandbox", default production).
// The logic is in handler.ts so it can be tested without Supabase or Intuit (tests/quickbooks.test.mjs).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@1";
import { handle } from "./handler.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export default {
  fetch: withSupabase({ auth: "user" }, async (req: Request, ctx: any) => {
    const out = req.method !== "POST" ? { status: 405, body: { error: "POST only" } }
      : await handle(await req.json().catch(() => ({})), {
        admin: ctx.supabaseAdmin,
        userId: ctx.jwtClaims?.sub,
        clientId: Deno.env.get("INTUIT_CLIENT_ID") || "",
        clientSecret: Deno.env.get("INTUIT_CLIENT_SECRET") || "",
        env: Deno.env.get("INTUIT_ENV") === "sandbox" ? "sandbox" : "production",
        redirectUri: (Deno.env.get("PORTAL_URL") || "https://portal.allianceeconomicvitality.org/") + "quickbooks-callback.html",
        fetch: (u: string, i?: RequestInit) => fetch(u, i),
      });
    return new Response(JSON.stringify(out.body), { status: out.status, headers: { ...cors, "Content-Type": "application/json" } });
  }),
};
