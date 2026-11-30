// resendWebhook — the single Resend webhook endpoint (free plan: 1 endpoint),
// routing every event type (spec §6).
//
// Events are account-wide: investor notifications and Instantly warm-up
// (while it runs) arrive here too. Anything that isn't ours is dropped after
// one lookup, without writing.

const { onRequest } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { REGION, RESEND_WEBHOOK_SECRET, RESEND_READ_KEY } = require("./config");
const { verifySvixSignature, tagValue, normEmail, stripQuoted, htmlToText } = require("./util");
const { getEmail } = require("./resend");
const { handleReceived } = require("./inbound");
const store = require("./store");
const Audience = require("./audience"); // metrics by audience (30 Nov)
const { stopCompanyEnrolments, stopEnrolmentById } = require("./campaigns");
const Tracks = require("./tracks"); // several recipients per company (30 Oct, switch outreach.multiRecipient)
const Usage = require("../usage"); // Team & access → Usage (best-effort counters)
const Feat = require("../features");
const multiOn = async (isTest) => { const st = await Feat.jobState("outreach.multiRecipient"); return st === "on" || (st === "test" && !!isTest); };
const bounceRetryOn = async (isTest) => { const st = await Feat.jobState("outreach.bounceRetry"); return st === "on" || (st === "test" && !!isTest); }; // 17 Nov: the general address after a bounce // People merge (Stage 6): bounces mark people's addresses
// People conversations (Phase 5) have no company: stop the conversation's own enrolment.
// People merge, Stage 6 (21 Oct): the bounced address is marked on people's own lists
// (production setting: On = always; Test = test emails only). Best effort.
async function markPeopleBounced(email, isTest, why) {
  try {
    const st = await Feat.jobState("search.people");
    if (st === "on" || (st === "test" && isTest)) await store.markReachBounced(email, { why });
  } catch (e) { logger.warn("outreach: marking a bounced address on people failed", { message: e.message }); }
}
const stopFor = (companyId, thread, reason) => (companyId ? stopCompanyEnrolments(companyId, reason) : stopEnrolmentById(thread?.enrolmentId, reason));

const { db, FieldValue, Timestamp } = store;

// Status never moves backwards (a late "delivered" can't undo a "bounced").
const STATUS_RANK = { queued: 0, sent: 1, delayed: 2, delivered: 3, failed: 9, suppressed: 9, bounced: 9, complained: 10 };
const STATUS_BY_EVENT = {
  "email.sent": "sent",
  "email.delivery_delayed": "delayed",
  "email.delivered": "delivered",
  "email.failed": "failed",
  "email.suppressed": "suppressed",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

async function findOurMessage(data) {
  const om = tagValue(data.tags, "om");
  if (om) {
    const snap = await db().doc(`outreachMessages/${om}`).get();
    if (snap.exists) return snap;
  }
  if (data.email_id) {
    const q = await db().collection("outreachMessages").where("resendId", "==", data.email_id).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

// A reply sent from Gmail "Send as" (SMTP via Resend) shows up only as an
// email.sent for an id we don't know. File it on the thread when it comes from
// an active outreach address to someone we already have a thread with (spec §3.3).
async function maybeRecordGmailReply(data) {
  const fromEmail = normEmail(data.from);
  const senderSnap = await db().doc(`outreachSenders/${fromEmail}`).get();
  // Relationship senders (the team's own domain, Phase 5) also send investor
  // emails outside the portal — those aren't outreach replies.
  if (!senderSnap.exists || ["warming", "retired"].includes(senderSnap.data().status) || senderSnap.data().kind === "relationship") return false;
  const to = normEmail((data.to || [])[0]);
  if (!to) return false;

  const tq = await db().collection("outreachThreads")
    .where("contactEmail", "==", to).where("senderId", "==", fromEmail)
    .orderBy("lastMessageAt", "desc").limit(1).get();
  const threadDoc = tq.empty ? null : tq.docs[0];
  const thread = threadDoc ? threadDoc.data() : null;

  let full = {};
  try {
    ({ data: full } = await getEmail(RESEND_READ_KEY.value(), data.email_id));
  } catch (e) {
    logger.warn("webhook: couldn't fetch Gmail-sent email body", { emailId: data.email_id, message: e.message });
  }
  const text = full.text || htmlToText(full.html);
  const isTest = thread ? !!thread.isTest : !!(await store.getSettings()).testMode;
  const now = Timestamp.now();
  const messageRef = db().collection("outreachMessages").doc();
  await messageRef.set({
    threadId: threadDoc ? threadDoc.id : null, companyId: thread?.companyId || null, companyName: thread?.companyName || null,
    direction: "out", via: "gmail",
    resendId: data.email_id, rfcMessageId: data.message_id || null, inReplyTo: null, references: null,
    from: data.from, to: data.to || [], cc: data.cc || [], subject: data.subject || full.subject || "",
    text: text || null, html: full.html || null, snippet: stripQuoted(text || "").slice(0, 500),
    templateId: null, variantKey: null, senderId: fromEmail, sentBy: null, source: "gmail",
    status: "sent", events: [{ type: "sent", at: now }], attachments: [], isAutoReply: false,
    unmatched: !threadDoc, isTest, createdAt: FieldValue.serverTimestamp(),
  });
  if (threadDoc) {
    await threadDoc.ref.update({
      ...(await require("./thread_close").reopenOnEmail(thread, "gmail")), // 30 Nov (outreach.threadClose)
      lastMessageAt: now, lastDirection: "out", status: "waiting",
      unread: true, attentionAt: now, // 3 Nov: an answer from Gmail cannot be tied to a person, so it is unread for both partners (attentionAt: newer than anyone's readBy)
      ...(data.message_id ? { rfcIds: FieldValue.arrayUnion(data.message_id) } : {}),
    });
    await store.writeActivity({
      companyId: thread.companyId, direction: "out", subject: data.subject, content: stripQuoted(text || ""),
      threadId: threadDoc.id, messageId: messageRef.id, contactEmail: to, createdBy: "gmail", isTest,
    });
    await store.touchCompany(thread.companyId, { direction: "out", isTest, channel: "email", by: fromEmail });
  }
  const audience = (await Audience.jobOn()) ? Audience.dailyBucket({ companyId: thread?.companyId, isTest }) : null; // 30 Nov (outreach.audienceSplit)
  await store.bumpDaily("repliesSent", { senderId: fromEmail, owner: senderSnap.data().owner || null, audience });
  return true;
}

async function handleDeliveryEvent(type, data) {
  const msgSnap = await findOurMessage(data);
  if (!msgSnap) {
    if (type === "email.sent") return maybeRecordGmailReply(data);
    return false; // investor notification, warm-up, etc. — not ours
  }
  const msg = msgSnap.data();
  const at = data.created_at ? Timestamp.fromDate(new Date(data.created_at)) : Timestamp.now();
  const short = type.replace(/^email\./, "");
  const upd = { events: FieldValue.arrayUnion({ type: short, at, detail: data.bounce?.subType || null }) };

  const newStatus = STATUS_BY_EVENT[type];
  // A temporary bounce is logged but isn't a hard bounce.
  const permanentBounce = type === "email.bounced" && (data.bounce?.type || "Permanent") === "Permanent";
  const wantsStatus = newStatus && (type !== "email.bounced" || permanentBounce);

  // Bot filter for tracking: opens/clicks within 10 s of sending are scanners.
  const sentMs = msg.sentAt?.toMillis?.() || 0;
  const plausibleHuman = !sentMs || at.toMillis() - sentMs > 10000;
  if (type === "email.opened" && plausibleHuman && !msg.firstOpenedAt) upd.firstOpenedAt = at;
  if (type === "email.clicked" && plausibleHuman && !msg.firstClickedAt) upd.firstClickedAt = at;

  // Resend assigns the Message-ID (V1); the delivery events carry it. Store it
  // so a reply's In-Reply-To/References match this thread.
  if (data.message_id && data.message_id !== msg.rfcMessageId) upd.rfcMessageId = data.message_id;
  // Resend can fire several events in the same millisecond (e.g. complained +
  // delivered, V4 2026-09-24); they arrive as parallel webhook calls. Read the
  // status inside a transaction so a lower-ranked event never overwrites a
  // higher one.
  await db().runTransaction(async (tx) => {
    const cur = (await tx.get(msgSnap.ref)).data() || {};
    const u = { ...upd }; // fresh per attempt: transactions can retry
    if (wantsStatus && (STATUS_RANK[newStatus] ?? 0) >= (STATUS_RANK[cur.status] ?? 0)) u.status = newStatus;
    tx.update(msgSnap.ref, u);
  });

  const threadRef = msg.threadId ? db().doc(`outreachThreads/${msg.threadId}`) : null;
  const thread = threadRef ? (await threadRef.get()).data() : null;
  if (threadRef && data.message_id && data.message_id !== msg.rfcMessageId) {
    await threadRef.update({ rfcIds: FieldValue.arrayUnion(data.message_id) });
  }

  const recipient = normEmail((msg.to || [])[0]);
  const companyId = thread?.companyId || null;
  const isTest = !!msg.isTest;
  const set = isTest ? "test" : "real";
  if (permanentBounce) await Usage.bump({ [`email.bounced.${set}`]: 1 });
  else if (type === "email.complained") await Usage.bump({ [`email.complained.${set}`]: 1 });
  else if (type === "email.suppressed") await Usage.bump({ [`email.suppressed.${set}`]: 1 });
  // A reply to several people (Reply all / Cc, 12 Oct): the event doesn't say
  // which address bounced, so nobody is suppressed on a guess — the
  // conversation is flagged instead. A spam complaint suppresses them all.
  const everyone = [...new Set([...(msg.to || []), ...(msg.cc || [])].map((e) => normEmail(e)).filter(Boolean))];
  if (everyone.length > 1 && (permanentBounce || type === "email.suppressed")) {
    if (threadRef) await threadRef.update({ recipientIssue: { type: short, at, messageId: msgSnap.id, addresses: everyone } });
    logger.warn("outreach: bounce on a multi-recipient email — not suppressed", { messageId: msgSnap.id, type });
    return true;
  }
  if (type === "email.complained" && everyone.length > 1) {
    for (const e of everyone) await store.addSuppression(e, { reason: "complaint", source: "webhook", companyId });
  }
  if (permanentBounce) {
    await store.addSuppression(recipient, { reason: "hard_bounce", source: "webhook", companyId });
    if (threadRef) await threadRef.update({ status: "bounced" });
    // 30 Oct (outreach.multiRecipient): another address takes over, or the company's other conversations carry on
    let carry = "none";
    if (companyId && thread?.enrolmentId && await multiOn(isTest)) { try { carry = await Tracks.onHardBounce(thread.enrolmentId, recipient, new Date(), { companyFallback: await bounceRetryOn(isTest) }); } catch (e) { logger.warn("outreach: bounce fallback failed", { message: e.message }); } }
    if (carry === "none") await store.setCompanyOutreachStatus(companyId, "bounced", isTest);
    await store.markCompanyEmailBounced(companyId, recipient, "hard bounce", isTest);
    if (carry === "none") await stopFor(companyId, thread, "Email bounced");
    await markPeopleBounced(recipient, isTest, "bounced");
  } else if (type === "email.complained") {
    await store.addSuppression(recipient, { reason: "complaint", source: "webhook", companyId });
    if (threadRef) await threadRef.update({ status: "closed", closedReason: "complaint" });
    await store.setCompanyOutreachStatus(companyId, "unsubscribed", isTest);
    await stopFor(companyId, thread, "Marked as spam");
  } else if (type === "email.suppressed") {
    await store.addSuppression(recipient, { reason: "provider_suppressed", source: "webhook", companyId });
    if (threadRef) await threadRef.update({ status: "bounced" });
    await store.markCompanyEmailBounced(companyId, recipient, "blocked by the provider", isTest);
    await markPeopleBounced(recipient, isTest, "blocked by the provider");
    await stopFor(companyId, thread, "Email suppressed by the provider");
  }
  return true;
}

exports.resendWebhook = onRequest({ region: REGION, secrets: [RESEND_WEBHOOK_SECRET, RESEND_READ_KEY] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("Method not allowed"); return; }
  if (!verifySvixSignature(req.rawBody, req.headers, RESEND_WEBHOOK_SECRET.value())) {
    logger.warn("resendWebhook: rejected unsigned/stale request");
    res.status(401).send("Invalid signature");
    return;
  }

  let evt;
  try { evt = JSON.parse(req.rawBody.toString("utf8")); } catch (e) { res.status(400).send("Bad JSON"); return; }
  const type = evt.type || "";
  const data = evt.data || {};
  const svixId = req.headers["svix-id"];

  try {
    // Svix retries until it gets a 2xx; a marker per handled event id keeps a
    // retry from being applied twice. Written only for events we acted on.
    const marker = db().doc(`outreachWebhookEvents/${svixId}`);
    if ((await marker.get()).exists) { res.status(200).send("duplicate"); return; }

    let handled = false;
    if (type === "email.received") {
      await handleReceived(data);
      handled = true;
    } else if (type.startsWith("email.")) {
      handled = await handleDeliveryEvent(type, data);
    }
    if (handled) await marker.set({ type, emailId: data.email_id || null, at: FieldValue.serverTimestamp() });
    res.status(200).send(handled ? "ok" : "ignored");
  } catch (e) {
    // Non-2xx makes Resend retry later — right for transient failures.
    logger.error("resendWebhook: handler failed", { type, emailId: data.email_id, message: e.message, stack: e.stack });
    res.status(500).send("Handler error");
  }
});
