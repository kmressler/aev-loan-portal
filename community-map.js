/* Community map (#/map): American Community Survey and 2020 Census overlays for Coatesville and the region,
   CDFI investment-area screening, ideas for support, and AEV loan locations. Staff only.
   Public data comes straight from the Census Bureau (api.census.gov, TIGERweb, the Census geocoder) and is cached
   in this browser. Loan locations are stored in the Supabase settings table (key "census"), never in this repository. */
(function(){
'use strict';

const COUNTIES = {
  '42029': { name:'Chester County',      msa:'37980', msaName:'Philadelphia metro' },
  '42011': { name:'Berks County',        msa:'39740', msaName:'Reading metro' },
  '42045': { name:'Delaware County',     msa:'37980', msaName:'Philadelphia metro' },
  '42071': { name:'Lancaster County',    msa:'29540', msaName:'Lancaster metro' },
  '42091': { name:'Montgomery County',   msa:'37980', msaName:'Philadelphia metro' },
  '42101': { name:'Philadelphia County', msa:'37980', msaName:'Philadelphia metro' }
};
const HOME = { place:'14712', name:'Coatesville city', center:[39.9826,-75.8238], zoom:13 };
const TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Census2020/MapServer/';
const API = 'https://api.census.gov/data/';
const DAY = 864e5;

/* ---------- helpers ---------- */
const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { if (v === null || v === undefined || v === '') return null; const x = +v; return (isNaN(x) || x < -99999) ? null : x; };  // Census uses -666666666 etc. for "not available"
const sum = (r, vs) => { let t = 0; for (const v of vs){ const x = num(r[v]); if (x === null) return null; t += x; } return t; };
const ratio = (a, b) => (a === null || b === null || !b) ? null : a / b;
const seq = (pre, a, b, suf) => { const o = []; for (let i = a; i <= b; i++) o.push(pre + String(i).padStart(3,'0') + suf); return o; };
const A = (pre, a, b) => seq(pre + '_', a, b, 'E');
const D = (pre, a, b) => seq(pre + '_', a, b, 'N');
const FMT = {
  pct: v => (v * 100).toFixed(v < .1 ? 1 : 0) + '%',
  usd: v => '$' + Math.round(v).toLocaleString('en-US'),
  num: v => Math.round(v).toLocaleString('en-US'),
  dens: v => Math.round(v).toLocaleString('en-US') + ' / sq mi',
  ratio: v => Math.round(v * 100) + '%'
};
const fmt = (ind, v) => v === null || v === undefined || !isFinite(v) ? '—' : FMT[ind.fmt](v);
const sqmi = p => (p && p.AREALAND) ? p.AREALAND / 2589988.11 : null;

/* ---------- indicators ---------- */
// need: 1 means a higher value usually signals more need, -1 the opposite, 0 neutral. Used only for wording.
const U18A = [...A('B01001',3,6), ...A('B01001',27,30)], O65A = [...A('B01001',20,25), ...A('B01001',44,49)];
const U18D = [...D('P12',3,6), ...D('P12',27,30)], O65D = [...D('P12',20,25), ...D('P12',44,49)];
const ACS = [
  { id:'poverty', g:'Income and jobs', label:'Poverty rate', fmt:'pct', need:1, vars:['C17002_001E','C17002_002E','C17002_003E'], f:r => ratio(sum(r,['C17002_002E','C17002_003E']), num(r.C17002_001E)), note:'Share of people with income below the poverty line (table C17002).' },
  { id:'mfi', g:'Income and jobs', label:'Median family income', fmt:'usd', need:-1, vars:['B19113_001E'], f:r => num(r.B19113_001E) },
  { id:'mfiPct', g:'Income and jobs', label:'Family income vs. area (CDFI test)', fmt:'ratio', need:-1, vars:['B19113_001E'], f:(r,b) => b && b.mfiBench ? ratio(num(r.B19113_001E), b.mfiBench) : null, note:'Median family income as a share of the greater of the statewide and metro median. 80% or less meets the CDFI Fund income test.' },
  { id:'mhi', g:'Income and jobs', label:'Median household income', fmt:'usd', need:-1, vars:['B19013_001E'], f:r => num(r.B19013_001E) },
  { id:'lowInc', g:'Income and jobs', label:'Households earning under $25,000', fmt:'pct', need:1, vars:A('B19001',1,5), f:r => ratio(sum(r,A('B19001',2,5)), num(r.B19001_001E)) },
  { id:'unemp', g:'Income and jobs', label:'Unemployment rate', fmt:'pct', need:1, vars:['B23025_003E','B23025_005E'], f:r => ratio(num(r.B23025_005E), num(r.B23025_003E)), note:'Unemployed share of the civilian labor force (table B23025).' },
  { id:'selfEmp', g:'Small business', label:'Self-employed workers', fmt:'pct', need:0, vars:['B24080_001E','B24080_005E','B24080_010E','B24080_015E','B24080_020E'], f:r => ratio(sum(r,['B24080_005E','B24080_010E','B24080_015E','B24080_020E']), num(r.B24080_001E)), note:'Workers who run their own business, incorporated or not (table B24080). A rough signal of local entrepreneurship.' },
  { id:'bach', g:'Small business', label:"Adults with a bachelor's degree or more", fmt:'pct', need:-1, vars:['B15003_001E',...A('B15003',22,25)], f:r => ratio(sum(r,A('B15003',22,25)), num(r.B15003_001E)) },
  { id:'renter', g:'Housing', label:'Renter households', fmt:'pct', need:0, vars:['B25003_001E','B25003_003E'], f:r => ratio(num(r.B25003_003E), num(r.B25003_001E)) },
  { id:'rentBurden', g:'Housing', label:'Renters paying 30%+ of income on rent', fmt:'pct', need:1, vars:['B25070_001E',...A('B25070',7,11)], f:r => ratio(sum(r,A('B25070',7,10)), (num(r.B25070_001E) ?? 0) - (num(r.B25070_011E) ?? 0) || null) },
  { id:'rentSevere', g:'Housing', label:'Renters paying 50%+ of income on rent', fmt:'pct', need:1, vars:['B25070_001E','B25070_010E','B25070_011E'], f:r => ratio(num(r.B25070_010E), (num(r.B25070_001E) ?? 0) - (num(r.B25070_011E) ?? 0) || null) },
  { id:'rent', g:'Housing', label:'Median gross rent', fmt:'usd', need:0, vars:['B25064_001E'], f:r => num(r.B25064_001E) },
  { id:'value', g:'Housing', label:'Median home value', fmt:'usd', need:-1, vars:['B25077_001E'], f:r => num(r.B25077_001E) },
  { id:'vacant', g:'Housing', label:'Vacant housing units', fmt:'pct', need:1, vars:['B25002_001E','B25002_003E'], f:r => ratio(num(r.B25002_003E), num(r.B25002_001E)) },
  { id:'noCar', g:'Access', label:'Households with no vehicle', fmt:'pct', need:1, vars:['B25044_001E','B25044_003E','B25044_010E'], f:r => ratio(sum(r,['B25044_003E','B25044_010E']), num(r.B25044_001E)) },
  { id:'noNet', g:'Access', label:'Households with no internet access', fmt:'pct', need:1, vars:['B28002_001E','B28002_013E'], f:r => ratio(num(r.B28002_013E), num(r.B28002_001E)) },
  { id:'lep', g:'Access', label:'Limited-English households', fmt:'pct', need:1, vars:['C16002_001E','C16002_004E','C16002_007E','C16002_010E','C16002_013E'], f:r => ratio(sum(r,['C16002_004E','C16002_007E','C16002_010E','C16002_013E']), num(r.C16002_001E)) },
  { id:'lepSpan', g:'Access', label:'Limited-English households (Spanish)', fmt:'pct', need:1, vars:['C16002_001E','C16002_004E'], f:r => ratio(num(r.C16002_004E), num(r.C16002_001E)) },
  { id:'pop', g:'People', label:'Population', fmt:'num', need:0, vars:['B01003_001E'], f:r => num(r.B01003_001E) },
  { id:'dens', g:'People', label:'Population density', fmt:'dens', need:0, vars:['B01003_001E'], f:(r,b,p) => ratio(num(r.B01003_001E), sqmi(p)) },
  { id:'poc', g:'People', label:'People of color', fmt:'pct', need:0, vars:['B03002_001E','B03002_003E'], f:r => { const t = num(r.B03002_001E), w = num(r.B03002_003E); return t && w !== null ? 1 - w / t : null; } },
  { id:'black', g:'People', label:'Black (non-Hispanic)', fmt:'pct', need:0, vars:['B03002_001E','B03002_004E'], f:r => ratio(num(r.B03002_004E), num(r.B03002_001E)) },
  { id:'hisp', g:'People', label:'Hispanic or Latino', fmt:'pct', need:0, vars:['B03002_001E','B03002_012E'], f:r => ratio(num(r.B03002_012E), num(r.B03002_001E)) },
  { id:'kids', g:'People', label:'Children under 18', fmt:'pct', need:0, vars:['B01001_001E',...U18A], f:r => ratio(sum(r,U18A), num(r.B01001_001E)) },
  { id:'seniors', g:'People', label:'Adults 65 and older', fmt:'pct', need:0, vars:['B01001_001E',...O65A], f:r => ratio(sum(r,O65A), num(r.B01001_001E)) }
];
const DEC = [
  { id:'pop', g:'People', label:'Population', fmt:'num', need:0, vars:['P1_001N'], f:r => num(r.P1_001N) },
  { id:'dens', g:'People', label:'Population density', fmt:'dens', need:0, vars:['P1_001N'], f:(r,b,p) => ratio(num(r.P1_001N), sqmi(p)) },
  { id:'poc', g:'People', label:'People of color', fmt:'pct', need:0, vars:['P9_001N','P9_005N'], f:r => { const t = num(r.P9_001N), w = num(r.P9_005N); return t && w !== null ? 1 - w / t : null; } },
  { id:'black', g:'People', label:'Black (non-Hispanic)', fmt:'pct', need:0, vars:['P9_001N','P9_006N'], f:r => ratio(num(r.P9_006N), num(r.P9_001N)) },
  { id:'hisp', g:'People', label:'Hispanic or Latino', fmt:'pct', need:0, vars:['P9_001N','P9_002N'], f:r => ratio(num(r.P9_002N), num(r.P9_001N)) },
  { id:'asian', g:'People', label:'Asian (non-Hispanic)', fmt:'pct', need:0, vars:['P9_001N','P9_008N'], f:r => ratio(num(r.P9_008N), num(r.P9_001N)) },
  { id:'kids', g:'People', label:'Children under 18', fmt:'pct', need:0, vars:['P12_001N',...U18D], f:r => ratio(sum(r,U18D), num(r.P12_001N)) },
  { id:'seniors', g:'People', label:'Adults 65 and older', fmt:'pct', need:0, vars:['P12_001N',...O65D], f:r => ratio(sum(r,O65D), num(r.P12_001N)) },
  { id:'units', g:'Housing', label:'Housing units', fmt:'num', need:0, vars:['H1_001N'], f:r => num(r.H1_001N) },
  { id:'vacant', g:'Housing', label:'Vacant housing units', fmt:'pct', need:1, vars:['H3_001N','H3_003N'], f:r => ratio(num(r.H3_003N), num(r.H3_001N)) },
  { id:'renter', g:'Housing', label:'Renter households', fmt:'pct', need:0, vars:['H4_001N','H4_004N'], f:r => ratio(num(r.H4_004N), num(r.H4_001N)) },
  { id:'freeClear', g:'Housing', label:'Homes owned free and clear', fmt:'pct', need:0, vars:['H4_001N','H4_003N'], f:r => ratio(num(r.H4_003N), num(r.H4_001N)), note:'Owner households with no mortgage, as a share of all occupied homes. Often older homeowners with equity.' }
];
const CDFI_IND = { id:'cdfi', g:'CDFI', label:'CDFI investment area screen', fmt:'num', cat:true };
const PROFILE = ['poverty','mfiPct','unemp','lowInc','selfEmp','rentBurden','vacant','noCar','noNet','lep','poc','pop'];
const RAMP = ['#f6f2df','#d6e6ae','#9fcb73','#559644','#1f5a36'];
const CAT = { poverty:'#c9971c', income:'#e0b84f', unemp:'#8a6d1d', multi:'#7a4f00', none:'#f0f1f3' };

/* ---------- state ---------- */
const CM = window.CM = {
  st: { county:'42029', level:'tract', ds:'acs', year:null, ind:'poverty', cdfi:true, loans:true, opacity:.72, sel:null, view:null },
  data: {}, geo: {}, bench: {}, cfg: null, map: null, layers: {}, msg: '', busy: false, placing: null
};

/* ---------- storage ---------- */
const lsGet = (k, maxAge) => { try { const o = JSON.parse(localStorage.getItem(k)); if (o && Date.now() - o.t < maxAge) return o.v; } catch(_){} return null; };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify({ t:Date.now(), v })); } catch(_){ try { Object.keys(localStorage).filter(x => x.startsWith('cm:')).forEach(x => localStorage.removeItem(x)); localStorage.setItem(k, JSON.stringify({ t:Date.now(), v })); } catch(__){} } };
const cloud = () => typeof CLOUD !== 'undefined' && CLOUD && typeof sb !== 'undefined' && sb;
const editor = () => typeof canEdit === 'function' && canEdit();

async function loadCfg(){
  if (CM.cfg) return CM.cfg;
  let v = null;
  if (cloud()){ const { data } = await sb.from('settings').select('*').eq('key','census').maybeSingle(); v = data?.value; }
  else { try { v = JSON.parse(localStorage.getItem('aev-census') || 'null'); } catch(_){} }
  CM.cfg = Object.assign({ apiKey:'', geocodes:{} }, v || {});
  return CM.cfg;
}
async function saveCfg(){
  if (!editor()) return;
  if (cloud()){ const { error } = await sb.from('settings').upsert({ key:'census', value:CM.cfg }); if (error){ CM.msg = 'Could not save: ' + error.message; paint(); } }
  else localStorage.setItem('aev-census', JSON.stringify(CM.cfg));
}

/* ---------- Census data ---------- */
async function latestAcs(){
  const c = lsGet('cm:acsyears', 7 * DAY); if (c) return c;
  const ys = [];
  for (let y = new Date().getFullYear() - 1; y >= 2020; y--){
    try { const r = await fetch(`${API}${y}/acs/acs5/variables/B01003_001E.json`); if (r.ok) ys.push(y); } catch(_){}
  }
  if (!ys.length) ys.push(2024);
  lsSet('cm:acsyears', ys); return ys;
}
async function censusGet(path, params){
  const ck = 'cm:' + path + '?' + new URLSearchParams(params);
  const c = lsGet(ck, 30 * DAY); if (c) return c;
  const key = CM.cfg && CM.cfg.apiKey;
  if (!key) throw Object.assign(new Error('A Census API key is needed.'), { needKey:true });
  const qs = new URLSearchParams(params); qs.set('key', key);
  let r;
  try { r = await fetch(API + path + '?' + qs); }
  catch(_){ throw Object.assign(new Error('The Census Bureau did not accept the API key, or could not be reached. Check the key below.'), { needKey:true }); }
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch(_){ throw Object.assign(new Error(/key/i.test(t) ? 'The Census Bureau did not accept the API key. Check it below.' : 'The Census Bureau returned an error: ' + t.replace(/<[^>]+>/g,' ').trim().slice(0,160)), { needKey:/key/i.test(t) }); }
  const [h, ...rows] = j; const out = rows.map(x => Object.fromEntries(h.map((k,i) => [k, x[i]])));
  lsSet(ck, out); return out;
}
// Fetch any number of variables (the API takes 50 at a time) and merge by geography.
async function fetchVars(path, vars, forClause, inClauses){
  const uniq = [...new Set(vars)], parts = [];
  for (let i = 0; i < uniq.length; i += 45) parts.push(uniq.slice(i, i + 45));
  const merged = new Map();
  for (const p of parts){
    const params = [['get', ['NAME', ...p].join(',')], ['for', forClause], ...(inClauses||[]).map(x => ['in', x])];
    const rows = await censusGet(path, params);
    for (const r of rows){ const id = gid(r); merged.set(id, Object.assign(merged.get(id) || {}, r)); }
  }
  return merged;
}
const gid = r => (r.state||'') + (r.county||'') + (r.tract||'') + (r['block group']||'') || r.us || r['metropolitan statistical area/micropolitan statistical area'] || r.place;
const dsPath = () => CM.st.ds === 'acs' ? `${CM.st.year}/acs/acs5` : '2020/dec/dhc';
const inds = () => CM.st.ds === 'acs' ? ACS : DEC;
const allVars = list => list.flatMap(i => i.vars || []);

async function loadData(){
  const s = CM.st, st = s.county.slice(0,2), co = s.county.slice(2), path = dsPath();
  const key = `${path}|${s.county}`;
  const where = s.level === 'tract' ? ['tract:*', [`state:${st}`, `county:${co}`]] : ['block group:*', [`state:${st}`, `county:${co}`, 'tract:*']];
  const k2 = key + '|' + s.level;
  if (!CM.data[k2]) CM.data[k2] = await fetchVars(path, allVars(inds()), where[0], where[1]);
  // Tract data is always needed for the CDFI screen, even when block groups are on screen.
  if (s.ds === 'acs' && !CM.data[key + '|tract']) CM.data[key + '|tract'] = await fetchVars(path, allVars(ACS), 'tract:*', [`state:${st}`, `county:${co}`]);
  if (!CM.bench[key]){
    const v = allVars(inds()), b = {};
    b.county = [...(await fetchVars(path, v, `county:${co}`, [`state:${st}`])).values()][0];
    b.state = [...(await fetchVars(path, v, `state:${st}`)).values()][0];
    if (st === '42') b.home = [...(await fetchVars(path, v, `place:${HOME.place}`, ['state:42'])).values()][0];
    if (s.ds === 'acs'){
      b.us = [...(await fetchVars(path, ['B23025_003E','B23025_005E','B19113_001E'], 'us:1')).values()][0];
      b.msa = [...(await fetchVars(path, ['B19113_001E'], `metropolitan statistical area/micropolitan statistical area:${COUNTIES[s.county].msa}`)).values()][0];
      b.mfiBench = Math.max(num(b.state?.B19113_001E) || 0, num(b.msa?.B19113_001E) || 0) || null;
      b.usUnemp = ratio(num(b.us?.B23025_005E), num(b.us?.B23025_003E));
    }
    CM.bench[key] = b;
  }
}
async function loadGeo(){
  const s = CM.st, k = s.county + '|' + s.level;
  const get = async (ck, layer, where, off) => {
    const c = lsGet(ck, 90 * DAY); if (c) return c;
    const u = TIGER + layer + '/query?' + new URLSearchParams({ where, outFields:'GEOID,NAME,AREALAND', outSR:'4326', f:'geojson', maxAllowableOffset:off, geometryPrecision:5 });
    const r = await fetch(u); if (!r.ok) throw new Error('Census boundaries did not load (' + r.status + ').');
    const j = await r.json(); if (!j.features) throw new Error('Census boundaries did not load.');
    lsSet(ck, j); return j;
  };
  const w = `STATE='${s.county.slice(0,2)}' AND COUNTY='${s.county.slice(2)}'`;
  if (!CM.geo[s.county + '|tract']) CM.geo[s.county + '|tract'] = await get('cm:geo:tract:' + s.county, 6, w, .0002);
  if (s.level === 'bg' && !CM.geo[k]) CM.geo[k] = await get('cm:geo:bg:' + s.county, 8, w, .0002);
  if (!CM.geo.home) CM.geo.home = await get('cm:geo:home', 26, `STATE='42' AND PLACE='${HOME.place}'`, .0001);
}

/* ---------- CDFI investment area screen ----------
   12 CFR 1805.201(b)(3)(ii): a metro census tract qualifies if poverty >= 20%, OR median family income <= 80% of the
   greater of the statewide or metro median, OR unemployment >= 1.5x the national rate. County-level population-loss
   tests and the CDFI Fund's own data vintage are not checked here: confirm in the CDFI Fund's CIMS mapping system. */
function cdfi(tractRow, b){
  if (!tractRow || !b) return null;
  const pov = ACS[0].f(tractRow), mfi = num(tractRow.B19113_001E), mfiP = b.mfiBench ? ratio(mfi, b.mfiBench) : null;
  const un = ratio(num(tractRow.B23025_005E), num(tractRow.B23025_003E));
  const tests = [
    { k:'poverty', label:'Poverty rate at least 20%', v:pov, show:pov === null ? '—' : FMT.pct(pov), pass:pov !== null && pov >= .2 },
    { k:'income', label:`Family income at or below 80% of ${b.mfiBench ? FMT.usd(b.mfiBench) : 'area median'}`, v:mfiP, show:mfiP === null ? '—' : FMT.ratio(mfiP) + (mfi ? ` (${FMT.usd(mfi)})` : ''), pass:mfiP !== null && mfiP <= .8 },
    { k:'unemp', label:`Unemployment at least 1.5× the U.S. rate (${b.usUnemp ? FMT.pct(1.5 * b.usUnemp) : '—'})`, v:un, show:un === null ? '—' : FMT.pct(un), pass:un !== null && b.usUnemp && un >= 1.5 * b.usUnemp }
  ];
  const passed = tests.filter(t => t.pass);
  return { tests, eligible:passed.length > 0, cat: passed.length > 1 ? 'multi' : passed.length ? passed[0].k : 'none' };
}
const CATLBL = { poverty:'Qualifies: poverty', income:'Qualifies: income', unemp:'Qualifies: unemployment', multi:'Qualifies: two or more tests', none:'Does not qualify' };

/* ---------- ideas for support ---------- */
function ideas(r, b, elig){
  if (!r) return [];
  const g = id => { const i = ACS.find(x => x.id === id); return i ? i.f(r, b) : null; };
  const c = id => { const i = ACS.find(x => x.id === id); return b && b.county ? i.f(b.county, b) : null; };
  const out = [], P = FMT.pct;
  if (elig && elig.eligible) out.push(['CDFI target market', 'This tract screens as a CDFI investment area, so lending here counts toward the 60% target-market test. Prioritize outreach and keep the address on file for each loan.']);
  const pov = g('poverty'), low = g('lowInc'), un = g('unemp'), se = g('selfEmp'), seC = c('selfEmp');
  if ((pov !== null && pov >= .2) || (low !== null && low >= .25)) out.push(['Business Microloan with development services', `Poverty is ${pov === null ? '—' : P(pov)} and ${low === null ? '—' : P(low)} of households earn under $25,000. Small, flexible microloans paired with budgeting, credit-building and business-plan coaching fit here.`]);
  if (un !== null && b && b.usUnemp && un >= 1.5 * b.usUnemp) out.push(['Jobs-focused lending', `Unemployment is ${P(un)}, at least 1.5 times the national rate. Favor borrowers who will hire locally and connect with workforce partners such as PA CareerLink Chester County.`]);
  if (se !== null && seC !== null && se < .7 * seC) out.push(['Entrepreneurship pipeline', `Only ${P(se)} of workers are self-employed versus ${P(seC)} countywide. Start-up workshops, a pre-loan readiness track and referrals from churches and community groups can surface new borrowers.`]);
  else if (se !== null && seC !== null && se > 1.2 * seC) out.push(['Growth capital for existing businesses', `${P(se)} of workers are self-employed, above the ${P(seC)} county rate. Existing owners may be ready to move from a microloan to a Community Development Loan for equipment, inventory or a storefront.`]);
  const rb = g('rentBurden'), vac = g('vacant');
  if (rb !== null && rb >= .5) out.push(['Affordable housing and Community Development Loans', `${P(rb)} of renters pay 30% or more of income on rent. Community Development Loans to nonprofit and mission-driven developers, and Bridge Loans while they wait on grants or tax credits, can add affordable units.`]);
  if (vac !== null && vac >= .12) out.push(['Reuse of vacant property', `${P(vac)} of housing units are vacant. Rehab and commercial-corridor projects are candidates for Community Development or Bridge Loans, alongside the Coatesville Redevelopment Authority and county programs.`]);
  const nn = g('noNet'), nc = g('noCar'), lep = g('lep');
  if (nn !== null && nn >= .12) out.push(['In-person and offline access', `${P(nn)} of households have no internet. Offer paper applications, phone check-ins and help at the library or a partner office instead of online-only steps.`]);
  if (nc !== null && nc >= .15) out.push(['Meet people close to home', `${P(nc)} of households have no vehicle. Hold office hours within walking distance or on transit lines.`]);
  if (lep !== null && lep >= .05) out.push(['Bilingual services', `${P(lep)} of households have limited English. Provide Spanish-language materials and a bilingual development-services coach.`]);
  return out;
}

/* ---------- page ---------- */
window.vMap = function(){
  setTimeout(mount, 0);
  return `<style>
  .cm{display:grid;grid-template-columns:1fr 400px;gap:14px}
  .cm-map{height:calc(100vh - 210px);min-height:520px;border-radius:10px;border:1px solid var(--line);background:#e9ece6}
  .cm-bar{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:12px}
  .cm-bar label{display:flex;flex-direction:column;font-size:12px;color:var(--muted);gap:3px}
  .cm-side{height:calc(100vh - 210px);min-height:520px;overflow:auto}
  .cm-side .card{margin-bottom:12px}
  .cm-leg{background:#fff;padding:8px 10px;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.2);font:12px/1.4 -apple-system,Segoe UI,sans-serif;max-width:240px}
  .cm-leg i{display:inline-block;width:14px;height:14px;margin-right:6px;vertical-align:-2px;border-radius:3px}
  .cm-t td{padding:4px 6px;font-size:12.5px}.cm-t th{padding:4px 6px;font-size:11px}.cm-t td:first-child{width:50%}
  .cm-idea{border-left:3px solid var(--gold);background:var(--goldbg);padding:6px 10px;margin:6px 0;border-radius:4px;font-size:13px}
  .cm-idea b{display:block;color:var(--deep)}
  .cm-pass{color:var(--ok);font-weight:600}.cm-fail{color:var(--muted)}
  .cm-msg{margin-bottom:10px}
  @media (max-width:900px){.cm{grid-template-columns:1fr}.cm-side{height:auto}}
  </style>
  <div class="row" style="justify-content:space-between"><h2>Community map</h2><div class="small muted" id="cm-src"></div></div>
  <div id="cm-msg" class="cm-msg"></div>
  <div class="cm-bar" id="cm-bar"></div>
  <div class="cm"><div><div id="cm-map" class="cm-map"></div></div><div class="cm-side" id="cm-side"><div class="card muted">Loading map…</div></div></div>`;
};

async function loadScriptOnce(src, integrity){ if (document.querySelector(`script[src="${src}"]`)) return; await new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; if (integrity){ s.integrity = integrity; s.crossOrigin = 'anonymous'; } s.onload = ok; s.onerror = () => no(new Error('Could not load ' + src)); document.head.appendChild(s); }); }
async function leaflet(){
  if (window.L && L.map) return;
  if (!document.querySelector('link[data-cm]')){ const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css'; l.integrity = 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H'; l.crossOrigin = 'anonymous'; l.dataset.cm = 1; document.head.appendChild(l); }
  await loadScriptOnce('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH');
}

async function mount(){
  const el = document.getElementById('cm-map'); if (!el) return;
  try {
    await leaflet(); await loadCfg();
    if (!CM.st.year){ const ys = await latestAcs(); CM.years = ys; CM.st.year = ys[0]; }
    if (!document.getElementById('cm-map')) return;
    if (CM.map){ CM.st.view = [CM.map.getCenter(), CM.map.getZoom()]; CM.map.remove(); CM.map = null; }
    const m = CM.map = L.map(el, { zoomControl:true, preferCanvas:false });
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_';
    L.tileLayer(esri + 'Base/MapServer/tile/{z}/{y}/{x}', { maxZoom:19, maxNativeZoom:16, attribution:'Basemap &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors · Data: U.S. Census Bureau' }).addTo(m);
    m.createPane('cmLabels'); m.getPane('cmLabels').style.zIndex = 450; m.getPane('cmLabels').style.pointerEvents = 'none';
    L.tileLayer(esri + 'Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom:19, maxNativeZoom:16, pane:'cmLabels' }).addTo(m);
    if (CM.st.view) m.setView(CM.st.view[0], CM.st.view[1]); else m.setView(HOME.center, HOME.zoom);
    m.on('click', ev => { if (CM.placing) placeAt(ev.latlng); });
    CM.legend = L.control({ position:'bottomright' }); CM.legend.onAdd = () => { const d = L.DomUtil.create('div','cm-leg'); d.id = 'cm-leg'; return d; }; CM.legend.addTo(m);
    bar(); await refresh();
  } catch(err){ CM.msg = err.message || String(err); paint(); console.error(err); }
}

function bar(){
  const s = CM.st, b = document.getElementById('cm-bar'); if (!b) return;
  const list = inds(), groups = [...new Set(list.map(i => i.g))];
  const opts = (s.ds === 'acs' ? `<optgroup label="CDFI"><option value="cdfi" ${s.ind==='cdfi'?'selected':''}>${CDFI_IND.label}</option></optgroup>` : '') +
    groups.map(g => `<optgroup label="${e(g)}">${list.filter(i => i.g === g).map(i => `<option value="${i.id}" ${s.ind===i.id?'selected':''}>${e(i.label)}</option>`).join('')}</optgroup>`).join('');
  b.innerHTML = `
    <label>Data<select onchange="CM.set('ds',this.value)"><option value="acs" ${s.ds==='acs'?'selected':''}>American Community Survey (5-year)</option><option value="dec" ${s.ds==='dec'?'selected':''}>2020 Census</option></select></label>
    ${s.ds==='acs' ? `<label>Years<select onchange="CM.set('year',+this.value)">${(CM.years||[s.year]).map(y => `<option value="${y}" ${y===s.year?'selected':''}>${y-4}–${y}</option>`).join('')}</select></label>` : ''}
    <label>Show<select onchange="CM.set('ind',this.value)" style="max-width:300px">${opts}</select></label>
    <label>Areas<select onchange="CM.set('level',this.value)"><option value="tract" ${s.level==='tract'?'selected':''}>Census tracts</option><option value="bg" ${s.level==='bg'?'selected':''}>Block groups</option></select></label>
    <label>County<select onchange="CM.set('county',this.value)">${Object.entries(COUNTIES).map(([k,c]) => `<option value="${k}" ${s.county===k?'selected':''}>${e(c.name)}</option>`).join('')}</select></label>
    <label style="flex-direction:row;align-items:center;gap:6px;color:var(--ink)">${s.ds==='acs'?`<input type="checkbox" ${s.cdfi?'checked':''} onchange="CM.set('cdfi',this.checked)"> CDFI outline`:''}</label>
    <label style="flex-direction:row;align-items:center;gap:6px;color:var(--ink)"><input type="checkbox" ${s.loans?'checked':''} onchange="CM.set('loans',this.checked)"> AEV loans</label>
    <label>Shading<input type="range" min="0.2" max="1" step="0.05" value="${s.opacity}" oninput="CM.set('opacity',+this.value,true)"></label>
    <button class="btn" onclick="CM.csv()">Download CSV</button>
    <button class="btn" onclick="CM.home()">Coatesville</button>`;
}

CM.set = async (k, v, light) => {
  const s = CM.st; s[k] = v;
  if (k === 'ds'){ if (!inds().some(i => i.id === s.ind)) s.ind = 'pop'; if (v === 'acs' && s.ind === 'pop') s.ind = 'poverty'; }
  if (k === 'level' || k === 'county' || k === 'ds' || k === 'year') s.sel = null;
  if (light){ restyle(); return; }
  bar(); await refresh(k === 'county');
};
CM.home = () => { if (CM.st.county !== '42029') CM.set('county','42029'); CM.map && CM.map.setView(HOME.center, HOME.zoom); };

async function refresh(fit){
  CM.busy = true; CM.msg = ''; paint();
  try { await loadGeo(); draw(fit); } catch(err){ CM.msg = err.message; CM.busy = false; paint(); return; }
  try { await loadData(); CM.needKey = false; }
  catch(err){ CM.msg = err.needKey ? '' : err.message; CM.needKey = !!err.needKey; CM.keyErr = err.needKey && CM.cfg.apiKey ? err.message : ''; }
  CM.busy = false; restyle(); drawLoans(); paint();
}

/* ---------- drawing ---------- */
const cur = () => { const s = CM.st; return CM.data[`${dsPath()}|${s.county}|${s.level}`]; };
const tracts = () => CM.data[`${CM.st.year}/acs/acs5|${CM.st.county}|tract`];
const bench = () => CM.bench[`${dsPath()}|${CM.st.county}`] || CM.bench[`${CM.st.year}/acs/acs5|${CM.st.county}`];
const indObj = () => CM.st.ind === 'cdfi' ? CDFI_IND : (inds().find(i => i.id === CM.st.ind) || inds()[0]);
const label = p => { const t = (p.GEOID||'').slice(5,11); const tn = (+t.slice(0,4)) + (t.slice(4) !== '00' ? '.' + t.slice(4) : ''); return p.GEOID.length === 12 ? `Block group ${p.GEOID.slice(11)}, tract ${tn}` : `Tract ${tn}`; };

function draw(fit){
  const m = CM.map; if (!m) return;
  for (const k of ['area','tractLine','home']) if (CM.layers[k]){ m.removeLayer(CM.layers[k]); CM.layers[k] = null; }
  const s = CM.st, g = CM.geo[s.county + '|' + s.level];
  CM.layers.area = L.geoJSON(g, { style:() => ({ weight:.6, color:'#fff', fillOpacity:0 }), onEachFeature:(f, ly) => {
    ly.on('click', ev => { if (CM.placing){ placeAt(ev.latlng); return; } CM.st.sel = f.properties.GEOID; restyle(); paint(); const sd = document.getElementById('cm-side'); if (sd) sd.scrollTop = 0; });
    ly.on('mouseover', () => { ly.setStyle({ weight:2, color:'#1f3d17' }); });
    ly.on('mouseout', () => restyleOne(ly));
    ly.bindTooltip(() => tip(f.properties), { sticky:true });
  }}).addTo(m);
  CM.layers.tractLine = L.geoJSON(CM.geo[s.county + '|tract'], { interactive:false, style:() => ({ weight:0, fill:false }) }).addTo(m);
  CM.layers.home = L.geoJSON(CM.geo.home, { interactive:false, style:{ color:'#1f3d17', weight:2.5, dashArray:'6 4', fill:false } }).addTo(m);
  if (fit) m.fitBounds(CM.layers.area.getBounds());
}
function tip(p){
  const ind = indObj(), r = cur()?.get(p.GEOID);
  let v;
  if (ind.cat){ const c = cdfi(tracts()?.get(p.GEOID.slice(0,11)), bench()); v = c ? CATLBL[c.cat] : '—'; }
  else v = r ? fmt(ind, ind.f(r, bench(), p)) : '—';
  return `<b>${e(label(p))}</b><br>${e(ind.label)}: ${e(v)}`;
}
function breaks(vals){
  const v = vals.filter(x => x !== null && isFinite(x)).sort((a,b) => a - b); if (!v.length) return [];
  const q = [.2,.4,.6,.8].map(p => v[Math.min(v.length - 1, Math.floor(p * v.length))]);
  return [...new Set(q)];
}
function restyle(){
  const ly = CM.layers.area; if (!ly) return;
  const ind = indObj(), data = cur(), b = bench();
  CM.br = [];
  if (!ind.cat && data){ const vals = []; ly.eachLayer(l => { const r = data.get(l.feature.properties.GEOID); vals.push(r ? ind.f(r, b, l.feature.properties) : null); }); CM.br = breaks(vals); }
  ly.eachLayer(restyleOne);
  // gold outline around tracts that screen as CDFI investment areas
  const tl = CM.layers.tractLine, td = tracts();
  if (tl) tl.eachLayer(l => { const c = CM.st.ds === 'acs' && CM.st.cdfi && td ? cdfi(td.get(l.feature.properties.GEOID), b) : null; l.setStyle(c && c.eligible ? { weight:3, color:'#c9971c', opacity:1, fill:false } : { weight:0, fill:false }); });
  if (tl) tl.bringToFront(); if (CM.layers.home) CM.layers.home.bringToFront();
  legend();
}
function colorFor(v){ if (v === null || !isFinite(v)) return null; let i = 0; while (i < CM.br.length && v >= CM.br[i]) i++; return RAMP[Math.min(i, RAMP.length - 1)]; }
function restyleOne(l){
  const p = l.feature.properties, ind = indObj(), b = bench(), sel = CM.st.sel === p.GEOID;
  let fill = null;
  if (ind.cat){ const c = cdfi(tracts()?.get(p.GEOID.slice(0,11)), b); fill = c ? CAT[c.cat] : null; }
  else { const r = cur()?.get(p.GEOID); fill = r ? colorFor(ind.f(r, b, p)) : null; }
  l.setStyle({ fillColor: fill || '#cfd3d8', fillOpacity: fill ? CM.st.opacity : .15, weight: sel ? 3 : fill ? .6 : .8, color: sel ? '#b42318' : fill ? '#ffffff' : '#7a8594' });
  if (sel) l.bringToFront();
}
function legend(){
  const d = document.getElementById('cm-leg'); if (!d) return;
  const ind = indObj();
  let h = `<b>${e(ind.label)}</b><br>`;
  if (ind.cat) h += Object.entries(CATLBL).map(([k,t]) => `<i style="background:${CAT[k]}"></i>${e(t)}`).join('<br>');
  else if (CM.br.length){ const edges = [null, ...CM.br, null]; h += RAMP.slice(0, CM.br.length + 1).map((c,i) => `<i style="background:${c}"></i>${edges[i] === null ? 'under ' + fmt(ind, edges[i+1]) : edges[i+1] === null ? fmt(ind, edges[i]) + ' or more' : fmt(ind, edges[i]) + ' – ' + fmt(ind, edges[i+1])}`).join('<br>'); }
  else h += '<span class="muted">No data yet</span>';
  h += `<br><i style="background:transparent;border:2px dashed #1f3d17"></i>Coatesville city`;
  if (CM.st.ds === 'acs' && CM.st.cdfi) h += `<br><i style="background:transparent;border:3px solid #c9971c"></i>Screens as CDFI investment area`;
  if (CM.st.loans) h += `<br><i style="background:#1f5a36;border-radius:50%"></i>Active loan <i style="background:#e0a526;border-radius:50%;margin-left:6px"></i>Pipeline`;
  d.innerHTML = h;
}

/* ---------- side panel ---------- */
function paint(){
  const msg = document.getElementById('cm-msg'), side = document.getElementById('cm-side'), src = document.getElementById('cm-src');
  if (!side) return;
  if (msg) msg.innerHTML = CM.msg ? `<div class="flag">${e(CM.msg)}</div>` : CM.busy ? `<div class="small muted">Loading Census data…</div>` : '';
  if (src) src.textContent = CM.st.ds === 'acs' ? `ACS 5-year estimates ${CM.st.year - 4}–${CM.st.year} · U.S. Census Bureau` : '2020 Census (Demographic and Housing Characteristics) · U.S. Census Bureau';
  side.innerHTML = (CM.needKey ? keyCard() : '') + (CM.st.sel ? areaCard(CM.st.sel) : overviewCard()) + loansCard() + (CM.needKey ? '' : keyCard(true)) + aboutCard();
}
function keyCard(small){
  if (small) return editor() ? `<div class="card small"><details><summary class="muted">Census API key</summary><div class="row" style="margin-top:8px"><input id="cm-key" type="text" value="${e(CM.cfg.apiKey)}" placeholder="Paste key" style="flex:1"><button class="btn sm" onclick="CM.saveKey()">Save</button></div></details></div>` : '';
  return `<div class="card" style="border-top:3px solid var(--gold)"><h3>Connect to the Census Bureau</h3>
    <p class="small">The Census Bureau now asks every app for a free API key before it returns survey numbers. Boundaries, Coatesville's outline and loan locations already work without it.</p>
    <ol class="small" style="padding-left:18px;margin:6px 0"><li>Request a key at <a href="https://api.census.gov/data/key_signup.html" target="_blank" rel="noopener">api.census.gov/data/key_signup.html</a> (organization: Alliance for Economic Vitality).</li><li>Click the activation link in the email.</li><li>Paste the key here. It is saved for all staff.</li></ol>
    ${CM.keyErr ? `<div class="flag">${e(CM.keyErr)}</div>` : ''}
    ${editor() ? `<div class="row"><input id="cm-key" type="text" value="${e(CM.cfg.apiKey)}" placeholder="Census API key" style="flex:1"><button class="btn pri" onclick="CM.saveKey()">Save key</button></div>` : '<p class="small muted">Ask an administrator or editor to add the key.</p>'}</div>`;
}
CM.saveKey = async () => { const v = (document.getElementById('cm-key')?.value || '').trim(); CM.cfg.apiKey = v; await saveCfg(); CM.keyErr = ''; await refresh(); };

function compareRows(ids, rowOf, cols){
  const list = inds();
  return ids.map(id => list.find(i => i.id === id)).filter(Boolean).map(i => `<tr><td>${e(i.label)}</td>${cols.map(c => { const r = rowOf(c); return `<td class="n">${r ? fmt(i, i.f(r, bench(), c.props)) : '—'}</td>`; }).join('')}</tr>`).join('');
}
function overviewCard(){
  const b = bench(), cty = COUNTIES[CM.st.county];
  const ids = CM.st.ds === 'acs' ? PROFILE.filter(x => x !== 'pop').concat('pop') : DEC.map(i => i.id).filter(x => x !== 'dens');
  const cols = [ ...(b && b.home ? [{ k:'home', name:'Coatesville' }] : []), { k:'county', name:cty.name.replace(' County','') + ' Co.' }, { k:'state', name:'PA' } ];
  const t = b ? `<table class="cm-t"><tr><th></th>${cols.map(c => `<th class="n">${e(c.name)}</th>`).join('')}</tr>${compareRows(ids, c => b[c.k], cols)}</table>` : '<p class="small muted">Numbers appear once the Census key is added.</p>';
  let elig = '';
  const td = tracts();
  if (CM.st.ds === 'acs' && td && b){ const all = [...td.values()].map(r => cdfi(r, b)); const n = all.filter(c => c && c.eligible).length; elig = `<p class="small"><b>${n} of ${all.length}</b> tracts in ${e(cty.name)} screen as CDFI investment areas (gold outline). Benchmarks: ${e(cty.msaName)} and statewide median family income, greater one ${b.mfiBench ? FMT.usd(b.mfiBench) : '—'}; U.S. unemployment ${b.usUnemp ? FMT.pct(b.usUnemp) : '—'}.</p>`; }
  return `<div class="card"><h3>Coatesville at a glance</h3>${elig}${t}<p class="small muted" style="margin-top:8px">Click any area on the map for its profile, CDFI screen and ideas for support.</p></div>`;
}
function areaCard(id){
  const g = CM.geo[CM.st.county + '|' + CM.st.level], f = g && g.features.find(x => x.properties.GEOID === id); if (!f) return '';
  const p = f.properties, r = cur()?.get(id), b = bench(), tr = tracts()?.get(id.slice(0,11));
  const elig = CM.st.ds === 'acs' ? cdfi(tr, b) : null;
  const ids = CM.st.ds === 'acs' ? PROFILE : DEC.map(i => i.id);
  const cols = [{ k:'sel', name:'This area', props:p }, { k:'county', name:'County' }, ...(b && b.home ? [{ k:'home', name:'Coatesville' }] : [])];
  const table = r ? `<table class="cm-t"><tr><th></th>${cols.map(c => `<th class="n">${e(c.name)}</th>`).join('')}</tr>${compareRows(ids, c => c.k === 'sel' ? r : b && b[c.k], cols)}</table>` : '<p class="small muted">No survey numbers loaded for this area yet.</p>';
  const cd = elig ? `<h3 style="margin-top:12px">CDFI investment area screen ${id.length === 12 ? '<span class="small muted">(parent tract)</span>' : ''}</h3>
    <div>${elig.eligible ? '<span class="pill p-ok">Screens as eligible</span>' : '<span class="pill p-mute">Does not screen as eligible</span>'}</div>
    <table class="cm-t" style="margin-top:6px">${elig.tests.map(t => `<tr><td>${e(t.label)}</td><td class="n ${t.pass?'cm-pass':'cm-fail'}">${e(t.show)} ${t.pass?'✓':''}</td></tr>`).join('')}</table>` : '';
  const id2 = CM.st.ds === 'acs' ? ideas(id.length === 12 ? r : tr, b, elig) : [];
  const ls = loanPoints().filter(x => x.g && (x.g.bg === id || x.g.tract === id));
  return `<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${e(label(p))}</h3><button class="btn sm" onclick="CM.st.sel=null;CM.restyle();CM.paint()">Close</button></div>
    <div class="small muted" style="margin:4px 0 10px">GEOID ${e(id)} · ${sqmi(p) ? sqmi(p).toFixed(2) + ' sq mi' : ''}${id.length === 12 ? ' · Block group estimates have wide margins of error; read them as rough.' : ''}</div>
    ${table}${cd}
    ${id2.length ? `<h3 style="margin-top:12px">Ways to support</h3>${id2.map(([t,d]) => `<div class="cm-idea"><b>${e(t)}</b>${e(d)}</div>`).join('')}` : ''}
    ${ls.length ? `<h3 style="margin-top:12px">AEV loans here</h3>${ls.map(x => `<div class="small"><a href="#/loans/${e(x.l.id)}">${e(x.b.name)} · ${e(x.l.ref)}</a> ${e(money(x.l.amount))}</div>`).join('')}` : ''}</div>`;
}

/* ---------- AEV loans ---------- */
const money = c => '$' + Math.round((c||0) / 100).toLocaleString('en-US');
function loanPoints(){
  if (typeof DB === 'undefined' || !DB.loans) return [];
  return DB.loans.filter(l => !['chargedoff'].includes(l.status)).map(l => {
    const b = (DB.borrowers||[]).find(x => x.id === l.borrowerId) || { name:'?' };
    const g = CM.cfg && CM.cfg.geocodes[b.id];
    return { l, b, g: g && g.a === (b.address||'') ? g : (g && g.manual ? g : null) };
  });
}
const PIPE = new Set(['inquiry','application','underwriting','approved','closing']);
function drawLoans(){
  const m = CM.map; if (!m) return;
  if (CM.layers.loans){ m.removeLayer(CM.layers.loans); CM.layers.loans = null; }
  if (!CM.st.loans) return;
  const grp = CM.layers.loans = L.layerGroup().addTo(m);
  for (const x of loanPoints()){
    if (!x.g || x.g.lat == null) continue;
    const pipe = PIPE.has(x.l.status), paid = x.l.status === 'paidoff';
    const r = 6 + Math.min(10, Math.sqrt((x.l.amount||0) / 100 / 5000) * 2.2);
    L.circleMarker([x.g.lat, x.g.lng], { radius:r, color:'#fff', weight:2, fillColor: paid ? '#98a2b3' : pipe ? '#e0a526' : '#1f5a36', fillOpacity:.95 })
      .bindPopup(`<b>${e(x.b.name)}</b><br>${e(x.l.ref)} · ${e(money(x.l.amount))}<br>${e((typeof STATUS !== 'undefined' && STATUS[x.l.status]) || x.l.status)}${x.g.tract ? `<br>Tract ${e(x.g.tract.slice(5))}` : ''}<br><a href="#/loans/${e(x.l.id)}">Open loan</a>`)
      .addTo(grp);
  }
}
function loansCard(){
  const pts = loanPoints(); if (!pts.length) return '';
  const b = bench(), td = tracts();
  const live = pts.filter(x => x.l.status !== 'paidoff');
  const inTM = live.filter(x => x.g && x.g.tract && td && td.get(x.g.tract) && cdfi(td.get(x.g.tract), b)?.eligible);
  const known = live.filter(x => x.g && x.g.tract && td && td.get(x.g.tract));
  const tot = a => a.reduce((t,x) => t + (x.l.amount||0), 0);
  const share = known.length ? `<p class="small"><b>${money(tot(inTM))} of ${money(tot(known))}</b> (${tot(known) ? Math.round(100 * tot(inTM) / tot(known)) : 0}%) of located active and pipeline loans sit in tracts that screen as CDFI investment areas. The CDFI Fund looks for at least 60% of financing in the target market.</p>` : '';
  const rows = pts.map(x => {
    const street = hasStreet(x.b.address), m = CM.rowMsg[x.b.id];
    const st = x.g ? (x.g.tract ? `Tract ${e(x.g.tract.slice(5))}${x.g.manual ? ' (placed)' : ''}` : 'Placed') : !x.b.address ? '<span class="pill p-warn">No address</span>' : !street ? '<span class="pill p-warn">Needs street address</span>' : 'Not located';
    const btn = !editor() ? '' : `${street ? `<button class="btn sm" onclick="CM.locate('${e(x.b.id)}')">${x.g ? 'Redo' : 'Locate'}</button>` : `<button class="btn sm" onclick="editBorrower('${e(x.b.id)}')">Add address</button>`}<button class="btn sm" onclick="CM.place('${e(x.b.id)}')">Place</button>`;
    return `<tr><td><a href="#/loans/${e(x.l.id)}">${e(x.b.name)}</a><div class="small muted">${e(x.l.ref)} · ${e(money(x.l.amount))}</div><div class="small muted">${e(x.b.address || 'No address on file')}</div>${m ? `<div class="small" style="color:${m.bad ? 'var(--bad)' : 'var(--ok)'}">${e(m.text)}</div>` : ''}</td><td class="small">${st}</td><td class="row" style="gap:4px;flex-wrap:nowrap">${btn}</td></tr>`;
  }).join('');
  const missing = new Set(pts.filter(x => !x.g && hasStreet(x.b.address)).map(x => x.b.id)).size;
  const noStreet = new Set(pts.filter(x => !x.g && !hasStreet(x.b.address)).map(x => x.b.id)).size;
  return `<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">AEV loans on the map</h3>${editor() && missing ? `<button class="btn sm pri" onclick="CM.locateAll()">Locate ${missing}</button>` : ''}</div>
    ${CM.placing ? `<div class="flag">Click the map where ${e(((DB.borrowers||[]).find(x => x.id === CM.placing)||{}).name)} is located. <a href="#" onclick="CM.placing=null;CM.msg='';CM.map&&(CM.map.getContainer().style.cursor='');CM.paint();return false">Cancel</a></div>` : ''}
    ${share}${noStreet ? `<p class="small">${noStreet} borrower${noStreet > 1 ? 's have' : ' has'} only a city on file, so the geocoder can't find ${noStreet > 1 ? 'them' : 'it'}. Add a street address on the borrower page, or click Place and then click the spot on the map.</p>` : ''}<table class="cm-t">${rows}</table>
    <p class="small muted" style="margin-top:6px">Locate sends the borrower's street address to the Census Bureau geocoder to find the census tract. Locations are saved in the portal database for staff only.</p></div>`;
}
async function geocode(addr){
  const u = 'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?' + new URLSearchParams({ address:addr, benchmark:'Public_AR_Current', vintage:'Census2020_Current', layers:'Census Tracts,Census Block Groups', format:'jsonp' });
  return new Promise((ok, no) => {
    const cb = 'cmgeo' + Math.random().toString(36).slice(2); const s = document.createElement('script');
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); no(new Error('The Census geocoder did not answer.')); }, 25000);
    window[cb] = d => { done(); const mt = d?.result?.addressMatches?.[0]; if (!mt) return ok(null); const gg = mt.geographies || {};
      ok({ lat:mt.coordinates.y, lng:mt.coordinates.x, tract:gg['Census Tracts']?.[0]?.GEOID || '', bg:gg['Census Block Groups']?.[0]?.GEOID || '', matched:mt.matchedAddress }); };
    s.src = u + '&callback=' + cb; s.onerror = () => { done(); no(new Error('The Census geocoder could not be reached.')); }; document.head.appendChild(s);
  });
}
// A geocodable address needs a house number and street, not just "Coatesville, PA".
function hasStreet(a){ a = String(a || ''); return /\d+[A-Za-z]?\s+[A-Za-z]/.test(a) && !/^\s*(p\.?\s*o\.?\s*box|box)\b/i.test(a); }
function cleanAddr(a){ return String(a || '').replace(/[\r\n]+/g, ', ').replace(/,?\s*(suite|ste\.?|unit|apt\.?|floor|fl\.?|#)\s*[\w-]+/ig, '').replace(/\s+/g, ' ').replace(/(,\s*)+/g, ', ').trim(); }
CM.rowMsg = {};
CM.locate = async (bid, quiet) => {
  const b = (DB.borrowers||[]).find(x => x.id === bid); if (!b) return false;
  const say = (text, bad) => { CM.rowMsg[bid] = { text, bad }; if (!quiet) paint(); };
  if (!hasStreet(b.address)){ say(`"${b.address || 'No address'}" has no street address, so it can't be located. Add one on the borrower page, or use Place.`, true); return false; }
  say('Locating…');
  try {
    const tries = [...new Set([cleanAddr(b.address), cleanAddr(b.address).replace(/\b(\d+)\s+([NSEW])\.\s/i, '$1 $2 ')])];
    let r = null; for (const t of tries){ r = await geocode(t); if (r) break; }
    if (!r){ say(`The Census geocoder couldn't match "${b.address}". Check the spelling and ZIP code, or use Place.`, true); return false; }
    CM.cfg.geocodes[bid] = Object.assign({ a:b.address }, r);
    say(`Found: ${r.matched}${r.tract ? '' : ' (outside the census tracts loaded)'}`);
    if (!quiet){ await saveCfg(); drawLoans(); restyle(); paint(); CM.map.setView([r.lat, r.lng], Math.max(CM.map.getZoom(), 14)); }
    return true;
  } catch(err){ say(err.message, true); return false; }
};
CM.locateAll = async () => {
  const ids = [...new Set(loanPoints().filter(x => !x.g && hasStreet(x.b.address)).map(x => x.b.id))];
  for (const id of ids){ CM.msg = `Locating ${ids.indexOf(id) + 1} of ${ids.length}…`; paint(); await CM.locate(id, true); }
  CM.msg = ''; await saveCfg(); drawLoans(); restyle(); paint();
};
CM.place = bid => { CM.placing = bid; const b = (DB.borrowers||[]).find(x => x.id === bid) || {}; CM.msg = `Click the map where ${b.name || 'the borrower'} is located.`; if (CM.map) CM.map.getContainer().style.cursor = 'crosshair'; paint(); };
async function placeAt(ll){
  const bid = CM.placing; CM.placing = null; CM.msg = ''; if (CM.map) CM.map.getContainer().style.cursor = '';
  const b = (DB.borrowers||[]).find(x => x.id === bid) || {};
  // find the tract and block group that contain the point
  let tract = '', bg = '';
  const inside = (feat) => { const pt = [ll.lng, ll.lat]; const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates; return polys.some(p => pip(pt, p[0])); };
  const tg = CM.geo[CM.st.county + '|tract'], bgg = CM.geo[CM.st.county + '|bg'];
  if (tg){ const f = tg.features.find(inside); if (f) tract = f.properties.GEOID; }
  if (bgg){ const f = bgg.features.find(inside); if (f) bg = f.properties.GEOID; }
  CM.cfg.geocodes[bid] = { a:b.address || '', lat:ll.lat, lng:ll.lng, tract, bg, manual:true };
  CM.rowMsg[bid] = { text: tract ? `Placed in tract ${tract.slice(5)}.` : 'Placed outside the county on screen, so no tract was recorded.' };
  await saveCfg(); drawLoans(); restyle(); paint();
}
function pip(pt, ring){ let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++){ const [xi, yi] = ring[i], [xj, yj] = ring[j]; if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) c = !c; } return c; }

function aboutCard(){
  return `<div class="card small muted"><b>About these numbers.</b> ACS figures are 5-year survey estimates with margins of error, and block groups are the least precise. The CDFI screen applies the CDFI Fund's three tract tests (poverty, family income, unemployment) to the selected survey years. It does not check county population-loss tests, and the CDFI Fund may use a different vintage, so confirm eligibility in the CDFI Fund's CIMS mapping tool before you rely on it in the application.</div>`;
}

/* ---------- export ---------- */
CM.csv = () => {
  const data = cur(); if (!data){ CM.msg = 'No survey numbers loaded yet.'; paint(); return; }
  const list = inds(), b = bench(), g = CM.geo[CM.st.county + '|' + CM.st.level];
  const head = ['GEOID','Area', ...list.map(i => i.label), ...(CM.st.ds === 'acs' ? ['CDFI screen'] : [])];
  const rows = g.features.map(f => { const p = f.properties, r = data.get(p.GEOID); const c = CM.st.ds === 'acs' ? cdfi(tracts()?.get(p.GEOID.slice(0,11)), b) : null;
    return [p.GEOID, label(p), ...list.map(i => { const v = r ? i.f(r, b, p) : null; return v === null || !isFinite(v) ? '' : (i.fmt === 'pct' || i.fmt === 'ratio') ? (v * 100).toFixed(1) : Math.round(v); }), ...(c ? [CATLBL[c.cat]] : [])]; });
  const csv = [head, ...rows].map(r => r.map(x => /[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g,'""') + '"' : x).join(',')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv' }));
  a.download = `aev-community-${CM.st.ds === 'acs' ? 'acs' + CM.st.year : 'census2020'}-${CM.st.county}-${CM.st.level}.csv`; a.click();
};

CM.restyle = restyle; CM.paint = paint;
CM._test = { cdfi, ideas, ACS, DEC, breaks };
})();
if ((location.hash || '').startsWith('#/map') && typeof render === 'function') render();
