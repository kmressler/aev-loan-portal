/* ---------- Board report (#/board) and board member logins ----------
   AEV and the AHE Catalytic Fund are legally separate. Staff work across both; each board oversees only its own
   books. So a board report always covers one organization (no combined view), and board members only ever see
   reports that staff have PUBLISHED for the boards they sit on. A member of both boards can switch between them.

   Staff (admin, manager, editor, viewer) see the live report at #/board, can present or print it, and
   admins, managers and editors publish it as a frozen snapshot (table board_reports, migration 014).
   Board members sign in and get board_portal(): their boards and those boards' published reports, nothing else.
   They never read loan, borrower, payment or prospect tables.

   A snapshot holds totals only: no borrower or prospect names, aging buckets, collections, promises to pay,
   salaries, credit scores or internal notes. Impact uses impactSnapshot(), which hides sectors with fewer than 3 loans.
   Depends on globals from index.html (DB, ME, CLOUD, sb, TODAY, asOf, ledger, portData, pipeItems, booksOn, kpi, $0, pct, esc, fmtD, uid, openDlg)
   and, when loaded, impact.js (impactSnapshot, vImpactSummary). */
let BOARD = { ent:'AEV', date:'' };
const canSeeBoard = () => hasRole('admin','manager','editor','viewer');
const canPublishBoard = () => hasRole('admin','manager','editor');
const BOARD_ENT = { AEV:'Alliance for Economic Vitality', AHE:'AHE Catalytic Fund' };
const BOARD_SHORT = { AEV:'AEV', AHE:'AHE' };

// Pipeline loans count on their lender of record; prospects on the books chosen at intake (AEV unless set to AHE).
const pipeEnt = x => x.kind==='l' ? x.l.lender : ((x.p.intake||{}).entity || 'AEV');

/* ---------- snapshot: plain JSON, safe to store and to show a board member ---------- */
function boardSnapshot(ent, date){
  date = date || TODAY;
  const snap = asOf(date, () => {
    const yr = TODAY.slice(0,4);
    // Every loan closed by the date, on the books it sits on at that date (an AHE loan assigned to AEV counts for AEV).
    const made = DB.loans.filter(l => l.closingDate && T(l.closingDate) <= T(TODAY) && ['active','paidoff','default','chargedoff'].includes(l.status) && booksOn(l, TODAY)===ent)
      .map(l => ({ l, g:ledger(l) }));
    const years = {};
    made.forEach(x => { const y = x.l.closingDate.slice(0,4); years[y] = years[y] || { y, n:0, amt:0 }; years[y].n++;
      (x.l.advances||[]).forEach(a => { const ay = a.date.slice(0,4); years[ay] = years[ay] || { y:ay, n:0, amt:0 }; years[ay].amt += a.amount; }); });
    let run = 0; const byYear = Object.values(years).sort((a,b) => a.y.localeCompare(b.y)).map(r => (run += r.amt, { ...r, cum:run }));
    const prods = {};
    made.forEach(x => { const k = product(x.l.productId)?.name || 'Other'; prods[k] = prods[k] || { k, n:0, amt:0, out:0 }; prods[k].n++; prods[k].amt += x.g.disbursed; if (x.l.status==='active') prods[k].out += x.g.principal; });
    const thisYear = made.filter(x => x.l.closingDate.startsWith(yr));
    const P = portData(ent);
    const partners = {};
    P.caps.forEach(x => { const k = x.c.funder || x.c.name; const p = partners[k] = partners[k] || { k, types:[], committed:0, onHand:0, estimated:false };
      if (!p.types.includes(x.k[0])) p.types.push(x.k[0]); p.committed += x.c.amount||0; p.onHand += x.out; p.estimated = p.estimated || !!x.c.estimated; });
    let impact = null;
    if (typeof impactSnapshot === 'function'){ try { impact = impactSnapshot({ entity:ent, asOf:TODAY, audience:'board' }); } catch(e){ console.error(e); } }
    return { v:1, entity:ent, entityName:BOARD_ENT[ent], asOf:TODAY, yr,
      lending:{ deployed:made.reduce((t,x) => t + x.g.disbursed, 0), loans:made.length, people:new Set(made.map(x => x.l.borrowerId)).size,
        repaid:made.filter(x => x.l.status==='paidoff').length, out:P.out, active:P.act.length, wRate:+P.wRate.toFixed(2),
        closedYTD:{ n:thisYear.length, amt:thisYear.reduce((t,x)=>t+x.l.amount,0) } },
      byYear, byProduct:Object.values(prods).sort((a,b) => b.amt-a.amt),
      capital:{ committed:P.caps.reduce((t,x) => t + (x.c.amount||0), 0), onHand:P.capTot, lendCap:P.lendCap, cost:+P.cost.toFixed(2),
        partners:Object.values(partners).sort((a,b) => b.committed-a.committed) },
      health:{ out:P.out, par30:P.par30, par90:P.par90, reserve:P.reserve, target:P.target, nco:P.nco },
      impact };
  });
  // The pipeline is only meaningful today; a past-dated report leaves it out.
  if (date === TODAY){
    const keep = PIPE.owner; PIPE.owner = 'all';
    try { const open = pipeItems().filter(x => STAGES.some(([k]) => k===x.stage) && pipeEnt(x)===ent);
      snap.pipeline = { n:open.length, req:open.reduce((t,x)=>t+x.amount,0), weighted:Math.round(open.reduce((t,x)=>t+x.amount*x.prob/100,0)),
        byStage: STAGES.map(([k,t]) => { const s = open.filter(x => x.stage===k); return { k, t, n:s.length, amt:s.reduce((a,x)=>a+x.amount,0) }; }) }; }
    finally { PIPE.owner = keep; }
  }
  return snap;
}

/* ---------- rendering (same for staff, board members and print) ---------- */
function boardCSS(){ if (document.getElementById('board-css')) return; const s = document.createElement('style'); s.id = 'board-css';
  s.textContent = `.brd h3.bsec{margin:22px 0 8px;font-size:16px;color:var(--deep)}.brd .bhead{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap}
  .brd .bsub{color:var(--muted);margin:-8px 0 12px}.brd .bbar{display:inline-block;height:10px;border-radius:3px;background:var(--brand);vertical-align:middle}
  body.present header{display:none}body.present main{max-width:1400px;padding:28px 40px}body.present .brd .kpi .v{font-size:30px}
  @media print{.brd .card,.brd .grid{break-inside:avoid}.brd h3.bsec{break-after:avoid}.brd .kpi .v{font-size:20px}}`;
  document.head.appendChild(s); }
function boardPresent(){ const on = !document.body.classList.contains('present'); document.body.classList.toggle('present', on);
  try { if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen(); else if (!on && document.fullscreenElement) document.exitFullscreen(); } catch(e){} }
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present'); });

function boardReportHTML(d){
  const L = d.lending, C = d.capital, H = d.health, Pp = d.pipeline, s = BOARD_SHORT[d.entity] || d.entity;
  const maxY = Math.max(1, ...d.byYear.map(r => r.amt)), maxP = Math.max(1, ...d.byProduct.map(r => r.amt));
  const bar = (v, max) => `<span class="bbar" style="width:${Math.max(2, Math.round(120*v/max))}px"></span>`;
  const late = Pp ? Pp.byStage.filter(x => ['underwriting','approved'].includes(x.k)) : [];
  return `
  <h3 class="bsec">Lending deployed</h3>
  <div class="grid g4">
    ${kpi('Total lending deployed', $0(L.deployed), `Since inception · ${L.loans} loan${L.loans===1?'':'s'}`)}
    ${kpi('Businesses and borrowers served', L.people, `${L.repaid} loan${L.repaid===1?'':'s'} repaid in full`)}
    ${kpi('Principal outstanding', $0(L.out), `${L.active} active loan${L.active===1?'':'s'} · ${pct(L.wRate)} average rate`)}
    ${kpi('Loans closed in '+d.yr, L.closedYTD.n, $0(L.closedYTD.amt))}
  </div>
  <div class="grid g2">
    <div class="card"><h3>By year</h3><table><tr><th>Year</th><th class="n">Loans closed</th><th class="n">Dollars lent</th><th></th><th class="n">Cumulative</th></tr>
      ${d.byYear.map(r => `<tr><td>${esc(r.y)}</td><td class="n">${r.n}</td><td class="n">${$0(r.amt)}</td><td>${bar(r.amt, maxY)}</td><td class="n">${$0(r.cum)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No loans closed yet.</td></tr>'}</table>
      <p class="small muted">Dollars lent counts each advance in the year it went out, so a line of credit can add to a later year.</p></div>
    <div class="card"><h3>By product</h3><table><tr><th>Product</th><th class="n">Loans</th><th class="n">Dollars lent</th><th></th><th class="n">Outstanding</th></tr>
      ${d.byProduct.map(r => `<tr><td>${esc(r.k)}</td><td class="n">${r.n}</td><td class="n">${$0(r.amt)}</td><td>${bar(r.amt, maxP)}</td><td class="n">${$0(r.out)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No loans yet.</td></tr>'}</table></div>
  </div>

  <h3 class="bsec">Capital and partners</h3>
  <div class="grid g4">
    ${kpi('Capital committed', $0(C.committed), `${C.partners.length} partner${C.partners.length===1?'':'s'}`)}
    ${kpi('Capital on hand', $0(C.onHand), `${$0(C.lendCap)} available for lending`)}
    ${kpi('Lending capital deployed', pct(C.lendCap?L.out/C.lendCap*100:0,0), `${$0(Math.max(0,C.lendCap-L.out))} not yet lent`)}
    ${kpi('Cost of funds', pct(C.cost), `Spread over it: ${pct(L.wRate - C.cost)}`, L.wRate - C.cost < 0 ? 'var(--bad)' : '')}
  </div>
  <div class="card"><h3>Capital partners</h3><table><tr><th>Partner</th><th>Type</th><th class="n">Committed</th><th class="n">On hand / outstanding</th></tr>
    ${C.partners.map(p => `<tr><td><b>${esc(p.k)}</b>${p.estimated?' <span class="pill p-warn">estimated</span>':''}</td><td class="small">${esc(p.types.join(', '))}</td><td class="n">${$0(p.committed)}</td><td class="n">${$0(p.onHand)}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">No capital sources recorded yet.</td></tr>'}</table></div>

  <h3 class="bsec">Portfolio health</h3>
  <div class="grid g4">
    ${kpi('Loans current', pct(H.out?(H.out-H.par30)/H.out*100:100,0), 'Share of principal not more than 30 days past due', H.par30?'var(--warn)':'var(--ok)')}
    ${kpi('Portfolio at risk, 30+ days', pct(H.out?H.par30/H.out*100:0,1), `90+ days: ${pct(H.out?H.par90/H.out*100:0,1)}`, H.par30?'var(--bad)':'var(--ok)')}
    ${kpi('Loan loss reserve', $0(H.reserve), `${pct(H.out?H.reserve/H.out*100:0,1)} of outstanding · target ${$0(H.target)}`, H.reserve<H.target?'var(--warn)':'')}
    ${kpi('Net charge-offs, to date', $0(H.nco), 'Charge-offs less recoveries')}
  </div>
  <p class="small muted">Headline figures only. Loan-level status, aging and collections are reported by staff.</p>

  <h3 class="bsec">Pipeline</h3>
  ${Pp ? `<div class="grid g4">
    ${kpi('Open opportunities', Pp.n, `${$0(Pp.req)} requested`)}
    ${kpi('Weighted pipeline', $0(Pp.weighted), 'By likelihood at each stage')}
    ${kpi('Underwriting or approved', late.reduce((t,x)=>t+x.n,0), $0(late.reduce((t,x)=>t+x.amt,0)))}
    ${kpi('Early stage', Pp.byStage.filter(x => ['lead','contacted','intake'].includes(x.k)).reduce((t,x)=>t+x.n,0), 'Leads, contacted and intake done')}
  </div>
  <div class="card"><h3>By stage</h3><table><tr><th>Stage</th><th class="n">Opportunities</th><th class="n">Requested</th></tr>
    ${Pp.byStage.map(x => `<tr><td>${esc(x.t)}</td><td class="n">${x.n}</td><td class="n">${$0(x.amt)}</td></tr>`).join('')}</table>
    <p class="small muted">Prospects count on the books chosen at intake (AEV unless set to AHE).</p></div>`
  : '<p class="muted">The pipeline is included only in reports dated today.</p>'}

  <h3 class="bsec">Impact</h3>
  ${d.impact && typeof vImpactSummary === 'function' ? vImpactSummary(d.impact) + '<p class="small muted">Every loan closed through the report date. Sectors with fewer than 3 loans are not shown, so no single business can be picked out.</p>' : '<p class="muted">Impact figures will appear here once impact data is recorded.</p>'}

  <p class="small muted" style="margin-top:18px">Figures as of ${fmtD(d.asOf)} from the ${esc(s)} loan servicing records. Unaudited.</p>`;
}
const boardTabs = (ents, cur, onclick) => ents.length > 1 ? `<div class="tabs noprint">${ents.map(e => `<a href="#" class="${cur===e?'on':''}" onclick="${onclick}('${e}');return false">${BOARD_SHORT[e]} board</a>`).join('')}</div>` : '';

/* ---------- staff: live report, publish, board logins ---------- */
function boardSetEnt(e){ BOARD.ent = e; render(); }
function vBoard(){
  if (!canSeeBoard()) return '<p>Not available for your role.</p>';
  boardCSS(); setTimeout(loadBoardLogins);
  if (!BOARD_ENT[BOARD.ent]) BOARD.ent = (typeof ENT!=='undefined' && BOARD_ENT[ENT]) ? ENT : 'AEV';
  const ent = BOARD.ent, date = BOARD.date && T(BOARD.date) < T(TODAY) ? BOARD.date : TODAY, past = date !== TODAY;
  const d = boardSnapshot(ent, date), s = BOARD_SHORT[ent];
  const est = d.capital.partners.some(p => p.estimated);
  return `<div class="brd">
  <div class="bhead"><div><h2>${esc(BOARD_ENT[ent])} · Board report</h2><p class="bsub">As of ${fmtD(date)} · ${s} books only</p></div>
    <div class="row noprint"><label class="small muted">As of <input type="date" value="${date}" max="${TODAY}" onchange="BOARD.date=this.value;render()"></label>
      ${past?`<button class="btn sm" onclick="BOARD.date='';render()">Today</button>`:''}<button class="btn sm" onclick="boardPresent()">Present full screen</button><button class="btn sm" onclick="print()">Print / PDF</button>
      ${canPublishBoard()?`<button class="btn sm pri" onclick="publishBoardReport()">Publish to ${s} board…</button>`:''}</div></div>
  ${boardTabs(['AEV','AHE'], ent, 'boardSetEnt')}
  <div class="banner noprint">Live figures for the ${s} board: ${s} books only, totals only. Loans sit on AHE books until an assignment to AEV is executed. Board members see a report only after you publish it, and only for the boards they sit on.</div>
  ${est?'<div class="flag noprint">Some partner figures are marked estimated on the Portfolio page. Confirm them before publishing or printing.</div>':''}
  ${boardReportHTML(d)}
  </div>
  <div class="noprint">${boardAdminCard()}</div>`;
}
function publishBoardReport(){
  if (!canPublishBoard()) return;
  const ent = BOARD.ent, date = BOARD.date && T(BOARD.date) < T(TODAY) ? BOARD.date : TODAY, s = BOARD_SHORT[ent];
  openDlg(`Publish to the ${s} board`, F('title','Title',`${s} board report, ${fmtD(date)}`) +
    TA('note','Note to the board (optional, shown at the top)') +
    `<p class="small muted" style="grid-column:1/-1">This freezes the figures on this page as of ${fmtD(date)} and shows them to everyone with ${s} board access. It never includes ${s==='AEV'?'AHE':'AEV'} figures or borrower names. Publishing again for the same date replaces that report.</p>`,
    fd => { const data = boardSnapshot(ent, date); if (fd.note) data.note = fd.note;
      DB.board_reports = DB.board_reports || [];
      const ex = DB.board_reports.find(r => r.entity===ent && r.period===date), title = fd.title || `${s} board report, ${fmtD(date)}`;
      if (ex) Object.assign(ex, { title, data, publishedAt:new Date().toISOString() });
      else DB.board_reports.push({ id:uid('BR'), entity:ent, period:date, title, data, publishedAt:new Date().toISOString() }); });
}
function delBoardReport(id){ if (!canPublishBoard() || !confirm('Remove this report? Board members will no longer see it.')) return; DB.board_reports = (DB.board_reports||[]).filter(r => r.id !== id); save(); render(); }
function boardAdminCard(){
  const ent = BOARD.ent, s = BOARD_SHORT[ent], reps = (DB.board_reports||[]).filter(r => r.entity===ent).sort((a,b) => b.period.localeCompare(a.period));
  const logins = (DB.boardLogins||[]).filter(u => (u.entities||[]).includes(ent));
  return `<h3 style="margin:22px 0 8px">${s} board access</h3><div class="grid g2">
  <div class="card"><h3>Published to the ${s} board</h3><table><tr><th>Report</th><th class="n">Outstanding</th><th>Published</th><th></th></tr>
    ${reps.map(r => `<tr><td>${esc(r.title||r.period)}</td><td class="n">${$0(r.data?.lending?.out||0)}</td><td class="small">${r.publishedAt?fmtD(String(r.publishedAt).slice(0,10)):'just now'}</td>
      <td style="white-space:nowrap"><a class="btn sm" href="#/board-view/${ent}/${esc(r.id)}">View</a>${canPublishBoard()?` <button class="btn sm" onclick="delBoardReport('${esc(r.id)}')">Remove</button>`:''}</td></tr>`).join('') || `<tr><td colspan=4 class="muted">Nothing published yet. ${s} board members see an empty page until you publish.</td></tr>`}</table></div>
  <div class="card"><div class="row" style="justify-content:space-between"><h3>${s} board logins</h3>${CLOUD&&isAdmin()?`<button class="btn sm pri" onclick="inviteBoard()">Invite board member…</button>`:''}</div>
    <p class="small muted" style="margin-top:0">Board members see only published reports for the boards checked here. Someone on both boards can switch between them.</p>
    <table><tr><th>Member</th><th>Boards</th><th></th></tr>
    ${logins.map(u => `<tr><td>${esc(u.name||'')}<div class="small muted">${esc(u.email)}</div></td><td>${(u.entities||[]).map(e => lenderPill(e)).join(' ')} ${pill(u.active?'Active':'Invited', u.active?'p-ok':'p-mute')}</td>
      <td>${CLOUD&&isAdmin()?`<button class="btn sm" onclick="inviteBoard('${esc(u.email)}')">Change…</button>`:''}</td></tr>`).join('') || `<tr><td colspan=3 class="muted">${CLOUD?'No board logins yet.':'Board logins work on the hosted portal.'}</td></tr>`}</table>
    <p class="small"><a href="#/board-view/${ent}">Preview what an ${s} board member sees →</a></p></div></div>`;
}
async function loadBoardLogins(){
  if (!CLOUD || !canSeeBoard() || DB.boardLogins) return;
  const [u, i] = await Promise.all([sb.from('board_users').select('*'), sb.from('board_invites').select('*')]);
  if (u.error || i.error) { DB.boardLogins = []; return; }
  const users = u.data.map(rowIn), inv = i.data.map(rowIn).filter(x => !users.some(y => y.email.toLowerCase()===x.email.toLowerCase()));
  DB.boardLogins = users.map(x => ({ ...x, active:true })).concat(inv.map(x => ({ ...x, active:false })));
  if ((location.hash||'').startsWith('#/board')) render();
}
function inviteBoard(email){
  if (!isAdmin()) return;
  const prev = email ? (DB.boardLogins||[]).find(u => u.email.toLowerCase()===email.toLowerCase()) : null, ents = prev ? prev.entities : [BOARD.ent];
  const ck = (e) => `<label style="flex-direction:row;align-items:center;gap:6px;color:var(--ink)"><input type="checkbox" name="b_${e}" ${ents.includes(e)?'checked':''} style="width:auto"> ${BOARD_ENT[e]} board</label>`;
  openDlg(prev ? 'Change board access' : 'Invite a board member', F('email','Email',prev?.email||'','email','required') + F('name','Name',prev?.name||'') + ck('AEV') + ck('AHE') +
    '<p class="small muted" style="grid-column:1/-1">They get an email with a one-time link to set a password. They will see only the reports you publish for the boards checked, nothing about individual borrowers. Use an address that is not a staff or lender login.</p>',
    async fd => { const entities = ['AEV','AHE'].filter(e => fd['b_'+e]);
      if (!entities.length) { alert('Check at least one board.'); return; }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((fd.email||'').trim())) { alert('Enter a valid email.'); return; }
      const { data, error } = await sb.functions.invoke('invite-staff', { body:{ email:fd.email.trim().toLowerCase(), role:'board', fullName:fd.name||'', entities } });
      let m = data?.message; if (error){ try { m = (await error.context.json()).error; } catch(e){ m = error.message; } }
      alert(m || 'Done.'); DB.boardLogins = null; loadBoardLogins(); });
}

/* ---------- board member view (and the staff preview at #/board-view/<entity>[/<reportId>]) ---------- */
function boardMode(){
  const h = (location.hash || '#/').slice(1).split('/').filter(Boolean);
  if (CLOUD && ME && ME.board) return { data:ME.board, rep:h[0]==='r' ? h[1] : null };
  if (h[0]==='board-view' && BOARD_ENT[h[1]] && (!CLOUD || (ME && ME.staff)) && canSeeBoard())
    return { data:{ me:{ name:'', entities:[h[1]] }, reports:(DB.board_reports||[]).filter(r => r.entity===h[1]) }, rep:h[2] || null, preview:h[1] };
  return null;
}
let BOARD_VIEW_ENT = null;
function boardViewEnt(e){ BOARD_VIEW_ENT = e; location.hash = '#/'; render(); }
function vBoardPortal(bm){
  boardCSS();
  const BD = bm.data, ents = (BD.me.entities||[]).filter(e => BOARD_ENT[e]);
  if (!ents.length) return '<div class="card"><h3>No board access yet</h3><p class="muted">Your login is not linked to a board. Contact AEV staff.</p></div>';
  const reps = (BD.reports || []).filter(r => ents.includes(r.entity)), byRep = bm.rep && reps.find(r => r.id===bm.rep);
  const ent = byRep ? byRep.entity : (ents.includes(BOARD_VIEW_ENT) ? BOARD_VIEW_ENT : ents[0]);
  const mine = reps.filter(r => r.entity===ent).sort((a,b) => String(b.period).localeCompare(String(a.period)));
  const r = byRep || mine[0], d = r && r.data, s = BOARD_SHORT[ent], pub = r && (r.publishedAt || r.published_at);
  const base = bm.preview ? `#/board-view/${ent}/` : '#/r/';
  return `<div class="brd">
  ${bm.preview?`<div class="banner noprint">Preview: this is what an ${s} board member sees after signing in. Only published ${s} reports appear. <a href="#/board">← Back to the live report</a></div>`:''}
  <div class="bhead"><div><h2>${esc(BOARD_ENT[ent])} · Board report</h2><p class="bsub">${d?`As of ${fmtD(d.asOf)}${pub?' · published '+fmtD(String(pub).slice(0,10)):''}`:'No report published yet'}</p></div>
    <div class="row noprint">${mine.length>1?`<select onchange="location.hash='${base}'+this.value">${mine.map(x => `<option value="${esc(x.id)}" ${r&&x.id===r.id?'selected':''}>${esc(x.title||x.period)}</option>`).join('')}</select>`:''}
      ${d?'<button class="btn sm" onclick="boardPresent()">Present full screen</button><button class="btn sm" onclick="print()">Print / PDF</button>':''}</div></div>
  ${bm.preview ? '' : boardTabs(ents, ent, 'boardViewEnt')}
  ${d && d.note ? `<div class="banner">${esc(d.note)}</div>` : ''}
  ${d ? boardReportHTML(d) : `<div class="card"><p class="muted">The ${s} board report has not been published yet. Staff publish it ahead of each board meeting.</p></div>`}
  </div>`;
}
