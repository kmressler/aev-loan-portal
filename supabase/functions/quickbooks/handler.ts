// QuickBooks Online link: sign-in, account lists, posting journal entries, and checking them afterwards.
// Everything that decides whether money is posted (who, which books, how much, already posted?) is
// checked here against the database. The browser only supplies how a payment splits between interest,
// principal, prepaid interest and credit, and that split must add up to the recorded payment.

export type Env = "production" | "sandbox";
export type Deps = {
  admin: any; userId?: string; clientId: string; clientSecret: string; env: Env; redirectUri: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
};
type Out = { status: number; body: any };
type Lines = Record<string, number>;   // cents by role
type Entry = { date: string; amount: number; lines: Lines };
type Prepared = { key: string; kind: "payment" | "advance"; loan: any; paymentId: string | null; entry: Entry; name: string; memo: string; doc: string };

const AUTH_URL = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const API = { production: "https://quickbooks.api.intuit.com", sandbox: "https://sandbox-quickbooks.api.intuit.com" };
const MINOR = "75";
const TIMEOUT_MS = 25_000;
const STALE_MS = 120_000;   // a "pending" post older than this was interrupted and may be retried

export const DEBITS: Record<string, string[]> = { payment: ["cash"], advance: ["notes"] };
const ROLE_CLASS: Record<string, string> = { cash: "Asset", notes: "Asset", interest: "Revenue", fees: "Revenue", credits: "Liability" };
const ROLE_NAME: Record<string, string> = { cash: "bank account", notes: "notes receivable", interest: "interest income", fees: "loan fee income", credits: "borrower credits" };

class Fail extends Error { status: number; constructor(m: string, status = 400) { super(m); this.status = status; } }
class QboError extends Error {
  http: number; code: string;
  constructor(m: string, http: number, code: string) { super(m); this.http = http; this.code = code; }
  // No answer or a server fault: the entry may or may not exist in QuickBooks.
  get unknownOutcome() { return this.http === 0 || this.http >= 500; }
}
const must = (r: any) => { if (r.error) throw new Error(r.error.message); return r.data; };
const usd = (c: number) => Number((c / 100).toFixed(2));
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ---------- token storage ---------- */
// Tokens are encrypted with a key derived from the Intuit client secret, which lives only in the function's
// secrets. A copy of the database alone cannot open QuickBooks. Changing the client secret means reconnecting.
async function aes(secret: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode("aev-quickbooks-tokens") },
    k, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function seal(d: { clientSecret: string }, lender: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(lender) }, await aes(d.clientSecret), new TextEncoder().encode(text));
  return b64(iv) + "." + b64(new Uint8Array(ct));
}
export async function open(d: { clientSecret: string }, lender: string, sealed: string) {
  const [iv, ct] = sealed.split(".").map(unb64);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(lender) }, await aes(d.clientSecret), ct));
}

/* ---------- Intuit ---------- */
async function timed(d: Deps, url: string, init: RequestInit): Promise<Response> {
  try { return await d.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch (_) { throw new QboError("QuickBooks did not answer. Try again in a few minutes.", 0, "network"); }
}
async function tokenCall(d: Deps, form: Record<string, string>) {
  const r = await timed(d, TOKEN_URL, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${d.clientId}:${d.clientSecret}`), Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token || !j.refresh_token) throw new QboError(`QuickBooks sign-in failed (${j.error || r.status})`, r.ok ? 502 : r.status, j.error || "");
  return j;
}
async function tokenRow(d: Deps, lender: string, t: any) {
  const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  return {
    access_enc: await seal(d, lender, t.access_token), refresh_enc: await seal(d, lender, t.refresh_token),
    access_expires: at(Number(t.expires_in) || 3600),
    refresh_expires: t.x_refresh_token_expires_in ? at(Number(t.x_refresh_token_expires_in)) : null,
    status: "connected", last_error: null, lock_until: null,
  };
}
async function connection(d: Deps, lender: string) {
  const c = must(await d.admin.from("qb_connections").select("*").eq("lender", lender).maybeSingle());
  if (!c || c.env !== d.env) throw new Fail(`${lender} is not connected to QuickBooks yet`, 409);
  if (c.status === "expired") throw new Fail(`${lender}'s QuickBooks sign-in has expired. Reconnect it on the QuickBooks page.`, 409);
  return c;
}
// Returns a usable access token. Intuit replaces refresh tokens, so only one request may refresh at a time.
async function accessToken(d: Deps, lender: string, rejected?: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const c = await connection(d, lender);
    let tok: string, refresh: string;
    try { tok = await open(d, lender, c.access_enc); refresh = await open(d, lender, c.refresh_enc); }
    catch (_) { throw new Fail(`${lender}'s saved QuickBooks sign-in can't be read (the Intuit client secret changed). Reconnect it on the QuickBooks page.`, 409); }
    if (tok !== rejected && Date.parse(c.access_expires) - Date.now() > 120_000) return tok;
    const now = new Date().toISOString();
    const got = must(await d.admin.from("qb_connections").update({ lock_until: new Date(Date.now() + 40_000).toISOString() })
      .eq("lender", lender).eq("refresh_enc", c.refresh_enc).or(`lock_until.is.null,lock_until.lt.${now}`).select("lender"));
    if (!got?.length) { await new Promise((r) => setTimeout(r, 500)); continue; }
    try {
      const t = await tokenCall(d, { grant_type: "refresh_token", refresh_token: refresh });
      must(await d.admin.from("qb_connections").update(await tokenRow(d, lender, t)).eq("lender", lender));
      return t.access_token;
    } catch (e: any) {
      const dead = e instanceof QboError && e.code === "invalid_grant";
      await d.admin.from("qb_connections").update({ lock_until: null, last_error: e.message, ...(dead ? { status: "expired" } : {}) }).eq("lender", lender);
      if (dead) throw new Fail(`${lender}'s QuickBooks sign-in has expired. Reconnect it on the QuickBooks page.`, 409);
      throw e;
    }
  }
  throw new Fail("QuickBooks is busy signing in. Try again in a moment.", 503);
}
async function qbo(d: Deps, c: any, path: string, params: Record<string, string> = {}, body?: any): Promise<any> {
  const url = `${API[d.env]}/v3/company/${encodeURIComponent(c.realm_id)}/${path}?${new URLSearchParams({ ...params, minorversion: MINOR })}`;
  let tok = await accessToken(d, c.lender);
  for (let attempt = 0; ; attempt++) {
    const r = await timed(d, url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${tok}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && attempt === 0) { tok = await accessToken(d, c.lender, tok); continue; }
    const j = await r.json().catch(() => null);
    const f = (j?.Fault || j?.fault)?.Error?.[0] || (j?.Fault || j?.fault)?.error?.[0];
    if (r.ok && j && !f) return j;
    const tid = r.headers.get("intuit_tid");
    const text = f ? [f.Message || f.message, f.Detail || f.detail].filter(Boolean).join(": ") : r.status === 429 ? "QuickBooks is limiting requests. Try again in a minute" : `QuickBooks error ${r.status}`;
    // A 200 with an unreadable body is an unknown outcome, not a refusal.
    throw new QboError(text + (tid ? ` (Intuit reference ${tid})` : ""), r.ok && !f ? 502 : r.status, String(f?.code || ""));
  }
}
const lit = (s: string) => "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
const query = async (d: Deps, c: any, q: string) => (await qbo(d, c, "query", { query: q })).QueryResponse || {};

/* ---------- what to post ---------- */
const noCash = (ad: any) => !!ad.noCash || /no new money|restated/i.test(ad.note || "");
// Same rule as booksOn() in the portal: the original lender until an assignment is executed, then AEV.
const booksOn = (l: any, date: string) => l.assignment === "assigned" && l.assigned_date && date >= l.assigned_date ? "AEV" : (l.orig_lender || l.lender);
export function advanceKeys(loan: any): string[] {
  const seen: Record<string, number> = {};
  return (loan.advances || []).map((a: any) => { const k = `adv:${loan.id}:${a.date}:${a.amount}`; seen[k] = (seen[k] || 0) + 1; return `${k}:${seen[k]}`; });
}
// QuickBooks allows 21 characters. The last six come from the key, so numbers stay unique; the full loan number is in the memo.
export async function docNumber(kind: string, date: string, ref: string, key: string) {
  const tail = ref.replace(/[^A-Za-z0-9]/g, "").slice(-6);
  return `${kind === "payment" ? "P" : "A"}${date.slice(2).replace(/-/g, "")}-${tail}-${(await sha(key)).slice(0, 6)}`;
}
const cents = (v: any) => { const n = Number(v ?? 0); if (!Number.isSafeInteger(n) || n < 0) throw new Fail("Amounts must be whole cents"); return n; };

async function prepare(d: Deps, lender: string, item: any, startDate: string): Promise<Prepared> {
  const loanFor = async (id: string) => {
    const l = must(await d.admin.from("loans").select("*").eq("id", id).maybeSingle());
    if (!l) throw new Fail("Loan not found");
    const b = must(await d.admin.from("borrowers").select("name").eq("id", l.borrower_id).maybeSingle());
    return { l, name: b?.name || "" };
  };
  let kind: "payment" | "advance", key: string, loan: any, name: string, memo: string, entry: Entry, paymentId: string | null = null;
  if (item?.paymentId) {
    const p = must(await d.admin.from("payments").select("*").eq("id", String(item.paymentId)).maybeSingle());
    if (!p) throw new Fail("This payment is no longer in the portal");
    ({ l: loan, name } = await loanFor(p.loan_id));
    if (p.estimated) throw new Fail("This payment is still marked assumed. Confirm it against the bank first.");
    const s = item.split || {}, amount = cents(Number(p.amount));
    const lines: Lines = { cash: amount, interest: cents(s.interest), notes: cents(s.principal), credits: cents(s.prepaid) + cents(s.credit) };
    if (lines.interest + lines.notes + lines.credits !== amount) throw new Fail("The split does not add up to the payment. Refresh the page and try again.");
    kind = "payment"; key = `pay:${p.id}`; paymentId = p.id; entry = { date: p.date, amount, lines };
    memo = `Loan payment ${loan.ref}${p.method ? " · " + p.method : ""}${p.bank_ref ? " · ref " + p.bank_ref : ""}`;
  } else if (item?.advanceKey) {
    const loanId = String(item.loanId || "");
    ({ l: loan, name } = await loanFor(loanId));
    key = String(item.advanceKey);
    const i = advanceKeys(loan).indexOf(key), ad = loan.advances?.[i];
    if (!ad) throw new Fail("This advance is no longer in the portal");
    if (noCash(ad)) throw new Fail("This advance moved no cash, so there is nothing to post");
    const amount = cents(Number(ad.amount)), fee = i === 0 ? cents(Number(loan.fee || 0)) : 0;
    if (fee > amount) throw new Fail("The closing fee is larger than the advance");
    kind = "advance"; entry = { date: ad.date, amount, lines: { notes: amount, cash: amount - fee, fees: fee } };
    memo = `Loan advance ${loan.ref}${fee ? " · closing fee netted" : ""}`;
  } else throw new Fail("Nothing to post");
  if (!(entry.amount > 0)) throw new Fail("The amount must be more than zero");
  if (booksOn(loan, entry.date) !== lender) throw new Fail(`This belongs on ${booksOn(loan, entry.date)}'s books, not ${lender}'s`);
  if (entry.date < startDate) throw new Fail(`This is dated before ${lender}'s QuickBooks start date (${startDate})`);
  if (entry.date > today()) throw new Fail("This is dated in the future");
  return { key, kind, loan, paymentId, entry, name, memo, doc: await docNumber(kind, entry.date, loan.ref, key) };
}

type Books = { map: any; accounts: Record<string, any>; customers: Record<string, any> };
async function books(d: Deps, c: any): Promise<Books> {
  const all = must(await d.admin.from("settings").select("value").eq("key", "quickbooks").maybeSingle())?.value || {};
  const map = all[c.lender] || {};
  if (!map.ids || map.realm !== c.realm_id) throw new Fail(`Choose ${c.lender}'s QuickBooks accounts on the QuickBooks page first`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(map.startDate || "")) throw new Fail(`Set the date ${c.lender} starts posting from on the QuickBooks page first`);
  const rows = (await query(d, c, "select * from Account where Active = true maxresults 1000")).Account || [];
  return { map, accounts: Object.fromEntries(rows.map((a: any) => [String(a.Id), a])), customers: {} };
}
async function customer(d: Deps, c: any, bk: Books, name: string) {
  if (!name) return null;
  if (name in bk.customers) return bk.customers[name];
  let hit = (await query(d, c, `select Id, DisplayName from Customer where DisplayName = ${lit(name)}`)).Customer?.[0];
  if (!hit && bk.map.createCustomers) hit = (await qbo(d, c, "customer", { requestid: crypto.randomUUID() }, { DisplayName: name })).Customer;
  return bk.customers[name] = hit ? { value: String(hit.Id), name: hit.DisplayName } : null;
}
async function journal(d: Deps, c: any, bk: Books, p: Prepared) {
  const used = Object.entries(p.entry.lines).filter(([, v]) => v > 0);
  const acct: Record<string, any> = {};
  for (const [role] of used) {
    const a = acct[role] = bk.accounts[String(bk.map.ids[role] || "")];
    if (!a) throw new Fail(`Choose the ${ROLE_NAME[role]} account for ${c.lender} on the QuickBooks page`);
    if (a.Classification && a.Classification !== ROLE_CLASS[role]) throw new Fail(`"${a.Name}" can't be used for ${ROLE_NAME[role]}: it is ${a.Classification.toLowerCase()} in QuickBooks`);
  }
  const cust = await customer(d, c, bk, p.name);
  if (!cust && used.some(([r]) => acct[r].AccountType === "Accounts Receivable")) throw new Fail(`QuickBooks needs a customer named "${p.name}" for this account. Add it in QuickBooks, or turn on adding borrowers automatically.`);
  const Line = used.map(([role, v]) => ({
    DetailType: "JournalEntryLineDetail", Amount: usd(v), Description: cust ? p.memo : `${p.memo} · ${p.name}`,
    JournalEntryLineDetail: {
      PostingType: DEBITS[p.kind].includes(role) ? "Debit" : "Credit",
      AccountRef: { value: String(acct[role].Id), name: acct[role].Name },
      ...(cust ? { Entity: { Type: "Customer", EntityRef: cust } } : {}),
      ...(bk.map.ids.cls ? { ClassRef: { value: String(bk.map.ids.cls) } } : {}),
    },
  }));
  return { DocNumber: p.doc, TxnDate: p.entry.date, PrivateNote: `${p.memo} · ${p.name} · AEV loan portal ${p.key}`, Line };
}

/* ---------- posting ---------- */
async function finishPost(d: Deps, row: any, je: any, who: string) {
  must(await d.admin.from("qb_posts").update({ status: "posted", qb_id: String(je.Id), sync_token: String(je.SyncToken ?? ""), error: null, bank_status: null, posted_by: who, posted_at: new Date().toISOString() }).eq("id", row.id));
  // So the CSV and IIF exports skip it. Sandbox tests never touch loan records.
  if (row.payment_id && d.env === "production") must(await d.admin.from("payments").update({ qb_exported: today() }).eq("id", row.payment_id));
}
async function send(d: Deps, c: any, row: any, who: string) {
  try {
    const je = (await qbo(d, c, "journalentry", { requestid: row.request_id }, row.body)).JournalEntry;
    if (!je?.Id) throw new QboError("QuickBooks gave an incomplete answer", 502, "");
    await finishPost(d, row, je, who);
  } catch (e: any) {
    // Refused by QuickBooks, or stopped at sign-in before anything was sent: nothing was created.
    if (e instanceof Fail || (e instanceof QboError && !e.unknownOutcome)) {
      await d.admin.from("qb_posts").update({ status: "failed", error: e.message }).eq("id", row.id);
      throw new Fail(e.message);
    }
    await d.admin.from("qb_posts").update({ error: e.message }).eq("id", row.id);
    throw new Fail("QuickBooks did not confirm this entry, so it may or may not be there. Post it again in two minutes: the portal checks QuickBooks first and will not duplicate it.", 502);
  }
}
async function postOne(d: Deps, c: any, bk: Books, item: any, who: string): Promise<string> {
  const p = await prepare(d, c.lender, item, bk.map.startDate);
  const prior = must(await d.admin.from("qb_posts").select("*").eq("env", d.env).eq("key", p.key).maybeSingle());
  if (prior?.status === "posted") throw new Fail(`Already posted to ${prior.lender}'s QuickBooks as ${prior.doc_number}`, 409);
  if (prior?.status === "pending") {
    // Interrupted earlier. Look in QuickBooks before sending the very same entry again.
    if (prior.realm_id !== c.realm_id) throw new Fail(`An earlier attempt went to a different QuickBooks company (${prior.lender}). Check there for ${prior.doc_number} first.`, 409);
    const cut = new Date(Date.now() - STALE_MS).toISOString();
    const got = must(await d.admin.from("qb_posts").update({ error: "Checking QuickBooks" }).eq("id", prior.id).eq("status", "pending").lt("updated_at", cut).select("id"));
    if (!got?.length) throw new Fail("This entry is being posted now. Check again in two minutes.", 409);
    const found = (await query(d, c, `select * from JournalEntry where DocNumber = ${lit(prior.doc_number)}`)).JournalEntry?.[0];
    if (found) await finishPost(d, prior, found, who); else await send(d, c, prior, who);
    return p.key;
  }
  if (item.paymentId && !prior) {
    const pay = must(await d.admin.from("payments").select("qb_exported").eq("id", item.paymentId).maybeSingle());
    if (pay?.qb_exported) throw new Fail(`This payment was already exported to a QuickBooks file on ${pay.qb_exported}`);
  }
  if (p.kind === "advance") {
    // An advance is identified by its date and amount. If one was edited after posting, posting the new version would double it.
    const now = new Set(advanceKeys(p.loan));
    const posts = must(await d.admin.from("qb_posts").select("key,doc_number,status").eq("env", d.env).eq("loan_id", p.loan.id).eq("kind", "advance")) || [];
    const lost = posts.find((x: any) => ["posted", "pending"].includes(x.status) && !now.has(x.key));
    if (lost) throw new Fail(`An advance on this loan was changed after it was posted as ${lost.doc_number}. Delete that entry in QuickBooks, then use "Check QuickBooks".`, 409);
  }
  const row = {
    env: d.env, key: p.key, kind: p.kind, loan_id: p.loan.id, payment_id: p.paymentId, lender: c.lender, realm_id: c.realm_id,
    status: "pending", doc_number: p.doc, request_id: crypto.randomUUID(), entry: p.entry, body: await journal(d, c, bk, p), error: null,
    qb_id: null, sync_token: null, bank_status: null,
  };
  // The unique key (new rows) or the status check (retries) lets only one of two simultaneous clicks through.
  const res = prior
    ? await d.admin.from("qb_posts").update(row).eq("id", prior.id).eq("request_id", prior.request_id).in("status", ["failed", "removed"]).select("id")
    : await d.admin.from("qb_posts").insert(row).select("id");
  if (res.error && res.error.code !== "23505") throw new Error(res.error.message);
  if (res.error || !res.data?.length) throw new Fail("This entry is being posted now. Check again in two minutes.", 409);
  await send(d, c, { ...row, id: res.data[0].id }, who);
  return p.key;
}
// Rewrites an entry already in QuickBooks after the payment changed in the portal.
async function updateOne(d: Deps, c: any, bk: Books, item: any, who: string) {
  const p = await prepare(d, c.lender, item, bk.map.startDate);
  const row = must(await d.admin.from("qb_posts").select("*").eq("env", d.env).eq("key", p.key).maybeSingle());
  if (row?.status !== "posted") throw new Fail("This entry has not been posted yet");
  if (row.lender !== c.lender || row.realm_id !== c.realm_id) throw new Fail(`This entry is in a different QuickBooks company (${row.lender})`);
  const cur = (await qbo(d, c, `journalentry/${encodeURIComponent(row.qb_id)}`)).JournalEntry;
  if (String(cur?.SyncToken) !== row.sync_token) throw new Fail(`${row.doc_number} was changed in QuickBooks after it was posted, so the portal won't overwrite it. Correct it in QuickBooks, then choose "Mark as matching".`, 409);
  const body = { ...await journal(d, c, bk, p), DocNumber: row.doc_number, Id: row.qb_id, SyncToken: row.sync_token, sparse: false };
  const je = (await qbo(d, c, "journalentry", { requestid: crypto.randomUUID() }, body)).JournalEntry;
  if (!je?.Id) throw new QboError("QuickBooks gave an incomplete answer", 502, "");
  must(await d.admin.from("qb_posts").update({ entry: p.entry, body, sync_token: String(je.SyncToken), error: null, posted_by: who, posted_at: new Date().toISOString() }).eq("id", row.id));
}
// Someone corrected QuickBooks by hand: record that the two now agree, without touching QuickBooks.
async function ackOne(d: Deps, c: any, bk: Books, item: any) {
  const p = await prepare(d, c.lender, item, bk.map.startDate);
  const row = must(await d.admin.from("qb_posts").select("*").eq("env", d.env).eq("key", p.key).maybeSingle());
  if (row?.status !== "posted" || row.realm_id !== c.realm_id) throw new Fail("This entry has not been posted to this company");
  const cur = (await qbo(d, c, `journalentry/${encodeURIComponent(row.qb_id)}`)).JournalEntry;
  must(await d.admin.from("qb_posts").update({ entry: p.entry, sync_token: String(cur?.SyncToken ?? row.sync_token), error: null }).eq("id", row.id));
}

/* ---------- checking afterwards ---------- */
// Transaction ids in a TransactionList report, whatever the grouping.
export function reportIds(report: any): Set<string> {
  const ids = new Set<string>();
  const walk = (rows: any[]) => { for (const r of rows || []) { for (const x of r.ColData || []) if (x.id && /journal/i.test(x.value || "")) ids.add(String(x.id)); walk(r.Rows?.Row); } };
  walk(report?.Rows?.Row);
  return ids;
}
async function check(d: Deps, c: any) {
  const rows = must(await d.admin.from("qb_posts").select("*").eq("env", d.env).eq("lender", c.lender).eq("realm_id", c.realm_id).eq("status", "posted")) || [];
  if (!rows.length) return { checked: 0, removed: 0, matched: 0 };
  const live = new Set<string>();
  for (let i = 0; i < rows.length; i += 100) {
    const ids = rows.slice(i, i + 100).map((r: any) => lit(String(r.qb_id))).join(",");
    for (const je of (await query(d, c, `select Id from JournalEntry where Id in (${ids}) maxresults 1000`)).JournalEntry || []) live.add(String(je.Id));
  }
  let removed = 0; const gone = new Set<string>();
  for (const r of rows.filter((x: any) => !live.has(String(x.qb_id)))) {
    // Marking an entry removed allows it to be posted again, so ask for each one by id first.
    try {
      const je = (await qbo(d, c, `journalentry/${encodeURIComponent(r.qb_id)}`)).JournalEntry;
      if (je?.status !== "Deleted") continue;
    } catch (e: any) { if (!(e instanceof QboError && e.code === "610")) throw e; }
    must(await d.admin.from("qb_posts").update({ status: "removed", bank_status: null, error: "Deleted in QuickBooks" }).eq("id", r.id));
    if (r.payment_id && d.env === "production") must(await d.admin.from("payments").update({ qb_exported: null }).eq("id", r.payment_id));
    gone.add(String(r.qb_id)); removed++;
  }
  const kept = rows.filter((r: any) => !gone.has(String(r.qb_id)));
  let matched = 0, warning: string | undefined;
  if (kept.length) try {
    const dates = kept.map((r: any) => r.body?.TxnDate || r.entry.date).sort();
    const list = async (cleared: string) => reportIds(await qbo(d, c, "reports/TransactionList", { start_date: dates[0], end_date: dates[dates.length - 1], cleared, columns: "tx_date,txn_type,doc_num" }));
    const [rec, clr] = [await list("Reconciled"), await list("Cleared")];
    for (const r of kept) {
      const s = rec.has(String(r.qb_id)) ? "reconciled" : clr.has(String(r.qb_id)) ? "cleared" : null;
      if (s) matched++;
      must(await d.admin.from("qb_posts").update({ bank_status: s, checked_at: new Date().toISOString() }).eq("id", r.id));
    }
  } catch (e: any) { warning = "Entries were checked, but the bank status could not be read: " + e.message; }
  return { checked: rows.length, removed, matched, warning };
}

/* ---------- requests ---------- */
async function route(body: any, d: Deps): Promise<any> {
  if (!d.userId) throw new Fail("Not signed in", 401);
  const me = must(await d.admin.from("staff").select("role,email").eq("user_id", d.userId).maybeSingle());
  if (!me || !["admin", "manager", "editor", "accountant"].includes(me.role)) throw new Fail("Your role can't use the QuickBooks link", 403);
  const action = String(body?.action || ""), ready = !!(d.clientId && d.clientSecret);
  if (action === "status") {
    const rows = must(await d.admin.from("qb_connections").select("lender,env,realm_id,company_name,status,refresh_expires,last_error,connected_by,connected_at").eq("env", d.env)) || [];
    return { ready, env: d.env, canConnect: ["admin", "accountant"].includes(me.role), redirectUri: d.redirectUri, connections: rows };
  }
  if (!ready) throw new Fail("The Intuit app keys have not been added yet", 409);

  if (action === "finish") {
    const hash = await sha(String(body.state || ""));
    const st = must(await d.admin.from("qb_auth_states").delete().eq("state_hash", hash).select("*"))?.[0];   // one use only
    if (!st || st.user_id !== d.userId || Date.parse(st.expires_at) < Date.now()) throw new Fail("This QuickBooks sign-in has expired. Click Connect again.");
    const realm = String(body.realmId || "");
    if (!/^\d+$/.test(realm) || !body.code) throw new Fail("QuickBooks did not say which company to connect");
    const other = must(await d.admin.from("qb_connections").select("lender,realm_id").eq("env", d.env).eq("realm_id", realm).maybeSingle());
    if (other && other.lender !== st.lender) throw new Fail(`That QuickBooks company is already connected as ${other.lender}. Sign in to ${st.lender}'s company instead.`, 409);
    const t = await tokenCall(d, { grant_type: "authorization_code", code: String(body.code), redirect_uri: d.redirectUri });
    must(await d.admin.from("qb_connections").upsert({ lender: st.lender, env: d.env, realm_id: realm, company_name: null, connected_by: me.email, connected_at: new Date().toISOString(), ...await tokenRow(d, st.lender, t) }));
    let company: string | null = null;
    try { company = (await qbo(d, { lender: st.lender, realm_id: realm }, `companyinfo/${realm}`)).CompanyInfo?.CompanyName || null; } catch (_) { /* the name is only a label */ }
    if (company) must(await d.admin.from("qb_connections").update({ company_name: company }).eq("lender", st.lender));
    return { lender: st.lender, company };
  }

  const lender = String(body?.lender || "");
  if (!["AEV", "AHE"].includes(lender)) throw new Fail("Choose AEV or AHE");
  if (action === "connect" || action === "disconnect") {
    if (!["admin", "accountant"].includes(me.role)) throw new Fail("Only administrators and the accountant can connect QuickBooks", 403);
    if (action === "connect") {
      const state = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
      await d.admin.from("qb_auth_states").delete().lt("expires_at", new Date().toISOString());
      must(await d.admin.from("qb_auth_states").insert({ state_hash: await sha(state), user_id: d.userId, lender, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() }));
      return { url: `${AUTH_URL}?${new URLSearchParams({ client_id: d.clientId, response_type: "code", scope: "com.intuit.quickbooks.accounting", redirect_uri: d.redirectUri, state })}` };
    }
    const c = must(await d.admin.from("qb_connections").select("*").eq("lender", lender).maybeSingle());
    if (!c) return { ok: true };
    let revoked = false;
    try {
      const r = await timed(d, REVOKE_URL, { method: "POST", headers: { Authorization: "Basic " + btoa(`${d.clientId}:${d.clientSecret}`), Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ token: await open(d, lender, c.refresh_enc) }) });
      revoked = r.ok;
    } catch (_) { /* reported below */ }
    must(await d.admin.from("qb_connections").delete().eq("lender", lender));
    return { ok: true, warning: revoked ? undefined : "The portal deleted its access, but Intuit did not confirm. Also remove the app inside QuickBooks under Apps." };
  }

  const c = await connection(d, lender);
  if (action === "accounts") {
    const accounts = ((await query(d, c, "select * from Account where Active = true maxresults 1000")).Account || [])
      .map((a: any) => ({ id: String(a.Id), name: a.FullyQualifiedName || a.Name, type: a.AccountType, cls: a.Classification }));
    let classes: any[] = [];
    try { classes = ((await query(d, c, "select * from Class where Active = true maxresults 1000")).Class || []).map((x: any) => ({ id: String(x.Id), name: x.FullyQualifiedName || x.Name })); } catch (_) { /* class tracking is off */ }
    return { accounts, classes };
  }
  if (action === "check") return await check(d, c);
  if (["post", "update", "ack"].includes(action)) {
    const items: any[] = Array.isArray(body.items) ? body.items : [];
    if (!items.length || items.length > 25) throw new Fail("Send between 1 and 25 entries at a time");
    const bk = await books(d, c), results: any[] = [];
    for (const it of items) {   // one at a time, so one refusal never hides another entry's result
      const ref = it?.paymentId || it?.advanceKey;
      try {
        if (action === "post") await postOne(d, c, bk, it, me.email);
        else if (action === "update") await updateOne(d, c, bk, it, me.email);
        else await ackOne(d, c, bk, it);
        results.push({ ref, ok: true });
      } catch (e: any) {
        if (!(e instanceof Fail || e instanceof QboError)) console.error(e);
        results.push({ ref, ok: false, error: e instanceof Fail || e instanceof QboError ? e.message : "Something went wrong. Check this entry before posting it again." });
      }
    }
    return { results };
  }
  throw new Fail("Unknown request");
}
export async function handle(body: any, d: Deps): Promise<Out> {
  try { return { status: 200, body: await route(body, d) }; }
  catch (e: any) {
    if (e instanceof Fail) return { status: e.status, body: { error: e.message } };
    if (e instanceof QboError) return { status: 502, body: { error: e.message } };
    console.error(e);
    return { status: 500, body: { error: "Something went wrong with the QuickBooks link" } };
  }
}
