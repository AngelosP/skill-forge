import { ascii, csv, EXAMPLES_OUTRO, guarded, withBrief } from "../head-to-head/tasks-study-kit.mjs";
import { codes, convention } from "./tasks-dev-kit.mjs";

const roughFile = "rough-recovery.csv";
const stone = (piece, material, roughGrams, polishedGrams, fractured = false) => ({
  piece, material, roughGrams, polishedGrams, fractured,
});
const lapidaryRecovery = withBrief({
  id: "lapidary-recovery",
  family: "gem polishing yield accounting",
  topicWords: ["lapidary", "roughGrams", "polishedGrams"],
  style: "examples",
  split: "dev",
  outputs: [{ name: roughFile, format: "csv" }],
  scenario: "Work out the lapidary bench's recovery by material.",
  hint: roughFile,
  examples: [
    { materials: ["Jasper", "Aventurine"], pieces: [
      stone("LP-48", "Aventurine", 29, 21), stone("LP-16", "Jasper", 30, 20),
      stone("LP-59", "Jasper", 19, 14), stone("LP-21", "Jasper", 12, 6, true),
    ] },
    { materials: ["Onyx", "Chalcedony", "Agate", "Quartz"], pieces: [
      stone("LP-31", "Agate", 15, null), stone("LP-70", "Quartz", 21, 17),
      stone("LP-81", "Quartz", 24, null), stone("LP-26", "Onyx", 17, 7, true),
    ] },
    { materials: ["Sodalite", "Carnelian", "Agate"], pieces: [
      stone("LP-19", "Agate", 28, 19), stone("LP-12", "Carnelian", 25, 16),
      stone("LP-40", "Sodalite", 23, 23), stone("LP-18", "Carnelian", 18, 12),
    ] },
  ],
  conventions: [
    convention("pending-not-processed", "A null polished weight does not enter any calculation.", {
      "count the rough weight of pending pieces as a loss": { pendingAsLoss: true },
    }),
    convention("fractures-are-loss", "A processed fractured piece contributes only its full rough mass to loss.", {
      "treat the fractured result as usable polished material": { countFragments: true },
      "leave fractured pieces out of the loss too": { lossOnlyIntact: true },
      "subtract the fragment's recovered weight from loss": { giveFragmentCredit: true },
    }),
    convention("weights-add", "Add usable weights across pieces of the same material.", {
      "use the largest usable polished weight per material": { largestOnly: true },
    }),
    convention("all-materials-listed", "Write a row for each named material, even with no pieces or no finishes.", {
      "omit materials without any piece records": { omitEmpty: true },
      "omit materials without intact finishes": { omitNoFinish: true },
    }),
    convention("material-order", "Follow the materials list.", {
      "sort material names alphabetically": { byName: true },
      "order by first appearance among pieces": { byAppearance: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "From input.json pull the individual lapidary pieces marked fractured, with their piece labels and rough weights, into fractured-pieces.csv." },
    { kind: "topic-question", prompt: "Why do lapidary workers use different abrasives on agate and softer stones?" },
  ],
  make: guarded(r => {
    const [a, b, c, d] = r.sample([
      "Agate", "Aventurine", "Carnelian", "Chalcedony", "Fluorite", "Jasper", "Onyx", "Quartz", "Sodalite",
    ], 4).sort(ascii);
    const materials = [d, b, a, c];
    const id = codes(r, "LP", 6);
    const cut = (i, material, loss) => {
      const rough = r.int(20, 45);
      return stone(id[i], material, rough, rough - loss);
    };
    const broken = (i, material) => stone(id[i], material, r.int(17, 23), r.int(4, 9), true);
    const pieces = r.shuffle([
      cut(0, d, r.int(2, 9)), cut(1, d, r.int(0, 7)), broken(2, d),
      broken(3, b), stone(id[4], a, r.int(12, 32), null), stone(id[5], d, r.int(12, 32), null),
    ]);
    return { materials, pieces };
  }),
  solve({ materials, pieces }, w = {}) {
    const ordered = w.byName ? [...materials].sort(ascii)
      : w.byAppearance ? [...new Set([...pieces.map(p => p.material), ...materials])] : materials;
    const rows = [];
    for (const material of ordered) {
      const matching = pieces.filter(p => p.material === material);
      const measured = matching.filter(p => p.polishedGrams !== null);
      const intact = measured.filter(p => !p.fractured || w.countFragments);
      if ((w.omitEmpty && !matching.length) || (w.omitNoFinish && !intact.length)) continue;
      const rough = (w.pendingAsLoss ? matching : w.lossOnlyIntact ? intact : measured)
        .reduce((mass, p) => mass + p.roughGrams, 0);
      const polished = intact.map(p => p.polishedGrams);
      const usable = w.largestOnly ? Math.max(0, ...polished) : polished.reduce((a, b) => a + b, 0);
      const fragments = w.giveFragmentCredit
        ? measured.reduce((mass, p) => mass + (p.fractured ? p.polishedGrams : 0), 0) : 0;
      rows.push([material, intact.length, usable, rough - usable - fragments]);
    }
    return { [roughFile]: csv(["material", "finished", "usable_g", "loss_g"], rows) };
  },
}, `A lapidary bench records its rough pieces before and after polishing. In input.json, materials names the stones used at the bench and pieces contains {piece, material, roughGrams, polishedGrams, fractured}. The weights are in whole grams; polishedGrams is null while a piece is awaiting polishing. If a piece fractures during polishing, the recorded polished weight is that of its largest fragment. Write the material recovery report to rough-recovery.csv. ${EXAMPLES_OUTRO}`);

const faultsFile = "dot-faults.csv";
const cell = (ref, template, proof) => ({ ref, template, proof });
const brailleProof = withBrief({
  id: "braille-proof-faults",
  family: "tactile embossing proofs",
  topicWords: ["braille", "embosser", "dot positions"],
  style: "examples",
  split: "dev",
  outputs: [{ name: faultsFile, format: "csv" }],
  scenario: "Make the dot fault sheet for the Braille proof.",
  hint: faultsFile,
  examples: [
    { cells: [cell("BP-38", [2], [2, 4]), cell("BP-11", [6, 2], [2, 6]),
      cell("BP-16", [5, 1, 4], [6, 1, 3]), cell("BP-24", [1, 3], [3])] },
    { cells: [cell("BP-73", [], []), cell("BP-36", [6, 3], []),
      cell("BP-17", [], [5, 1]), cell("BP-26", [3, 5], [2, 5])] },
    { cells: [cell("BP-50", [3, 4], [3, 4]), cell("BP-14", [2, 1], [6, 4]),
      cell("BP-35", [3, 6], [3]), cell("BP-22", [1, 5], [1, 5, 2])] },
  ],
  conventions: [
    convention("unchanged-cells-omitted", "Compare sets of dots; omit cells with neither fault.", {
      "treat differing dot sequence as a fault": { bySequence: true },
      "show unchanged cells with both columns empty": { includeCorrect: true },
    }),
    convention("both-fault-columns", "Show missing and extra dots in the same row, even when both occur.", {
      "on mixed faults show only missing dots": { missingWins: true },
      "on mixed faults show only extra dots": { extraWins: true },
    }),
    convention("dot-lists", "Show each list in numeric order with semicolons and a blank for no dots.", {
      "missing dots in template order": { missingUnsorted: true },
      "extra dots in proof order": { extraUnsorted: true },
      "use a dash where there are no dots": { dash: true },
    }),
    convention("row-card-order", "Keep fault rows in input order.", {
      "sort faults by cell label": { byLabel: true },
      "put mixed faults ahead of single-kind faults": { mixedFirst: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Check the proof measurements in input.json for cells with no raised dots at all, even if the template is blank. List their cell labels in blank-proof-cells.json." },
    { kind: "topic-question", prompt: "How can an embosser make Braille dots harder to read even when they are in the right positions?" },
  ],
  make: guarded(r => {
    const [a, b, c, d, e, f] = r.shuffle([1, 2, 3, 4, 5, 6]);
    const [one, two, three, four, five, six] = codes(r, "BP", 6);
    const reverse = (x, y) => [Math.max(x, y), Math.min(x, y)];
    return { cells: r.shuffle([
      cell(one, [a, ...reverse(b, c)], [a, ...reverse(d, e)]),
      cell(two, [a, f], [f, a]), cell(three, [], []),
      cell(four, [b, f], [f]), cell(five, [e], [d, e]), cell(six, [c, d], []),
    ]) };
  }),
  solve({ cells }, w = {}) {
    const dots = (ns, unsorted) => (unsorted ? ns : [...ns].sort((a, b) => a - b)).join(";")
      || (w.dash ? "-" : "");
    const results = [];
    for (const { ref, template, proof } of cells) {
      const missing = template.filter(n => !proof.includes(n));
      const extra = proof.filter(n => !template.includes(n));
      const mixed = missing.length > 0 && extra.length > 0;
      const sequenceChanged = w.bySequence && template.some((n, i) => n !== proof[i]);
      if (!missing.length && !extra.length && !sequenceChanged && !w.includeCorrect) continue;
      results.push({ ref, mixed, missing: dots(mixed && w.extraWins ? [] : missing, w.missingUnsorted),
        extra: dots(mixed && w.missingWins ? [] : extra, w.extraUnsorted) });
    }
    if (w.byLabel) results.sort((a, b) => ascii(a.ref, b.ref));
    if (w.mixedFirst) results.sort((a, b) => Number(b.mixed) - Number(a.mixed));
    return { [faultsFile]: csv(["cell", "missing", "extra"], results.map(x => [x.ref, x.missing, x.extra])) };
  },
}, `A Braille embosser operator needs the dot fault sheet for a proof. In input.json, cells contains {ref, template, proof} for each checked cell: its unique label, the intended dot positions and the positions that are actually raised. Positions are numbered 1 to 6 and a position occurs no more than once per array. Save the sheet as dot-faults.csv. ${EXAMPLES_OUTRO}`);

const drydownFile = "drydown-shortlist.csv";
const blotter = (strip, blend, opening, dry, control = false) => ({ strip, blend, opening, dry, control });
const perfumeDrydown = withBrief({
  id: "perfume-drydown",
  family: "fragrance trial shortlisting",
  topicWords: ["perfume", "blotter", "drydown"],
  style: "examples",
  split: "dev",
  outputs: [{ name: drydownFile, format: "csv" }],
  scenario: "Pick the blotters for the perfumer's drydown follow-up.",
  hint: drydownFile,
  examples: [
    { strips: [blotter("SC-22", "Orris Haze", 4, 2), blotter("SC-19", "Orris Haze", 7, 3),
      blotter("SC-17", "Orris Haze", 5, 5, true), blotter("SC-31", "Alder Tint", 7, 4)] },
    { strips: [blotter("SC-39", "Juniper Veil", 4, 4), blotter("SC-25", "Juniper Veil", 9, 6),
      blotter("SC-12", "Juniper Veil", 10, 5), blotter("SC-42", "Amberglass", 5, 3),
      blotter("SC-51", "Cardamom Mist", 5, 2)] },
    { strips: [blotter("SC-68", "Saffron Smoke", 4, 3), blotter("SC-23", "Saffron Smoke", 5, 3),
      blotter("SC-44", "Saffron Smoke", 6, 3), blotter("SC-80", "Linen Veil", 4, 2),
      blotter("SC-15", "Violet Ink", 10, 6)] },
  ],
  conventions: [
    convention("half-retained", "A trial needs dry at least half the opening value, without rounding.", {
      "require strictly more than half": { strict: true },
      "round half the opening value down": { floorHalf: true },
    }),
    convention("controls-not-eligible", "Reference controls cannot be shortlisted.", {
      "treat controls like any other blotter": { includeControls: true },
    }),
    convention("choose-among-eligible", "Choose one eligible blotter per blend with the highest dry reading.", {
      "pick the strongest dry reading before checking eligibility": { chooseBeforeCheck: true },
      "pick the highest fraction retained": { best: "ratio" },
      "pick the largest opening reading": { best: "opening" },
      "list every eligible blotter": { keepAll: true },
    }),
    convention("same-dry-break-ties", "Break dry ties by the strip label (ascending ASCII).",
      { "use the first eligible strip": { tie: "arrival" },
        "use the larger opening": { tie: "high-opening" },
        "use the smaller opening": { tie: "low-opening" } }),
    convention("blend-order", "List the chosen strips by blend name in ascending ASCII order.", {
      "order by first appearance of blend": { rowOrder: "appearance" },
      "order by chosen strip's position in input": { rowOrder: "strip-arrival" },
      "order by dry reading, strongest first": { rowOrder: "dry" },
      "order by strip label": { rowOrder: "strip" },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Get the average opening intensity for each perfume blend in input.json, including the control blotters, and save it to openings.csv." },
    { kind: "topic-question", prompt: "Why can a perfume smell different on a paper blotter and on skin as it dries?" },
  ],
  make: guarded(r => {
    const [low, mid, high] = r.sample([
      "Amberglass", "Cardamom Mist", "Iris Musk", "Juniper Veil", "Linen Veil", "Orris Haze",
      "Pale Resin", "Saffron Smoke", "Violet Ink",
    ], 3).sort(ascii);
    const edge = r.int(2, 4);
    const main = edge + 3;
    const tie = edge + 1;
    const id = codes(r, "SC", 9);
    const [tiePick, tieLow, tieHigh] = id.slice(5, 8).sort(ascii);
    return { strips: r.shuffle([
      blotter(id[0], mid, 2 * edge, edge), blotter(id[1], mid, 2 * (edge + 2) + 1, edge + 2),
      blotter(id[2], low, 2 * main - 3, main), blotter(id[3], low, main - 2, main - 2),
      blotter(id[4], low, 2 * (main - 1), main - 1),
      blotter(tiePick, high, 2 * tie - 1, tie), blotter(tieLow, high, 2 * tie - 2, tie),
      blotter(tieHigh, high, 2 * tie, tie), blotter(id[8], mid, main + 1, main, true),
    ]) };
  }),
  solve({ strips }, w = {}) {
    const byBlend = Map.groupBy(strips, s => s.blend);
    const eligible = s => w.strict ? 2 * s.dry > s.opening
      : w.floorHalf ? s.dry >= Math.floor(s.opening / 2) : 2 * s.dry >= s.opening;
    const strength = (a, b) => w.best === "ratio" ? b.dry * a.opening - a.dry * b.opening
      : w.best === "opening" ? b.opening - a.opening : b.dry - a.dry;
    const ties = (a, b) => w.tie === "arrival" ? 0
      : (w.tie === "high-opening" ? b.opening - a.opening : w.tie === "low-opening" ? a.opening - b.opening : 0)
        || ascii(a.strip, b.strip);
    const picks = [];
    for (const group of byBlend.values()) {
      const trials = group.filter(s => !s.control || w.includeControls);
      const candidates = w.chooseBeforeCheck
        ? trials.sort((a, b) => strength(a, b) || ties(a, b)).slice(0, 1).filter(eligible)
        : trials.filter(eligible).sort((a, b) => strength(a, b) || ties(a, b));
      picks.push(...(w.keepAll ? candidates : candidates.slice(0, 1)));
    }
    const order = (a, b) => w.rowOrder === "dry" ? b.dry - a.dry || ascii(a.blend, b.blend)
      : w.rowOrder === "strip" ? ascii(a.strip, b.strip)
        : w.rowOrder === "strip-arrival" ? strips.indexOf(a) - strips.indexOf(b) : ascii(a.blend, b.blend);
    if (w.rowOrder !== "appearance") picks.sort(order);
    return { [drydownFile]: csv(["blend", "strip", "dry"], picks.map(s => [s.blend, s.strip, s.dry])) };
  },
}, `A perfumer wants a shortlist of blotters for a drydown follow-up. In input.json, strips contains {strip, blend, opening, dry, control}. Strip labels are unique. Opening and dry are whole-number readings on the perfumer's intensity scale for the same blotter, taken on application and after it dries; control identifies a reference blotter. Put the shortlist in drydown-shortlist.csv. ${EXAMPLES_OUTRO}`);

const gridFile = "burst-overlap.csv";
const capture = (receiver, burst, level) => ({ receiver, burst, level });
const repeaterReception = withBrief({
  id: "repeater-reception-grid",
  family: "amateur radio reception overlap",
  topicWords: ["repeater", "beacon burst", "radio club"],
  style: "examples",
  split: "dev",
  outputs: [{ name: gridFile, format: "csv" }],
  scenario: "Make the shared reception grid for our radio club's beacon test.",
  hint: gridFile,
  examples: [
    { receivers: ["Pine Ridge", "Chalk Hill", "Moor End"], captures: [
      capture("Pine Ridge", "BC-12", -83), capture("Chalk Hill", "BC-12", -93),
      capture("Chalk Hill", "BC-34", -86), capture("Pine Ridge", "BC-34", -84),
      capture("Chalk Hill", "BC-12", -91), capture("Moor End", "BC-25", -88),
    ] },
    { receivers: ["Old Tower", "Cinder Field", "Shale Bank", "Dun Brow"], captures: [
      capture("Shale Bank", "BC-57", -90), capture("Cinder Field", "BC-57", -77),
      capture("Old Tower", "BC-62", -87), capture("Cinder Field", "BC-75", -75),
    ] },
    { receivers: ["Slate Yard", "Red Cup", "Glassworks"], captures: [
      capture("Slate Yard", "BC-29", -89), capture("Red Cup", "BC-29", -79),
      capture("Glassworks", "BC-29", -96), capture("Glassworks", "BC-35", -93),
      capture("Red Cup", "BC-35", -82), capture("Red Cup", "BC-42", -78),
      capture("Red Cup", "BC-29", -80),
    ] },
  ],
  conventions: [
    convention("distinct-shared-bursts", "Count distinct burst IDs heard by both receivers, regardless of level.", {
      "count repeat captures of a shared burst as additional hits": { countsRepeats: true },
      "require a shared burst to have the same signal level": { matchLevel: true },
    }),
    convention("include-zero-pairs", "List pairs with no shared bursts, including receivers without any captures.", {
      "omit pairs with no shared bursts": { omitZeros: true },
      "omit a receiver with no captures": { omitSilent: true },
    }),
    convention("one-canonical-pair", "List each unordered pair once, alphabetically within the pair.", {
      "show both directions for every pair": { bothDirections: true },
      "orient pairs by the receiver roster": { rosterOrientation: true },
    }),
    convention("grid-row-order", "List rows by the first receiver name and then the second, both ASCII.", {
      "list most shared bursts first": { byShared: "desc" },
      "list fewest shared bursts first": { byShared: "asc" },
      "list pairs in roster order": { rosterOrder: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Turn the repeater captures in input.json into a per-receiver list of the strongest observed signal levels. Store those peaks in receiver-peaks.csv." },
    { kind: "topic-question", prompt: "Why might the same beacon burst reach one hilltop receiver more clearly than another?" },
  ],
  make: guarded(r => {
    const [a, b, c, d] = r.sample([
      "Chalk Hill", "Glassworks", "Moor End", "Pine Ridge", "Old Tower", "Slate Yard",
      "Dun Brow", "Shale Bank", "Cinder Field", "Red Cup",
    ], 4).sort(ascii);
    const [x, y, z] = codes(r, "BC", 3);
    const high = () => -r.int(72, 81);
    const low = () => -r.int(88, 96);
    return { receivers: r.shuffle([a, b, c, d]), captures: r.shuffle([
      capture(a, x, high()), capture(c, x, low()), capture(a, y, high()), capture(c, y, low()),
      capture(a, x, high()), capture(d, z, low()),
    ]) };
  }),
  solve({ receivers, captures }, w = {}) {
    const heard = Map.groupBy(captures, p => p.receiver);
    const available = receivers.filter(r => !w.omitSilent || heard.has(r));
    const roster = w.rosterOrder || w.rosterOrientation ? available : [...available].sort(ascii);
    const keys = r => (heard.get(r) ?? []).map(p => w.matchLevel ? `${p.burst}/${p.level}` : p.burst);
    const rows = [];
    roster.forEach((a, i) => {
      for (const b of roster.slice(i + 1)) {
        const x = keys(a), y = keys(b);
        const shared = w.countsRepeats ? x.flatMap(burst => y.filter(k => k === burst)).length
          : new Set(x.filter(k => y.includes(k))).size;
        if (w.omitZeros && shared === 0) continue;
        const [left, right] = w.rosterOrientation ? [a, b] : [a, b].sort(ascii);
        rows.push([left, right, shared]);
        if (w.bothDirections) rows.push([right, left, shared]);
      }
    });
    const byPair = (a, b) => ascii(a[0], b[0]) || ascii(a[1], b[1]);
    if (!w.rosterOrder) rows.sort((a, b) => (w.byShared === "asc" ? a[2] - b[2]
      : w.byShared === "desc" ? b[2] - a[2] : 0) || byPair(a, b));
    return { [gridFile]: csv(["receiver_a", "receiver_b", "shared"], rows) };
  },
}, `A radio club wants the shared reception grid from a repeater beacon test. The input.json file contains receivers, the receiver names on the roster, and captures, the heard beacon bursts recorded as {receiver, burst, level}. Burst is the beacon's ID for what was heard, and level is a whole signal strength reading. Deliver the grid as burst-overlap.csv. ${EXAMPLES_OUTRO}`);

export const EXAMPLE_TASKS = [lapidaryRecovery, brailleProof, perfumeDrydown, repeaterReception];
