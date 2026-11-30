// Lists in received emails (30 Nov 2026, switch outreach.inboundListFix, André): Outlook's own text version of a list puts each
// number on a line by itself ("  1.\nApresentação: de acordo"). On: the marker line is joined with the next one, in the stored text
// (Inbox) and so in the quote of our replies. Off: the text as received. Synthetic data only.
const F = require("./fake_firebase.js");
const received = {};
global.fetch = async (url) => {
  const u = String(url);
  const resp = (obj) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(obj) });
  let m;
  if ((m = u.match(/\/emails\/receiving\/([^/?]+)\/attachments/))) return resp({ object: "list", data: [] });
  if ((m = u.match(/\/emails\/receiving\/([^/?]+)$/))) return resp(received[m[1]]);
  return resp({});
};
require("../index.js");
const Feat = require("../features");
const { joinListMarkers } = require("../outreach/util.js");
const { handleReceived } = require("../outreach/inbound.js");
const { store } = F;

let fail = 0;
const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };

const OUTLOOK = "Bom dia André,\nSobre os pontos:\n\n  1.\nApresentação: de acordo\n  2.\nSituação da empresa: envio os números\n  3.\nPróximos passos: pode ser no dia 1\n\nCumprimentos,";
(async () => {
  ok("Outlook numbered list: each number joined with its text", joinListMarkers(OUTLOOK).includes("  1. Apresentação: de acordo\n  2. Situação da empresa: envio os números\n  3. Próximos passos: pode ser no dia 1\n\nCumprimentos,"));
  ok("letters, bullets and dashes too", joinListMarkers("a)\nUm\n•\nDois\n-\nTrês") === "a) Um\n• Dois\n- Três");
  ok("Windows line ends (\\r\\n) work", joinListMarkers("1.\r\nUm\r\n2.\r\nDois") === "1. Um\r\n2. Dois");
  ok("a marker with nothing after it stays as it is", joinListMarkers("Total:\n3.\n\nFim") === "Total:\n3.\n\nFim" && joinListMarkers("1.") === "1.");
  ok("a line with a number and text is untouched; so is a signature separator", joinListMarkers("1. Já certo\nOutra") === "1. Já certo\nOutra" && joinListMarkers("--\nAndré") === "--\nAndré");
  ok("quoted lines (> 1.) are left alone", joinListMarkers("> 1.\n> Um") === "> 1.\n> Um");

  const run = async (state, id) => {
    store.clear();
    store.set("outreachSenders/a.rocha@mail.douropartners-team.pt", { email: "a.rocha@mail.douropartners-team.pt", displayName: "André Rocha", owner: "andre", status: "active", alias: "a.rocha" });
    store.set("outreachSettings/global", { testMode: false });
    if (state) store.set("config/features", { flags: { "outreach.inboundListFix": { staging: "on", production: state } } });
    Feat._reset();
    received[id] = { from: "teste@hotmail.com", subject: "RE: Olá", message_id: `<${id}@outlook.com>`, text: OUTLOOK, html: "<ol><li><div>Apresentação: de acordo</div></li></ol>", headers: { from: "Teste <teste@hotmail.com>" } };
    await handleReceived({ email_id: id, from: "teste@hotmail.com", to: ["a.rocha@x.resend.app"] });
    return [...store.entries()].filter(([k]) => k.startsWith("outreachMessages/")).map(([, v]) => v).find((m) => m.resendId === id);
  };
  let msg = await run("on", "in_on");
  ok("On: the received email is saved with the list joined", !!msg && /  1\. Apresentação: de acordo\n  2\. Situação/.test(msg.text));
  msg = await run(null, "in_off");
  ok("switch not set (off): the text as received", !!msg && msg.text.includes("  1.\nApresentação"));

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})();
