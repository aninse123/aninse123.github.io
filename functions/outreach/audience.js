// Metrics by audience (30 Nov 2026, switch outreach.audienceSplit, André's rule M1): one rule
// used everywhere. An email, conversation or enrolment counts as "people" when it has no Search
// CRM company (companyId empty): lists, people campaigns, investor-update issues, one-to-one
// emails to someone with no company. With a company it counts as "companies". Test data
// (isTest) is always left out of both, as before; the daily counters keep it as "test".
// Same rule in the browser: portal/audience.js (parity test in audience_split.test.js).

const Feat = require("../features");

const KEY = "outreach.audienceSplit";
const AUDIENCES = ["companies", "people"];

const hasCompany = (x) => !!String((x && x.companyId) || "").trim();
// "companies" | "people" — test or not (callers leave test data out as before).
function audienceOf(x) { return hasCompany(x) ? "companies" : "people"; }
// For the daily counters: "test" first, then the audience.
function dailyBucket(x) { return x && x.isTest ? "test" : audienceOf(x); }
// `audience` from a tool argument: "companies" | "people" | null (both).
function normAudience(v) { const s = String(v || "").toLowerCase(); return AUDIENCES.includes(s) ? s : null; }
// Keep x for this audience (null = every audience); test data out unless includeTest.
function keep(x, audience, includeTest = false) {
  if (!x) return false;
  if (x.isTest && !includeTest) return false;
  return !audience || audienceOf(x) === audience;
}

// Background work (send, webhook, inbound, the Monday report) follows the production setting.
async function jobOn() { return (await Feat.jobState(KEY)) !== "off"; }
// The Claude connector (its calls carry no portal origin): the production setting; Test = admins and the switch's testers.
async function onForPerson(who) {
  const flags = await Feat.getFlags();
  const st = Feat.stateOf(flags, KEY, "production");
  if (st === "on") return true;
  if (st !== "test" || !who) return false;
  const testers = (flags?.[KEY]?.testers || []).map((e) => String(e).toLowerCase());
  return !!who.isAdmin || testers.includes(String(who.email || "").toLowerCase());
}

module.exports = { KEY, AUDIENCES, hasCompany, audienceOf, dailyBucket, normAudience, keep, jobOn, onForPerson };
