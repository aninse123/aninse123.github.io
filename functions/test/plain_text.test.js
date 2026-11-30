// Plain-text emails (30 Nov 2026, switch outreach.plainText, André): Outlook / Hotmail put our 1:1 emails in spam; the audits asked
// for plain text only. On: no HTML copy goes to Resend; attachments are unchanged. Off: text + the simple HTML copy, as before.
// Test: only test sends. No List-Unsubscribe header in any case (same day).
const F = require("./fake_firebase.js");
const dns = require("dns").promises;
dns.resolveMx = async (d) => [{ exchange: "mx." + d, priority: 10 }];
const sends = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith("/emails") && opts.method === "POST") sends.push(JSON.parse(opts.body));
  const hdrs = new Map([["x-resend-daily-quota", "5"], ["x-resend-monthly-quota", "50"]]);
  return { ok: true, status: 200, headers: { get: (h) => hdrs.get(h.toLowerCase()) ?? null }, text: async () => JSON.stringify({ id: "rs_" + sends.length }) };
};

const fns = require("../index.js");
const Feat = require("../features");
const { store } = F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const ADMIN = { auth: { token: { email: "andre.rocha@douropartners.pt" } } };
const SENDER = "an.rocha@mail.douropartners-team.pt";
let n = 0;
const rid = () => `reqPLAIN${String(++n).padStart(8, "0")}`;
const last = () => sends[sends.length - 1];

function seed(state) {
  store.clear();
  store.set(`outreachSenders/${SENDER}`, { email: SENDER, displayName: "André Rocha", owner: "andre", status: "active", dailyCap: 25, signature: "André" });
  store.set("outreachSettings/global", { testMode: false });
  store.set("searchCompanies/co1", { name: "METALURGICA SILVA, LDA", stage: "universe", owner: "andre", companyEmail: "geral@silva.pt", contacts: [] });
  if (state) store.set("config/features", { flags: { "outreach.plainText": { staging: "on", production: state } } });
  Feat._reset();
}
const send = async () => { try { return await fns.outreachSend({ ...ADMIN, data: { companyId: "co1", senderId: SENDER, subject: "Olá", body: "Bom dia,\n\nTexto.", requestId: rid() } }); } catch (e) { return { err: e }; } };

(async () => {
  seed(null);
  await send();
  ok("switch not set (off): text and the HTML copy, as before", !!last().text && !!last().html);
  ok("no List-Unsubscribe header in any case", !("List-Unsubscribe" in (last().headers || {})) && !("List-Unsubscribe-Post" in (last().headers || {})));

  seed("on");
  await send();
  ok("On: only the text goes to Resend (no html key)", !!last().text && !("html" in last()) && /Bom dia,/.test(last().text));
  ok("On: the email still arrives with its subject and sender", last().subject === "Olá" && /an\.rocha@/.test(last().from));

  seed("test");
  await send();
  ok("Test: a real (non-test) send keeps the HTML copy", !!last().html);

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})();
