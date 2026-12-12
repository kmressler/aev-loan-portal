/* =====================================================================
   AEV Loan Portal: impact investments, participations, pledge collateral, donation links
   Loaded before the main script. Everything here is a function or a constant; the main script's
   helpers (DB, esc, fmtD, $, $0, T, TODAY, days, byId, borrower, lender, uid, save, render,
   F, S, TA, openDlg, toC, pill, lenderPill, canEdit, ledger, CLOUD, sb) are used only when these run.
   Data: investments, loan_collateral (migration supabase/013_investments.sql), plus new columns on
   loans (kind, lead_lender, servicer, share_pct, lead_amount, remit_days), capital (release_condition,
   ops_amount, investment_id) and documents (investment_id, capital_id, status).
   Notes and equity are NOT loans: no schedule, statements, aging or past-due rates.
   ===================================================================== */
"use strict";
window.INVEST_TABLES = ['investments','loan_collateral'];

const INVTYPE = { convertible_note:'Convertible note', note:'Promissory note', safe:'SAFE', equity:'Equity', other:'Other' };
const INVSTATUS = { outstanding:['Outstanding','p-info'], extended:['Extended','p-warn'], converted:['Converted','p-ok'], repaid:['Repaid','p-ok'], written_off:['Written off','p-bad'] };
const INVEVENT = { fund:'Funded', interest:'Interest received', repay:'Principal repaid', extend:'Maturity extended', convert:'Converted to equity', mark:'Valuation mark', writedown:'Written down' };
const DOCSTATUS = { executed:'Executed', draft:'Draft', reference:'Reference' };
const COLSTATUS = { expected:['Expected','p-mute'], partly:['Partly collected','p-warn'], collected:['Collected','p-ok'], released:['Released','p-mute'], written_off:['Written off','p-bad'] };
const INV_ALERT_DAYS = 90;

/* ---------- money math ---------- */
const d360 = (a, b) => { const [y1,m1,x1] = a.split('-').map(Number), [y2,m2,x2] = b.split('-').map(Number);
  return (y2-y1)*360 + (m2-m1)*30 + (Math.min(x2,30) - Math.min(x1,30)); };
const invEvents = inv => (inv.events||[]).slice().sort((a,b)=>T(a.date)-T(b.date));
const invClosed = inv => ['converted','repaid','written_off'].includes(inv.status);
function invPosition(inv, asOf){
  asOf = asOf || TODAY;
  const ev = invEvents(inv).filter(e => T(e.date) <= T(asOf));
  const repaid = ev.filter(e => e.kind==='repay').reduce((t,e)=>t+(e.amount||0),0);
  const intPaid = ev.filter(e => e.kind==='interest').reduce((t,e)=>t+(e.amount||0),0);
  const principal = invClosed(inv) ? 0 : Math.max(0, (inv.principal||0) - repaid);
  let accrued = 0;
  if (!invClosed(inv) && inv.issueDate && inv.rate && inv.dayCount !== 'none' && T(asOf) > T(inv.issueDate)){
    const d = inv.dayCount==='30360' ? d360(inv.issueDate, asOf) : days(inv.issueDate, asOf);
    const base = inv.dayCount==='30360' ? 360 : 365;
    accrued = Math.max(0, Math.round((inv.principal||0) * inv.rate/100 * d / base) - intPaid);
  }
  const atMaturity = (!invClosed(inv) && inv.maturity && inv.rate && inv.issueDate && inv.dayCount!=='none')
    ? Math.round((inv.principal||0) * inv.rate/100 * (inv.dayCount==='30360' ? d360(inv.issueDate, inv.maturity)/360 : days(inv.issueDate, inv.maturity)/365)) - intPaid : 0;
  const daysLeft = inv.maturity ? days(asOf, inv.maturity) : null;
  return { principal, accrued, intPaid, repaid, atMaturity, daysLeft, fair: inv.fairValue ?? null };
}
const invCompanyKey = inv => inv.borrowerId ? 'b:' + inv.borrowerId : 'c:' + (inv.company||'').trim().toLowerCase();

/* ---------- alerts for the dashboard To do list ---------- */
function invNotifications(){
  const n = [];
  for (const inv of (DB.investments||[])){ if (invClosed(inv) || !inv.maturity) continue;
    const p = invPosition(inv);
    if (p.daysLeft < 0) n.push({ level:'bad', text:`${inv.company}: ${INVTYPE[inv.type]||'investment'} matured ${fmtD(inv.maturity)} (${-p.daysLeft} days ago). ${$(p.principal + p.accrued)} with interest. Record repayment, extension or conversion.`, href:`#/investments/${inv.id}` });
    else if (p.daysLeft <= INV_ALERT_DAYS) n.push({ level: p.daysLeft <= 30 ? 'bad' : 'warn', text:`${inv.company}: ${INVTYPE[inv.type]||'investment'} matures ${fmtD(inv.maturity)} (${p.daysLeft} days). About ${$(p.principal + p.atMaturity)} due unless it converts or is extended.`, href:`#/investments/${inv.id}` });
  }
  for (const c of (DB.loan_collateral||[])){ const l = byId(DB.loans, c.loanId); if (!l || l.status!=='active' || ['collected','released','written_off'].includes(c.status)) continue;
    for (const e of (c.expected||[])){ if (T(e.date) > T(TODAY) || days(e.date, TODAY) > 60) continue;
      const got = (c.received||[]).filter(r => T(r.date) >= T(e.date) - 45*864e5).reduce((t,r)=>t+r.amount,0);
      if (got < e.amount) n.push({ level:'warn', text:`${borrower(l.borrowerId).name} · ${l.ref}: pledge from ${c.donor} of ${$(e.amount)} was expected ${fmtD(e.date)}. Ask the borrower whether it came in.`, href:`#/loans/${l.id}` }); }
  }
  return n;
}

/* ---------- investments list (#/investments) ---------- */
let INV_E = 'all';
const invEnt = () => typeof ENT !== 'undefined' ? ENT : INV_E;   // follows the header books switch (PR 5) when present
const setInvEnt = e => { if (typeof setEnt === 'function') setEnt(e); else { INV_E = e; render(); } };
function vInvestments(){
  const ed = canEdit(), INV_E = invEnt();
  const all = (DB.investments||[]).filter(i => INV_E==='all' || i.entity===INV_E).map(inv => ({ inv, p:invPosition(inv) }));
  const open = all.filter(x => !invClosed(x.inv));
  const tot = k => open.reduce((t,x)=>t+x.p[k],0);
  const soon = open.filter(x => x.p.daysLeft != null && x.p.daysLeft <= INV_ALERT_DAYS);
  const kpi = (l, v, s, c) => `<div class="card kpi"><div class="l">${l}</div><div class="v" ${c?`style="color:${c}"`:''}>${v}</div><div class="s">${s||''}</div></div>`;
  const tab = e => `<a href="#" class="${INV_E===e?'on':''}" onclick="setInvEnt('${e}');return false">${e==='all'?'All':e}</a>`;
  return `<div class="row" style="justify-content:space-between"><h2>Impact investments</h2>${ed?`<button class="btn pri" onclick="editInvestment()">Add investment</button>`:''}</div>
  <div class="tabs">${tab('all')}${tab('AHE')}${tab('AEV')}</div>
  <p class="small muted">Convertible notes, SAFEs and equity held by the Catalytic Fund. They are not loans: no payment schedule, statements or past-due rates, and they stay out of the loan portfolio figures. Loan participations are on the <a href="#/loans">Loans</a> page.</p>
  <div class="grid g4">
    ${kpi('Invested, outstanding', $0(tot('principal')), `${open.length} open position${open.length===1?'':'s'}`)}
    ${kpi('Interest accrued, unpaid', $0(tot('accrued')), 'Simple interest to today, from each note\'s terms')}
    ${kpi('Maturing in 90 days', String(soon.length), soon.length?soon.map(x=>esc(x.inv.company)+' '+fmtD(x.inv.maturity)).join('; '):'None', soon.length?'var(--bad)':'var(--ok)')}
    ${kpi('Latest marks', $0(open.filter(x=>x.p.fair!=null).reduce((t,x)=>t+x.p.fair,0)), `${open.filter(x=>x.p.fair!=null).length} of ${open.length} positions marked`)}
  </div>
  <div class="card"><table><tr><th>Company</th><th>Type</th><th>Books</th><th>Issued</th><th class="n">Principal</th><th class="n">Rate</th><th class="n">Accrued</th><th>Maturity</th><th>Ranking</th><th>Status</th></tr>
    ${all.sort((a,b)=>(a.inv.maturity||'9999').localeCompare(b.inv.maturity||'9999')).map(({inv,p}) => `<tr class="click" onclick="location.hash='#/investments/${inv.id}'"><td><b>${esc(inv.company)}</b><div class="small muted">${esc([inv.series&&'Series '+inv.series, inv.noteNumber&&'No. '+inv.noteNumber].filter(Boolean).join(' · '))}</div></td>
      <td class="small">${esc(INVTYPE[inv.type]||inv.type)}</td><td>${lenderPill(inv.entity)}</td><td>${fmtD(inv.issueDate)}</td><td class="n">${$0(inv.principal)}</td><td class="n">${inv.rate?inv.rate+'%':'—'}</td><td class="n">${p.accrued?$0(p.accrued):'—'}</td>
      <td>${inv.maturity?fmtD(inv.maturity):'—'}${p.daysLeft!=null&&!invClosed(inv)&&p.daysLeft<=INV_ALERT_DAYS?`<div class="small" style="color:var(--bad)">${p.daysLeft<0?-p.daysLeft+' days past':p.daysLeft+' days'}</div>`:''}</td><td class="small">${esc(inv.ranking||'')}</td><td>${pill(...(INVSTATUS[inv.status]||[inv.status,'p-mute']))}</td></tr>`).join('') || '<tr><td colspan=10 class="muted">No investments recorded yet.</td></tr>'}</table></div>
  ${concentrationCard()}`;
}

/* concentration by company across loans, participations and investments */
function concentrationCard(){
  const m = new Map();
  const add = (key, name, k, amt) => { if (!amt) return; const r = m.get(key) || { name, loans:0, inv:0 }; r[k] += amt; m.set(key, r); };
  for (const l of DB.loans){ if (l.status!=='active') continue; const g = ledger(l); add('b:'+l.borrowerId, borrower(l.borrowerId).name, 'loans', g.principal); }
  for (const inv of (DB.investments||[])){ const p = invPosition(inv); add(invCompanyKey(inv), inv.borrowerId ? borrower(inv.borrowerId).name : inv.company, 'inv', p.principal); }
  const rows = [...m.values()].map(r => ({ ...r, total:r.loans+r.inv })).sort((a,b)=>b.total-a.total);
  const grand = rows.reduce((t,r)=>t+r.total,0);
  return `<div class="card"><h3>Exposure by company, all instruments (AHE and AEV)</h3><table><tr><th>Company</th><th class="n">Loans outstanding</th><th class="n">Notes and equity</th><th class="n">Total</th><th class="n">Share</th></tr>
    ${rows.map(r=>`<tr><td>${esc(r.name)}</td><td class="n">${r.loans?$0(r.loans):'—'}</td><td class="n">${r.inv?$0(r.inv):'—'}</td><td class="n"><b>${$0(r.total)}</b></td><td class="n">${grand?(r.total/grand*100).toFixed(1)+'%':''}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">Nothing outstanding.</td></tr>'}
    <tr><th>Total</th><th class="n">${$0(rows.reduce((t,r)=>t+r.loans,0))}</th><th class="n">${$0(rows.reduce((t,r)=>t+r.inv,0))}</th><th class="n">${$0(grand)}</th><th></th></tr></table>
    <p class="small muted">AHE and AEV are separate books; this table adds them together only to show how much rides on each company.</p></div>`;
}

/* summary card for the Portfolio page */
function portfolioInvestCard(ent){
  const L = (DB.investments||[]).filter(i => (ent==='all' || i.entity===ent) && !invClosed(i)).map(inv => ({ inv, p:invPosition(inv) }));
  if (!L.length) return '';
  return `<h3 style="margin:18px 0 8px">Impact investments (not loans)</h3><div class="card"><p class="small muted" style="margin-top:0">${L.length} open position${L.length===1?'':'s'}: ${$0(L.reduce((t,x)=>t+x.p.principal,0))} invested, ${$0(L.reduce((t,x)=>t+x.p.accrued,0))} interest accrued. Kept out of the loan figures above. <a href="#/investments">Open investments</a></p>
    <table><tr><th>Company</th><th>Type</th><th class="n">Principal</th><th>Maturity</th><th>Status</th></tr>${L.map(({inv,p})=>`<tr class="click" onclick="location.hash='#/investments/${inv.id}'"><td>${esc(inv.company)}</td><td class="small">${esc(INVTYPE[inv.type])}</td><td class="n">${$0(p.principal)}</td><td>${inv.maturity?fmtD(inv.maturity):'—'}</td><td>${pill(...INVSTATUS[inv.status])}</td></tr>`).join('')}</table></div>`;
}

/* ---------- one investment (#/investments/<id>) ---------- */
function vInvestment(id){
  const inv = byId(DB.investments||[], id); if (!inv) return '<p>Investment not found.</p>';
  const p = invPosition(inv), ed = canEdit();
  const gifts = (DB.capital||[]).filter(c => c.investmentId === id);
  const docs = DB.documents.filter(d => d.investmentId === id).sort((a,b) => String(b.uploadedAt||'').localeCompare(String(a.uploadedAt||'')));
  const flags = inv.flags||[];
  return `<div class="small"><a href="#/investments">Investments</a> /</div>
  <div class="row" style="justify-content:space-between"><h2>${esc(inv.company)} · ${$0(inv.principal)} <span class="muted" style="font-weight:400">${esc(INVTYPE[inv.type]||'')}</span></h2><div>${lenderPill(inv.entity)} ${pill(...INVSTATUS[inv.status])}</div></div>
  <div class="grid g2"><div class="card"><h3>Terms</h3><dl class="kv">
    <dt>Company</dt><dd>${inv.borrowerId?`<a href="#/borrowers/${inv.borrowerId}">${esc(inv.company)}</a> <span class="small muted">(also a borrower)</span>`:esc(inv.company)}</dd>
    <dt>Fund</dt><dd>${esc(inv.fund||'')} · ${esc(lender(inv.entity).name)} books</dd>
    ${inv.series||inv.noteNumber?`<dt>Series / number</dt><dd>${esc(inv.series||'—')} / ${esc(inv.noteNumber||'—')}</dd>`:''}
    <dt>Issued</dt><dd>${fmtD(inv.issueDate)}</dd>
    <dt>Principal</dt><dd>${$(inv.principal)}</dd>
    <dt>Interest</dt><dd>${inv.rate?`${inv.rate}% a year, ${inv.dayCount==='30360'?'30/360':'actual/365'}`:'None'}${inv.interestTerms?`<div class="small muted">${esc(inv.interestTerms)}</div>`:''}</dd>
    <dt>Maturity</dt><dd>${inv.maturity?fmtD(inv.maturity):'None'}</dd>
    ${inv.valuationCap||inv.discountPct||inv.qualifiedFinancing?`<dt>Conversion</dt><dd>${(x => x.length>1 ? 'Lesser of '+x.join(' and ') : x[0]||'')([inv.discountPct?`${100-inv.discountPct}% of the round price`:'', inv.valuationCap?`the price at the ${$0(inv.valuationCap)} valuation cap`:''].filter(Boolean))}${inv.qualifiedFinancing?`<div class="small muted">Converts automatically on a qualified round of ${$0(inv.qualifiedFinancing)} or more</div>`:''}</dd>`:''}
    <dt>Ranking</dt><dd>${esc(inv.ranking||'—')}</dd>
    ${inv.units?`<dt>Received on conversion</dt><dd>${esc(inv.units)}</dd>`:''}
    ${inv.impact?`<dt>Impact</dt><dd>${esc(inv.impact)}</dd>`:''}
    ${inv.notes?`<dt>Notes</dt><dd>${esc(inv.notes)}</dd>`:''}</dl>
    ${ed?`<div class="row" style="margin-top:12px"><button class="btn" onclick="editInvestment('${id}')">Edit terms</button><button class="btn pri" onclick="addInvEvent('${id}')">Record event</button></div>`:''}</div>
  <div><div class="card"><h3>Position</h3><dl class="kv">
    <dt>Principal outstanding</dt><dd><b>${$(p.principal)}</b></dd>
    <dt>Interest accrued, unpaid</dt><dd>${$(p.accrued)} <span class="small muted">to ${fmtD(TODAY)}</span></dd>
    ${p.atMaturity?`<dt>Due at maturity</dt><dd>${$(p.principal + p.atMaturity)} <span class="small muted">principal and interest, if not converted</span></dd>`:''}
    ${p.daysLeft!=null&&!invClosed(inv)?`<dt>Time to maturity</dt><dd ${p.daysLeft<=INV_ALERT_DAYS?'style="color:var(--bad);font-weight:600"':''}>${p.daysLeft<0?`${-p.daysLeft} days past maturity`:`${p.daysLeft} days`}</dd>`:''}
    <dt>Latest mark</dt><dd>${inv.fairValue!=null?`${$0(inv.fairValue)} on ${fmtD(inv.fairValueDate)}`:'Not marked'}</dd>
    <dt>Interest received</dt><dd>${$(p.intPaid)}</dd></dl></div>
    <div class="card"><h3>Funded by</h3>${gifts.length?gifts.map(c=>`<div><b>${esc(c.name)}</b> · ${$0(c.amount)}<div class="small muted">${esc(c.funder||'')}${c.releaseCondition?' · restriction lifts: '+esc(c.releaseCondition):''}</div></div>`).join(''):'<p class="muted small">No donation linked. Link one from the capital source on the Portfolio page.</p>'}</div>
    <div class="card"><h3>Open items</h3>${flags.map((f,i)=>`<div class="flag ${f.resolved?'done':''}"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span>${esc(f.text)}</span>${ed?`<button class="btn sm" onclick="toggleInvFlag('${id}',${i})">${f.resolved?'Reopen':'Resolve'}</button>`:''}</div></div>`).join('')||'<p class="muted">None.</p>'}
      ${ed?`<div class="row" style="margin-top:8px"><button class="btn sm" onclick="addInvFlag('${id}')">Add item</button></div>`:''}</div></div></div>
  <div class="card"><h3>History</h3><table><tr><th>Date</th><th>Event</th><th class="n">Amount</th><th>Note</th>${ed?'<th></th>':''}</tr>
    ${invEvents(inv).map(e=>`<tr><td>${fmtD(e.date)}</td><td>${esc(INVEVENT[e.kind]||e.kind)}</td><td class="n">${e.amount?$(e.amount):'—'}</td><td class="small">${esc(e.note||'')}</td>${ed?`<td><button class="btn sm" onclick="delInvEvent('${id}','${e.date}','${e.kind}')">Delete</button></td>`:''}</tr>`).join('')||'<tr><td colspan=5 class="muted">No events yet.</td></tr>'}</table></div>
  <div class="card"><div class="row" style="justify-content:space-between"><h3>Documents</h3>${ed?`<label class="btn pri">Upload document<input type="file" accept=".pdf,image/*,.doc,.docx,.xls,.xlsx" style="display:none" onchange="attachInvDoc('${id}', this.files[0])"></label>`:''}</div>
    ${docTable(docs)}</div>`;
}
function docTable(ds){
  return `<table><tr><th>Name</th><th>Kind</th><th>Status</th><th>Uploaded</th><th class="n">Size</th><th></th></tr>
    ${ds.map(d=>`<tr><td>${esc(d.name)}</td><td>${esc(d.kind||'')}</td><td>${d.status?pill(DOCSTATUS[d.status]||d.status, d.status==='executed'?'p-ok':d.status==='draft'?'p-warn':'p-mute'):''}</td><td>${d.uploadedAt?fmtD(String(d.uploadedAt).slice(0,10)):'—'}</td><td class="n">${d.size?Math.round(d.size/1024).toLocaleString()+' KB':''}</td><td>${CLOUD?`<button class="btn sm" onclick="openDoc('${d.id}')">Open</button>`:''}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No documents yet.</td></tr>'}</table>`;
}

/* ---------- editing ---------- */
function editInvestment(id){
  const inv = id ? byId(DB.investments, id) : { id:uid('I'), entity:'AHE', fund:'Catalytic Fund', type:'convertible_note', principal:0, rate:0, dayCount:'act365', status:'outstanding', events:[], flags:[] };
  const m = c => c!=null ? (c/100).toFixed(2) : '';
  openDlg(id ? 'Edit investment' : 'Add investment',
    F('company','Company',inv.company||'') + S('borrowerId','Same company as borrower (for concentration)',[['','—'],...DB.borrowers.map(b=>[b.id,b.name])],inv.borrowerId||'') +
    S('entity','Books',[['AHE','AHE'],['AEV','AEV']],inv.entity) + F('fund','Fund',inv.fund||'') +
    S('type','Type',Object.entries(INVTYPE),inv.type) + S('status','Status',Object.entries(INVSTATUS).map(([k,v])=>[k,v[0]]),inv.status) +
    F('series','Series',inv.series||'') + F('noteNumber','Note number',inv.noteNumber||'') +
    F('principal','Principal invested ($)',m(inv.principal)) + F('issueDate','Issue date',inv.issueDate||'','date') +
    F('rate','Interest rate (%)',inv.rate??0,'number','step="0.01" min="0"') + S('dayCount','Day count',[['act365','Actual/365'],['30360','30/360'],['none','No interest']],inv.dayCount) +
    F('maturity','Maturity',inv.maturity||'','date') + F('interestTerms','How interest is paid',inv.interestTerms||'') +
    F('valuationCap','Valuation cap ($)',m(inv.valuationCap)) + F('discountPct','Conversion discount (%)',inv.discountPct??'','number','step="0.1" min="0"') +
    F('qualifiedFinancing','Qualified round size ($)',m(inv.qualifiedFinancing)) + F('ranking','Ranking',inv.ranking||'') +
    F('fairValue','Latest mark ($)',m(inv.fairValue)) + F('fairValueDate','Mark date',inv.fairValueDate||'','date') +
    TA('units','Received on conversion',inv.units||'') + TA('impact','Impact',inv.impact||'') + TA('notes','Notes',inv.notes||''),
    fd => { if (!fd.company || !toC(fd.principal)) { alert('Enter the company and principal.'); return false; }
      const cOrNull = v => String(v).trim()==='' ? null : toC(v);
      Object.assign(inv, { company:fd.company.trim(), borrowerId:fd.borrowerId||null, entity:fd.entity, fund:fd.fund, type:fd.type, status:fd.status, series:fd.series, noteNumber:fd.noteNumber,
        principal:toC(fd.principal), issueDate:fd.issueDate||null, rate:+fd.rate||0, dayCount:fd.dayCount, maturity:fd.maturity||null, interestTerms:fd.interestTerms,
        valuationCap:cOrNull(fd.valuationCap), discountPct:fd.discountPct===''?null:+fd.discountPct, qualifiedFinancing:cOrNull(fd.qualifiedFinancing), ranking:fd.ranking,
        fairValue:cOrNull(fd.fairValue), fairValueDate:fd.fairValueDate||null, units:fd.units, impact:fd.impact, notes:fd.notes });
      DB.investments = DB.investments || [];
      if (!id){ DB.investments.push(inv); if (inv.issueDate) inv.events = [{ date:inv.issueDate, kind:'fund', amount:inv.principal, note:'' }]; setTimeout(()=>location.hash='#/investments/'+inv.id, 0); } });
}
function addInvEvent(id){
  const inv = byId(DB.investments, id);
  openDlg(`Record event · ${inv.company}`, F('date','Date',TODAY,'date') + S('kind','Event',Object.entries(INVEVENT),'interest') + F('amount','Amount ($, if any)','') +
    F('newMaturity','New maturity (extensions)','', 'date') + TA('note','Note (for a conversion, what was received)'),
    fd => { const e = { date:fd.date, kind:fd.kind, amount:toC(fd.amount)||0, note:fd.note };
      inv.events = (inv.events||[]).concat([e]);
      if (fd.kind==='extend' && fd.newMaturity){ e.note = `Maturity ${fmtD(inv.maturity)} → ${fmtD(fd.newMaturity)}. ` + (fd.note||''); inv.maturity = fd.newMaturity; inv.status = 'extended'; }
      if (fd.kind==='convert'){ inv.status = 'converted'; if (fd.note) inv.units = fd.note; }
      if (fd.kind==='repay' && invPosition(inv).principal === 0 && inv.principal) inv.status = 'repaid';
      if (fd.kind==='mark'){ inv.fairValue = e.amount; inv.fairValueDate = e.date; }
      if (fd.kind==='writedown'){ inv.status = 'written_off'; } });
}
function delInvEvent(id, date, kind){ if (!canEdit() || !confirm('Delete this event?')) return;
  const inv = byId(DB.investments, id), i = (inv.events||[]).findIndex(e => e.date===date && e.kind===kind);
  if (i >= 0){ inv.events = inv.events.filter((_,k)=>k!==i); save(); render(); } }
function addInvFlag(id){ const inv = byId(DB.investments, id); const t = prompt('Open item'); if (!t) return; inv.flags = (inv.flags||[]).concat([{ kind:'confirm', text:t }]); save(); render(); }
function toggleInvFlag(id, i){ const inv = byId(DB.investments, id); inv.flags = inv.flags.map((f,k)=>k===i?{...f, resolved:!f.resolved}:f); save(); render(); }
async function attachInvDoc(id, file){
  if (!file || !canEdit()) return;
  const kind = (prompt('What is this document? (agreement, note, intercreditor, wire, statement, other)', 'agreement') || 'other').toLowerCase();
  const status = (prompt('Executed, draft or reference?', 'executed') || 'executed').toLowerCase();
  const inv = byId(DB.investments, id), did = uid('D'), safe = file.name.replace(/[^\w.\- ]+/g,'_');
  const doc = { id:did, loanId:null, borrowerId:inv.borrowerId||null, investmentId:id, name:file.name, path:`investments/${id}/${did}-${safe}`, kind, status: DOCSTATUS[status] ? status : null, size:file.size, uploadedAt:new Date().toISOString() };
  try { if (CLOUD){ const { error } = await sb.storage.from('loan-docs').upload(doc.path, file, { contentType:file.type||'application/octet-stream', upsert:false }); if (error) throw error; }
    DB.documents.push(doc); save(); render(); }
  catch(e){ alert('Upload failed: ' + (e.message||e)); }
}

/* ---------- loans: participation details and pledge collateral ---------- */
const isPart = l => l.kind === 'participation';
function participationRows(l){
  if (!isPart(l)) return '';
  return `<dt>Participation</dt><dd>${l.sharePct!=null?l.sharePct+'%':'?'} of ${l.leadAmount?$0(l.leadAmount):'the'} loan made by ${esc(l.leadLender||'the lead lender')}</dd>
    <dt>Serviced by</dt><dd>${esc(l.servicer||l.leadLender||'—')}${l.remitDays?` · remits within ${l.remitDays} business days of receipt`:''}</dd>`;
}
function participationBanner(l){
  return isPart(l) ? `<div class="banner">Loan participation. The borrower pays ${esc(l.servicer||l.leadLender||'the lead lender')}, which passes on our share. Amounts on this page are our share only. No statements go to the borrower from this portal.</div>` : '';
}
function collateralCard(l){
  const cs = (DB.loan_collateral||[]).filter(c => c.loanId === l.id);
  if (!cs.length && !canEdit()) return '';
  const got = c => (c.received||[]).reduce((t,r)=>t+r.amount,0);
  const inTerm = c => (c.expected||[]).filter(e => !l.maturity || T(e.date) <= T(l.maturity)).reduce((t,e)=>t+e.amount,0);
  return `<div class="card"><div class="row" style="justify-content:space-between"><h3>Pledges and collateral</h3>${canEdit()?`<button class="btn sm" onclick="editPledge('${l.id}')">Add</button>`:''}</div>
    ${cs.length?`<table><tr><th>From</th><th class="n">Pledged</th><th class="n">Expected in term</th><th class="n">Received</th><th>Status</th></tr>
    ${cs.map(c=>`<tr class="${canEdit()?'click':''}" ${canEdit()?`onclick="editPledge('${l.id}','${c.id}')"`:''}><td>${esc(c.donor)}<div class="small muted">${(c.expected||[]).map(e=>`${$0(e.amount)} ${fmtD(e.date)}`).join(' · ')}</div></td><td class="n">${$0(c.amount)}</td><td class="n">${$0(inTerm(c))}</td><td class="n">${got(c)?$0(got(c)):'—'}</td><td>${pill(...COLSTATUS[c.status])}</td></tr>`).join('')}
    <tr><th>Total</th><th class="n">${$0(cs.reduce((t,c)=>t+c.amount,0))}</th><th class="n">${$0(cs.reduce((t,c)=>t+inTerm(c),0))}</th><th class="n">${$0(cs.reduce((t,c)=>t+got(c),0))}</th><th></th></tr></table>`:'<p class="muted small">None recorded.</p>'}</div>`;
}
const parseLines = s => String(s||'').split('\n').map(x => x.trim()).filter(Boolean).map(x => { const [date, amount, ...note] = x.split(/\s*[,;]\s*/); return { date, amount:toC(amount), note:note.join(', ') }; }).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.date) && x.amount);
function editPledge(loanId, id){
  const c = id ? byId(DB.loan_collateral, id) : { id:uid('K'), loanId, kind:'pledge', amount:0, expected:[], received:[], status:'expected' };
  const lines = arr => (arr||[]).map(x => [x.date, (x.amount/100).toFixed(2), x.note].filter(Boolean).join(', ')).join('\n');
  openDlg(id ? 'Edit pledge' : 'Add pledge or collateral',
    S('kind','Kind',[['pledge','Donor pledge (assigned)'],['receivable','Grant or receivable'],['other','Other']],c.kind) + F('donor','From (donor or obligor)',c.donor||'') +
    F('amount','Total pledged ($)',c.amount?(c.amount/100).toFixed(2):'') + S('status','Status',Object.entries(COLSTATUS).map(([k,v])=>[k,v[0]]),c.status) +
    TA('expected','Expected payments, one per line: yyyy-mm-dd, amount',lines(c.expected)) + TA('received','Received, one per line: yyyy-mm-dd, amount, note',lines(c.received)) + TA('notes','Notes',c.notes||''),
    fd => { if (!fd.donor) { alert('Enter who the pledge is from.'); return false; }
      Object.assign(c, { kind:fd.kind, donor:fd.donor, amount:toC(fd.amount), status:fd.status, expected:parseLines(fd.expected).map(({date,amount})=>({date,amount})), received:parseLines(fd.received), notes:fd.notes });
      DB.loan_collateral = DB.loan_collateral || []; if (!id) DB.loan_collateral.push(c); });
}

/* ---------- capital: donation fields ---------- */
function capitalExtraFields(c){
  return F('opsAmount','Part of the gift for operations ($)',c.opsAmount!=null?(c.opsAmount/100).toFixed(2):'') +
    S('investmentId','Funds this investment',[['','—'],...(DB.investments||[]).map(i=>[i.id,`${i.company} · ${INVTYPE[i.type]||''}`])],c.investmentId||'') +
    F('releaseCondition','Restriction lifts when',c.releaseCondition||'');
}
function readCapitalExtra(c, fd){
  c.opsAmount = String(fd.opsAmount||'').trim()==='' ? null : toC(fd.opsAmount);
  c.investmentId = fd.investmentId || null; c.releaseCondition = fd.releaseCondition || null;
}
