// 30 Nov 2026 (outreach.audienceSplit, André's plan M2/M5/M7): Outreach → Metrics gets Companies / People / All next to
// the period (starts on Companies), a breakdown by Audience, the daily chart by audience and, under People, the one-to-one
// emails of the Investor CRM / Network. metricsScope is run from its own source text. Synthetic data only.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../../portal/outreach.html', import.meta.url), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const A = await import('../../portal/audience.js');
let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); };

ok('the choice is behind the switch, Companies selected first', /<select id="mAudience" data-feature="outreach.audienceSplit"[^>]*>\s*<option value="companies" selected>Companies<\/option><option value="people">People<\/option><option value="all">All<\/option>/.test(html));
ok('breakdown by Audience, behind the switch', html.includes('<option value="audience" data-feature="outreach.audienceSplit">Audience</option>'));
ok('the choice re-renders the metrics', html.includes("['mPeriod', 'mTest', 'mAudience'].forEach"));
ok('one-to-one log read only with the switch on', html.includes("isOn('outreach.audienceSplit') ? getDocs(query(collection(db, 'outreachPeopleSends')"));
ok('One-to-one tile only under People', html.includes("isOn('outreach.audienceSplit') && aud === 'people' ? [tile('One-to-one emails (Investor CRM / Network)'"));
ok('the chart has its legend and hint ids', html.includes('id="mChartLegend"') && html.includes('id="mChartHint"'));

// metricsScope on its own
const m = html.match(/const metricsAudience = [\s\S]*?\n    function metricsScope\([\s\S]*?\n    \}\n/);
ok('metricsScope found', !!m);
const now = Date.now(), d = (n) => now - n * 86400000;
const data = {
  threads: [
    { id: 't1', companyId: 'c1', firstTouchAt: d(2) }, { id: 't2', companyId: 'c2', firstTouchAt: d(2), isTest: true },
    { id: 't3', companyId: null, firstTouchAt: d(3) }, { id: 't4', companyId: 'c3', firstTouchAt: d(60) },
  ],
  messages: [{ companyId: 'c1', createdAt: d(2) }, { companyId: null, createdAt: d(3) }, { companyId: null, createdAt: d(3), via: 'gmail' }],
  answers: [],
  peopleSends: [{ kind: 'outreach', sent: 3, at: d(1) }, { kind: 'notice', sent: 9, at: d(1) }, { kind: 'outreach', sent: 2, at: d(1), isTest: true }, { kind: 'outreach', sent: 5, at: d(90) }],
};
const run = (on, aud, opts) => {
  const els = { mPeriod: { value: '30' }, mTest: { checked: false }, mAudience: { value: aud } };
  return new Function('$', 'isOn', 'metricsData', 'tsMs', 'inAudience', m[0] + '; return metricsScope;')((id) => els[id], (k) => on && k === 'outreach.audienceSplit', data, (x) => x, A.inAudience)(opts);
};
let r = run(false, 'companies');
ok('Off: everything as before (2 conversations, 2 emails), whatever the hidden select says', r.threads.length === 2 && r.messages.length === 2 && r.aud === 'all');
r = run(true, 'companies');
ok('Companies: only t1 (test and older left out), 1 email', r.threads.map((t) => t.id).join() === 't1' && r.messages.length === 1);
r = run(true, 'people');
ok('People: only t3 and its email; one-to-one = the non-test Investor CRM / Network send in the period', r.threads.map((t) => t.id).join() === 't3' && r.messages.length === 1 && r.oneToOne.length === 1 && r.oneToOne[0].sent === 3);
r = run(true, 'all');
ok('All: both', r.threads.length === 2);
r = run(true, 'companies', { allAudiences: true });
ok('the Audience breakdown sees both audiences while Companies is chosen', r.threads.length === 2);

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
