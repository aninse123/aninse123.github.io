// Metrics by audience (30 Nov 2026, switch outreach.audienceSplit, André's rule M1): an email,
// conversation or enrolment counts as "people" when it has no Search CRM company (companyId
// empty): lists, people campaigns, investor-update issues, one-to-one emails. With a company it
// counts as "companies". Test data stays out as before ("Include test emails").
// Same rule on the server: functions/outreach/audience.js (parity test in audience_split.test.js).

export const AUDIENCES = ['companies', 'people'];
export const hasCompany = (x) => !!String((x && x.companyId) || '').trim();
export function audienceOf(x) { return hasCompany(x) ? 'companies' : 'people'; }
export function dailyBucket(x) { return x && x.isTest ? 'test' : audienceOf(x); }
// Metrics choice: 'companies' | 'people' | 'all'.
export function inAudience(x, choice) { return !choice || choice === 'all' || audienceOf(x) === choice; }

// One UTC day of outreachDaily → the portal emails by audience. Days before the counters
// existed (or the part of the deploy day before them) are "unsplit": one colour, "all emails".
export function dailySplit(d) {
  const portal = (d?.outreachSent || 0) + (d?.repliesSent || 0) + (d?.received || 0);
  const b = d?.byAudience || {};
  const companies = b.companies || 0, people = b.people || 0, test = b.test || 0;
  return { companies, people, test, unsplit: Math.max(0, portal - companies - people - test), portal };
}
