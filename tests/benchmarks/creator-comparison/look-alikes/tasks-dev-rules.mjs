import { ascii, csv, guarded, json } from "../head-to-head/tasks-study-kit.mjs";
import { codes, convention } from "./tasks-dev-kit.mjs";

const warpFile = "warp-holds.csv";
const loomWarp = {
  id: "loom-warp-check",
  family: "weaving beam inspection",
  topicWords: ["loom", "warp beam", "selvage"],
  style: "rules",
  split: "dev",
  outputs: [{ name: warpFile, format: "csv" }],
  description: `A weaving studio checks the warp beams before mounting them on its looms. Inspect the cards in input.json and make the hold sheet for this batch. The file gives lower and upper tension limits, and beams contains {beam, left, right, frayed}. The two edge readings and the limits are in whole grams of force. A missing reading is null. A card's beam code is unique and frayed records visible thread damage.

A frayed beam goes on hold as frayed, regardless of its readings. On other beams, either missing reading means unread, even if the other edge is out of range. For a beam with two readings, test each edge on its own; both limits count as inside the band. If either edge is below lower, mark slack. Otherwise, if either is above upper, mark tight. A beam with both edges inside the band stays off the sheet.

The sheet is CSV with the header beam,reason. Keep the order the cards have in beams, and use only that header if nothing is held. For a band of 8 to 12, readings 7 and 13 are slack, not tight and not averaged to a pass. Readings 8 and 12 on an undamaged beam are a pass.`,
  scenario: "Make the hold sheet for the weaving studio's warp beams.",
  hint: warpFile,
  conventions: [
    convention("independent-edges", "Test both edges on their own.", {
      "test the average edge tension": { averageEdges: true },
    }),
    convention("band-inclusive", "Both limits are acceptable.", {
      "either limit counts as outside the band": { strictBand: true },
    }),
    convention("missing-reading", "A missing reading beats a measured tension problem.", {
      "report the measured tension problem before unread": { tensionBeforeUnread: true },
    }),
    convention("hold-precedence", "Frayed beats unread; slack beats tight.", {
      "unread beats frayed": { unreadBeforeFrayed: true },
      "tight beats slack": { tightBeforeSlack: true },
    }),
    convention("only-held", "Leave passing beams off the sheet.", {
      "list passing beams too": { listPass: true },
    }),
    convention("card-order", "List held beams in card order.", {
      "list held beams by beam code": { byBeam: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "From the warp beam cards in input.json, find the smallest and largest measured edge tensions across the whole batch. Put those two readings in edge-range.json." },
    { kind: "topic-question", prompt: "What makes a cotton warp feel tighter at the selvages than across the middle?" },
  ],
  make: guarded(r => {
    const lower = r.int(7, 12);
    const upper = lower + r.int(4, 8);
    const cards = [
      [lower - 1, upper + 1, false], [lower, upper, false],
      [null, upper + 1, false], [lower - 1, null, true],
      [lower + 1, upper - 1, false], [upper + 1, upper, false],
      [lower - 1, lower + 1, false],
    ];
    const ids = codes(r, "WB", cards.length);
    const beams = r.shuffle(cards).map(([left, right, frayed], i) => ({
      beam: ids[i], left, right, frayed,
    }));
    return { lower, upper, beams };
  }),
  solve({ lower, upper, beams }, w = {}) {
    function reason({ left, right, frayed }) {
      const unread = left === null || right === null;
      if (w.unreadBeforeFrayed && unread) return "unread";
      if (frayed) return "frayed";
      if (unread && !w.tensionBeforeUnread) return "unread";
      const reads = w.averageEdges && !unread ? [(left + right) / 2] : [left, right];
      const slack = reads.some(n => n !== null && (w.strictBand ? n <= lower : n < lower));
      const tight = reads.some(n => n !== null && (w.strictBand ? n >= upper : n > upper));
      if (tight && w.tightBeforeSlack) return "tight";
      if (slack) return "slack";
      if (tight) return "tight";
      return unread ? "unread" : "";
    }
    const rows = beams.map(b => [b.beam, reason(b)]).filter(row => row[1] || w.listPass);
    if (w.byBeam) rows.sort((a, b) => ascii(a[0], b[0]));
    return { [warpFile]: csv(["beam", "reason"], rows) };
  },
};

const linksFile = "impression-links.json";
const rubbingMatch = {
  id: "inscription-rubbing-match",
  family: "epigraphic catalogue linkage",
  topicWords: ["epigraph", "rubbing", "inscription"],
  style: "rules",
  split: "dev",
  outputs: [{ name: linksFile, format: "json" }],
  description: `An epigraphy team needs to link its paper rubbings to the catalogue of inscribed panels. In input.json, rubbings lists {sheet, mark, lines} and entries lists {record, mark, lines, verified}. A mark is a transcription code whose letter case matters, and lines is the whole number of inscribed lines. Sheet and record labels are unique within their own lists.

Link a sheet only to a verified entry with the very same mark and number of lines. If several verified entries fit, use the alphabetically earliest record label (plain ASCII). A catalogue entry can be cited by several sheets; do not use it up. A sheet with no match still needs a row, with null for record.

Deliver impression-links.json as a JSON array of {sheet, record} objects in rubbing sheet order, not catalogue or label order. An empty stack gives an empty array. For example, a W sheet with four lines can link to verified IC-28 (W, four lines) even if an unverified IC-12 also fits or a verified IC-21 also says W but has five lines.`,
  scenario: "Link our inscription rubbings to their verified catalogue records.",
  hint: linksFile,
  conventions: [
    convention("only-verified", "Tentative entries cannot match.", {
      "include tentative catalogue entries": { tentative: true },
    }),
    convention("mark-and-lines", "Both the case-sensitive mark and line count must match.", {
      "match by mark without checking lines": { ignoreLines: true },
      "match the mark without regard to case": { foldMark: true },
      "match by line count without checking marks": { ignoreMark: true },
    }),
    convention("lowest-record-label", "Break ties by record label in ascending ASCII order.", {
      "take the first matching entry in catalogue order": { catalogueOrder: true },
    }),
    convention("can-repeat-link", "A match does not use up a record.", {
      "only one sheet may claim a record": { once: true },
    }),
    convention("unmatched-row", "Show an unmatched sheet with a null record.", {
      "omit unmatched sheets": { omitUnmatched: true },
      "use a blank string instead of null": { blankUnmatched: true },
    }),
    convention("sheet-order", "Keep all sheets in input order.", {
      "list sheets by sheet label": { bySheet: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Count the paper rubbings for each transcription mark in input.json, without looking up catalogue matches. Save the counts as impressions-by-mark.csv." },
    { kind: "topic-question", prompt: "When is raking light photography better than a paper rubbing for documenting a worn inscription?" },
  ],
  make: guarded(r => {
    const [mark, other] = r.sample(["K", "M", "N", "R", "T", "V", "W"], 2);
    const lines = r.int(3, 8);
    const records = codes(r, "IC", 5).sort(ascii);
    const entries = r.shuffle([
      { record: records[0], mark, lines, verified: false },
      { record: records[1], mark, lines: lines + 1, verified: true },
      { record: records[2], mark: mark.toLowerCase(), lines, verified: true },
      { record: records[3], mark, lines, verified: true },
      { record: records[4], mark, lines, verified: true },
    ]);
    const sheets = codes(r, "RS", 4);
    const rubbings = r.shuffle([
      { sheet: sheets[0], mark, lines }, { sheet: sheets[1], mark, lines },
      { sheet: sheets[2], mark: other, lines },
      { sheet: sheets[3], mark: mark.toLowerCase(), lines },
    ]);
    return { rubbings, entries };
  }),
  solve({ rubbings, entries }, w = {}) {
    const used = new Set();
    const candidates = w.catalogueOrder ? entries : [...entries].sort((a, b) => ascii(a.record, b.record));
    const marksMatch = (a, b) => w.ignoreMark || (w.foldMark ? a.toLowerCase() === b.toLowerCase() : a === b);
    const links = [];
    for (const { sheet, mark, lines } of rubbings) {
      const match = candidates.find(e => (e.verified || w.tentative) && marksMatch(e.mark, mark)
        && (w.ignoreLines || e.lines === lines) && !(w.once && used.has(e.record)));
      if (match) used.add(match.record);
      if (match || !w.omitUnmatched) {
        links.push({ sheet, record: match?.record ?? (w.blankUnmatched ? "" : null) });
      }
    }
    if (w.bySheet) links.sort((a, b) => ascii(a.sheet, b.sheet));
    return { [linksFile]: json(links) };
  },
};

const benchFile = "voicing-bench.csv";
const handbellBench = {
  id: "handbell-bench-order",
  family: "pitched percussion maintenance",
  topicWords: ["handbell", "clapper"],
  style: "rules",
  split: "dev",
  outputs: [{ name: benchFile, format: "csv" }],
  description: `A handbell restorer takes in a set after inspection. Use input.json to put the bells that need work in bench priority order. The bells array contains {bell, note, looseHandle, playMm, rimNicks}: a unique bell label, its pitch, whether its handle is loose, side-to-side clapper play in whole millimetres, and a count of rim nicks. The pitch is there for identification, not scoring.

Give a bell three points for a loose handle and two points if clapper play is two millimetres or more. Exactly two counts, and more play still earns only two points. Add a point for each rim nick, but no more than two nick points per bell. Add the three contributions; do not use just the largest or cap the total.

The bench list is CSV, with header bell,points and a row only for bells with nonzero points. Put higher scores ahead of lower ones; for equal scores, keep the inspection card order from bells. Write the header alone if there is no work. A bell with a loose handle, two millimetres of play and three rim nicks has seven points: three plus two plus two.`,
  scenario: "Put the handbells that need restoration in bench priority order.",
  hint: benchFile,
  conventions: [
    convention("play-qualifier", "Clapper play earns exactly two points from two millimetres upward.", {
      "play must exceed two millimetres": { exclusivePlay: true },
      "qualifying play earns its measured number of points": { measuredPlay: true },
    }),
    convention("rim-nick-cap", "Each bell gets at most two nick points.", {
      "award a point for every nick": { uncapNicks: true },
    }),
    convention("points-add", "Add all three contributions.", {
      "keep only the largest of the contributions": { largestOnly: true },
    }),
    convention("work-only", "Bells with zero points are omitted.", {
      "include the zero-score bells": { keepZeros: true },
    }),
    convention("bench-order", "Sort by points descending; break ties by card order.", {
      "use card order for every bell": { cardOrder: true },
      "break ties by bell label": { tiesByBell: true },
      "break ties by larger clapper play": { tiesByPlay: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Use the handbell cards in input.json to make a pitch inventory for the storage rack. Put every bell and its note in rack-inventory.csv." },
    { kind: "topic-question", prompt: "What does a softer clapper change about the sound of a bronze handbell?" },
  ],
  make: guarded(r => {
    const cards = [
      [true, 2, r.int(3, 5)], [false, 2, 0], [false, 1, 0],
      [true, 1, 1], [false, 2, 2], [false, r.int(3, 5), 0],
    ];
    const pitches = r.sample(["C5", "D5", "E5", "F5", "G5", "A5", "B5", "C6"], cards.length);
    const labels = codes(r, "HB", cards.length);
    const bells = r.shuffle(cards).map(([looseHandle, playMm, rimNicks], i) => ({
      bell: labels[i], note: pitches[i], looseHandle, playMm, rimNicks,
    }));
    return { bells };
  }),
  solve({ bells }, w = {}) {
    const scored = bells.map(({ bell, looseHandle, playMm, rimNicks }) => {
      const loose = looseHandle ? 3 : 0;
      const play = (w.exclusivePlay ? playMm > 2 : playMm >= 2) ? (w.measuredPlay ? playMm : 2) : 0;
      const nicks = w.uncapNicks ? rimNicks : Math.min(rimNicks, 2);
      const points = w.largestOnly ? Math.max(loose, play, nicks) : loose + play + nicks;
      return { bell, points, playMm };
    }).filter(row => row.points > 0 || w.keepZeros);
    if (!w.cardOrder) scored.sort((a, b) => b.points - a.points
      || (w.tiesByBell ? ascii(a.bell, b.bell) : 0)
      || (w.tiesByPlay ? b.playMm - a.playMm : 0));
    return { [benchFile]: csv(["bell", "points"], scored.map(x => [x.bell, x.points])) };
  },
};

const placementFile = "press-placement.csv";
const hoursFile = "press-hours.json";
const bookbindingPress = {
  id: "bookbinding-press-plan",
  family: "bindery press scheduling",
  topicWords: ["bookbind", "bindery", "text block"],
  style: "hard",
  split: "dev",
  outputs: [{ name: placementFile, format: "csv" }, { name: hoursFile, format: "json" }],
  description: `A bookbinding workshop sets its press plan at the start of the day. The press boards are interchangeable, but each press has a different usable span. Brass nameplates and felt colors are for staff to tell the presses apart; they do not affect what can go in them.

In input.json, presses gives {press, spanCm, hours}: the unique press label, usable span and hours available today. Blocks awaiting pressing are in blocks as {ref, ticket, widthCm, paste, interleaved, inkDry, rush}. Ticket numbers and refs are unique. Widths, tickets and hours are whole numbers. Paste is either pva or starch. The other three marks are true or false. The list is the order in which the cards were entered, not ticket order.

The bindery does not press a text block whose ink is still wet, even if it is marked rush or is also too wide; put wet on that card. For a dry block, use its listed width unless it is interleaved with protective sheets. The sheets extend the board by two centimetres altogether, so add two to an interleaved block's width, not two on each edge. A board exactly as wide as the available span fits. If no press is wide enough, write width on the card, regardless of the hours available.

A block takes two hours with pva paste and four with starch. Interleaving adds one hour to either time. Deal with all rush cards before the other cards; within each set, take tickets from smallest number to largest (9 before 11). Each press has a continuous stretch of available hours. Reserve each block on one press, after any blocks already assigned there. Choose the narrowest press that fits and still has the full number of hours needed; exact time fits. If a smaller press has run out of time, look for a wider one. A fitting block with no press that has enough time is marked time, and none of its hours are reserved; later cards can still use those hours. Wet and width holds reserve nothing either.

Send press-placement.csv with columns ref,press,hours,hold, retaining the original card order. Use the assigned press and hours with an empty hold for a reservation. For each hold, keep press empty, put 0 in hours and write the reason in hold. Also send press-hours.json, an object mapping every press label to its remaining whole hours, including 0. For a 16 cm starch block with dry ink and interleaving, look for a span of at least 18 cm and five full hours. If every sufficiently wide press has four hours or less, report time and leave those hours alone.`,
  scenario: "Make today's bookbinding press plan from the workshop's cards.",
  hint: `${placementFile} and ${hoursFile}`,
  conventions: [
    convention("wet-holds-prevail", "Wet ink always holds the block, before width.", {
      "check width before wet ink": { widthBeforeWet: true },
    }),
    convention("board-allowance", "An interleaved block needs exactly two extra centimetres.", {
      "ignore the added board width": { noAllowance: true },
      "pad every block's width": { padAll: true },
      "add two centimetres on each edge": { padBothEdges: true },
    }),
    convention("equal-width-fits", "A span equal to the needed width fits.", {
      "the span must be wider": { widthExclusive: true },
    }),
    convention("paste-hours", "Pva takes two hours, starch takes four.", {
      "all paste takes two hours": { samePasteHours: true },
    }),
    convention("interleaving-hours", "Interleaving adds one hour to either paste time.", {
      "use the paste hours alone": { noExtraHour: true },
    }),
    convention("rush-priority", "Rush cards are handled before all other cards.", {
      "all cards take numeric ticket order": { ignoreRush: true },
    }),
    convention("ticket-order", "Within each priority, take numeric ticket order.", {
      "use the order cards were entered": { byUpload: true },
      "compare tickets as text": { textTickets: true },
    }),
    convention("narrowest-available", "Use the narrowest adequately sized press with enough time.", {
      "use the widest press with room": { widest: true },
    }),
    convention("exact-hours-fit", "Exactly enough time is enough.", {
      "require spare time after the block": { timeExclusive: true },
    }),
    convention("wider-fallback", "Try wider presses if the narrowest fitting one has too little time.", {
      "hold if the narrowest fitting press is full": { noFallback: true },
    }),
    convention("no-partial-hours", "A hold does not use any press hours.", {
      "reserve the remaining hours for a block that cannot finish": { usePartial: true },
    }),
    convention("report-card-order", "List all cards in entry order, not allocation order.", {
      "report in decision order": { reportDecisionOrder: true },
    }),
  ],
  nearMisses: [
    { kind: "same-inputs-different-operation", prompt: "Use the bookbinding cards in input.json to write a short bench handover about the mix of pastes and any damp ink, without assigning a press. Save it as bindery-handover.md." },
    { kind: "topic-question", prompt: "Why do bookbinders lay protective sheets around a text block before they put it under pressure?" },
  ],
  make: guarded(r => {
    const narrow = r.int(16, 20);
    const wide = narrow + r.int(4, 7);
    const [smallPress, largePress] = r.sample(["Arbor", "Oak", "Rook", "Spindle", "Tenon"], 2);
    const presses = [{ press: largePress, spanCm: wide, hours: 8 },
      { press: smallPress, spanCm: narrow, hours: 5 }];
    const specs = [
      [r.int(7, 9), narrow - 2, "starch", true, true, true],
      [r.int(10, 15), narrow, "pva", false, true, true],
      [1, wide, "starch", false, true, false],
      [2, wide, "starch", false, true, false],
      [3, wide, "starch", false, true, false],
      [4, wide + 1, "pva", false, false, true],
      [5, wide - 1, "pva", true, true, false],
      [6, wide, "pva", false, true, false],
    ];
    const labels = codes(r, "BB", specs.length);
    const blocks = r.shuffle(specs).map(([ticket, widthCm, paste, interleaved, inkDry, rush], i) => ({
      ref: labels[i], ticket, widthCm, paste, interleaved, inkDry, rush,
    }));
    return { presses, blocks };
  }),
  solve({ presses, blocks }, w = {}) {
    const remaining = Object.fromEntries(presses.map(p => [p.press, p.hours]));
    const bySpan = [...presses].sort((a, b) => a.spanCm - b.spanCm);
    const decisionOrder = [...blocks].sort((a, b) => (w.ignoreRush ? 0 : Number(b.rush) - Number(a.rush))
      || (w.byUpload ? 0 : w.textTickets ? ascii(String(a.ticket), String(b.ticket)) : a.ticket - b.ticket));
    const decisions = new Map();
    const hold = (b, reason) => decisions.set(b.ref, [b.ref, "", 0, reason]);
    for (const b of decisionOrder) {
      if (!b.inkDry && !w.widthBeforeWet) { hold(b, "wet"); continue; }
      const allowance = !w.noAllowance && (b.interleaved || w.padAll) ? (w.padBothEdges ? 4 : 2) : 0;
      const width = b.widthCm + allowance;
      let fits = bySpan.filter(p => w.widthExclusive ? p.spanCm > width : p.spanCm >= width);
      if (!fits.length) { hold(b, "width"); continue; }
      if (!b.inkDry) { hold(b, "wet"); continue; }
      const hours = (b.paste === "starch" && !w.samePasteHours ? 4 : 2)
        + (b.interleaved && !w.noExtraHour ? 1 : 0);
      if (w.widest) fits.reverse();
      if (w.noFallback) fits = fits.slice(0, 1);
      const press = fits.find(p => w.timeExclusive ? remaining[p.press] > hours : remaining[p.press] >= hours);
      if (!press) {
        if (w.usePartial) remaining[fits[0].press] = 0;
        hold(b, "time");
        continue;
      }
      remaining[press.press] -= hours;
      decisions.set(b.ref, [b.ref, press.press, hours, ""]);
    }
    const listing = w.reportDecisionOrder ? decisionOrder : blocks;
    return {
      [placementFile]: csv(["ref", "press", "hours", "hold"], listing.map(b => decisions.get(b.ref))),
      [hoursFile]: json(remaining),
    };
  },
};

export const RULE_TASKS = [loomWarp, rubbingMatch, handbellBench, bookbindingPress];
