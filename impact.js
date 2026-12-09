/* =====================================================================
   AEV Loan Portal: impact reporting
   Loaded before the main script. Everything here is a function or a constant; the main script's
   helpers (DB, esc, fmtD, $0, T, TODAY, byId, borrower, lender, product, uid, save, render, F, S, TA, dlg)
   are used only when these functions run.
   Spec: "AEV impact reporting: metrics and data collection" (Dec 9, 2026).
   Data: impact_profiles (id = borrower id), impact_checkins, credit_scores (staff-only RLS),
   settings key 'impact' (criteria, wage tiers, FTE rules). Migration supabase/011_impact.sql.
   ===================================================================== */
"use strict";
window.IMPACT_TABLES = ['impact_profiles','impact_checkins','credit_scores'];

/* ---------- reference lists ---------- */
const NAICS_SECTORS = { '11':'Agriculture, forestry, fishing','21':'Mining, oil and gas','22':'Utilities','23':'Construction','31':'Manufacturing','32':'Manufacturing','33':'Manufacturing',
  '42':'Wholesale trade','44':'Retail trade','45':'Retail trade','48':'Transportation and warehousing','49':'Transportation and warehousing','51':'Information','52':'Finance and insurance',
  '53':'Real estate, rental and leasing','54':'Professional, scientific, technical','55':'Management of companies','56':'Administrative and support, waste','61':'Educational services',
  '62':'Health care and social assistance','71':'Arts, entertainment, recreation','72':'Accommodation and food services','81':'Other services (repair, personal, nonprofit)','92':'Public administration' };
const naicsSector = code => { const s = String(code||'').replace(/\D/g,'').slice(0,2); return s && NAICS_SECTORS[s] ? s : ''; };
const FOCUS = ['Food and hospitality','Health and wellness','Child care and education','Housing and real estate','Arts and culture','Main Street retail','Trades and construction','Nonprofit services','Professional services','Manufacturing'];
const JOBCAT = ['Management and business','Professional and technical','Health care','Food service','Retail and sales','Office and administrative','Construction and trades','Production and manufacturing','Transportation and warehousing','Personal care and other services'];
const CHECKIN_KIND = { intake:'Intake', closing:'Closing', annual:'Annual check-in', payoff:'Payoff or exit', other:'Other update' };
const CREDIT_BANDS = [['none','No score'],['lt580','Under 580'],['580','580 to 669'],['670','670 to 739'],['740','740 to 799'],['800','800 and up']];
const creditBand = s => s == null ? 'none' : s < 580 ? 'lt580' : s < 670 ? '580' : s < 740 ? '670' : s < 800 ? '740' : '800';
const YN = [['','Not known'],['yes','Yes'],['no','No']];
const IMPACT_LOAN_STATUSES = ['active','paidoff','default','chargedoff'];

/* ---------- settings ---------- */
const IMPACT_DEFAULT = {
  tiers: [15, 28.04, 37.55],              // hourly thresholds between tiers 1|2, 2|3, 3|4
  tierLabels: ['Below $15','Approaching living wage','Living wage','Family-supporting wage'],
  wageSource: 'MIT Living Wage Calculator, Chester County PA, 2026 data (updated Feb 15, 2026): $28.04 one adult; $37.55 two working adults, two children',
  ptFTE: 0.5, includeOwners: true, leadDays: 30, overdueDays: 60, target: 60,
  municipalities: ['City of Coatesville','South Coatesville','Modena','Caln Township','Valley Township','East Fallowfield Township','West Brandywine Township','Sadsbury Township','West Caln Township'],
  criteria: [
    { id:'cdfi_tm', name:'CDFI target market', official:true, active:true, match:'any', desc:'Investment area census tract, low-income owned, or an approved other targeted population. Drives the official target market percentage (60% by number and by dollars).',
      rules:[{field:'investmentArea',op:'is'},{field:'lowIncomeOwned',op:'is'},{field:'otp',op:'is'}] },
    { id:'coatesville', name:'Coatesville area borrower', active:true, match:'all', desc:'Business located in one of the municipalities listed in impact settings.', rules:[{field:'inTargetGeo',op:'is'}] },
    { id:'living_wage', name:'Living wage jobs', active:true, match:'all', desc:'At least one job (FTE) paying a living wage or more at the latest check-in.', rules:[{field:'livingWageJobs',op:'gte',value:'1'}] },
    { id:'mwbe', name:'Minority or women owned', active:true, match:'any', desc:'51% or more owned or controlled by people of color or by women.', rules:[{field:'minorityOwned',op:'is'},{field:'womenOwned',op:'is'}] },
    { id:'credit_building', name:'Credit building', active:true, match:'all', desc:'Average owner credit score up 20 points or more since the first score on file.', rules:[{field:'creditChange',op:'gte',value:'20'}] },
  ],
};
const IMP = () => { const s = DB.impactSettings || {}; return Object.assign({}, IMPACT_DEFAULT, s, { criteria: s.criteria || IMPACT_DEFAULT.criteria }); };
const setIMP = patch => { DB.impactSettings = Object.assign({}, IMP(), patch); save(); render(); };

/* ---------- permissions ---------- */
const roleIs = (...r) => !CLOUD || !!(ME && ME.staff && r.includes(ME.staff.role));
const canSeeImpact = () => roleIs('admin','manager','editor','viewer','bdo');
const canEditImpact = () => roleIs('admin','manager','editor','bdo');
const canSeeCredit = () => roleIs('admin','manager','editor','bdo');
const canEditImpactSettings = () => roleIs('admin','manager','editor');

/* ---------- data access ---------- */
const IPROF = () => DB.impact_profiles || (DB.impact_profiles = []);
const ICHK = () => DB.impact_checkins || (DB.impact_checkins = []);
const ICRED = () => DB.credit_scores || (DB.credit_scores = []);
const profileRow = bid => IPROF().find(p => p.id === bid);
const checkinsFor = lid => ICHK().filter(c => c.loanId === lid).sort((a,b) => T(a.date) - T(b.date) || (a.kind==='intake'?-1:0));
const creditsFor = bid => ICRED().filter(c => c.borrowerId === bid).sort((a,b) => T(a.date) - T(b.date));
const impactLoans = () => DB.loans.filter(l => IMPACT_LOAN_STATUSES.includes(l.status) && l.closingDate);

// Profile as of a date: the borrower's profile, then any location or ownership changes recorded on check-ins up to that date.
function profileAsOf(l, asof){
  const p = Object.assign({}, profileRow(l.borrowerId)?.data || {});
  for (const c of checkinsFor(l.id)) if (T(c.date) <= T(asof) && c.data?.profile) for (const [k,v] of Object.entries(c.data.profile)) if (v !== '' && v != null) p[k] = v;
  return p;
}
const tierOf = (job, I) => { if (job.tier) return +job.tier; const w = parseFloat(job.wage); if (!isFinite(w)) return 0; const t = I.tiers; return w < t[0] ? 1 : w < t[1] ? 2 : w < t[2] ? 3 : 4; };
const jobFTE = (j, I) => (+j.count || 0) * (j.ft === 'pt' ? I.ptFTE : j.ft === 'seasonal' ? ((+j.months||0)/12) : 1);
function jobStats(c, I){
  if (!c) return null;
  const jobs = c.data?.jobs || [], s = { fte:0, ownerFTE:0, staffFTE:0, byTier:[0,0,0,0,0], byCat:{}, benefits:0, livingWage:0, headcount:0 };
  for (const j of jobs){ const f = jobFTE(j, I); if (!f) continue;
    if (j.owner) s.ownerFTE += f; else s.staffFTE += f;
    if (j.owner && !I.includeOwners) continue;
    s.fte += f; s.headcount += (+j.count||0); s.byTier[tierOf(j,I)] += f; s.byCat[j.category||'Not given'] = (s.byCat[j.category||'Not given']||0) + f;
    if (j.benefits) s.benefits += f; if (tierOf(j,I) >= 3) s.livingWage += f; }
  return s;
}
// Baseline: closing check-in, else the earliest intake, else the earliest check-in.
function baselineCheckin(lid){ const cs = checkinsFor(lid).filter(c => (c.data?.jobs||[]).length);
  return cs.filter(c=>c.kind==='closing')[0] || cs.filter(c=>c.kind==='intake')[0] || cs[0] || null; }
function latestCheckin(lid, asof){ const cs = checkinsFor(lid).filter(c => T(c.date) <= T(asof) && (c.data?.jobs||[]).length); return cs[cs.length-1] || null; }
function latestData(lid, asof, key){ const cs = checkinsFor(lid).filter(c => T(c.date) <= T(asof) && c.data && c.data[key] !== undefined && c.data[key] !== ''); return cs.length ? cs[cs.length-1].data[key] : undefined; }

// Credit per person: first score on file vs latest on or before the date. Only the same model is compared.
function creditStats(bid, asof){
  if (!canSeeCredit()) return null;
  const people = {};
  for (const c of creditsFor(bid)) if (T(c.date) <= T(asof)) (people[c.person] = people[c.person] || []).push(c);
  const out = Object.entries(people).map(([person, cs]) => { const first = cs[0], last = cs[cs.length-1];
    const comparable = first !== last && first.score != null && last.score != null && (!first.model || !last.model || first.model === last.model);
    return { person, first, last, change: comparable ? last.score - first.score : null, becameScoreable: first.score == null && last.score != null, modelSwitch: first.model && last.model && first.model !== last.model }; });
  const ch = out.filter(x => x.change != null);
  return { people: out, avgChange: ch.length ? ch.reduce((t,x)=>t+x.change,0)/ch.length : null, latestAvg: out.filter(x=>x.last.score!=null).length ? out.filter(x=>x.last.score!=null).reduce((t,x)=>t+x.last.score,0)/out.filter(x=>x.last.score!=null).length : null };
}

/* ---------- metrics for one loan on a date ---------- */
function loanImpact(l, asof){
  const I = IMP(), base = baselineCheckin(l.id), cur = latestCheckin(l.id, asof);
  const bs = jobStats(base, I), cs = jobStats(cur, I);
  const p = profileAsOf(l, asof);
  const m = { l, p, base, cur, bs, cs,
    fte: cs ? cs.fte : null, baseFTE: bs ? bs.fte : null,
    retained: bs && cs ? Math.min(bs.fte, cs.fte) : null,
    created: bs && cs ? Math.max(0, cs.fte - bs.fte) : null,
    lost: bs && cs ? Math.max(0, bs.fte - cs.fte) : null,
    projected1: num(latestData(l.id, asof, 'projected1')), projected3: num(latestData(l.id, asof, 'projected3')),
    revenue: num(latestData(l.id, asof, 'revenue')), baseRevenue: num(base?.data?.revenue),
    operating: latestData(l.id, asof, 'operating'), leveraged: num(latestData(l.id, asof, 'leveraged')),
    credit: creditStats(l.borrowerId, asof) };
  return m;
}
const num = v => v === undefined || v === null || v === '' || !isFinite(+v) ? null : +v;

/* ---------- criteria engine (staff-defined, stored in settings) ---------- */
const yes = v => v === 'yes' ? true : v === 'no' ? false : null;
const IFIELDS = {
  investmentArea: { label:'Census tract is a CDFI investment area', type:'bool', get:m => yes(m.p.investmentArea) },
  lowIncomeOwned: { label:'Low-income owned or controlled', type:'bool', get:m => yes(m.p.lowIncomeOwned) },
  otp:            { label:'Owner is in an approved other targeted population', type:'bool', get:m => m.p.otp ? true : (m.p.otpChecked==='yes' ? false : null) },
  minorityOwned:  { label:'Minority owned or controlled', type:'bool', get:m => yes(m.p.minorityOwned) },
  womenOwned:     { label:'Women owned or controlled', type:'bool', get:m => yes(m.p.womenOwned) },
  veteranOwned:   { label:'Veteran owned', type:'bool', get:m => yes(m.p.veteranOwned) },
  startup:        { label:'Start-up (under 2 years old at closing)', type:'bool', get:m => m.p.stage ? m.p.stage==='startup' : null },
  inTargetGeo:    { label:'Located in an AEV target municipality', type:'bool', get:m => m.p.municipality ? IMP().municipalities.map(x=>x.toLowerCase()).includes(String(m.p.municipality).toLowerCase()) : null },
  municipality:   { label:'Municipality', type:'text', get:m => m.p.municipality || null },
  naicsSector:    { label:'NAICS sector (2-digit code)', type:'text', get:m => naicsSector(m.p.naics) || null },
  focus:          { label:'AEV focus area', type:'list', get:m => m.p.focus && m.p.focus.length ? m.p.focus : null },
  borrowerType:   { label:'Borrower type (business, nonprofit, individual)', type:'text', get:m => m.p.borrowerType || null },
  fte:            { label:'Jobs now (FTE)', type:'num', get:m => m.fte },
  jobsCreated:    { label:'Jobs created since baseline (FTE)', type:'num', get:m => m.created },
  jobsRetained:   { label:'Jobs retained since baseline (FTE)', type:'num', get:m => m.retained },
  livingWageJobs: { label:'Living wage jobs now (FTE, tier 3 or 4)', type:'num', get:m => m.cs ? m.cs.livingWage : null },
  livingWageShare:{ label:'Share of jobs at living wage (%)', type:'num', get:m => m.cs && m.cs.fte ? 100*m.cs.livingWage/m.cs.fte : null },
  benefitsJobs:   { label:'Jobs with health insurance (FTE)', type:'num', get:m => m.cs ? m.cs.benefits : null },
  operating:      { label:'Business still operating', type:'bool', get:m => yes(m.operating) },
  creditChange:   { label:'Average credit score change since first score (points)', type:'num', get:m => m.credit ? m.credit.avgChange : null },
  creditScore:    { label:'Average latest credit score', type:'num', get:m => m.credit ? m.credit.latestAvg : null },
  product:        { label:'Loan product', type:'text', get:m => product(m.l.productId)?.name || null },
  lender:         { label:'Lender of record (AEV or AHE)', type:'text', get:m => m.l.lender },
  amount:         { label:'Loan amount ($)', type:'num', get:m => m.l.amount/100 },
};
const OPS = { bool:[['is','is yes'],['not','is no']], num:[['gte','is at least'],['lte','is at most'],['eq','equals']], text:[['eq','is'],['ne','is not'],['in','is one of (comma separated)']], list:[['contains','includes'],['in','includes any of (comma separated)']] };
function evalRule(r, m){
  const f = IFIELDS[r.field]; if (!f) return null;
  if (f.type === 'credit' || (['creditChange','creditScore'].includes(r.field) && !canSeeCredit())) return null;
  const v = f.get(m); if (v === null || v === undefined) return null;
  const list = String(r.value||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  switch (r.op){
    case 'is': return v === true; case 'not': return v === false;
    case 'gte': return +v >= +r.value; case 'lte': return +v <= +r.value; case 'eq': return f.type==='num' ? +v === +r.value : String(v).toLowerCase() === String(r.value||'').toLowerCase();
    case 'ne': return String(v).toLowerCase() !== String(r.value||'').toLowerCase();
    case 'in': return Array.isArray(v) ? v.some(x => list.includes(String(x).toLowerCase())) : list.includes(String(v).toLowerCase());
    case 'contains': return Array.isArray(v) && v.map(x=>String(x).toLowerCase()).includes(String(r.value||'').toLowerCase());
  }
  return null;
}
// true = qualifies, false = does not, null = not enough data to tell
function evalCriterion(c, m){
  const rs = (c.rules||[]).map(r => evalRule(r, m)); if (!rs.length) return null;
  if (c.match === 'all') return rs.includes(false) ? false : rs.includes(null) ? null : true;
  return rs.includes(true) ? true : rs.includes(null) ? null : false;
}
const activeCriteria = () => IMP().criteria.filter(c => c.active !== false);
const officialCriterion = () => activeCriteria().find(c => c.official) || activeCriteria()[0];

// Life tracker: each criterion re-evaluated at closing, at every check-in and credit entry, and today.
function lifeTracker(l){
  const evs = checkinsFor(l.id).some(c => c.kind==='closing' && c.date===l.closingDate) ? [] : [{ date:l.closingDate, what:'Loan closed' }];
  for (const c of checkinsFor(l.id)) evs.push({ date:c.date, what:CHECKIN_KIND[c.kind]||c.kind, checkin:c });
  if (canSeeCredit()) for (const c of creditsFor(l.borrowerId)) evs.push({ date:c.date, what:`Credit score for ${c.person}` });
  for (const s of DB.sessions.filter(s => s.loanId===l.id)) evs.push({ date:s.date, what:'Development services session' });
  const end = l.status==='paidoff' && l.paidOffDate ? l.paidOffDate : TODAY;
  evs.push({ date:end, what: end===TODAY ? 'Today' : 'Paid off' });
  const crit = activeCriteria();
  const rows = evs.filter(e => e.date && T(e.date) >= T(l.closingDate) - 365*864e5 && T(e.date) <= T(TODAY)).sort((a,b) => T(a.date)-T(b.date))
    .map(e => { const m = loanImpact(l, e.date); return { ...e, m, res: crit.map(c => evalCriterion(c, m)) }; });
  return { crit, rows };
}

/* ---------- check-in schedule ---------- */
function checkinDue(l){
  if (l.status !== 'active') return null;
  const I = IMP(), last = checkinsFor(l.id).filter(c => ['annual','closing','payoff'].includes(c.kind) || c.kind==='intake').pop();
  const anchor = l.closingDate; if (!anchor) return null;
  // next anniversary after the last annual check-in (or after closing)
  const lastAnnual = checkinsFor(l.id).filter(c => c.kind==='annual').pop();
  let k = 1, due;
  for (;; k++){ const [y,mo,d] = anchor.split('-').map(Number); due = iso(Date.UTC(y+k, mo-1, d));
    if (!lastAnnual || T(due) > T(lastAnnual.date) + 180*864e5) break; }
  const daysTo = days(TODAY, due);
  if (daysTo > I.leadDays) return { due, state:'later', daysTo, last };
  if (daysTo >= -I.overdueDays) return { due, state: daysTo >= 0 ? 'due' : 'late', daysTo, last };
  return { due, state:'overdue', daysTo, last };
}

/* ---------- aggregate for a period (used by the dashboard, CSV and lender reports) ---------- */
// opts: { from, to, lender: 'all'|'AEV'|'AHE', scope: 'closed'|'outstanding', at: 'end'|'closing' }
function impactAggregate(opts){
  opts = Object.assign({ from:'2023-01-01', to:TODAY, lender:'all', scope:'closed', at:'end' }, opts||{});
  const I = IMP(), crit = activeCriteria();
  const loans = impactLoans().filter(l => (opts.lender==='all' || l.lender===opts.lender) && (opts.scope==='closed'
      ? T(l.closingDate) >= T(opts.from) && T(l.closingDate) <= T(opts.to)
      : T(l.closingDate) <= T(opts.to) && (l.status==='active' || l.status==='default' || (l.paidOffDate && T(l.paidOffDate) > T(opts.to)))));
  const items = loans.map(l => { const m = loanImpact(l, opts.at==='closing' ? l.closingDate : opts.to); return { l, m, res: crit.map(c => evalCriterion(c, m)) }; });
  const n = items.length, dollars = items.reduce((t,x)=>t+x.l.amount,0);
  const criteria = crit.map((c,i) => { const q = items.filter(x=>x.res[i]===true), u = items.filter(x=>x.res[i]===null);
    return { id:c.id, name:c.name, official:!!c.official, n:q.length, dollars:q.reduce((t,x)=>t+x.l.amount,0), unknown:u.length,
      pctN: n ? 100*q.length/n : 0, pctD: dollars ? 100*q.reduce((t,x)=>t+x.l.amount,0)/dollars : 0 }; });
  const withJobs = items.filter(x => x.m.cs);
  const sum = f => withJobs.reduce((t,x)=>t+(f(x)||0),0);
  const byTier = [1,2,3,4].map(k => sum(x=>x.m.cs.byTier[k])), untiered = sum(x=>x.m.cs.byTier[0]);
  const byCat = {}; withJobs.forEach(x => Object.entries(x.m.cs.byCat).forEach(([k,v]) => byCat[k] = (byCat[k]||0)+v));
  const jobs = { loansReporting: withJobs.length, current: sum(x=>x.m.fte), baseline: sum(x=>x.m.baseFTE), retained: sum(x=>x.m.retained), created: sum(x=>x.m.created), lost: sum(x=>x.m.lost),
    owners: sum(x=>x.m.cs.ownerFTE), staff: sum(x=>x.m.cs.staffFTE), benefits: sum(x=>x.m.cs.benefits), livingWage: sum(x=>x.m.cs.livingWage),
    projected1: items.reduce((t,x)=>t+(x.m.projected1||0),0), projected3: items.reduce((t,x)=>t+(x.m.projected3||0),0), byTier, untiered, byCat };
  let credit = null;
  if (canSeeCredit()){
    const seen = new Set(), people = [];
    items.forEach(x => { if (seen.has(x.l.borrowerId)) return; seen.add(x.l.borrowerId); (x.m.credit?.people||[]).forEach(p => people.push(p)); });
    const ch = people.filter(p => p.change != null);
    const bands = k => CREDIT_BANDS.map(([b]) => people.filter(p => creditBand(p[k].score) === b).length);
    credit = { people: people.length, compared: ch.length, avgChange: ch.length ? ch.reduce((t,p)=>t+p.change,0)/ch.length : null,
      improved: ch.filter(p=>p.change>0).length, improved20: ch.filter(p=>p.change>=20).length, becameScoreable: people.filter(p=>p.becameScoreable).length,
      first: bands('first'), latest: bands('last'), modelSwitch: people.filter(p=>p.modelSwitch).length };
  }
  const group = (key, label) => { const g = {}; items.forEach(x => { const k = key(x) || 'Not recorded'; g[k] = g[k] || { k, label: label ? label(k) : k, n:0, dollars:0, jobs:0 }; g[k].n++; g[k].dollars += x.l.amount; g[k].jobs += x.m.fte||0; });
    return Object.values(g).sort((a,b) => b.dollars - a.dollars); };
  const sectors = group(x => naicsSector(x.m.p.naics), k => k==='Not recorded' ? k : `${NAICS_SECTORS[k]} (${k})`);
  const focus = {}; items.forEach(x => (x.m.p.focus && x.m.p.focus.length ? x.m.p.focus : ['Not recorded']).forEach(f => { focus[f] = focus[f] || { k:f, label:f, n:0, dollars:0, jobs:0 }; focus[f].n++; focus[f].dollars += x.l.amount; focus[f].jobs += x.m.fte||0; }));
  const own = [['minorityOwned','Minority owned'],['womenOwned','Women owned'],['lowIncomeOwned','Low-income owned'],['veteranOwned','Veteran owned']]
    .map(([k,label]) => { const q = items.filter(x => x.m.p[k]==='yes'); return { k, label, n:q.length, dollars:q.reduce((t,x)=>t+x.l.amount,0), unknown: items.filter(x=>!x.m.p[k]).length }; });
  const startups = items.filter(x => x.m.p.stage==='startup');
  return { opts, n, dollars, criteria, jobs, credit, sectors, focus:Object.values(focus).sort((a,b)=>b.dollars-a.dollars), ownership: own,
    startups: { n:startups.length, dollars:startups.reduce((t,x)=>t+x.l.amount,0) },
    revenue: { reporting: items.filter(x=>x.m.revenue!=null).length, total: items.reduce((t,x)=>t+(x.m.revenue||0),0) },
    operating: { yes: items.filter(x=>x.m.operating==='yes').length, no: items.filter(x=>x.m.operating==='no').length },
    leveraged: items.reduce((t,x)=>t+(x.m.leveraged||0),0),
    sessions: DB.sessions.filter(s => items.some(x => s.loanId===x.l.id || (!s.loanId && s.borrowerId===x.l.borrowerId)) && T(s.date) <= T(opts.to)).length,
    items, tierLabels: I.tierLabels, target: I.target, asOf: TODAY };
}

/* ---------- small display helpers ---------- */
const fte = v => v == null ? '—' : (Math.round(v*10)/10).toLocaleString('en-US');
const pctS = v => v == null || !isFinite(v) ? '—' : Math.round(v) + '%';
const resPill = r => r === true ? pill('Qualifies','p-ok') : r === false ? pill('Does not','p-mute') : pill('Data missing','p-warn');
const SEQ = ['#D7EBBE','#A8D07A','#4E9A3E','#1F5A36'];   // one hue, light to dark: wage tiers 1-4
function hbar(v, max, opts={}){
  const w = max ? Math.max(0, Math.min(100, 100*v/max)) : 0;
  return `<div class="ibar" title="${esc(opts.title||'')}"><div class="ibar-f" style="width:${w}%;background:${opts.color||'#4E9A3E'}"></div>${opts.line!=null?`<div class="ibar-l" style="left:${opts.line}%" title="Target ${opts.line}%"></div>`:''}</div>`;
}
function impactCSS(){ if (document.getElementById('impact-css')) return; const s = document.createElement('style'); s.id = 'impact-css';
  s.textContent = `.ibar{position:relative;height:10px;background:#eef1ec;border-radius:4px;min-width:120px}.ibar-f{height:100%;border-radius:4px}.ibar-l{position:absolute;top:-3px;bottom:-3px;width:2px;background:#9a6a00}
  .istack{display:flex;height:18px;border-radius:4px;overflow:hidden;gap:2px;background:#fff}.istack div{height:100%}
  .ilegend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-top:6px}.ilegend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
  .itrack td{white-space:nowrap}.ifilters{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:14px}.ifilters label{display:flex;flex-direction:column;font-size:12px;color:var(--muted);gap:3px}
  .jobrow{display:grid;grid-template-columns:1.6fr .8fr 1fr 1fr .6fr .6fr .6fr 28px;gap:6px;align-items:center;grid-column:1/-1}.jobrow input,.jobrow select{min-width:0}
  .jobhead{font-size:11px;color:var(--muted);text-transform:uppercase}`;
  document.head.appendChild(s); }

/* ---------- Impact page (#/impact) ---------- */
let IMPF = null;
function impactFilters(){ if (!IMPF){ const y = +TODAY.slice(0,4); IMPF = { from:'2023-11-01', to:TODAY, lender:'all', scope:'closed', at:'end' }; } return IMPF; }
function setImpF(k, v){ impactFilters()[k] = v; render(); }
function vImpact(h){
  h = h || []; impactCSS();
  if (!canSeeImpact()) return `<div class="card"><h3>Impact</h3><p class="muted">Your account does not have access to impact data.</p></div>`;
  if (h[0]==='settings') return vImpactSettings();
  const f = impactFilters(), A = impactAggregate(f), off = A.criteria.find(c=>c.official) || A.criteria[0];
  const due = impactLoans().map(l => ({ l, d: checkinDue(l) })).filter(x => x.d && x.d.state !== 'later').sort((a,b)=>T(a.d.due)-T(b.d.due));
  const presets = [['All time','2023-11-01',TODAY],[`${TODAY.slice(0,4)} to date`,TODAY.slice(0,4)+'-01-01',TODAY],[`${+TODAY.slice(0,4)-1}`,`${+TODAY.slice(0,4)-1}-01-01`,`${+TODAY.slice(0,4)-1}-12-31`]];
  return `<div class="row" style="justify-content:space-between"><h2>Impact</h2><div class="row"><button class="btn" onclick="impactCSV()">Export loan-level CSV</button><a class="btn" href="#/impact/settings">Criteria and settings</a></div></div>
  <div class="card ifilters noprint">
    <label>From<input type="date" value="${f.from}" onchange="setImpF('from',this.value)"></label>
    <label>To<input type="date" value="${f.to}" onchange="setImpF('to',this.value)"></label>
    <label>Quick range<select onchange="const p=JSON.parse(this.value);IMPF.from=p[0];IMPF.to=p[1];render()"><option value="">Choose…</option>${presets.map(([t,a,b])=>`<option value='${JSON.stringify([a,b])}'>${t}</option>`).join('')}</select></label>
    <label>Books<select onchange="setImpF('lender',this.value)">${[['all','AEV and AHE'],['AEV','AEV'],['AHE','AHE']].map(([v,t])=>`<option value="${v}" ${f.lender===v?'selected':''}>${t}</option>`).join('')}</select></label>
    <label>Loans<select onchange="setImpF('scope',this.value)"><option value="closed" ${f.scope==='closed'?'selected':''}>Closed in the period</option><option value="outstanding" ${f.scope==='outstanding'?'selected':''}>Outstanding at the end date</option></select></label>
    <label>Qualifying status<select onchange="setImpF('at',this.value)"><option value="end" ${f.at==='end'?'selected':''}>As of the end date</option><option value="closing" ${f.at==='closing'?'selected':''}>At closing</option></select></label>
  </div>
  ${A.n ? '' : `<div class="banner">No closed loans match these filters. Loans need a closing date and an active, paid off, default or charged off status to count.</div>`}
  <div class="grid g4">
    <div class="card kpi"><div class="l">Loans</div><div class="v">${A.n}</div><div class="s">${$0(A.dollars)}</div></div>
    <div class="card kpi"><div class="l">${esc(off?.name||'Qualifying')}</div><div class="v">${pctS(off?.pctN)} <span style="font-size:15px;color:var(--muted);font-weight:500">by number</span></div><div class="s">${pctS(off?.pctD)} by dollars · target ${A.target}%</div></div>
    <div class="card kpi"><div class="l">Jobs supported (FTE)</div><div class="v">${fte(A.jobs.current)}</div><div class="s">${fte(A.jobs.created)} created · ${fte(A.jobs.retained)} retained · ${A.jobs.loansReporting} of ${A.n} loans reporting</div></div>
    ${canSeeCredit() ? `<div class="card kpi"><div class="l">Credit score change</div><div class="v">${A.credit && A.credit.avgChange!=null ? (A.credit.avgChange>=0?'+':'')+Math.round(A.credit.avgChange) : '—'}</div><div class="s">${A.credit ? `${A.credit.improved} of ${A.credit.compared} compared owner${A.credit.compared===1?'':'s'} improved` : ''}</div></div>`
      : `<div class="card kpi"><div class="l">Living wage jobs</div><div class="v">${pctS(A.jobs.current ? 100*A.jobs.livingWage/A.jobs.current : null)}</div><div class="s">${fte(A.jobs.livingWage)} FTE</div></div>`}
  </div>
  <div class="card"><h3>Qualifying loans</h3><p class="small muted" style="margin-top:-4px">Each criterion is defined in <a href="#/impact/settings">Criteria and settings</a>. "Data missing" loans count as not qualifying until their impact profile or check-in is filled in. The gold line is the ${A.target}% target.</p>
    <table><tr><th>Criterion</th><th class="n">Loans</th><th style="width:22%">By number</th><th class="n"></th><th class="n">Dollars</th><th style="width:22%">By dollars</th><th class="n"></th><th class="n">Data missing</th></tr>
    ${A.criteria.map(c => `<tr><td>${esc(c.name)}${c.official?' '+pill('Official','p-info'):''}</td><td class="n">${c.n} of ${A.n}</td><td>${hbar(c.pctN,100,{line:A.target,title:`${c.n} of ${A.n} loans`})}</td><td class="n">${pctS(c.pctN)}</td><td class="n">${$0(c.dollars)}</td><td>${hbar(c.pctD,100,{line:A.target,title:`${$0(c.dollars)} of ${$0(A.dollars)}`})}</td><td class="n">${pctS(c.pctD)}</td><td class="n">${c.unknown||''}</td></tr>`).join('') || '<tr><td colspan=8 class="muted">No active criteria.</td></tr>'}</table></div>
  <div class="grid g2">
    <div class="card"><h3>Jobs</h3>
      <table><tr><th>Measure</th><th class="n">FTE</th></tr>
      <tr><td>At baseline (closing or intake)</td><td class="n">${fte(A.jobs.baseline)}</td></tr>
      <tr><td>Now</td><td class="n"><b>${fte(A.jobs.current)}</b></td></tr>
      <tr><td>Retained</td><td class="n">${fte(A.jobs.retained)}</td></tr>
      <tr><td>Created</td><td class="n">${fte(A.jobs.created)}</td></tr>
      <tr><td>Lost</td><td class="n">${fte(A.jobs.lost)}</td></tr>
      <tr><td>Projected at closing: 1 year / 3 years</td><td class="n">${fte(A.jobs.projected1)} / ${fte(A.jobs.projected3)}</td></tr>
      <tr><td>Owners working in the business ${IMP().includeOwners?'(included above)':'(not included above)'}</td><td class="n">${fte(A.jobs.owners)}</td></tr>
      <tr><td>With health insurance</td><td class="n">${fte(A.jobs.benefits)}</td></tr></table>
      <p class="small muted">Full time = 1 FTE, part time = ${IMP().ptFTE}. Retained = jobs at baseline still there; created = growth above baseline.</p></div>
    <div class="card"><h3>Jobs by wage tier</h3>${tierStack(A)}
      <h3 style="margin-top:18px">Jobs by category</h3>${groupBars(Object.entries(A.jobs.byCat).map(([k,v])=>({label:k,v})).sort((a,b)=>b.v-a.v), x=>fte(x.v)+' FTE')}</div>
  </div>
  ${canSeeCredit() ? creditPanel(A) : ''}
  <div class="grid g2">
    <div class="card"><h3>Lending by sector</h3>${sectorTable(A.sectors)}</div>
    <div class="card"><h3>Lending by AEV focus area</h3>${sectorTable(A.focus,'Focus area')}</div>
  </div>
  <div class="grid g2">
    <div class="card"><h3>Ownership</h3><table><tr><th></th><th class="n">Loans</th><th class="n">Dollars</th><th class="n">Not recorded</th></tr>
      ${A.ownership.map(o=>`<tr><td>${o.label}</td><td class="n">${o.n}</td><td class="n">${$0(o.dollars)}</td><td class="n">${o.unknown||''}</td></tr>`).join('')}
      <tr><td>Start-ups (under 2 years)</td><td class="n">${A.startups.n}</td><td class="n">${$0(A.startups.dollars)}</td><td></td></tr></table></div>
    <div class="card"><h3>Business health and services</h3><dl class="kv">
      <dt>Still operating</dt><dd>${A.operating.yes} yes · ${A.operating.no} no · ${A.n-A.operating.yes-A.operating.no} not reported</dd>
      <dt>Annual revenue reported</dt><dd>${$0(A.revenue.total*100)} across ${A.revenue.reporting} borrowers</dd>
      <dt>Other financing leveraged</dt><dd>${$0(A.leveraged*100)}</dd>
      <dt>Development services sessions</dt><dd>${A.sessions}</dd></dl></div>
  </div>
  <div class="card"><h3>Check-ins due</h3>${due.length ? `<table><tr><th>Loan</th><th>Anniversary</th><th>Status</th><th>Last check-in</th><th></th></tr>${due.map(({l,d})=>`<tr><td><a href="#/loans/${l.id}/impact">${esc(borrower(l.borrowerId).name)} · ${esc(l.ref)}</a></td><td>${fmtD(d.due)}</td><td>${d.state==='due'?pill(`Due in ${d.daysTo} days`,'p-info'):d.state==='late'?pill(`${-d.daysTo} days past`,'p-warn'):pill(`Overdue ${-d.daysTo} days`,'p-bad')}</td><td>${d.last?fmtD(d.last.date)+' · '+esc(CHECKIN_KIND[d.last.kind]):'None'}</td><td>${canEditImpact()?`<button class="btn sm" onclick="editCheckin('${l.id}',null,'annual')">Record check-in</button>`:''}</td></tr>`).join('')}</table>` : '<p class="muted">No annual check-ins due in the next ' + IMP().leadDays + ' days.</p>'}</div>
  <div class="card"><h3>Loans</h3><div style="overflow-x:auto"><table class="itrack"><tr><th>Loan</th><th>Closed</th><th class="n">Amount</th>${A.criteria.map(c=>`<th>${esc(c.name)}</th>`).join('')}<th class="n">Jobs now</th><th>Last check-in</th></tr>
    ${A.items.map(x=>`<tr class="click" onclick="location.hash='#/loans/${x.l.id}/impact'"><td><a href="#/loans/${x.l.id}/impact">${esc(borrower(x.l.borrowerId).name)}</a><div class="small muted">${esc(x.l.ref)} · ${esc(x.l.lender)}</div></td><td>${fmtD(x.l.closingDate)}</td><td class="n">${$0(x.l.amount)}</td>${x.res.map(r=>`<td>${resPill(r)}</td>`).join('')}<td class="n">${fte(x.m.fte)}</td><td>${(c=>c?fmtD(c.date):pill('None','p-warn'))(checkinsFor(x.l.id).slice(-1)[0])}</td></tr>`).join('') || `<tr><td colspan=${5+A.criteria.length} class="muted">No loans.</td></tr>`}</table></div></div>
  <p class="small muted">Wage tiers: ${esc(IMP().wageSource)}.</p>`;
}
function tierStack(A){
  const tot = A.jobs.byTier.reduce((t,v)=>t+v,0) + A.jobs.untiered;
  if (!tot) return '<p class="muted">No jobs reported yet.</p>';
  const I = IMP(), th = I.tiers, rng = [`under $${th[0]}`, `$${th[0]} to $${(th[1]-0.01).toFixed(2)}`, `$${th[1]} to $${(th[2]-0.01).toFixed(2)}`, `$${th[2]} and up`];
  return `<div class="istack">${A.jobs.byTier.map((v,i)=>v?`<div style="flex:${v};background:${SEQ[i]}" title="${esc(A.tierLabels[i])}: ${fte(v)} FTE (${pctS(100*v/tot)})"></div>`:'').join('')}${A.jobs.untiered?`<div style="flex:${A.jobs.untiered};background:#d9dde3" title="Wage not given: ${fte(A.jobs.untiered)} FTE"></div>`:''}</div>
    <table style="margin-top:8px">${A.jobs.byTier.map((v,i)=>`<tr><td><span class="ilegend" style="margin:0"><span><i style="background:${SEQ[i]}"></i>${esc(A.tierLabels[i])}</span></span><div class="small muted">${rng[i]} an hour</div></td><td class="n">${fte(v)} FTE</td><td class="n">${pctS(100*v/tot)}</td></tr>`).join('')}
    ${A.jobs.untiered?`<tr><td><span class="ilegend" style="margin:0"><span><i style="background:#d9dde3"></i>Wage not given</span></span></td><td class="n">${fte(A.jobs.untiered)} FTE</td><td class="n">${pctS(100*A.jobs.untiered/tot)}</td></tr>`:''}</table>`;
}
function groupBars(rows, fmt){
  if (!rows.length) return '<p class="muted">Nothing reported yet.</p>';
  const max = Math.max(...rows.map(r=>r.v));
  return `<table>${rows.map(r=>`<tr><td style="width:42%">${esc(r.label)}</td><td>${hbar(r.v,max,{title:fmt(r)})}</td><td class="n">${fmt(r)}</td></tr>`).join('')}</table>`;
}
function sectorTable(rows, head){
  if (!rows.length) return '<p class="muted">No loans.</p>';
  const max = Math.max(...rows.map(r=>r.dollars));
  return `<table><tr><th>${head||'Sector'}</th><th class="n">Loans</th><th style="width:30%">Dollars</th><th class="n"></th><th class="n">Jobs</th></tr>${rows.map(r=>`<tr><td>${esc(r.label)}</td><td class="n">${r.n}</td><td>${hbar(r.dollars,max,{title:$0(r.dollars)})}</td><td class="n">${$0(r.dollars)}</td><td class="n">${fte(r.jobs)}</td></tr>`).join('')}</table>`;
}
function creditPanel(A){
  const C = A.credit; if (!C) return '';
  const max = Math.max(1, ...C.first, ...C.latest);
  return `<div class="card"><h3>Credit scores <span class="pill p-mute">Staff only</span></h3>
    ${C.people ? `<div class="grid g2"><div><table><tr><th>Band</th><th style="width:30%">First score</th><th class="n"></th><th style="width:30%">Latest</th><th class="n"></th></tr>
      ${CREDIT_BANDS.map(([b,label],i)=>`<tr><td>${label}</td><td>${hbar(C.first[i],max,{color:'#A8D07A',title:`${C.first[i]} people`})}</td><td class="n">${C.first[i]}</td><td>${hbar(C.latest[i],max,{color:'#1F5A36',title:`${C.latest[i]} people`})}</td><td class="n">${C.latest[i]}</td></tr>`).join('')}</table></div>
      <div><dl class="kv"><dt>Owners with scores</dt><dd>${C.people}</dd><dt>With two comparable scores</dt><dd>${C.compared}</dd>
        <dt>Average change</dt><dd><b>${C.avgChange!=null?(C.avgChange>=0?'+':'')+Math.round(C.avgChange)+' points':'—'}</b></dd>
        <dt>Improved</dt><dd>${C.improved} of ${C.compared}${C.compared?` (${pctS(100*C.improved/C.compared)})`:''}</dd>
        <dt>Improved 20+ points</dt><dd>${C.improved20}</dd><dt>Became scoreable</dt><dd>${C.becameScoreable}</dd>
        ${C.modelSwitch?`<dt>Model changed</dt><dd>${C.modelSwitch} (not compared)</dd>`:''}</dl></div></div>`
      : '<p class="muted">No credit scores recorded yet. Scores are entered on each borrower page, with the consent date.</p>'}</div>`;
}

/* ---------- impact settings: criteria editor ---------- */
function vImpactSettings(){
  const I = IMP(), ed = canEditImpactSettings();
  return `<div class="small"><a href="#/impact">Impact</a> /</div><h2>Impact criteria and settings</h2>
  <div class="card"><div class="row" style="justify-content:space-between"><h3>Qualifying criteria</h3>${ed?`<button class="btn pri" onclick="editCriterion()">Add criterion</button>`:''}</div>
    <p class="small muted" style="margin-top:-4px">A loan qualifies under a criterion when its rules are met, checked at closing, at every check-in and today. The criterion marked Official drives the CDFI target market percentage.</p>
    <table><tr><th>Criterion</th><th>Rules</th><th>Status</th><th></th></tr>
    ${I.criteria.map((c,i)=>`<tr><td><b>${esc(c.name)}</b>${c.official?' '+pill('Official','p-info'):''}<div class="small muted">${esc(c.desc||'')}</div></td>
      <td class="small">${c.match==='all'?'All of:':'Any of:'}<br>${(c.rules||[]).map(r=>esc(ruleText(r))).join('<br>')}</td>
      <td>${c.active!==false?pill('Active','p-ok'):pill('Retired','p-mute')}</td>
      <td>${ed?`<div class="row"><button class="btn sm" onclick="editCriterion(${i})">Edit</button>${i?`<button class="btn sm" onclick="moveCriterion(${i},-1)">↑</button>`:''}</div>`:''}</td></tr>`).join('')}</table></div>
  <div class="card"><h3>Wage tiers, FTEs and check-ins</h3><form class="f" onsubmit="return false">
    ${[0,1,2].map(i=>`<label>Tier ${i+2} starts at ($ an hour)<input type="number" step="0.01" value="${I.tiers[i]}" ${ed?'':'disabled'} onchange="const t=IMP().tiers.slice();t[${i}]=+this.value;setIMP({tiers:t})"></label>`).join('')}
    ${I.tierLabels.map((t,i)=>`<label>Tier ${i+1} name<input value="${esc(t)}" ${ed?'':'disabled'} onchange="const t=IMP().tierLabels.slice();t[${i}]=this.value;setIMP({tierLabels:t})"></label>`).join('')}
    <label style="grid-column:1/-1">Source of the wage thresholds<input value="${esc(I.wageSource)}" ${ed?'':'disabled'} onchange="setIMP({wageSource:this.value})"></label>
    <label>Part-time job counts as (FTE)<input type="number" step="0.05" min="0" max="1" value="${I.ptFTE}" ${ed?'':'disabled'} onchange="setIMP({ptFTE:+this.value})"></label>
    <label>Count owners in job totals<select ${ed?'':'disabled'} onchange="setIMP({includeOwners:this.value==='1'})"><option value="1" ${I.includeOwners?'selected':''}>Yes</option><option value="0" ${I.includeOwners?'':'selected'}>No</option></select></label>
    <label>Qualifying target (%)<input type="number" value="${I.target}" ${ed?'':'disabled'} onchange="setIMP({target:+this.value})"></label>
    <label>Remind about annual check-ins (days before)<input type="number" value="${I.leadDays}" ${ed?'':'disabled'} onchange="setIMP({leadDays:+this.value})"></label>
    <label>Overdue after (days past the anniversary)<input type="number" value="${I.overdueDays}" ${ed?'':'disabled'} onchange="setIMP({overdueDays:+this.value})"></label>
    <label style="grid-column:1/-1">AEV target municipalities (one per line)<textarea ${ed?'':'disabled'} onchange="setIMP({municipalities:this.value.split('\\n').map(s=>s.trim()).filter(Boolean)})">${esc(I.municipalities.join('\n'))}</textarea></label>
  </form></div>`;
}
const ruleText = r => { const f = IFIELDS[r.field]; if (!f) return r.field; const op = (OPS[f.type]||[]).find(o=>o[0]===r.op); return `${f.label} ${op?op[1]:r.op}${['is','not'].includes(r.op)?'':' '+(r.value||'')}`; };
function moveCriterion(i, d){ const cs = IMP().criteria.slice(); [cs[i+d], cs[i]] = [cs[i], cs[i+d]]; setIMP({ criteria: cs }); }
function ruleRow(r, k){
  const f = IFIELDS[r.field] || IFIELDS.investmentArea;
  return `<div class="row" style="grid-column:1/-1;flex-wrap:nowrap" data-rule="${k}"><select name="rf_${k}" style="flex:2" onchange="this.parentNode.outerHTML=ruleRow({field:this.value,op:(OPS[IFIELDS[this.value].type][0][0])},${k})">${Object.entries(IFIELDS).map(([key,x])=>`<option value="${key}" ${key===r.field?'selected':''}>${esc(x.label)}</option>`).join('')}</select>
    <select name="ro_${k}" style="flex:1">${OPS[f.type].map(([o,t])=>`<option value="${o}" ${o===r.op?'selected':''}>${t}</option>`).join('')}</select>
    ${f.type==='bool'?`<input type="hidden" name="rv_${k}" value="">`:`<input name="rv_${k}" style="flex:1" value="${esc(r.value||'')}" placeholder="value">`}
    <button type="button" class="btn sm" onclick="this.parentNode.remove()">✕</button></div>`;
}
function editCriterion(i){
  if (!canEditImpactSettings()) return;
  const cs = IMP().criteria.slice(), c = i != null ? JSON.parse(JSON.stringify(cs[i])) : { id:uid('crit'), name:'', desc:'', match:'any', active:true, rules:[{field:'investmentArea',op:'is'}] };
  let k = 0;
  impactDlg(i != null ? 'Edit criterion' : 'Add criterion',
    `<label style="grid-column:1/-1">Name<input name="name" value="${esc(c.name)}"></label>
    <label style="grid-column:1/-1">What it means<input name="desc" value="${esc(c.desc||'')}"></label>
    ${S('match','A loan qualifies when it meets',[['any','any of these rules'],['all','all of these rules']],c.match)}
    ${S('active','Status',[['1','Active'],['0','Retired (kept for history, not counted)']],c.active!==false?'1':'0')}
    ${S('official','Official CDFI target market measure',[['0','No'],['1','Yes (only one criterion can be official)']],c.official?'1':'0')}
    <div id="rules" style="grid-column:1/-1;display:grid;gap:6px">${(c.rules||[]).map(r => ruleRow(r, k++)).join('')}</div>
    <div style="grid-column:1/-1"><button type="button" class="btn sm" onclick="document.getElementById('rules').insertAdjacentHTML('beforeend', ruleRow({field:'investmentArea',op:'is'}, Date.now()))">Add rule</button></div>`,
    fd => { if (!fd.name) { alert('Give the criterion a name.'); return false; }
      const keys = Object.keys(fd).filter(x=>x.startsWith('rf_')).map(x=>x.slice(3));
      const rules = keys.map(k => ({ field:fd['rf_'+k], op:fd['ro_'+k], value:fd['rv_'+k]||'' }));
      if (!rules.length) { alert('Add at least one rule.'); return false; }
      Object.assign(c, { name:fd.name, desc:fd.desc, match:fd.match, active:fd.active==='1', official:fd.official==='1', rules });
      let list = cs; if (c.official) list = list.map(x => ({ ...x, official:false }));
      if (i != null) list[i] = c; else list.push(c);
      DB.impactSettings = Object.assign({}, IMP(), { criteria:list }); });
}

/* ---------- dialog with impact permissions ---------- */
function impactDlg(title, fields, onSave, wide){
  if (!canEditImpact()){ alert('Your account can view but not change impact data.'); return; }
  dlg.innerHTML = `<h3>${esc(title)}</h3><form class="f" id="dlgf">${fields}</form><div class="row" style="justify-content:flex-end;margin-top:16px"><button class="btn" onclick="dlg.close()">Cancel</button><button class="btn pri" id="dlgok">Save</button></div>`;
  dlg.style.maxWidth = wide ? '920px' : ''; dlg.showModal();
  dlg.addEventListener('close', () => { dlg.style.maxWidth = ''; }, { once:true });
  document.getElementById('dlgok').onclick = () => { const form = document.getElementById('dlgf'), fd = Object.fromEntries(new FormData(form));
    form.querySelectorAll('select[multiple]').forEach(s => fd[s.name] = [...s.selectedOptions].map(o=>o.value));
    if (onSave(fd, form) !== false){ save(); dlg.close(); render(); } };
}

/* ---------- impact profile (borrower) ---------- */
const gS = (...a) => S(...a), gF = (...a) => F(...a);   // the main script's field helpers, for use where profileFields shadows them
function profileFields(p, pre, skip){
  p = p || {}; pre = pre || ''; skip = skip || [];
  const S = (n,...a) => skip.includes(n) ? '' : gS(pre+n,...a), F = (n,...a) => skip.includes(n) ? '' : gF(pre+n,...a);
  return `${S('borrowerType','Borrower type',[['','—'],['business','Business'],['nonprofit','Nonprofit'],['individual','Individual']],p.borrowerType||'')}
    ${S('entity','Entity structure',[['','—'],['sole','Sole proprietor'],['llc','LLC'],['scorp','S corporation'],['ccorp','C corporation'],['partnership','Partnership'],['nonprofit','Nonprofit corporation'],['coop','Cooperative']],p.entity||'')}
    ${S('stage','Stage at closing',[['','—'],['startup','Start-up (under 2 years)'],['existing','Existing (2 years or more)']],p.stage||'')}
    ${F('naics','NAICS code (6 digits)',p.naics||'','text','inputmode="numeric" placeholder="e.g. 451211"')}
    <label style="grid-column:1/-1">AEV focus areas (hold Ctrl or Cmd for more than one)<select name="${pre}focus" multiple size="4">${FOCUS.map(f=>`<option ${ (p.focus||[]).includes(f)?'selected':''}>${esc(f)}</option>`).join('')}</select></label>
    ${F('address','Business address',p.address||'')}
    <label>Municipality<input name="${pre}municipality" list="imp-munis" value="${esc(p.municipality||'')}"><datalist id="imp-munis">${IMP().municipalities.map(m=>`<option value="${esc(m)}">`).join('')}</datalist></label>
    ${F('tract','Census tract (11-digit FIPS)',p.tract||'','text','inputmode="numeric" placeholder="42029300100"')}
    ${S('investmentArea','Tract is a CDFI investment area',YN,p.investmentArea||'')}
    ${S('lowIncomeOwned','Low-income owned or controlled',YN,p.lowIncomeOwned||'')}
    ${S('minorityOwned','Minority owned or controlled (51%+)',YN,p.minorityOwned||'')}
    ${S('womenOwned','Women owned or controlled (51%+)',YN,p.womenOwned||'')}
    ${S('veteranOwned','Veteran owned',YN,p.veteranOwned||'')}
    ${F('otp','Other targeted population (if approved)',p.otp||'','text','placeholder="leave blank if none"')}
    ${S('otpChecked','Other targeted population checked',YN,p.otpChecked||'')}
    <p class="small muted" style="grid-column:1/-1;margin:4px 0 0">Owner demographics are voluntary and self reported, on a separate form kept out of the credit decision. Confirm wording with counsel before use.</p>
    ${S('ownerRace','Principal owner race (self reported)',[['','Not collected'],['decline','Prefers not to say'],['aian','American Indian or Alaska Native'],['asian','Asian'],['black','Black or African American'],['nhpi','Native Hawaiian or Pacific Islander'],['white','White'],['multi','Two or more races']],p.ownerRace||'')}
    ${S('ownerHispanic','Hispanic or Latino (self reported)',[['','Not collected'],['decline','Prefers not to say'],['yes','Yes'],['no','No']],p.ownerHispanic||'')}
    ${S('ownerGender','Gender (self reported)',[['','Not collected'],['decline','Prefers not to say'],['woman','Woman'],['man','Man'],['nonbinary','Nonbinary or another gender']],p.ownerGender||'')}`;
}
const readProfile = (fd, pre) => { pre = pre || ''; const keys = ['borrowerType','entity','stage','naics','focus','address','municipality','tract','investmentArea','lowIncomeOwned','minorityOwned','womenOwned','veteranOwned','otp','otpChecked','ownerRace','ownerHispanic','ownerGender'];
  const p = {}; keys.forEach(k => { const v = fd[pre+k]; if (v !== undefined) p[k] = Array.isArray(v) ? v : String(v).trim(); }); if (!Array.isArray(p.focus)) p.focus = p.focus ? [p.focus] : []; return p; };
function editImpactProfile(bid){
  const row = profileRow(bid);
  impactDlg(`Impact profile · ${borrower(bid).name}`, profileFields(row?.data), fd => {
    const data = readProfile(fd);
    if (row) row.data = data; else IPROF().push({ id:bid, data }); }, true);
}
function impactBorrowerCard(bid){
  if (!canSeeImpact()) return '';
  impactCSS();
  const p = profileRow(bid)?.data || {}, lbl = (opts, v) => (opts.find(o=>o[0]===v)||[,v||'—'])[1] || '—';
  const sec = naicsSector(p.naics);
  const creds = creditsFor(bid);
  return `<div class="grid g2"><div class="card"><div class="row" style="justify-content:space-between"><h3>Impact profile</h3>${canEditImpact()?`<button class="btn sm" onclick="editImpactProfile('${bid}')">Edit</button>`:''}</div>
    ${Object.keys(p).length ? `<dl class="kv"><dt>Sector</dt><dd>${p.naics?esc(p.naics)+' · ':''}${sec?esc(NAICS_SECTORS[sec]):'—'}</dd><dt>Focus areas</dt><dd>${esc((p.focus||[]).join(', '))||'—'}</dd>
      <dt>Location</dt><dd>${esc(p.municipality||'—')}${p.tract?` · tract ${esc(p.tract)}`:''}</dd><dt>Investment area</dt><dd>${lbl(YN,p.investmentArea)}</dd>
      <dt>Ownership</dt><dd>${[['minorityOwned','Minority owned'],['womenOwned','Women owned'],['lowIncomeOwned','Low-income owned'],['veteranOwned','Veteran owned']].filter(([k])=>p[k]==='yes').map(x=>x[1]).join(', ')||'None recorded'}</dd>
      <dt>Stage</dt><dd>${p.stage==='startup'?'Start-up':p.stage==='existing'?'Existing':'—'}</dd></dl>` : '<p class="muted">No impact profile yet. It is usually filled in at intake.</p>'}</div>
    ${canSeeCredit() ? `<div class="card"><div class="row" style="justify-content:space-between"><h3>Credit scores <span class="pill p-mute">Staff only</span></h3>${canEditImpact()?`<button class="btn sm" onclick="editCredit('${bid}')">Add score</button>`:''}</div>
      <table><tr><th>Date</th><th>Person</th><th class="n">Score</th><th>Model and source</th><th>Consent</th><th></th></tr>
      ${creds.map(c=>`<tr><td>${fmtD(c.date)}</td><td>${esc(c.person)}</td><td class="n">${c.score==null?'No score':c.score}</td><td class="small">${esc([c.model,c.source].filter(Boolean).join(' · '))}</td><td class="small">${fmtD(c.consentDate)}</td><td>${canEditImpact()?`<button class="btn sm" onclick="editCredit('${bid}','${c.id}')">Edit</button>`:''}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">None recorded.</td></tr>'}</table>
      <p class="small muted">Score from the underwriting credit report at intake, then once a year, under the borrower's signed consent. Only the score, model, source and date are kept here.</p></div>` : ''}</div>`;
}
function editCredit(bid, cid){
  const c = cid ? ICRED().find(x=>x.id===cid) : null, prev = creditsFor(bid).slice(-1)[0];
  impactDlg(cid ? 'Edit credit score' : `Add credit score · ${borrower(bid).name}`,
    F('person','Owner or guarantor',c?.person || prev?.person || borrower(bid).contact || '') + F('date','Score date',c?.date || TODAY,'date') +
    F('score','Score (leave blank if no score)',c?.score ?? '','number','min="300" max="900"') +
    `<label>Model<input name="model" list="imp-models" value="${esc(c?.model || prev?.model || '')}"><datalist id="imp-models"><option>FICO 8</option><option>FICO 9</option><option>FICO 10T</option><option>VantageScore 3.0</option><option>VantageScore 4.0</option></datalist></label>` +
    S('source','Source',[['Underwriting pull','Underwriting credit report (intake)'],['Annual soft pull','Annual soft pull'],['Borrower provided','Borrower-provided report'],['Payoff pull','At payoff'],['Other','Other']],c?.source || (prev ? 'Annual soft pull' : 'Underwriting pull')) +
    F('consentDate','Signed consent dated',c?.consentDate || prev?.consentDate || '','date') + TA('note','Note',c?.note||'') +
    (cid ? `<label style="grid-column:1/-1"><span><input type="checkbox" name="del" style="width:auto"> Delete this entry</span></label>` : ''),
    fd => {
      if (fd.del){ DB.credit_scores = ICRED().filter(x=>x.id!==cid); return; }
      if (!fd.person || !fd.date) { alert('Enter the person and date.'); return false; }
      if (!fd.consentDate) { alert('A signed credit consent is required before a score can be recorded. Enter the date of the consent on file.'); return false; }
      if (T(fd.consentDate) > T(fd.date)) { alert('The consent must be dated on or before the score date.'); return false; }
      const score = fd.score === '' ? null : Math.round(+fd.score); if (score != null && (score < 300 || score > 900)) { alert('Scores run from 300 to 900.'); return false; }
      const o = { borrowerId:bid, person:fd.person.trim(), date:fd.date, score, model:fd.model.trim()||null, source:fd.source, consentDate:fd.consentDate, note:fd.note||null };
      if (c) Object.assign(c, o); else ICRED().push({ id:uid('CR'), ...o });
    });
}

/* ---------- check-ins (loan) ---------- */
function jobRow(j, k){
  j = j || {};
  return `<div class="jobrow" data-job="${k}"><select name="jc_${k}"><option value="">Job category…</option>${JOBCAT.map(c=>`<option ${c===j.category?'selected':''}>${esc(c)}</option>`).join('')}</select>
    <input name="jw_${k}" type="number" step="0.01" min="0" placeholder="$/hour" value="${esc(j.wage??'')}">
    <select name="jt_${k}"><option value="">or tier…</option>${IMP().tierLabels.map((t,i)=>`<option value="${i+1}" ${+j.tier===i+1?'selected':''}>${esc(t)}</option>`).join('')}</select>
    <select name="jf_${k}">${[['ft','Full time'],['pt','Part time'],['seasonal','Seasonal']].map(([v,t])=>`<option value="${v}" ${j.ft===v?'selected':''}>${t}</option>`).join('')}</select>
    <input name="jn_${k}" type="number" min="0" step="1" placeholder="How many" value="${esc(j.count??'')}">
    <label class="small" style="flex-direction:row;gap:4px;align-items:center"><input type="checkbox" name="jb_${k}" ${j.benefits?'checked':''} style="width:auto">Health</label>
    <label class="small" style="flex-direction:row;gap:4px;align-items:center"><input type="checkbox" name="jo_${k}" ${j.owner?'checked':''} style="width:auto">Owner</label>
    <button type="button" class="btn sm" onclick="this.parentNode.remove()">✕</button></div>`;
}
function editCheckin(lid, cid, kind){
  const l = byId(DB.loans, lid), c = cid ? ICHK().find(x=>x.id===cid) : null, d = c?.data || {};
  const prevJobs = !c ? (latestCheckin(lid, TODAY)?.data?.jobs || []) : d.jobs || [];
  let k = 0;
  const jobs = (prevJobs.length ? prevJobs : [{ owner:true, ft:'ft', count:1 }]).map(j => jobRow(j, k++)).join('');
  impactDlg(`${c ? 'Edit' : 'Record'} impact check-in · ${borrower(l.borrowerId).name} · ${l.ref}`,
    S('kind','Checkpoint',Object.entries(CHECKIN_KIND), c?.kind || kind || 'annual') + F('date','Date',c?.date || TODAY,'date') +
    `<div style="grid-column:1/-1"><b class="small">Jobs at this business today</b> <span class="small muted">One line per kind of job. Give the hourly wage, or pick a tier if the borrower prefers not to share it.${!c && prevJobs.length?' Copied from the last check-in; update what changed.':''}</span></div>
    <div class="jobrow jobhead"><span>Category</span><span>Hourly wage</span><span>Wage tier</span><span>Hours</span><span>Count</span><span></span><span></span><span></span></div>
    <div id="jobs" style="grid-column:1/-1;display:grid;gap:6px">${jobs}</div>
    <div style="grid-column:1/-1"><button type="button" class="btn sm" onclick="document.getElementById('jobs').insertAdjacentHTML('beforeend', jobRow({ft:'ft'}, Date.now()))">Add job line</button></div>` +
    F('revenue','Annual revenue ($)',d.revenue??'','number','min="0"') + S('operating','Business still operating',YN,d.operating||'yes') +
    F('projected1','Projected jobs in 1 year (FTE, at closing)',d.projected1??'','number','step="0.5" min="0"') + F('projected3','Projected jobs in 3 years (FTE)',d.projected3??'','number','step="0.5" min="0"') +
    F('leveraged','Other financing leveraged ($)',d.leveraged??'','number','min="0"') +
    `<details style="grid-column:1/-1"><summary class="small">Location or ownership changed since the last check-in</summary><div class="f" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px 14px;margin-top:8px">
      ${F('p_municipality','New municipality',d.profile?.municipality||'')}${F('p_tract','New census tract',d.profile?.tract||'')}${S('p_investmentArea','New tract is an investment area',YN,d.profile?.investmentArea||'')}
      ${S('p_lowIncomeOwned','Low-income owned now',YN,d.profile?.lowIncomeOwned||'')}${S('p_minorityOwned','Minority owned now',YN,d.profile?.minorityOwned||'')}${S('p_womenOwned','Women owned now',YN,d.profile?.womenOwned||'')}</div></details>` +
    TA('notes','Notes',d.notes||'') + (c ? `<label style="grid-column:1/-1"><span><input type="checkbox" name="del" style="width:auto"> Delete this check-in</span></label>` : ''),
    fd => {
      if (fd.del){ DB.impact_checkins = ICHK().filter(x=>x.id!==cid); return; }
      if (!fd.date) { alert('Enter the date.'); return false; }
      const jobs = Object.keys(fd).filter(x=>x.startsWith('jn_')).map(x=>x.slice(3)).map(k => ({ category:fd['jc_'+k]||'', wage:fd['jw_'+k]===''?null:+fd['jw_'+k], tier:fd['jt_'+k]?+fd['jt_'+k]:null,
        ft:fd['jf_'+k], count:+fd['jn_'+k]||0, benefits:!!fd['jb_'+k], owner:!!fd['jo_'+k] })).filter(j => j.count > 0);
      const profile = {}; Object.keys(fd).filter(x=>x.startsWith('p_')).forEach(x => { if (fd[x]) profile[x.slice(2)] = fd[x]; });
      const data = { jobs, revenue:num(fd.revenue), operating:fd.operating||'', projected1:num(fd.projected1), projected3:num(fd.projected3), leveraged:num(fd.leveraged), notes:fd.notes||'', ...(Object.keys(profile).length?{profile}:{}) };
      Object.keys(data).forEach(x => data[x] === null && delete data[x]);
      if (c) Object.assign(c, { kind:fd.kind, date:fd.date, data }); else ICHK().push({ id:uid('IC'), loanId:lid, borrowerId:l.borrowerId, kind:fd.kind, date:fd.date, data });
    }, true);
}
function impactLoanTab(l){
  impactCSS();
  if (!canSeeImpact()) return `<div class="card"><p class="muted">Your account does not have access to impact data.</p></div>`;
  if (!l.closingDate) return `<div class="card"><h3>Impact</h3><p class="muted">Impact tracking starts at closing. Intake data is kept on the borrower's impact profile.</p>${impactBorrowerCard(l.borrowerId)}</div>`;
  const now = loanImpact(l, TODAY), LT = lifeTracker(l), cks = checkinsFor(l.id), due = checkinDue(l);
  return `${due && due.state!=='later' ? `<div class="banner">Annual check-in ${due.state==='due'?`due ${fmtD(due.due)}`:`was due ${fmtD(due.due)}`}. ${canEditImpact()?`<a href="#" onclick="editCheckin('${l.id}',null,'annual');return false">Record it now</a>`:''}</div>` : ''}
  <div class="grid g4">
    <div class="card kpi"><div class="l">Jobs now (FTE)</div><div class="v">${fte(now.fte)}</div><div class="s">Baseline ${fte(now.baseFTE)}</div></div>
    <div class="card kpi"><div class="l">Created / retained</div><div class="v">${fte(now.created)} / ${fte(now.retained)}</div><div class="s">${now.lost?fte(now.lost)+' lost':'Since baseline'}</div></div>
    <div class="card kpi"><div class="l">Living wage jobs</div><div class="v">${now.cs?fte(now.cs.livingWage):'—'}</div><div class="s">${now.cs&&now.cs.fte?pctS(100*now.cs.livingWage/now.cs.fte)+' of jobs':''}</div></div>
    ${canSeeCredit()?`<div class="card kpi"><div class="l">Credit change</div><div class="v">${now.credit&&now.credit.avgChange!=null?(now.credit.avgChange>=0?'+':'')+Math.round(now.credit.avgChange):'—'}</div><div class="s">${now.credit&&now.credit.latestAvg!=null?'Latest '+Math.round(now.credit.latestAvg):'No scores yet'}</div></div>`:`<div class="card kpi"><div class="l">Still operating</div><div class="v">${now.operating==='yes'?'Yes':now.operating==='no'?'No':'—'}</div></div>`}
  </div>
  <div class="card"><h3>Life tracker</h3><p class="small muted" style="margin-top:-4px">Whether the loan meets each criterion, recalculated at closing, at every check-in and credit entry, and today.</p>
    <div style="overflow-x:auto"><table class="itrack"><tr><th>Date</th><th>Event</th><th class="n">Jobs</th>${LT.crit.map(c=>`<th>${esc(c.name)}</th>`).join('')}</tr>
    ${LT.rows.map(r=>`<tr><td>${fmtD(r.date)}</td><td>${esc(r.what)}</td><td class="n">${fte(r.m.fte)}</td>${r.res.map(x=>`<td>${resPill(x)}</td>`).join('')}</tr>`).join('')}</table></div></div>
  <div class="card"><div class="row" style="justify-content:space-between"><h3>Check-ins</h3>${canEditImpact()?`<div class="row"><button class="btn" onclick="editCheckin('${l.id}',null,'${cks.some(c=>c.kind==='closing')?'annual':'closing'}')">Record check-in</button></div>`:''}</div>
    <table><tr><th>Date</th><th>Checkpoint</th><th class="n">Jobs (FTE)</th><th>By wage tier</th><th class="n">Revenue</th><th>Operating</th><th>Notes</th><th></th></tr>
    ${cks.map(c=>{ const s = jobStats(c, IMP()); return `<tr><td>${fmtD(c.date)}</td><td>${esc(CHECKIN_KIND[c.kind])}</td><td class="n">${fte(s?.fte)}</td><td style="min-width:140px">${s&&s.fte?`<div class="istack" style="height:10px">${s.byTier.slice(1).map((v,i)=>v?`<div style="flex:${v};background:${SEQ[i]}" title="${esc(IMP().tierLabels[i])}: ${fte(v)}"></div>`:'').join('')}${s.byTier[0]?`<div style="flex:${s.byTier[0]};background:#d9dde3" title="Wage not given"></div>`:''}</div>`:''}</td><td class="n">${c.data?.revenue!=null?$0(c.data.revenue*100):'—'}</td><td>${c.data?.operating==='yes'?'Yes':c.data?.operating==='no'?'No':'—'}</td><td class="small">${esc(c.data?.notes||'')}</td><td>${canEditImpact()?`<button class="btn sm" onclick="editCheckin('${l.id}','${c.id}')">Edit</button>`:''}</td></tr>`; }).join('') || '<tr><td colspan=8 class="muted">No check-ins yet. Record the closing check-in to set the jobs baseline.</td></tr>'}</table></div>
  ${impactBorrowerCard(l.borrowerId)}`;
}

/* ---------- CSV export (TLR-style, one row per loan) ---------- */
function impactCSV(){
  const A = impactAggregate(impactFilters()), cs = A.criteria;
  const head = ['loan_ref','borrower','lender_of_record','originated_by','product','date_originated','original_amount','interest_rate','status','purpose','borrower_type','entity_structure','stage','naics','naics_sector','focus_areas','municipality','census_tract','investment_area','low_income_owned','minority_owned','women_owned','veteran_owned','other_targeted_population',
    'baseline_fte','current_fte','jobs_retained','jobs_created','jobs_lost','projected_fte_1yr','projected_fte_3yr','owner_fte','living_wage_fte','benefits_fte','annual_revenue','still_operating','other_financing_leveraged','last_checkin',
    ...(canSeeCredit()?['credit_avg_change','credit_latest_avg']:[]), ...cs.map(c=>'qualifies_'+c.id)];
  const v = x => x == null ? '' : x;
  const rows = A.items.map(({l,m,res}) => [l.ref, borrower(l.borrowerId).name, l.lender, l.origLender, product(l.productId)?.name||'', l.closingDate, (l.amount/100).toFixed(2), v(l.rate), l.status, l.purpose||'',
    v(m.p.borrowerType), v(m.p.entity), v(m.p.stage), v(m.p.naics), naicsSector(m.p.naics), (m.p.focus||[]).join('; '), v(m.p.municipality), v(m.p.tract), v(m.p.investmentArea), v(m.p.lowIncomeOwned), v(m.p.minorityOwned), v(m.p.womenOwned), v(m.p.veteranOwned), v(m.p.otp),
    v(m.baseFTE), v(m.fte), v(m.retained), v(m.created), v(m.lost), v(m.projected1), v(m.projected3), m.cs?m.cs.ownerFTE:'', m.cs?m.cs.livingWage:'', m.cs?m.cs.benefits:'', v(m.revenue), v(m.operating), v(m.leveraged), (checkinsFor(l.id).slice(-1)[0]||{}).date||'',
    ...(canSeeCredit()?[m.credit&&m.credit.avgChange!=null?Math.round(m.credit.avgChange):'', m.credit&&m.credit.latestAvg!=null?Math.round(m.credit.latestAvg):'']:[]),
    ...res.map(r => r===true?'yes':r===false?'no':'unknown')]);
  download(`aev-impact-${A.opts.from}-to-${A.opts.to}.csv`, [head, ...rows].map(r => r.map(c => csvCell(c)).join(',')).join('\n'), 'text/csv');
}

/* ---------- hooks for the business development intake and lender reports ---------- */
// Intake form (prospects): returns the profile fields plus a baseline jobs line and credit consent.
function impactIntakeFields(obj){
  impactCSS(); const i = (obj && (obj.profile || obj.jobs ? obj : (obj.intake?.impact || obj.impact))) || {}; let k = 0;
  return `<div class="small muted" style="grid-column:1/-1">Used for the CDFI target market test and impact reporting. Address, legal structure, stage and revenue come from the fields above.</div>` + profileFields(i.profile || {}, 'imp_', ['address','entity','stage']) +
    `<div style="grid-column:1/-1"><b class="small">Jobs today, with wages</b></div><div class="jobrow jobhead"><span>Category</span><span>Hourly wage</span><span>Wage tier</span><span>Hours</span><span>Count</span><span></span><span></span><span></span></div>
    <div id="jobs" style="grid-column:1/-1;display:grid;gap:6px">${((i.jobs&&i.jobs.length)?i.jobs:[{owner:true,ft:'ft',count:1}]).map(j=>jobRow(j,k++)).join('')}</div>
    <div style="grid-column:1/-1"><button type="button" class="btn sm" onclick="document.getElementById('jobs').insertAdjacentHTML('beforeend', jobRow({ft:'ft'}, Date.now()))">Add job line</button></div>` +
    F('imp_creditConsent','Credit consent signed on',i.creditConsent||'','date');
}
function readImpactIntake(form){
  const fd = Object.fromEntries(new FormData(form)); form.querySelectorAll('select[multiple]').forEach(s => fd[s.name] = [...s.selectedOptions].map(o=>o.value));
  const jobs = Object.keys(fd).filter(x=>x.startsWith('jn_')).map(x=>x.slice(3)).map(k => ({ category:fd['jc_'+k]||'', wage:fd['jw_'+k]===''?null:+fd['jw_'+k], tier:fd['jt_'+k]?+fd['jt_'+k]:null, ft:fd['jf_'+k], count:+fd['jn_'+k]||0, benefits:!!fd['jb_'+k], owner:!!fd['jo_'+k] })).filter(j=>j.count>0);
  const profile = readProfile(fd, 'imp_');
  if (fd.address) profile.address = String(fd.address).trim();
  const st = String(fd.bizStage||''); if (st) profile.stage = /^(idea|start)/i.test(st) ? 'startup' : 'existing';
  const ENT = { 'Sole proprietor':'sole', 'LLC':'llc', 'S corporation':'scorp', 'C corporation':'ccorp', 'Partnership':'partnership', 'Nonprofit':'nonprofit', 'Cooperative':'coop' };
  if (ENT[fd.structure]) { profile.entity = ENT[fd.structure]; if (!profile.borrowerType) profile.borrowerType = fd.structure==='Nonprofit' ? 'nonprofit' : 'business'; }
  return { profile, jobs, revenue: num(fd.imp_revenue ?? fd.revenue), creditConsent: fd.imp_creditConsent || null, recorded: TODAY };
}
// On conversion of a prospect to a borrower and loan: profile to impact_profiles, intake jobs to an intake check-in.
function impactFromIntake(borrowerId, loanId, imp){
  if (!imp || !borrowerId) return;
  const row = profileRow(borrowerId); if (row) row.data = Object.assign({}, imp.profile||{}, row.data||{}); else IPROF().push({ id:borrowerId, data: imp.profile||{} });
  if (loanId && (imp.jobs||[]).length && !checkinsFor(loanId).some(c=>c.kind==='intake'))
    ICHK().push({ id:uid('IC'), loanId, borrowerId, kind:'intake', date: imp.recorded || TODAY, data:{ jobs:imp.jobs, ...(imp.revenue!=null?{revenue:imp.revenue}:{}) } });
}
// Lender reports: totals only, no names, no credit; groups smaller than 3 loans are suppressed.
// opts: either aggregate filters ({from,to,lender,...}) or the reports' shape ({entity:'AEV'|'AHE'|'all', asOf, audience}),
// which means every loan closed through asOf, status as of asOf.
function impactSnapshot(opts){
  opts = opts || {};
  if (opts.entity || opts.asOf) opts = { from:'2000-01-01', to:opts.asOf || TODAY, lender:['AEV','AHE'].includes(opts.entity) ? opts.entity : 'all', scope:'closed', at:'end' };
  const A = impactAggregate(opts), sup = r => r.n < 3 ? { label:r.label, suppressed:true } : { label:r.label, n:r.n, dollars:r.dollars, jobs:r.jobs };
  return { from:A.opts.from, to:A.opts.to, lender:A.opts.lender, n:A.n, dollars:A.dollars, target:A.target,
    criteria: A.criteria.map(c => ({ name:c.name, official:c.official, n:c.n, dollars:c.dollars, pctN:c.pctN, pctD:c.pctD })),
    jobs: { current:A.jobs.current, baseline:A.jobs.baseline, retained:A.jobs.retained, created:A.jobs.created, livingWage:A.jobs.livingWage, benefits:A.jobs.benefits, byTier:A.jobs.byTier, loansReporting:A.jobs.loansReporting },
    tierLabels: A.tierLabels, sectors: A.sectors.map(sup), focus: A.focus.map(sup), sessions: A.sessions, asOf: TODAY };
}
function vImpactSummary(s){
  impactCSS(); if (!s) return '<p class="muted">No impact snapshot published for this period.</p>';
  const off = s.criteria.find(c=>c.official) || s.criteria[0], tot = s.jobs.byTier.reduce((t,v)=>t+v,0);
  return `<div class="grid g4"><div class="card kpi"><div class="l">Loans</div><div class="v">${s.n}</div><div class="s">${$0(s.dollars)}</div></div>
    <div class="card kpi"><div class="l">${esc(off?.name||'Qualifying')}</div><div class="v">${pctS(off?.pctN)}</div><div class="s">${pctS(off?.pctD)} of dollars</div></div>
    <div class="card kpi"><div class="l">Jobs supported (FTE)</div><div class="v">${fte(s.jobs.current)}</div><div class="s">${fte(s.jobs.created)} created · ${fte(s.jobs.retained)} retained</div></div>
    <div class="card kpi"><div class="l">Living wage jobs</div><div class="v">${pctS(s.jobs.current?100*s.jobs.livingWage/s.jobs.current:null)}</div><div class="s">${fte(s.jobs.livingWage)} FTE</div></div></div>
    <div class="grid g2"><div class="card"><h3>Qualifying loans</h3><table><tr><th>Criterion</th><th class="n">By number</th><th class="n">By dollars</th></tr>${s.criteria.map(c=>`<tr><td>${esc(c.name)}</td><td class="n">${pctS(c.pctN)}</td><td class="n">${pctS(c.pctD)}</td></tr>`).join('')}</table></div>
    <div class="card"><h3>Jobs by wage tier</h3>${tot?`<div class="istack">${s.jobs.byTier.map((v,i)=>v?`<div style="flex:${v};background:${SEQ[i]}" title="${esc(s.tierLabels[i])}"></div>`:'').join('')}</div><table style="margin-top:8px">${s.jobs.byTier.map((v,i)=>`<tr><td><span class="ilegend" style="margin:0"><span><i style="background:${SEQ[i]}"></i>${esc(s.tierLabels[i])}</span></span></td><td class="n">${fte(v)} FTE</td></tr>`).join('')}</table>`:'<p class="muted">No jobs reported.</p>'}</div></div>
    <div class="card"><h3>Lending by sector</h3><table><tr><th>Sector</th><th class="n">Loans</th><th class="n">Dollars</th><th class="n">Jobs</th></tr>${s.sectors.map(r=>r.suppressed?`<tr><td>${esc(r.label)}</td><td colspan=3 class="n muted">Fewer than 3 loans, not shown</td></tr>`:`<tr><td>${esc(r.label)}</td><td class="n">${r.n}</td><td class="n">${$0(r.dollars)}</td><td class="n">${fte(r.jobs)}</td></tr>`).join('')}</table></div>`;
}
