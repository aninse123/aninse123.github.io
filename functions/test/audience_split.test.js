// Metrics by audience (30 Nov 2026, switch outreach.audienceSplit, André's plan M1-M7). One rule: no Search CRM
// company = people, with a company = companies, test data out. The helper (and its browser copy), the daily
// counters (send, Gmail reply, received), the Monday report and the Claude connector tools; switch Off = as before.
// Synthetic data only.
const X = require("./claude_fixtures");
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
const A = require("../outreach/audience");
const Store = require("../outreach/store");
const { handleReceived } = require("../outreach/inbound.js");
const { buildWeeklyReport, reportText } = require("../outreach/report");
const Feat = require("../features");
const { store, Timestamp } = X.F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const ts = (ms) => Timestamp.fromMillis(ms);
const DAY = 86400000;
const today = () => new Date().toISOString().slice(0, 10);
function setSplit(state, extra = {}) {
  const flags = { ...(store.get("config/features")?.flags || {}), "outreach.audienceSplit": { staging: state, production: state, ...extra } };
  store.set("config/features", { flags });
  Feat._reset();
}

(async () => {
  // ── M1: the rule, and the browser copy gives the same answers ──
  const cases = [{ companyId: "c1" }, { companyId: "" }, { companyId: null }, {}, { companyId: "  " }, { companyId: "c1", isTest: true }, { isTest: true }, null];
  ok("with a company → companies; none (empty, null, spaces, missing) → people", A.audienceOf({ companyId: "c1" }) === "companies"
    && ["", null, "  ", undefined].every((c) => A.audienceOf({ companyId: c }) === "people"));
  ok("daily bucket: test first, then the audience", A.dailyBucket({ companyId: "c1", isTest: true }) === "test" && A.dailyBucket({ companyId: "c1" }) === "companies" && A.dailyBucket({}) === "people");
  ok("keep: tests out unless asked; audience filter", !A.keep({ companyId: "c1", isTest: true }, null) && A.keep({ companyId: "c1", isTest: true }, null, true)
    && A.keep({ companyId: "c1" }, "companies") && !A.keep({ companyId: "c1" }, "people") && A.keep({}, null));
  ok("normAudience accepts companies / people only", A.normAudience("People") === "people" && A.normAudience("all") === null && A.normAudience(undefined) === null);
  const B = await import("../../portal/audience.js");
  ok("portal/audience.js gives the same audience and bucket for every case", cases.every((c) => B.audienceOf(c) === A.audienceOf(c) && B.dailyBucket(c) === A.dailyBucket(c)));
  ok("portal inAudience: all / missing = everything, else the audience", B.inAudience({}, "all") && B.inAudience({ companyId: "x" }, null) && B.inAudience({ companyId: "x" }, "companies") && !B.inAudience({}, "companies"));
  const sp = B.dailySplit({ outreachSent: 5, repliesSent: 2, received: 3, total: 10, byAudience: { companies: 4, people: 1, test: 1 } });
  ok("dailySplit: the part before the counters is 'all emails' (10 portal emails, 6 split → 4 unsplit)", sp.companies === 4 && sp.people === 1 && sp.test === 1 && sp.unsplit === 4 && sp.portal === 10);
  ok("dailySplit: a day before the deploy is all unsplit", B.dailySplit({ outreachSent: 7, received: 1 }).unsplit === 8 && B.dailySplit({}).unsplit === 0);

  // ── M5: the daily counters ──
  store.clear(); setSplit("on");
  await Store.bumpDaily("outreachSent", { audience: "people" });
  await Store.bumpDaily("outreachSent", {});
  let d = store.get(`outreachDaily/${today()}`);
  ok("bumpDaily with an audience adds byAudience, the total counts every email", d.total === 2 && d.outreachSent === 2 && d.byAudience.people === 1 && !d.byAudience.companies);

  const SENDER = "a.rocha@mail.douropartners-team.pt";
  const ADMIN = { auth: { token: { email: X.ANDRE } } };
  const seedSend = (state, testMode = false) => {
    store.clear();
    store.set(`outreachSenders/${SENDER}`, { email: SENDER, displayName: "André Rocha", owner: "andre", status: "active", alias: "a.rocha", dailyCap: 25, signature: "André Rocha" });
    store.set("outreachSettings/global", { testMode, testRecipients: ["andrenorocha@gmail.com"] });
    store.set("searchCompanies/co1", { name: "METALURGICA SILVA, LDA", stage: "universe", owner: "andre", companyEmail: "geral@silva.pt", contacts: [] });
    store.set("outreachThreads/t1", { companyId: "co1", companyName: "METALURGICA SILVA, LDA", contactEmail: "geral@silva.pt", addresses: ["geral@silva.pt"], senderId: SENDER, owner: "andre", subject: "Olá", status: "open", lastDirection: "out", rfcIds: ["<m1@silva.pt>"], isTest: false });
    store.set("outreachThreads/tp", { companyId: null, companyName: null, contactEmail: "investidor@fundo.pt", addresses: ["investidor@fundo.pt"], senderId: SENDER, owner: "andre", subject: "Update", status: "open", lastDirection: "out", rfcIds: ["<p1@fundo.pt>"], isTest: false });
    setSplit(state);
  };
  const reply = async (id, from, inReplyTo) => {
    received[id] = { from, subject: "RE: x", message_id: `<${id}@x.pt>`, text: "Obrigado.", headers: { from, "in-reply-to": inReplyTo } };
    await handleReceived({ email_id: id, from, to: ["a.rocha@x.resend.app"] });
  };

  seedSend("on");
  let r = await fns.outreachSend({ ...ADMIN, data: { companyId: "co1", senderId: SENDER, subject: "Olá", body: "Teste." } }).catch((e) => ({ err: e }));
  d = store.get(`outreachDaily/${today()}`) || {};
  ok("On: an email to a company counts in byAudience.companies", !r.err && d.outreachSent === 1 && d.byAudience?.companies === 1 && d.total === 1);
  await reply("in1", "geral@silva.pt", "<m1@silva.pt>");
  await reply("in2", "investidor@fundo.pt", "<p1@fundo.pt>");
  d = store.get(`outreachDaily/${today()}`);
  ok("On: a reply from the company → companies; from a person with no company → people", d.received === 2 && d.byAudience.companies === 2 && d.byAudience.people === 1 && d.total === 3);

  seedSend("on", true);
  r = await fns.outreachSend({ ...ADMIN, data: { companyId: "co1", senderId: SENDER, to: "andrenorocha@gmail.com", subject: "Olá", body: "Teste." } }).catch((e) => ({ err: e }));
  d = store.get(`outreachDaily/${today()}`) || {};
  ok("On: a test send counts as test, not as companies", !r.err && d.byAudience?.test === 1 && !d.byAudience?.companies);

  seedSend("off");
  r = await fns.outreachSend({ ...ADMIN, data: { companyId: "co1", senderId: SENDER, subject: "Olá", body: "Teste." } }).catch((e) => ({ err: e }));
  await reply("in3", "investidor@fundo.pt", "<p1@fundo.pt>");
  d = store.get(`outreachDaily/${today()}`) || {};
  ok("Off: counters as before, no byAudience", !r.err && d.outreachSent === 1 && d.received === 1 && d.total === 2 && !d.byAudience);

  // ── M3: the Monday report ──
  const from = Date.now() - 7 * DAY, to = Date.now() + DAY, at = ts(Date.now() - 2 * DAY);
  const week = {
    from, to,
    messages: [
      { direction: "out", companyId: "c1", campaignId: "k1", status: "delivered", createdAt: at, senderId: "s" },
      { direction: "out", companyId: "c2", campaignId: "k1", status: "delivered", createdAt: at, senderId: "s" },
      { direction: "out", companyId: null, campaignId: "kp", status: "delivered", createdAt: at, senderId: "s" }, // Investment notice
      { direction: "out", companyId: null, status: "delivered", createdAt: at, senderId: "s" }, // investor update issue
      { direction: "out", companyId: null, status: "delivered", createdAt: at, senderId: "s", isTest: true },
    ],
    threads: [
      { id: "t1", companyId: "c1", repliedAt: at, responseCategory: "interested" },
      { id: "tp", companyId: null, repliedAt: at, responseCategory: "interested" },
      { id: "tq", companyId: null, unsubscribedAt: at },
    ],
    suppressions: [{ at, reason: "unsubscribed", companyId: "c2" }, { at, reason: "unsubscribed", companyId: null }],
    enrolments: [{ companyId: "c1", startedAt: at }, { companyId: null, startedAt: at, campaignId: "kp" }],
    campaigns: new Map([["k1", { name: "2751" }], ["kp", { name: "Investment notice" }]]),
    companyCounts: true,
  };
  const off = buildWeeklyReport(week);
  ok("Off: as before (mixed: 4 sent, 2 replies, 3 unsubscribes, 2 started, no people block)", off.week.sent === 4 && off.week.replies === 2 && off.week.unsubscribes === 3 && off.week.started === 2 && !off.week.people);
  const on = buildWeeklyReport({ ...week, audienceSplit: true });
  ok("On: main figures are companies only (2 sent, 1 reply, 1 positive, 1 unsubscribe, 1 started)", on.week.sent === 2 && on.week.replies === 1 && on.week.byCategory.Interested === 1 && on.week.unsubscribes === 1 && on.week.started === 1);
  ok("On: the campaign list has no people campaign", !on.week.byCampaign["Investment notice"] && on.week.byCampaign["2751"] === 2);
  ok("On: Investors & Network: 2 sent (test left out), 1 reply", on.week.people.sent === 2 && on.week.people.replies === 1);
  const txt = reportText(on, { weekKey: "2026-11-23", toKey: "2026-11-29" });
  ok("text: companies first, then the Investors & Network block, then part 2", /1\. A semana — empresas/.test(txt) && txt.indexOf("Investors & Network") > txt.indexOf("Empresas que começaram") && txt.indexOf("Investors & Network") < txt.indexOf("2. Por dono")
    && /Investors & Network[^\n]*\n\nEmails enviados: 2\nRespostas: 1/.test(txt));
  const none = buildWeeklyReport({ ...week, messages: week.messages.filter((m) => m.companyId), threads: week.threads.filter((t) => t.companyId), audienceSplit: true });
  ok("text: no people emails in the week → no Investors & Network block", !reportText(none, { weekKey: "a", toKey: "b" }).includes("Investors & Network"));
  ok("text Off: the heading as before", /\n1\. A semana\n/.test(reportText(off, { weekKey: "a", toKey: "b" })));

  // ── M4: the Claude connector ──
  X.seed();
  await X.buildIndex();
  const now = Date.now();
  store.set("outreachCampaigns/kp", { name: "Investment notice", status: "completed", audienceType: "people", steps: [], stats: { sent: 40 }, createdAt: ts(now - 30 * DAY) });
  store.set("outreachCampaigns/kt", { name: "Testing", status: "active", audienceType: "companies", isTest: true, steps: [], stats: { sent: 5 }, createdAt: ts(now - 3 * DAY) });
  store.set("outreachMessages/op", { threadId: "tp", companyId: null, campaignId: "kp", direction: "out", status: "delivered", createdAt: ts(now - 5 * DAY) });
  store.set("outreachMessages/ot", { threadId: "tt", companyId: "c1", campaignId: "k1", stepId: "s1", direction: "out", status: "delivered", isTest: true, createdAt: ts(now - 5 * DAY) });
  store.set("outreachThreads/tp", { companyId: null, contactEmail: "inv@fundo.pt", subject: "Notice", status: "replied", campaignId: "kp", repliedAt: ts(now - 4 * DAY), lastMessageAt: ts(now - 4 * DAY), responseCategory: "interested" });
  store.set("outreachEnrolments/k1_test", { campaignId: "k1", companyId: "c9", status: "active", isTest: true });
  store.set("outreachTasks/k1_test_s2", { campaignId: "k1", companyId: "c9", channel: "call", status: "open", isTest: true });

  setSplit("off");
  let lc = await X.tool(X.ANDRE, "list_campaigns", { includeSteps: false, audience: "people" });
  ok("Off: list_campaigns as before (every campaign, the audience filter ignored)", lc.result.total === 4 && !lc.result.totalsByAudience);
  let cr = await X.tool(X.ANDRE, "campaign_results", { campaignId: "k1" });
  ok("Off: campaign_results counts test enrolments as before", cr.result.enrolled === 3 && !cr.result.sentByAudience);
  let ps = await X.tool(X.ANDRE, "pipeline_stats", {});
  ok("Off: pipeline_stats as before (no split)", !ps.result.audienceSplit && ps.result.conversationsReplied === 2);
  let q = await X.tool(X.ANT, "query", { collection: "threads", groupBy: ["audience"] });
  ok("Off: query has no audience field", !!q.result.error && /audience/.test(q.result.error));

  setSplit("on");
  lc = await X.tool(X.ANDRE, "list_campaigns", { includeSteps: false });
  ok("On: list_campaigns leaves the test campaign out, totals by audience", lc.result.total === 3 && lc.result.totalsByAudience.companies.campaigns === 2 && lc.result.totalsByAudience.people.campaigns === 1 && lc.result.totalsByAudience.people.sent === 40 && lc.result.rows.every((x) => x.audience));
  ok("On: audience people → only the people campaign", (await X.tool(X.ANDRE, "list_campaigns", { includeSteps: false, audience: "people" })).result.rows.map((x) => x.name).join() === "Investment notice");
  ok("On: includeTest brings the test campaign back", (await X.tool(X.ANDRE, "list_campaigns", { includeSteps: false, includeTest: true })).result.total === 4);
  cr = await X.tool(X.ANDRE, "campaign_results", { campaignId: "k1" });
  ok("On: campaign_results leaves test enrolments and tasks out, says the audience type", cr.result.enrolled === 2 && cr.result.campaign.audienceType === "companies" && cr.result.rows.reduce((n, x) => n + x.tasksOpen, 0) === 1 && cr.result.sentByAudience.companies === 1);
  ps = await X.tool(X.ANDRE, "pipeline_stats", {});
  ok("On: pipeline_stats splits campaign emails sent and replies (test out)", ps.result.audienceSplit.campaignEmailsSent.companies === 1 && ps.result.audienceSplit.campaignEmailsSent.people === 1
    && ps.result.audienceSplit.conversationsReplied.companies === 1 && ps.result.audienceSplit.conversationsReplied.people === 1 && ps.result.conversationsReplied === 2);
  ps = await X.tool(X.ANDRE, "pipeline_stats", { audience: "companies" });
  ok("On: pipeline_stats audience companies narrows the replies", ps.result.conversationsReplied === 1 && ps.result.audience === "companies");
  q = await X.tool(X.ANT, "query", { collection: "threads", groupBy: ["audience"] });
  ok("On: query groups threads by audience", !q.result.error && q.result.rows.find((x) => x.audience === "companies")?.count === 1 && q.result.rows.find((x) => x.audience === "people")?.count === 1);
  q = await X.tool(X.ANT, "query", { collection: "messages", where: [["audience", "==", "people"]], select: ["campaignId"] });
  ok("On: query filters messages by audience", q.result.total === 1 && q.result.rows[0].campaignId === "kp");
  q = await X.tool(X.ANT, "query", { collection: "enrolments", where: [["audience", "==", "companies"], ["isTest", "!=", true]] });
  ok("On: query enrolments by audience, tests filtered", q.result.total === 4);

  setSplit("test");
  ok("Test: the admin sees the split", !!(await X.tool(X.ANDRE, "list_campaigns", { includeSteps: false })).result.totalsByAudience);
  ok("Test: a partner who is not a tester gets the old answer", !(await X.tool(X.ANT, "list_campaigns", { includeSteps: false })).result.totalsByAudience);
  setSplit("test", { testers: [X.ANT] });
  ok("Test: a named tester sees the split", !!(await X.tool(X.ANT, "list_campaigns", { includeSteps: false })).result.totalsByAudience);

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
