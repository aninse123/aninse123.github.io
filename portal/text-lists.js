// Lists in plain-text boxes (30 Nov 2026, switch outreach.listButtons, André): three buttons over the
// message boxes (• List, 1. List, a) List). They only write characters into the text, so the email is the
// same as one typed by hand and works with Plain-text emails On or Off.
// - A button turns the selected lines into a list, numbered in order (1. 2. 3. / a) b) c)); blank lines get no marker.
// - Clicking again on a list of that kind that is already in order removes the markers; one out of order is renumbered.
// - Enter on a list line starts the next item (• / next number / next letter) and renumbers the items below;
//   Enter on an empty item ends the list.

const MARK_RE = /^([ \t]*)(?:(•)|(\d{1,3})\.|([a-z]{1,2})\))[ \t]+/;

const letterOf = (n) => { // 1 → a … 26 → z, 27 → aa
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(97 + ((k - 1) % 26)) + s;
  return s;
};
const numOfLetter = (s) => [...s].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 96), 0);
export const marker = (kind, n) => (kind === 'bullet' ? '• ' : kind === 'number' ? `${n}. ` : `${letterOf(n)}) `);

// What list marker a line has: { kind, n, indent, len } or null.
export function parseLine(line) {
  const m = MARK_RE.exec(line);
  if (!m) return null;
  const kind = m[2] ? 'bullet' : m[3] ? 'number' : 'letter';
  return { kind, n: kind === 'number' ? Number(m[3]) : kind === 'letter' ? numOfLetter(m[4]) : 0, indent: m[1], len: m[0].length };
}

// The lines touched by a selection: from the start of the first line to the end of the last.
function lineRange(text, a, b) {
  const start = text.lastIndexOf('\n', a - 1) + 1;
  const endFrom = b > a && text[b - 1] === '\n' ? b - 1 : b; // a selection ending right after a line break leaves that next line out
  let end = text.indexOf('\n', endFrom);
  if (end < 0) end = text.length;
  return { start, end: Math.max(end, start) };
}

// A button: returns { text, selStart, selEnd } with the selected lines as a list of `kind`, or without markers.
export function toggleList(text, selStart, selEnd, kind) {
  const { start, end } = lineRange(text, selStart, selEnd);
  const lines = text.slice(start, end).split('\n');
  const filled = lines.filter((l) => l.trim());
  if (!filled.length) { // an empty line: just put the first marker
    const ins = marker(kind, 1);
    return { text: text.slice(0, start) + ins + text.slice(start), selStart: start + ins.length, selEnd: start + ins.length };
  }
  const parsed = filled.map(parseLine);
  const inOrder = parsed.every((p, i) => p && p.kind === kind && (kind === 'bullet' || p.n === i + 1));
  let n = 0;
  const out = lines.map((l) => {
    if (!l.trim()) return l;
    const p = parseLine(l);
    const indent = p ? p.indent : (/^[ \t]*/.exec(l)[0]);
    const rest = p ? l.slice(p.len) : l.slice(indent.length);
    return inOrder ? indent + rest : indent + marker(kind, ++n) + rest;
  }).join('\n');
  return { text: text.slice(0, start) + out + text.slice(end), selStart: start, selEnd: start + out.length };
}

// Renumber the items of `kind` that follow line index `from` (stops at the first line that is not one).
function renumberFrom(lines, from, kind, indent, next) {
  for (let i = from; i < lines.length; i++) {
    const p = parseLine(lines[i]);
    if (!p || p.kind !== kind || p.indent !== indent) break;
    lines[i] = indent + marker(kind, next++) + lines[i].slice(p.len);
  }
}

// Enter: returns { text, caret } when the caret's line is a list item, else null (a normal line break).
export function enterInList(text, caret) {
  const start = text.lastIndexOf('\n', caret - 1) + 1;
  let end = text.indexOf('\n', caret);
  if (end < 0) end = text.length;
  const line = text.slice(start, end);
  const p = parseLine(line);
  if (!p || caret < start + p.len) return null; // not a list line, or the caret is inside the marker
  const before = text.slice(0, start), after = text.slice(end); // `after` starts with '\n' or is empty
  if (!line.slice(p.len).trim()) { // empty item: end the list (the line keeps only its indent)
    return { text: before + p.indent + after, caret: start + p.indent.length };
  }
  const head = line.slice(0, caret - start), tail = line.slice(caret - start);
  const mk = p.indent + marker(p.kind, p.n + 1);
  const below = after.split('\n'); // below[0] is '' (the rest of this line is already in `tail`)
  if (p.kind !== 'bullet') renumberFrom(below, 1, p.kind, p.indent, p.n + 2);
  const newText = before + head + '\n' + mk + tail + below.join('\n');
  return { text: newText, caret: start + head.length + 1 + mk.length };
}

// ---- in the page ----
const BAR_HTML = `<div class="listbar" data-feature="outreach.listButtons" role="toolbar" aria-label="Lists">
  <button type="button" data-list="bullet" title="Bulleted list (• on each selected line; again to remove)">• List</button>
  <button type="button" data-list="number" title="Numbered list (1. 2. 3.; again to remove or renumber)">1. List</button>
  <button type="button" data-list="letter" title="Lettered list (a) b) c); again to remove or renumber)">a) List</button>
</div>`;
const BAR_CSS = `.listbar { display: flex; gap: 5px; margin: 6px 0 4px; }
.listbar button { background: #EEF3F8; border: none; border-radius: 5px; padding: 2px 8px; font: 500 0.72rem Inter, sans-serif; color: var(--primary-dark, #1F3A5F); cursor: pointer; }
.listbar button:hover { background: #E0E9F2; }`;

// Replace the textarea's text keeping Undo (Ctrl+Z) working: only the changed part is typed in.
function applyEdit(ta, newText, selStart, selEnd) {
  const old = ta.value;
  let a = 0;
  while (a < old.length && a < newText.length && old[a] === newText[a]) a++;
  let b = 0;
  while (b < old.length - a && b < newText.length - a && old[old.length - 1 - b] === newText[newText.length - 1 - b]) b++;
  const ins = newText.slice(a, newText.length - b);
  ta.focus();
  ta.setSelectionRange(a, old.length - b);
  let done = false;
  try { done = document.execCommand(ins ? 'insertText' : 'delete', false, ins); } catch { done = false; }
  if (!done || ta.value !== newText) {
    ta.value = newText;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta.setSelectionRange(selStart, selEnd);
}

// `selector`: the message boxes that get the buttons; `enabled()`: the switch.
export function installListBars(selector, enabled) {
  if (typeof document === 'undefined' || document.documentElement.dataset.listbars) return;
  document.documentElement.dataset.listbars = '1';
  document.head.insertAdjacentHTML('beforeend', `<style>${BAR_CSS}</style>`);
  const addBars = (root) => {
    const tas = [...(root.matches?.(selector) ? [root] : []), ...(root.querySelectorAll?.(selector) || [])];
    for (const ta of tas) {
      if (ta.previousElementSibling?.classList?.contains('listbar')) continue;
      ta.insertAdjacentHTML('beforebegin', BAR_HTML);
    }
  };
  addBars(document.body);
  new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach((n) => { if (n.nodeType === 1) addBars(n); }); })
    .observe(document.body, { childList: true, subtree: true });
  // keep the selection in the box while clicking a button
  document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.listbar button')) e.preventDefault(); });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.listbar button[data-list]');
    if (!btn || !enabled()) return;
    const ta = btn.closest('.listbar').nextElementSibling;
    if (!ta || ta.tagName !== 'TEXTAREA' || ta.disabled || ta.readOnly) return;
    const r = toggleList(ta.value, ta.selectionStart, ta.selectionEnd, btn.dataset.list);
    applyEdit(ta, r.text, r.selStart, r.selEnd);
  });
  document.addEventListener('keydown', (e) => {
    const ta = e.target;
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (ta?.tagName !== 'TEXTAREA' || !ta.matches(selector) || ta.selectionStart !== ta.selectionEnd || !enabled()) return;
    const r = enterInList(ta.value, ta.selectionStart);
    if (!r) return;
    e.preventDefault();
    applyEdit(ta, r.text, r.caret, r.caret);
  });
}
