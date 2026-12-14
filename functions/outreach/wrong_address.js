// Wrong address (14 Dec 2026, switch outreach.wrongAddress, plan "Wrong address plan", André: points 1-8 Go).
// An address that got email 1 turns out to be wrong (the person is not there, it reached someone else). From the campaign's
// Companies list:
//   { action: "markWrongAddress", enrolmentId, email, note? }
//       the enrolment of that address (the company's first one or an extra one) → stopped, "Wrong address" (+ the note). A live one
//       is ended like any stop (its draft and open task are cancelled); one already ended as removed, stopped (not by a bounce) or
//       completed is relabelled. A replied one is refused. The company's other addresses carry on. The address gets the trust label
//       "wrong" on the contact (company or person), its conversation is closed with the reason (no suppression), and a line goes in
//       the company's activities. Returns the addresses that can get email 1 now ("Send email 1 to…").
//   { action: "rightAddress", enrolmentId, email }
//       email 1 to the right address, as a draft in To approve (tracks.rightAddress).
// Not counted as a bounce anywhere: the email that went out still counts as sent, and the company stays "contacted".
// Test campaigns: the enrolment and the conversation change, the contacts are left alone (as other test actions leave them).

const store = require("./store");
const { normEmail } = require("./util");
const { LIVE_ENROLMENT } = require("./campaign_util");
const Tracks = require("./tracks");
const { closeFields } = require("./thread_close");

const { db, FieldValue, Timestamp } = store;
const NOTE_MAX = 200;
const newId = () => "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const cleanNote = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
const addrOf = (x) => normEmail(x?.recipient?.email || x?.contactEmail);
const gotEmail1 = (x) => !!(x && (x.threadId || (x.currentStep || 0) > 0));
const ENDED_OK = ["removed", "stopped", "completed"]; // ended, and may still be relabelled (a bounce is not: it already says what happened)

// The trust label "wrong" on every place the company keeps this address: its general address, its other general addresses, its typed
// contacts, and the own lists of the people linked to it (an Orbis or typed value gets an entry of its own). Returns what changed.
async function labelWrong(companyId, email, { by, note = "", at = new Date().toISOString() } = {}) {
  const e = normEmail(email);
  const out = { company: false, people: 0 };
  if (!companyId || !e) return out;
  const ref = db().doc(`searchCompanies/${companyId}`);
  const snap = await ref.get();
  if (!snap.exists) return out;
  const c = snap.data();
  const upd = {};
  const mark = { wrongAt: at, wrongBy: by || null, ...(note ? { wrongNote: note } : {}) };
  if (normEmail(c.companyEmail) === e) upd.companyEmailWrong = { email: e, at, by: by || null, note: note || null };
  const reach = Array.isArray(c.reach) ? c.reach.map((x) => ({ ...x })) : null;
  if (reach && reach.some((x) => x && x.type === "email" && normEmail(x.value) === e && x.status !== "wrong")) {
    reach.forEach((x) => { if (x && x.type === "email" && normEmail(x.value) === e) Object.assign(x, { status: "wrong", primary: false }, mark); });
    upd.reach = reach;
  }
  const contacts = Array.isArray(c.contacts) ? c.contacts.map((x) => ({ ...x })) : null;
  if (contacts && contacts.some((x) => x && normEmail(x.email) === e && x.status !== "wrong")) {
    contacts.forEach((x) => { if (x && normEmail(x.email) === e) Object.assign(x, { status: "wrong" }, mark); });
    upd.contacts = contacts;
  }
  if (Object.keys(upd).length) { await ref.update({ ...upd, updatedAt: FieldValue.serverTimestamp() }); out.company = true; } // updatedAt: the Search CRM re-reads it

  const links = await db().collection("searchPersonLinks").where("companyId", "==", companyId).limit(60).get();
  const ids = [...new Set(links.docs.map((d) => d.data().personId).filter(Boolean))];
  const people = ids.length ? await db().getAll(...ids.map((id) => db().doc(`searchPeople/${id}`))) : [];
  for (const ps of people) {
    if (!ps.exists) continue;
    const p = ps.data();
    const list = Array.isArray(p.reach) ? p.reach.map((x) => ({ ...x })) : [];
    const own = list.filter((x) => x && x.type === "email" && normEmail(x.value) === e);
    const orbis = [].concat(p.orbisEmails || [], p.orbisEmail || []).map(normEmail);
    const typed = normEmail(p.email) === e;
    if (!own.length && !typed && !orbis.includes(e)) continue;
    if (own.length && own.every((x) => x.status === "wrong")) continue;
    if (own.length) {
      own.forEach((x) => {
        if (x.primary) { x.primary = false; const next = list.find((y) => y.type === "email" && (y.status || "ok") === "ok" && y !== x); if (next) next.primary = true; }
        Object.assign(x, { status: "wrong" }, mark);
      });
    } else {
      list.push({ id: newId(), type: "email", value: e, note: "Wrong address (campaign)", source: "campaign", status: "wrong", primary: false, addedBy: by || "campaign", addedAt: at, origin: typed ? "team" : "database", ...mark });
    }
    const reachEmails = [...new Set(list.filter((x) => x && x.type === "email").map((x) => normEmail(x.value)))];
    await ps.ref.update({ reach: list, reachEmails, updatedAt: FieldValue.serverTimestamp(), updatedBy: by || "campaign" });
    out.people++;
  }
  return out;
}

async function markWrongAddress({ enrolmentId, email, note }, caller, { threadClose = false } = {}) {
  const no = (reason) => ({ ok: false, reason });
  const em = normEmail(email);
  if (!enrolmentId || !em) return no("address_required");
  const e0 = (await db().doc(`outreachEnrolments/${enrolmentId}`).get()).data();
  if (!e0 || !e0.companyId) return no("not_found");
  const [sibs, cp] = await Promise.all([
    db().collection("outreachEnrolments").where("companyId", "==", e0.companyId).where("campaignId", "==", e0.campaignId).get(),
    db().doc(`outreachCampaigns/${e0.campaignId}`).get(),
  ]);
  const camp = cp.exists ? cp.data() : {};
  const all = sibs.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));
  const hits = all.filter((x) => addrOf(x) === em && gotEmail1(x));
  if (!hits.length) return no("not_written_to"); // only an address that got email 1 can be wrong
  if (hits.some((x) => x.status === "replied")) return no("replied");
  const target = hits.find((x) => LIVE_ENROLMENT.includes(x.status)) || hits.find((x) => ENDED_OK.includes(x.status) && !Tracks.isWrong(x) && !/bounce|can't receive/i.test(x.stopReason || ""));
  if (!target) return no(hits.some(Tracks.isWrong) ? "already_marked" : hits.some((x) => /bounce|can't receive/i.test(x.stopReason || "")) ? "bounced" : "not_markable");
  const n = cleanNote(note);
  const reason = `Wrong address${n ? `: ${n}` : ""}`;
  const now = Timestamp.now();
  const info = { email: em, by: caller, at: now, note: n || null, was: target.status, wasReason: target.stopReason || null };
  if (LIVE_ENROLMENT.includes(target.status)) {
    await require("./campaigns").endEnrolment(target.ref, "stopped", reason); // cancels its draft and open task, frees the company slot if it held it
    await target.ref.update({ wrongAddress: info });
  } else {
    await target.ref.update({ status: "stopped", stopReason: reason, wrongAddress: info, endedAt: target.endedAt || now });
  }
  const isTest = !!(target.isTest || camp.isTest);
  // The company stays held by this campaign while another of its addresses here still runs (ending this one may have freed it)
  const liveOther = all.find((x) => x.id !== target.id && LIVE_ENROLMENT.includes(x.status));
  if (!isTest && liveOther) {
    const cref = db().doc(`searchCompanies/${target.companyId}`), c = (await cref.get()).data();
    if (c && !c.activeCampaignId) await cref.update({ activeCampaignId: target.campaignId, activeCampaignName: target.campaignName || camp.name || "", activeEnrolmentId: liveOther.id, campaignChangedAt: FieldValue.serverTimestamp() });
  }
  // The contact: the trust label (test campaigns leave real contacts alone)
  const labelled = isTest ? { skipped: "test" } : await labelWrong(target.companyId, em, { by: caller, note: n, at: new Date().toISOString() }).catch((err) => ({ error: err.message }));
  // The conversation: closed with the reason, as Close in the Inbox does (no suppression; their reply reopens it)
  let closed = false;
  if (threadClose && target.threadId) {
    const tref = db().doc(`outreachThreads/${target.threadId}`);
    const ts = await tref.get();
    if (ts.exists && ts.data().status !== "closed") {
      const key = String(caller || "").split("@")[0].replace(/[^A-Za-z0-9_]/g, "_");
      await tref.update({ ...closeFields({ by: caller, note: reason, now }), ...(key ? { [`readBy.${key}`]: now } : {}) });
      closed = true;
    }
  }
  // The company's activities
  try {
    await db().collection("searchActivities").add({ companyId: target.companyId, type: "outreach_campaign", date: now, title: null,
      content: `${isTest ? "[TEST] " : ""}Wrong address: ${em} (${target.campaignName || camp.name || "the campaign"}) by ${caller}${n ? `: ${n}` : ""}`,
      status: null, campaignId: target.campaignId || null, threadId: target.threadId || null, isTest, createdAt: FieldValue.serverTimestamp(), createdBy: caller });
  } catch (err) { /* the note is best effort */ }
  // What can get email 1 now
  const co = (await db().doc(`searchCompanies/${target.companyId}`).get()).data() || {};
  const after = all.map((x) => (x.id === target.id ? { ...x, status: "stopped", stopReason: reason } : x));
  const options = (await Tracks.rightAddressOptions({ co, camp, all: after, companyId: target.companyId }))
    .map((x) => ({ email: x.email, name: x.name || "", role: x.role || "", kind: x.kind, trust: x.trust || null }));
  return { ok: true, id: target.id, email: em, was: target.status, closed, labelled, options };
}

module.exports = { markWrongAddress, labelWrong, NOTE_MAX };
