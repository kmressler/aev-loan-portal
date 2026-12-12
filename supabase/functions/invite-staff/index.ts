// invite-staff: admins add or re-invite a staff member (admin, manager, editor, viewer, accountant, collections, bdo),
// or a lender login (role "lender" + capitalIds: sees only those capital records and published lender reports),
// or a board member login (role "board" + entities ["AEV"], ["AHE"] or both: sees only published board reports for those boards).
// Saves the pre-approval in staff_invites, links an existing account to staff right away,
// and emails a one-time sign-in link through Resend (not Supabase's rate-limited mailer).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "jsr:@supabase/server@1";

const PORTAL = Deno.env.get("PORTAL_URL") || "https://portal.allianceeconomicvitality.org/";
const ROLES: Record<string, string> = { admin: "administrator", manager: "manager", editor: "editor", viewer: "view-only user", accountant: "accountant",
  collections: "collections specialist", bdo: "business development officer", lender: "lender and investor", board: "board member" };
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" } });
const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

export default {
  fetch: withSupabase({ auth: "user" }, async (req: Request, ctx: any) => {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const key = Deno.env.get("RESEND_API_KEY");
    if (!key) return json({ error: "Email sending is not set up (RESEND_API_KEY missing)." }, 500);
    const admin = ctx.supabaseAdmin, uid = ctx.jwtClaims?.sub;
    const { data: me } = await admin.from("staff").select("role,email,full_name").eq("user_id", uid).maybeSingle();
    if (!me || me.role !== "admin") return json({ error: "Only administrators can invite people to the portal" }, 403);

    const body = await req.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const role = String(body.role || "editor");
    const fullName = String(body.fullName || "").trim() || null;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a valid email address" }, 400);
    if (!ROLES[role]) return json({ error: "Unknown role" }, 400);
    const { data: bu } = await admin.from("borrower_users").select("user_id").ilike("email", email).maybeSingle();
    if (bu) return json({ error: "That email is a borrower login. Use a different address." }, 400);
    const isLender = role === "lender", isBoard = role === "board";
    const entities: string[] = Array.isArray(body.entities) ? [...new Set(body.entities.map(String).filter((e: string) => e === "AEV" || e === "AHE"))] as string[] : [];
    const capitalIds: string[] = Array.isArray(body.capitalIds) ? body.capitalIds.map(String) : [];
    if (isBoard) {
      if (!entities.length) return json({ error: "Choose the board (AEV, AHE or both)" }, 400);
      const { data: st } = await admin.from("staff").select("user_id").ilike("email", email).maybeSingle();
      const { data: si } = await admin.from("staff_invites").select("email").ilike("email", email).maybeSingle();
      if (st || si) return json({ error: "That email is a staff login. Staff already see the board report." }, 400);
      const { data: lu } = await admin.from("lender_users").select("user_id").ilike("email", email).maybeSingle();
      if (lu) return json({ error: "That email is a lender login. Use a different address for board access." }, 400);
      const { error: be } = await admin.from("board_invites").upsert({ email, name: fullName, entities });
      if (be) return json({ error: be.message }, 500);
    } else if (isLender) {
      if (!capitalIds.length) return json({ error: "Choose at least one capital source for the lender" }, 400);
      const { data: st } = await admin.from("staff").select("user_id").ilike("email", email).maybeSingle();
      const { data: si } = await admin.from("staff_invites").select("email").ilike("email", email).maybeSingle();
      if (st || si) return json({ error: "That email is a staff login. Use a different address for the lender view." }, 400);
      const { error: le } = await admin.from("lender_invites").upsert({ email, name: fullName, capital_ids: capitalIds });
      if (le) return json({ error: le.message }, 500);
    } else {
      const { data: lu } = await admin.from("lender_users").select("user_id").ilike("email", email).maybeSingle();
      if (lu) return json({ error: "That email is a lender login. Use a different address for staff access." }, 400);
      const { data: bd } = await admin.from("board_users").select("user_id").ilike("email", email).maybeSingle();
      if (bd) return json({ error: "That email is a board login. Use a different address for staff access." }, 400);
      const { error: ie } = await admin.from("staff_invites").upsert({ email, role, full_name: fullName });
      if (ie) return json({ error: ie.message }, 500);
    }

    let link = await admin.auth.admin.generateLink({ type: "invite", email, options: { redirectTo: PORTAL } });
    let existing = false;
    if (link.error) {
      existing = true;
      link = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo: PORTAL } });
      if (link.error) return json({ error: link.error.message }, 500);
      const userId = link.data?.user?.id;
      if (userId) {
        const { error: se } = isBoard
          ? await admin.from("board_users").upsert({ user_id: userId, email, name: fullName, entities })
          : isLender
          ? await admin.from("lender_users").upsert({ user_id: userId, email, name: fullName, capital_ids: capitalIds })
          : await admin.from("staff").upsert({ user_id: userId, email, full_name: fullName, role });
        if (se) return json({ error: se.message }, 500);
      }
    }
    // Send people to the portal's Continue page with the token hash, so a mail scanner opening the link can't use it up.
    const th = link.data?.properties?.hashed_token;
    if (!th) return json({ error: "Could not create the sign-in link" }, 500);
    const firstTime = !existing || !link.data?.user?.last_sign_in_at;   // never signed in: ask them to choose a password
    const url = `${PORTAL}#/accept?th=${encodeURIComponent(th)}&t=${existing ? "magiclink" : "invite"}${firstTime ? "&pw=1" : ""}`;

    const fromEmail = Deno.env.get("FROM_EMAIL") || "statements@allianceeconomicvitality.org";
    const hi = fullName ? " " + esc(fullName.split(" ")[0]) : "";
    const who = esc(me.full_name || me.email);
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2a1c;max-width:600px;margin:0 auto">
      <div style="border-top:6px solid #4f8a2b;padding:18px 0 6px"><div style="font-size:20px;font-weight:bold;color:#2f5a1a">Alliance for Economic Vitality</div><div style="color:#667060;font-size:13px">Loan portal</div></div>
      <p>Hello${hi},</p>
      <p>${who} has given you access to the AEV loan portal as ${ROLES[role] === "administrator" ? "an" : "a"} <b>${ROLES[role]}</b>.</p>
      <p style="margin:24px 0"><a href="${url}" style="background:#3a7426;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">${firstTime ? "Set your password and sign in" : "Sign in to the portal"}</a></p>
      <p style="font-size:13px;color:#667060">This link works once and expires in 24 hours. After that, sign in at <a href="${PORTAL}">${PORTAL.replace(/^https?:\/\//, "").replace(/\/$/, "")}</a>. If you weren't expecting this email, you can ignore it.</p>
      <p>Thank you,<br>Alliance for Economic Vitality</p></div>`;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `Alliance for Economic Vitality <${fromEmail}>`, to: [email], reply_to: me.email ? [me.email] : undefined,
        subject: "Your access to the AEV loan portal", html,
        text: `Hello${hi},\n\n${me.full_name || me.email} has given you access to the AEV loan portal as a ${ROLES[role]}.\n\n${firstTime ? "Set your password and sign in" : "Sign in"}: ${url}\n\nThis link works once and expires in 24 hours. After that, sign in at ${PORTAL}\n\nAlliance for Economic Vitality` }),
    });
    if (!r.ok) { const e = await r.json().catch(() => ({})); return json({ error: "Access saved, but the email failed: " + (e?.message || r.status) }, 502); }
    return json({ message: `Invitation emailed to ${email} (${ROLES[role]}).` });
  }),
};
