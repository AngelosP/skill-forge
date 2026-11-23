// Study batch 4: education and office. Seven tasks: two rule-stated, one hard and four example-driven.
// See BUILDING-TASKS.md and tasks-notes-study-b4.md. Every task carries split: 'study'.
import { json, csv, ascii, guarded, withBrief, ceilDiv, toMin, hhmm, defineBatch, EXAMPLES_OUTRO } from './tasks-study-kit.mjs';

const uniqueCodes = (n, make) => { const s = new Set(); while (s.size < n) s.add(make()); return [...s]; };

// ---------------------------------------------------------------- 1. enrolment-caps (rules)
const COURSE_CODES = ['HIS210', 'BIO105', 'ART130', 'ECO220', 'PSY115', 'LIT240', 'MUS150', 'GEO125', 'PHI205', 'STA110', 'SOC140', 'LAW230'];

const enrolmentCaps = {
  id: 'enrolment-caps',
  family: 'capacity & waiting lists',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'enrolments.csv', format: 'csv' }, { name: 'course-fill.json', format: 'json' }],
  description: 'Allocate places on elective courses for the coming term. Read input.json in the working folder. It has maxCourses (a whole number), courses (an array of {code, cap}, where cap is the number of places on the course) and requests (an array of {student, year, course, at}). student is a student ID, year is the student\'s year of study (1, 2 or 3), course is one of the course codes, and at is the 24-hour HH:MM time the request came in on enrolment morning. Student IDs and course codes are case-sensitive, a student always has the same year, and one student never makes two requests at the same time.\n\n'
    + 'If a student asked for the same course more than once, only their earliest request for it counts; their later requests for that course are dropped and appear nowhere in the output.\n\n'
    + 'The requests that count are handled one at a time in priority order. A higher year always goes before a lower year (year 3, then year 2, then year 1), whatever the times. Within the same year, an earlier time goes before a later one, and requests from the same year made at exactly the same time go in ascending ASCII order of student ID.\n\n'
    + 'When a request is handled: if the student already holds maxCourses enrolled places, its status is limit and nothing else happens: it does not join the waiting list, even when the course is full. Otherwise, if the course has fewer enrolled students than its cap, the student is enrolled. Otherwise the student joins the end of that course\'s waiting list and is waitlisted, with place 1 for the student who joined the list earliest, 2 for the next, and so on. Only enrolled places count toward maxCourses; a waiting-list place never does.\n\n'
    + 'Write enrolments.csv beside input.json with the header course,student,status,place and one row per request that counts. status is enrolled, waitlisted or limit; place is the waiting-list place for a waitlisted row and empty for the others. The rows are grouped by course, courses in ascending ASCII order of code, and within one course the rows follow the priority order in which the requests were handled.\n\n'
    + 'Write course-fill.json beside input.json: a JSON array with one object per course, in the same order as courses in input.json, each with exactly the keys course, enrolled and waitlisted (the number of enrolled and of waitlisted students; a course nobody asked for has 0 and 0).\n\n'
    + 'Example: with maxCourses 2, a year-3 student who asked at 10:40 is handled before a year-1 student who asked at 09:00. A student who is waitlisted on HIS210 and is then enrolled on two other courses still gets the second of those places, because the waiting-list place does not count toward the limit.',
  scenario: 'Allocate the elective course places from this morning\'s requests.',
  hint: 'enrolments.csv and course-fill.json',
  conventions: [
    { id: 'year-priority', rule: 'A higher year goes before a lower year whatever the times.',
      wrongReadings: [{ name: 'by time only', wrong: { byTimeOnly: true } }] },
    { id: 'same-time-by-id', rule: 'Same year and same time go in ascending ASCII order of student ID.',
      wrongReadings: [{ name: 'same time in input order', wrong: { tieInput: true } }] },
    { id: 'waitlist-not-counted', rule: 'Only enrolled places count toward maxCourses.',
      wrongReadings: [{ name: 'waiting-list places count too', wrong: { waitCounts: true } }, { name: 'a limit request still joins a full course\'s waiting list', wrong: { limitWaits: true } }] },
    { id: 'duplicates-earliest', rule: 'A repeated request for the same course is dropped; only the earliest counts.',
      wrongReadings: [{ name: 'repeats handled as requests too', wrong: { dupesKept: true } }, { name: 'the latest repeat counts', wrong: { dupesLatest: true } }] },
    { id: 'row-order', rule: 'Rows by course code ASCII, then priority order.',
      wrongReadings: [{ name: 'within a course by student ID', wrong: { rowsByStudent: true } }, { name: 'plain priority order, not grouped by course', wrong: { rowsUngrouped: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Using the requests in input.json, count how many requests each course received from each year group and save the table as demand-by-year.csv.' },
    { kind: 'topic-question', prompt: 'How do colleges usually decide who gets a place when an elective course is oversubscribed, and is first come, first served fair?' },
  ],
  make: guarded(function build(r) {
    const codes = r.sample(COURSE_CODES, r.int(3, 4));
    const courses = codes.map(code => ({ code, cap: r.int(2, 3) }));
    const asked = codes.slice(0, 3);
    const ids = uniqueCodes(6, () => `S${r.int(1000, 9999)}`);
    const slots = Array.from({ length: 13 }, (_, i) => 9 * 60 + 5 * i);
    const requests = [];
    for (const id of ids) {
      const year = r.int(1, 3), mine = r.sample(asked, r.int(1, 3)), times = r.sample(slots, mine.length + 1);
      mine.forEach((course, k) => requests.push({ student: id, year, course, at: hhmm(times[k]) }));
      if (r.int(0, 3) === 0) { // a repeat of one of this student's courses, at a later time they have not used
        const k = r.int(0, mine.length - 1), later = times[mine.length];
        if (later > times[k]) requests.push({ student: id, year, course: mine[k], at: hhmm(later) });
      }
    }
    // Two students of the same year at the same time for the same course, listed against ID order.
    const [a, b] = [...ids].sort(ascii).slice(0, 2).reverse(), year = r.int(1, 3), at = hhmm(r.pick(slots)), course = r.pick(asked);
    for (const q of requests) if (q.student === a || q.student === b) q.year = year;
    const clash = new Set(requests.filter(q => (q.student === a || q.student === b) && (q.at === at || q.course === course)).map(q => q));
    const rest = requests.filter(q => !clash.has(q));
    rest.push({ student: a, year, course, at }, { student: b, year, course, at });
    const shuffled = r.shuffle(rest);
    // keep a before b in the input
    const ia = shuffled.findIndex(q => q.student === a && q.at === at), ib = shuffled.findIndex(q => q.student === b && q.at === at);
    if (ia > ib) [shuffled[ia], shuffled[ib]] = [shuffled[ib], shuffled[ia]];
    return { maxCourses: 2, courses, requests: shuffled };
  }, 2000),
  solve(input, w = {}) {
    const all = input.requests.map((q, i) => ({ ...q, i, t: toMin(q.at) }));
    const same = (x, y) => x.student === y.student && x.course === y.course;
    const kept = w.dupesKept ? all : all.filter(q => !all.some(o => o !== q && same(o, q) && (w.dupesLatest ? o.t > q.t : o.t < q.t)));
    kept.sort((a, b) => (w.byTimeOnly ? 0 : b.year - a.year) || (a.t - b.t) || (w.tieInput ? a.i - b.i : ascii(a.student, b.student)) || (a.i - b.i));
    const enrolled = new Map(), waiting = new Map(), held = new Map(), waits = new Map(), rows = [];
    kept.forEach((q, rank) => {
      const has = (held.get(q.student) ?? 0) + (w.waitCounts ? waits.get(q.student) ?? 0 : 0);
      const cap = input.courses.find(c => c.code === q.course).cap;
      let status = 'limit', place = '';
      if (has >= input.maxCourses) { status = 'limit'; if (w.limitWaits && (enrolled.get(q.course) ?? 0) >= cap) waiting.set(q.course, (waiting.get(q.course) ?? 0) + 1); }
      else if ((enrolled.get(q.course) ?? 0) < cap) {
        status = 'enrolled';
        enrolled.set(q.course, (enrolled.get(q.course) ?? 0) + 1);
        held.set(q.student, (held.get(q.student) ?? 0) + 1);
      } else {
        status = 'waitlisted';
        place = (waiting.get(q.course) ?? 0) + 1;
        waiting.set(q.course, place);
        waits.set(q.student, (waits.get(q.student) ?? 0) + 1);
      }
      rows.push({ course: q.course, student: q.student, status, place, rank });
    });
    if (!w.rowsUngrouped) rows.sort((a, b) => ascii(a.course, b.course) || (w.rowsByStudent ? ascii(a.student, b.student) : a.rank - b.rank));
    return {
      'enrolments.csv': csv(['course', 'student', 'status', 'place'], rows.map(x => [x.course, x.student, x.status, x.place])),
      'course-fill.json': json(input.courses.map(c => ({ course: c.code, enrolled: enrolled.get(c.code) ?? 0, waitlisted: waiting.get(c.code) ?? 0 }))),
    };
  },
};

// ---------------------------------------------------------------- 2. training-credits (rules)
const TEAMS = ['Admissions', 'Finance', 'Facilities', 'IT Support', 'Reception', 'Exams Office', 'Library Services', 'Student Services'];
const STAFF_NAMES = ['Abigail Rowe', 'Bilal Haddad', 'Carmen Ortiz', 'Declan Moore', 'Esther Adeyemi', 'Felix Novak', 'Gemma Lowry', 'Hamza Qureshi',
  'Irene Castell', 'Jasper Wynn', 'Keiko Mori', 'Luis Barros', 'Martha Quill', 'Niall Doherty', 'Olga Petrova', 'Ruben Salas'];
const MANDATORY = ['Safeguarding Essentials', 'Data Protection Basics', 'Fire Safety Awareness'];
const ONLINE = ['Spreadsheet Skills', 'Cyber Awareness', 'Accessible Documents', 'Inbox Management', 'Digital Wellbeing'];
const CLASSROOM = ['Minute Taking', 'Customer Care', 'Project Planning', 'Presentation Skills', 'Conflict Resolution', 'Mentoring Practice'];

const trainingCredits = {
  id: 'training-credits',
  family: 'credit accrual & compliance',
  style: 'rules',
  split: 'study',
  outputs: [{ name: 'training-status.csv', format: 'csv' }, { name: 'team-summary.json', format: 'json' }],
  description: 'Check an office\'s professional development records for the year. Read input.json in the working folder. It has target (the credits each person needs), onlineLimit (a whole number), mandatory (the name of one course everybody must complete), courses (an array of {course, credits, format}, where credits is a whole number and format is online or classroom), staff (an array of {name, team}) and completions (an array of {name, course}, one entry each time a person finished a course). Every name in completions is in staff, every course is in courses, and names, teams and course names are case-sensitive.\n\n'
    + 'A person earns a course\'s credits once, however many times they completed it. Credits from online courses are limited: at most onlineLimit of a person\'s online credits count, and any online credits above that are dropped. Classroom credits always count in full. A person\'s credits are their counted online credits plus their classroom credits, and the mandatory course\'s credits count like any other course\'s; if the mandatory course is online, its credits are online credits and fall under onlineLimit too.\n\n'
    + 'Each person gets one status. A person who has not completed the mandatory course is mandatory-missing, even when their credits reach the target. Otherwise a person is met when their credits are equal to or more than target (exactly target is met), and short when they are below it.\n\n'
    + 'Write training-status.csv beside input.json with the header name,team,credits,status and one row for every person in staff, including people with no completions at all (credits 0). Sort the rows by team in ascending ASCII order, and within a team by name in ascending ASCII order.\n\n'
    + 'Write team-summary.json beside input.json: a JSON array with one object per team that has staff, teams in ascending ASCII order, each with exactly the keys team, staff (the number of people in the team) and met (how many of them have the status met).\n\n'
    + 'Example: target 20 and onlineLimit 8. Someone who completed two online courses worth 6 credits each (12 online credits, of which 8 count) and one 12-credit classroom course twice (counted once) has 20 credits, so they are met as long as they also completed the mandatory course.',
  scenario: 'Check who on the staff has reached this year\'s training credit target.',
  hint: 'training-status.csv and team-summary.json',
  conventions: [
    { id: 'repeat-once', rule: 'A course completed more than once earns its credits once.',
      wrongReadings: [{ name: 'repeats add up', wrong: { repeatsAdd: true } }] },
    { id: 'online-limit', rule: 'At most onlineLimit online credits count per person.',
      wrongReadings: [{ name: 'no online limit', wrong: { noLimit: true } }, { name: 'an online mandatory course is outside the limit', wrong: { mandatoryExempt: true } }] },
    { id: 'target-inclusive', rule: 'Credits exactly equal to target are met.',
      wrongReadings: [{ name: 'exactly target is short', wrong: { exclusive: true } }] },
    { id: 'mandatory-first', rule: 'Missing the mandatory course gives mandatory-missing, even with enough credits or when short.',
      wrongReadings: [{ name: 'short wins over mandatory-missing', wrong: { shortWins: true } }, { name: 'enough credits is met even without the mandatory course', wrong: { creditsWin: true } }] },
    { id: 'everyone-listed', rule: 'Staff with no completions are listed with 0 credits.',
      wrongReadings: [{ name: 'people with no completions left out', wrong: { dropIdle: true } }] },
    { id: 'row-order', rule: 'Rows by team then name, both ASCII.',
      wrongReadings: [{ name: 'rows by name only', wrong: { byName: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'From input.json, list the courses that nobody on the staff has completed yet and save them as untaken-courses.json.' },
    { kind: 'topic-question', prompt: 'Is it better for an office to require a fixed number of professional development credits each year, or to let staff set their own learning goals?' },
  ],
  make: guarded(function build(r) {
    const mandatory = r.pick(MANDATORY);
    const courses = [{ course: mandatory, credits: r.int(2, 4), format: r.pick(['online', 'classroom']) },
      ...r.sample(ONLINE, 3).map(course => ({ course, credits: r.int(2, 6), format: 'online' })),
      ...r.sample(CLASSROOM, 3).map(course => ({ course, credits: r.int(2, 6), format: 'classroom' }))];
    const teams = r.sample(TEAMS, 3), names = r.sample(STAFF_NAMES, 7);
    const staff = names.map((name, i) => ({ name, team: i < 3 ? teams[i] : r.pick(teams) }));
    const completions = [];
    names.slice(1).forEach((name, i) => {
      const done = r.sample(courses.slice(1), r.int(2, 5));
      if (i % 3 !== 2) done.push(courses[0]); // some people never did the mandatory course
      for (const c of done) completions.push({ name, course: c.course });
    });
    const again = r.pick(completions); completions.push({ ...again });
    const onlineLimit = r.pick([6, 8, 10]);
    const done = completions.filter(c => c.name === names[1]);
    // target equal to one person's credits, so the boundary always appears
    const credits = new Map(courses.map(c => [c.course, c]));
    const set = [...new Set(done.map(c => c.course))].map(c => credits.get(c));
    const on = set.filter(c => c.format === 'online').reduce((s, c) => s + c.credits, 0), cl = set.filter(c => c.format === 'classroom').reduce((s, c) => s + c.credits, 0);
    const target = Math.min(on, onlineLimit) + cl;
    return { target, onlineLimit, mandatory, courses: r.shuffle(courses), staff: r.shuffle(staff), completions: r.shuffle(completions) };
  }, 2000),
  solve(input, w = {}) {
    const course = new Map(input.courses.map(c => [c.course, c]));
    const rows = input.staff.map(p => {
      const mine = input.completions.filter(c => c.name === p.name).map(c => c.course);
      const list = w.repeatsAdd ? mine : [...new Set(mine)];
      const online = list.filter(c => course.get(c).format === 'online').reduce((s, c) => s + course.get(c).credits, 0);
      const room = list.filter(c => course.get(c).format === 'classroom').reduce((s, c) => s + course.get(c).credits, 0);
      const mo = w.mandatoryExempt && list.includes(input.mandatory) && course.get(input.mandatory).format === 'online' ? course.get(input.mandatory).credits : 0;
      const credits = (w.noLimit ? online : Math.min(online - mo, input.onlineLimit) + mo) + room;
      const enough = w.exclusive ? credits > input.target : credits >= input.target;
      const hasMandatory = mine.includes(input.mandatory);
      let status = hasMandatory ? (enough ? 'met' : 'short') : 'mandatory-missing';
      if (!hasMandatory && w.shortWins && !enough) status = 'short';
      if (!hasMandatory && w.creditsWin && enough) status = 'met';
      return { ...p, credits, status, idle: mine.length === 0 };
    });
    rows.sort((a, b) => (w.byName ? 0 : ascii(a.team, b.team)) || ascii(a.name, b.name));
    const teams = [...new Set(rows.map(x => x.team))].sort(ascii);
    return {
      'training-status.csv': csv(['name', 'team', 'credits', 'status'], rows.filter(x => !(w.dropIdle && x.idle)).map(x => [x.name, x.team, x.credits, x.status])),
      'team-summary.json': json(teams.map(team => ({ team, staff: rows.filter(x => x.team === team).length, met: rows.filter(x => x.team === team && x.status === 'met').length }))),
    };
  },
};

// ---------------------------------------------------------------- 3. late-coursework (hard)
const STUDENTS = ['Aditi Rao', 'Bruno Silva', 'Chloe Martin', 'Dawit Bekele', 'Elif Yilmaz', 'Finn Gallagher', 'Grace Osei', 'Hugo Lambert',
  'Isla Murray', 'Jonas Weber', 'Kaya Brooks', 'Leila Haddad', 'Mateo Ruiz', 'Nora Lindqvist'];
const ASSIGNMENTS = ['Essay on Migration', 'Lab Report', 'Poetry Portfolio', 'Statistics Project', 'Field Study', 'Book Review', 'Case Study', 'Design Brief'];

const lateCoursework = {
  id: 'late-coursework',
  family: 'deadlines & penalties',
  style: 'hard',
  split: 'study',
  outputs: [{ name: 'coursework-marks.csv', format: 'csv' }, { name: 'student-totals.json', format: 'json' }],
  description: 'Apply a college department\'s late-work policy to one term of coursework. Read input.json in the working folder. It has assignments (an array of {assignment, deadlineDay, passMark}), students (an array of names), extensions (an array of {student, assignment, days, medical}) and submissions (an array of {student, assignment, day, mark}). Days are whole day numbers in the college year, so the days between two events are the later day number minus the earlier one. mark is the teacher\'s mark out of 100 before any penalty, days is a whole number of days and medical is true or false. Names and assignment titles are case-sensitive, and a student never hands in the same assignment twice on the same day.\n\n'
    + 'The department handbook covers many things (word counts, referencing style, how work is uploaded and how marks are moderated afterwards); only the part below decides the marks recorded here. Moderation never changes a mark in this file, and it makes no difference whether work was handed in on paper or uploaded.\n\n'
    + 'Extensions. A student\'s deadline for an assignment is its deadlineDay plus the student\'s extension for it, or plus nothing if they have none. Tutors can grant at most 7 days: an extension of more than 7 days is cut to 7, unless it is marked medical, in which case it is kept in full. A student can have several extensions listed for the same assignment; they never add together. Cut each one down first where the 7-day rule applies, and then use the largest of the results.\n\n'
    + 'Which submission counts. Students may hand in more than once. The one that counts is the latest submission made on or before the student\'s deadline (a submission on the deadline day itself is on time). If every submission came after the deadline, the earliest of those late submissions counts instead. A student with no submission at all for an assignment is missing and gets 0.\n\n'
    + 'Penalties. The days late are the counted submission\'s day minus the student\'s deadline. Work that is on time keeps its mark. Work that is 1 to 5 days late loses 5 marks for each day late; work exactly 5 days late is still accepted. Work more than 5 days late is rejected and gets 0, whatever its mark. For accepted late work, the penalty can never take a mark that was at or above the assignment\'s passMark below the passMark: it stops at the passMark (so work marked exactly at the passMark keeps it). Work that was already below the passMark loses the full penalty, but never goes below 0. Accepted work handed in after the deadline always has the status late and its days late, even when the floor leaves its mark unchanged.\n\n'
    + 'Write coursework-marks.csv beside input.json with the header student,assignment,status,days_late,mark and one row for every student and every assignment, including missing work. The assignments go in the order they are listed in input.json, and within one assignment the students go in ascending ASCII order of name. status is on time, late, rejected or missing; days_late is 0 for on time work, the number of days late for late and rejected work, and empty for missing work; mark is the final mark.\n\n'
    + 'Write student-totals.json beside input.json: a JSON array with one object per student, each with exactly the keys student, total (the sum of their final marks) and passed (how many of their final marks are equal to or more than that assignment\'s passMark). Sort it by total, largest first; students with the same total go in ascending ASCII order of name.\n\n'
    + 'Example: deadlineDay 50 and passMark 40. A student with two non-medical extensions of 3 and 10 days has a deadline of day 57 (10 is cut to 7, and 7 is larger than 3). If they handed in on day 56 with a mark of 30 and again on day 59 with a mark of 70, the day-56 submission counts and they keep 30. Handing in only on day 59 with 42 would be 2 days late: 42 minus 10 is 32, which is lifted to 40.',
  scenario: 'Apply the late-work policy to this term\'s coursework submissions.',
  hint: 'coursework-marks.csv and student-totals.json',
  conventions: [
    { id: 'extensions-largest', rule: 'Several extensions for the same work: the largest applies; they never add.',
      wrongReadings: [{ name: 'extensions add together', wrong: { extAdd: true } }] },
    { id: 'extension-cap', rule: 'A non-medical extension over 7 days is cut to 7.',
      wrongReadings: [{ name: 'no 7-day limit', wrong: { noCap: true } }] },
    { id: 'medical-uncapped', rule: 'Medical extensions are kept in full.',
      wrongReadings: [{ name: 'medical extensions cut to 7 too', wrong: { medicalCapped: true } }] },
    { id: 'cut-before-largest', rule: 'Each extension is cut first, then the largest result is used.',
      wrongReadings: [{ name: 'largest chosen before cutting', wrong: { capAfter: true } }] },
    { id: 'deadline-inclusive', rule: 'A submission on the deadline day is on time.',
      wrongReadings: [{ name: 'deadline day is a day late', wrong: { deadlineExclusive: true } }] },
    { id: 'latest-on-time-counts', rule: 'The latest on-time submission counts, not a later late one.',
      wrongReadings: [{ name: 'latest submission overall counts', wrong: { lastOverall: true } }] },
    { id: 'earliest-late-fallback', rule: 'With no on-time submission, the earliest late one counts.',
      wrongReadings: [{ name: 'latest late submission counts', wrong: { lastLate: true } }] },
    { id: 'five-days-accepted', rule: 'Exactly 5 days late is accepted with the penalty; more is rejected.',
      wrongReadings: [{ name: '5 days late is rejected', wrong: { rejectAtFive: true } }] },
    { id: 'pass-floor', rule: 'A late penalty never takes a passing mark below the passMark.',
      wrongReadings: [{ name: 'no pass-mark floor', wrong: { noFloor: true } }, { name: 'late work whose mark the floor leaves unchanged shown as on time', wrong: { floorOnTime: true } }] },
    { id: 'pass-floor-inclusive', rule: 'A mark exactly at the passMark is protected too.',
      wrongReadings: [{ name: 'only marks above the passMark are protected', wrong: { floorStrict: true } }] },
    { id: 'zero-floor', rule: 'A penalised mark never goes below 0.',
      wrongReadings: [{ name: 'negative marks', wrong: { negative: true } }] },
    { id: 'rejected-zero', rule: 'Rejected work gets 0 even if its mark was at or above the passMark.',
      wrongReadings: [{ name: 'rejected passing work keeps the passMark', wrong: { rejectedFloor: true } }] },
    { id: 'missing-listed', rule: 'Missing work has a row with status missing and mark 0.',
      wrongReadings: [{ name: 'missing work left out', wrong: { dropMissing: true } }] },
    { id: 'totals-order', rule: 'Totals by total descending, then name ASCII.',
      wrongReadings: [{ name: 'totals by name only', wrong: { totalsByName: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'For each assignment in input.json I need the median number of days early or late that students handed in; put one line per assignment into hand-in-timing.csv.' },
    { kind: 'topic-question', prompt: 'Do fixed late penalties on coursework actually make students hand work in on time, or do they mostly hurt students who are struggling?' },
  ],
  make: guarded(function build(r) {
    const titles = r.sample(ASSIGNMENTS, 2), names = r.sample(STUDENTS, 6);
    const assignments = titles.map(assignment => ({ assignment, deadlineDay: r.int(30, 150), passMark: r.pick([40, 45, 50]) }));
    const pairs = r.shuffle(titles.flatMap(t => names.map(n => [t, n])));
    const extensions = [], submissions = [];
    const info = t => assignments.find(a => a.assignment === t);
    const sub = (t, n, day, mark) => submissions.push({ student: n, assignment: t, day, mark });
    const above = p => r.int(p + 10, 95);
    const plans = [
      (t, n, a, p) => { sub(t, n, a - r.int(1, 4), r.int(30, 90)); sub(t, n, a + r.int(1, 3), r.int(30, 90)); }, // on time, then late
      (t, n, a, p) => { const d = r.int(1, 2); sub(t, n, a + d, above(p)); sub(t, n, a + d + r.int(1, 3), r.int(20, 60)); }, // two late
      (t, n, a, p) => sub(t, n, a, r.int(20, 95)), // on the deadline day
      (t, n, a, p) => sub(t, n, a + 5, r.int(p + 30, 95)), // exactly five days late
      (t, n, a, p) => sub(t, n, a + r.int(6, 9), above(p)), // rejected despite a passing mark
      (t, n, a, p) => sub(t, n, a + r.int(2, 4), r.int(p + 1, p + 8)), // lifted to the pass mark
      (t, n, a, p) => sub(t, n, a + r.int(1, 3), p), // exactly at the pass mark
      (t, n, a, p) => sub(t, n, a + r.int(3, 5), r.int(3, 12)), // below the pass mark, would go negative
      () => {}, // missing
      (t, n, a, p) => { // non-medical 12 and medical 9: cut first, then largest = 9
        extensions.push({ student: n, assignment: t, days: r.int(11, 14), medical: false }, { student: n, assignment: t, days: 9, medical: true });
        sub(t, n, a + 9, r.int(25, 90)); },
      (t, n, a, p) => { const x = r.int(2, 3), y = r.int(4, 5); // two small extensions never add
        extensions.push({ student: n, assignment: t, days: x, medical: false }, { student: n, assignment: t, days: y, medical: false });
        sub(t, n, a + y + r.int(1, x), r.int(p + 15, 95)); },
      (t, n, a, p) => { extensions.push({ student: n, assignment: t, days: r.int(9, 12), medical: false }); // cut to 7
        sub(t, n, a + r.int(8, 9), r.int(p + 15, 95)); },
    ];
    pairs.forEach(([t, n], i) => plans[i](t, n, info(t).deadlineDay, info(t).passMark));
    return { assignments, students: r.shuffle(names), extensions: r.shuffle(extensions), submissions: r.shuffle(submissions) };
  }, 2000),
  solve(input, w = {}) {
    const rows = [], totals = new Map(input.students.map(n => [n, { student: n, total: 0, passed: 0 }]));
    for (const a of input.assignments) for (const student of [...input.students].sort(ascii)) {
      const exts = input.extensions.filter(e => e.student === student && e.assignment === a.assignment);
      const cut = e => (e.medical && !w.medicalCapped) || w.noCap ? e.days : Math.min(e.days, 7);
      let ext = 0;
      if (exts.length && w.extAdd) ext = exts.reduce((s, e) => s + cut(e), 0);
      else if (exts.length && w.capAfter) ext = cut(exts.reduce((m, e) => e.days > m.days ? e : m));
      else if (exts.length) ext = Math.max(...exts.map(cut));
      const deadline = a.deadlineDay + ext;
      const subs = input.submissions.filter(s => s.student === student && s.assignment === a.assignment).sort((x, y) => x.day - y.day);
      const onTime = s => w.deadlineExclusive ? s.day < deadline : s.day <= deadline;
      const good = subs.filter(onTime), late = subs.filter(s => !onTime(s));
      const counted = w.lastOverall && subs.length ? subs.at(-1) : good.length ? good.at(-1) : late.length ? (w.lastLate ? late.at(-1) : late[0]) : null;
      let status, daysLate = '', mark = 0;
      if (!counted) status = 'missing';
      else {
        const d = onTime(counted) ? 0 : counted.day - deadline + (w.deadlineExclusive ? 1 : 0);
        daysLate = d;
        const protectedMark = w.floorStrict ? counted.mark > a.passMark : counted.mark >= a.passMark;
        if (d === 0) { status = 'on time'; mark = counted.mark; }
        else if (w.rejectAtFive ? d >= 5 : d > 5) { status = 'rejected'; mark = w.rejectedFloor && protectedMark ? a.passMark : 0; }
        else {
          status = 'late';
          const raw = counted.mark - 5 * d;
          mark = protectedMark && !w.noFloor ? Math.max(raw, a.passMark) : w.negative ? raw : Math.max(raw, 0);
          if (w.floorOnTime && mark === counted.mark) { status = 'on time'; daysLate = 0; }
        }
      }
      const t = totals.get(student); t.total += mark; if (mark >= a.passMark) t.passed++;
      if (!(status === 'missing' && w.dropMissing)) rows.push([student, a.assignment, status, daysLate, mark]);
    }
    const list = [...totals.values()].sort((x, y) => (w.totalsByName ? 0 : y.total - x.total) || ascii(x.student, y.student));
    return {
      'coursework-marks.csv': csv(['student', 'assignment', 'status', 'days_late', 'mark'], rows),
      'student-totals.json': json(list),
    };
  },
};

// ---------------------------------------------------------------- 4. print-quota (examples)
const USERS = ['mei', 'tom', 'ravi', 'zoe', 'ben', 'kai', 'lena', 'dev', 'ash', 'cora', 'joy', 'nils', 'ola', 'pip', 'sana', 'uri', 'vik', 'wyn', 'yara', 'hugo'];

const printQuota = withBrief({
  id: 'print-quota',
  family: 'usage allowances',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'print-usage.csv', format: 'csv' }],
  scenario: 'Work out this month\'s printer usage and charges for each person in the office.',
  hint: 'print-usage.csv',
  examples: [
    { allowance: 30, centsPerExtra: 5, jobs: [
      { user: 'mei', pages: 10, copies: 2, colour: false, status: 'printed' },
      { user: 'tom', pages: 6, copies: 1, colour: true, status: 'printed' },
      { user: 'mei', pages: 4, copies: 1, colour: true, status: 'printed' },
      { user: 'tom', pages: 9, copies: 1, colour: false, status: 'failed' },
      { user: 'ravi', pages: 15, copies: 3, colour: false, status: 'printed' }] },
    { allowance: 50, centsPerExtra: 4, jobs: [
      { user: 'zoe', pages: 5, copies: 5, colour: true, status: 'printed' },
      { user: 'kai', pages: 12, copies: 2, colour: false, status: 'printed' },
      { user: 'kai', pages: 3, copies: 1, colour: true, status: 'printed' },
      { user: 'ben', pages: 30, copies: 1, colour: false, status: 'printed' },
      { user: 'ben', pages: 8, copies: 1, colour: true, status: 'failed' },
      { user: 'lena', pages: 26, copies: 2, colour: false, status: 'printed' }] },
    { allowance: 20, centsPerExtra: 10, jobs: [
      { user: 'dev', pages: 7, copies: 2, colour: true, status: 'printed' },
      { user: 'cora', pages: 9, copies: 2, colour: false, status: 'printed' },
      { user: 'ash', pages: 10, copies: 1, colour: false, status: 'failed' },
      { user: 'ash', pages: 18, copies: 1, colour: false, status: 'printed' },
      { user: 'cora', pages: 2, copies: 3, colour: true, status: 'failed' }] },
  ],
  conventions: [
    { id: 'copies-multiply', rule: 'A job counts pages times copies.',
      wrongReadings: [{ name: 'copies not counted', wrong: { noCopies: true } }] },
    { id: 'colour-double', rule: 'Colour pages count twice.',
      wrongReadings: [{ name: 'colour counted like black and white', wrong: { colourSingle: true } }] },
    { id: 'failed-skipped', rule: 'Failed jobs count for nothing.',
      wrongReadings: [{ name: 'failed jobs counted', wrong: { countFailed: true } }] },
    { id: 'charge-excess-only', rule: 'charge = (pages over the allowance) x centsPerExtra; nothing at or under the allowance.',
      wrongReadings: [{ name: 'every page charged once over the allowance', wrong: { chargeAll: true } }] },
    { id: 'row-order', rule: 'Rows by counted pages, largest first; equal pages by user ASCII.',
      wrongReadings: [{ name: 'rows in order of first job', wrong: { inputOrder: true } }, { name: 'rows by user only', wrong: { byUser: true } }, { name: 'rows by charge, then user', wrong: { byCharge: true } },
        { name: 'equal pages in order of first job', wrong: { tieInput: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Count the failed print jobs in input.json, colour against black-and-white, and drop those two numbers into failed-jobs.json.' },
    { kind: 'topic-question', prompt: 'How can an office cut down on wasted printing without annoying everyone who still needs paper copies?' },
  ],
  make: guarded(function build(r) {
    const allowance = r.pick([20, 30, 40, 50]), centsPerExtra = r.pick([2, 3, 4, 5, 10]);
    const users = r.sample(USERS, 5), jobs = [];
    const job = (user, o = {}) => ({ user, pages: o.pages ?? r.int(1, 12), copies: o.copies ?? r.pick([1, 1, 2, 3]), colour: o.colour ?? r.int(0, 2) === 0, status: o.status ?? 'printed' });
    const [hi, lo] = [...users.slice(0, 2)].sort(ascii).reverse(); // listed with the later name first, same total
    const same = r.int(4, Math.floor(allowance / 2));
    jobs.push(job(hi, { pages: same, copies: 1, colour: false }), job(lo, { pages: same, copies: 1, colour: false }));
    jobs.push(job(users[2], { pages: r.int(8, 16), copies: r.int(2, 3), colour: false }), job(users[2], { colour: true }));
    jobs.push(job(users[3], { colour: true, copies: r.int(1, 2) }), job(users[4]), job(users[4], { status: 'failed' }));
    for (let k = r.int(1, 2); k > 0; k--) jobs.push(job(r.pick(users.slice(2)), { status: r.pick(['printed', 'failed']) }));
    // the tied pair stays listed in the same relative position: later name first
    const rest = r.shuffle(jobs.slice(2));
    rest.splice(r.int(0, 1), 0, jobs[0]);
    rest.splice(r.int(rest.indexOf(jobs[0]) + 1, rest.length), 0, jobs[1]);
    return { allowance, centsPerExtra, jobs: rest };
  }, 2000),
  solve(input, w = {}) {
    const users = new Map();
    input.jobs.forEach((j, i) => {
      if (!users.has(j.user)) users.set(j.user, { user: j.user, pages: 0, i });
      if (j.status === 'failed' && !w.countFailed) return;
      users.get(j.user).pages += j.pages * (w.noCopies ? 1 : j.copies) * (j.colour && !w.colourSingle ? 2 : 1);
    });
    const rows = [...users.values()].map(u => ({ ...u,
      charge: u.pages > input.allowance ? (w.chargeAll ? u.pages : u.pages - input.allowance) * input.centsPerExtra : 0 }));
    if (w.byCharge) rows.sort((a, b) => (b.charge - a.charge) || ascii(a.user, b.user));
    else if (w.byUser) rows.sort((a, b) => ascii(a.user, b.user));
    else if (!w.inputOrder) rows.sort((a, b) => (b.pages - a.pages) || (w.tieInput ? a.i - b.i : ascii(a.user, b.user)));
    return { 'print-usage.csv': csv(['user', 'pages', 'charge'], rows.map(x => [x.user, x.pages, x.charge])) };
  },
}, 'Work out how much each person in the office has used the shared printers this month, and what they owe. Read input.json in the working folder. It has allowance and centsPerExtra, both whole numbers, and jobs, an array of {user, pages, copies, colour, status} in the sequence the jobs were sent. pages and copies are whole numbers, colour is true or false, and status is printed or failed. Write print-usage.csv beside input.json, with one row per user; charge is in cents. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 5. stationery-issue (examples)
const ITEMS = ['whiteboard pens', 'sticky notes', 'binders', 'folders', 'glue sticks', 'highlighters', 'A4 pads', 'scissors', 'staplers',
  'envelopes', 'rulers', 'paper clips', 'Post-it flags', 'USB sticks'];
const PEOPLE = ['amy', 'raj', 'liv', 'tom', 'eva', 'dan', 'bea', 'cal', 'noor', 'finn', 'gus', 'ida', 'jo', 'kit', 'max', 'ned', 'pam', 'sol'];

const stationeryIssue = withBrief({
  id: 'stationery-issue',
  family: 'stock allocation',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'stationery-issued.csv', format: 'csv' }],
  scenario: 'Hand out this week\'s stationery requests from the supply cupboard.',
  hint: 'stationery-issued.csv',
  examples: [
    { stock: [{ item: 'whiteboard pens', quantity: 10 }, { item: 'sticky notes', quantity: 6 }, { item: 'binders', quantity: 5 }],
      requests: [{ person: 'amy', item: 'whiteboard pens', quantity: 4 }, { person: 'raj', item: 'sticky notes', quantity: 2 },
        { person: 'liv', item: 'whiteboard pens', quantity: 5 }, { person: 'amy', item: 'whiteboard pens', quantity: 3 },
        { person: 'raj', item: 'binders', quantity: 2 }, { person: 'liv', item: 'sticky notes', quantity: 3 }] },
    { stock: [{ item: 'glue sticks', quantity: 3 }, { item: 'folders', quantity: 6 }],
      requests: [{ person: 'eva', item: 'folders', quantity: 3 }, { person: 'tom', item: 'glue sticks', quantity: 2 },
        { person: 'dan', item: 'glue sticks', quantity: 2 }, { person: 'cal', item: 'folders', quantity: 4 },
        { person: 'bea', item: 'glue sticks', quantity: 1 }] },
    { stock: [{ item: 'scissors', quantity: 2 }, { item: 'highlighters', quantity: 8 }, { item: 'A4 pads', quantity: 5 }],
      requests: [{ person: 'noor', item: 'highlighters', quantity: 3 }, { person: 'finn', item: 'A4 pads', quantity: 5 },
        { person: 'gus', item: 'highlighters', quantity: 4 }, { person: 'noor', item: 'highlighters', quantity: 2 },
        { person: 'finn', item: 'A4 pads', quantity: 1 }] },
  ],
  conventions: [
    { id: 'repeats-combined', rule: 'A person\'s requests for the same item are added together and served in one go at the place of their earliest request.',
      wrongReadings: [{ name: 'the latest request replaces earlier ones', wrong: { repeat: 'latest' } }, { name: 'each request served on its own', wrong: { repeat: 'separate' } },
        { name: 'combined, served at the place of the latest request', wrong: { repeat: 'atLatest' } }] },
    { id: 'partial-fill', rule: 'When stock runs short, the next person gets whatever is left.',
      wrongReadings: [{ name: 'all or nothing, later smaller requests still served', wrong: { allOrNothing: true } }] },
    { id: 'arrival-serving', rule: 'Requests are served in the sequence they arrived, whatever their size.',
      wrongReadings: [{ name: 'largest ask served first', wrong: { largestFirst: true } }] },
    { id: 'zero-rows-kept', rule: 'A person who gets nothing still has a row with issued 0.',
      wrongReadings: [{ name: 'rows with nothing issued left out', wrong: { dropZero: true } }] },
    { id: 'row-order', rule: 'Rows grouped by item in stock-list order, then in serving order.',
      wrongReadings: [{ name: 'serving order, not grouped', wrong: { ungrouped: true } }, { name: 'items in ASCII order', wrong: { itemsAscii: true } },
        { name: 'items in order of their earliest request', wrong: { itemsByRequest: true } }, { name: 'people in ASCII order within an item', wrong: { peopleAscii: true } },
        { name: 'within an item, most issued first', wrong: { peopleByIssued: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'If everybody in input.json got exactly what they asked for, how short would each item fall? Put the shortfall per item into cupboard-shortfall.csv.' },
    { kind: 'topic-question', prompt: 'Which stationery items does a small office usually run out of fastest, and how much should it keep in stock?' },
  ],
  make: guarded(function build(r) {
    const items = r.sample(ITEMS, 3), people = r.sample(PEOPLE, 5);
    const stock = items.map(item => ({ item, quantity: r.int(4, 9) }));
    const req = (person, item, quantity = r.int(1, 5)) => ({ person, item, quantity });
    const [x, y, z] = people, busy = items[0];
    // A repeat with someone else in between, then demand that outruns the stock.
    const requests = [req(x, busy, r.int(2, 4)), req(y, busy, r.int(3, 5)), req(x, busy, r.int(2, 3)), req(z, busy, r.int(2, 4))];
    for (const p of people.slice(1)) requests.push(req(p, r.pick(items.slice(1))));
    requests.push(req(people[4], items[1]), req(people[0], items[2]));
    // Interleave the other requests without disturbing the planted sequence on the busy item.
    const planted = requests.slice(0, 4), others = r.shuffle(requests.slice(4)), out = [];
    for (const q of planted) { out.push(q); for (let k = r.int(0, 2); k > 0 && others.length; k--) out.push(others.pop()); }
    out.push(...others);
    return { stock: r.shuffle(stock), requests: out };
  }, 2000),
  solve(input, w = {}) {
    const left = new Map(input.stock.map(s => [s.item, s.quantity]));
    const key = q => `${q.person}\0${q.item}`;
    const lines = new Map(); // key -> {person, item, asked, issued, at}
    const all = input.requests.map((q, i) => ({ ...q, i }));
    let queue;
    if (w.repeat === 'separate') queue = all.map(q => ({ ...q, parts: [q.quantity] }));
    else {
      const groups = new Map();
      for (const q of all) {
        const g = groups.get(key(q));
        if (!g) groups.set(key(q), { ...q, total: q.quantity, last: q.i });
        else { g.total = w.repeat === 'latest' ? q.quantity : g.total + q.quantity; g.last = q.i; }
      }
      queue = [...groups.values()].map(g => ({ ...g, quantity: g.total, i: w.repeat === 'atLatest' ? g.last : g.i }));
    }
    queue.sort((a, b) => (w.largestFirst ? b.quantity - a.quantity : 0) || a.i - b.i);
    queue.forEach((q, served) => {
      const have = left.get(q.item), give = w.allOrNothing ? (q.quantity <= have ? q.quantity : 0) : Math.min(q.quantity, have);
      left.set(q.item, have - give);
      const line = lines.get(key(q));
      if (line) { line.asked += q.quantity; line.issued += give; }
      else lines.set(key(q), { person: q.person, item: q.item, asked: q.quantity, issued: give, at: served });
    });
    const itemRank = new Map(input.stock.map((s, i) => [s.item, i]));
    if (w.itemsByRequest) input.requests.forEach((q, i) => itemRank.set(q.item, Math.min(...input.requests.map((x, k) => x.item === q.item ? k : Infinity)) + 1000));
    let rows = [...lines.values()].sort((a, b) => a.at - b.at);
    if (!w.ungrouped) rows.sort((a, b) => (w.itemsAscii ? ascii(a.item, b.item) : itemRank.get(a.item) - itemRank.get(b.item)) || (w.peopleAscii ? ascii(a.person, b.person) : w.peopleByIssued ? (b.issued - a.issued) || (a.at - b.at) : a.at - b.at));
    if (w.dropZero) rows = rows.filter(x => x.issued > 0);
    return { 'stationery-issued.csv': csv(['item', 'person', 'asked', 'issued'], rows.map(x => [x.item, x.person, x.asked, x.issued])) };
  },
}, 'Each week the office manager hands out stationery from the supply cupboard. Read input.json in the working folder. It has stock, an array of {item, quantity} describing what is in the cupboard, and requests, an array of {person, item, quantity} in the sequence the requests arrived. Every requested item is in stock, every quantity is a whole number, and item names are written the same way everywhere. Write stationery-issued.csv beside input.json, saying how much each person asked for and how much they get. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 6. invigilation-rota (examples)
const TEACHERS = ['Hana', 'Ollie', 'Ines', 'Marco', 'Kemi', 'Bruno', 'Rosa', 'Femi', 'Tariq', 'Lucia', 'Dmitri', 'Aisha', 'Wen', 'Pablo',
  'Greta', 'Yusuf', 'Clara', 'Nikhil', 'Saoirse', 'Emeka'];
const SUBJECTS = ['Chemistry', 'English', 'Art', 'Physics', 'Biology', 'History', 'Music', 'Maths', 'French', 'Geography', 'Spanish',
  'Economics', 'Drama', 'Computing', 'Latin', 'Psychology'];
const STARTS = ['09:00', '09:30', '10:15', '11:00', '13:00', '13:30', '14:00', '15:15'];

const invigilationRota = withBrief({
  id: 'invigilation-rota',
  family: 'rota assignment',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'invigilation-rota.csv', format: 'csv' }, { name: 'duty-count.json', format: 'json' }],
  scenario: 'Draw up the invigilation rota for exam day.',
  hint: 'invigilation-rota.csv and duty-count.json',
  examples: [
    { staff: ['Hana', 'Ollie', 'Ines', 'Marco', 'Kemi', 'Bruno'], exams: [
      { exam: 'Chemistry', start: '13:30', candidates: 31 }, { exam: 'English', start: '09:00', candidates: 30 },
      { exam: 'Art', start: '11:00', candidates: 12 }] },
    { staff: ['Rosa', 'Femi', 'Tariq'], exams: [
      { exam: 'Physics', start: '09:00', candidates: 20 }, { exam: 'Biology', start: '09:00', candidates: 45 },
      { exam: 'History', start: '14:00', candidates: 61 }] },
    { staff: ['Lucia', 'Dmitri', 'Aisha', 'Wen', 'Pablo'], exams: [
      { exam: 'Music', start: '13:00', candidates: 60 }, { exam: 'Maths', start: '09:30', candidates: 90 },
      { exam: 'French', start: '13:00', candidates: 25 }] },
  ],
  conventions: [
    { id: 'one-per-thirty', rule: 'Each exam needs one invigilator per started 30 candidates (30 needs 1, 31 needs 2).',
      wrongReadings: [{ name: 'one per full 30, at least one', wrong: { needed: 'floor' } }, { name: 'one more for every 30', wrong: { needed: 'plusOne' } }] },
    { id: 'exams-by-start', rule: 'Exams are staffed in start-time order.',
      wrongReadings: [{ name: 'exams in input order', wrong: { examsInput: true } }, { name: 'exams by name', wrong: { examsByName: true } }] },
    { id: 'same-start-by-name', rule: 'Exams starting at the same time go in ASCII order of exam name.',
      wrongReadings: [{ name: 'same start in input order', wrong: { tieInput: true } }, { name: 'same start, fewer candidates first', wrong: { tieSize: 1 } },
        { name: 'same start, more candidates first', wrong: { tieSize: -1 } }] },
    { id: 'rota-continues', rule: 'The rota carries on from the next teacher after each exam, wrapping round the staff list.',
      wrongReadings: [{ name: 'every exam starts from the top of the list', wrong: { restart: true } }] },
    { id: 'all-staff-counted', rule: 'duty-count.json lists every teacher in staff-list order, including those with 0.',
      wrongReadings: [{ name: 'teachers with no duties left out', wrong: { dropZero: true } }, { name: 'teachers in name order', wrong: { countsByName: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Tell me how many candidates in input.json sit morning exams versus afternoon exams; candidate-load.json should hold just those two totals.' },
    { kind: 'topic-question', prompt: 'What does an invigilator actually have to do during a written exam, and what should they do if they suspect a candidate of cheating?' },
  ],
  make: guarded(function build(r) {
    const subjects = r.sample(SUBJECTS, 5), starts = r.sample(STARTS, 3);
    const sizes = r.shuffle([30 * r.int(1, 2), 30 * r.int(1, 2) + 1, r.int(5, 29), r.int(32, 59), r.int(5, 59)]);
    // Two pairs share a start; in the first the ASCII-earlier exam is larger, in the second it is smaller.
    const pair = (names, [s1, s2], earlierBigger, start) => {
      const [early, late] = [...names].sort(ascii);
      const big = Math.max(s1, s2) + (s1 === s2 ? 1 : 0), small = Math.min(s1, s2);
      return [{ exam: early, start, candidates: earlierBigger ? big : small }, { exam: late, start, candidates: earlierBigger ? small : big }];
    };
    const pairs = [pair(subjects.slice(0, 2), sizes.slice(0, 2), true, starts[0]), pair(subjects.slice(2, 4), sizes.slice(2, 4), false, starts[1])];
    const exams = r.shuffle([...pairs.flat(), { exam: subjects[4], start: starts[2], candidates: sizes[4] }]);
    for (const [early, late] of pairs) { // list the ASCII-later exam of each pair before the other
      const i = exams.indexOf(early), j = exams.indexOf(late);
      if (i < j) [exams[i], exams[j]] = [exams[j], exams[i]];
    }
    const need = exams.reduce((s, e) => s + ceilDiv(e.candidates, 30), 0);
    return { staff: r.sample(TEACHERS, need + r.int(1, 2)), exams };
  }, 2000),
  solve(input, w = {}) {
    const needed = c => w.needed === 'floor' ? Math.max(1, Math.floor(c / 30)) : w.needed === 'plusOne' ? Math.floor(c / 30) + 1 : ceilDiv(c, 30);
    const exams = input.exams.map((e, i) => ({ ...e, i }));
    if (w.examsByName) exams.sort((a, b) => ascii(a.exam, b.exam));
    else if (!w.examsInput) exams.sort((a, b) => (toMin(a.start) - toMin(b.start)) || (w.tieSize ? w.tieSize * (a.candidates - b.candidates) : 0)
      || (w.tieInput ? a.i - b.i : ascii(a.exam, b.exam)));
    const counts = new Map(input.staff.map(s => [s, 0])), rows = [];
    let next = 0;
    for (const e of exams) {
      if (w.restart) next = 0;
      for (let k = needed(e.candidates); k > 0; k--) {
        const who = input.staff[next % input.staff.length];
        next++;
        counts.set(who, counts.get(who) + 1);
        rows.push([e.exam, e.start, who]);
      }
    }
    let list = input.staff.map(name => ({ name, duties: counts.get(name) }));
    if (w.countsByName) list.sort((a, b) => ascii(a.name, b.name));
    if (w.dropZero) list = list.filter(x => x.duties > 0);
    return { 'invigilation-rota.csv': csv(['exam', 'start', 'invigilator'], rows), 'duty-count.json': json(list) };
  },
}, 'Draw up the invigilation rota for one exam day. Read input.json in the working folder. It has staff, the list of teachers available to invigilate, and exams, an array of {exam, start, candidates}: the subject, its 24-hour HH:MM start time and how many candidates are sitting it. Exam names and teacher names are unique. Write invigilation-rota.csv and duty-count.json beside input.json. '
  + EXAMPLES_OUTRO);

// ---------------------------------------------------------------- 7. class-register (examples)
const PUPILS = ['Maya', 'Leo', 'Ada', 'Sam', 'Zara', 'Ivan', 'Beth', 'Tom', 'Nell', 'Gia', 'Omar', 'Ruby', 'Kit', 'Priya', 'Jude', 'Elsa',
  'Felix', 'Hattie', 'Rafi', 'Wanda'];

const longestRun = (marks, w) => {
  let best = 0, run = 0;
  for (const m of marks) {
    if (m === 'A' || (m === 'E' && w.excusedAbsent)) { run++; best = Math.max(best, run); }
    else if (m === 'E') { if (w.excusedRun === 'breaks') run = 0; else if (w.excusedRun === 'counts') { run++; best = Math.max(best, run); } }
    else run = 0;
  }
  return best;
};

const classRegister = withBrief({
  id: 'class-register',
  family: 'streaks & alerts',
  style: 'examples',
  split: 'study',
  outputs: [{ name: 'register-summary.csv', format: 'csv' }, { name: 'absence-alerts.json', format: 'json' }],
  scenario: 'Summarise the class register and flag the pupils whose absences need following up.',
  hint: 'register-summary.csv and absence-alerts.json',
  examples: [
    { register: [{ pupil: 'Maya', marks: 'AAAPPP' }, { pupil: 'Leo', marks: 'APAPAP' }, { pupil: 'Ada', marks: 'LLPAAP' }, { pupil: 'Sam', marks: 'PPPPPL' }] },
    { register: [{ pupil: 'Ivan', marks: 'AEAAP' }, { pupil: 'Beth', marks: 'PELEP' }, { pupil: 'Zara', marks: 'AAAAP' }] },
    { register: [{ pupil: 'Tom', marks: 'AAAPAA' }, { pupil: 'Nell', marks: 'PAAAEP' }, { pupil: 'Gia', marks: 'AEAPAA' }, { pupil: 'Omar', marks: 'EALAAP' }] },
  ],
  conventions: [
    { id: 'late-is-present', rule: 'L counts as present.',
      wrongReadings: [{ name: 'only P counts as present', wrong: { lateNotPresent: true } }] },
    { id: 'excused-neither', rule: 'E counts neither as present nor as absent.',
      wrongReadings: [{ name: 'E counted as absent', wrong: { excusedAbsent: true } }, { name: 'E counted as present', wrong: { excusedPresent: true } }] },
    { id: 'excused-run', rule: 'E inside a run of absences neither breaks it nor adds to its length.',
      wrongReadings: [{ name: 'E breaks the run', wrong: { excusedRun: 'breaks' } }, { name: 'E adds to the run', wrong: { excusedRun: 'counts' } }] },
    { id: 'alert-threshold', rule: 'A pupil is flagged when their longest run of absences is 3 or more.',
      wrongReadings: [{ name: 'flagged only from 4', wrong: { alertFrom: 4 } }, { name: 'flagged on 3 absences in total', wrong: { alertOnTotal: true } }] },
    { id: 'alert-order', rule: 'Alerts by longest run, longest first; equal runs by name ASCII.',
      wrongReadings: [{ name: 'alerts by name only', wrong: { alertsByName: true } }, { name: 'alerts in register order', wrong: { alertsListed: true } },
        { name: 'alerts by number of absences', wrong: { alertsByAbsent: true } }] },
  ],
  nearMisses: [
    { kind: 'same-inputs-different-operation', prompt: 'Go through the register in input.json day by day and note how many pupils turned up late each day, one line per day, in daily-lateness.csv.' },
    { kind: 'topic-question', prompt: 'At what point should a school get in touch with parents about a child\'s absences, and what usually helps bring them back?' },
  ],
  make: guarded(function build(r) {
    const names = r.sample(PUPILS, 5), [early, late] = names.slice(0, 2).sort(ascii);
    // Seven-day patterns for each planted role (no EE anywhere, E only ever between or beside absences or presences).
    const roles = [
      [late, ['AAAPAAP', 'PAAALAA', 'AAPLAAA', 'AAALPAA']], // run of exactly 3, five absences
      [early, ['PAEAAPL', 'LAAEAPP', 'PPAEAAL', 'APLAEAA']], // run of 3 through an E, fewer absences
      [names[2], ['AAAAPLP', 'PLAAAAP', 'PPLAAAA', 'LAAAAPE']], // run of 4
      [names[3], ['AEAPAAL', 'PAAPAEA', 'AAPLAEA', 'LAEAPAA']], // four absences, never three in a row
      [names[4], ['PPLPEPP', 'PLPPPAP', 'LPPAPPE', 'PEPPLPL']],
    ];
    return { register: r.shuffle(roles.map(([pupil, options]) => ({ pupil, marks: r.pick(options) }))) };
  }, 2000),
  solve(input, w = {}) {
    const rows = input.register.map((p, i) => {
      const m = [...p.marks];
      const present = m.filter(c => c === 'P' || (c === 'L' && !w.lateNotPresent) || (c === 'E' && w.excusedPresent)).length;
      const absent = m.filter(c => c === 'A' || (c === 'E' && w.excusedAbsent)).length;
      return { pupil: p.pupil, present, absent, run: longestRun(m, w), i };
    });
    let alerts = rows.filter(x => w.alertOnTotal ? x.absent >= 3 : x.run >= (w.alertFrom ?? 3));
    alerts = w.alertsListed ? alerts : [...alerts].sort((a, b) => (w.alertsByName ? 0 : w.alertsByAbsent ? b.absent - a.absent : b.run - a.run) || ascii(a.pupil, b.pupil));
    return {
      'register-summary.csv': csv(['pupil', 'present', 'absent', 'longest_absence'], rows.map(x => [x.pupil, x.present, x.absent, x.run])),
      'absence-alerts.json': json(alerts.map(x => x.pupil)),
    };
  },
}, 'Summarise a class register. Read input.json in the working folder. It has register, an array of {pupil, marks}, where marks holds one letter per school day, in day sequence: P (present), L (late), A (absent) or E (authorised absence). Pupil names are unique. Write register-summary.csv and absence-alerts.json beside input.json. '
  + EXAMPLES_OUTRO);

const B = defineBatch({
  batch: 4,
  tasks: [enrolmentCaps, trainingCredits, lateCoursework, printQuota, stationeryIssue, invigilationRota, classRegister],
  topicWords: ['invigilat', 'enrolment', 'elective', 'stationery', 'supply cupboard', 'print job', 'coursework', 'late-work', 'training credit',
    'class register', 'pupil'],
});
export const { BATCH, TASKS, TASK_IDS, TOPIC_WORDS, task, outputsFor, promptFor, makeCase, nearMisses, wrongReadings } = B;
