"use strict";
/* QuickBooks Online link: connect each lender's company, choose its accounts, and post payments and advances
   as journal entries from the Reconciliation page. All QuickBooks calls go through the "quickbooks" edge function;
   the browser never holds a QuickBooks token. Database: supabase/017_quickbooks_link.sql. */

const QBL = { status:null, error:'', posts:[], lists:{}, at:0, loading:false, busy:false, note:'' };
const QB_ROLES = [['cash','Bank account payments are deposited to',['Asset']],['notes','Notes receivable (loan principal)',['Asset']],['interest','Interest income',['Revenue']],['credits','Borrower credits / unapplied payments (liability)',['Liability']],['fees','Loan fee income',['Revenue']]];
const qbConn = lid => QBL.status && QBL.status.connections.find(c => c.lender===lid);
const qbLive = lid => { const c = qbConn(lid); return !!c && c.status==='connected'; };
const qbMap = lid => (DB.quickbooks||{})[lid] || {};
// Account choices belong to one QuickBooks company. Connecting a different company means choosing again.
const qbIds = lid => { const m = qbMap(lid), c = qbConn(lid); return c && m.realm===c.realm_id ? (m.ids||{}) : {}; };
const qbMapped = lid => QB_ROLES.every(([k]) => qbIds(lid)[k]) && !!qbMap(lid).startDate;
const qbOnPage = () => /^#\/(quickbooks|recon)/.test(location.hash) || (isAcct() && /^(#\/)?$/.test(location.hash));

async function qbCall(action, extra){
  const { data, error } = await sb.functions.invoke('quickbooks', { body:{ action, ...extra } });
  if (error){ let m = error.message; try { m = (await error.context.json()).error || m; } catch(_){} throw new Error(m); }
  return data;
}
async function qbLoad(force){
  if (!CLOUD || !canPay() || QBL.loading || (!force && Date.now() - QBL.at < 60000)) return;
  QBL.loading = true;
  try {
    QBL.status = await qbCall('status');
    const { data, error } = await sb.from('qb_posts').select('id,key,kind,loan_id,payment_id,lender,realm_id,status,doc_number,entry,qb_id,bank_status,error').eq('env', QBL.status.env);
    if (error) throw error;
    QBL.posts = data; QBL.error = '';
    if (/^#\/quickbooks/.test(location.hash)) for (const c of QBL.status.connections) if (c.status==='connected' && (force || !QBL.lists[c.lender] || QBL.lists[c.lender].error)){
      try { QBL.lists[c.lender] = await qbCall('accounts', { lender:c.lender }); } catch(e){ QBL.lists[c.lender] = { error:e.message }; }
    }
  } catch(e){ QBL.status = null; QBL.error = e.message || String(e); }
  QBL.at = Date.now(); QBL.loading = false;
  if (qbOnPage()) render();
}
async function qbRun(fn){   // one QuickBooks action at a time, with the outcome shown on the page
  if (QBL.busy) return; QBL.busy = true; QBL.note = ''; render();
  try { QBL.note = await fn() || ''; } catch(e){ QBL.note = e.message || String(e); }
  QBL.busy = false; await qbLoad(true); if (qbOnPage()) render();
}

/* ---------- QuickBooks page ---------- */
function vQuickBooks(){
  setTimeout(async () => { await qbFinish(); qbLoad(['AEV','AHE'].some(l => qbLive(l) && !QBL.lists[l])); });
  const S = QBL.status;
  return `<h2>QuickBooks</h2>
  ${QBL.note ? `<div class="banner" role="status">${esc(QBL.note)}</div>` : ''}
  ${S && S.env==='sandbox' ? '<div class="banner"><b>Test mode.</b> Connected to Intuit\'s practice companies. Nothing here reaches the real books.</div>' : ''}
  ${!CLOUD ? '<div class="card"><p>The direct QuickBooks link works in the hosted portal only.</p></div>' : !canPay() ? '' : QBL.error ? `<div class="card"><h3>Direct link</h3><p class="small">The QuickBooks link is not turned on yet, or could not be reached (${esc(QBL.error)}). File exports still work.</p></div>`
    : !S ? '<div class="card"><p class="muted">Checking the QuickBooks connection…</p></div>'
    : !S.ready ? qbSetupCard(S) : `<div class="grid g2">${['AEV','AHE'].map(qbConnCard).join('')}</div>`}
  <div class="card"><h3>Accounts</h3><p class="small muted">${S && S.connections.length ? 'Connected companies pick from their own chart of accounts. For the others, type' : 'Type'} the account names exactly as they appear in QuickBooks; file exports use them.</p>
    <div class="grid g2">${['AEV','AHE'].map(lid => `<div><h4>${lid} books</h4>${qbLive(lid) ? qbPickForm(lid) : qbNameForm(lid)}</div>`).join('')}</div></div>
  <div class="card"><h3>How it works</h3><ol class="small">
    <li>Open <a href="#/recon">Reconciliation</a>, pick the month, match payments to the bank statement and tick Cleared.</li>
    <li>For a connected company, review the entries under "Post to QuickBooks" and click Post. Nothing is sent until someone clicks. For a company that isn't connected, download the export file instead (QuickBooks Online: Settings ⚙ › Import data › Journal entries; Desktop: File › Utilities › Import › IIF Files).</li>
    <li>Each payment becomes one journal entry: debit the bank, credit interest income and notes receivable as the payment was applied, and credit prepaid interest or overpayments to the borrower credits account. Move prepaid interest to income when that month is earned. Advances debit notes receivable and credit the bank, with any netted closing fee to fee income.</li>
    <li>An entry can only be posted once. If a payment is corrected in the portal afterwards, Reconciliation shows it as changed and offers to update QuickBooks.</li></ol></div>`;
}
function qbNameForm(lid){
  const can = canPay(), f = (k, label) => `<label>${label}<input value="${esc(QB(lid)[k])}" ${can?'':'disabled'} onchange="setQB('${lid}','${k}',this.value)"></label>`;
  return `<form class="f" style="grid-template-columns:1fr" onsubmit="return false">${QB_ROLES.map(([k,label]) => f(k,label)).join('')}${f('cls','Class (optional)')}</form>`;
}
function qbPickForm(lid){
  const L = QBL.lists[lid], ids = qbIds(lid), m = qbMap(lid);
  if (!L) return '<p class="muted small">Loading accounts from QuickBooks…</p>';
  if (L.error) return `<p class="small">Could not read the accounts: ${esc(L.error)}</p>`;
  const opts = (rows, sel) => `<option value="">Choose…</option>${rows.map(a => `<option value="${esc(a.id)}" ${a.id===ids[sel]?'selected':''}>${esc(a.name)}${a.type?` (${esc(a.type)})`:''}</option>`).join('')}`;
  return `<form class="f" style="grid-template-columns:1fr" onsubmit="return false">
    ${QB_ROLES.map(([k,label,cls]) => `<label>${label}<select onchange="qbPick('${lid}','${k}',this.value)">${opts(L.accounts.filter(a => cls.includes(a.cls)), k)}</select></label>`).join('')}
    ${L.classes.length ? `<label>Class (optional)<select onchange="qbPick('${lid}','cls',this.value)">${opts(L.classes,'cls')}</select></label>` : ''}
    <label>Post entries dated on or after<input type="date" value="${esc(m.startDate||'')}" onchange="qbSet('${lid}','startDate',this.value)"></label>
    <span class="small muted">Pick the first day not already entered in QuickBooks by hand. Older payments are never posted.</span>
    <label class="small"><span><input type="checkbox" style="width:auto" ${m.createCustomers?'checked':''} onchange="qbSet('${lid}','createCustomers',this.checked)"> Add borrowers to QuickBooks as customers if they aren't there</span></label></form>
    ${qbMapped(lid) ? '<div class="flag done">Ready to post.</div>' : '<div class="flag">Choose all five accounts and the start date to begin posting.</div>'}`;
}
function qbSet(lid, k, v){ if (!canPay()) return; DB.quickbooks = DB.quickbooks || {}; DB.quickbooks[lid] = Object.assign({}, DB.quickbooks[lid], { [k]:v }); save(); render(); }
function qbPick(lid, k, id){
  if (!canPay()) return;
  const L = QBL.lists[lid], hit = (k==='cls' ? L.classes : L.accounts).find(a => a.id===id), m = Object.assign({}, qbMap(lid));
  m.ids = Object.assign({}, qbIds(lid), { [k]:id }); m.realm = qbConn(lid).realm_id; m[k] = hit ? hit.name : '';
  DB.quickbooks = Object.assign({}, DB.quickbooks, { [lid]:m }); save(); render();
}
function qbConnCard(lid){
  const c = qbConn(lid), S = QBL.status, dis = QBL.busy ? 'disabled' : '';
  const btn = t => S.canConnect ? `<button class="btn pri" ${dis} onclick="qbConnect('${lid}')">${t}</button>` : '<p class="small muted">An administrator or the accountant can connect it.</p>';
  if (!c) return `<div class="card"><h3>${lid} company</h3><p>${pill('Not connected','p-mute')}</p><p class="small">Sign in with a QuickBooks login that is an administrator of ${lid}'s own company.</p>${btn(`Connect ${lid}'s QuickBooks`)}</div>`;
  return `<div class="card"><h3>${lid} company</h3><p>${c.status==='connected' ? pill('Connected','p-ok') : pill('Sign-in expired','p-bad')} <b>${esc(c.company_name || 'Company '+c.realm_id)}</b></p>
    <p class="small muted">Connected by ${esc(c.connected_by||'')} on ${fmtD(c.connected_at.slice(0,10))}.${c.refresh_expires ? ` Stays signed in until ${fmtD(c.refresh_expires.slice(0,10))}, and renews with use.` : ''}</p>
    ${c.last_error && c.status!=='connected' ? `<p class="small">${esc(c.last_error)}</p>` : ''}
    <div class="row">${c.status==='connected' ? '' : btn('Reconnect')}${S.canConnect ? `<button class="btn" ${dis} onclick="qbDisconnect('${lid}')">Disconnect</button>` : ''}</div></div>`;
}
function qbSetupCard(S){
  const base = S.redirectUri.replace(/[^/]*$/, '');
  return `<div class="card"><h3>Finish setting up the direct link</h3><p class="small">QuickBooks requires AEV to register its own free Intuit app before any company can be connected.</p><ol class="small">
    <li>Sign in at developer.intuit.com with an AEV-owned login, create a workspace and add an app for QuickBooks Online (Accounting).</li>
    <li>Under Settings › Redirect URLs, add <code>${esc(S.redirectUri)}</code>.</li>
    <li>In the app details, use <code>${esc(S.redirectUri)}</code> for the launch, connect/reconnect and disconnect links, and <code>${esc(base)}integration-terms.html</code> for both the terms and privacy links. Complete Intuit's compliance questionnaire to unlock production keys.</li>
    <li>In Supabase › Edge Functions › Secrets, add <code>INTUIT_CLIENT_ID</code> and <code>INTUIT_CLIENT_SECRET</code>. To practice first, use the app's development keys with <code>INTUIT_ENV</code> set to <code>sandbox</code>.</li></ol></div>`;
}
function qbConnect(lid){ qbRun(async () => { const { url } = await qbCall('connect', { lender:lid }); location.assign(url); return 'Opening QuickBooks…'; }); }
function qbDisconnect(lid){
  if (!confirm(`Disconnect ${lid}'s QuickBooks? Entries already posted stay in QuickBooks. To post again, a QuickBooks administrator has to reconnect it.`)) return;
  qbRun(async () => { const r = await qbCall('disconnect', { lender:lid }); delete QBL.lists[lid]; return r.warning || `${lid}'s QuickBooks is disconnected.`; });
}
async function qbFinish(){
  const raw = sessionStorage.getItem('aev-qb-callback'); if (!raw || !CLOUD || !canPay()) return;
  sessionStorage.removeItem('aev-qb-callback');
  const q = JSON.parse(raw);
  await qbRun(async () => {
    if (q.error || !q.code) return 'QuickBooks was not connected: the approval was declined.';
    const r = await qbCall('finish', { code:q.code, state:q.state, realmId:q.realmId }); delete QBL.lists[r.lender];
    return `${r.lender} is connected to ${r.company || 'QuickBooks'}. Check that this is the right company, then choose its accounts below.`;
  });
}

/* ---------- posting from Reconciliation ---------- */
// Same journal entries as the export files, with the ids the edge function checks against the database.
function qbAdvanceKeys(l){ const seen = {}; return l.advances.map(a => { const k = `adv:${l.id}:${a.date}:${a.amount}`; seen[k] = (seen[k]||0) + 1; return `${k}:${seen[k]}`; }); }
function qbEntries(month, lid){
  const keep = RECON_L; let D; RECON_L = lid; try { D = reconData(month); } finally { RECON_L = keep; }
  const out = D.pays.map(x => ({ key:'pay:'+x.p.id, item:{ paymentId:x.p.id, split:{ interest:x.al.interest-x.al.prepaid, prepaid:x.al.prepaid, principal:x.al.principal, credit:x.al.credit } },
    name:x.b.name, ref:x.l.ref, what:'Payment', p:x.p, entry:{ date:x.p.date, amount:x.p.amount, lines:{ cash:x.p.amount, interest:x.al.interest-x.al.prepaid, notes:x.al.principal, credits:x.al.prepaid+x.al.credit } } }));
  for (const x of D.advs) if (!noCash(x.ad)){ const fee = advFee(x.l, x.i), key = qbAdvanceKeys(x.l)[x.i];
    out.push({ key, item:{ advanceKey:key, loanId:x.l.id }, name:x.b.name, ref:x.l.ref, what:'Advance', entry:{ date:x.ad.date, amount:x.ad.amount, lines:{ notes:x.ad.amount, cash:x.ad.amount-fee, fees:fee } } }); }
  return out;
}
const qbSame = (a, b) => a.date===b.date && a.amount===b.amount && QB_ROLES.every(([k]) => (a.lines[k]||0)===(b.lines[k]||0));
function qbState(e, lid){
  const post = QBL.posts.find(p => p.key===e.key);
  if (post && post.status==='posted') return post.lender!==lid ? { post, t:`Posted on ${post.lender} books`, c:'p-bad' } : qbSame(post.entry, e.entry) ? { post, t:'Posted', c:'p-ok' } : { post, t:'Changed since posted', c:'p-bad', changed:true };
  if (post && post.status==='pending') return { post, t:'Not confirmed', c:'p-warn', can:true, why:'QuickBooks did not confirm this one. Posting again checks there first.' };
  if (e.entry.date < qbMap(lid).startDate) return { t:'Before start date', c:'p-mute' };
  if (e.p && e.p.estimated) return { t:'Assumed', c:'p-warn', why:'Confirm it against the bank first.' };
  if (!post && e.p && e.p.qbExported) return { t:'Exported to file', c:'p-mute', why:fmtD(e.p.qbExported) };
  if (post && post.status==='failed') return { post, t:'Refused', c:'p-bad', can:true, why:post.error };
  if (post && post.status==='removed') return { post, t:'Deleted in QuickBooks', c:'p-warn', can:true, off:true };
  return { t:'Not posted', c:'p-info', can:true };
}
// Posted entries whose payment or advance no longer exists in the portal.
function qbOrphans(lid){
  const keys = new Set(DB.payments.map(p => 'pay:'+p.id).concat(DB.loans.flatMap(qbAdvanceKeys)));
  return QBL.posts.filter(p => p.lender===lid && ['posted','pending'].includes(p.status) && !keys.has(p.key));
}
const qbLink = p => p.qb_id ? `<a href="https://${QBL.status.env==='sandbox'?'sandbox.':''}qbo.intuit.com/app/journal?txnId=${encodeURIComponent(p.qb_id)}" target="_blank" rel="noopener">${esc(p.doc_number)}</a>` : esc(p.doc_number);
function qbLinesText(e, lid){
  const m = QB(lid), dr = e.what==='Payment' ? 'cash' : 'notes', one = k => `${esc(m[k])} ${$(e.entry.lines[k])}`;
  return `Debit ${one(dr)}<br>Credit ${QB_ROLES.map(([k]) => k).filter(k => k!==dr && e.entry.lines[k]).map(one).join(', ')}`;
}
function qbPostCards(month, books){
  if (!CLOUD || !canPay()) return '';
  setTimeout(() => qbLoad());
  if (!QBL.status || !QBL.status.connections.length) return '';
  const dis = QBL.busy ? 'disabled' : '';
  return (QBL.note ? `<div class="banner" role="status">${esc(QBL.note)}</div>` : '') + books.filter(qbConn).map(lid => {
    const head = `<h3>Post to QuickBooks · ${lid} · ${month}${QBL.status.env==='sandbox'?' (test mode)':''}</h3>`;
    if (!qbLive(lid)) return `<div class="card">${head}<p>${lid}'s QuickBooks sign-in has expired. <a href="#/quickbooks">Reconnect it</a>.</p></div>`;
    if (!qbMapped(lid)) return `<div class="card">${head}<p>${lid} is connected. <a href="#/quickbooks">Choose its accounts and start date</a> to begin posting.</p></div>`;
    const E = qbEntries(month, lid).map(e => ({ ...e, st:qbState(e, lid) })), orphans = qbOrphans(lid);
    return `<div class="card">${head}<p class="small muted">Going to <b>${esc(qbConn(lid).company_name||'')}</b>. Review the lines, untick anything that should wait, then post.</p>
      ${orphans.map(p => `<div class="flag policy">${qbLink(p)} (${fmtD(p.entry.date)}, ${$(p.entry.amount)}) is in QuickBooks, but its ${p.kind} was changed or deleted in the portal. Delete it in QuickBooks, then click Check QuickBooks.</div>`).join('')}
      <table><tr><th></th><th>Date</th><th>Borrower / note</th><th class="n">Amount</th><th>Entry</th><th>Status</th></tr>
      ${E.map(e => `<tr><td>${e.st.can ? `<input type="checkbox" class="qbsel-${lid}" value="${esc(e.key)}" aria-label="Post ${esc(e.what.toLowerCase())} ${esc(e.ref)} ${esc(e.entry.date)}" ${e.st.off?'':'checked'} ${dis}>` : ''}</td><td>${fmtD(e.entry.date)}</td><td>${esc(e.name)}<div class="small muted">${e.what} · ${esc(e.ref)}</div></td><td class="n">${$(e.entry.amount)}</td><td class="small">${qbLinesText(e, lid)}</td>
        <td class="small">${pill(e.st.t, e.st.c)}${e.st.post && e.st.post.status==='posted' ? ` ${qbLink(e.st.post)}${e.st.post.bank_status ? `<div class="muted">${e.st.post.bank_status==='reconciled'?'Reconciled':'Matched to the bank'} in QuickBooks</div>` : ''}` : ''}${e.st.why ? `<div class="muted">${esc(e.st.why)}</div>` : ''}
        ${e.st.changed ? `<div class="row" style="margin-top:4px"><button class="btn sm" ${dis} data-k="${esc(e.key)}" onclick="qbFix('update','${lid}','${month}',this.dataset.k)">Update QuickBooks</button><button class="btn sm" ${dis} data-k="${esc(e.key)}" onclick="qbFix('ack','${lid}','${month}',this.dataset.k)">Mark as matching</button></div>` : ''}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">Nothing to post this month.</td></tr>'}</table>
      <div class="row" style="margin-top:10px"><button class="btn pri" ${dis || (E.some(e => e.st.can) ? '' : 'disabled')} onclick="qbPost('${lid}','${month}')">${QBL.busy ? 'Working…' : `Post selected to ${lid}'s QuickBooks`}</button><button class="btn" ${dis} onclick="qbCheck('${lid}')">Check QuickBooks</button></div>
      <p class="small muted">Check QuickBooks looks for entries deleted there and shows which ones have been matched to the bank.</p></div>`;
  }).join('');
}
// Send only what the person reviewed: reload first, and stop if anything changed underneath them.
async function qbSend(action, lid, month, keys){
  const seen = new Map(qbEntries(month, lid).filter(e => keys.includes(e.key)).map(e => [e.key, JSON.stringify([e.item, e.entry])]));
  await saving; await cloudLoad();
  const now = qbEntries(month, lid).filter(e => seen.has(e.key));
  if (now.length !== keys.length || now.some(e => JSON.stringify([e.item, e.entry]) !== seen.get(e.key))) return 'Someone changed these payments while this page was open, so nothing was sent. Review the entries and try again.';
  const res = [];
  try { for (let i = 0; i < now.length; i += 5) res.push(...(await qbCall(action, { lender:lid, items:now.slice(i, i+5).map(e => e.item) })).results); }
  finally { await cloudLoad(); }
  const ok = res.filter(r => r.ok).length, bad = res.filter(r => !r.ok), of = r => now.find(e => (e.item.paymentId||e.item.advanceKey)===r.ref);
  const did = action==='post' ? `Posted ${ok} of ${res.length} to ${lid}'s QuickBooks.` : ok ? (action==='update' ? 'QuickBooks is updated.' : 'Marked as matching.') : '';
  return [did, ...bad.map(r => `${of(r).name}, ${fmtD(of(r).entry.date)}: ${r.error}`)].filter(Boolean).join(' ');
}
function qbPost(lid, month){
  const keys = [...document.querySelectorAll('.qbsel-'+lid)].filter(x => x.checked).map(x => x.value);
  if (!keys.length){ alert('Tick at least one entry to post.'); return; }
  const total = qbEntries(month, lid).filter(e => keys.includes(e.key)).reduce((t,e) => t + e.entry.amount, 0);
  if (!confirm(`Post ${keys.length} journal entr${keys.length===1?'y':'ies'} (${$(total)}) to ${qbConn(lid).company_name || lid}?`)) return;
  qbRun(() => qbSend('post', lid, month, keys));
}
function qbFix(action, lid, month, key){
  if (!confirm(action==='update' ? 'Replace this entry in QuickBooks with the figures now in the portal?' : 'Only do this if the entry in QuickBooks has already been corrected by hand. Mark it as matching the portal?')) return;
  qbRun(() => qbSend(action, lid, month, [key]));
}
function qbCheck(lid){
  qbRun(async () => { const r = await qbCall('check', { lender:lid }); await saving; await cloudLoad();
    return r.warning || `Checked ${r.checked} entr${r.checked===1?'y':'ies'}: ${r.matched} matched to the bank${r.removed ? `, ${r.removed} deleted in QuickBooks` : ''}.`; });
}
