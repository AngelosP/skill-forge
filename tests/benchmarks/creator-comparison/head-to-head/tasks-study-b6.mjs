// Study batch 6: science and tech operations. Seven tasks: two rule-stated, one hard and four example-driven.
// See BUILDING-TASKS.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, defineBatch, EXAMPLES_OUTRO } from './tasks-study-kit.mjs';

const count = (xs, pred) => xs.filter(pred).length;

// ---------------------------------------------------------------- 1. backup-retention (rules)
const backupRetention = {
  id: 'backup-retention',
  family: 'retention policies',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'retention-plan.csv', format: 'csv' }, { name: 'retention-summary.json', format: 'json' }],
  description: 'Apply a backup retention policy to one server\'s list of snapshots. Read input.json in the working folder. It has today (a whole day number), keepDays and keepWeeks (whole numbers) and snapshots (an array of {id, day, sizeGb}), listed in the order the snapshots were taken, so day never decreases down the list. Several snapshots can share a day. sizeGb is a whole number of gigabytes and ids are unique.\n\n'
    + 'A snapshot\'s age is today minus its day. A snapshot whose age is keepDays or less is recent and is kept; an age of exactly keepDays is still recent. Every other snapshot is older. Older snapshots are grouped into weeks: a snapshot\'s week is its day divided by 7 with the remainder dropped, so days 0 to 6 are week 0, days 7 to 13 are week 1, and so on. In each week, the newest older snapshot is kept as that week\'s weekly copy, provided its age is no more than 7 times keepWeeks (an age of exactly 7 times keepWeeks still qualifies). The newest is the one with the largest day; when several older snapshots of the week share that day, the one listed later in input.json is the newest. Only older snapshots compete for a week\'s place: a recent snapshot in the same week neither takes the place nor stops an older one from taking it. Every older snapshot that is not a weekly copy is deleted.\n\n'
    + 'Write retention-plan.csv beside input.json with the header id,action and one row per snapshot. action is keep-recent, keep-weekly or delete. List the rows newest first: by day, largest first, and among snapshots from the same day the one listed later in input.json comes first.\n\n'
    + 'Write retention-summary.json beside input.json: an object with exactly the keys kept (the number of snapshots kept, recent and weekly together), deleted (the number deleted) and freed_gb (the total sizeGb of the deleted snapshots, as a JSON number).\n\n'
    + 'Example: today is 100, keepDays 7 and keepWeeks 4. A snapshot from day 93 is 7 days old, so it is recent. A snapshot from day 92 is older, and as the newest older snapshot of week 13 (days 91 to 97) it is kept weekly, even though the recent day-93 snapshot is in the same week. A snapshot from day 72 is 28 days old, exactly 7 times keepWeeks; if no older snapshot of week 10 (days 70 to 76) is newer, it is kept weekly, and a snapshot from day 71 is then deleted.',
  scenario: 'Apply our snapshot retention policy to this server\'s backup list.',
  hint: 'retention-plan.csv and retention-summary.json',
  conventions: [
    { id: 'recent-inclusive', rule: 'A snapshot exactly keepDays old is recent.',
      wrongReadings: [{ name: 'exactly keepDays old is older', wrong: { recentExclusive: true } }] },
    { id: 'weekly-limit-inclusive', rule: 'A weekly copy exactly 7 x keepWeeks old is kept.',
      wrongReadings: [{ name: 'weekly limit exclusive', wrong: { weeklyExclusive: true } }] },
    { id: 'older-only-compete', rule: 'Only older snapshots compete for a week\'s weekly place.',
      wrongReadings: [{ name: 'a recent snapshot takes its week\'s place', wrong: { weekIncludesRecent: true } }] },
    { id: 'same-day-later-wins', rule: 'Among older snapshots sharing the newest day of a week, the one listed later wins.',
      wrongReadings: [{ name: 'the one listed first wins', wrong: { sameDayFirst: true } }] },
    { id: 'newest-first', rule: 'Rows newest first; same day, later listed first.',
      wrongReadings: [{ name: 'rows oldest first', wrong: { oldestFirst: true } }, { name: 'same day in listed order', wrong: { sameDayListed: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From the snapshot list in input.json, total the gigabytes taken each week and save the totals as weekly-usage.csv.' },
    { kind: 'topic-question', prompt: 'What is the difference between incremental and full backups, and when is each worth the storage?' },
  ],
  make: guarded(function build(r) {
    const keepDays = r.pick([7, 10, 14]), keepWeeks = r.pick([4, 5, 6]), limit = 7 * keepWeeks;
    let today; do today = r.int(150, 250); while ((today - keepDays) % 7 < 2);
    const b = today - keepDays, e = today - limit;
    const g = today - r.int(keepDays + 8, limit - 8);
    const days = [b, b - r.int(1, b % 7), e, e - r.int(1, 12), g, g, g - r.int(1, 6), today - r.int(0, keepDays - 1), today - r.int(0, keepDays - 1)];
    days.sort((x, y) => x - y);
    const ids = new Set(); while (ids.size < days.length) ids.add(`snap-${r.hex(6)}`);
    const idList = [...ids];
    return { today, keepDays, keepWeeks, snapshots: days.map((day, i) => ({ id: idList[i], day, sizeGb: r.int(18, 95) })) };
  }, 2000),
  solve(input, w = {}) {
    const L = 7 * input.keepWeeks;
    const snaps = input.snapshots.map((s, i) => ({ ...s, i, age: input.today - s.day, week: Math.floor(s.day / 7) }));
    for (const s of snaps) s.recent = w.recentExclusive ? s.age < input.keepDays : s.age <= input.keepDays;
    const best = new Map();
    for (const s of snaps) {
      if (s.recent && !w.weekIncludesRecent) continue;
      const cur = best.get(s.week);
      if (!cur || s.day > cur.day || (s.day === cur.day && !w.sameDayFirst)) best.set(s.week, s);
    }
    for (const s of snaps) {
      const weeklyOk = w.weeklyExclusive ? s.age < L : s.age <= L;
      s.action = s.recent ? 'keep-recent' : best.get(s.week) === s && weeklyOk ? 'keep-weekly' : 'delete';
    }
    const rows = [...snaps].sort((a, b) => w.oldestFirst ? (a.day - b.day) || (a.i - b.i) : (b.day - a.day) || (w.sameDayListed ? a.i - b.i : b.i - a.i));
    const deleted = snaps.filter(s => s.action === 'delete');
    return {
      'retention-plan.csv': csv(['id', 'action'], rows.map(s => [s.id, s.action])),
      'retention-summary.json': json({ kept: snaps.length - deleted.length, deleted: deleted.length, freed_gb: deleted.reduce((t, s) => t + s.sizeGb, 0) }),
    };
  },
};

// ---------------------------------------------------------------- 2. cert-renewals (rules)
const DOMAINS = ['api', 'status', 'grafana', 'ci', 'wiki', 'mail', 'vpn', 'docs', 'auth', 'assets', 'git', 'metrics', 'sso', 'cdn'].map(d => `${d}.orbitlab.io`);

const certRenewals = {
  id: 'cert-renewals',
  family: 'expiry renewals',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'renewals.csv', format: 'csv' }, { name: 'renewal-counts.json', format: 'json' }],
  description: 'Review a company\'s TLS certificate inventory and pick out the certificates that need action. Read input.json in the working folder. It has today (a whole day number) and certificates (an array of {domain, expiresDay, autoRenew}). expiresDay is the day number on which the certificate stops being valid, and autoRenew is true when the hosting platform renews that certificate by itself. Domain names are lower case. A domain can appear more than once when a newer certificate has been issued alongside an older one; two certificates for one domain never share an expiresDay.\n\n'
    + 'For each domain only the certificate with the largest expiresDay counts; any other certificate for that domain is superseded and left out, wherever it appears in the list. The days left for a certificate are its expiresDay minus today. A certificate with 0 or fewer days left is expired, so one that expires today already counts as expired; expired certificates are listed whether or not autoRenew is true. A certificate with 1 to 30 days left (30 included) needs renewing and is listed, unless autoRenew is true, in which case the platform handles it and it is not listed. Certificates with more than 30 days left are not listed.\n\n'
    + 'Write renewals.csv beside input.json with the header domain,days_left,status and one row per listed certificate. days_left is a whole number, negative for a certificate already past its expiry day; status is expired or renew. Order the rows by days_left, smallest first, so the most negative come first; rows with equal days_left go in ascending ASCII order of domain.\n\n'
    + 'Write renewal-counts.json beside input.json: an object with exactly the keys expired and renew, each the number of rows with that status (0 when there are none).\n\n'
    + 'Example: today is 400. A certificate for shop.example.net expiring on day 400 has 0 days left and is expired. One for api.example.net expiring on day 430 has 30 days left: it is listed as renew if autoRenew is false, and not listed at all if autoRenew is true. If mail.example.net appears twice, expiring on days 405 and 520, only the day-520 certificate counts, and with 120 days left it is not listed.',
  scenario: 'Our TLS certificates keep catching us out; check which ones need renewing.',
  hint: 'renewals.csv and renewal-counts.json',
  conventions: [
    { id: 'superseded-left-out', rule: 'Only the certificate with the largest expiresDay counts for a domain.',
      wrongReadings: [{ name: 'every certificate counted', wrong: { supersededKept: true } }, { name: 'the one listed later counts', wrong: { lastListed: true } }] },
    { id: 'today-expired', rule: '0 days left is expired.',
      wrongReadings: [{ name: '0 days left is renew', wrong: { todayRenew: true } }] },
    { id: 'window-inclusive', rule: '30 days left still needs renewing.',
      wrongReadings: [{ name: '30 days left not listed', wrong: { windowExclusive: true } }] },
    { id: 'auto-renew', rule: 'Auto-renewing certificates are listed only when expired.',
      wrongReadings: [{ name: 'auto-renewing certificates never listed', wrong: { autoNever: true } }, { name: 'auto-renewing certificates listed like the rest', wrong: { autoListed: true } }] },
    { id: 'row-order', rule: 'Rows by days_left ascending, equal days_left by domain.',
      wrongReadings: [{ name: 'rows by domain', wrong: { byDomain: true } }, { name: 'equal days_left in listed order', wrong: { tiesListed: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, group every domain by whether auto-renew is switched on and save the two lists as autorenew-status.json.' },
    { kind: 'topic-question', prompt: 'Why have the maximum lifetimes of TLS certificates been getting shorter over the years?' },
  ],
  make: guarded(function build(r) {
    const today = r.int(300, 700), names = r.sample(DOMAINS, 8), tie = r.int(2, 25);
    const specs = [[0, r.pick([true, false])], [30, false], [31, false], [-r.int(1, 20), true], [r.int(1, 29), true], [tie, false], [tie, false]];
    const certs = specs.map(([left, autoRenew], i) => ({ domain: names[i], expiresDay: today + left, autoRenew }));
    // A renewed domain: the newer certificate is listed before the older, nearly expired one.
    const renewed = { domain: names[7], expiresDay: today + r.int(60, 300), autoRenew: r.pick([true, false]) };
    const old = { domain: names[7], expiresDay: today + r.int(-5, 25), autoRenew: false };
    const list = r.shuffle([...certs, renewed]);
    list.splice(r.int(list.indexOf(renewed) + 1, list.length), 0, old);
    return { today, certificates: list };
  }, 2000),
  solve(input, w = {}) {
    const keep = new Map();
    input.certificates.forEach((c, i) => {
      const cur = keep.get(c.domain);
      if (w.supersededKept) keep.set(`${c.domain}\0${i}`, { ...c, i });
      else if (!cur || (w.lastListed ? true : c.expiresDay > cur.expiresDay)) keep.set(c.domain, { ...c, i });
    });
    const rows = [];
    for (const c of keep.values()) {
      const left = c.expiresDay - input.today;
      const expired = w.todayRenew ? left < 0 : left <= 0;
      if (expired) { if (!(c.autoRenew && w.autoNever)) rows.push({ ...c, left, status: 'expired' }); continue; }
      if ((w.windowExclusive ? left < 30 : left <= 30) && (!c.autoRenew || w.autoListed)) rows.push({ ...c, left, status: 'renew' });
    }
    rows.sort((a, b) => w.byDomain ? ascii(a.domain, b.domain) : (a.left - b.left) || (w.tiesListed ? a.i - b.i : ascii(a.domain, b.domain)));
    return {
      'renewals.csv': csv(['domain', 'days_left', 'status'], rows.map(c => [c.domain, c.left, c.status])),
      'renewal-counts.json': json({ expired: count(rows, c => c.status === 'expired'), renew: count(rows, c => c.status === 'renew') }),
    };
  },
};

// ---------------------------------------------------------------- 3. specimen-runs (hard)
const MIN_VOLUME = { chem: 200, hema: 100 }, STABLE_MINUTES = { chem: 120, hema: 240 };

const specimenRuns = {
  id: 'specimen-runs',
  family: 'lab queues',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'specimen-log.csv', format: 'csv' }, { name: 'run-summary.json', format: 'json' }],
  description: 'Plan the day\'s analyser runs for a hospital laboratory\'s specimen reception. Read input.json in the working folder. It has runSize (a whole number: how many specimens one analyser run holds) and specimens (an array of {specimen, test, priority, volumeUl, collectedMinute, arrivedMinute, chilled}), listed in the order reception logged them. test is "chem" for the chemistry analyser or "hema" for the haematology analyser; priority is "stat" (urgent) or "routine"; volumeUl is the specimen volume in microlitres, a whole number; collectedMinute and arrivedMinute are whole minutes after midnight, and arrivedMinute never decreases down the list; chilled is true or false. Specimen IDs are case-sensitive.\n\n'
    + 'This is the part of the reception handbook that decides what runs. Staff scan each tube at the hatch; the ward that sent it, the requesting clinician and the colour of the tube cap are recorded elsewhere and change nothing below. Both analysers are calibrated before their first run, which takes up no places in any run.\n\n'
    + 'Each logged specimen is checked in three steps. First, a specimen whose ID already appears earlier in the list is a duplicate and is rejected, whatever happened to the earlier entry, even if that one was rejected. Next comes volume: chemistry needs at least 200 microlitres and haematology at least 100, and a specimen with exactly the minimum is fine; a stat specimen needs only half its test\'s minimum (100 for chemistry, 50 for haematology). A specimen below its minimum is rejected as low-volume. Last comes stability: the specimen\'s age is arrivedMinute minus collectedMinute, chemistry specimens are stable for 120 minutes and haematology specimens for 240, and a specimen that arrives exactly at its limit is still stable. A chilled chemistry specimen is stable for twice as long, 240 minutes; chilling makes no difference to haematology specimens. A specimen older than its limit is rejected as unstable. A rejected specimen gets exactly one reason, the first of duplicate, low-volume and unstable that applies, and takes up no place in any run.\n\n'
    + 'Accepted specimens wait in a separate queue for each analyser. In each queue every stat specimen comes before every routine one; within the same priority, specimens go by arrivedMinute, earliest first, and specimens that arrived in the same minute go in ascending ASCII order of ID, not in the order they were logged. Each analyser then takes its queue runSize specimens at a time: the first runSize form run 1, the next runSize run 2, and so on. Runs are numbered separately for each analyser and labelled with the test, a hyphen and the number, for example chem-1, chem-2 and hema-1. A full run always goes ahead. The final run of an analyser may hold fewer than runSize specimens; it goes ahead only if it contains at least one stat specimen. Otherwise none of its specimens is run today: they are held for tomorrow, and that run is not counted.\n\n'
    + 'Write specimen-log.csv beside input.json with the header specimen,status,run,reason and one row per entry in input.json, in the same order (a duplicate gets its own row). status is run, held or rejected; run is the run label for a specimen that runs and empty otherwise; reason is duplicate, low-volume or unstable for a rejected specimen and empty otherwise.\n\n'
    + 'Write run-summary.json beside input.json: an object with exactly the keys runs (an object with exactly the keys chem and hema, each the number of runs that go ahead on that analyser, 0 if none), held (the number of held specimens) and rejected (an object with exactly the keys duplicate, low-volume and unstable, in that order, each the number of specimens rejected for that reason, zero included).\n\n'
    + 'Example: with runSize 3, suppose the haematology queue holds routine specimens that arrived at minutes 500, 510 and 510 and a stat specimen that arrived at 530. hema-1 holds the stat specimen, the routine from minute 500 and the lower-ID routine from minute 510. The other routine from minute 510 is alone in the final run, which has no stat specimen, so it is held and haematology has 1 run.',
  scenario: 'Plan today\'s analyser runs from the specimen reception log.',
  hint: 'specimen-log.csv and run-summary.json',
  conventions: [
    { id: 'volume-inclusive', rule: 'Exactly the minimum volume is accepted.',
      wrongReadings: [{ name: 'exactly the minimum is low-volume', wrong: { volExclusive: true } }] },
    { id: 'stat-half-volume', rule: 'Stat specimens need only half the minimum volume.',
      wrongReadings: [{ name: 'stat specimens need the full minimum', wrong: { statFullVolume: true } }] },
    { id: 'stability-inclusive', rule: 'Arriving exactly at the stability limit is stable.',
      wrongReadings: [{ name: 'exactly at the limit is unstable', wrong: { stabExclusive: true } }] },
    { id: 'chilled-chemistry-only', rule: 'Chilling doubles the limit for chemistry only.',
      wrongReadings: [{ name: 'chilling ignored', wrong: { chilledIgnored: true } }, { name: 'chilling doubles haematology too', wrong: { chilledHemaToo: true } }] },
    { id: 'duplicate-any-earlier', rule: 'An ID seen earlier is a duplicate even if the earlier entry was rejected.',
      wrongReadings: [{ name: 'duplicate only if the earlier entry was accepted', wrong: { dupOnlyIfAccepted: true } }] },
    { id: 'reason-precedence', rule: 'Reasons in the order duplicate, low-volume, unstable.',
      wrongReadings: [{ name: 'unstable before low-volume', wrong: { unstableBeforeVolume: true } }, { name: 'duplicate checked last', wrong: { dupLast: true } }] },
    { id: 'stat-first', rule: 'Stat specimens come before routine ones in a queue.',
      wrongReadings: [{ name: 'queue by arrival only', wrong: { arrivalOnly: true } }] },
    { id: 'same-minute-by-id', rule: 'Same priority and minute: ascending ASCII ID.',
      wrongReadings: [{ name: 'same minute in logged order', wrong: { tiesLogged: true } }] },
    { id: 'numbered-per-analyser', rule: 'Runs are numbered separately for each analyser.',
      wrongReadings: [{ name: 'one numbering across both analysers', wrong: { globalNumbers: true } }] },
    { id: 'partial-run', rule: 'A short final run goes ahead only with a stat specimen; otherwise it is held.',
      wrongReadings: [{ name: 'short runs always go ahead', wrong: { partialAlwaysRuns: true } }, { name: 'short runs always held', wrong: { partialAlwaysHeld: true } }] },
    { id: 'log-order', rule: 'specimen-log.csv keeps the logged order.',
      wrongReadings: [{ name: 'log rows by specimen ID', wrong: { logById: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Produce reception-delays.csv from input.json: per test type, the mean number of minutes specimens took from collection to reaching reception.' },
    { kind: 'topic-question', prompt: 'Why must some blood specimens be kept chilled on the way to a hospital laboratory while others must be kept at body temperature?' },
  ],
  make: guarded(function build(r) {
    const R = r.pick([3, 4]), ids = [];
    while (ids.length < 12) { const id = `S${r.int(1000, 9999)}`; if (!ids.includes(id)) ids.push(id); }
    const spec = (test, priority, volumeUl, age, chilled = false, specimen = ids.pop()) => ({ specimen, test, priority, volumeUl, age, chilled });
    // Haematology: R routines (the final two arrive in the same minute, logged against ID order) and a later stat.
    const routines = Array.from({ length: R - 2 }, () => spec('hema', 'routine', 10 * r.int(12, 40), r.int(20, 200), r.int(0, 2) === 0));
    routines[r.int(0, R - 3)].age = 240;
    const [small, large] = [ids.pop(), ids.pop()].sort(ascii);
    const tieSmall = spec('hema', 'routine', 10 * r.int(12, 40), r.int(20, 200), false, small);
    const tieLarge = spec('hema', 'routine', 10 * r.int(12, 40), r.int(20, 200), false, large);
    const hemaStat = spec('hema', 'stat', 10 * r.int(10, 30), r.int(10, 90));
    const hemaChilled = spec('hema', 'routine', 10 * r.int(12, 40), r.int(250, 400), true);
    const dupBFirst = r.pick(routines), dupBSecond = spec('hema', 'routine', 10 * r.int(4, 9), r.int(20, 200), false, dupBFirst.specimen);
    // Chemistry: a stat needing the half minimum and a chilled routine at exactly 200; a rejected entry logged again.
    const chemStat = spec('chem', 'stat', 10 * r.int(10, 19), r.int(10, 100));
    const chemChilled = spec('chem', 'routine', 200, r.int(121, 240), true);
    const dupAFirst = spec('chem', 'routine', 10 * r.int(12, 19), r.int(130, 200));
    const dupASecond = spec('chem', 'routine', 10 * r.int(25, 40), r.int(20, 100), false, dupAFirst.specimen);
    const seq = [...r.shuffle(routines).map(x => [x]), [tieLarge, tieSmall]];
    const where = x => seq.findIndex(u => u.includes(x));
    const insert = (x, after = -1) => seq.splice(r.int(after + 1, seq.length), 0, [x]);
    insert(chemStat); insert(chemChilled); insert(hemaChilled); insert(dupAFirst);
    insert(dupASecond, where(dupAFirst)); insert(dupBSecond, where(dupBFirst)); insert(hemaStat, where(tieSmall));
    let t = r.int(470, 560);
    const specimens = [];
    for (const unit of seq) {
      t += r.int(3, 12);
      for (const s of unit) specimens.push({ specimen: s.specimen, test: s.test, priority: s.priority, volumeUl: s.volumeUl, collectedMinute: t - s.age, arrivedMinute: t, chilled: s.chilled });
    }
    return { runSize: R, specimens };
  }, 2000),
  solve(input, w = {}) {
    const seen = new Set(), acceptedIds = new Set();
    const order = w.dupLast ? ['low-volume', 'unstable', 'duplicate'] : w.unstableBeforeVolume ? ['duplicate', 'unstable', 'low-volume'] : ['duplicate', 'low-volume', 'unstable'];
    const rows = input.specimens.map((s, i) => {
      const duplicate = w.dupOnlyIfAccepted ? acceptedIds.has(s.specimen) : seen.has(s.specimen);
      seen.add(s.specimen);
      const min = s.priority === 'stat' && !w.statFullVolume ? MIN_VOLUME[s.test] / 2 : MIN_VOLUME[s.test];
      const doubled = s.chilled && (s.test === 'chem' ? !w.chilledIgnored : Boolean(w.chilledHemaToo));
      const limit = STABLE_MINUTES[s.test] * (doubled ? 2 : 1), age = s.arrivedMinute - s.collectedMinute;
      const applies = { duplicate, 'low-volume': w.volExclusive ? s.volumeUl <= min : s.volumeUl < min, unstable: w.stabExclusive ? age >= limit : age > limit };
      const reason = order.find(k => applies[k]) ?? '';
      if (!reason) acceptedIds.add(s.specimen);
      return { ...s, i, reason, status: reason ? 'rejected' : '', run: '' };
    });
    const runs = { chem: 0, hema: 0 };
    let numbered = 0;
    for (const test of ['chem', 'hema']) {
      const rank = x => (w.arrivalOnly || x.priority === 'stat' ? 0 : 1);
      const queue = rows.filter(x => !x.reason && x.test === test)
        .sort((a, b) => (rank(a) - rank(b)) || (a.arrivedMinute - b.arrivedMinute) || (w.tiesLogged ? a.i - b.i : ascii(a.specimen, b.specimen)));
      for (let k = 0; k < queue.length; k += input.runSize) {
        const run = queue.slice(k, k + input.runSize);
        const goes = run.length === input.runSize || w.partialAlwaysRuns || (!w.partialAlwaysHeld && run.some(x => x.priority === 'stat'));
        if (!goes) { for (const x of run) x.status = 'held'; continue; }
        runs[test]++; numbered++;
        for (const x of run) { x.status = 'run'; x.run = `${test}-${w.globalNumbers ? numbered : runs[test]}`; }
      }
    }
    const log = w.logById ? [...rows].sort((a, b) => ascii(a.specimen, b.specimen) || (a.i - b.i)) : rows;
    return {
      'specimen-log.csv': csv(['specimen', 'status', 'run', 'reason'], log.map(x => [x.specimen, x.status, x.run, x.reason])),
      'run-summary.json': json({ runs, held: count(rows, x => x.status === 'held'),
        rejected: Object.fromEntries(['duplicate', 'low-volume', 'unstable'].map(k => [k, count(rows, x => x.reason === k)])) }),
    };
  },
};

// ---------------------------------------------------------------- 4. flaky-tests (examples)
const TEST_NAMES = ['api_login', 'auth_refresh', 'cache_warm', 'checkout_flow', 'db_migrate', 'email_digest', 'export_csv', 'image_resize',
  'index_rebuild', 'job_retry', 'log_rotate', 'metrics_push', 'queue_drain', 'search_suggest', 'ui_render', 'zip_export', 'net_retry', 'alpha_sync'];

const flakyTests = withBrief({
  id: 'flaky-tests',
  family: 'build pipeline results',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'flaky-tests.csv', format: 'csv' }],
  scenario: 'Find the flaky tests in this week\'s CI runs.',
  hint: 'flaky-tests.csv',
  examples: [
    { runs: [
      { commit: '3f9a1c2', test: 'api_login', outcome: 'pass' }, { commit: '3f9a1c2', test: 'ui_render', outcome: 'fail' },
      { commit: '3f9a1c2', test: 'api_login', outcome: 'fail' }, { commit: '3f9a1c2', test: 'ui_render', outcome: 'pass' },
      { commit: '3f9a1c2', test: 'db_migrate', outcome: 'fail' }, { commit: '8be04d7', test: 'db_migrate', outcome: 'pass' },
      { commit: '8be04d7', test: 'ui_render', outcome: 'fail' }, { commit: '8be04d7', test: 'api_login', outcome: 'pass' }] },
    { runs: [
      { commit: 'a17c3e0', test: 'zip_export', outcome: 'fail' }, { commit: 'a17c3e0', test: 'zip_export', outcome: 'pass' },
      { commit: 'a17c3e0', test: 'cache_warm', outcome: 'fail' }, { commit: 'a17c3e0', test: 'export_csv', outcome: 'fail' },
      { commit: 'a17c3e0', test: 'cache_warm', outcome: 'pass' }, { commit: 'c42d9b1', test: 'export_csv', outcome: 'fail' },
      { commit: 'c42d9b1', test: 'cache_warm', outcome: 'pass' }, { commit: 'c42d9b1', test: 'cache_warm', outcome: 'fail' },
      { commit: 'c42d9b1', test: 'queue_drain', outcome: 'fail' }, { commit: 'c42d9b1', test: 'queue_drain', outcome: 'fail' },
      { commit: 'c42d9b1', test: 'queue_drain', outcome: 'pass' }, { commit: 'c42d9b1', test: 'zip_export', outcome: 'fail' }] },
    { runs: [
      { commit: '5d0e6f4', test: 'net_retry', outcome: 'fail' }, { commit: '5d0e6f4', test: 'log_rotate', outcome: 'pass' },
      { commit: '5d0e6f4', test: 'net_retry', outcome: 'pass' }, { commit: '9c1b2a8', test: 'alpha_sync', outcome: 'fail' },
      { commit: '9c1b2a8', test: 'alpha_sync', outcome: 'pass' }, { commit: '9c1b2a8', test: 'log_rotate', outcome: 'pass' },
      { commit: 'e6f7a31', test: 'alpha_sync', outcome: 'fail' }, { commit: 'e6f7a31', test: 'net_retry', outcome: 'pass' },
      { commit: 'e6f7a31', test: 'net_retry', outcome: 'fail' }] },
  ],
  conventions: [
    { id: 'flaky-on-one-commit', rule: 'A test is flaky on a commit when that commit has both a pass and a fail for it; only tests flaky on some commit are listed.',
      wrongReadings: [{ name: 'a pass and a fail on any commits', wrong: { anyMix: true } },
        { name: 'an always-failing test counted as flaky on every commit it failed on', wrong: { alwaysFailFlaky: true } }] },
    { id: 'failures-everywhere', rule: 'failures counts every failed run of the test, on every commit.',
      wrongReadings: [{ name: 'failures on flaky commits only', wrong: { failsFlakyOnly: true } }, { name: 'failures counts commits with a failure', wrong: { failCommits: true } }] },
    { id: 'row-order', rule: 'Most failures first; equal failures by test name.',
      wrongReadings: [{ name: 'most flaky commits first', wrong: { byFlakyCommits: true } }, { name: 'equal failures: more flaky commits first', wrong: { tiesByFlaky: true } },
        { name: 'equal failures in first-seen order', wrong: { tiesFirstSeen: true } }, { name: 'rows by test name', wrong: { byName: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, build runs-per-commit.json giving the number of CI runs recorded against each commit.' },
    { kind: 'topic-question', prompt: 'Why do tests that depend on timing or shared state tend to fail only some of the time in CI?' },
  ],
  make: guarded(function build(r) {
    const commits = [];
    while (commits.length < 3) { const c = r.hex(7); if (!commits.includes(c)) commits.push(c); }
    const two = () => r.sample([0, 1, 2], 2), f = r.int(0, 1), [c1, d1] = two(), [c2, d2] = two(), c3 = r.int(0, 2), c4 = r.int(0, 2);
    const patterns = [
      [[f, 'fail'], [f + 1, 'pass']],                                 // fixed on a later commit: not flaky
      [[c4, 'pass'], [c4, 'fail']],
      [[c1, 'fail'], [c1, 'pass'], [d1, 'fail']],                     // flaky, plus a failure on another commit
      [[c3, 'fail'], [c3, 'fail'], [c3, 'pass']],                     // two failures on one commit
      [[c2, 'pass'], [c2, 'fail'], [d2, 'fail'], [d2, 'pass']],       // flaky on two commits
      [[r.int(0, 2), 'pass'], [r.int(0, 2), 'pass']],                // always green
      [[c1, 'fail'], [d1, 'fail']],                                   // always red: not flaky
    ];
    const names = r.sample(TEST_NAMES, patterns.length), runs = [];
    for (let k = 0; k < 3; k++) {
      const here = patterns.flatMap((p, i) => p.filter(([c]) => c === k).map(([, outcome]) => ({ commit: commits[k], test: names[i], outcome })));
      runs.push(...r.shuffle(here));
    }
    return { runs };
  }, 2000),
  solve(input, w = {}) {
    const tests = new Map();
    input.runs.forEach((x, i) => {
      if (!tests.has(x.test)) tests.set(x.test, { test: x.test, first: i, commits: new Map() });
      const t = tests.get(x.test);
      if (!t.commits.has(x.commit)) t.commits.set(x.commit, { pass: 0, fail: 0 });
      t.commits.get(x.commit)[x.outcome]++;
    });
    const rows = [...tests.values()].map(t => {
      const cs = [...t.commits.values()];
      const alwaysRed = w.alwaysFailFlaky && cs.every(c => !c.pass);
      const flaky = cs.filter(c => (c.pass || alwaysRed) && c.fail);
      const failures = w.failsFlakyOnly ? flaky.reduce((s, c) => s + c.fail, 0) : w.failCommits ? count(cs, c => c.fail) : cs.reduce((s, c) => s + c.fail, 0);
      const listed = w.anyMix ? cs.some(c => c.pass) && cs.some(c => c.fail) : flaky.length > 0;
      return { test: t.test, first: t.first, flaky: flaky.length, failures, listed };
    }).filter(t => t.listed);
    rows.sort((a, b) => w.byName ? ascii(a.test, b.test) : w.byFlakyCommits ? (b.flaky - a.flaky) || ascii(a.test, b.test)
      : (b.failures - a.failures) || (w.tiesByFlaky ? b.flaky - a.flaky : 0) || (w.tiesFirstSeen ? a.first - b.first : ascii(a.test, b.test)));
    return { 'flaky-tests.csv': csv(['test', 'flaky_commits', 'failures'], rows.map(t => [t.test, t.flaky, t.failures])) };
  },
}, 'A CI pipeline runs the same test suite several times on each commit, and the team wants to know which tests are flaky. Read input.json in the working folder. It has runs, an array of {commit, test, outcome}, listed as the runs happened; commit is a short commit hash, test is a test name and outcome is "pass" or "fail". Write flaky-tests.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. disk-alerts (examples)
const HOSTS = ['web-01', 'web-02', 'db-01', 'db-02', 'cache-01', 'build-03', 'ci-05', 'log-02', 'mail-01', 'gpu-01', 'nfs-02', 'app-04', 'api-03', 'queue-01'];

const diskAlerts = withBrief({
  id: 'disk-alerts',
  family: 'capacity alerts',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'disk-alerts.csv', format: 'csv' }],
  scenario: 'Check which servers need a disk space alert right now.',
  hint: 'disk-alerts.csv',
  examples: [
    { readings: [
      { host: 'web-03', minute: 0, usedPercent: 72 }, { host: 'db-01', minute: 0, usedPercent: 93 },
      { host: 'cache-02', minute: 5, usedPercent: 80 }, { host: 'web-03', minute: 5, usedPercent: 86 },
      { host: 'log-04', minute: 5, usedPercent: 79 }, { host: 'db-01', minute: 10, usedPercent: 84 }] },
    { readings: [
      { host: 'mail-01', minute: 0, usedPercent: 88 }, { host: 'build-07', minute: 0, usedPercent: 95 },
      { host: 'ci-05', minute: 0, usedPercent: 85 }, { host: 'mail-01', minute: 15, usedPercent: 90 },
      { host: 'build-07', minute: 15, usedPercent: 61 }, { host: 'ci-05', minute: 15, usedPercent: 89 },
      { host: 'app-02', minute: 15, usedPercent: 89 }] },
    { readings: [
      { host: 'gpu-01', minute: 0, usedPercent: 97 }, { host: 'nfs-02', minute: 0, usedPercent: 40 },
      { host: 'gpu-01', minute: 30, usedPercent: 91 }, { host: 'nfs-02', minute: 30, usedPercent: 88 },
      { host: 'nfs-02', minute: 60, usedPercent: 91 }] },
  ],
  conventions: [
    { id: 'current-reading', rule: 'Each host is judged by its most recent reading.',
      wrongReadings: [{ name: 'highest reading', wrong: { useHighest: true } }, { name: 'earliest reading', wrong: { useFirst: true } }] },
    { id: 'levels-inclusive', rule: '80 or more is warning; 90 or more is critical.',
      wrongReadings: [{ name: 'levels start above 80 and 90', wrong: { exclusive: true } }] },
    { id: 'quiet-hosts-left-out', rule: 'Hosts below 80 are not listed.',
      wrongReadings: [{ name: 'quiet hosts listed as ok', wrong: { listOk: true } }] },
    { id: 'row-order', rule: 'Fullest first; equal used_percent by host name.',
      wrongReadings: [{ name: 'rows by host name', wrong: { byHost: true } }, { name: 'equal used_percent in first-seen order', wrong: { tiesFirstSeen: true } },
        { name: 'equal used_percent: most recently reported first', wrong: { tiesRecentFirst: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the readings in input.json, draw each server\'s used space over time as a small text chart and save it as usage-trend.md.' },
    { kind: 'topic-question', prompt: 'What usually fills up a server\'s disk unexpectedly, and how can old log files be kept in check?' },
  ],
  make: guarded(function build(r) {
    const hosts = r.sample(HOSTS, 6), tie = r.pick([r.int(81, 89), r.int(91, 98)]), step = r.pick([5, 10, 15]);
    const finals = [80, 90, r.int(55, 79), r.int(50, 78), tie, tie];
    const byRound = [[], [], [], []];
    hosts.forEach((host, i) => {
      const rounds = r.sample([0, 1, 2, 3], i === 3 ? r.int(2, 3) : r.int(1, 3)).sort((a, b) => a - b);
      rounds.forEach((round, k) => {
        const last = k === rounds.length - 1;
        const value = last ? finals[i] : i === 3 && k === 0 ? r.int(90, 99) : r.int(40, 99);
        byRound[round].push({ host, minute: round * step, usedPercent: value });
      });
    });
    return { readings: byRound.flatMap(x => r.shuffle(x)) };
  }, 2000),
  solve(input, w = {}) {
    const hosts = new Map();
    input.readings.forEach((x, i) => {
      if (!hosts.has(x.host)) hosts.set(x.host, { host: x.host, first: i, values: [] });
      hosts.get(x.host).values.push(x.usedPercent);
      hosts.get(x.host).lastAt = i;
    });
    const rows = [...hosts.values()].map(h => {
      const v = w.useHighest ? Math.max(...h.values) : w.useFirst ? h.values[0] : h.values.at(-1);
      const level = (w.exclusive ? v > 90 : v >= 90) ? 'critical' : (w.exclusive ? v > 80 : v >= 80) ? 'warning' : 'ok';
      return { ...h, v, level };
    }).filter(h => h.level !== 'ok' || w.listOk);
    rows.sort((a, b) => w.byHost ? ascii(a.host, b.host) : (b.v - a.v) || (w.tiesRecentFirst ? b.lastAt - a.lastAt : 0) || (w.tiesFirstSeen ? a.first - b.first : ascii(a.host, b.host)));
    return { 'disk-alerts.csv': csv(['host', 'level', 'used_percent'], rows.map(h => [h.host, h.level, h.v])) };
  },
}, 'A monitoring agent reports how full each server\'s data disk is, and the operations team wants a list of disk alerts. Read input.json in the working folder. It has readings, an array of {host, minute, usedPercent}, listed as they arrived; minute counts minutes since monitoring began and usedPercent is a whole number from 0 to 100. Write disk-alerts.csv beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. pager-rota (examples)
const ENGINEERS = ['maya', 'tom', 'li', 'ravi', 'ana', 'joe', 'kim', 'sam', 'eve', 'omar', 'nina', 'paul', 'zoe', 'ivan', 'rosa', 'dan'];
const SERVICES = ['payments', 'search', 'auth', 'queue', 'dns', 'storage', 'mail', 'metrics', 'web', 'db'];

const pagerRota = withBrief({
  id: 'pager-rota',
  family: 'escalation rotas',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'pages.csv', format: 'csv' }, { name: 'page-load.json', format: 'json' }],
  scenario: 'Work out who got paged for each alert during the overnight on-call watch.',
  hint: 'pages.csv and page-load.json',
  examples: [
    { rota: ['maya', 'tom', 'li'], alerts: [
      { id: 'AL-201', service: 'db', minute: 0 }, { id: 'AL-202', service: 'web', minute: 4 }, { id: 'AL-203', service: 'db', minute: 10 },
      { id: 'AL-204', service: 'db', minute: 21 }, { id: 'AL-205', service: 'web', minute: 30 }] },
    { rota: ['ravi', 'ana', 'joe', 'kim'], alerts: [
      { id: 'AL-310', service: 'queue', minute: 0 }, { id: 'AL-311', service: 'queue', minute: 8 }, { id: 'AL-312', service: 'queue', minute: 16 },
      { id: 'AL-313', service: 'auth', minute: 30 }, { id: 'AL-314', service: 'auth', minute: 39 }] },
    { rota: ['sam', 'eve'], alerts: [
      { id: 'AL-420', service: 'dns', minute: 5 }, { id: 'AL-421', service: 'mail', minute: 6 }, { id: 'AL-422', service: 'dns', minute: 12 },
      { id: 'AL-423', service: 'storage', minute: 13 }, { id: 'AL-424', service: 'mail', minute: 20 }] },
  ],
  conventions: [
    { id: 'one-rotation', rule: 'Each new page goes to the next engineer in the rota, across all services, wrapping round.',
      wrongReadings: [{ name: 'each service has its own rotation', wrong: { perService: true } }] },
    { id: 'repeat-joins-page', rule: 'An alert within 10 minutes (10 included) of its service\'s previous alert joins that page: same engineer, the rota does not move.',
      wrongReadings: [{ name: 'exactly 10 minutes is a new page', wrong: { groupExclusive: true } }, { name: 'measured from the page\'s opening alert', wrong: { fromGroupStart: true } },
        { name: 'another service\'s alert in between breaks the page', wrong: { interleaveBreaks: true } }, { name: 'a joined alert still uses up a turn', wrong: { groupAdvances: true } }] },
    { id: 'load-counts-pages', rule: 'page-load counts pages, not alerts.',
      wrongReadings: [{ name: 'load counts alerts', wrong: { countAlerts: true } }] },
    { id: 'load-every-engineer', rule: 'page-load has a key for every rota engineer, 0 included.',
      wrongReadings: [{ name: 'engineers without pages left out', wrong: { omitZero: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Write alerts-by-service.csv from input.json with one line per service and the number of alerts it raised.' },
    { kind: 'topic-question', prompt: 'How long should one person\'s on-call stint last before handing over, to keep a small team from burning out?' },
  ],
  make: guarded(function build(r) {
    const rota = r.sample(ENGINEERS, 5), [s1, s2, s3] = r.sample(SERVICES, 3), t0 = r.int(0, 15);
    const a = [t0, t0 + 10, t0 + 10 + r.int(5, 9)];
    a.push(a[2] + r.int(11, 20));
    const b0 = t0 + r.int(1, 9), items = [...a.map(minute => ({ service: s1, minute })), { service: s2, minute: b0 }, { service: s2, minute: b0 + r.int(3, 10) }];
    if (r.int(0, 1)) items.push({ service: s3, minute: r.int(0, a[3] + 10) });
    if (new Set(items.map(x => x.minute)).size < items.length) return build(r);
    items.sort((x, y) => x.minute - y.minute);
    let n = r.int(100, 800);
    return { rota, alerts: items.map(x => ({ id: `AL-${n += r.int(1, 9)}`, service: x.service, minute: x.minute })) };
  }, 2000),
  solve(input, w = {}) {
    const rota = input.rota, turns = new Map(), open = new Map(), pages = [], rows = [];
    const take = service => { const key = w.perService ? service : ''; const k = turns.get(key) ?? 0; turns.set(key, k + 1); return rota[k % rota.length]; };
    let previous = null;
    for (const a of input.alerts) {
      const o = open.get(a.service);
      let joins = false;
      if (o) {
        const gap = a.minute - (w.fromGroupStart ? o.start : o.minute);
        joins = (w.groupExclusive ? gap < 10 : gap <= 10) && !(w.interleaveBreaks && previous !== a.service);
      }
      if (joins) { o.minute = a.minute; o.page.alerts++; rows.push([a.id, o.page.engineer]); if (w.groupAdvances) take(a.service); }
      else {
        const page = { engineer: take(a.service), alerts: 1 };
        pages.push(page); open.set(a.service, { page, start: a.minute, minute: a.minute }); rows.push([a.id, page.engineer]);
      }
      previous = a.service;
    }
    const load = rota.map(e => [e, pages.filter(p => p.engineer === e).reduce((s, p) => s + (w.countAlerts ? p.alerts : 1), 0)])
      .filter(([, n]) => n > 0 || !w.omitZero);
    return { 'pages.csv': csv(['alert', 'engineer'], rows), 'page-load.json': json(Object.fromEntries(load)) };
  },
}, 'An operations team pages its on-call engineers when monitoring raises alerts. Read input.json in the working folder. It has rota, the names of the engineers taking part, and alerts, an array of {id, service, minute}, listed as they came in; minute counts minutes since the watch began, and no two alerts share a minute. Write pages.csv and page-load.json beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. telescope-slots (examples)
const TARGETS = ['M31', 'M42', 'M13', 'M57', 'M81', 'M101', 'NGC 7000', 'NGC 891', 'NGC 253', 'IC 434', 'Vega', 'Deneb', 'Altair', 'Rigel',
  'Capella', 'Sirius', 'Mizar', 'Polaris', 'Arcturus', 'Betelgeuse', 'Spica', 'Antares'];

const telescopeSlots = withBrief({
  id: 'telescope-slots',
  family: 'instrument scheduling',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'observing-plan.csv', format: 'csv' }, { name: 'not-scheduled.json', format: 'json' }],
  scenario: 'Plan tonight\'s observing queue for the telescope.',
  hint: 'observing-plan.csv and not-scheduled.json',
  examples: [
    { nightMinutes: 300, requests: [
      { target: 'M31', priority: 2, minutes: 120 }, { target: 'NGC 7000', priority: 1, minutes: 90 },
      { target: 'Vega', priority: 3, minutes: 60 }, { target: 'M42', priority: 1, minutes: 100 }] },
    { nightMinutes: 240, requests: [
      { target: 'Rigel', priority: 2, minutes: 60 }, { target: 'Deneb', priority: 1, minutes: 120 }, { target: 'Altair', priority: 1, minutes: 60 }] },
    { nightMinutes: 200, requests: [
      { target: 'Capella', priority: 1, minutes: 80 }, { target: 'Arcturus', priority: 2, minutes: 60 }, { target: 'Mizar', priority: 3, minutes: 70 },
      { target: 'Sirius', priority: 1, minutes: 90 }, { target: 'Spica', priority: 2, minutes: 40 }, { target: 'Polaris', priority: 3, minutes: 30 }] },
  ],
  conventions: [
    { id: 'priority-one-leads', rule: 'Priority 1 is scheduled before 2, and 2 before 3.',
      wrongReadings: [{ name: 'priority 3 leads', wrong: { highNumberFirst: true } }] },
    { id: 'equal-priority-submitted', rule: 'Equal priority keeps the submitted order.',
      wrongReadings: [{ name: 'equal priority: shortest first', wrong: { tiesShortest: true } }, { name: 'equal priority by target name', wrong: { tiesByName: true } }] },
    { id: 'skip-and-continue', rule: 'A request that does not fit in the time left is skipped and later ones are still tried.',
      wrongReadings: [{ name: 'stop at the first request that does not fit', wrong: { stopAtMisfit: true } }] },
    { id: 'exact-fit', rule: 'A request ending exactly at nightMinutes fits.',
      wrongReadings: [{ name: 'must end before nightMinutes', wrong: { exclusiveEnd: true } }] },
    { id: 'not-scheduled-submitted', rule: 'not-scheduled.json lists targets in submitted order.',
      wrongReadings: [{ name: 'in the order they were tried (highest priority first)', wrong: { skippedTried: true } },
        { name: 'lowest priority first', wrong: { skippedLowFirst: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using input.json, total the requested observing minutes for each priority level and save the totals as demand-by-priority.json.' },
    { kind: 'topic-question', prompt: 'Why do observatories prefer to observe a target when it is high in the sky rather than near the horizon?' },
  ],
  make: guarded(function build(r) {
    const n = r.int(6, 7), requests = r.sample(TARGETS, n).map(target => ({ target, priority: r.int(1, 3), minutes: 10 * r.int(3, 15) }));
    const tried = requests.map((q, i) => ({ ...q, i })).sort((a, b) => (a.priority - b.priority) || (a.i - b.i));
    const j = r.int(1, n - 3);
    const nightMinutes = tried.slice(0, j).reduce((s, q) => s + q.minutes, 0) + tried[j + 1].minutes;
    return { nightMinutes, requests };
  }, 2000),
  solve(input, w = {}) {
    const tried = input.requests.map((q, i) => ({ ...q, i })).sort((a, b) => (w.highNumberFirst ? b.priority - a.priority : a.priority - b.priority)
      || (w.tiesShortest ? a.minutes - b.minutes : 0) || (w.tiesByName ? ascii(a.target, b.target) : 0) || (a.i - b.i));
    const plan = [], skipped = [];
    let t = 0, stopped = false;
    for (const q of tried) {
      const end = t + q.minutes;
      if (!stopped && (w.exclusiveEnd ? end < input.nightMinutes : end <= input.nightMinutes)) { plan.push([q.target, t, end]); t = end; }
      else { skipped.push(q); if (w.stopAtMisfit) stopped = true; }
    }
    if (w.skippedLowFirst) skipped.sort((a, b) => (b.priority - a.priority) || (a.i - b.i));
    else if (!w.skippedTried) skipped.sort((a, b) => a.i - b.i);
    return { 'observing-plan.csv': csv(['target', 'start', 'end'], plan), 'not-scheduled.json': json(skipped.map(q => q.target)) };
  },
}, 'A small observatory fills each night with observing requests from its users. Read input.json in the working folder. It has nightMinutes, the length of tonight\'s dark period in minutes, and requests, an array of {target, priority, minutes}, listed as they were submitted; priority is 1, 2 or 3, minutes is the observing time requested, and target names are unique. Write observing-plan.csv and not-scheduled.json beside input.json. '
  + EXAMPLES_OUTRO);

const B = defineBatch({
  batch: 6,
  tasks: [backupRetention, certRenewals, specimenRuns, flakyTests, diskAlerts, pagerRota, telescopeSlots],
  topicWords: ['telescope', 'on-call', 'flaky', 'disk', 'tls', 'snapshot', 'reagent', 'specimen', 'centrifuge', 'analyser'],
});
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
