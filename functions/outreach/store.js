// Outreach module — Firestore helpers shared by the send, webhook and admin
// functions (data model: spec §5).

const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { DEFAULT_SETTINGS, testRecipients } = require("./config");
const P = require("../access/perms");
const { utcDayKey, normEmail, domainOf } = require("./util");
const CS = require("./contact_summary"); // Contacted column (27 Oct)

const db = () => getFirestore();

async function getSettings() {
  await P.loadIdentity(); // this team's domains and approved test addresses (instance settings)
  const snap = await db().doc("outreachSettings/global").get();
  return { ...DEFAULT_SETTINGS, testRecipients: testRecipients(), ...(snap.exists ? snap.data() : {}) };
}

// Account-wide Resend usage from the response headers (spec §7.6). Only send
// responses carry these headers (V7, 2026-09-24: no read-only endpoint does),
// so we also note how many portal emails today's counter held at that moment
// — the usage bar adds portal activity since then to Resend's last figure.
// Call after bumpDaily() for the same send.
async function recordQuota(quota, source) {
  if (!quota || (quota.daily == null && quota.monthly == null)) return;
  const day = utcDayKey();
  const daily = await db().doc(`outreachDaily/${day}`).get();
  const upd = { updatedAt: FieldValue.serverTimestamp(), source, portalTotalAtReading: (daily.exists && daily.data().total) || 0 };
  if (quota.daily != null) upd.resendDailyUsed = quota.daily;
  if (quota.monthly != null) upd.resendMonthlyUsed = quota.monthly;
  await db().doc(`outreachUsage/${day}`).set(upd, { merge: true });
}

async function getTodayUsage() {
  const snap = await db().doc(`outreachUsage/${utcDayKey()}`).get();
  return snap.exists ? snap.data() : {};
}

async function getTodayDaily() {
  const snap = await db().doc(`outreachDaily/${utcDayKey()}`).get();
  return snap.exists ? snap.data() : {};
}

// Map keys can't safely hold dots in every read path, so sender ids
// ("an.rocha@mail…") are flattened for the per-sender counters.
function senderKey(senderId) {
  return String(senderId || "").replace(/[.@]/g, "_");
}

// The portal's own breakdown of what it sent/received today. Everything else
// in Resend's daily figure is "other" (warm-up, investor emails). `extra`
// names further counters for the same email (e.g. "campaignSent", which the
// scheduler compares with the automations limit).
// `audience` (30 Nov, switch outreach.audienceSplit): "companies" | "people" | "test" — the same
// email is also counted in byAudience (the total is unchanged); none = as before.
async function bumpDaily(field, { senderId, owner, extra = [], audience = null } = {}) {
  const inc = FieldValue.increment(1);
  const upd = { [field]: inc, total: inc, updatedAt: FieldValue.serverTimestamp() };
  for (const f of extra) upd[f] = inc;
  if (audience) upd.byAudience = { [audience]: inc };
  if (senderId) upd.bySender = { [senderKey(senderId)]: inc };
  if (owner) upd.byOwner = { [owner]: inc };
  await db().doc(`outreachDaily/${utcDayKey()}`).set(upd, { merge: true });
}

function suppressionIds(email) {
  const e = normEmail(email);
  return { addressId: e, domainId: "@" + domainOf(e) };
}

async function findSuppression(email) {
  const { addressId, domainId } = suppressionIds(email);
  const [a, d] = await Promise.all([
    db().doc(`outreachSuppression/${addressId}`).get(),
    db().doc(`outreachSuppression/${domainId}`).get(),
  ]);
  if (a.exists) return a.data();
  if (d.exists) return d.data();
  return null;
}

// Permanent until an admin removes it; applies to every sender (spec §10.5).
async function addSuppression(email, { reason, source, companyId = null, by = "system" }) {
  const e = normEmail(email);
  if (!e) return;
  await db().doc(`outreachSuppression/${e}`).set({
    email: e, domain: domainOf(e), scope: "address", reason, source, companyId, by,
    at: FieldValue.serverTimestamp(),
  }, { merge: true });
}

// Every email also becomes a searchActivities entry so the company's
// Activities tab keeps working. Outbound uses the existing "email" type (it
// counts as an outreach attempt, like today); inbound uses "email_received",
// which the Search CRM treats as a non-outreach touch. Test traffic uses
// "email_test" so the browser's recomputeActivityFields() never counts it as
// an outreach attempt on a real company.
// Campaign sends also carry campaignId / stepId / enrolmentId (Phase 2 §7).
async function writeActivity({ companyId, direction, subject, content, threadId, messageId, contactName = null, contactEmail = null, createdBy, isTest, campaignId = null, stepId = null, enrolmentId = null }) {
  if (!companyId) return null;
  const ref = await db().collection("searchActivities").add({
    companyId,
    type: isTest ? "email_test" : (direction === "out" ? "email" : "email_received"),
    date: Timestamp.now(),
    title: (isTest ? "[TEST] " : "") + (subject || ""),
    content: content || null,
    via: "email",
    direction,
    threadId,
    outreachMessageId: messageId,
    contactName,
    contactRole: null,
    recipientEmails: contactEmail ? [contactEmail] : [],
    responseCategory: null,
    status: null,
    isTest: !!isTest,
    campaignId: campaignId || null,
    stepId: stepId || null,
    enrolmentId: enrolmentId || null,
    channel: "email",
    createdAt: FieldValue.serverTimestamp(),
    createdBy,
  });
  return ref.id;
}

// Server-side counterpart of search.html's recomputeActivityFields() for the
// fields outreach changes. Test traffic never touches real company fields.
// `outreach` (default true for outgoing touches): also moves lastOutreachAt,
// which the campaign "contacted in the last N days" rule uses (Phase 3c).
// channel / by / outcome (27 Oct, Contacted column): the per-channel summary
// touches.<channel> = { n, at, by, outcome, inAt } — see contact_summary.js.
async function touchCompany(companyId, { direction, isAutoReply = false, isTest, outreach = true, channel = null, by = null, outcome = null }) {
  if (!companyId || isTest) return;
  const ref = db().doc(`searchCompanies/${companyId}`);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const c = snap.data();
    const now = Timestamp.now();
    const upd = { lastTouchAt: now, updatedAt: FieldValue.serverTimestamp() };
    if (direction === "out" && outreach) {
      upd.lastOutreachAt = now;
      upd.outreachAttempts = FieldValue.increment(1);
      if (!c.outreachStatus || c.outreachStatus === "none") upd.outreachStatus = "contacted";
    } else if (!isAutoReply) {
      upd.lastReplyAt = now;
      if (!["unsubscribed", "bounced"].includes(c.outreachStatus)) upd.outreachStatus = "replied";
    }
    if (channel && !(direction === "in" && isAutoReply)) Object.assign(upd, CS.patchFor({ channel, direction, by, outcome }, { now, inc: FieldValue.increment(1) }));
    tx.update(ref, upd);
  });
}

// People merge, Stage 6 (21 Oct, switch "search.people"): a hard bounce marks
// that address "bounced" on every person who has it in their own list (it
// stays, with the date, and is never offered again); if it was their primary
// email, the next OK one becomes primary. Returns how many people changed.
async function markReachBounced(email, { why = "bounced" } = {}) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return 0;
  const snap = await db().collection("searchPeople").where("reachEmails", "array-contains", e).get();
  const day = new Date().toISOString().slice(0, 10);
  let changed = 0;
  for (const d of snap.docs) {
    const reach = (d.data().reach || []).map((x) => ({ ...x }));
    let hit = false;
    for (const x of reach) {
      if (x.type !== "email" || String(x.value || "").trim().toLowerCase() !== e || x.status === "bounced") continue;
      x.status = "bounced"; x.note = [x.note, `${why} ${day}`].filter(Boolean).join(" · ").slice(0, 200); hit = true;
      if (x.primary) {
        x.primary = false;
        const next = reach.find((y) => y.type === "email" && y.status !== "bounced" && y !== x);
        if (next) next.primary = true;
      }
    }
    if (!hit) continue;
    await d.ref.update({ reach, updatedAt: FieldValue.serverTimestamp(), updatedBy: "resend-webhook" });
    changed++;
  }
  return changed;
}

// Bounce / complaint / unsubscribe mark the company without counting as a touch.
async function setCompanyOutreachStatus(companyId, status, isTest) {
  if (!companyId || isTest) return;
  await db().doc(`searchCompanies/${companyId}`).update({ outreachStatus: status, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
}

// 30 Oct (switch contacts.trustLabels shows it): a hard bounce on the company's own general address is recorded on
// the company, for that address (suppression says "this address", the company status only says "a bounce happened").
// kind "no_mx": the domain has no mail servers (nothing was sent); the portal names it "No mail server" instead of "Bounced".
async function markCompanyEmailBounced(companyId, email, reason, isTest, kind = null) {
  if (!companyId || isTest) return false;
  try {
    const ref = db().doc(`searchCompanies/${companyId}`);
    const snap = await ref.get();
    const e = normEmail(email);
    if (!snap.exists || !e || normEmail(snap.data().companyEmail) !== e) return false;
    await ref.update({ companyEmailBounce: { email: e, at: FieldValue.serverTimestamp(), reason: String(reason || "bounced").slice(0, 120), ...(kind ? { kind } : {}) }, updatedAt: FieldValue.serverTimestamp() }); // updatedAt: the Search CRM only re-reads companies whose updatedAt changed
    return true;
  } catch (err) { return false; }
}

// Phase 5: a send to a person is logged where that person lives (spec §5):
// Investor CRM → crmActivities, Network → networkActivities, portal investor
// → activityLog. Test sends are never logged on real records.
async function logPersonSend({ refs = [], email, subject, content, messageId, threadId, campaignId = null, createdBy, isTest }) {
  if (isTest) return;
  const now = Timestamp.now();
  for (const r of refs || []) {
    try {
      if (r.source === "crm" && r.id) {
        await db().collection("crmActivities").add({ investorId: r.id, type: "email", date: now, title: subject || "", content: content || null, via: "email", recipientEmails: [email], status: null, outreachMessageId: messageId, threadId, campaignId, createdAt: FieldValue.serverTimestamp(), createdBy });
        await db().doc(`crmInvestors/${r.id}`).update({ lastTouchAt: now, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
      } else if (r.source === "network" && r.id) {
        await db().collection("networkActivities").add({ contactId: r.id, type: "email", date: now, title: subject || "", content: content || null, via: "email", recipientEmails: [email], status: null, outreachMessageId: messageId, threadId, campaignId, createdAt: FieldValue.serverTimestamp(), createdBy });
        await db().doc(`networkContacts/${r.id}`).update({ lastTouchAt: now, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
      } else if (r.source === "portal" && r.id) {
        await db().collection("activityLog").add({ type: "email_sent", email, investorId: r.id, subject: subject || "", outreachMessageId: messageId, campaignId, timestamp: FieldValue.serverTimestamp(), by: createdBy });
      }
    } catch (e) { /* logging must never block the send */ }
  }
}

// F1: a task done for a person (call, LinkedIn, letter…) is logged where the
// person lives — Investor CRM or Network activities (brokers and portal
// investors keep it on the task / campaign only). Tests never touch records.
async function logPersonTask({ refs = [], channel, type = "other", title, content, taskId, campaignId, createdBy, isTest }) {
  if (isTest) return null;
  const now = Timestamp.now();
  const base = { type, date: now, title, content: content || null, via: channel, status: null, outreachTaskId: taskId, campaignId, createdAt: FieldValue.serverTimestamp(), createdBy };
  let first = null;
  for (const r of refs || []) {
    try {
      if (r.source === "crm" && r.id) {
        const a = await db().collection("crmActivities").add({ investorId: r.id, ...base });
        await db().doc(`crmInvestors/${r.id}`).update({ lastTouchAt: now, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
        first = first || a.id;
      } else if (r.source === "network" && r.id) {
        const a = await db().collection("networkActivities").add({ contactId: r.id, ...base });
        await db().doc(`networkContacts/${r.id}`).update({ lastTouchAt: now, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
        first = first || a.id;
      }
    } catch (e) { /* logging must never block the task */ }
  }
  return first;
}

module.exports = {
  markReachBounced,
  logPersonSend, logPersonTask,
  db, FieldValue, Timestamp,
  getSettings, recordQuota, getTodayUsage, getTodayDaily, senderKey, bumpDaily,
  findSuppression, addSuppression, writeActivity, touchCompany, setCompanyOutreachStatus, markCompanyEmailBounced,
};
