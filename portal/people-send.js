// Relationship emails — Investor CRM / Network "Send email" and the admin
// "notify investors" / "send update" (Outreach Phase 5c). Goes through the
// outreachPeopleSend Cloud Function (admin sign-in, suppression, test mode,
// usage bar) instead of the old Netlify notify function and its shared secret.
import { auth, db, addReads } from './firebase-config.js';
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-functions.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-firestore.js";
import { isOn, stateOf, currentFlags } from './features.js';

const call = httpsCallable(getFunctions(auth.app, 'us-central1'), 'outreachPeopleSend', { timeout: 120000 });

// Same payload as before: { recipients: [{ email, name }], subject, message, from, kind?, combined?, doc… }.
// Returns { sent, skipped: [{ email, reason }], isTest }; throws an Error with a readable message.
export async function sendPeopleEmail(payload) {
  try { return (await call(payload)).data; }
  catch (e) { throw new Error(e?.message || String(e)); }
}

// CCSL (9 Oct): the "Add the email footer" tick in the Send email dialogs starts
// from the one-to-one default in Outreach → Settings → Email footer (read once).
let footerDefaultP = null;
export function syncFooterTick(el) {
  if (!el) return;
  footerDefaultP ||= getDoc(doc(db, 'outreachSettings', 'global'))
    .then(s => { addReads(1); return s.exists() && s.data()?.footerDefaults?.oneToOne === true; })
    .catch(() => false);
  el.checked = false;
  footerDefaultP.then(on => { el.checked = on; });
}

const REASON = { unsubscribed: 'unsubscribed', hard_bounce: 'address bounced', complaint: 'marked as spam', provider_suppressed: 'blocked by the provider' };
// One line for the success message: who was left out, and whether it was a test.
export function sendNote(r) {
  const parts = [];
  if (r?.skipped?.length) parts.push(`Not sent to ${r.skipped.map(s => `${s.email} (${REASON[s.reason] || s.reason})`).join(', ')}.`);
  if (r?.isTest) parts.push('Test mode is on — it went to the test address.');
  return parts.join(' ');
}

// 30 Nov 2026 (switch outreach.formatChoice): Format — Plain text / Formatted (HTML), per email. The default follows
// Plain-text emails in production (On → Plain text), the same setting the server uses for Compose and replies.
export const formatDefault = () => (stateOf(currentFlags(), 'outreach.plainText', 'production') === 'on' ? 'text' : 'html');
export function syncFormatPick(el) { if (el) el.value = formatDefault(); }
// The request field: only while the switch is on for this viewer (Off: nothing is sent, as before).
export const formatField = (el) => (el && isOn('outreach.formatChoice') ? { format: el.value === 'text' ? 'text' : 'html' } : {});
