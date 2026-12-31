// Run: node --experimental-strip-types --test tests/quickbooks.test.mjs   (Node 22+; no packages, no network)
// Exercises the QuickBooks edge function against an in-memory database and a stand-in for Intuit.
import test from "node:test";
import assert from "node:assert/strict";
import { handle, seal, docNumber, reportIds, advanceKeys } from "../supabase/functions/quickbooks/handler.ts";

const UNIQUE = { qb_posts: (r) => r.env + "|" + r.key, qb_connections: (r) => r.lender };
function fakeDb(t) {
  let id = 0;
  return { t, from(name) {
    const rows = (t[name] ||= []), f = []; let op = "select", val, single = false;
    const q = {
      select() { return q; }, insert(v) { op = "insert"; val = v; return q; }, update(v) { op = "update"; val = v; return q; },
      upsert(v) { op = "upsert"; val = v; return q; }, delete() { op = "delete"; return q; },
      eq(k, v) { f.push((r) => r[k] === v); return q; }, in(k, v) { f.push((r) => v.includes(r[k])); return q; }, lt(k, v) { f.push((r) => r[k] < v); return q; },
      or(s) { const cut = s.split("lock_until.lt.")[1]; f.push((r) => r.lock_until == null || r.lock_until < cut); return q; },
      maybeSingle() { single = true; return q; },
      then(ok, no) { return Promise.resolve().then(() => {
        const hit = rows.filter((r) => f.every((x) => x(r))), now = new Date().toISOString(); let data = hit;
        if (op === "insert") { const k = UNIQUE[name]; if (k && rows.some((r) => k(r) === k(val))) return { data: null, error: { code: "23505", message: "dup" } }; const r = { id: ++id, updated_at: now, ...val }; rows.push(r); data = [r]; }
        if (op === "upsert") { const k = UNIQUE[name], i = rows.findIndex((r) => k(r) === k(val)); i < 0 ? rows.push({ ...val }) : Object.assign(rows[i], val); }
        if (op === "update") hit.forEach((r) => Object.assign(r, { updated_at: now }, val));
        if (op === "delete") t[name] = rows.filter((r) => !hit.includes(r));
        return { data: structuredClone(single ? data[0] ?? null : data), error: null };
      }).then(ok, no); },
    }; return q;
  } };
}
function fakeIntuit() {
  const s = { je: new Map(), seen: new Map(), calls: [], refreshes: 0, valid: new Set(["tok0"]), refresh: "ref0", mode: null, n: 100, customers: [], cleared: [], reconciled: [] };
  const res = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { intuit_tid: "tid1" } });
  s.fetch = async (url, init) => {
    const u = new URL(url); s.calls.push({ url, init });
    if (u.href.includes("tokens/bearer")) {
      const b = new URLSearchParams(init.body);
      if (b.get("grant_type") === "refresh_token") { if (b.get("refresh_token") !== s.refresh) return res({ error: "invalid_grant" }, 400); s.refreshes++; await new Promise((r) => setTimeout(r, 30)); }
      const k = "tok" + s.valid.size; s.valid.add(k); s.refresh = "ref" + k; return res({ access_token: k, refresh_token: s.refresh, expires_in: 3600, x_refresh_token_expires_in: 8640000 });
    }
    if (u.href.includes("tokens/revoke")) return res({});
    if (!s.valid.has(init.headers.Authorization.slice(7))) return res({ fault: { error: [{ message: "AuthenticationFailed", code: "3200" }] } }, 401);
    const path = u.pathname.split("/").slice(4).join("/"), qs = u.searchParams.get("query") || "";
    assert.equal(u.searchParams.get("minorversion"), "75");
    if (path === "query") {
      if (qs.includes("from Account")) return res({ QueryResponse: { Account: s.accounts || ACCOUNTS } });
      if (qs.includes("from Customer")) return res({ QueryResponse: { Customer: s.customers.filter((c) => qs.includes(`'${c.DisplayName.replace(/'/g, "\\'")}'`)) } });
      if (qs.includes("from JournalEntry")) { s.jeQuery = qs; const all = [...s.je.values()]; return res({ QueryResponse: { JournalEntry: qs.includes("DocNumber") ? all.filter((j) => qs.includes(`'${j.DocNumber}'`)) : all.filter((j) => qs.includes(`'${j.Id}'`)) } }); }
      return res({ QueryResponse: {} });
    }
    if (path === "customer") { const c = { Id: "9", ...JSON.parse(init.body) }; s.customers.push(c); return res({ Customer: c }); }
    if (path.startsWith("companyinfo")) return res({ CompanyInfo: { CompanyName: "Test Co" } });
    if (path === "reports/TransactionList") { const ids = s[u.searchParams.get("cleared").toLowerCase()]; return res({ Rows: { Row: [{ Rows: { Row: ids.map((i) => ({ ColData: [{ value: "2026-12-02" }, { value: "Journal Entry", id: i }] })) } }] } }); }
    if (path === "journalentry") {
      if (s.mode === "refuse") return res({ Fault: { Error: [{ Message: "Closed", Detail: "Period is closed", code: "6210" }] } }, 400);
      if (s.mode === "down") return res({}, 503);
      const rid = u.searchParams.get("requestid"); assert.ok(rid.length <= 50);
      if (!s.seen.has(rid)) {
        const b = JSON.parse(init.body), sum = (t) => b.Line.filter((l) => l.JournalEntryLineDetail.PostingType === t).reduce((a, l) => a + Math.round(l.Amount * 100), 0);
        assert.equal(sum("Debit"), sum("Credit")); assert.ok(b.DocNumber.length <= 21);
        const j = b.Id ? { ...b, SyncToken: String(+b.SyncToken + 1) } : { ...b, Id: String(++s.n), SyncToken: "0" }; s.je.set(j.Id, j); s.seen.set(rid, j);
      }
      if (s.mode === "lost") throw new Error("socket closed");
      return res({ JournalEntry: s.seen.get(rid) });
    }
    if (path.startsWith("journalentry/")) { const j = s.je.get(path.split("/")[1]); return j ? res({ JournalEntry: j }) : res({ Fault: { Error: [{ Message: "Object Not Found", code: "610" }] } }, 400); }
    throw new Error("unexpected " + url);
  };
  return s;
}
const ACCOUNTS = [["1", "Bank", "Asset"], ["2", "Other Current Asset", "Asset"], ["3", "Income", "Revenue"], ["4", "Other Current Liability", "Liability"], ["5", "Income", "Revenue"]].map(([Id, AccountType, Classification]) => ({ Id, Name: "A" + Id, AccountType, Classification }));
const ids = { cash: "1", notes: "2", interest: "3", credits: "4", fees: "5" };
async function setup(role = "accountant") {
  const q = fakeIntuit(), k = { clientSecret: "shh" };
  const conn = async (lender, realm_id) => ({ lender, env: "production", realm_id, status: "connected", access_enc: await seal(k, lender, "tok0"), refresh_enc: await seal(k, lender, "ref0"), access_expires: new Date(Date.now() + 36e5).toISOString(), lock_until: null });
  const db = fakeDb({
    staff: [{ user_id: "u1", role, email: "cas@example.com" }],
    borrowers: [{ id: "B1", name: "O'Brien Books" }],
    loans: [{ id: "L1", ref: "AHE-2026-TEST-100", borrower_id: "B1", lender: "AHE", orig_lender: "AHE", assignment: "pending", assigned_date: null, fee: 50000, advances: [{ date: "2026-11-05", amount: 5000000 }, { date: "2026-11-17", amount: 100, note: "restated, no new money" }] }],
    payments: [{ id: "P1", loan_id: "L1", date: "2026-12-02", amount: 50000, method: "ACH", estimated: false }],
    settings: [{ key: "quickbooks", value: { AHE: { ids: { ...ids }, realm: "111", startDate: "2026-11-01" }, AEV: { ids: { ...ids }, realm: "222", startDate: "2026-11-01" } } }],
    qb_connections: [await conn("AHE", "111"), await conn("AEV", "222")], qb_posts: [], qb_auth_states: [],
  });
  const d = { admin: db, userId: "u1", clientId: "cid", clientSecret: "shh", env: "production", redirectUri: "https://x/quickbooks-callback.html", fetch: q.fetch };
  const pay = { paymentId: "P1", split: { interest: 40000, prepaid: 0, principal: 10000, credit: 0 } };
  const run = (action, x = {}) => handle({ action, lender: "AHE", ...x }, d);
  const post = async (it = pay, x = {}) => (await run("post", { items: [it], ...x })).body.results[0];
  const age = () => db.t.qb_posts.forEach((r) => r.updated_at = "2020-01-01T00:00:00.000Z");
  return { q, db, d, pay, run, post, age };
}

test("posts a balanced payment once, however often it is sent", async () => {
  const { q, db, post } = await setup();
  assert.deepEqual(await post(), { ref: "P1", ok: true });
  const j = [...q.je.values()][0];
  assert.deepEqual(j.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]), [["Debit", "1", 500], ["Credit", "3", 400], ["Credit", "2", 100]]);
  assert.ok(db.t.payments[0].qb_exported);
  assert.match((await post()).error, /Already posted/);
  assert.equal(q.je.size, 1);
});
test("two simultaneous clicks create one entry", async () => {
  const { q, post } = await setup();
  const r = await Promise.all([post(), post(), post()]);
  assert.equal(r.filter((x) => x.ok).length, 1); assert.equal(q.je.size, 1);
});
test("lost answer: retry adopts the entry already in QuickBooks", async () => {
  const { q, db, post, age } = await setup();
  q.mode = "lost"; assert.match((await post()).error, /did not confirm/); assert.equal(q.je.size, 1);
  q.mode = null; assert.match((await post()).error, /being posted now/);
  age(); assert.ok((await post()).ok); assert.equal(q.je.size, 1); assert.equal(db.t.qb_posts[0].status, "posted");
});
test("server fault before saving: retry sends it once", async () => {
  const { q, post, age } = await setup();
  q.mode = "down"; await post(); q.mode = null; age(); assert.ok((await post()).ok); assert.equal(q.je.size, 1);
});
test("a refusal is shown and can be retried", async () => {
  const { q, db, post } = await setup();
  q.mode = "refuse"; assert.match((await post()).error, /Period is closed/); assert.equal(db.t.qb_posts[0].status, "failed"); assert.equal(db.t.payments[0].qb_exported, undefined);
  q.mode = null; assert.ok((await post()).ok);
});
test("refuses wrong splits, wrong books, assumed, early, exported and unmapped items", async () => {
  const { q, db, post, pay } = await setup();
  assert.match((await post({ ...pay, split: { interest: 1 } })).error, /does not add up/);
  assert.match((await post({ ...pay, split: { interest: 60000, principal: -10000 } })).error, /whole cents/);
  assert.match((await post(pay, { lender: "AEV" })).error, /AHE's books/);
  const p = db.t.payments[0];
  p.estimated = true; assert.match((await post()).error, /assumed/); p.estimated = false;
  p.date = "2026-10-01"; assert.match((await post()).error, /start date/); p.date = "2026-12-02";
  p.qb_exported = "2026-12-05"; assert.match((await post()).error, /already exported/); p.qb_exported = null;
  db.t.settings[0].value.AHE.ids.interest = "4"; assert.match((await post()).error, /can't be used/);
  assert.equal(q.je.size, 0);
});
test("after an executed assignment the payment belongs to AEV's company", async () => {
  const { q, db, post, pay } = await setup();
  Object.assign(db.t.loans[0], { assignment: "assigned", assigned_date: "2026-12-01", lender: "AEV" });
  assert.match((await post()).error, /AEV's books/); assert.ok((await post(pay, { lender: "AEV" })).ok);
  assert.ok(q.calls.at(-1).url.includes("/222/"));
});
test("account choices from another company are not used", async () => {
  const { db, run, pay } = await setup();
  db.t.qb_connections[0].realm_id = "333"; const r = await run("post", { items: [pay] }); assert.equal(r.status, 400); assert.match(r.body.error, /Choose AHE/);
});
test("advances: fee netted, no-cash refused, edited advance not posted twice", async () => {
  const { q, db, post } = await setup(), L = db.t.loans[0], [a, b] = advanceKeys(L);
  assert.ok((await post({ advanceKey: a, loanId: "L1" })).ok);
  assert.deepEqual([...q.je.values()][0].Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.Amount]), [["Debit", 50000], ["Credit", 49500], ["Credit", 500]]);
  assert.match((await post({ advanceKey: b, loanId: "L1" })).error, /no cash/);
  L.advances[0].date = "2026-11-06";
  assert.match((await post({ advanceKey: advanceKeys(L)[0], loanId: "L1" })).error, /changed after it was posted/); assert.equal(q.je.size, 1);
});
test("customers: matched with an apostrophe, created only if allowed, required for receivable accounts", async () => {
  const { q, db, post } = await setup();
  q.accounts = ACCOUNTS.map((a) => a.Id === "2" ? { ...a, AccountType: "Accounts Receivable" } : a);
  assert.match((await post()).error, /needs a customer/); assert.equal(q.customers.length, 0);
  db.t.settings[0].value.AHE.createCustomers = true; assert.ok((await post()).ok);
  assert.equal([...q.je.values()][0].Line[0].JournalEntryLineDetail.Entity.EntityRef.value, "9"); assert.equal(q.customers.length, 1);
});
test("update rewrites the entry, but never over a change made in QuickBooks", async () => {
  const { q, db, post, run, pay } = await setup(); await post();
  const j = () => [...q.je.values()][0], it = { ...pay, split: { interest: 50000 } };
  assert.ok((await run("update", { items: [it] })).body.results[0].ok); assert.equal(j().Line.length, 2); assert.equal(q.je.size, 1);
  j().SyncToken = "7"; assert.match((await run("update", { items: [pay] })).body.results[0].error, /won't overwrite/);
  assert.ok((await run("ack", { items: [pay] })).body.results[0].ok); assert.equal(db.t.qb_posts[0].entry.lines.interest, 40000); assert.equal(j().Line.length, 2);
});
test("check: deleted entries can be posted again, bank status is recorded", async () => {
  const { q, db, post, run } = await setup(); await post();
  const id = db.t.qb_posts[0].qb_id; q.cleared = [id];
  assert.equal((await run("check")).body.matched, 1); assert.equal(db.t.qb_posts[0].bank_status, "cleared");
  q.reconciled = [id]; await run("check"); assert.equal(db.t.qb_posts[0].bank_status, "reconciled");
  q.je.clear(); assert.equal((await run("check")).body.removed, 1); assert.equal(db.t.payments[0].qb_exported, null);
  assert.ok((await post()).ok); assert.equal(q.je.size, 1);
});
test("expired access: parallel requests refresh once; a dead sign-in asks to reconnect", async () => {
  const { q, db, run } = await setup(); q.valid.delete("tok0"); q.valid.add("x");
  const r = await Promise.all([run("accounts"), run("accounts")]); assert.ok(r.every((x) => x.status === 200)); assert.equal(q.refreshes, 1);
  q.valid.clear(); q.refresh = "gone"; const e = await run("accounts"); assert.equal(e.status, 409); assert.match(e.body.error, /Reconnect/); assert.equal(db.t.qb_connections[0].status, "expired");
});
test("connect: one use, same person, right company; tokens stored sealed", async () => {
  const { db, d, run } = await setup("admin"); db.t.qb_connections = [db.t.qb_connections[1]];
  const start = async () => new URL((await run("connect")).body.url).searchParams.get("state");
  let state = await start();
  assert.equal((await handle({ action: "finish", state, code: "c", realmId: "222" }, d)).status, 409);
  state = await start();
  const ok = await handle({ action: "finish", state, code: "c", realmId: "111" }, d); assert.deepEqual(ok.body, { lender: "AHE", company: "Test Co" });
  assert.ok(!JSON.stringify(db.t.qb_connections).includes("reftok"));
  assert.equal((await handle({ action: "finish", state, code: "c", realmId: "111" }, d)).status, 400);
  state = await start(); db.t.staff.push({ user_id: "u2", role: "admin", email: "b" });
  assert.equal((await handle({ action: "finish", state, code: "c", realmId: "111" }, { ...d, userId: "u2" })).status, 400);
  assert.equal((await run("disconnect")).body.warning, undefined); assert.equal(db.t.qb_connections.length, 1);
});
test("roles: viewers, collections and strangers get nothing; editors can't connect; status shows no tokens", async () => {
  for (const r of ["viewer", "collections", "bdo"]) assert.equal((await (await setup(r)).run("status")).status, 403);
  const s = await setup("editor"); assert.equal((await s.run("connect")).status, 403); assert.equal((await s.run("disconnect")).status, 403);
  assert.equal((await handle({ action: "status" }, { ...s.d, userId: "nobody" })).status, 403);
  assert.equal((await handle({ action: "status" }, { ...s.d, userId: undefined })).status, 401);
});
test("sandbox never touches loan records", async () => {
  const { db, d, pay } = await setup(); db.t.qb_connections[0].env = "sandbox";
  const r = await handle({ action: "post", lender: "AHE", items: [pay] }, { ...d, env: "sandbox" });
  assert.ok(r.body.results[0].ok); assert.equal(db.t.payments[0].qb_exported, undefined); assert.equal(db.t.qb_posts[0].env, "sandbox");
});
test("document numbers fit QuickBooks' 21 characters and differ per item", async () => {
  const a = await docNumber("payment", "2026-12-02", "AHE-2025-SAMPLE-LOAN", "pay:1"), b = await docNumber("payment", "2026-12-02", "AHE-2025-SAMPLE-LOAN", "pay:2");
  assert.ok(a.length <= 21 && a !== b); assert.equal(reportIds({}).size, 0);
});
