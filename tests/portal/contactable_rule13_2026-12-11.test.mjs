// Contactable rule 13 (11 Dec 2026, plan "Contactable rules: EBITDA" v2):
// weighted EBITDA with the rule's own weights and starting years, computed by
// the same helpers as the Fit Score (window/anchor, renormalisation), legacy
// Y1-Y5 grid as the fit's own fallback, strict bounds, missing data, neutral
// defaults (off), manual choices untouched, the "Use the Fit Score values" copy.
// Engine lifted verbatim from search.html; synthetic companies only.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const page = readFileSync(new URL('../../portal/search.html', import.meta.url), 'utf8');
function liftFn(name){
  const start = page.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(name + ' not found');
  const braceStart = page.indexOf('{', page.indexOf(')', start));
  let depth = 0, j = braceStart;
  do { if (page[j] === '{') depth++; else if (page[j] === '}') depth--; j++; } while (depth > 0);
  return page.slice(start, j);
}
function liftConst(name){
  const m = page.match(new RegExp(`const ${name}\\s*=\\s*`));
  let depth = 0, j = m.index;
  do { if ('{[('.includes(page[j])) depth++; else if ('}])'.includes(page[j])) depth--; else if (page[j] === ';' && depth === 0) break; j++; } while (j < page.length);
  return page.slice(m.index, j + 1);
}
const ctStart = page.indexOf('// ── Contactable rules (Tier & Contactable plan, Phase 2)'), ctEnd = page.indexOf('function contactableBadge(');
const src = [
  'function num(v){ const n = Number(v); return isFinite(n) ? n : 0; }',
  liftConst('DEFAULT_FIT'), 'let fitCriteria = { ...DEFAULT_FIT };',
  liftFn('ramp'), liftFn('trapezoid'), liftFn('foundedYear'), liftFn('fitAge'),
  liftFn('hasOrbisFinData'), liftFn('finWindowYears'), liftFn('recencyWeightedAvg'), liftFn('weightedEbitda'),
  liftFn('legacyFinMetrics'), liftFn('computeOrbisFit'),
  page.slice(ctStart, ctEnd),
  'this.__x = { DEFAULT_FIT, ctConfig, contactableVerdicts, contactablePlan, weightedEbitda, computeOrbisFit, ctFitCopy, ctParseYears, ctSameWeights, ctWeightsText, CT_RULES };',
].join('\n\n');
const ctx = { console }; vm.createContext(ctx);
new vm.Script(src, { filename: 'lifted.js' }).runInContext(ctx);
const X = ctx.__x;
let fail = 0; const ok = (l, c) => { if (!c) fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); };
const near = (a, b, eps = 1e-6) => a != null && b != null && Math.abs(a - b) < eps;

// A company that passes every other default rule; EBITDA by year in th EUR (Orbis units).
const co = (id, ebitdaByYear, extra = {}) => ({
  id, name: id, status: 'Active', nationalLegalForm: 'Public limited company - SA', entityType: 'Corporate', peopleCounts: { sh: 1 },
  ownershipMeta: { shTypes: ['One or more named individuals or families'], guoType: 'One or more named individuals or families', guoName: 'MR TEST' },
  orbisFinancials: Object.fromEntries(Object.entries(ebitdaByYear).map(([y, e]) => [y, e == null ? { originalCurrency: 'EUR' } : { operatingRevenue: 8000, ebitda: e, numberOfEmployees: 40 }])),
  ...extra,
});
const on = (r13 = {}) => X.ctConfig({ rules: { r13: { on: true, minEbitdaM: 0.75, maxEbitdaM: 10, ...r13 } } });
const r13 = (v, id) => v.get(id).fails.find((f) => f.id === 'r13');
const fitW = X.DEFAULT_FIT.recencyWeights, fitY = X.DEFAULT_FIT.startingYears;

console.log('=== defaults (D7) ===');
const d = X.ctConfig({}).rules.r13;
ok('rule 13 is off by default, 0 to 10 M€, missing = not contactable', d.on === false && d.minEbitdaM === 0 && d.maxEbitdaM === 10 && d.missing === 'exclude');
ok('default weights and years = the Fit Score code defaults (35/25/20/12/8 %, 2025, 2024)', X.ctSameWeights(d, X.DEFAULT_FIT) && X.ctWeightsText(d.recencyWeights, d.startingYears) === '35/25/20/12/8 % · 2025, 2024');
ok('rule 5 defaults unchanged (D8): -3 to 10 M€', X.ctConfig({}).rules.r5.minEbitdaM === -3 && X.ctConfig({}).rules.r5.maxEbitdaM === 10);
ok('rule 13 is listed last (André, checklist C1)', X.CT_RULES[X.CT_RULES.length - 1].id === 'r13');
const small = co('small', { 2025: 100, 2024: 100 });
ok('off: never cuts, even a tiny EBITDA', !r13(X.contactableVerdicts([small], X.ctConfig({})), 'small'));

console.log('=== window, anchor, renormalisation (D2) ===');
const full = co('full', { 2025: 1000, 2024: 900, 2023: 800, 2022: 700, 2021: 600, 2020: 99999 });
const wf = X.weightedEbitda(full, fitW, fitY);
ok('anchor 2025: window 2025–2021 (2020 left out), 35/25/20/12/8 → €867k', near(wf.eur, 867000) && wf.years.join() === '2025,2024,2023,2022,2021' && wf.source === 'orbis');
const gap = co('gap', { 2025: 1000, 2024: 900, 2023: 800, 2021: 600 });
ok('2022 missing: the other weights renormalise (39.8/28.4/22.7/9.1 %) → 783/0.88', near(X.weightedEbitda(gap, fitW, fitY).eur, 783000 / 0.88));
const a24 = co('a24', { 2025: null, 2024: 900, 2023: 800, 2022: 700, 2021: 600, 2020: 500 });
const w24 = X.weightedEbitda(a24, fitW, fitY);
ok('no 2025 accounts (empty placeholder): anchor 2024, window 2024–2020', w24.years[0] === '2024' && w24.years[4] === '2020' && near(w24.eur, (0.35 * 900 + 0.25 * 800 + 0.2 * 700 + 0.12 * 600 + 0.08 * 500) * 1000));
const only25 = co('only25', { 2025: 1234 });
ok('only 2025: the value is the 2025 EBITDA', near(X.weightedEbitda(only25, fitW, fitY).eur, 1234000));
const stale = co('stale', { 2019: 5000, 2018: 5000 });
const ws = X.weightedEbitda(stale, fitW, fitY);
ok('last accounts 2019: anchor forced to 2024, window 2024–2020, no value', ws.years.join() === '2024,2023,2022,2021,2020' && ws.eur == null);
const own = co('own', { 2025: 2000, 2024: 1000, 2023: 1000 });
ok('its own starting years: ["2024"] anchors on 2024 even with 2025 accounts', near(X.weightedEbitda(own, fitW, ['2024']).eur, 1000000));
ok('its own weights: Y1 only → the anchor year alone', near(X.weightedEbitda(full, { Y1: 1, Y2: 0, Y3: 0, Y4: 0, Y5: 0 }, fitY).eur, 1000000));

console.log('=== same method as the Fit Score ===');
for (const c of [full, gap, a24, only25, stale, own]){
  const f = X.computeOrbisFit(c), w = X.weightedEbitda(c, fitW, fitY);
  ok(`${c.id}: Fit Score EBITDA Size value = rule 13 with the fit's weights/years (anchor ${f.anchorYear})`, (f.dims.size.value == null && w.eur == null) || near(f.dims.size.value, w.eur));
}

console.log('=== legacy fallback (D4) ===');
const legacy = { id: 'legacy', name: 'legacy', status: 'Active', nationalLegalForm: 'Public limited company - SA', entityType: 'Corporate', peopleCounts: { sh: 1 },
  ownershipMeta: small.ownershipMeta, financials: { Y1: { revenue: 5e6, ebitda: 1e6 }, Y2: { ebitda: 5e5 }, Y3: {}, Y4: {}, Y5: {} } };
const wl = X.weightedEbitda(legacy, { Y1: 0.5, Y2: 0.5, Y3: 0, Y4: 0, Y5: 0 }, fitY);
ok('no Orbis financials: the old Y1-Y5 grid with the rule\'s weights (50/50 → €750k)', wl.source === 'legacy' && near(wl.eur, 750000) && wl.years == null);
const vl = X.contactableVerdicts([legacy], on({ recencyWeights: { Y1: 0.5, Y2: 0.5, Y3: 0, Y4: 0, Y5: 0 } }));
ok('legacy €750k with min €0.75M → cut, reason says older figures', r13(vl, 'legacy')?.text === 'Rule 13: weighted EBITDA €0.75M (older 5-year figures), outside €0.75M to €10M');
const none = { ...legacy, id: 'none', financials: {} };
ok('no Orbis and no old figures → "no EBITDA on file"', r13(X.contactableVerdicts([none], on()), 'none')?.text === 'Rule 13: no EBITDA on file');

console.log('=== strict bounds, missing (D1, D5) ===');
const at = (id, e) => co(id, { 2025: e });
const list = [at('lo', 750), at('lo1', 751), at('hi', 10000), at('hi1', 9999), at('neg', -200), full, stale];
const v = X.contactableVerdicts(list, on());
ok('exactly €0.75M → cut (strictly above the minimum)', !!r13(v, 'lo') && !r13(v, 'lo1'));
ok('exactly €10M → cut (strictly below the maximum)', !!r13(v, 'hi') && !r13(v, 'hi1'));
ok('negative EBITDA → cut', !!r13(v, 'neg'));
ok('€867k passes 0.75–10', !r13(v, 'full'));
ok('reason text has value, years and bounds', r13(v, 'lo').text === 'Rule 13: weighted EBITDA €0.75M (2021–2025), outside €0.75M to €10M');
ok('no EBITDA in the window → not contactable by default, with the window in the reason', r13(v, 'stale')?.text === 'Rule 13: no EBITDA in 2020–2024');
ok('missing = passes → kept', !r13(X.contactableVerdicts([stale], on({ missing: 'keep' })), 'stale'));

console.log('=== preview and manual choices (D9) ===');
const both = co('both', { 2025: 100 });  // fails rule 5 (with min 1 M€) and rule 13
const manual = co('manual', { 2025: 100 }, { contactable: true, contactableSource: 'manual' });
const legacyManual = co('oldManual', { 2025: 100 }, { contactable: false });   // marked before the rules: counts as by hand
const cfg = X.ctConfig({ rules: { r5: { minEbitdaM: 1 }, r13: { on: true, minEbitdaM: 0.75, maxEbitdaM: 10 } } });
const pl = X.contactablePlan([both, manual, legacyManual, full], X.contactableVerdicts([both, manual, legacyManual, full], cfg));
ok('rule 5 is the first rule failed, rule 13 counted in "any rule"', pl.firstRule.r5 === 2 && !pl.firstRule.r13 && pl.anyRule.r5 === 2 && pl.anyRule.r13 === 1);
ok('manual choices (and pre-rules marks) are left alone', pl.manual === 2 && pl.cut.map((x) => x.c.id).join() === 'both,full');
ok('the cut carries both reasons in order (rule 5, then rule 13)', pl.cut[0].failed.join() === 'r5,r13');

console.log('=== "Use the Fit Score values" (D3) ===');
const fit = { recencyWeights: { Y1: 0.4, Y2: 0.3, Y3: 0.2, Y4: 0.1, Y5: 0 }, startingYears: ['2025'] };
const cp = X.ctFitCopy(fit);
fit.recencyWeights.Y1 = 0.9; fit.startingYears.push('2024');
ok('copies the fit\'s weights and years, as a copy (changing the fit later doesn\'t change it)', cp.recencyWeights.Y1 === 0.4 && cp.startingYears.join() === '2025');
ok('same / different from the fit is detected', X.ctSameWeights(cp, { recencyWeights: { Y1: 0.4, Y2: 0.3, Y3: 0.2, Y4: 0.1, Y5: 0 }, startingYears: ['2025'] }) && !X.ctSameWeights(cp, X.DEFAULT_FIT));
ok('starting years typed in any order → unique, most recent first', X.ctParseYears('2024, 2025,abc, 2025,') .join() === '2025,2024');
ok('% shown without float noise (7 % → "7")', X.ctWeightsText({ Y1: 0.07, Y2: 0.29, Y3: 0.2, Y4: 0.12, Y5: 0.08 }, ['2025']) === '7/29/20/12/8 % · 2025');

console.log('=== empty minimum / maximum = no limit (rules 5 and 13, checklist C1) ===');
const big = co('big', { 2025: 50000 }), tiny = co('tiny', { 2025: 500 }), loss = co('loss', { 2025: -5000 });
const has = (v, id, r) => v.get(id).fails.find((f) => f.id === r);
const noMax = X.contactableVerdicts([big, tiny], X.ctConfig({ rules: { r5: { maxEbitdaM: null }, r13: { on: true, minEbitdaM: 0.75, maxEbitdaM: null } } }));
ok('rule 13, no maximum: €50M passes', !has(noMax, 'big', 'r13'));
ok('rule 13, no maximum: €0.5M is cut, the reason names only the minimum', has(noMax, 'tiny', 'r13')?.text === 'Rule 13: weighted EBITDA €0.5M (2021–2025), at or below €0.75M');
ok('rule 5, no maximum: €50M passes', !has(noMax, 'big', 'r5'));
const noMin = X.contactableVerdicts([loss, big], X.ctConfig({ rules: { r5: { minEbitdaM: null, maxEbitdaM: 10 }, r13: { on: true, minEbitdaM: '', maxEbitdaM: 10 } } }));
ok('no minimum: a €-5M loss passes rules 5 and 13', !has(noMin, 'loss', 'r5') && !has(noMin, 'loss', 'r13'));
ok('no minimum: €50M is cut, the reason names only the maximum', has(noMin, 'big', 'r5')?.text === 'Rule 5: EBITDA €50M in 2025, at or above €10M' && has(noMin, 'big', 'r13')?.text === 'Rule 13: weighted EBITDA €50M (2021–2025), at or above €10M');
const none2 = X.contactableVerdicts([big, loss, stale], X.ctConfig({ rules: { r13: { on: true, minEbitdaM: null, maxEbitdaM: null } } }));
ok('both empty: never cut by the value, missing data still applies', !has(none2, 'big', 'r13') && !has(none2, 'loss', 'r13') && !!has(none2, 'stale', 'r13'));
ok('both limits set: rule 5 reason worded exactly as before (no "reason changes" on Apply)', has(X.contactableVerdicts([big], X.ctConfig({})), 'big', 'r5')?.text === 'Rule 5: EBITDA €50M in 2025, outside €-3M to €10M');

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
