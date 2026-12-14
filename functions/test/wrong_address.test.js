// Wrong address (14 Dec 2026, switch outreach.wrongAddress, plan "Wrong address plan"): mark an address that got email 1 as wrong,
// then send email 1 to the right address as a draft in To approve, while the company's other addresses carry on. A fictitious company
// in the shape of the case that motivated it: the first address was removed (stopReason "wrong email") after email 1, a live track to
// the company's general address is at step 3, and the person's corrected address is in the contacts. Off = as before. Synthetic data only.
const F = require("./fake_firebase.js");
const dns = require("dns").promises;
dns.resolveMx = async (d) => [{ exchange: "mx." + d, priority: 10 }];
global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ id: "rs_" + Math.random().toString(36).slice(2) }) });

const fns = require("../index.js");
const Feat = require("../features");
const Tracks = require("../outreach/tracks.js");
const RL = require("../outreach/recipient_list.js");
const WA = require("../outreach/wrong_address.js");
const { companyRecipients, pickAddresses, wrongOnCompany } = require("../outreach/recipients.js");
const Trust = require("../outreach/contact_trust.js");
const { store, Timestamp } = F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const ADMIN = { auth: { token: { email: "andre.rocha@douropartners.pt" } } };
const camp = async (data) => { try { return await fns.outreachCampaign({ ...ADMIN, data }); } catch (e) { return { err: e }; } };
const en = (id) => store.get(`outreachEnrolments/${id}`);
const co = () => store.get("searchCompanies/co1");
const docs = (coll) => [...store.entries()].filter(([p]) => p.startsWith(coll + "/")).map(([p, d]) => ({ id: p.split("/").pop(), ...d }));
const now = new Date("2026-12-14T10:00:00Z");
const SENDER = "a.rocha@mail.douropartners-team.pt";
const WRONG = "ludo@ferragens.example.test", GERAL = "geral@ferragens.example.test", RIGHT = "ludovico@ferragens.example.test";
const flags = (state, extra = {}) => { store.set("config/features", { flags: { "outreach.wrongAddress": { staging: state, production: state }, "outreach.threadClose": { staging: "on", production: "on" }, ...extra } }); Feat._reset(); };

// The company: a general address, one person (sócio-gerente) whose corrected address is on file; `wrongOnPerson`: the wrong
// address is still on the person (an Orbis value), else it was renamed away by hand, as in the real case.
function seed({ state = "on", wrongOnPerson = true, rootStatus = "removed", rootReason = "wrong email", isTest = false } = {}) {
  store.clear();
  flags(state);
  store.set(`outreachSenders/${SENDER}`, { email: SENDER, displayName: "Teste", owner: "andre", status: "active", dailyCap: 25, signature: "Teste" });
  store.set("outreachSettings/global", { testMode: false });
  store.set("outreachCompliance/default", { legalEntityLine: "Teste, Lda", footerText: "Remover: {{unsubscribeUrl}}" });
  store.set("searchCompanies/co1", { name: "FERRAGENS TESTE, LDA", stage: "universe", owner: "andre", companyEmail: GERAL, contacts: [], outreachStatus: "contacted" });
  store.set("searchPeople/u_1", { name: "Ludovico Teste", email: RIGHT, ...(wrongOnPerson ? { orbisEmails: [WRONG] } : {}), reach: [] });
  store.set("searchPersonLinks/u_1__co1", { personId: "u_1", companyId: "co1", personName: "Ludovico Teste", personEntityType: "person", shCurrent: true, shDirectPct: 60, mgmtCurrent: true, mgmtRoles: ["Sócio-gerente"] });
  store.set("outreachCampaigns/cmp1", { name: "Teste 2599", status: "active", isTest, recipientPolicy: "best_person", addressMode: "person_company", approvalDefault: "auto",
    steps: [1, 2, 3].map((i) => ({ id: `s${i}`, channel: "email", templateId: "t1", wait: { days: 3, unit: "working" } })) });
  store.set("outreachTemplates/t1", { name: "Intro", status: "active", variants: [{ key: "A", subject: "Olá", body: "Corpo" }] });
  store.set("outreachEnrolments/en1", { campaignId: "cmp1", campaignName: "Teste 2599", companyId: "co1", companyName: "FERRAGENS TESTE, LDA", status: rootStatus, stopReason: rootReason, isTest,
    currentStep: 1, threadId: "th1", senderId: SENDER, recipient: { email: WRONG, kind: "person", personId: "u_1", name: "Ludovico Teste" }, recipientList: [WRONG, GERAL], multiRecipient: true,
    endedAt: rootStatus === "active" ? null : Timestamp.fromDate(new Date("2026-12-02T10:00:00Z")) });
  store.set("outreachEnrolments/en1__t1", { campaignId: "cmp1", campaignName: "Teste 2599", companyId: "co1", companyName: "FERRAGENS TESTE, LDA", status: "active", currentStep: 2, threadId: "th2", isTest,
    isTrack: true, isExtra: true, trackOf: "en1", trackIndex: 1, senderId: SENDER, recipient: { email: GERAL, kind: "company" }, recipientList: [GERAL], nextActionAt: Timestamp.fromDate(new Date("2026-12-16T09:00:00Z")) });
  store.set("outreachThreads/th1", { companyId: "co1", contactEmail: WRONG, status: "open", subject: "Olá", senderId: SENDER, isTest });
  store.set("outreachThreads/th2", { companyId: "co1", contactEmail: GERAL, status: "open", subject: "Olá", senderId: SENDER, isTest });
}

(async () => {
  // ── Off: as before ──
  seed({ state: "off" });
  const off = await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG });
  ok("Off: the action is refused (feature off) and nothing changes", off.err?.details?.reason === "feature_off" && en("en1").status === "removed" && store.get("outreachThreads/th1").status === "open");
  ok("Off: rightAddress is refused too", (await camp({ action: "rightAddress", enrolmentId: "en1", email: RIGHT })).err?.details?.reason === "feature_off");
  let err = null; try { await RL.setRecipients({ enrolmentId: "en1", emails: [GERAL, RIGHT], all: true }, "andre", { multi: true }); } catch (e) { err = e; }
  ok("Off: the dialog still refuses to change the first address after email 1 (today's behaviour)", err?.details?.reason === "already_started");
  store.set("outreachEnrolments/en1__t2", { campaignId: "cmp1", companyId: "co1", status: "pending", isTrack: true, trackOf: "en1", trackIndex: 2, recipient: { email: RIGHT, kind: "person" } });
  await Tracks.startTracks({ id: "cmp1", _sendingDays: [1, 2, 3, 4, 5], _skipHolidays: false }, now, {});
  ok("Off: a pending extra address of a company whose first one was removed is removed by the scheduler (today)", en("en1__t2").status === "removed");
  ok("Off: an existing \"stopped\" root is spared only after a bounce (today)", (() => { const s = { status: "stopped", stopReason: "Stopped by x" }; return !Tracks.isWrong(s); })());
  ok("Off: trust labels unchanged for ordinary details", Trust.trustOf({ status: "bounced" }) === "bounced" && Trust.trustOf({ origin: "team" }) === "confirmed" && Trust.companyEmailTrust({ companyEmail: GERAL }) === "tool");

  // ── The real case's shape: root removed, a live track at step 3 ──
  seed();
  const m = await camp({ action: "markWrongAddress", enrolmentId: "en1__t1", email: WRONG, note: "the person left; new address in the contacts" });
  ok("mark: works from any row of the company (the extra address's row here)", m.ok === true && m.id === "en1" && m.was === "removed");
  ok("mark: the first address is now stopped \"Wrong address\" with the note, not a bounce", en("en1").status === "stopped" && en("en1").stopReason === "Wrong address: the person left; new address in the contacts" && !/bounce/i.test(en("en1").stopReason) && en("en1").wrongAddress.was === "removed" && en("en1").wrongAddress.by === "andre.rocha@douropartners.pt");
  ok("mark: the general address carries on at step 3", en("en1__t1").status === "active" && en("en1__t1").currentStep === 2);
  ok("mark: the conversation with the wrong address is closed with the reason (Close path), the other is open", store.get("outreachThreads/th1").status === "closed" && store.get("outreachThreads/th1").closedReason === "done" && /^Wrong address/.test(store.get("outreachThreads/th1").closedNote) && store.get("outreachThreads/th2").status === "open");
  ok("mark: nothing is suppressed", docs("outreachSuppression").length === 0);
  const p = store.get("searchPeople/u_1"), wr = (p.reach || []).find((x) => x.value === WRONG);
  ok("mark: the person's address gets the Wrong label (an entry of its own, kept in reachEmails)", wr && wr.status === "wrong" && Trust.trustOf(wr) === "wrong" && (p.reachEmails || []).includes(WRONG) && m.labelled.people === 1);
  const acts = docs("searchActivities").filter((a) => a.companyId === "co1");
  ok("mark: a line in the company's activities", acts.length === 1 && acts[0].type === "outreach_campaign" && /Wrong address: ludo@ferragens\.example\.test \(Teste 2599\) by andre/.test(acts[0].content) && acts[0].campaignId === "cmp1");
  ok("mark: the company stays held by the campaign on the address still running", co().activeCampaignId === "cmp1" && co().activeEnrolmentId === "en1__t1" && co().outreachStatus === "contacted");
  ok("mark: Send email 1 to… offers the corrected address only (not the wrong one, not the one already written to)", m.options.map((x) => x.email).join() === RIGHT);
  const all = await companyRecipients("co1", co(), { usePeople: true, trust: { on: true } });
  ok("the wrong address is never offered again, by any campaign", !all.some((x) => x.email === WRONG) && !pickAddresses(all, { mode: "all", max: 3 }).some((x) => x.email === WRONG));
  ok("a second mark is refused", (await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG })).reason === "already_marked");

  const r = await camp({ action: "rightAddress", enrolmentId: "en1", email: RIGHT });
  const t2 = en("en1__t2");
  ok("right address: email 1 as a draft in To approve, starting now", r.ok && r.id === "en1__t2" && t2.status === "active" && t2.currentStep === 0 && t2.forceApproval === true && t2.nextActionAt.toMillis() <= Date.now() + 1000 && t2.recipient.email === RIGHT && t2.recipient.personId === "u_1");
  ok("right address: it says which wrong address it replaces, and is not a bounce fallback", t2.wrongFrom === WRONG && !t2.fallbackFrom && t2.rightBy === "andre.rocha@douropartners.pt");
  ok("right address: the general address is untouched and the company stays held on it", en("en1__t1").status === "active" && co().activeEnrolmentId === "en1__t1");
  ok("right address: the same address twice is refused", (await camp({ action: "rightAddress", enrolmentId: "en1", email: RIGHT })).reason === "already_used");
  ok("right address: the wrong one is refused", (await camp({ action: "rightAddress", enrolmentId: "en1", email: WRONG })).reason !== undefined && !en("en1__t3"));

  // the cap: a third live address of the company is still allowed (not counted in the limit of 3)
  seed();
  store.set("outreachCampaigns/cmp1", { ...store.get("outreachCampaigns/cmp1"), addressMax: 2 });
  store.set("outreachEnrolments/en1__t3", { campaignId: "cmp1", companyId: "co1", status: "active", currentStep: 1, threadId: "th3", isTrack: true, isExtra: true, trackOf: "en1", trackIndex: 3, recipient: { email: "compras@ferragens.example.test", kind: "contact" } });
  await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG });
  ok("right address: allowed while two others run, outside the address limit", (await camp({ action: "rightAddress", enrolmentId: "en1", email: RIGHT })).ok === true && en("en1__t4")?.status === "active");

  // the dialog (Who … is written to) after the mark: the wrong first address is a "dead first"
  seed({ wrongOnPerson: false });
  const m2 = await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG });
  ok("renamed away by hand (the real case): the mark works, no contact to label", m2.ok && m2.labelled.people === 0 && m2.labelled.company === false);
  const sr = await RL.setRecipients({ enrolmentId: "en1", emails: [WRONG, GERAL, RIGHT], all: true }, "andre", { multi: true });
  ok("dialog: the wrong first address stays first and does not count; the corrected one gets a track", sr.ok && sr.added === 1 && sr.removed === 0 && en("en1__t2")?.recipient.email === RIGHT && en("en1__t2").forceApproval === true);
  await Tracks.startTracks({ id: "cmp1", _sendingDays: [1, 2, 3, 4, 5, 6, 0], _skipHolidays: false }, now, {});
  ok("scheduler: the track of a company whose first address is \"Wrong address\" starts (not removed)", en("en1__t2").status === "active");

  // a live first address: its draft is cancelled
  seed({ rootStatus: "awaiting_approval", rootReason: null });
  store.set("outreachEnrolments/en1", { ...en("en1"), draftMessageId: "m9" });
  store.set("outreachMessages/m9", { status: "draft", enrolmentId: "en1" });
  store.set("searchCompanies/co1", { ...co(), activeCampaignId: "cmp1", activeCampaignName: "Teste 2599", activeEnrolmentId: "en1" });
  const m3 = await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG });
  ok("live address: stopped, its draft cancelled", m3.ok && m3.was === "awaiting_approval" && en("en1").status === "stopped" && store.get("outreachMessages/m9").status === "cancelled");
  ok("live address: the company moves its hold to the address still running", co().activeCampaignId === "cmp1" && co().activeEnrolmentId === "en1__t1");

  // refusals
  seed({ rootStatus: "replied", rootReason: "Replied" });
  ok("a replied address cannot be marked", (await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG })).reason === "replied" && en("en1").status === "replied");
  seed({ rootStatus: "stopped", rootReason: "Email bounced" });
  ok("a bounced address is left as a bounce", (await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG })).reason === "bounced");
  seed();
  ok("an address that never got email 1 here is refused", (await camp({ action: "markWrongAddress", enrolmentId: "en1", email: RIGHT })).reason === "not_written_to");
  ok("rightAddress before any mark is refused", (await camp({ action: "rightAddress", enrolmentId: "en1", email: RIGHT })).reason === "not_wrong");

  // Test: test campaigns only; a test campaign leaves the contacts alone
  seed({ state: "test" });
  ok("Test: refused on a real campaign", (await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG })).err?.details?.reason === "test_only" && en("en1").status === "removed");
  seed({ state: "test", isTest: true });
  const mt = await camp({ action: "markWrongAddress", enrolmentId: "en1", email: WRONG });
  ok("Test: works on a test campaign, contacts untouched", mt.ok && mt.labelled.skipped === "test" && !(store.get("searchPeople/u_1").reach || []).length && en("en1").status === "stopped");

  // the company's own general address marked wrong: blocked, and no new email goes to it
  seed();
  store.set("outreachEnrolments/en1__t1", { ...en("en1__t1"), status: "completed" });
  const mc = await camp({ action: "markWrongAddress", enrolmentId: "en1", email: GERAL });
  ok("general address: a completed one can be marked; the company gets companyEmailWrong", mc.ok && mc.id === "en1__t1" && co().companyEmailWrong?.email === GERAL && Trust.companyEmailTrust(co()) === "wrong" && wrongOnCompany(co(), GERAL));
  const cl = await companyRecipients("co1", co(), { usePeople: true, trust: { on: true } });
  ok("general address: listed as Wrong and blocked (with or without trust labels)", cl.find((x) => x.email === GERAL)?.blocked === true && (await companyRecipients("co1", co(), {})).find((x) => x.email === GERAL)?.blocked === true);
  const send = await fns.outreachSend({ ...ADMIN, data: { companyId: "co1", senderId: SENDER, subject: "Olá", body: "Teste." } }).catch((e) => ({ err: e }));
  ok("general address: a new email to it is refused (wrong_address)", send.err?.details?.reason === "wrong_address");
  store.set("searchCompanies/co1", { ...co(), companyEmailWrong: null });
  ok("the label comes off by hand: usable again", Trust.companyEmailTrust(co()) === "tool" && !wrongOnCompany(co(), GERAL));
  ok("labelWrong on a typed contact and an extra general address", await (async () => {
    store.set("searchCompanies/co2", { name: "X", contacts: [{ email: "c@x.example.test", name: "C" }], reach: [{ id: "a", type: "email", value: "b@x.example.test", status: "ok", primary: true }] });
    await WA.labelWrong("co2", "c@x.example.test", { by: "t" }); await WA.labelWrong("co2", "b@x.example.test", { by: "t" });
    const c2 = store.get("searchCompanies/co2");
    return c2.contacts[0].status === "wrong" && c2.reach[0].status === "wrong" && c2.reach[0].primary === false && wrongOnCompany(c2, "c@x.example.test") && wrongOnCompany(c2, "b@x.example.test");
  })());

  console.log(fail ? `\n${fail} FAILED` : "\nall wrong-address tests passed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
