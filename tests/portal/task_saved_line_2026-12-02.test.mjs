// 2 Dec 2026 (outreach.taskKeepEdits, António on the Jacinto call): Save on a task card stayed on "Saving…" because the card waited
// for the whole list to be drawn again (held by another card with unsaved edits, or skipped while the focus was in a card), so he
// saved three times. Now the card closes itself with a green line when the server answers. Synthetic data only.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../../portal/outreach.html', import.meta.url), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); };

ok('the save success branch closes the card itself before the list is drawn again',
  /taskPick\.delete\(t\.id\);\n\s*showTaskSaved\(el, t, r, payload\);[^\n]*\n\s*clearTaskDirty\(t\.id\);/.test(html));
ok('the saved line is behind the switch', /function showTaskSaved\(el, t, x, payload\) \{\n\s*if \(!keepEditsOn\(\) \|\| !el\.isConnected\) return;/.test(html));
ok('the "Tasks changed" note stays in view (sticky)', /data-todoheld style="[^"]*position:sticky/.test(html));

// taskSavedText on its own
const m = html.match(/    function taskSavedText\(t, x, payload\) \{[\s\S]*?\n    \}\n/);
ok('taskSavedText found', !!m);
const CALL_RESULTS = [['interested', 'Interested'], ['not_now', 'Not now']];
const CHANNEL_LABELS = { call: 'Call', other: 'Other' };
const dayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pickedLabel = (t, k) => ({ answered: 'Answered', no_answer: 'No answer' }[k] || k);
const taskSavedText = new Function('CALL_RESULTS', 'CHANNEL_LABELS', 'dayFmt', 'pickedLabel', `${m[0]}; return taskSavedText;`)(CALL_RESULTS, CHANNEL_LABELS, dayFmt, pickedLabel);

const t = { companyName: 'Example Lda' };
let s = taskSavedText(t, { reminderTaskId: 'r1', stopped: 2 }, { outcome: 'answered', result: 'not_now', reminder: { channel: 'call', at: '2027-06-02T10:00:00Z' } });
ok('answered, Not now, with a reminder: says where the new task is', s === '✓ Saved: Answered · Not now. Next follow-up: Call on Wed, 2 Jun 2027, a new task under Later. The sequence stopped.');
s = taskSavedText(t, { status: 'open', dueAt: '2026-12-03T09:00:00Z' }, { outcome: 'no_answer' });
ok('no answer with a next attempt: says when this task opens again', s.startsWith('✓ Saved: No answer. This task opens again on Thu, 3 Dec 2026'));
ok('plain save', taskSavedText(t, {}, { outcome: 'answered' }) === '✓ Saved: Answered.');

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
