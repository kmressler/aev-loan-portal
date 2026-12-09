// send-statements: emails monthly loan statements through Resend.
// Only signed-in staff with the admin or editor role can call it. Recipients are
// looked up from the borrower record in the database, never taken from the caller.
// Secrets: RESEND_API_KEY (required), FROM_EMAIL (default statements@allianceeconomicvitality.org).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

export default {
  fetch: withSupabase({ auth: "user" }, async (req: Request, ctx: any) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json({ error: "Email sending is not set up yet (RESEND_API_KEY secret missing)." }, 500);

  const admin = ctx.supabaseAdmin;
  const uid = ctx.jwtClaims?.sub;
  if (!uid) return json({ error: "Not signed in" }, 401);
  const { data: staff } = await admin.from("staff").select("role,email").eq("user_id", uid).maybeSingle();
  if (!staff || !["admin", "editor"].includes(staff.role)) return json({ error: "Only admins and editors can send statements" }, 403);

  const body = await req.json().catch(() => null);
  const items: any[] = Array.isArray(body?.items) ? body.items : [];
  const test = !!body?.test;
  if (!items.length || items.length > 50) return json({ error: "Send between 1 and 50 statements at a time" }, 400);

  const { data: setRow } = await admin.from("settings").select("value").eq("key", "invoicing").maybeSingle();
  const cfg = setRow?.value || {};
  const fromEmail = Deno.env.get("FROM_EMAIL") || "statements@allianceeconomicvitality.org";
  const fromName = (cfg.fromName || "Alliance for Economic Vitality").replace(/[<>"]/g, "");
  const replyTo = cfg.replyTo ? String(cfg.replyTo).split(/[,;\s]+/).filter(Boolean) : undefined;
  const cc = !test && cfg.cc ? String(cfg.cc).split(/[,;\s]+/).filter(Boolean) : undefined;

  // recipients come from the database
  const loanIds = [...new Set(items.map((x) => String(x.loanId)))];
  const { data: loans } = await admin.from("loans").select("id,borrower_id").in("id", loanIds);
  const bIds = [...new Set((loans || []).map((l) => l.borrower_id))];
  const { data: bors } = await admin.from("borrowers").select("id,email,billing_email").in("id", bIds);
  const toFor = (loanId: string) => {
    const l = (loans || []).find((x) => x.id === loanId);
    const b = l && (bors || []).find((x) => x.id === l.borrower_id);
    return b ? (b.billing_email || b.email || "") : "";
  };
  const { data: already } = await admin.from("invoices").select("number").in("number", items.map((x) => String(x.number)));
  const sentSet = new Set((already || []).map((r) => r.number));

  const skipped: any[] = [], batch: any[] = [], meta: any[] = [];
  for (const x of items) {
    const to = test ? staff.email : toFor(String(x.loanId));
    if (!to) { skipped.push({ number: x.number, reason: "No billing email on file" }); continue; }
    if (!test && sentSet.has(String(x.number))) { skipped.push({ number: x.number, reason: "Already sent" }); continue; }
    batch.push({
      from: `${fromName} <${fromEmail}>`, to: [to], cc, reply_to: replyTo,
      subject: (test ? "[TEST] " : "") + String(x.subject || `Payment statement ${x.number}`).slice(0, 200),
      html: String(x.html || ""), text: String(x.text || ""),
      tags: [{ name: "statement", value: String(x.number).replace(/[^A-Za-z0-9_-]/g, "_") }],
    });
    meta.push({ ...x, to });
  }
  if (!batch.length) return json({ sent: [], skipped });

  const idem = (test ? "test-" + Date.now() + "-" : "stmt-") + meta.map((m) => m.number).sort().join(",").slice(0, 200);
  const r = await fetch("https://api.resend.com/emails/batch", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": idem },
    body: JSON.stringify(batch),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: out?.message || `Email service error ${r.status}`, skipped }, 502);

  const today = new Date().toISOString().slice(0, 10);
  const sent = meta.map((m, i) => ({ number: m.number, to: m.to, id: out?.data?.[i]?.id || null }));
  if (!test) {
    const rows = meta.map((m, i) => ({
      id: "I_" + crypto.randomUUID().slice(0, 8), number: m.number, loan_id: m.loanId, due: m.due,
      amount: m.amount, sent: today, sent_to: m.to, method: "email:" + (out?.data?.[i]?.id || ""),
    }));
    const { error } = await admin.from("invoices").insert(rows);
    if (error) return json({ sent, skipped, warning: "Sent, but not recorded: " + error.message });
  }
  return json({ sent, skipped, test });
  }),
};
