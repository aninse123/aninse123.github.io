// Outreach — the one send path, shared by the outreachSend callable (manual
// sends and replies) and the campaign scheduler (Phase 2). Split in two so a
// campaign step that needs approval can stop after rendering:
//
//   prepareEmail(opts) → every check (sender, recipient, test mode,
//                        suppression, personal domain, MX, caps, target) and
//                        the fully rendered email. Writes nothing.
//   deliverEmail(p)    → records it as queued, sends through Resend, records
//                        the result (message, thread, activity, company, usage).
//   saveDraft(p)       → stores the rendered email as a draft message for the
//                        "To approve" queue (Phase 2 spec §5.3).
//
// Checks fail with HttpsError(code, message, { reason }) — the callable passes
// them to the browser; the scheduler decides per reason what to do.

const { HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { RESEND_SEND_KEY, RESEND_READ_KEY, UNSUBSCRIBE_SECRET, DEFAULT_SENDER_CAP, senderDomain, unsubscribeBaseUrl } = require("./config");
const { normEmail, domainOf, isFreeMail, isValidEmail, isTestRecipient, checkMx, makeUnsubToken, parseAddress } = require("./util");
const { buildContext, renderTemplate, buildPlainEmail, buildQuote, replySubject, wantsFooter, footerSource } = require("./render");
const { sendEmail, ResendError } = require("./resend");
const store = require("./store");
const Audience = require("./audience"); // metrics by audience (30 Nov)
const { companyRecipients, wrongOnCompany } = require("./recipients");
const Files = require("./files"); // 3 Nov: attachments (switch outreach.attachments)

const { db, FieldValue, Timestamp } = store;

// Team directory for {{team.*}} / {{partner.*}} / {{partners.*}} — tiny (a few rows), cached briefly per instance.
let teamCache = null, teamCacheAt = 0;
async function teamDirectory() {
  if (teamCache && Date.now() - teamCacheAt < 5 * 60 * 1000) return teamCache;
  const snap = await db().collection("teamDirectory").get();
  teamCache = snap.docs.map((d) => d.data()); teamCacheAt = Date.now();
  return teamCache;
}

function fail(code, reason, message, extra = {}) {
  throw new HttpsError(code, message, { reason, ...extra });
}

// Our outreach addresses and the inbound forwarding addresses (*.resend.app,
// kept private) — never a reply recipient.
const MAX_REPLY_RECIPIENTS = 10;
const isOurAddress = (e) => { const d = domainOf(e); return d === senderDomain() || d.endsWith(".resend.app"); };

// opts:
//   callerEmail, settings, messageRef
//   threadId                 → reply in that conversation; otherwise a new one
//   companyId, senderId, to  → new conversation (`to` defaults to companyEmail)
//   templateId, variantKey   → content from a template variant (new or reply)
//   subject, body            → explicit content (overrides the template)
//   confirmOverTarget        → send even above the account's daily target
//   countsAsOutreach         → apply the per-address cap (default: new conversations);
//                              campaign follow-ups set it although they are replies
//   redirectTo               → test mode only: campaign emails go to this approved
//                              address instead of the company (C10 rehearsal)
//   testCampaign             → 22 Oct: a test campaign — treated as test mode for this
//                              email (test address only, marked test) even when live
//   person                   → Phase 5: { email, name, org, refs } — a person, not a company
//                              (investor, broker, journalist…). No company; {{company.*}} uses
//                              the organisation; logged on the person's CRM / Network record.
//   campaignFields           → { sector } of the campaign sending ({{campaign.sector}}, 9 Oct)
//   recipientGreeting        → true: {{recipient.greeting}} is filled (20 Nov, switch outreach.recipientGreeting; else empty → fallback)
//   footer                   → true / false: add the email footer (CCSL, 9 Oct); anything
//                              else = the conversation's choice (replies), else Settings
//   format                   → 30 Nov (outreach.formatChoice): "text" = no HTML copy, "html" = text + HTML copy;
//                              anything else = the outreach.plainText switch decides (as before)
//   noSignature              → 30 Nov (outreach.signaturePick): no address signature
//   recipient                → Phase 3b: { email } of the person to write to (the company
//                              address, a contact or a linked person). Checked against the
//                              company's own list; fills {{contact.firstName}}. In test mode
//                              the email still goes to the test address (`to` / redirectTo).
const TEST_SAMPLE_COMPANY = { name: "[Empresa]", emailName: "[Empresa]", city: "[Cidade]", sector: "[Setor]", caeDescription: "[CAE]" };
async function prepareEmail(opts) {
  const { callerEmail, settings, messageRef } = opts;
  const isReply = !!opts.threadId;
  const isTest = !!settings.testMode || !!opts.testCampaign;
  const messageId = messageRef.id;
  const countsAsOutreach = opts.countsAsOutreach ?? !isReply;

  // ── Thread (reply) or company (new) ──
  let thread = null, threadRef, company = null, companyId;
  if (isReply) {
    threadRef = db().doc(`outreachThreads/${opts.threadId}`);
    const t = await threadRef.get();
    if (!t.exists) fail("not-found", "thread_not_found", "Thread not found.");
    thread = t.data();
    companyId = thread.companyId || null;
  } else {
    companyId = opts.person ? null : (String(opts.companyId || "") || null);
    // Test sends may skip the company (pure delivery tests); real ones never —
    // unless the email is to a person (Phase 5).
    if (!companyId && !isTest && !opts.person) fail("invalid-argument", "company_required", "Choose a company.");
    threadRef = db().collection("outreachThreads").doc();
  }
  if (companyId) {
    const c = await db().doc(`searchCompanies/${companyId}`).get();
    if (!c.exists) fail("not-found", "company_not_found", "Company not found.");
    company = c.data();
    // Phase 2 §10: a company marked "do not contact" gets no new outreach.
    // A reply you type in an existing conversation is still allowed (they wrote
    // to us); campaign follow-ups count as outreach and are blocked.
    if (company.doNotContact?.on && countsAsOutreach) fail("failed-precondition", "do_not_contact", `${company.name || "This company"} is marked do not contact${company.doNotContact.reason ? ` (${company.doNotContact.reason})` : ""}.`);
  }

  // ── Sender ──
  const senderId = normEmail(opts.senderId || thread?.senderId);
  if (!senderId) fail("invalid-argument", "sender_required", "Choose a sender address.");
  const senderSnap = await db().doc(`outreachSenders/${senderId}`).get();
  if (!senderSnap.exists) fail("not-found", "sender_not_found", `Sender ${senderId} is not registered.`);
  const sender = senderSnap.data();
  // New outreach needs an active address (warm-up stopped + Resend forward in
  // place, spec §3.1). A reply may still go out from a paused one.
  if (countsAsOutreach && sender.status !== "active") fail("failed-precondition", "sender_not_active", `${senderId} is ${sender.status} — only active addresses can start new outreach.`);
  if (["warming", "retired"].includes(sender.status)) fail("failed-precondition", "sender_not_usable", `${senderId} is ${sender.status}.`);

  // ── Who (Phase 3b): the chosen recipient must be the company's address,
  // one of its contacts or a person linked to it — so the personal-domain
  // rule can't be skipped by labelling any address a "contact".
  let recipient = null;
  if (!isReply && opts.recipient?.email && company) {
    const want = normEmail(opts.recipient.email);
    // People merge (Stage 4): a person's own emails are accepted whatever the switch says —
    // what the page offers follows the switch; checking belonging stays permissive.
    // 5 Nov: the company's other general addresses (searchCompanies.reach, added in Addresses) belong here too; without trust the list left them out and an
    // extra address of a company was refused as "not this company's address". Permissive: the campaign's own rules (verified or not) are applied when it picks.
    recipient = (await companyRecipients(companyId, company, { usePeople: true, trust: { on: true, includeUnverified: true } })).find((r) => r.email === want) || null;
    if (!recipient) fail("invalid-argument", "recipient_not_found", `${want} isn't this company's address, one of its contacts or a person linked to it.`);
  }
  const person = !isReply && opts.person?.email ? { email: normEmail(opts.person.email), name: String(opts.person.name || ""), org: String(opts.person.org || ""), refs: Array.isArray(opts.person.refs) ? opts.person.refs.slice(0, 10) : [] } : null;
  const contactName = isReply ? (thread.contactName || "") : require("./recipient_fields").accentName(person ? person.name : (recipient?.kind !== "company" ? (recipient?.name || "") : "")); // 2 Nov: "Jose" → "José"

  // ── Reply recipients (12 Oct): Reply / Reply all / edited To and Cc from the
  // Inbox. Without them a reply goes to the conversation's address, as before
  // (campaign follow-ups never pass them). Our own outreach addresses and the
  // inbound forwarding addresses are dropped; every other address gets the
  // same checks as a single recipient (below).
  let replyLists = null;
  if (isReply && Array.isArray(opts.replyTo) && opts.replyTo.length) {
    const clean = (list) => [...new Set((Array.isArray(list) ? list : []).map((e) => normEmail(e)).filter(Boolean))].filter((e) => !isOurAddress(e));
    const toL = clean(opts.replyTo), ccL = clean(opts.replyCc).filter((e) => !toL.includes(e));
    if (!toL.length) fail("invalid-argument", "no_recipient", "Add at least one address in To.");
    if (toL.length + ccL.length > MAX_REPLY_RECIPIENTS) fail("invalid-argument", "too_many_recipients", `At most ${MAX_REPLY_RECIPIENTS} addresses in To and Cc together.`);
    replyLists = { to: toL, cc: ccL };
  }

  // ── Recipient checks ──
  const redirect = isTest && opts.redirectTo ? normEmail(opts.redirectTo) : null;
  const intended = normEmail(replyLists ? replyLists.to[0] : isReply ? thread.contactEmail : person ? person.email : (recipient ? recipient.email : (opts.to || company?.companyEmail)));
  // 14 Dec (switch outreach.wrongAddress): an address marked "Wrong address" gets no new outreach, like a bounced one (without the suppression list).
  // Only ever set while the switch is on, so with it Off nothing changes here.
  if (!isReply && !person && company && (recipient?.trust === "wrong" || wrongOnCompany(company, intended))) fail("failed-precondition", "wrong_address", `${intended} is marked as a wrong address for ${company.name || "this company"}.`);
  // Test mode: the email goes to the approved test address; the intended
  // recipient is only used for the wording and recorded as redirectedFrom.
  const to = normEmail(replyLists ? replyLists.to[0] : isReply ? thread.contactEmail : (redirect || (isTest && (recipient || person) ? (opts.to || intended) : intended)));
  if (!isValidEmail(to)) fail("invalid-argument", "bad_recipient", to ? `"${to}" is not a valid email address.` : "This company has no email address.");
  const toDomain = domainOf(to);
  const testAllowed = isTestRecipient(to, settings.testRecipients);
  if (isTest && !testAllowed) fail("failed-precondition", "test_mode", `Test mode is on: only approved test addresses can receive email (not ${to}).`);

  const suppressed = await store.findSuppression(to);
  if (suppressed) fail("failed-precondition", "suppressed", `${to} is on the suppression list (${suppressed.reason}).`);

  // Person-level recipients may use any address (André, 2026-09-26: R3 — flag
  // recorded for CCSL); the company address keeps the personal-domain setting.
  // A reply keeps the conversation's recipient kind; a reply you type (not a
  // campaign follow-up) answers someone who wrote to us, so it isn't blocked.
  const personLevel = person ? true : recipient ? recipient.kind !== "company"
    : isReply && (["contact", "person", "people"].includes(thread.recipientKind) || !countsAsOutreach);
  const personalAddress = isFreeMail(domainOf(intended));
  if (settings.blockPersonalDomains && isFreeMail(toDomain) && !testAllowed && !personLevel) {
    fail("failed-precondition", "personal_domain", `${toDomain} is a personal email domain — blocked while the personal-domains rule is on (Settings → General).`);
  }

  const mx = await checkMx(toDomain);
  if (!mx.ok) {
    if (mx.reason === "no_mx") fail("failed-precondition", "no_mx", `${toDomain} can't receive email (no mail servers found).`);
    fail("unavailable", "dns_error", `Couldn't check ${toDomain}'s mail servers — try again in a moment.`);
  }
  // The other reply recipients: valid, test-approved in test mode, not suppressed, a domain that takes mail.
  // 28 Oct (outreach.campaignCc): a campaign's "Cc on every email" (Douro addresses only — campaign_util).
  const campaignCc = (Array.isArray(opts.campaignCc) ? opts.campaignCc : []).map((e) => normEmail(e)).filter((e) => e && e !== to);
  const toList = replyLists ? replyLists.to : [to], ccList = replyLists ? replyLists.cc : campaignCc;
  const others = [...toList.slice(1), ...ccList];
  for (const e of others) {
    if (!isValidEmail(e)) fail("invalid-argument", "bad_recipient", `"${e}" is not a valid email address.`);
    if (isTest && !isTestRecipient(e, settings.testRecipients)) fail("failed-precondition", "test_mode", `Test mode is on: only approved test addresses can receive email (not ${e}).`);
    const sup = await store.findSuppression(e);
    if (sup) fail("failed-precondition", "suppressed", `${e} is on the suppression list (${sup.reason}).`);
  }
  for (const d of new Set(others.map(domainOf).filter((d) => d !== toDomain))) {
    const r = await checkMx(d);
    if (!r.ok) {
      if (r.reason === "no_mx") fail("failed-precondition", "no_mx", `${d} can't receive email (no mail servers found).`);
      fail("unavailable", "dns_error", `Couldn't check ${d}'s mail servers — try again in a moment.`);
    }
  }

  // ── Budget (spec §7.6): per-address cap for new outreach; soft account target ──
  const [usage, daily] = await Promise.all([store.getTodayUsage(), store.getTodayDaily()]);
  const cap = sender.dailyCap || DEFAULT_SENDER_CAP;
  const sentFromSender = daily.bySender?.[store.senderKey(senderId)] || 0;
  if (countsAsOutreach && sentFromSender >= cap) fail("resource-exhausted", "sender_cap", `${senderId} already sent ${sentFromSender} today (limit ${cap}). Use another address.`);
  // Resend's last reported count + portal activity since (received replies included).
  const used = (usage.resendDailyUsed ?? 0) + Math.max(0, (daily.total || 0) - (usage.portalTotalAtReading || 0));
  if (used >= settings.dailyTarget && !opts.confirmOverTarget) {
    fail("failed-precondition", "over_target", `The Resend account has already sent/received ${used} emails today (target ${settings.dailyTarget}). Confirm to send anyway.`, { used, target: settings.dailyTarget });
  }

  // ── Content ──
  const unsubscribeUrl = unsubscribeBaseUrl() + makeUnsubToken(messageId, UNSUBSCRIBE_SECRET.value());
  // A person's organisation stands in for the company in {{company.*}}.
  // B10: a test send without a company fills company fields with visible
  // placeholders ("[Empresa]") instead of refusing; live sends still refuse.
  const ctxCompany = company || (person ? { name: person.org, emailName: person.org }
    : (isReply && thread.companyName ? { name: thread.companyName }
      : (isTest && !isReply ? TEST_SAMPLE_COMPANY : {})));
  // T4: {{sender.phone}} — the address owner's phone (Team → person);
  // {{sender.bookingLink}} (9 Oct) — their booking page, same place.
  let senderPhone = "", senderBooking = "";
  if (sender.owner) { try { const m = (await db().doc(`teamDirectory/${sender.owner}`).get()).data() || {}; senderPhone = m.contactPhone || ""; senderBooking = m.bookingLink || ""; } catch (e) { /* fields stay empty */ } }
  const ctx = buildContext({ company: ctxCompany, contactName, recipientRole: recipient?.kind !== "company" ? recipient?.role || "" : "", recipientGender: recipient?.gender ? { gender: recipient.gender, source: recipient.genderSource || "" } : null, sender: { ...sender, email: senderId, phone: senderPhone, bookingLink: senderBooking }, unsubscribeUrl, aiOpener: opts.aiOpener || "", team: await teamDirectory(), senderKey: sender.owner || null, campaign: opts.campaignFields || {}, otherCompanies: opts.otherCompanies || [], knownCompanies: opts.knownCompanies || [], greeting: !!opts.recipientGreeting });

  let subjectSrc = opts.subject, bodySrc = opts.body, templateId = null, variantKey = null, templateSigns = false, templateFiles = [];
  if (opts.templateId) {
    const tSnap = await db().doc(`outreachTemplates/${opts.templateId}`).get();
    if (!tSnap.exists) fail("not-found", "template_not_found", "Template not found.");
    const variants = tSnap.data().variants || [];
    const variant = variants.find((v) => v.key === opts.variantKey) || variants[0];
    if (!variant) fail("failed-precondition", "template_empty", "This template has no variants.");
    templateId = tSnap.id;
    variantKey = variant.key;
    templateSigns = tSnap.data().signs === true; // 9 Oct: the template has its own sign-off — no address signature
    templateFiles = Array.isArray(tSnap.data().attachments) ? tSnap.data().attachments : []; // 3 Nov: files that go with every email of the template
    if (!isReply) subjectSrc = opts.subject || variant.subject;
    bodySrc = opts.body || variant.body;
  }
  // A reply keeps the conversation's subject ("Re: …").
  if (isReply) subjectSrc = replySubject(thread.subject);
  if (!String(subjectSrc || "").trim() || !String(bodySrc || "").trim()) fail("invalid-argument", "content_required", "Subject and message are required.");

  const subject = renderTemplate(subjectSrc, ctx);
  const body = renderTemplate(bodySrc, ctx);
  const missing = [...new Set([...subject.missing, ...body.missing])];
  if (missing.length) {
    const partnerOnly = missing.every((m) => m.startsWith("partner.") || m.startsWith("partners.") || m.startsWith("team."));
    const why = partnerOnly
      ? `{{partner.*}} needs exactly one other partner, and {{team.<name>.*}} someone active in Team — not the case for this sender. Use {{partners.fullNames}} (every partner except the sender) or a fallback, e.g. {{${missing[0]}|os sócios}}.`
      : `Add a fallback, e.g. {{${missing[0]}|…}}.`;
    fail("invalid-argument", "missing_variables", `These fields are empty${partnerOnly ? "" : " for this company"}: ${missing.join(", ")}. ${why}`, { missing });
  }

  // CCSL (9 Oct): the footer is optional and off by default — this email's
  // choice, else the conversation's first email, else Settings.
  const withFooter = wantsFooter(opts.footer, isReply ? thread.footer : undefined, settings.footerDefaults?.company);
  let footerSrc = "";
  if (withFooter) {
    const cSnap = await db().doc(`outreachCompliance/${settings.complianceBlockId || "default"}`).get();
    footerSrc = footerSource(cSnap.exists ? cSnap.data() : null);
  }
  const footer = footerSrc ? renderTemplate(footerSrc, ctx).text : "";

  // A reply quotes the last message in the thread (normally the prospect's;
  // for a campaign follow-up, our previous email), so the context survives
  // forwarding and clients that don't group threads.
  let quote = null;
  if (isReply) {
    const prev = await db().collection("outreachMessages").where("threadId", "==", threadRef.id).orderBy("createdAt", "asc").get();
    const last = prev.docs.map((d) => d.data()).filter((m) => !["failed", "draft"].includes(m.status) && (m.text || m.snippet)).pop();
    if (last) {
      const who = last.direction === "in" ? parseAddress(last.from) : { name: sender.displayName, email: senderId };
      // Our own earlier emails are quoted without their legal footer.
      const prevText = last.direction === "in" ? (last.text || last.snippet) : String(last.text || "").split(/\n--\n/)[0];
      quote = buildQuote({ date: last.createdAt?.toDate?.() || new Date(), fromName: who.name, fromEmail: who.email, text: prevText });
    }
  }
  // I14 (8 Oct): one of the address's other signatures, chosen in Compose.
  const chosenSig = opts.signatureName ? (sender.signatures || []).find((s) => s && s.name === opts.signatureName) : null;
  // A template that signs itself gets no address signature, unless one was picked in Compose.
  const { text, html } = buildPlainEmail({ bodyText: body.text, signature: opts.noSignature === true ? "" : chosenSig ? chosenSig.text : (templateSigns ? "" : sender.signature), footerText: footer, unsubscribeUrl, quote });

  // ── Headers: threading on replies ──
  // No custom Message-ID: Resend silently replaces it with its own (V1,
  // 2026-09-24). The real ID arrives with the delivery webhook, which stores it
  // on the message and the thread so replies still match by header.
  // 30 Nov (André): no List-Unsubscribe / one-click headers. Outlook / Hotmail put our 1:1 emails in spam and the audits
  // pointed at this header (it marks an email as bulk). A footer with {{unsubscribeUrl}} still carries the link, and links
  // already sent keep working (outreachUnsubscribe).
  const headers = {};
  if (isReply) {
    const chain = (thread.rfcIds || []).slice(-10);
    const lastInbound = thread.lastInboundRfcId || chain[chain.length - 1];
    if (lastInbound) headers["In-Reply-To"] = lastInbound;
    if (chain.length) headers["References"] = chain.join(" ");
  }

  return {
    callerEmail, settings, isReply, isTest, messageRef, messageId, threadRef, thread, companyId, company,
    senderId, sender, to, toDomain, toList, ccList, subject: subject.text, bodyText: body.text, text, html, headers,
    templateId, variantKey, countsAsOutreach, footer: withFooter,
    format: ["text", "html"].includes(opts.format) ? opts.format : null, // 30 Nov
    attachments: await Files.resolveAttachments([...templateFiles, ...(Array.isArray(opts.attachments) ? opts.attachments : [])]), // 3 Nov: the template's files, then the ones chosen for this email
    redirectedFrom: isTest && intended && intended !== to ? intended : null,
    contactName, recipientKind: isReply ? (thread.recipientKind || null) : person ? "people" : (recipient?.kind || "company"),
    person,
    recipientPersonId: recipient?.personId || null, personalAddress: !isReply && personalAddress,
  };
}

// campaign: { campaignId, enrolmentId, stepId, pathId?, pathName? } for scheduler sends (null for manual).
const Usage = require("../usage"); // Team & access → Usage (best-effort counters)
async function deliverEmail(p, { campaign = null } = {}) {
  const { isReply, isTest, messageRef, messageId, thread, companyId, company, senderId, sender, to, toDomain, headers } = p;
  let { threadRef } = p;
  // 30 Nov (switch outreach.plainText, André): plain text only, no HTML copy — Outlook / Hotmail spam audits. Attachments (documents,
  // calendar invites) go as before. Production setting; Test = test sends only. The message record keeps what was really sent.
  // 30 Nov (outreach.formatChoice): a format chosen in the box wins over the switch.
  if (p.format === "text") p = { ...p, html: null };
  else if (p.format !== "html") {
    const plainSt = await require("../features").jobState("outreach.plainText").catch(() => "off");
    if (plainSt === "on" || (plainSt === "test" && isTest)) p = { ...p, html: null };
  }
  // 27 Oct: a campaign email retried after Resend refused it goes into the conversation
  // the failed try left — one company, one email, one conversation — not a new one.
  if (!isReply && campaign?.enrolmentId) {
    const prev = await db().collection("outreachThreads").where("enrolmentId", "==", campaign.enrolmentId).where("status", "==", "failed").limit(1).get();
    if (!prev.empty) threadRef = prev.docs[0].ref;
  }
  const owner = sender.owner || null;
  const source = campaign ? "campaign" : "manual";
  const now = FieldValue.serverTimestamp();

  // ── Write queued state first, so a crash mid-send leaves a visible record ──
  const batch = db().batch();
  if (!isReply) {
    batch.set(threadRef, {
      companyId, companyName: company?.name || p.person?.org || null, contactEmail: to, contactDomain: toDomain, contactName: p.contactName || "",
      // 19 Oct: every address the conversation uses (the intended one in test mode) — one inbox, inbound matching.
      addresses: [normEmail(p.redirectedFrom || to)].filter(Boolean),
      personRefs: p.person?.refs || null, personEmail: p.person?.email || null,
      recipientKind: p.recipientKind, recipientPersonId: p.recipientPersonId, personalAddress: !!p.personalAddress,
      senderId, owner, subject: p.subject, status: "open", unread: false, unmatched: false,
      lastMessageAt: now, lastDirection: "out", rfcIds: [], lastInboundRfcId: null,
      templateId: p.templateId, variantKey: p.variantKey, footer: !!p.footer,
      campaignId: campaign?.campaignId || null, enrolmentId: campaign?.enrolmentId || null,
      ...(campaign?.pathId ? { pathId: campaign.pathId, pathName: campaign.pathName || null } : {}), // paths round 2 (R1)
      firstTouchAt: now, repliedAt: null,
      responseCategory: null, isTest, createdAt: now, createdBy: p.callerEmail,
    });
  }
  batch.set(messageRef, {
    threadId: threadRef.id, companyId, companyName: company?.name || thread?.companyName || null,
    direction: "out", via: "portal", resendId: null, rfcMessageId: null,
    inReplyTo: headers["In-Reply-To"] || null, references: headers["References"] || null,
    from: `${sender.displayName} <${senderId}>`, to: p.toList || [to], cc: p.ccList || [],
    subject: p.subject, text: p.text, html: p.html, snippet: p.bodyText.slice(0, 500),
    templateId: p.templateId, variantKey: p.variantKey, senderId, sentBy: p.callerEmail, source, footer: !!p.footer,
    campaignId: campaign?.campaignId || null, enrolmentId: campaign?.enrolmentId || null, stepId: campaign?.stepId || null,
    ...(campaign?.pathId ? { pathId: campaign.pathId, pathName: campaign.pathName || null } : {}),
    redirectedFrom: p.redirectedFrom, approvedBy: campaign?.approvedBy || null,
    recipientKind: p.recipientKind, personalAddress: !!p.personalAddress,
    status: "queued", events: [], attachments: Files.describe(p.attachments), isAutoReply: false, isTest, createdAt: now,
    ...(p.format ? { format: p.format } : {}),
  });
  await batch.commit();

  // ── Send ──
  let result;
  try {
    // The sending key only covers the outreach subdomain; the team's own domain
    // (relationship senders, Phase 5) goes out with the full-access key.
    const sendKey = sender.kind === "relationship" || domainOf(senderId) !== senderDomain() ? RESEND_READ_KEY.value() : RESEND_SEND_KEY.value();
    result = await sendEmail(sendKey, {
      from: `${sender.displayName} <${senderId}>`,
      to: p.toList || [to],
      ...(p.ccList && p.ccList.length ? { cc: p.ccList } : {}),
      subject: p.subject,
      text: p.text,
      ...(p.html ? { html: p.html } : {}),
      headers,
      ...(p.attachments?.length ? { attachments: await Files.payload(p.attachments) } : {}), // 3 Nov: the bytes, read from Storage now
      tags: [{ name: "om", value: messageId }],
    }, messageId);
  } catch (e) {
    const quotaHit = e instanceof ResendError && e.resendName === "daily_quota_exceeded";
    await messageRef.update({ status: "failed", error: e.message, events: FieldValue.arrayUnion({ type: "failed", at: Timestamp.now(), detail: e.resendName || null }) });
    if (!isReply) await threadRef.update({ status: "failed" });
    if (e instanceof ResendError) await store.recordQuota(e.quota, "send");
    await Usage.countEmail({ kind: campaign?.kind || source, isTest, failed: true });
    logger.error("outreach send: Resend refused", { messageId, source, status: e.status, name: e.resendName, message: e.message });
    if (quotaHit) fail("resource-exhausted", "daily_quota_exceeded", "Resend's daily quota is used up — the email wasn't sent. It can be sent again after 00:00 UTC.");
    fail("internal", "resend_error", `Resend refused the email: ${e.message}`);
  }

  // ── Record success ──
  const resendId = result.data?.id || null;
  const sentAt = Timestamp.now();
  // The webhook may already have recorded delivered/bounced for this message
  // (Resend's events can beat this line); only a still-queued message becomes "sent".
  await db().runTransaction(async (tx) => {
    const cur = (await tx.get(messageRef)).data() || {};
    tx.update(messageRef, {
      resendId, sentAt, events: FieldValue.arrayUnion({ type: "sent", at: sentAt }),
      ...(cur.status === "queued" ? { status: "sent" } : {}),
    });
  });
  // A campaign follow-up is a reply in the thread, but we're still waiting
  // for the prospect — it doesn't close an unread inbound message.
  // 19 Oct: a reply to someone new (João instead of geral@) is remembered on the conversation.
  const replyAddrs = isReply ? [...(p.toList || [to]), ...(p.ccList || [])].map(normEmail).filter(Boolean) : [];
  const reopened = isReply ? await require("./thread_close").reopenOnEmail(p.thread, campaign ? "campaign" : "ours") : {}; // 30 Nov (outreach.threadClose)
  await threadRef.update({
    ...reopened,
    lastMessageAt: sentAt, lastDirection: "out",
    ...(replyAddrs.length ? { addresses: FieldValue.arrayUnion(...replyAddrs) } : {}),
    status: isReply && !campaign ? "waiting" : "open",
    // 3 Nov: answering a conversation means YOU have read it; the other partner has not (readBy is per person: same key as portal/read-state.js)
    ...(isReply && !campaign ? (p.callerEmail ? { [`readBy.${String(p.callerEmail).split("@")[0].replace(/[^A-Za-z0-9_]/g, "_") || "user"}`]: sentAt } : { unread: false }) : {}),
  });
  await store.writeActivity({
    companyId, direction: "out", subject: p.subject, content: p.bodyText, threadId: threadRef.id,
    messageId, contactEmail: to, createdBy: p.callerEmail, isTest,
    campaignId: campaign?.campaignId, stepId: campaign?.stepId, enrolmentId: campaign?.enrolmentId,
  });
  await store.touchCompany(companyId, { direction: "out", isTest, channel: "email", by: p.callerEmail });
  if (p.person) await store.logPersonSend({ refs: p.person.refs, email: p.person.email, subject: p.subject, content: p.bodyText, messageId, threadId: threadRef.id, campaignId: campaign?.campaignId || null, createdBy: p.callerEmail, isTest });
  const audience = (await Audience.jobOn()) ? Audience.dailyBucket({ companyId, isTest }) : null; // 30 Nov (outreach.audienceSplit)
  await store.bumpDaily(p.countsAsOutreach ? "outreachSent" : "repliesSent", { senderId, owner, extra: campaign ? ["campaignSent"] : [], audience });
  await store.recordQuota(result.quota, "send");
  // Usage: campaign / recurring emails go out automatically; manual ones are counted for whoever sent them.
  await Usage.countEmail({ kind: campaign?.kind || source, isTest, senderId, by: campaign ? null : p.callerEmail });

  const warnings = [];
  const after = result.quota?.daily;
  if (after != null && after >= p.settings.dailyTarget) warnings.push(`The account is at ${after}/${p.settings.dailyTarget} emails today.`);

  return {
    ok: true, messageId, threadId: threadRef.id, resendId,
    usage: { daily: result.quota?.daily ?? null, monthly: result.quota?.monthly ?? null },
    isTest, warnings,
  };
}

// The rendered email waits in "To approve"; approving re-runs prepareEmail
// with the draft's subject/body on the same message id (so every check runs
// again at send time) and then deliverEmail.
async function saveDraft(p, { campaign }) {
  await p.messageRef.set({
    threadId: p.isReply ? p.threadRef.id : null, companyId: p.companyId, companyName: p.company?.name || null,
    direction: "out", via: "portal", from: `${p.sender.displayName} <${p.senderId}>`, to: [p.to], cc: p.ccList || [],
    subject: p.subject, draftBody: p.bodyText, text: p.text, html: p.html, snippet: p.bodyText.slice(0, 500),
    templateId: p.templateId, variantKey: p.variantKey, senderId: p.senderId, source: "campaign",
    campaignId: campaign.campaignId, enrolmentId: campaign.enrolmentId, stepId: campaign.stepId,
    ...(campaign.pathId ? { pathId: campaign.pathId, pathName: campaign.pathName || null } : {}),
    redirectedFrom: p.redirectedFrom, isReply: p.isReply,
    recipient: p.isReply ? null : { email: p.redirectedFrom || p.to, name: p.contactName || "", kind: p.recipientKind, personal: !!p.personalAddress },
    status: "draft", events: [], attachments: Files.describe(p.attachments), isAutoReply: false, isTest: p.isTest,
    createdAt: FieldValue.serverTimestamp(), createdBy: p.callerEmail,
  });
  return { messageId: p.messageId };
}

module.exports = { prepareEmail, deliverEmail, saveDraft, fail, isOurAddress, MAX_REPLY_RECIPIENTS };
