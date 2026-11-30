// Every portal/*.js module must parse (30 Nov 2026: an apostrophe inside a single-quoted catalog description broke
// portal/features.js and with it every portal page; npm test did not see it). Each file is checked as an ES module.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const dir = path.join(__dirname, "..", "..", "portal");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portal-syntax-"));
let fail = 0, n = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
  const copy = path.join(tmp, f.replace(/\.js$/, ".mjs"));
  fs.copyFileSync(path.join(dir, f), copy);
  const r = spawnSync(process.execPath, ["--check", copy], { encoding: "utf8" });
  n++;
  if (r.status !== 0) { fail++; console.log(`FAIL  portal/${f} does not parse:\n${(r.stderr || "").split("\n").slice(0, 5).join("\n")}`); }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `\n${fail} of ${n} portal modules FAILED to parse` : `PASS  all ${n} portal/*.js modules parse\n\nALL PASSED`);
process.exit(fail ? 1 : 0);
