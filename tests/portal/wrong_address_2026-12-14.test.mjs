// 14 Dec 2026: "Wrong address…" and "Send email 1 to…" on a company in a campaign's Companies list (switch outreach.wrongAddress).
// When the buttons show is run from the page's own source text; the counts, the trust label and the Search CRM row are checked
// in the source. Synthetic data only.
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const html = read('../../portal/outreach.html');
const search = read('../../portal/search.html');
const feats = read('../../portal/features.js');
const CT = await import(new URL('../../portal/contact-trust.js', import.meta.url));
let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); };

const bre = html.match(/const BOUNCED_RE = [^\n]*\n/);
const block = html.match(/    const WRONG_RE = [\s\S]*?\n    const wrongBtn = /);
ok('the page logic is found', !!bre && !!block);
const LIVE_ENROL = ['pending', 'active', 'awaiting_approval', 'awaiting_task', 'paused'];
const make = (on, state = 'on') => new Function('isOn', 'stateOf', 'currentFlags', 'LIVE_ENROL', bre[0] + block[0].replace(/const wrongBtn = $/, '') + '; return { canMarkWrong, canRightAddress, isWrongEnrol };')(
  (k) => on.includes(k), () => state, () => ({}), LIVE_ENROL);
const P = make(['outreach.wrongAddress']), OFF = make([]), TEST = make(['outreach.wrongAddress'], 'test');
const camp = { status: 'active', audienceType: 'companies' };
// the real case's shape: first address removed after email 1, the general address still running at step 3
const root = { id: 'en1', companyId: 'co1', status: 'removed', stopReason: 'wrong email', threadId: 'th1', currentStep: 1, recipient: { email: 'ludo@ferragens.example.test' } };
const track = { id: 'en1__t1', companyId: 'co1', status: 'active', threadId: 'th2', currentStep: 2, trackOf: 'en1', recipient: { email: 'geral@ferragens.example.test' } };

ok('shown on a company whose address got email 1 (even removed since)', P.canMarkWrong(camp, [root, track]) === true);
ok('switch off: not shown', OFF.canMarkWrong(camp, [root, track]) === false && OFF.canRightAddress(camp, [{ ...root, status: 'stopped', stopReason: 'Wrong address' }]) === false);
ok('Test: only on a test campaign', TEST.canMarkWrong(camp, [root, track]) === false && TEST.canMarkWrong({ ...camp, isTest: true }, [root, track]) === true);
ok('nobody got email 1 yet: not shown', P.canMarkWrong(camp, [{ ...root, status: 'active', threadId: null, currentStep: 0 }]) === false);
ok('someone of the company replied: not shown', P.canMarkWrong(camp, [{ ...root, status: 'replied' }, track]) === false);
ok('a bounced address is not offered; with nothing else written to, not shown', P.canMarkWrong(camp, [{ ...root, status: 'stopped', stopReason: 'Email bounced' }]) === false);
ok('a people campaign / a finished campaign: not shown', P.canMarkWrong({ ...camp, audienceType: 'people' }, [root]) === false && P.canMarkWrong({ ...camp, status: 'finished' }, [root]) === false);
const marked = { ...root, status: 'stopped', stopReason: 'Wrong address: left' };
ok('"Wrong address" is recognised, and is not a bounce', P.isWrongEnrol(marked) && !/bounce/i.test(marked.stopReason) && !P.isWrongEnrol({ ...marked, stopReason: 'Email bounced' }));
ok('after a mark and Skip: Send email 1 to… is shown, also while the general address runs', P.canRightAddress(camp, [marked, track]) === true);
ok('once the right address runs: Send email 1 to… is gone', P.canRightAddress(camp, [marked, track, { id: 'en1__t2', status: 'active', wrongFrom: 'ludo@ferragens.example.test' }]) === false);
ok('the general address can still be marked after the first one', P.canMarkWrong(camp, [marked, track]) === true);

ok('Companies list: "N wrong address" apart from bounced, in the group summary', html.includes("wrongN ? `${wrongN} wrong address` : ''") && html.includes('stoppedN - bouncedN - wrongN'));
ok('Companies list: the bounce counts are unchanged', html.includes("bouncedN = g.filter(x => x.status === 'stopped' && /bounce|can't receive/i.test(x.stopReason || '')).length") && html.includes("filter(t => t.status === 'stopped' && /bounce/i.test(t.stopReason || '')).length + ' bounced'"));
ok('per-row view: wrong address counted, button next to Goes to', html.includes("' wrong address']") && html.includes("canMarkWrong(c, [e, ...(tracksOf.get(e.id) || [])]) ? ' ' + wrongBtn(e)"));
ok('the clicks open the windows', html.includes("if (op === 'wrong') { openWrongAddress(e); return; }") && html.includes("if (op === 'right') { openRightAddress(e); return; }"));
ok('Confirm marks it, then the same window goes on with Send email 1 to…', html.includes("action: 'markWrongAddress', enrolmentId: e.id, email: pick, note:") && html.includes('setTimeout(() => openRightAddress(e, res), 0)') && html.includes("action: 'rightAddress', enrolmentId: e.id, email: pick") && html.includes("$('modalCancel').textContent = 'Skip'"));
ok('the Skip label goes back to Cancel when the window closes', html.includes("$('modalCancel').textContent = 'Cancel'"));
ok('the new track says which wrong address it replaces', html.includes('right address after ${esc(x.wrongFrom)} was wrong'));
ok('the switch is in the portal list', feats.includes("['outreach.wrongAddress', 'Outreach', 'release', 'Wrong address'"));

ok('trust: Wrong replaces every other status, with its own pill and strike-through', CT.trustOf({ status: 'wrong', confirmedAt: 'x' }) === 'wrong' && CT.STATUS.wrong === 'Wrong address' && CT.TRUST_CSS.includes('.trust-text--wrong') && !CT.usable('wrong', true));
ok('trust: the company address marked wrong (for that address only)', CT.companyEmailTrust({ companyEmail: 'g@x.example.test', companyEmailWrong: { email: 'g@x.example.test' } }) === 'wrong' && CT.companyEmailTrust({ companyEmail: 'n@x.example.test', companyEmailWrong: { email: 'g@x.example.test' } }) === 'tool');
ok('Search CRM: a wrong address is struck through, labelled, and comes off by hand', search.includes("wrong: ['Wrong address', 'badge-red']") && search.includes("const reachDead = (e) => e.status === 'bounced' || e.status === 'wrong';") && search.includes('data-cewrong="1"') && search.includes('companyEmailWrong: null'));
ok('Search CRM: "Wrong address" is not offered in the status list unless the address has it', search.includes("filter(([k]) => k !== 'wrong' || e.status === 'wrong')"));

console.log(fail ? `\n${fail} FAILED` : '\nAll passed');
process.exit(fail ? 1 : 0);
