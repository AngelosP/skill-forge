// Two 'examples' head-to-head tasks: the brief is a short domain description plus worked examples
// (input -> exact output files) and does NOT state the rules. The examples are fixed inputs; their output
// files are produced by the task's own solve(), so the brief can never drift from the answer key. Each
// wrong reading in conventions[] must contradict at least one worked example (tasks.test.mjs proves it).
import { json, csv, ascii, guarded } from './tasks-common.mjs';

const fence = (name, lang, text) => `${name}:\n\`\`\`${lang}\n${text.replace(/\n$/, '')}\n\`\`\``;
function examplesText(t) {
  return t.examples.map((input, i) => {
    const out = t.solve(input);
    return [`Example ${i + 1}`, fence('input.json', 'json', json(input)),
      ...t.outputs.map(o => fence(o.name, o.format, out[o.name]))].join('\n\n');
  }).join('\n\n');
}
export function withBrief(t, intro) {
  t.description = `${intro}\n\n${examplesText(t)}`;
  return t;
}

// ---------------------------------------------------------------- 6. org-outline (trees & dependency graphs)
const NAMES = ['Ana Lima', 'Bea Kim', 'Cleo Wu', 'Dara Quinn', 'Eli Ford', 'Faye Moss', 'Gus Lund', 'Hal Shaw', 'Ida Berg', 'Ivy Tran',
  'Jon Reyes', 'Kofi Mensah', 'Lena Vogt', 'Max Bell', 'Nia Okafor', 'Omar Said', 'Pia Holm', 'Raj Iyer', 'Sara Lind', 'Theo Marsh',
  'Uma Patel', 'Vic Romero', 'Wes Doyle', 'Yuki Sato', 'Zane Cruz', 'Rosa Grant', 'Liam Fox', 'Zoe Hart', 'Priya Nair', 'Tom Becker'];
// Pairs whose plain ASCII order (capital letters first) differs from a case-insensitive order.
const CASE_PAIRS = [['DeShawn Ray', 'Deb Moss'], ['DeAndre Hill', 'Dean Walsh'], ['JoAnne Kerr', 'Joan Ruiz'], ['McKay Byrne', 'Mcbride Ali']];

const orgOutline = withBrief({
  id: 'org-outline',
  family: 'trees & dependency graphs',
  style: 'examples',
  outputs: [{ name: 'org-outline.csv', format: 'csv' }, { name: 'org-summary.json', format: 'json' }],
  scenario: 'Turn the staff list into our org outline and summary.',
  hint: 'org-outline.csv and org-summary.json',
  examples: [
    { people: [
      { id: 'E310', name: 'Priya Nair', reportsTo: null }, { id: 'E207', name: 'Tom Becker', reportsTo: 'E310' },
      { id: 'E118', name: 'Ana Lima', reportsTo: 'E310' }, { id: 'E402', name: 'Sam Ortiz', reportsTo: 'E207' },
      { id: 'E115', name: 'Kofi Mensah', reportsTo: 'E118' }, { id: 'E260', name: 'Bea Kim', reportsTo: 'E207' }] },
    { people: [
      { id: 'E610', name: 'Zoe Hart', reportsTo: null }, { id: 'E611', name: 'Liam Fox', reportsTo: 'E999' },
      { id: 'E612', name: 'Uma Patel', reportsTo: 'E611' }, { id: 'E613', name: 'Cleo Wu', reportsTo: 'E610' },
      { id: 'E620', name: 'Gus Lund', reportsTo: 'E612' }, { id: 'E623', name: 'Hal Shaw', reportsTo: 'E613' },
      { id: 'E621', name: 'Ida Berg', reportsTo: 'E612' }, { id: 'E624', name: 'Ivy Tran', reportsTo: 'E613' }] },
    { people: [
      { id: 'E900', name: 'Rosa Grant', reportsTo: null }, { id: 'E904', name: 'LeAnn Price', reportsTo: 'E900' },
      { id: 'E901', name: 'Leah Ortiz', reportsTo: 'E900' }, { id: 'E902', name: 'Dean Walsh', reportsTo: 'E901' },
      { id: 'E905', name: 'Abe Stone', reportsTo: null }] },
  ],
  conventions: [
    { id: 'depth-first', rule: 'Each person is followed by their whole team before the next colleague.',
      wrongReadings: [{ name: 'level by level', wrong: { breadthFirst: true } }] },
    { id: 'sibling-order', rule: 'Colleagues with the same manager, and top-level people, in plain ASCII order of name (capitals first).',
      wrongReadings: [{ name: 'input order', wrong: { siblings: 'input' } }, { name: 'by ID', wrong: { siblings: 'id' } }, { name: 'case-insensitive name order', wrong: { siblings: 'folded' } }] },
    { id: 'level-from-one', rule: 'Top-level people are level 1.',
      wrongReadings: [{ name: 'levels from 0', wrong: { levelFromZero: true } }] },
    { id: 'all-reports-exclude-self', rule: 'all_reports counts everyone below, not the person.',
      wrongReadings: [{ name: 'all_reports includes the person', wrong: { allIncludesSelf: true } }] },
    { id: 'unknown-manager-top', rule: 'Someone whose manager is not on the list is top-level.',
      wrongReadings: [{ name: 'left out with their team', wrong: { orphansDropped: true } }] },
    { id: 'widest-ties', rule: 'widest lists every person tied for most direct reports, in outline order.',
      wrongReadings: [{ name: 'only the first', wrong: { widestFirstOnly: true } }, { name: 'tied names in ASCII order', wrong: { widestAscii: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the staff list in input.json, find everyone who has no manager on the list and nobody reporting to them, and save their IDs as loose-ends.json.' },
    { kind: 'topic-question', prompt: 'What span of control is considered healthy for a first-line manager, and when does an org chart become too flat?' },
  ],
  make: guarded(function build(r) {
    const pair = r.shuffle(r.pick(CASE_PAIRS)), names = r.shuffle(NAMES), ids = r.sample(Array.from({ length: 900 }, (_, i) => `E${100 + i}`), 16);
    const people = [], next = () => names.pop();
    const add = (name, boss, reportsTo = boss ? boss.id : null) => { const p = { id: ids.pop(), name, reportsTo }; people.push(p); return p; };
    const t1 = add(next(), null), t2 = add(next(), null, ids.pop()); // t2's manager is not on the list
    const m1 = add(next(), t1), m2 = add(next(), t1), m3 = add(next(), t2);
    const big = r.pick([m1, m2]), small = big === m1 ? m2 : m1, pairBoss = r.pick([big, m3]);
    const team = [];
    for (const boss of [big, m3]) for (let k = 0; k < 3; k++) team.push(add(boss === pairBoss && k < 2 ? pair[k] : next(), boss));
    for (let k = r.int(0, 2); k > 0; k--) team.push(add(next(), small));
    add(next(), r.pick(team));
    return { people: r.shuffle(people) };
  }),
  solve(input, w = {}) {
    const people = input.people.map((p, index) => ({ ...p, index })), ids = new Set(people.map(p => p.id));
    const order = { input: (a, b) => a.index - b.index, id: (a, b) => ascii(a.id, b.id),
      folded: (a, b) => ascii(a.name.toLowerCase(), b.name.toLowerCase()) || ascii(a.name, b.name) }[w.siblings] ?? ((a, b) => ascii(a.name, b.name));
    const kids = p => people.filter(q => q.reportsTo === p.id).sort(order);
    const below = p => kids(p).reduce((s, k) => s + 1 + below(k), 0);
    const tops = people.filter(p => p.reportsTo === null || (!ids.has(p.reportsTo) && !w.orphansDropped)).sort(order);
    const rows = [], row = (p, depth) => rows.push({ name: p.name, level: depth + (w.levelFromZero ? 0 : 1), direct: kids(p).length, all: below(p) + (w.allIncludesSelf ? 1 : 0) });
    if (w.breadthFirst) for (let level = tops, d = 0; level.length; level = level.flatMap(kids), d++) level.forEach(p => row(p, d));
    else { const walk = (p, d) => { row(p, d); kids(p).forEach(k => walk(k, d + 1)); }; tops.forEach(p => walk(p, 0)); }
    const most = Math.max(...rows.map(x => x.direct));
    let widest = rows.filter(x => x.direct === most).map(x => x.name);
    if (w.widestAscii) widest.sort(ascii);
    if (w.widestFirstOnly) widest = widest.slice(0, 1);
    return {
      'org-outline.csv': csv(['name', 'level', 'direct_reports', 'all_reports'], rows.map(x => [x.name, x.level, x.direct, x.all])),
      'org-summary.json': json({ people: rows.length, top: tops.map(p => p.name), widest }),
    };
  },
}, 'Turn a staff list into an org outline and a short summary. Read input.json in the working folder. It has people, an array of {id, name, reportsTo}, where reportsTo is the id of the person\'s manager or null. IDs and names are unique and case-sensitive, and nobody manages themselves, directly or through others. The list is exported from the HR system as it stands, so a reportsTo can hold the id of someone who is no longer on it.\n\n'
  + 'Write org-outline.csv and org-summary.json beside input.json. The worked examples below show exactly what both files must contain; produce the same for any staff list of this shape.');

// ---------------------------------------------------------------- 7. bird-tally (record merge & dedupe)
const SITES = ['North Marsh', 'Willow Bend', 'Abbey Pond', 'Heron Point', 'Lark Meadow', 'Fen Edge', 'Sedge Lake', 'Old Quarry', 'Brook Field'];
const SPECIES = ['Mallard', 'Grey Heron', 'Coot', 'Moorhen', 'Teal', 'Little Egret', 'Reed Warbler', 'Black-headed Gull', 'Lapwing',
  'Snipe', 'Kingfisher', 'Great Crested Grebe', 'Wren', 'Sand Martin', 'Gadwall', 'Shoveler'];
const OBSERVERS = ['amira', 'bo', 'chen', 'dagny', 'emil', 'farah', 'gideon', 'hana', 'ines', 'jules'];
const tidy = s => s.trim().split(/\s+/).join(' ');

const birdTally = withBrief({
  id: 'bird-tally',
  family: 'record merge & dedupe',
  style: 'examples',
  outputs: [{ name: 'site-species.csv', format: 'csv' }, { name: 'site-totals.json', format: 'json' }],
  scenario: 'Combine the volunteers\' bird survey sheets into one count per site.',
  hint: 'site-species.csv and site-totals.json',
  examples: [
    { sheets: [
      { observer: 'amira', site: 'North Marsh', tallies: [{ species: 'Mallard', count: 12 }, { species: 'Grey Heron', count: 2 }, { species: 'mallard', count: 3 }] },
      { observer: 'bo', site: 'North Marsh', tallies: [{ species: 'MALLARD', count: 9 }, { species: 'grey  heron', count: 4 }, { species: 'Coot', count: 0 }] }] },
    { sheets: [
      { observer: 'chen', site: 'Willow Bend', tallies: [{ species: 'Teal', count: 5 }, { species: 'Coot', count: 5 }, { species: 'Moorhen', count: 8 }] },
      { observer: 'dagny', site: 'Abbey Pond', tallies: [{ species: 'Wren', count: 1 }] }] },
    { sheets: [
      { observer: 'emil', site: 'Heron Point', tallies: [{ species: 'Reed Warbler ', count: 3 }, { species: 'Snipe', count: 0 }] },
      { observer: 'farah', site: 'Heron Point', tallies: [{ species: 'reed warbler', count: 6 }, { species: 'Snipe', count: 0 }, { species: 'Lapwing', count: 2 }, { species: 'lapwing', count: 0 }] },
      { observer: 'gideon', site: 'Heron Point', tallies: [{ species: 'LAPWING', count: 1 }] }] },
  ],
  conventions: [
    { id: 'name-matching', rule: 'Species names match ignoring letter case, outer spaces and repeated inner spaces.',
      wrongReadings: [{ name: 'case-sensitive matching', wrong: { caseSensitive: true } }, { name: 'inner spaces not collapsed', wrong: { noCollapse: true } }] },
    { id: 'name-display', rule: 'Species are written in lower case with single spaces.',
      wrongReadings: [{ name: 'first spelling seen', wrong: { displayFirstSeen: true } }] },
    { id: 'same-sheet-adds', rule: 'Lines for the same species on one sheet add up.',
      wrongReadings: [{ name: 'highest line on the sheet', wrong: { withinSheetMax: true } }] },
    { id: 'across-sheets-highest', rule: 'At one site, a species\' count is the highest sheet total, not the sum.',
      wrongReadings: [{ name: 'sheets added together', wrong: { acrossSum: true } }] },
    { id: 'zeros-dropped', rule: 'Species with a final count of zero are left out.',
      wrongReadings: [{ name: 'zero rows kept', wrong: { keepZeros: true } }] },
    { id: 'row-order', rule: 'Sites in ASCII order; within a site by count descending, then species ASCII.',
      wrongReadings: [{ name: 'species alphabetical only', wrong: { speciesAlpha: true } }, { name: 'equal counts in first-seen order', wrong: { tieFirstSeen: true } },
        { name: 'sites in input order', wrong: { sitesInputOrder: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the survey sheets in input.json, list how many sheets each volunteer handed in and how many different sites they covered, saved as volunteer-effort.csv.' },
    { kind: 'topic-question', prompt: 'When several volunteers survey the same wetland on one morning, how do bird surveys usually avoid counting the same flock twice?' },
  ],
  make: guarded(function build(r) {
    const sites = r.sample(SITES, 3), sheets = [];
    // Only spelling variants the worked examples show: lower case, upper case, a doubled inner space, a trailing space.
    const variant = s => r.pick([s, s.toLowerCase(), s.toUpperCase(), s.replace(' ', '  '), `${s} `]);
    for (const site of sites) {
      const pool = r.sample(SPECIES, r.int(5, 7)), zeroOnly = pool.pop(), observers = r.sample(OBSERVERS, r.int(2, 3));
      for (const observer of observers) {
        const bases = r.sample(pool, r.int(3, pool.length));
        const lines = bases.map(s => ({ species: variant(s), count: r.pick([0, ...Array.from({ length: 14 }, (_, i) => i + 1)]) }));
        if (r.int(0, 1)) lines.splice(r.int(0, lines.length), 0, { species: variant(r.pick(bases)), count: r.int(1, 6) });
        if (r.int(0, 1)) lines.splice(r.int(0, lines.length), 0, { species: variant(zeroOnly), count: 0 }); // seen, but never counted
        sheets.push({ observer, site, tallies: lines });
      }
    }
    return { sheets: r.shuffle(sheets) };
  }, 2000),
  solve(input, w = {}) {
    const key = s => w.caseSensitive ? tidy(s) : w.noCollapse ? s.trim().toLowerCase() : tidy(s).toLowerCase();
    const sites = new Map();
    for (const sheet of input.sheets) {
      const site = sites.get(sheet.site) ?? new Map(), mine = new Map();
      for (const { species, count } of sheet.tallies) {
        const k = key(species);
        mine.set(k, mine.has(k) ? (w.withinSheetMax ? Math.max(mine.get(k), count) : mine.get(k) + count) : count);
        if (!site.has(k)) site.set(k, { species: w.displayFirstSeen || w.caseSensitive ? tidy(species) : w.noCollapse ? k : tidy(species).toLowerCase(), count: null, seen: site.size });
      }
      for (const [k, n] of mine) { const e = site.get(k); e.count = e.count === null ? n : w.acrossSum ? e.count + n : Math.max(e.count, n); }
      sites.set(sheet.site, site);
    }
    const names = [...sites.keys()];
    if (!w.sitesInputOrder) names.sort(ascii);
    const rows = [], totals = [];
    for (const site of names) {
      const list = [...sites.get(site).values()].filter(e => e.count > 0 || w.keepZeros)
        .sort((a, b) => w.speciesAlpha ? ascii(a.species, b.species) : (b.count - a.count) || (w.tieFirstSeen ? a.seen - b.seen : ascii(a.species, b.species)));
      for (const e of list) rows.push([site, e.species, e.count]);
      totals.push({ site, species: list.length, birds: list.reduce((s, e) => s + e.count, 0) });
    }
    return { 'site-species.csv': csv(['site', 'species', 'count'], rows), 'site-totals.json': json(totals) };
  },
}, 'Combine bird survey tally sheets from volunteers into one count per site. Read input.json in the working folder. It has sheets, an array of {observer, site, tallies}, where tallies is an array of {species, count} with count a whole number. Volunteers type species names by hand, so the same species can be written in different ways. Site names are always written exactly the same way, and no volunteer hands in two sheets for the same site.\n\n'
  + 'Write site-species.csv and site-totals.json beside input.json. The worked examples below show exactly what both files must contain; produce the same for any set of sheets of this shape.');

export const EXAMPLE_TASKS = Object.freeze([orgOutline, birdTally]);
