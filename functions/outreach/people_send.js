// outreachPeopleSend — one-to-one and small-group relationship emails (Phase
// 5c, "Outreach Phase 5 - People Campaigns & Recurring Emails Spec.md" §6).
// Replaces the Netlify notify function: the Investor CRM and Network "Send
// email" buttons and the admin "notify investors" / "send update" emails.
//
// Same payload and the same branded templates as before, but:
//   - admin sign-in instead of a shared secret kept in Firestore;
//   - the full-access Resend key from Secret Manager (sends from douropartners.pt);
//   - suppressed addresses are skipped (outreach: any suppression; investor
//     notices: bounces and complaints only — an outreach unsubscribe doesn't
//     stop document notices to a registered investor);
//   - test mode sends everything to the test address;
//   - each call is logged in outreachPeopleSends and feeds the usage bar.
// The pages keep writing their own activity entries (crmActivities, …).
//
// data: { recipients: [{ email, name }], subject, message, from: "andre"|"antonio"|"noreply",
//         kind: "outreach"|undefined, combined?, docName?, docCategory?, docDescription?, docUrl?,
//         footer?: true|false (CCSL, 9 Oct — else the one-to-one default in Settings),
//         format?: "text"|"html" (30 Nov, switch outreach.formatChoice — honoured only with the switch On;
//                  default Formatted; Formatted now also carries a text version) }

const P = require("../access/perms"); // team access: who may call what
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { REGION, RESEND_READ_KEY, relationshipSenders } = require("./config");
const { normEmail, isValidEmail } = require("./util");
const store = require("./store");
const resend = require("./resend");
const { buildHtml, buildOutreachHtml, buildOutreachText, buildNoticeText } = require("./branded");
const { wantsFooter, footerSource } = require("./render");
const Usage = require("../usage"); // Team & access → Usage (best-effort counters)

const { db, FieldValue } = store;
const MAX_RECIPIENTS = 250;
const BATCH = 100; // Resend batch limit
// Server-side allow-list: the page sends a key, never an address.
// Built from this team's relationship senders (instance settings): one per
// person (keyed by their short name) and one without an owner ("noreply").
function sendersOf() {
  const out = {};
  for (const s of relationshipSenders()) out[s.owner || "noreply"] = { email: s.email, name: s.displayName };
  return out;
}
const NOTICE_BLOCKING = ["hard_bounce", "complaint", "provider_suppressed"];

function fail(code, reason, message) { throw new HttpsError(code, message, { reason }); }

async function peopleSend(data, caller, { formatChoice = false } = {}) {
  const { recipients, subject, message, from, kind, combined, docName, docCategory, docDescription, docUrl, footer } = data || {};
  // 30 Nov (outreach.formatChoice): null = the switch is Off → HTML only, exactly as before.
  const format = formatChoice ? (data?.format === "text" ? "text" : "html") : null;
  if (!Array.isArray(recipients) || !recipients.length || !String(subject || "").trim() || !String(message || "").trim()) fail("invalid-argument", "missing_fields", "Recipients, subject and message are required.");
  if (recipients.length > MAX_RECIPIENTS) fail("invalid-argument", "too_many", `Too many recipients (max ${MAX_RECIPIENTS}).`);
  const bad = recipients.find((r) => !isValidEmail(normEmail(r?.email)));
  if (bad) fail("invalid-argument", "bad_email", `Invalid recipient email: ${bad?.email || "(missing)"}`);

  await P.loadIdentity();
  const SENDERS = sendersOf();
  const owners = Object.keys(SENDERS).filter((k) => k !== "noreply");
  const isOutreach = kind === "outreach";
  const sender = SENDERS[from] || SENDERS.noreply;
  if (!sender) fail("failed-precondition", "no_sender", "No sending address is set up for this team (instance settings).");
  // The other person of a two-person team is copied on outreach.
  const other = isOutreach && owners.length === 2 && owners.includes(from) ? SENDERS[owners.find((k) => k !== from)] : null;
  const doc = { docName, docCategory, docDescription, docUrl };
  const subj = String(subject).trim(), msg = String(message).trim();

  // Suppression (deduped by address).
  const seen = new Set(), list = [], skipped = [];
  for (const r of recipients) {
    const email = normEmail(r.email);
    if (seen.has(email)) continue;
    seen.add(email);
    const sup = await store.findSuppression(email);
    if (sup && (isOutreach || NOTICE_BLOCKING.includes(sup.reason))) { skipped.push({ email, reason: sup.reason }); continue; }
    list.push({ email, name: String(r.name || "").slice(0, 160) });
  }
  if (!list.length) return { sent: 0, skipped };

  const settings = await store.getSettings();
  const redirect = settings.testMode ? normEmail(settings.campaignTestRecipient || (settings.testRecipients || [])[0]) : null;
  if (settings.testMode && !redirect) fail("failed-precondition", "no_test_address", "Test mode is on but no test address is set (Outreach → Settings).");
  const to = (addrs) => (redirect ? [redirect] : addrs);
  const tag = (addrs) => (redirect ? `[TEST → ${addrs.join(", ")}] ${subj}` : subj);
  const base = { from: `${sender.name} <${sender.email}>`, ...(other && !redirect ? { cc: [`${other.name} <${other.email}>`] } : {}) };
  // CCSL (9 Oct): relationship emails may carry the entity line (and the privacy
  // mention once that page is live) — never a removal link. Off by default.
  let legalLines = [];
  const withFooter = isOutreach && wantsFooter(footer, undefined, settings.footerDefaults?.oneToOne);
  if (withFooter) {
    const c = await db().doc(`outreachCompliance/${settings.complianceBlockId || "default"}`).get();
    legalLines = footerSource(c.exists ? c.data() : null, { oneToOne: true }).split("\n").filter(Boolean);
  }
  doc.legalLines = legalLines;

  // Body: HTML only (switch Off, as before); Plain text = text only; Formatted = the HTML plus its text version.
  const notice = (r) => ({ investorName: r.name, message: msg, docName: docName || "", docCategory: docCategory || "Document", docDescription: docDescription || "" });
  const bodyOf = (r) => {
    const outreachLike = isOutreach || !r;
    if (format === "text") return { text: outreachLike ? buildOutreachText({ message: msg, ...doc }) : buildNoticeText(notice(r)) };
    const html = outreachLike ? buildOutreachHtml({ message: msg, ...doc }) : buildHtml(notice(r));
    if (!format) return { html };
    return { html, text: outreachLike ? buildOutreachText({ message: msg, ...doc, brand: true }) : buildNoticeText(notice(r)) };
  };
  const emails = combined
    ? [{ ...base, to: to(list.map((r) => r.email)), subject: tag(list.map((r) => r.email)), ...bodyOf(null) }]
    : list.map((r) => ({ ...base, to: to([r.email]), subject: tag([r.email]), ...bodyOf(r) }));

  const logRef = db().collection("outreachPeopleSends").doc();
  const ids = [];
  let quota = null;
  for (let i = 0; i < emails.length; i += BATCH) {
    const res = await resend.sendBatch(RESEND_READ_KEY.value(), emails.slice(i, i + BATCH), `${logRef.id}-${i / BATCH}`);
    (res.data?.data || []).forEach((x) => ids.push(x.id));
    quota = res.quota;
  }
  await store.recordQuota(quota, "people_send");
  await logRef.set({
    kind: isOutreach ? "outreach" : "notice", from: sender.email, subject: subj, combined: !!combined, footer: !!legalLines.length,
    recipients: list.map((r) => r.email), sent: emails.length, skipped, resendIds: ids,
    isTest: !!redirect, redirectedTo: redirect, docName: docName || null, by: caller, at: FieldValue.serverTimestamp(),
    ...(format ? { format } : {}),
  });
  await Usage.countEmail({ kind: isOutreach ? "relationship" : "notice", isTest: !!redirect, by: caller, n: emails.length });
  return { sent: emails.length, skipped, isTest: !!redirect };
}

const Feat = require("../features"); // feature switches (Team & access → Features)
exports.outreachPeopleSend = onCall({ region: REGION, secrets: [RESEND_READ_KEY], timeoutSeconds: 120 }, async (request) => {
  const caller = normEmail(request.auth?.token?.email);
  // Which page is sending decides the permission (Investor CRM, Network, or the admin notices).
  const need = { crm: "icrm.email", network: "net.email", portal: "portal.admin" }[request.data?.context] || "portal.admin";
  if (!P.hasPerm(request, need)) fail("permission-denied", "not_admin", "You don't have permission to send these emails.");
  // Relationship emails are a switchable feature; Admin notices to investors never are.
  if (["crm", "network"].includes(request.data?.context)) await Feat.requireFeature(request, "outreach.relationship");
  const formatChoice = await Feat.isOnFor(request, "outreach.formatChoice").catch(() => false); // 30 Nov
  try { return await peopleSend(request.data, caller, { formatChoice }); }
  catch (e) {
    if (e instanceof HttpsError) throw e;
    logger.error("outreachPeopleSend failed", { message: e.message, resendName: e.resendName });
    throw new HttpsError("internal", `Send failed: ${e.message}`, { reason: e.resendName || "send_failed" });
  }
});
