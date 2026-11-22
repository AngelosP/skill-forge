// Twelve fresh file-writing tasks. Each has a public brief (what the skill author sees), a seeded
// case generator (private input) and a deterministic oracle (exact expected output files).
// Every input is a single input.json; outputs are JSON, CSV or structured Markdown.
import { createHash } from 'node:crypto';

const json = v => JSON.stringify(v, null, 2) + '\n';
const csv = (header, rows) => [header.join(','), ...rows.map(r => r.join(','))].join('\n') + '\n';
const md = lines => lines.join('\n') + '\n';
const ascii = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const pad = (n, w = 2) => String(n).padStart(w, '0');
// Exact decimal text for an integer number of hundredths.
export function hundredths(n) {
  const sign = n < 0 ? '-' : '', a = Math.abs(n);
  return `${sign}${Math.floor(a / 100)}.${pad(a % 100)}`;
}
// Round num/den half up, for nonnegative integers.
export function roundHalfUp(num, den) {
  if (typeof num === 'bigint' || typeof den === 'bigint') return (2n * BigInt(num) + BigInt(den)) / (2n * BigInt(den));
  return Math.floor((2 * num + den) / (2 * den));
}

/** Deterministic generator from a hex/string seed: SHA-256 in counter mode. */
export function generator(seed) {
  let counter = 0, pool = [];
  const next = () => {
    if (!pool.length) {
      const h = createHash('sha256').update(`${seed}\0${counter++}`).digest();
      for (let i = 0; i < 32; i += 4) pool.push(h.readUInt32BE(i));
    }
    return pool.shift();
  };
  const int = (lo, hi) => lo + (next() % (hi - lo + 1));
  const pick = xs => xs[int(0, xs.length - 1)];
  const shuffle = xs => { const o = [...xs]; for (let i = o.length - 1; i > 0; i--) { const j = int(0, i); [o[i], o[j]] = [o[j], o[i]]; } return o; };
  const hex = n => Array.from({ length: n }, () => '0123456789abcdef'[int(0, 15)]).join('');
  const sample = (xs, n) => shuffle(xs).slice(0, n);
  return { int, pick, shuffle, hex, sample };
}
const FIRST = ['avery', 'blake', 'casey', 'devon', 'emery', 'finley', 'harper', 'jordan', 'kendall', 'logan', 'morgan', 'parker', 'quinn', 'reese', 'sawyer', 'tatum'];
const WORDS = ['draft', 'review', 'budget', 'vendor', 'roadmap', 'survey', 'audit', 'launch', 'invoice', 'backlog', 'contract', 'onboarding', 'pricing', 'archive', 'forecast', 'checklist'];
const VERBS = ['update', 'send', 'check', 'prepare', 'share', 'confirm', 'schedule', 'collect'];
const people = (r, n) => r.sample(FIRST, n).map(f => `${f}-${r.hex(3)}`);
const date = (r, month = r.int(1, 12)) => `2027-${pad(month)}-${pad(r.int(1, 28))}`;

// ---------------------------------------------------------------- 1. shift-payroll
const shiftPayroll = {
  id: 'shift-payroll',
  outputs: [{ name: 'payroll.csv', format: 'csv' }, { name: 'payroll-totals.json', format: 'json' }],
  description: 'Compute gross pay from a week of shift records. Read input.json in the working folder: {rates:{employee:centsPerHour},shifts:[{employee,date,start,end,breakMinutes}]}. date is YYYY-MM-DD, start and end are HH:MM on the same day with end after start, breakMinutes is unpaid. Worked minutes per shift = end - start - breakMinutes. Add all of an employee\'s worked minutes on the same date together first; on each date, the first 480 minutes are regular time and any minutes beyond 480 are overtime. Overtime pays 1.5 times the hourly rate. For each employee, gross pay in cents = (regularMinutes x rate + overtimeMinutes x rate x 1.5) / 60, summed over the week first and only then rounded half up to a whole cent. Write payroll.csv beside input.json with header employee,regular_hours,overtime_hours,gross_pay and one row per employee in rates, sorted by employee name in ascending ASCII order; hours have exactly 2 decimals and gross_pay is dollars with exactly 2 decimals. Also write payroll-totals.json: {employees,regular_hours,overtime_hours,gross_pay} with JSON numbers summing the rows (gross_pay as the sum of the rounded employee amounts, in dollars).',
  scenario: 'Run this week\'s payroll from the shift log.',
  hint: 'payroll.csv (employee,regular_hours,overtime_hours,gross_pay) and payroll-totals.json ({employees,regular_hours,overtime_hours,gross_pay})',
  make(r) {
    const names = people(r, r.int(3, 4)), rates = {}, shifts = [];
    const time = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
    names.forEach((e, i) => {
      rates[e] = r.int(60, 140) * 25;
      const days = r.sample([1, 2, 3, 4, 5, 6, 7], r.int(2, 3));
      days.forEach((d, k) => {
        const day = `2027-03-${pad(d)}`, start = r.int(24, 40) * 15, len = r.int(16, 40) * 15;
        shifts.push({ employee: e, date: day, start: time(start), end: time(start + len), breakMinutes: r.pick([0, 15, 30, 45]) });
        if (k === 0 && (i % 2 === 0)) { // split shift on the same date, pushing the day into overtime
          const s2 = start + len + 60, l2 = r.int(16, 20) * 15;
          shifts.push({ employee: e, date: day, start: time(s2), end: time(Math.min(s2 + l2, 23 * 60 + 45)), breakMinutes: 0 });
        }
      });
    });
    return { rates, shifts: r.shuffle(shifts) };
  },
  solve(input) {
    const minutes = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
    const days = new Map();
    for (const s of input.shifts) {
      const k = `${s.employee}\0${s.date}`;
      days.set(k, (days.get(k) ?? 0) + minutes(s.end) - minutes(s.start) - s.breakMinutes);
    }
    const rows = [], totals = { employees: 0, reg: 0, ot: 0, cents: 0 };
    for (const e of Object.keys(input.rates).sort(ascii)) {
      let reg = 0, ot = 0;
      for (const [k, m] of days) if (k.split('\0')[0] === e) { reg += Math.min(480, m); ot += Math.max(0, m - 480); }
      const rate = input.rates[e], cents = roundHalfUp(rate * (2 * reg + 3 * ot), 120);
      rows.push([e, hundredths(reg * 100 / 60), hundredths(ot * 100 / 60), hundredths(cents)]);
      totals.employees++; totals.reg += reg; totals.ot += ot; totals.cents += cents;
    }
    return {
      'payroll.csv': csv(['employee', 'regular_hours', 'overtime_hours', 'gross_pay'], rows),
      'payroll-totals.json': json({ employees: totals.employees, regular_hours: Number(hundredths(totals.reg * 100 / 60)),
        overtime_hours: Number(hundredths(totals.ot * 100 / 60)), gross_pay: Number(hundredths(totals.cents)) }),
    };
  },
};

// ---------------------------------------------------------------- 2. reorder-plan
const reorderPlan = {
  id: 'reorder-plan',
  outputs: [{ name: 'reorder.json', format: 'json' }, { name: 'reorder-summary.md', format: 'md' }],
  description: 'Plan stock reorders for a small warehouse. Read input.json in the working folder: {safetyDays,coverDays,items:[{sku,onHand,onOrder,dailyUse,leadDays,packSize}]} (all integers except sku). For each item: position = onHand + onOrder; reorderPoint = dailyUse x (leadDays + safetyDays). Order only when position is AT OR BELOW reorderPoint. The target is reorderPoint + dailyUse x coverDays; order the smallest whole number of packs that brings position to at least the target (packs = ceil((target - position) / packSize)), units = packs x packSize. Write reorder.json beside input.json: a JSON array of {sku,packs,units} for ordered items only, sorted by sku in ascending ASCII order. Also write reorder-summary.md with exactly this structure: a line "# Reorder summary", a line "- Items to order: N", a line "- Total units: U", then a Markdown table with header "| SKU | Packs | Units |", a separator row, and one row per ordered item in the same order as reorder.json.',
  scenario: 'Work out what the warehouse needs to reorder this week.',
  hint: 'reorder.json (array of {sku,packs,units}) and reorder-summary.md (heading, item and unit counts, and a | SKU | Packs | Units | table)',
  make(r) {
    const items = [];
    const n = r.int(6, 8);
    for (let i = 0; i < n; i++) {
      const dailyUse = r.int(2, 30), leadDays = r.int(2, 9), packSize = r.pick([6, 10, 12, 24, 50]);
      items.push({ sku: `SKU-${r.hex(5).toUpperCase()}`, dailyUse, leadDays, packSize, kind: i % 3 });
    }
    const safetyDays = r.int(1, 4), coverDays = r.int(5, 14);
    return { safetyDays, coverDays, items: r.shuffle(items.map(({ kind, ...it }, i) => {
      const point = it.dailyUse * (it.leadDays + safetyDays);
      // kind 0: below the point; 1: exactly at it (orders); 2: comfortably above (no order)
      const position = i === 1 ? point : kind === 0 ? r.int(0, point - 1) : kind === 1 ? point : point + r.int(1, 40);
      const onOrder = r.int(0, Math.floor(position / 3));
      return { sku: it.sku, onHand: position - onOrder, onOrder, dailyUse: it.dailyUse, leadDays: it.leadDays, packSize: it.packSize };
    })) };
  },
  solve(input) {
    const orders = [];
    for (const it of [...input.items].sort((a, b) => ascii(a.sku, b.sku))) {
      const position = it.onHand + it.onOrder, point = it.dailyUse * (it.leadDays + input.safetyDays);
      if (position > point) continue;
      const target = point + it.dailyUse * input.coverDays, packs = Math.ceil((target - position) / it.packSize);
      orders.push({ sku: it.sku, packs, units: packs * it.packSize });
    }
    return {
      'reorder.json': json(orders),
      'reorder-summary.md': md(['# Reorder summary', '', `- Items to order: ${orders.length}`,
        `- Total units: ${orders.reduce((a, o) => a + o.units, 0)}`, '', '| SKU | Packs | Units |', '| --- | --- | --- |',
        ...orders.map(o => `| ${o.sku} | ${o.packs} | ${o.units} |`)]),
    };
  },
};

// ---------------------------------------------------------------- 3. course-grades
const courseGrades = {
  id: 'course-grades',
  outputs: [{ name: 'grades.csv', format: 'csv' }, { name: 'grade-distribution.json', format: 'json' }],
  description: 'Compute final course grades. Read input.json in the working folder: {categories:[{name,weight,dropLowest}],scores:[{student,category,item,earned,possible}]}. Weights are whole percentages summing to 100. Within each student\'s category, first drop the dropLowest items with the lowest earned/possible ratio (on a tie, drop the item listed earlier in scores). The category score is the sum of earned divided by the sum of possible over the remaining items. The final percent is the sum over categories of weight x categoryScore, rounded half up to exactly 1 decimal (use exact arithmetic, not floating point, for the half). Letter from the ROUNDED percent: A at 90.0 or above, B at 80.0, C at 70.0, D at 60.0, otherwise F. Write grades.csv beside input.json with header student,final_percent,letter, one row per student sorted by student in ascending ASCII order. Also write grade-distribution.json: {"A":n,"B":n,"C":n,"D":n,"F":n} with all five keys.',
  scenario: 'Produce the end-of-term grade sheet for this class.',
  hint: 'grades.csv (student,final_percent,letter) and grade-distribution.json ({A,B,C,D,F} counts)',
  make(r) {
    const students = people(r, r.int(4, 6));
    const w1 = r.int(3, 5) * 10, w2 = r.int(2, 4) * 10;
    const categories = [{ name: 'homework', weight: w1, dropLowest: 1 }, { name: 'quizzes', weight: w2, dropLowest: r.int(0, 1) },
      { name: 'exam', weight: 100 - w1 - w2, dropLowest: 0 }];
    const items = { homework: r.int(3, 5), quizzes: r.int(2, 4), exam: 1 }, possible = {};
    for (const c of categories) possible[c.name] = Array.from({ length: items[c.name] }, () => r.pick([10, 20, 25, 40, 50]));
    const scores = [];
    for (const s of students) {
      const skill = r.int(45, 100);
      for (const c of categories) possible[c.name].forEach((p, i) => {
        const earned = Math.max(0, Math.min(p, Math.round(p * (skill + r.int(-25, 15)) / 100)));
        scores.push({ student: s, category: c.name, item: `${c.name}-${i + 1}`, earned, possible: p });
      });
    }
    return { categories, scores };
  },
  solve(input) {
    const rows = [], dist = { A: 0, B: 0, C: 0, D: 0, F: 0 };
    const students = [...new Set(input.scores.map(s => s.student))].sort(ascii);
    for (const st of students) {
      let num = 0n, den = 1n;
      for (const c of input.categories) {
        const list = input.scores.filter(s => s.student === st && s.category === c.name);
        const order = list.map((s, i) => ({ s, i })).sort((a, b) =>
          (a.s.earned * b.s.possible - b.s.earned * a.s.possible) || (a.i - b.i));
        const dropped = new Set(order.slice(0, c.dropLowest).map(x => x.i));
        const kept = list.filter((_, i) => !dropped.has(i));
        const e = BigInt(kept.reduce((a, s) => a + s.earned, 0)), p = BigInt(kept.reduce((a, s) => a + s.possible, 0));
        num = num * p + BigInt(c.weight) * e * den; den *= p;
      }
      const tenths = Number(roundHalfUp(num * 10n, den));
      const letter = tenths >= 900 ? 'A' : tenths >= 800 ? 'B' : tenths >= 700 ? 'C' : tenths >= 600 ? 'D' : 'F';
      dist[letter]++;
      rows.push([st, `${Math.floor(tenths / 10)}.${tenths % 10}`, letter]);
    }
    return { 'grades.csv': csv(['student', 'final_percent', 'letter'], rows), 'grade-distribution.json': json(dist) };
  },
};

// ---------------------------------------------------------------- 4. league-table
const leagueTable = {
  id: 'league-table',
  outputs: [{ name: 'standings.csv', format: 'csv' }],
  description: 'Build a sports league table. Read input.json in the working folder: {teams:[name],matches:[{home,away,homeGoals,awayGoals}]}. A win is 3 points, a draw 1, a loss 0. Include every team in teams, even with no matches played. Rank by points (high first), then goal difference (goals for minus goals against, high first), then goals for (high first), then team name in ascending ASCII order; positions are 1, 2, 3... with no shared positions. Write standings.csv beside input.json with header position,team,played,won,drawn,lost,goals_for,goals_against,goal_difference,points and one row per team in rank order.',
  scenario: 'Publish the current league standings from these results.',
  hint: 'standings.csv (position,team,played,won,drawn,lost,goals_for,goals_against,goal_difference,points)',
  make(r) {
    const teams = r.sample(['Harbor', 'Granite', 'Meadow', 'Cinder', 'Falcon', 'Juniper', 'Lantern', 'Orchard', 'Quarry', 'Willow'], r.int(5, 6))
      .map(t => `${t} ${r.pick(['Rovers', 'United', 'Athletic', 'Wanderers', 'City'])} ${r.hex(2).toUpperCase()}`);
    const pairs = [];
    for (let i = 0; i < teams.length - 1; i++) for (let j = i + 1; j < teams.length - 1; j++) pairs.push([teams[i], teams[j]]);
    const matches = r.sample(pairs, Math.min(pairs.length, r.int(6, 9))).map(([a, b]) => {
      const [home, away] = r.int(0, 1) ? [a, b] : [b, a];
      return { home, away, homeGoals: r.int(0, 4), awayGoals: r.int(0, 3) };
    });
    // A guaranteed tie on points and goal difference that only goals-for or the name can break.
    const [t1, t2] = [teams[0], teams[1]];
    matches.push({ home: t1, away: t2, homeGoals: 2, awayGoals: 2 });
    return { teams: r.shuffle(teams), matches };
  },
  solve(input) {
    const t = new Map(input.teams.map(n => [n, { team: n, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }]));
    for (const m of input.matches) {
      const h = t.get(m.home), a = t.get(m.away);
      h.p++; a.p++; h.gf += m.homeGoals; h.ga += m.awayGoals; a.gf += m.awayGoals; a.ga += m.homeGoals;
      if (m.homeGoals > m.awayGoals) { h.w++; a.l++; h.pts += 3; } else if (m.homeGoals < m.awayGoals) { a.w++; h.l++; a.pts += 3; }
      else { h.d++; a.d++; h.pts++; a.pts++; }
    }
    const rows = [...t.values()].sort((x, y) => (y.pts - x.pts) || ((y.gf - y.ga) - (x.gf - x.ga)) || (y.gf - x.gf) || ascii(x.team, y.team));
    return { 'standings.csv': csv(['position', 'team', 'played', 'won', 'drawn', 'lost', 'goals_for', 'goals_against', 'goal_difference', 'points'],
      rows.map((x, i) => [i + 1, x.team, x.p, x.w, x.d, x.l, x.gf, x.ga, x.gf - x.ga, x.pts])) };
  },
};

// ---------------------------------------------------------------- 5. loan-schedules
const loanSchedules = {
  id: 'loan-schedules',
  outputs: input => [...input.loans.map(l => ({ name: `schedule-${l.id}.csv`, format: 'csv' })), { name: 'loans-summary.json', format: 'json' }],
  description: 'Write repayment schedules for simple monthly loans. Read input.json in the working folder: {loans:[{id,principalCents,monthlyRateBp,paymentCents}]}. monthlyRateBp is the monthly interest rate in basis points (50 = 0.50% per month). Each month, starting at month 1 with balance = principalCents: interest = balance x monthlyRateBp / 10000 rounded half up to a whole cent. If balance + interest is at most paymentCents, this is the final month: payment = balance + interest, principal = balance, new balance 0. Otherwise payment = paymentCents, principal = payment - interest, new balance = balance - principal. For EACH loan write schedule-<id>.csv beside input.json (one file per loan, id exactly as given) with header month,payment,interest,principal,balance and one row per month, amounts in dollars with exactly 2 decimals (balance is the balance after that month). Also write loans-summary.json: a JSON array of {id,months,total_interest} sorted by id in ascending ASCII order, total_interest as a JSON number in dollars.',
  scenario: 'Prepare the repayment schedules for these customer loans.',
  hint: 'one schedule-<id>.csv per loan (month,payment,interest,principal,balance) and loans-summary.json (array of {id,months,total_interest})',
  make(r) {
    const loans = Array.from({ length: r.int(2, 3) }, () => {
      const principalCents = r.int(400, 3000) * 100 + r.int(0, 99), monthlyRateBp = r.int(35, 160), months = r.int(4, 11);
      return { id: `ln${r.hex(4)}`, principalCents, monthlyRateBp, paymentCents: Math.ceil(principalCents / months) + r.int(500, 3000) };
    });
    return { loans };
  },
  solve(input) {
    const files = {}, summary = [];
    for (const l of input.loans) {
      let balance = l.principalCents, month = 0, total = 0;
      const rows = [];
      while (balance > 0) {
        month++;
        const interest = roundHalfUp(balance * l.monthlyRateBp, 10000);
        let payment, principal;
        if (balance + interest <= l.paymentCents) { payment = balance + interest; principal = balance; }
        else { payment = l.paymentCents; principal = payment - interest; }
        if (principal <= 0) throw new Error('payment does not cover interest');
        balance -= principal; total += interest;
        rows.push([month, hundredths(payment), hundredths(interest), hundredths(principal), hundredths(balance)]);
      }
      files[`schedule-${l.id}.csv`] = csv(['month', 'payment', 'interest', 'principal', 'balance'], rows);
      summary.push({ id: l.id, months: month, total_interest: Number(hundredths(total)) });
    }
    files['loans-summary.json'] = json(summary.sort((a, b) => ascii(a.id, b.id)));
    return files;
  },
};

// ---------------------------------------------------------------- 6. config-drift
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const deepEqual = (a, b) => JSON.stringify(canonicalValue(a)) === JSON.stringify(canonicalValue(b));
function canonicalValue(v) {
  if (Array.isArray(v)) return v.map(canonicalValue);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort(ascii).map(k => [k, canonicalValue(v[k])]));
  return v;
}
const configDrift = {
  id: 'config-drift',
  outputs: [{ name: 'drift.json', format: 'json' }, { name: 'drift-summary.csv', format: 'csv' }],
  description: 'Report configuration drift between two settings documents. Read input.json in the working folder: {baseline:{...},current:{...}}, nested JSON objects. Walk both together. A path is the dot-joined chain of keys (for example "db.pool.size"). Recurse only where BOTH sides hold a JSON object at that path; arrays, strings, numbers, booleans and null are compared as whole values. A key present only in current is "added" (record after); only in baseline is "removed" (record before); present in both with different values, including an object on one side and a non-object on the other, is "changed" (record before and after). Unchanged values are not reported. Write drift.json beside input.json: a JSON array of objects {path,change,before,after} omitting before for added and after for removed, sorted by path in ascending ASCII order. Also write drift-summary.csv with header change,count and exactly three rows in this order: added, removed, changed (zero counts included).',
  scenario: 'Find what has drifted in this service configuration since the baseline.',
  hint: 'drift.json (array of {path,change,before?,after?}) and drift-summary.csv (change,count)',
  make(r) {
    const leaf = () => r.pick([() => r.int(1, 500), () => r.pick(WORDS), () => r.int(0, 1) === 1, () => [r.pick(WORDS), r.pick(WORDS)], () => null])();
    const keys = n => r.sample(['alpha', 'beta', 'cache', 'delta', 'edge', 'feed', 'gate', 'hook', 'index', 'jobs', 'keys', 'limit', 'mode', 'node', 'pool', 'queue', 'retry', 'scope'], n);
    const baseline = {};
    for (const k of keys(4)) {
      baseline[k] = {};
      for (const k2 of keys(r.int(2, 4))) baseline[k][k2] = r.int(0, 3) === 0 ? Object.fromEntries(keys(2).map(k3 => [k3, leaf()])) : leaf();
    }
    for (const k of r.sample(['timeout', 'verbose', 'region'], 2)) baseline[k] = leaf();
    const current = JSON.parse(JSON.stringify(baseline)), top = Object.keys(current).filter(k => isObject(current[k]));
    const sub = top.map(k => [k, Object.keys(current[k])]);
    const [a, b, c, d] = sub;
    current[a[0]][a[1][0]] = r.int(1000, 2000);                 // changed
    delete current[b[0]][b[1][0]];                               // removed
    current[c[0]].added = { flag: true, level: r.int(1, 9) };    // added object (reported as one path)
    current[d[0]] = r.pick(WORDS);                               // object replaced by a leaf
    current.extra = [r.int(1, 9)];                               // added top-level array
    return { baseline, current };
  },
  solve(input) {
    const out = [];
    (function walk(a, b, prefix) {
      for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort(ascii)) {
        const p = prefix ? `${prefix}.${k}` : k, inA = Object.hasOwn(a, k), inB = Object.hasOwn(b, k);
        if (inA && inB && isObject(a[k]) && isObject(b[k])) walk(a[k], b[k], p);
        else if (!inA) out.push({ path: p, change: 'added', after: b[k] });
        else if (!inB) out.push({ path: p, change: 'removed', before: a[k] });
        else if (!deepEqual(a[k], b[k])) out.push({ path: p, change: 'changed', before: a[k], after: b[k] });
      }
    })(input.baseline, input.current, '');
    out.sort((x, y) => ascii(x.path, y.path));
    const n = c => out.filter(x => x.change === c).length;
    return { 'drift.json': json(out), 'drift-summary.csv': csv(['change', 'count'], ['added', 'removed', 'changed'].map(c => [c, n(c)])) };
  },
};

// ---------------------------------------------------------------- 7. visit-sessions
const visitSessions = {
  id: 'visit-sessions',
  outputs: [{ name: 'sessions.csv', format: 'csv' }, { name: 'users.json', format: 'json' }],
  description: 'Group website page views into visits. Read input.json in the working folder: {gapMinutes,events:[{user,time,page}]}; time is an ISO-8601 UTC timestamp like 2027-05-01T09:30:00Z and events are NOT sorted. For each user, order their events by time (keep input order for equal times). A new session starts with the user\'s first event and whenever the time since that user\'s previous event is MORE than gapMinutes (a gap of exactly gapMinutes continues the session). Number each user\'s sessions 1, 2, 3... in time order. Write sessions.csv beside input.json with header user,session,start,end,events,distinct_pages, one row per session sorted by user (ascending ASCII) then session number; start and end are the first and last event times exactly as given, events is the event count and distinct_pages the number of different page values. Also write users.json: a JSON array of {user,sessions,events} sorted by user.',
  scenario: 'Turn this page-view log into visit sessions for the analytics report.',
  hint: 'sessions.csv (user,session,start,end,events,distinct_pages) and users.json (array of {user,sessions,events})',
  make(r) {
    const gapMinutes = r.pick([20, 25, 30, 40]), events = [], users = people(r, 3);
    for (const [ui, u] of users.entries()) {
      let t = Date.UTC(2027, 4, r.int(1, 20), r.int(6, 12), r.int(0, 59));
      const n = r.int(5, 9);
      for (let i = 0; i < n; i++) {
        events.push({ user: u, time: new Date(t).toISOString().replace('.000Z', 'Z'), page: `/${r.pick(WORDS)}` });
        const gap = i === 1 && ui === 0 ? gapMinutes : i === 2 ? gapMinutes + 1 : r.pick([1, 3, 7, 12, gapMinutes * 2, 90]);
        t += gap * 60000;
      }
    }
    return { gapMinutes, events: r.shuffle(events) };
  },
  solve(input) {
    const users = [...new Set(input.events.map(e => e.user))].sort(ascii), rows = [], summary = [];
    for (const u of users) {
      const list = input.events.map((e, i) => ({ e, i, t: Date.parse(e.time) })).filter(x => x.e.user === u).sort((a, b) => (a.t - b.t) || (a.i - b.i));
      const sessions = [];
      for (const x of list) {
        const last = sessions.at(-1);
        if (!last || x.t - last.at(-1).t > input.gapMinutes * 60000) sessions.push([x]); else last.push(x);
      }
      sessions.forEach((s, k) => rows.push([u, k + 1, s[0].e.time, s.at(-1).e.time, s.length, new Set(s.map(x => x.e.page)).size]));
      summary.push({ user: u, sessions: sessions.length, events: list.length });
    }
    return { 'sessions.csv': csv(['user', 'session', 'start', 'end', 'events', 'distinct_pages'], rows), 'users.json': json(summary) };
  },
};

// ---------------------------------------------------------------- 8. pantry-units
const MG = { g: 1000, kg: 1000000, oz: 28350, lb: 453600 };
const pantryUnits = {
  id: 'pantry-units',
  outputs: [{ name: 'pantry.csv', format: 'csv' }, { name: 'categories.json', format: 'json' }],
  description: 'Normalize a pantry inventory to grams. Read input.json in the working folder: {items:[{item,category,quantity,unit}]}; quantity is an integer and unit is one of g, kg, oz, lb. Use EXACTLY these factors in milligrams: g = 1000, kg = 1000000, oz = 28350, lb = 453600 (do not use other conversion factors). Items with the same name after trimming spaces and ignoring letter case are the same item: add their milligrams together, and use the trimmed spelling and category of the FIRST occurrence. Write pantry.csv beside input.json with header item,category,grams, one row per merged item sorted by the lowercased trimmed name in ascending ASCII order; grams = total milligrams / 1000 rounded half up to a whole number. Also write categories.json: a JSON object mapping each category to its grams, computed by rounding the category\'s TOTAL milligrams half up (not by adding the rounded item grams).',
  scenario: 'Tidy up this pantry list so everything is in grams.',
  hint: 'pantry.csv (item,category,grams) and categories.json ({category: grams})',
  make(r) {
    const foods = r.sample([['Rice', 'grains'], ['Lentils', 'legumes'], ['Oats', 'grains'], ['Chickpeas', 'legumes'], ['Almonds', 'nuts'],
      ['Walnuts', 'nuts'], ['Flour', 'baking'], ['Sugar', 'baking'], ['Couscous', 'grains'], ['Cashews', 'nuts']], 6);
    const items = foods.map(([f, c]) => {
      const unit = r.pick(['g', 'kg', 'oz', 'lb']);
      return { item: f, category: c, quantity: unit === 'oz' ? r.pick([3, 10, 7, 30]) : unit === 'g' ? r.int(50, 900) : r.int(1, 4), unit };
    });
    items.push({ item: `  ${foods[0][0].toLowerCase()} `, category: foods[0][1], quantity: 10, unit: 'oz' });
    items.push({ item: foods[1][0].toUpperCase(), category: 'misc', quantity: 1, unit: 'oz' });
    items.push({ item: foods[2][0], category: foods[2][1], quantity: 5, unit: 'oz' });
    return { items: r.shuffle(items) };
  },
  solve(input) {
    const merged = new Map();
    for (const it of input.items) {
      const key = it.item.trim().toLowerCase();
      if (!merged.has(key)) merged.set(key, { item: it.item.trim(), category: it.category, mg: 0 });
      merged.get(key).mg += it.quantity * MG[it.unit];
    }
    const rows = [...merged.entries()].sort((a, b) => ascii(a[0], b[0])).map(([, v]) => v);
    const cats = {};
    for (const v of rows) cats[v.category] = (cats[v.category] ?? 0) + v.mg;
    return {
      'pantry.csv': csv(['item', 'category', 'grams'], rows.map(v => [v.item, v.category, roundHalfUp(v.mg, 1000)])),
      'categories.json': json(Object.fromEntries(Object.keys(cats).sort(ascii).map(c => [c, roundHalfUp(cats[c], 1000)]))),
    };
  },
};

// ---------------------------------------------------------------- 9. build-order
const buildOrder = {
  id: 'build-order',
  outputs: [{ name: 'build-order.json', format: 'json' }, { name: 'levels.csv', format: 'csv' }],
  description: 'Plan a build order for packages in a monorepo. Read input.json in the working folder: {packages:[{name,dependsOn:[name]}]}; dependencies always name listed packages and there are no cycles. A package can build only after everything it depends on. Produce the order by repeatedly taking, among the packages whose dependencies have all been built, the one whose name is smallest in ASCII order. Write build-order.json beside input.json: a JSON array of package names in that order. Also write levels.csv with header package,level: level 0 for a package with no dependencies, otherwise 1 + the highest level among its dependencies; one row per package sorted by level (ascending) then name (ascending ASCII).',
  scenario: 'Work out the build order for this monorepo before the release.',
  hint: 'build-order.json (array of package names) and levels.csv (package,level)',
  make(r) {
    const names = r.sample(['api', 'auth', 'billing', 'cli', 'core', 'docs', 'events', 'gateway', 'ledger', 'mailer', 'metrics', 'search', 'store', 'ui'], r.int(7, 9))
      .map(n => `${n}-${r.hex(2)}`);
    const order = r.shuffle(names);
    const packages = order.map((name, i) => ({ name, dependsOn: i === 0 ? [] : r.sample(order.slice(0, i), r.int(i < 2 ? 0 : 1, Math.min(3, i))) }));
    return { packages: r.shuffle(packages) };
  },
  solve(input) {
    const deps = new Map(input.packages.map(p => [p.name, new Set(p.dependsOn)])), built = new Set(), order = [];
    while (order.length < deps.size) {
      const ready = [...deps.keys()].filter(n => !built.has(n) && [...deps.get(n)].every(d => built.has(d))).sort(ascii);
      if (!ready.length) throw new Error('cycle');
      order.push(ready[0]); built.add(ready[0]);
    }
    const level = new Map();
    for (const n of order) level.set(n, deps.get(n).size ? 1 + Math.max(...[...deps.get(n)].map(d => level.get(d))) : 0);
    const rows = [...level].sort((a, b) => (a[1] - b[1]) || ascii(a[0], b[0]));
    return { 'build-order.json': json(order), 'levels.csv': csv(['package', 'level'], rows) };
  },
};

// ---------------------------------------------------------------- 10. action-items
const actionItems = {
  id: 'action-items',
  outputs: [{ name: 'actions.csv', format: 'csv' }, { name: 'owners.md', format: 'md' }],
  description: 'Extract open action items from meeting notes. Read input.json in the working folder: {notes:"<Markdown text>"}. Sections start with lines "## <Section name>". Action lines look like "- [ ] <task> (@<owner>, due <YYYY-MM-DD>)" or, without a due date, "- [ ] <task> (@<owner>)". Lines starting "- [x]" are finished and must be skipped, as must every other line. Write actions.csv beside input.json with header due,owner,task,section, one row per open action (owner without the @; due empty when there is none), sorted by due date ascending with undated actions LAST, then owner, then task (ascending ASCII). Also write owners.md with exactly this structure: a line "# Open actions by owner", then for each owner in ascending ASCII order a line "## <owner>" followed by one line per action in the same order as actions.csv: "- <due> <task> [<section>]", writing the word undated in place of a missing due date.',
  scenario: 'Pull the open action items out of these meeting notes.',
  hint: 'actions.csv (due,owner,task,section) and owners.md ("# Open actions by owner", then "## <owner>" sections listing "- <due> <task> [<section>]")',
  make(r) {
    const owners = people(r, 3), sections = r.sample(['Roadmap', 'Hiring', 'Finance', 'Support', 'Marketing', 'Security'], 3);
    const lines = ['# Weekly sync', '', `Attendees: ${owners.join(', ')}`];
    for (const [si, s] of sections.entries()) {
      lines.push('', `## ${s}`, '', `- Discussed the ${r.pick(WORDS)} status`);
      const n = r.int(2, 4);
      for (let i = 0; i < n; i++) {
        const task = `${r.pick(VERBS)} ${r.pick(WORDS)} ${r.pick(WORDS)}`, owner = r.pick(owners);
        const due = (i + si) % 3 === 2 ? null : date(r, r.int(5, 6));
        const done = i === 1 && si !== 1;
        lines.push(`- [${done ? 'x' : ' '}] ${task[0].toUpperCase()}${task.slice(1)} (@${owner}${due ? `, due ${due}` : ''})`);
      }
    }
    return { notes: lines.join('\n') + '\n' };
  },
  solve(input) {
    let section = '';
    const acts = [];
    for (const line of input.notes.split('\n')) {
      const h = /^## (.+)$/.exec(line);
      if (h) { section = h[1].trim(); continue; }
      const m = /^- \[ \] (.+) \(@([^,)]+)(?:, due (\d{4}-\d{2}-\d{2}))?\)$/.exec(line);
      if (m) acts.push({ task: m[1], owner: m[2], due: m[3] ?? '', section });
    }
    acts.sort((a, b) => (a.due === '' ? 1 : 0) - (b.due === '' ? 1 : 0) || ascii(a.due, b.due) || ascii(a.owner, b.owner) || ascii(a.task, b.task));
    const lines = ['# Open actions by owner'];
    for (const o of [...new Set(acts.map(a => a.owner))].sort(ascii)) {
      lines.push('', `## ${o}`, '');
      for (const a of acts.filter(x => x.owner === o)) lines.push(`- ${a.due || 'undated'} ${a.task} [${a.section}]`);
    }
    return { 'actions.csv': csv(['due', 'owner', 'task', 'section'], acts.map(a => [a.due, a.owner, a.task, a.section])), 'owners.md': md(lines) };
  },
};

// ---------------------------------------------------------------- 11. trip-settle
const tripSettle = {
  id: 'trip-settle',
  outputs: [{ name: 'balances.json', format: 'json' }, { name: 'settlements.csv', format: 'csv' }],
  description: 'Settle up shared trip expenses. Read input.json in the working folder: {people:[name],expenses:[{payer,amountCents,sharedBy:[name]}]}. Split each expense equally among its sharedBy people in whole cents: each owes floor(amount / count), and the leftover cents go one each to the sharedBy people whose names come first in ascending ASCII order. For each person: paid = total they paid, owed = total of their shares, net = paid - owed. Write balances.json beside input.json: a JSON array of {person,paid,owed,net} (integers in cents) for every person in people, sorted by name. Then settle debts greedily: while anyone has negative net, the person with the most negative net pays the person with the most positive net (ties broken by ascending ASCII name on each side) the smaller of the two absolute amounts, and both nets are updated. Write settlements.csv with header from,to,amount_cents, one row per payment in the order made.',
  scenario: 'Work out who owes whom after the group trip.',
  hint: 'balances.json (array of {person,paid,owed,net} in cents) and settlements.csv (from,to,amount_cents)',
  make(r) {
    const ppl = people(r, 4), expenses = [];
    for (let i = 0; i < r.int(5, 7); i++) {
      const sharedBy = r.sample(ppl, r.int(2, 4)), payer = i < ppl.length ? ppl[i] : r.pick(ppl);
      expenses.push({ payer, amountCents: r.int(1000, 25000) * 1 + (i === 0 ? (sharedBy.length === 2 ? 1 : 2) : 0), sharedBy: r.shuffle(sharedBy) });
    }
    return { people: r.shuffle(ppl), expenses };
  },
  solve(input) {
    const b = new Map(input.people.map(p => [p, { person: p, paid: 0, owed: 0, net: 0 }]));
    for (const e of input.expenses) {
      b.get(e.payer).paid += e.amountCents;
      const share = Math.floor(e.amountCents / e.sharedBy.length), left = e.amountCents - share * e.sharedBy.length;
      [...e.sharedBy].sort(ascii).forEach((p, i) => { b.get(p).owed += share + (i < left ? 1 : 0); });
    }
    const rows = [...b.values()].sort((x, y) => ascii(x.person, y.person));
    for (const x of rows) x.net = x.paid - x.owed;
    const net = new Map(rows.map(x => [x.person, x.net])), pays = [];
    for (;;) {
      const debtors = [...net].filter(([, v]) => v < 0).sort((x, y) => (x[1] - y[1]) || ascii(x[0], y[0]));
      if (!debtors.length) break;
      const creditors = [...net].filter(([, v]) => v > 0).sort((x, y) => (y[1] - x[1]) || ascii(x[0], y[0]));
      const [d, dv] = debtors[0], [c, cv] = creditors[0], amt = Math.min(-dv, cv);
      pays.push([d, c, amt]); net.set(d, dv + amt); net.set(c, cv - amt);
    }
    return { 'balances.json': json(rows), 'settlements.csv': csv(['from', 'to', 'amount_cents'], pays) };
  },
};

// ---------------------------------------------------------------- 12. contact-merge
const contactMerge = {
  id: 'contact-merge',
  outputs: [{ name: 'contacts.csv', format: 'csv' }, { name: 'merge-log.json', format: 'json' }],
  description: 'Deduplicate a contact list. Read input.json in the working folder: {contacts:[{name,email,phone,tags:[tag]}]}; rows are numbered from 1 in array order. Two rows are the same contact when their emails match after trimming spaces and lowercasing. For each contact: email = that trimmed lowercase form; name = the trimmed name of its FIRST row; phone = the digits only (drop every non-digit) of the LAST row whose phone has any digits, or empty if none does; tags = the union of all its rows\' tags, lowercased, without duplicates, sorted in ascending ASCII order and joined with ";". Write contacts.csv beside input.json with header email,name,phone,tags, one row per contact sorted by email in ascending ASCII order. Also write merge-log.json: a JSON array of {email,rows} for contacts that came from MORE than one row, rows being the ascending row numbers, sorted by email.',
  scenario: 'Clean up the duplicated entries in this contact export.',
  hint: 'contacts.csv (email,name,phone,tags) and merge-log.json (array of {email,rows})',
  make(r) {
    const base = people(r, r.int(6, 7)).map(p => ({ name: `${p[0].toUpperCase()}${p.slice(1)}`, email: `${p}@example.${r.pick(['com', 'org', 'net'])}` }));
    const phone = () => r.pick([`(555) 01${r.int(0, 9)}-${r.int(1000, 9999)}`, `555.01${r.int(0, 9)}.${r.int(1000, 9999)}`, '', 'n/a']);
    const tags = () => r.sample(['Vendor', 'client', 'VIP', 'press', 'partner', 'lead'], r.int(0, 2));
    const contacts = base.map(c => ({ ...c, phone: phone(), tags: tags() }));
    for (const i of [0, 1, 0]) {
      const c = base[i];
      contacts.push({ name: ` ${c.name} Jr`, email: `  ${c.email.toUpperCase()} `, phone: phone(), tags: tags().map(t => t.toUpperCase()) });
    }
    return { contacts: r.shuffle(contacts) };
  },
  solve(input) {
    const m = new Map();
    input.contacts.forEach((c, i) => {
      const email = c.email.trim().toLowerCase();
      if (!m.has(email)) m.set(email, { email, name: c.name.trim(), phone: '', tags: new Set(), rows: [] });
      const x = m.get(email), digits = c.phone.replace(/\D/g, '');
      if (digits) x.phone = digits;
      for (const t of c.tags) x.tags.add(t.toLowerCase());
      x.rows.push(i + 1);
    });
    const list = [...m.values()].sort((a, b) => ascii(a.email, b.email));
    return {
      'contacts.csv': csv(['email', 'name', 'phone', 'tags'], list.map(x => [x.email, x.name, x.phone, [...x.tags].sort(ascii).join(';')])),
      'merge-log.json': json(list.filter(x => x.rows.length > 1).map(x => ({ email: x.email, rows: x.rows }))),
    };
  },
};

export const TASKS = Object.freeze([shiftPayroll, reorderPlan, courseGrades, leagueTable, loanSchedules, configDrift,
  visitSessions, pantryUnits, buildOrder, actionItems, tripSettle, contactMerge]);
export const TASK_IDS = Object.freeze(TASKS.map(t => t.id));
export const task = id => { const t = TASKS.find(x => x.id === id); if (!t) throw new Error(`unknown task ${id}`); return t; };

/** Output specs for one case; some tasks name their files from the input. */
export const outputsFor = (t, input) => typeof t.outputs === 'function' ? t.outputs(input) : t.outputs;

/** The public brief the skill author receives. */
export const briefs = () => TASKS.map(t => ({ id: t.id, description: t.description }));

export function promptFor(t, input) {
  return `${t.scenario} Read input.json in your current working folder and write ${t.hint} in that same folder, beside input.json.\n`;
}

/** One private case: the fixture bytes, the case prompt and the oracle's exact expected files. */
export function makeCase(t, seed) {
  const input = t.make(generator(`${seed}\0${t.id}`));
  const expected = t.solve(input), specs = outputsFor(t, input);
  const names = specs.map(s => s.name);
  if (names.length !== Object.keys(expected).length || !names.every(n => Object.hasOwn(expected, n))) throw new Error(`${t.id}: oracle and output list disagree`);
  return { taskId: t.id, fixture: json(input), prompt: promptFor(t, input),
    outputs: specs.map(s => ({ ...s, text: expected[s.name] })) };
}
