// Close a conversation without suppressing anyone (30 Nov 2026, switch outreach.threadClose, André).
// Close (optional reason, optional "Also stop the campaign"), Reopen to Replied / Waiting / Sent, a new email reopens a
// conversation closed with Close (their reply, ours) and says by what; unsubscribed conversations are left as they are;
// switch Off = as before. Synthetic data only.
const F = require("./fake_firebase.js");
const dns = require("dns").promises;
dns.resolveMx = async (d) => [{ exchange: "mx." + d, priority: 10 }];
const received = {};
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const resp = (obj, hdrs = new Map()) => ({ ok: true, status: 200, headers: { get: (h) => hdrs.get(h.toLowerCase()) ?? null }, text: async () => JSON.stringify(obj) });
  let m;
  if ((m = u.match(/\/emails\/receiving\/([^/?]+)\/attachments/))) return resp({ object: "list", data: [] });
  if ((m = u.match(/\/emails\/receiving\/([^/?]+)$/))) return resp(received[m[1]]);
  return resp({ id: "rs_" + Math.random().toString(36).slice(2) }, new Map([["x-resend-daily-quota", "5"], ["x-resend-monthly-quota", "50"]]));
};

const fns = require("../index.js");
const Feat = require("../features");
const TC = require("../outreach/thread_close.js");
const { handleReceived } = require("../outreach/inbound.js");
const { store } = F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const ADMIN = { auth: { token: { email: "andre.rocha@douropartners.pt" } } };
const SENDER = "a.rocha@mail.douropartners-team.pt";
const get = (p) => store.get(p);
const docs = (prefix) => [...store.entries()].filter(([k]) => k.startsWith(prefix + "/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const call = async (data, who = ADMIN) => { try { return (await fns.outreachSend({ ...who, data })); } catch (e) { return { err: e }; } };
let n = 0;

function seed(state = "on", thread = {}) {
  store.clear();
  store.set(`outreachSenders/${SENDER}`, { email: SENDER, displayName: "André Rocha", owner: "andre", status: "active", alias: "a.rocha", dailyCap: 25, signature: "André Rocha" });
  store.set("outreachSettings/global", { testMode: false });
  store.set("outreachCompliance/default", { legalEntityLine: "Douro Partners, Lda", footerText: "Para deixar de receber: {{unsubscribeUrl}}" });
  store.set("searchCompanies/co1", { name: "METALURGICA SILVA, LDA", stage: "universe", owner: "andre", companyEmail: "geral@silva.pt", contacts: [] });
  store.set("outreachThreads/t1", {
    companyId: "co1", companyName: "METALURGICA SILVA, LDA", contactEmail: "geral@silva.pt", addresses: ["geral@silva.pt"], senderId: SENDER, owner: "andre",
    subject: "Olá", status: "replied", lastDirection: "in", lastInboundAuto: false, repliedAt: F.Timestamp.now(), rfcIds: ["<m1@silva.pt>"], lastInboundRfcId: "<m1@silva.pt>",
    responseCategory: null, isTest: false, unread: true, ...thread,
  });
  store.set("outreachEnrolments/e1", { companyId: "co1", campaignId: "c1", campaignName: "3230", status: "active", isTest: false });
  // Unit tests run as the staging site, where a new release switch defaults to On: Off is set explicitly.
  store.set("config/features", { flags: { "outreach.threadClose": { staging: state, production: state } } });
  Feat._reset();
}
const reply = async (id, { auto = false } = {}) => {
  received[id] = { from: "geral@silva.pt", subject: "RE: Olá", message_id: `<${id}@silva.pt>`, text: "Bom dia,\nObrigado.", headers: { from: "Silva <geral@silva.pt>", "in-reply-to": "<m1@silva.pt>", ...(auto ? { "auto-submitted": "auto-replied" } : {}) } };
  await handleReceived({ email_id: id, from: "geral@silva.pt", to: ["a.rocha@x.resend.app"] });
};

(async () => {
  // ── The status a reopened conversation goes back to ──
  ok("reopenStatus: company wrote last → Replied", TC.reopenStatus({ lastDirection: "in", lastInboundAuto: false }) === "replied");
  ok("reopenStatus: an auto-reply last, they replied before → Waiting", TC.reopenStatus({ lastDirection: "in", lastInboundAuto: true, repliedAt: 1 }) === "waiting");
  ok("reopenStatus: we wrote last, they replied before → Waiting", TC.reopenStatus({ lastDirection: "out", repliedAt: 1 }) === "waiting");
  ok("reopenStatus: they never replied → Sent (open)", TC.reopenStatus({ lastDirection: "out" }) === "open");
  ok("only a conversation closed with Close can be reopened by hand", TC.isPlainClosed({ status: "closed", closedReason: "done" })
    && !TC.isPlainClosed({ status: "closed", closedReason: "unsubscribed" }) && !TC.isPlainClosed({ status: "closed", closedReason: "complaint" })
    && !TC.isPlainClosed({ status: "closed", closedReason: "done", responseCategory: "excluded" }) && !TC.isPlainClosed({ status: "replied", closedReason: "done" }));

  // ── Switch Off: as before ──
  seed("off");
  let r = await call({ action: "closeThread", threadId: "t1" });
  ok("Off: Close is refused, the conversation is untouched", !!r.err && r.err.details?.reason === "feature_off" && get("outreachThreads/t1").status === "replied");
  store.set("outreachThreads/t1", { ...get("outreachThreads/t1"), status: "closed", closedReason: "done", closedNote: "x" });
  await reply("in_off");
  ok("Off: a reply sets Replied as before and leaves the close fields alone", get("outreachThreads/t1").status === "replied" && get("outreachThreads/t1").closedReason === "done" && !get("outreachThreads/t1").reopenedAt);

  // ── Close with a reason and "Also stop the campaign" ──
  seed("on");
  r = await call({ action: "closeThread", threadId: "t1", note: "  Continued   by phone ", stopCampaign: true });
  let t = get("outreachThreads/t1");
  ok("Close: closed with reason done, who and the reason (spaces tidied)", r.ok && t.status === "closed" && t.closedReason === "done" && t.closedBy === "andre.rocha@douropartners.pt" && t.closedNote === "Continued by phone" && !!t.closedAt);
  ok("Close: read for the one who closed it", !!t["readBy.andre_rocha"] || !!t.readBy?.andre_rocha);
  ok("Close: nobody on the suppression list, company status untouched", docs("outreachSuppression").length === 0 && !get("searchCompanies/co1").outreachStatus);
  ok("Close: the classification is left alone", t.responseCategory === null);
  ok("Also stop the campaign: the company's running sequence is stopped", r.stoppedCampaigns === 1 && get("outreachEnrolments/e1").status === "stopped" && /closed the conversation/.test(get("outreachEnrolments/e1").stopReason || ""));
  const acts = docs("searchActivities");
  ok("a real conversation gets one line in the company's activities, with the reason", acts.length === 1 && acts[0].companyId === "co1" && acts[0].title === "Conversation closed: Olá" && acts[0].content === "Continued by phone" && acts[0].threadId === "t1");
  r = await call({ action: "closeThread", threadId: "t1" });
  ok("closing it again is refused", !!r.err && r.err.details?.reason === "already_closed");

  seed("on");
  r = await call({ action: "closeThread", threadId: "t1" });
  ok("Close without the box ticked: the campaign keeps running; no reason → null", r.ok && get("outreachEnrolments/e1").status === "active" && get("outreachThreads/t1").closedNote === null);
  seed("on", { isTest: true });
  await call({ action: "closeThread", threadId: "t1" });
  ok("a test conversation leaves no line in the company's activities", docs("searchActivities").length === 0 && get("outreachThreads/t1").status === "closed");

  // ── Reopen by hand ──
  seed("on");
  await call({ action: "closeThread", threadId: "t1", note: "Test" });
  r = await call({ action: "reopenThread", threadId: "t1" });
  t = get("outreachThreads/t1");
  ok("Reopen: back to Replied (they wrote last), close cleared, last close kept, reopened by you", r.status === "replied" && t.status === "replied" && t.closedReason === null && t.closedNote === null
    && t.lastClose?.note === "Test" && t.reopenedBy === "andre.rocha@douropartners.pt" && !!t.reopenedAt);
  seed("on", { lastDirection: "out" });
  await call({ action: "closeThread", threadId: "t1" });
  ok("Reopen: we wrote last after their reply → Waiting", (await call({ action: "reopenThread", threadId: "t1" })).status === "waiting");
  seed("on", { status: "closed", closedReason: "unsubscribed" });
  r = await call({ action: "reopenThread", threadId: "t1" });
  ok("Reopen is refused on an unsubscribed conversation", !!r.err && r.err.details?.reason === "not_reopenable" && get("outreachThreads/t1").status === "closed");
  r = await call({ action: "closeThread", threadId: "nope" });
  ok("an unknown conversation is refused", !!r.err && r.err.details?.reason === "no_thread");
  r = await call({ action: "closeThread", threadId: "t1" }, { auth: { token: { email: "someone@gmail.com" } } });
  ok("someone outside the team can't close", !!r.err);

  // ── A new email reopens a conversation closed with Close ──
  seed("on");
  await call({ action: "closeThread", threadId: "t1", note: "Done" });
  await reply("in_auto", { auto: true });
  ok("an auto-reply keeps it closed", get("outreachThreads/t1").status === "closed" && get("outreachThreads/t1").closedReason === "done");
  await reply("in_real");
  t = get("outreachThreads/t1");
  ok("their reply reopens it: Replied, close cleared, \"their reply\", last close kept", t.status === "replied" && t.closedReason === null && t.reopenedBy === "their reply" && t.lastClose?.note === "Done");

  seed("on");
  await call({ action: "closeThread", threadId: "t1" });
  r = await call({ threadId: "t1", body: "Bom dia,\n\nMais uma nota.", requestId: `reqTC${String(++n).padStart(10, "0")}` });
  t = get("outreachThreads/t1");
  ok("our reply reopens it: Waiting, \"our email\"", !r.err && t.status === "waiting" && t.closedReason === null && t.reopenedBy === "our email");
  if (r.err) console.log("   reply error:", r.err.message);

  seed("on", { status: "closed", closedReason: "unsubscribed" });
  await reply("in_unsub");
  t = get("outreachThreads/t1");
  ok("an unsubscribed conversation: a reply sets Replied as today, its closedReason stays, no reopen fields", t.status === "replied" && t.closedReason === "unsubscribed" && !t.reopenedAt);

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})();
