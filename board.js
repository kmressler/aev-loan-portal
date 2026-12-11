/* ---------- Board view (#/board) ----------
   Strategic, aggregate figures for the AEV board: lending deployed, capital partners, portfolio health
   in one line, pipeline by stage and impact. Built for staff to present on screen or print into the board packet.
   Board members do not sign in. Nothing here names a borrower, and aging buckets, collections, promises to pay,
   salaries, credit scores and internal notes stay on the staff pages.
   Depends on globals from index.html (DB, TODAY, asOf, ledger, portData, pipeItems, booksOn, capBal, CAPTYPE, kpi, $0, pct, esc, fmtD)
   and, when loaded, impact.js (impactSnapshot, vImpactSummary, hbar). */
let BOARD = { ent:'AEV', date:'' };
const canSeeBoard = () => hasRole('admin','manager','editor','viewer');
const BOARD_ENT = { AEV:'AEV', AHE:'AHE Catalytic Fund', all:'AEV and AHE (for reference)' };

function boardData(ent, date){
  return asOf(date, () => {
    const inE = e => ent==='all' || e===ent, yr = TODAY.slice(0,4);
    // Every loan that has closed by the date, on the books it sits on at that date (an AHE loan assigned to AEV counts for AEV).
    const made = DB.loans.filter(l => l.closingDate && T(l.closingDate) <= T(TODAY) && ['active','paidoff','default','chargedoff'].includes(l.status) && inE(booksOn(l, TODAY)))
      .map(l => ({ l, g:ledger(l) }));
    const deployed = made.reduce((t,x) => t + x.g.disbursed, 0);
    const people = new Set(made.map(x => x.l.borrowerId)).size;
    const years = {};
    made.forEach(x => { const y = x.l.closingDate.slice(0,4); years[y] = years[y] || { y, n:0, amt:0 }; years[y].n++;
      (x.l.advances||[]).forEach(a => { const ay = a.date.slice(0,4); years[ay] = years[ay] || { y:ay, n:0, amt:0 }; years[ay].amt += a.amount; }); });
    let run = 0; const byYear = Object.values(years).sort((a,b) => a.y.localeCompare(b.y)).map(r => (run += r.amt, { ...r, cum:run }));
    const prods = {};
    made.forEach(x => { const k = product(x.l.productId)?.name || 'Other'; prods[k] = prods[k] || { k, n:0, amt:0, out:0 }; prods[k].n++; prods[k].amt += x.g.disbursed; if (x.l.status==='active') prods[k].out += x.g.principal; });
    const thisYear = made.filter(x => x.l.closingDate.startsWith(yr));
    const repaid = made.filter(x => x.l.status==='paidoff').length;
    const P = portData(ent);
    // Capital partners, one row per funder. Reserve grants are listed too: they are partners even though they are not loan capital.
    const partners = {};
    P.caps.forEach(x => { const k = x.c.funder || x.c.name; const p = partners[k] = partners[k] || { k, types:new Set(), committed:0, onHand:0, estimated:false, ents:new Set() };
      p.types.add(x.k[0]); p.committed += x.c.amount||0; p.onHand += x.out; p.estimated = p.estimated || !!x.c.estimated; p.ents.add(x.c.entity); });
    const committed = P.caps.reduce((t,x) => t + (x.c.amount||0), 0);
    return { ent, asOf:TODAY, yr, made, deployed, people, byYear, prods:Object.values(prods).sort((a,b) => b.amt-a.amt), thisYear, repaid, P,
      partners:Object.values(partners).sort((a,b) => b.committed-a.committed), committed,
      impact: (typeof impactSnapshot === 'function') ? (() => { try { return impactSnapshot({ entity:ent, asOf:TODAY, audience:'board' }); } catch(e){ console.error(e); return null; } })() : null };
  });
}
function boardPipeline(){
  const keep = PIPE.owner; PIPE.owner = 'all';
  try { const open = pipeItems().filter(x => STAGES.some(([k]) => k===x.stage));
    return { open, byStage: STAGES.map(([k,t]) => { const s = open.filter(x => x.stage===k); return { k, t, n:s.length, amt:s.reduce((a,x)=>a+x.amount,0) }; }),
      req: open.reduce((t,x)=>t+x.amount,0), weighted: open.reduce((t,x)=>t+x.amount*x.prob/100,0) }; }
  finally { PIPE.owner = keep; }
}
function boardCSS(){ if (document.getElementById('board-css')) return; const s = document.createElement('style'); s.id = 'board-css';
  s.textContent = `.brd h3.bsec{margin:22px 0 8px;font-size:16px;color:var(--deep)}.brd .bhead{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap}
  .brd .bsub{color:var(--muted);margin:-8px 0 12px}.brd .bbar{display:inline-block;height:10px;border-radius:3px;background:var(--brand);vertical-align:middle}
  body.present header{display:none}body.present main{max-width:1400px;padding:28px 40px}body.present .brd .kpi .v{font-size:30px}
  @media print{.brd .card,.brd .grid{break-inside:avoid}.brd h3.bsec{break-after:avoid}.brd .kpi .v{font-size:20px}}`;
  document.head.appendChild(s); }
function boardPresent(){ const on = !document.body.classList.contains('present'); document.body.classList.toggle('present', on);
  try { if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen(); else if (!on && document.fullscreenElement) document.exitFullscreen(); } catch(e){} }
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('present'); });

function vBoard(){
  if (!canSeeBoard()) return '<p>Not available for your role.</p>';
  boardCSS();
  const ent = BOARD.ent, date = BOARD.date && T(BOARD.date) < T(TODAY) ? BOARD.date : TODAY, past = date !== TODAY;
  const B = boardData(ent, date), P = B.P, Pp = past ? null : boardPipeline();
  const tab = e => `<a href="#" class="${ent===e?'on':''}" onclick="BOARD.ent='${e}';render();return false">${BOARD_ENT[e]}</a>`;
  const maxY = Math.max(1, ...B.byYear.map(r => r.amt)), maxP = Math.max(1, ...B.prods.map(r => r.amt));
  const bar = (v, max) => `<span class="bbar" style="width:${Math.max(2, Math.round(120*v/max))}px"></span>`;
  const est = B.partners.some(p => p.estimated);
  return `<div class="brd">
  <div class="bhead"><div><h2>Board report</h2><p class="bsub">${esc(BOARD_ENT[ent])} · as of ${fmtD(date)}</p></div>
    <div class="row noprint"><label class="small muted">As of <input type="date" value="${date}" max="${TODAY}" onchange="BOARD.date=this.value;render()"></label>
      ${past?`<button class="btn sm" onclick="BOARD.date='';render()">Today</button>`:''}<button class="btn sm" onclick="boardPresent()">Present full screen</button><button class="btn sm pri" onclick="print()">Print / PDF</button></div></div>
  <div class="tabs noprint">${tab('AEV')}${tab('AHE')}${tab('all')}</div>
  ${ent==='all'?'<div class="banner">AEV and AHE keep separate books. The combined view is for reference only and should not be reported as one fund.</div>':''}
  <div class="banner noprint">For the board: totals only. Borrower names, aging, collections, salaries and credit data are not on this page. Staff present it or print it for the board packet; board members do not sign in.</div>

  <h3 class="bsec">Lending deployed</h3>
  <div class="grid g4">
    ${kpi('Total lending deployed', $0(B.deployed), `Since inception · ${B.made.length} loan${B.made.length===1?'':'s'}`)}
    ${kpi('Businesses and borrowers served', B.people, `${B.repaid} loan${B.repaid===1?'':'s'} repaid in full`)}
    ${kpi('Principal outstanding', $0(P.out), `${P.act.length} active loan${P.act.length===1?'':'s'} · ${pct(P.wRate)} average rate`)}
    ${kpi('Loans closed in '+B.yr, B.thisYear.length, $0(B.thisYear.reduce((t,x)=>t+x.l.amount,0)))}
  </div>
  <div class="grid g2">
    <div class="card"><h3>By year</h3><table><tr><th>Year</th><th class="n">Loans closed</th><th class="n">Dollars lent</th><th></th><th class="n">Cumulative</th></tr>
      ${B.byYear.map(r => `<tr><td>${r.y}</td><td class="n">${r.n}</td><td class="n">${$0(r.amt)}</td><td>${bar(r.amt, maxY)}</td><td class="n">${$0(r.cum)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No loans closed yet.</td></tr>'}</table>
      <p class="small muted">Dollars lent counts each advance in the year it went out, so a line of credit can add to a later year.</p></div>
    <div class="card"><h3>By product</h3><table><tr><th>Product</th><th class="n">Loans</th><th class="n">Dollars lent</th><th></th><th class="n">Outstanding</th></tr>
      ${B.prods.map(r => `<tr><td>${esc(r.k)}</td><td class="n">${r.n}</td><td class="n">${$0(r.amt)}</td><td>${bar(r.amt, maxP)}</td><td class="n">${$0(r.out)}</td></tr>`).join('') || '<tr><td colspan=5 class="muted">No loans yet.</td></tr>'}</table></div>
  </div>

  <h3 class="bsec">Capital and partners</h3>
  <div class="grid g4">
    ${kpi('Capital committed', $0(B.committed), `${B.partners.length} partner${B.partners.length===1?'':'s'}`)}
    ${kpi('Capital on hand', $0(P.capTot), `${$0(P.lendCap)} available for lending`)}
    ${kpi('Lending capital deployed', pct(P.lendCap?P.out/P.lendCap*100:0,0), `${$0(Math.max(0,P.lendCap-P.out))} not yet lent`)}
    ${kpi('Cost of funds', pct(P.cost), `Spread over it: ${pct(P.wRate - P.cost)}`, P.wRate - P.cost < 0 ? 'var(--bad)' : '')}
  </div>
  ${est?'<div class="flag noprint">Some partner figures are marked estimated on the Portfolio page. Confirm them before this goes in the board packet.</div>':''}
  <div class="card"><h3>Capital partners</h3><table><tr><th>Partner</th><th>Type</th><th class="n">Committed</th><th class="n">On hand / outstanding</th>${ent==='all'?'<th>Books</th>':''}</tr>
    ${B.partners.map(p => `<tr><td><b>${esc(p.k)}</b>${p.estimated?' <span class="pill p-warn">estimated</span>':''}</td><td class="small">${esc([...p.types].join(', '))}</td><td class="n">${$0(p.committed)}</td><td class="n">${$0(p.onHand)}</td>${ent==='all'?`<td>${[...p.ents].map(lenderPill).join(' ')}</td>`:''}</tr>`).join('') || `<tr><td colspan=5 class="muted">No capital sources recorded yet. Add them on the Portfolio page.</td></tr>`}</table></div>

  <h3 class="bsec">Portfolio health</h3>
  <div class="grid g4">
    ${kpi('Loans current', pct(P.out?(P.out-P.par30)/P.out*100:100,0), 'Share of principal not more than 30 days past due', P.par30?'var(--warn)':'var(--ok)')}
    ${kpi('Portfolio at risk, 30+ days', pct(P.out?P.par30/P.out*100:0,1), `90+ days: ${pct(P.out?P.par90/P.out*100:0,1)}`, P.par30?'var(--bad)':'var(--ok)')}
    ${kpi('Loan loss reserve', $0(P.reserve), `${pct(P.out?P.reserve/P.out*100:0,1)} of outstanding${ent!=='all'?` · target ${$0(P.target)}`:''}`, ent!=='all'&&P.reserve<P.target?'var(--warn)':'')}
    ${kpi('Net charge-offs, to date', $0(P.nco), 'Charge-offs less recoveries')}
  </div>
  <p class="small muted">Headline figures only. Loan-level status, aging and collections are reported by staff.</p>

  <h3 class="bsec">Pipeline</h3>
  ${Pp ? `<div class="grid g4">
    ${kpi('Open opportunities', Pp.open.length, `${$0(Pp.req)} requested`)}
    ${kpi('Weighted pipeline', $0(Pp.weighted), 'By likelihood at each stage')}
    ${kpi('Underwriting or approved', Pp.byStage.filter(s => ['underwriting','approved'].includes(s.k)).reduce((t,s)=>t+s.n,0), $0(Pp.byStage.filter(s => ['underwriting','approved'].includes(s.k)).reduce((t,s)=>t+s.amt,0)))}
    ${kpi('Early stage', Pp.byStage.filter(s => ['lead','contacted','intake'].includes(s.k)).reduce((t,s)=>t+s.n,0), 'Leads, contacted and intake done')}
  </div>
  <div class="card"><h3>By stage</h3><table><tr><th>Stage</th><th class="n">Opportunities</th><th class="n">Requested</th></tr>
    ${Pp.byStage.map(s => `<tr><td>${esc(s.t)}</td><td class="n">${s.n}</td><td class="n">${$0(s.amt)}</td></tr>`).join('')}</table>
    <p class="small muted">The pipeline covers all prospects, before they are assigned to AEV or AHE books.</p></div>`
  : '<p class="muted">The pipeline is shown for today only. Clear the date to see it.</p>'}

  <h3 class="bsec">Impact</h3>
  ${B.impact && typeof vImpactSummary === 'function' ? vImpactSummary(B.impact) + '<p class="small muted">Every loan closed through the report date. Sectors with fewer than 3 loans are not shown, so no single business can be picked out.</p>' : '<p class="muted">Impact figures will appear here once impact data is recorded.</p>'}

  <p class="small muted" style="margin-top:18px">Prepared ${fmtD(TODAY)} from the AEV loan servicing records. Figures are unaudited.</p>
  </div>`;
}
