// Per-email format and signature (30 Nov 2026, switches outreach.formatChoice and outreach.signaturePick, André).
// Investor CRM / Network (outreachPeopleSend): Plain text = text only, no logo; Formatted = the HTML of before plus a
// text version. Compose / Inbox reply (outreachSend): format "text" | "html" wins over outreach.plainText; "No signature"
// drops the address signature. A writer's draft keeps both choices when approved. Switches Off: exactly as before.
const F = require("./fake_firebase.js");
const dns = require("dns").promises;
dns.resolveMx = async (d) => [{ exchange: "mx." + d, priority: 10 }];
const sends = [], batches = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  let out = { id: "rs_" + (sends.length + 1) };
  if (u.endsWith("/emails/batch")) { const emails = JSON.parse(opts.body); batches.push(emails); out = { data: emails.map((_, i) => ({ id: `rb_${batches.length}_${i}` })) }; }
  else if (u.endsWith("/emails") && opts.method === "POST") sends.push(JSON.parse(opts.body));
  const hdrs = new Map([["x-resend-daily-quota", "5"], ["x-resend-monthly-quota", "50"]]);
  return { ok: true, status: 200, headers: { get: (h) => hdrs.get(h.toLowerCase()) ?? null }, text: async () => JSON.stringify(out) };
};

const fns = require("../index.js");
const Feat = require("../features");
const { store } = F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
const ADMIN = { auth: { token: { email: "andre.rocha@douropartners.pt" } } };
const SENDER = "an.rocha@mail.douropartners-team.pt";
let n = 0;
const rid = () => `reqFMT${String(++n).padStart(8, "0")}`;
const last = () => sends[sends.length - 1];
const lastBatch = () => batches[batches.length - 1];

function seed({ format = null, signature = null, plain = null } = {}) {
  store.clear();
  store.set(`outreachSenders/${SENDER}`, { email: SENDER, displayName: "André Rocha", owner: "andre", status: "active", dailyCap: 25, signature: "André Rocha\nDouro Partners", signatures: [{ name: "Curta", text: "André" }] });
  store.set("outreachSettings/global", { testMode: false });
  store.set("outreachCompliance/default", { legalEntityLine: "Douro Partners, Lda · NIPC 500000000", footerText: "Para deixar de receber: {{unsubscribeUrl}}" });
  store.set("searchCompanies/co1", { name: "METALURGICA SILVA, LDA", stage: "universe", owner: "andre", companyEmail: "geral@silva.pt", contacts: [] });
  // Unit tests run as the staging site, where a new release switch defaults to On: Off is set explicitly.
  const flags = { "outreach.formatChoice": { staging: format || "off", production: format || "off" }, "outreach.signaturePick": { staging: signature || "off", production: signature || "off" } };
  if (plain) flags["outreach.plainText"] = { staging: "on", production: plain };
  store.set("config/features", { flags });
  Feat._reset();
}
const call = async (fn, data, who = ADMIN) => { try { return await fn({ ...who, data }); } catch (e) { return { err: e }; } };
const compose = (extra = {}) => call(fns.outreachSend, { companyId: "co1", senderId: SENDER, subject: "Olá", body: "Bom dia,\n\nTexto.", requestId: rid(), ...extra });
const people = (extra = {}) => call(fns.outreachPeopleSend, { recipients: [{ email: "rui@firma.pt", name: "Rui" }], subject: "Olá", message: "Bom dia,\n\nTexto.", from: "andre", kind: "outreach", ...extra });
const notice = (extra = {}) => call(fns.outreachPeopleSend, { recipients: [{ email: "ana@alfa.pt", name: "Fundo Alfa" }], subject: "Novo documento", message: "Linha 1", docName: "Relatório Q3", docCategory: "Report", ...extra });
const logs = () => [...store.entries()].filter(([p]) => p.startsWith("outreachPeopleSends/")).map(([, d]) => d);

(async () => {
  // ── Switch Off: exactly as before ──
  seed();
  await people({ format: "text", footer: true });
  ok("Off: Investor CRM / Network email is HTML only, the format field is ignored", !!lastBatch()[0].html && !("text" in lastBatch()[0]) && !("format" in logs()[0]));
  await compose({ format: "html" });
  ok("Off: Compose ignores format (no Plain-text switch → text + HTML copy)", !!last().text && !!last().html);
  seed({ plain: "on" });
  await compose({ format: "html" });
  ok("Off: Compose ignores format (Plain-text On → text only)", !("html" in last()));
  await compose({ noSignature: true });
  ok("Off: noSignature ignored, the address signature is added", /André Rocha\nDouro Partners/.test(last().text));

  // ── Investor CRM / Network with the switch On ──
  seed({ format: "on" });
  await people({ format: "text", footer: true, docName: "Teaser", docCategory: "Teaser", docUrl: "https://x.pt/t.pdf" });
  const pt = lastBatch()[0];
  ok("Plain text: only text goes to Resend (no html key)", !!pt.text && !("html" in pt));
  ok("Plain text: message, then the document lines with its link", /^Bom dia,\n\nTexto\.\n\nTeaser: Teaser\nhttps:\/\/x\.pt\/t\.pdf/.test(pt.text));
  ok("Plain text: footer = -- and the entity line, never the removal link", /--\nDouro Partners, Lda · NIPC 500000000/.test(pt.text) && !/deixar de receber/.test(pt.text));
  ok("Plain text: no brand lines (names, site) — the sender signs in the message", !/António Carvalho/.test(pt.text));
  ok("Plain text: logged with format text", logs().some((l) => l.format === "text"));
  await people({ format: "html" });
  const fh = lastBatch()[0];
  ok("Formatted: the same HTML as before plus a text version", /<html/.test(fh.html) && /Bom dia,<br>/.test(fh.html) && /^Bom dia,/.test(fh.text));
  ok("Formatted: the text version carries the names line like the HTML footer", /--\n.*·/.test(fh.text));
  await people({});
  ok("On, no format sent (old page): Formatted with its text version", !!lastBatch()[0].html && !!lastBatch()[0].text);
  await people({ format: "text", combined: true, recipients: [{ email: "a@firma.pt" }, { email: "b@firma.pt" }] });
  ok("Email all (combined): one email, text only", lastBatch().length === 1 && !("html" in lastBatch()[0]) && lastBatch()[0].to.length === 2);
  await notice();
  const nt = lastBatch()[0];
  ok("Admin notice (noreply): HTML as before plus a text version with greeting, document and portal link", /View in Investor Portal/.test(nt.html) && /^Dear Fundo Alfa team,/.test(nt.text) && /Report: Relatório Q3/.test(nt.text) && /View in Investor Portal: /.test(nt.text));

  // ── Compose / Inbox reply with the switch On ──
  seed({ format: "on", plain: "on" });
  await compose({ format: "html" });
  ok("Compose Formatted wins over Plain-text On: text + HTML copy", !!last().text && !!last().html);
  ok("the message record keeps the format", [...store.entries()].some(([p, d]) => p.startsWith("outreachMessages/") && d.format === "html" && d.status === "sent"));
  seed({ format: "on" });
  await compose({ format: "text" });
  ok("Compose Plain text with Plain-text Off: no HTML copy", !("html" in last()) && /Bom dia,/.test(last().text));
  await compose({});
  ok("Compose without format (old page): the Plain-text switch decides (Off → HTML copy)", !!last().html);
  const tid = [...store.entries()].find(([p, d]) => p.startsWith("outreachThreads/") && d.companyId === "co1")[0].split("/")[1];
  await call(fns.outreachSend, { threadId: tid, body: "Obrigado.", format: "text", requestId: rid() });
  ok("Inbox reply Plain text: no HTML copy, still quoted and signed", !("html" in last()) && /^Obrigado\./.test(last().text) && /André Rocha/.test(last().text));

  // ── Signature choice ──
  seed({ signature: "on" });
  await compose({ noSignature: true });
  ok("No signature: nothing added under the message", !/Douro Partners/.test(last().text) && !/\nAndré\n/.test(last().text));
  await compose({ signatureName: "Curta" });
  ok("another signature still works", /\n\nAndré\n/.test(last().text) && !/Douro Partners/.test(last().text));
  const replyTid = [...store.entries()].find(([p]) => p.startsWith("outreachThreads/"))[0].split("/")[1];
  await call(fns.outreachSend, { threadId: replyTid, body: "Obrigado.\n\nAndré", noSignature: true, requestId: rid() });
  ok("reply signed by hand + No signature: signed once (only the hand signature above the quote)", last().text.split("\nEm ")[0].trim() === "Obrigado.\n\nAndré" && /escreveu:/.test(last().text));

  // ── A writer's draft keeps the choices ──
  seed({ format: "on", signature: "on", plain: "on" });
  const d = await compose({ format: "html", noSignature: true, asDraft: true });
  ok("draft saved for approval with the choices in its request", d.draft === true && store.get(`outreachMessages/${d.messageId}`)?.request?.format === "html" && store.get(`outreachMessages/${d.messageId}`)?.request?.noSignature === true);
  const before = sends.length;
  await call(fns.outreachSend, { action: "approveDraft", messageId: d.messageId });
  ok("approved: goes out Formatted (HTML copy) despite Plain-text On, and with no signature", sends.length === before + 1 && !!last().html && !/Douro Partners/.test(last().text));
  seed({ format: "on", plain: "on" });
  const d2 = await compose({ format: "html", asDraft: true });
  store.set("config/features", { flags: { "outreach.plainText": { staging: "on", production: "on" }, "outreach.formatChoice": { staging: "off", production: "off" } } }); Feat._reset();
  await call(fns.outreachSend, { action: "approveDraft", messageId: d2.messageId });
  ok("approved after the switch went Off: back to the Plain-text rule (text only)", !("html" in last()));

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})();
