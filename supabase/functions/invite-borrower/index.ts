// invite-borrower: gives one person access to one borrower's loans in the portal.
// Only staff admins/editors can call it. Creates the invite, generates a one-time
// sign-in link, and emails it through Resend (not Supabase's rate-limited mailer).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@1";

const PORTAL = Deno.env.get("PORTAL_URL") || "http://portal.allianceeconomicvitality.org/";
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

export default {
  fetch: withSupabase({ auth: "user" }, async (req: Request, ctx: any) => {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const key = Deno.env.get("RESEND_API_KEY");
    if (!key) return json({ error: "Email sending is not set up (RESEND_API_KEY missing)." }, 500);
    const admin = ctx.supabaseAdmin, uid = ctx.jwtClaims?.sub;
    const { data: staff } = await admin.from("staff").select("role,email,full_name").eq("user_id", uid).maybeSingle();
    if (!staff || !["admin", "editor"].includes(staff.role)) return json({ error: "Only admins and editors can invite borrowers" }, 403);

    const body = await req.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const borrowerId = String(body.borrowerId || "");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    const { data: b } = await admin.from("borrowers").select("id,name,contact").eq("id", borrowerId).maybeSingle();
    if (!b) return json({ error: "Borrower not found" }, 404);
    const { data: isStaff } = await admin.from("staff").select("user_id").ilike("email", email).maybeSingle();
    const { data: isStaffInv } = await admin.from("staff_invites").select("email").ilike("email", email).maybeSingle();
    if (isStaff || isStaffInv) return json({ error: "That email belongs to a staff account. Use a different address for borrower access." }, 400);
    const { data: other } = await admin.from("borrower_users").select("borrower_id").ilike("email", email).maybeSingle();
    if (other && other.borrower_id !== borrowerId) return json({ error: "That email already has portal access for a different borrower." }, 400);

    const { error: ie } = await admin.from("borrower_invites").upsert({ email, borrower_id: borrowerId, invited_by: uid, invited_at: new Date().toISOString() });
    if (ie) return json({ error: ie.message }, 500);

    // New person: invite link (creates the account; the signup trigger links it to the borrower).
    // Existing account: link it now and send a one-time sign-in link.
    let link = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo: PORTAL } });
    let existing = false;
    if (link.error) {
      existing = true;
      link = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo: PORTAL } });
      if (link.error) return json({ error: link.error.message }, 500);
      const userId = link.data?.user?.id;
      if (userId) await admin.from("borrower_users").upsert({ user_id: userId, borrower_id: borrowerId, email });
    }
    const url = link.data?.properties?.action_link;
    if (!url) return json({ error: "Could not create the sign-in link" }, 500);

    const { data: setRow } = await admin.from("settings").select("value").eq("key", "invoicing").maybeSingle();
    const cfg = setRow?.value || {};
    const replyTo = cfg.replyTo ? String(cfg.replyTo).split(/[,;\s]+/).filter(Boolean) : undefined;
    const fromEmail = Deno.env.get("FROM_EMAIL") || "statements@allianceeconomicvitality.org";
    const hi = b.contact ? " " + esc(String(b.contact).split(/[ (]/)[0]) : "";
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2a1c;max-width:600px;margin:0 auto">
      <div style="border-top:6px solid #4f8a2b;padding:18px 0 6px"><div style="font-size:20px;font-weight:bold;color:#2f5a1a">Alliance for Economic Vitality</div><div style="color:#667060;font-size:13px">Borrower portal</div></div>
      <p>Hello${hi},</p>
      <p>You now have access to the AEV borrower portal for <b>${esc(b.name)}</b>. You can see your loan balances, your full payment schedule, your payment history and your monthly statements at any time.</p>
      <p style="margin:24px 0"><a href="${url}" style="background:#3a7426;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">${existing ? "Sign in to the portal" : "Set your password and sign in"}</a></p>
      <p style="font-size:13px;color:#667060">This link works once and expires in 24 hours. After that, sign in at <a href="${PORTAL}">${PORTAL.replace(/^https?:\/\//, "").replace(/\/$/, "")}</a>. If you weren't expecting this email, you can ignore it.</p>
      <p>Thank you,<br>Alliance for Economic Vitality</p></div>`;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Alliance for Economic Vitality <${fromEmail}>`, to: [email], reply_to: replyTo,
        subject: `Your AEV borrower portal access for ${b.name}`, html,
        text: `Hello${hi},\n\nYou now have access to the AEV borrower portal for ${b.name}.\n\n${existing ? "Sign in" : "Set your password and sign in"}: ${url}\n\nThis link works once and expires in 24 hours. After that, sign in at ${PORTAL}\n\nAlliance for Economic Vitality` }),
    });
    if (!r.ok) { const e = await r.json().catch(() => ({})); return json({ error: "Invite saved, but the email failed: " + (e?.message || r.status) }, 502); }
    return json({ message: `Invitation emailed to ${email}. They will see only ${b.name}'s loans.` });
  }),
};
