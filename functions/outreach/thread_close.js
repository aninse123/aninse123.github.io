// Close a conversation without suppressing anyone (30 Nov 2026, switch outreach.threadClose, André).
// Until now the only way to close a conversation was "Unsubscribe / exclude", which also put the
// address on the suppression list. A plain Close marks the conversation as finished
// (closedReason "done"). It leaves the suppression list, the company and the classification alone.
//   { action: "closeThread",  threadId, note?, stopCampaign? }  → closed, the reason kept; optionally the
//                                                                company's running sequences are stopped; a real
//                                                                conversation gets a line in the company's activities
//   { action: "reopenThread", threadId }                       → Replied / Waiting / Sent again, as the conversation stands
// A new email in a conversation closed this way reopens it (their reply, ours, a campaign or Gmail
// one). reopenOnEmail() clears the close and records what reopened it. The last close stays as lastClose.
// Conversations closed by an unsubscribe, a spam complaint or "Unsubscribe / exclude" keep their
// closedReason and get no Reopen.
const P = require("../access/perms");
const Feat = require("../features");
const store = require("./store");
const { HttpsError } = require("firebase-functions/v2/https");
// Not taken from send_core.js, which requires this file (a circular require would leave it undefined).
const fail = (code, reason, message) => { throw new HttpsError(code, message, { reason }); };

const { db, FieldValue, Timestamp } = store;
const NOTE_MAX = 300;
const REOPENED_BY = { reply: "their reply", ours: "our email", campaign: "a campaign email", gmail: "a reply from Gmail" };

// Closed with Close (not by an unsubscribe, a complaint or "Unsubscribe / exclude").
const isPlainClosed = (t) => !!t && t.status === "closed" && t.closedReason === "done" && t.responseCategory !== "excluded";

// The status a reopened conversation goes back to, from where it stands:
// the company wrote last (a real email) → Replied (Needs our reply);
// otherwise they replied at some point → Waiting (Waiting for company); never → Sent (open).
function reopenStatus(t) {
  if (t.lastDirection === "in" && !t.lastInboundAuto) return "replied";
  return t.repliedAt ? "waiting" : "open";
}

const cleanNote = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) || null;

function closeFields({ by, note, now }) {
  return { status: "closed", closedReason: "done", closedAt: now, closedBy: by || null, closedNote: cleanNote(note), reopenedAt: null, reopenedBy: null };
}

// What a reopen writes besides the status: the close cleared, the last close kept, who or what reopened it.
function reopenFields(t, { by, now }) {
  return {
    closedReason: null, closedAt: null, closedBy: null, closedNote: null,
    lastClose: { by: t.closedBy || null, at: t.closedAt || null, note: t.closedNote || null },
    reopenedAt: now, reopenedBy: by || null,
  };
}

// Called where an email changes a conversation's status (inbound reply, our send, a Gmail reply).
// Only a conversation closed with Close is touched, and only with the switch not Off. kind: reply | ours | campaign | gmail.
async function reopenOnEmail(t, kind) {
  if (!isPlainClosed(t)) return {};
  try { if ((await Feat.jobState("outreach.threadClose")) === "off") return {}; } catch (e) { return {}; }
  return reopenFields(t, { by: REOPENED_BY[kind] || kind, now: Timestamp.now() });
}

async function loadThread(request) {
  if (!(await Feat.isOnFor(request, "outreach.threadClose"))) fail("failed-precondition", "feature_off", "Close a conversation is not switched on.");
  if (!P.hasPerm(request, "out.send") && !P.hasPerm(request, "out.draft")) fail("permission-denied", "not_admin", "You don't have permission to close conversations.");
  const threadId = String(request.data?.threadId || "");
  if (!threadId) fail("invalid-argument", "no_thread", "Which conversation?");
  const ref = db().doc(`outreachThreads/${threadId}`);
  const snap = await ref.get();
  if (!snap.exists) fail("not-found", "no_thread", "This conversation no longer exists.");
  return { ref, t: snap.data(), threadId };
}

async function closeThread(request, callerEmail) {
  const { ref, t, threadId } = await loadThread(request);
  if (t.status === "closed") fail("failed-precondition", "already_closed", "This conversation is already closed.");
  const note = cleanNote(request.data?.note);
  const now = Timestamp.now();
  const upd = closeFields({ by: callerEmail, note, now });
  // Closing means you've dealt with it: read for you (readBy is per person, the same key as portal/read-state.js).
  const key = String(callerEmail || "").split("@")[0].replace(/[^A-Za-z0-9_]/g, "_");
  if (key) upd[`readBy.${key}`] = now;
  await ref.update(upd);
  // "Also stop the campaign": the company's running sequences end, as a reply from them would end them.
  let stopped = 0;
  if (request.data?.stopCampaign === true && t.companyId) {
    const { stopCompanyEnrolments } = require("./campaigns");
    stopped = await stopCompanyEnrolments(t.companyId, `Stopped: ${callerEmail} closed the conversation by hand`);
  }
  // A real conversation leaves a line in the company's activities (a test one doesn't).
  let activityId = null;
  if (t.companyId && !t.isTest) {
    const a = await db().collection("searchActivities").add({
      companyId: t.companyId, type: "note", date: now,
      title: `Conversation closed: ${t.subject || "(no subject)"}`, content: note,
      via: "email", direction: null, threadId, outreachMessageId: null, contactName: null, contactRole: null,
      recipientEmails: t.contactEmail ? [t.contactEmail] : [], responseCategory: null, status: null, isTest: false,
      channel: "email", createdAt: FieldValue.serverTimestamp(), createdBy: callerEmail,
    });
    activityId = a.id;
  }
  return { ok: true, status: "closed", stoppedCampaigns: stopped, activityId };
}

async function reopenThread(request, callerEmail) {
  const { ref, t } = await loadThread(request);
  if (!isPlainClosed(t)) fail("failed-precondition", "not_reopenable", t.status === "closed"
    ? "This conversation was closed by an unsubscribe or a complaint: it reopens only if they write again."
    : "This conversation isn't closed.");
  const status = reopenStatus(t);
  await ref.update({ status, ...reopenFields(t, { by: callerEmail, now: Timestamp.now() }) });
  return { ok: true, status };
}

module.exports = { isPlainClosed, reopenStatus, closeFields, reopenFields, reopenOnEmail, closeThread, reopenThread, REOPENED_BY, NOTE_MAX };
