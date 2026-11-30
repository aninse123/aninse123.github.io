// List buttons in message boxes (30 Nov 2026, switch outreach.listButtons, André): • / 1. / a) lists written as
// plain characters, numbered in order; again removes or renumbers; Enter continues the list and renumbers below.
(async () => {
  const L = await import("../../portal/text-lists.js");
  let fail = 0;
  const ok = (label, cond) => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}`); };
  const all = (t) => L.toggleList(t, 0, t.length, "number");

  let t = "Faturação\nMargem EBITDA\nEquipa";
  let r = all(t);
  ok("1. numbers the selected lines in order", r.text === "1. Faturação\n2. Margem EBITDA\n3. Equipa");
  ok("…and the same click again removes the markers", all(r.text).text === t);
  ok("a) letters them in order", L.toggleList(t, 0, t.length, "letter").text === "a) Faturação\nb) Margem EBITDA\nc) Equipa");
  ok("• bullets them; again removes", L.toggleList(t, 0, t.length, "bullet").text === "• Faturação\n• Margem EBITDA\n• Equipa"
    && L.toggleList("• A\n• B", 0, 7, "bullet").text === "A\nB");
  ok("a list out of order (a line added in the middle) is renumbered, not removed", all("1. A\n2. B\nnova\n3. C").text === "1. A\n2. B\n3. nova\n4. C");
  ok("blank lines get no marker and do not count", all("A\n\nB").text === "1. A\n\n2. B");
  ok("a bulleted list turns into a numbered one", all("• A\n• B").text === "1. A\n2. B");
  ok("only the lines touched by the selection change", L.toggleList("Olá,\nA\nB\nObrigado", 6, 8, "number").text === "Olá,\n1. A\n2. B\nObrigado");
  ok("a caret on an empty line puts the first marker", L.toggleList("Olá\n\nFim", 4, 4, "letter").text === "Olá\na) \nFim");
  ok("numbers like 1.5 milhões are not taken for a marker", L.parseLine("1.5 milhões") === null && L.parseLine("2. Margem").n === 2);
  ok("after z comes aa", L.marker("letter", 27) === "aa) ");

  t = "1. A\n2. B";
  r = L.enterInList(t, 4);
  ok("Enter after an item starts the next number and renumbers the ones below", r.text === "1. A\n2. \n3. B" && r.caret === 8);
  r = L.enterInList("a) A", 4);
  ok("Enter on a lettered item gives the next letter", r.text === "a) A\nb) " && r.caret === 8);
  r = L.enterInList("• A", 3);
  ok("Enter on a bullet gives another bullet", r.text === "• A\n• ");
  r = L.enterInList("1. A\n2. ", 8);
  ok("Enter on an empty item ends the list", r.text === "1. A\n" && r.caret === 5);
  ok("Enter on a normal line does nothing special", L.enterInList("Bom dia,", 8) === null);
  r = L.enterInList("1. Faturação", 6);
  ok("Enter in the middle of an item splits it into the next item", r.text === "1. Fat\n2. uração");

  console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
  process.exit(fail ? 1 : 0);
})();
