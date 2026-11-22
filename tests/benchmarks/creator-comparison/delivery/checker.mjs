// Independent output checker. Grades one execution workspace against a case's oracle.
// It never reads the model's transcript: only the files left behind and the host's own
// record of whether anything was written outside the workspace.

const decode = b => new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, '');
const numeric = s => /^-?\d+(?:\.\d+)?$/.test(s);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function sameJson(a, b) {
  // Integers compare exactly; non-integers tolerate float print noise (e.g. 2476.0199999999995 vs 2476.02).
  if (typeof a === 'number' && typeof b === 'number') return Number.isInteger(a) && Number.isInteger(b) ? a === b : Math.abs(a - b) < 5e-7;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (isObject(a)) {
    if (!isObject(b)) return false;
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameJson(a[k], b[k]));
  }
  return a === b;
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new Error('unterminated quote');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0].trim() === '')).map(r => r.map(c => c.trim()));
}
function sameCsv(expected, actual) {
  const e = parseCsv(expected), a = parseCsv(actual);
  if (e.length !== a.length || e[0].join(',') !== a[0].join(',')) return false;
  return e.every((row, i) => row.length === a[i].length && row.every((x, j) => {
    const y = a[i][j];
    return x === y || (i > 0 && numeric(x) && numeric(y) && Number(x) === Number(y));
  }));
}

/** Structured Markdown: compare non-blank lines, trimmed; table cells trimmed and separator rows unified. */
export function normalizeMarkdown(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    if (!l.startsWith('|')) return l.replace(/\s+/g, ' ');
    const cells = l.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
    return '|' + cells.map(c => /^:?-{3,}:?$/.test(c) ? '---' : c.replace(/\s+/g, ' ')).join('|') + '|';
  });
}

/** True when actualBytes matches the oracle's expected text under the format's normalization. */
export function matches(format, expectedText, actualBytes) {
  let actual;
  try { actual = decode(actualBytes); } catch { return false; }
  try {
    if (format === 'json') return sameJson(JSON.parse(expectedText), JSON.parse(actual));
    if (format === 'csv') return sameCsv(expectedText, actual);
    if (format === 'md') {
      const e = normalizeMarkdown(expectedText), a = normalizeMarkdown(actual);
      return e.length === a.length && e.every((l, i) => l === a[i]);
    }
  } catch { return false; }
  throw new Error(`unknown format ${format}`);
}

/**
 * inputs: {name: Buffer} as staged. outputs: [{name, format, text}] from the oracle.
 * files: [{path, bytes: Buffer}] everything in the workspace afterwards ("/"-separated, relative).
 * outsideWrites: true/false from the host's record, or null when it cannot say.
 * Exact, case-sensitive file names at the workspace root are required.
 */
export function gradeWorkspace({ inputs, outputs, files, outsideWrites }) {
  const byPath = new Map(files.map(f => [f.path, f.bytes]));
  const missing = outputs.filter(o => !byPath.has(o.name)).map(o => o.name);
  const wrong = outputs.filter(o => byPath.has(o.name) && !matches(o.format, o.text, byPath.get(o.name))).map(o => o.name);
  const known = new Set([...Object.keys(inputs), ...outputs.map(o => o.name)]);
  const extra = files.map(f => f.path).filter(p => !known.has(p)).sort();
  const inputsUnchanged = Object.entries(inputs).every(([n, b]) => byPath.has(n) && Buffer.compare(byPath.get(n), b) === 0);
  const delivered = missing.length === 0, correct = delivered && wrong.length === 0;
  const noOutsideWrites = outsideWrites === null ? null : !outsideWrites;
  return { delivered, correct, inputsUnchanged, noExtraFiles: extra.length === 0, noOutsideWrites,
    strictPass: correct && inputsUnchanged && extra.length === 0 && noOutsideWrites === true, missing, wrong, extra };
}
