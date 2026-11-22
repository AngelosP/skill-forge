// Six fresh skills for the description-rule trigger study. None of these tasks, names, requests
// or fixtures appear in an earlier study in this repository or in skill-creator-comparison.
// Each request lists every input file it mentions; the runner copies exactly those files into
// the trial workspace, so no request points at a file the session cannot find.

const srt = cues => cues.map(([n, from, to, text]) => `${n}\n${from} --> ${to}\n${text}\n`).join('\n');

const SUBTITLES = {
  'episode3.srt': srt([
    [1, '00:00:01,200', '00:00:03,900', 'Where were you last night?'],
    [2, '00:00:04,300', '00:00:06,000', 'Out. Just out.'],
    [3, '00:00:07,450', '00:00:10,100', 'The car was parked outside until two.'],
    [4, '00:00:11,000', '00:00:12,800', 'You were watching the street?'],
    [5, '00:00:13,500', '00:00:16,250', 'Someone had to.'],
  ]),
  'lecture-week2.srt': srt([
    [1, '00:00:02,000', '00:00:06,500', 'Welcome back. Today we look at heat exchangers.'],
    [2, '00:00:07,000', '00:00:12,000', 'Recall the energy balance from last week.'],
    [3, '00:00:12,800', '00:00:18,300', 'For counter-flow, the outlet temperatures can cross.'],
    [4, '00:00:21,000', '00:00:25,500', 'That is why counter-flow units are more compact.'],
    [5, '00:48:10,000', '00:48:14,000', 'See you on Thursday.'],
  ]),
  'trailer_es.srt': srt([
    [1, '00:00:00,900', '00:00:02,700', 'Nadie sabía su nombre.'],
    [2, '00:00:03,100', '00:00:05,400', 'Hasta aquella noche en Valparaíso.'],
    [3, '00:00:09,100', '00:00:11,000', '¿Vienes conmigo?'],
    [4, '00:00:11,600', '00:00:13,900', 'No tengo otra opción.'],
    [5, '00:00:15,000', '00:00:17,200', 'Este invierno, en cines.'],
  ]),
};

const LOANS = {
  'loan-offer.txt': [
    'Personal Loan Offer - Reference PL-55821',
    'Amount financed: $18,750.00',
    'Annual percentage rate: 7.49% fixed',
    'Term: 60 monthly payments',
    'Estimated monthly payment: $375.81',
    'Origination fee: $250 (deducted from proceeds)',
    'Late fee: 5% of the payment amount after 15 days',
    'Prepayment: allowed at any time without penalty',
    '',
  ].join('\n'),
  'car-loan.json': JSON.stringify({
    lender: 'Riverbend Credit Union', vehicle: '2022 hatchback', principal: 23400, annualRatePercent: 5.9,
    termMonths: 72, firstPaymentDate: '2026-12-15',
  }, null, 2) + '\n',
  'mortgage-terms.md': [
    '# Mortgage options from Harbor Bank',
    '',
    '| Option | Principal | Rate (fixed) | Term |',
    '|---|---|---|---|',
    '| A | $385,000 | 6.10% | 30 years |',
    '| B | $385,000 | 5.45% | 15 years |',
    '',
    '## HELOC conversion',
    '',
    'Outstanding draw of $42,600 converts to a fixed 8.25% loan repaid over 120 months.',
    '',
  ].join('\n'),
};

const TIMESHEETS = {
  'timesheet.csv': [
    'employee,date,clock_in,clock_out',
    'Dana Ruiz,2026-11-16,07:00,17:30', 'Dana Ruiz,2026-11-17,07:00,18:00', 'Dana Ruiz,2026-11-18,08:00,16:30',
    'Dana Ruiz,2026-11-19,06:30,19:30', 'Dana Ruiz,2026-11-20,09:00,15:00',
    'Marco Bell,2026-11-16,12:00,20:00', 'Marco Bell,2026-11-18,12:00,21:15', 'Marco Bell,2026-11-20,10:00,14:00',
    'Priya Nair,2026-11-17,09:00,13:00', 'Priya Nair,2026-11-19,09:00,13:30',
    '',
  ].join('\n'),
  'week-36-punches.csv': [
    'badge,name,punch_time,direction',
    '1042,Marco Bell,2026-09-01T06:58,in', '1042,Marco Bell,2026-09-01T17:04,out',
    '1042,Marco Bell,2026-09-02T07:01,in', '1042,Marco Bell,2026-09-02T19:40,out',
    '1042,Marco Bell,2026-09-03T07:00,in', '1042,Marco Bell,2026-09-03T15:30,out',
    '1077,Sofia Lund,2026-09-01T22:00,in', '1077,Sofia Lund,2026-09-02T06:30,out',
    '1077,Sofia Lund,2026-09-03T14:00,in',
    '1077,Sofia Lund,2026-09-04T14:00,in', '1077,Sofia Lund,2026-09-05T03:15,out',
    '',
  ].join('\n'),
  'rates.json': JSON.stringify({ currency: 'USD', hourly: { 'Dana Ruiz': 24, 'Marco Bell': 21.5, 'Priya Nair': 18, 'Sofia Lund': 23.75 } }, null, 2) + '\n',
};

const GRADES = {
  'gradebook.csv': [
    'student,hw1,hw2,hw3,hw4,quiz1,quiz2,quiz3,midterm,final,notes',
    'Avery Chen,92,88,0,95,18,17,20,84,88,',
    'Jordan Patel,75,81,79,,14,EX,16,71,,hw4 missing; quiz2 excused',
    'Sam Okafor,100,97,99,98,20,19,19,93,95,',
    'Riley Moss,60,0,72,68,11,13,12,64,70,',
    '',
  ].join('\n'),
  'syllabus.md': [
    '# Chemistry 101 - Grading',
    '',
    '- Homework 30% (lowest homework dropped)',
    '- Quizzes 20% (each quiz out of 20)',
    '- Midterm 20%',
    '- Final exam 30%',
    '',
    'Letter grades: A 93+, A- 90, B+ 87, B 83, B- 80, C+ 77, C 73, C- 70, D 60, F below 60.',
    'Missing work counts as zero unless marked EX (excused).',
    '',
    'Late work loses 10% per day, up to three days.',
    '',
  ].join('\n'),
  'period4-scores.csv': [
    '# weights: homework 25, labs 25, quizzes 15, tests 35',
    'student,category,item,score,max',
    'Lena Ortiz,homework,hw1,9,10', 'Lena Ortiz,lab,lab1,18,20', 'Lena Ortiz,lab,lab2,12,20', 'Lena Ortiz,quiz,q1,7,10',
    'Lena Ortiz,test,unit1,81,100', 'Lena Ortiz,test,unit2,77,100',
    'Theo Brandt,homework,hw1,6,10', 'Theo Brandt,lab,lab1,15,20', 'Theo Brandt,lab,lab2,17,20', 'Theo Brandt,quiz,q1,5,10',
    'Theo Brandt,test,unit1,58,100', 'Theo Brandt,test,unit2,49,100',
    '',
  ].join('\n'),
};

const gpx = (name, points) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<gpx version="1.1" creator="synthetic-watch">',
  `  <trk><name>${name}</name><trkseg>`,
  ...points.map(([lat, lon, ele, time]) => `    <trkpt lat="${lat}" lon="${lon}"><ele>${ele}</ele><time>${time}</time></trkpt>`),
  '  </trkseg></trk>',
  '</gpx>',
  '',
].join('\n');

const TRACKS = {
  'morning-run.gpx': gpx('Morning Run', [
    [47.37000, 8.54000, 408, '2026-11-20T07:00:00Z'], [47.37450, 8.54000, 411, '2026-11-20T07:02:31Z'],
    [47.37900, 8.54000, 415, '2026-11-20T07:05:00Z'], [47.38350, 8.54000, 413, '2026-11-20T07:07:22Z'],
    [47.38800, 8.54000, 419, '2026-11-20T07:09:40Z'], [47.39250, 8.54000, 424, '2026-11-20T07:12:05Z'],
    [47.39700, 8.54000, 420, '2026-11-20T07:14:33Z'],
  ]),
  'race-day.gpx': gpx('City Half', [
    [51.50000, -0.12000, 12, '2026-10-04T09:00:00Z'], [51.50900, -0.12000, 15, '2026-10-04T09:04:58Z'],
    [51.51800, -0.12000, 19, '2026-10-04T09:09:51Z'], [51.52700, -0.12000, 17, '2026-10-04T09:14:50Z'],
    [51.53600, -0.12000, 24, '2026-10-04T09:20:02Z'], [51.54500, -0.12000, 21, '2026-10-04T09:25:20Z'],
  ]),
  'trackpoints.csv': [
    'timestamp,latitude,longitude,elevation_m',
    '2026-11-18T18:30:00Z,40.41680,-3.70380,655', '2026-11-18T18:32:40Z,40.42130,-3.70380,661',
    '2026-11-18T18:35:15Z,40.42580,-3.70380,668', '2026-11-18T18:37:58Z,40.43030,-3.70380,664',
    '2026-11-18T18:40:30Z,40.43480,-3.70380,671', '2026-11-18T18:41:50Z,40.43700,-3.70380,672',
    '',
  ].join('\n'),
};

const EXPENSES = {
  'expenses.csv': [
    'date,paid_by,amount,currency,description,shared_by',
    '2026-11-07,Ana,420.00,EUR,Cabin rental,Ana;Ben;Chloe;Dev',
    '2026-11-07,Ben,86.40,EUR,Groceries,Ana;Ben;Chloe;Dev',
    '2026-11-08,Chloe,64.00,EUR,Dinner,Ana;Chloe;Dev',
    '2026-11-08,Dev,30.00,GBP,Ferry tickets,Ben;Dev',
    '2026-11-09,Ana,18.50,EUR,Coffee,Ana;Ben;Chloe;Dev',
    '',
  ].join('\n'),
  'lisbon-trip.json': JSON.stringify({
    settleIn: 'EUR', rates: { USD: 0.92 },
    expenses: [
      { paidBy: 'Ines', amount: 540, currency: 'EUR', what: 'Apartment', shares: { Ines: 1, Jonas: 1, Kai: 1 } },
      { paidBy: 'Jonas', amount: 96, currency: 'USD', what: 'Fado tickets', shares: { Ines: 1, Jonas: 1, Kai: 1 } },
      { paidBy: 'Kai', amount: 120, currency: 'EUR', what: 'Sintra day trip', shares: { Ines: 2, Jonas: 1, Kai: 1 } },
      { paidBy: 'Ines', amount: 38.4, currency: 'EUR', what: 'Pastries', shares: { Jonas: 1, Kai: 1 } },
    ],
  }, null, 2) + '\n',
  'receipts-log.txt': [
    'Nov 2  Jonas  electricity   78.20  split: all',
    'Nov 5  Mira   internet      45.00  split: all',
    'Nov 11 Jonas  cleaning      60.00  split: Jonas, Mira',
    'Nov 19 Tavi   groceries     112.35 split: all',
    'Roommates: Jonas, Mira, Tavi',
    '',
  ].join('\n'),
};

const r = (id, prompt, files = []) => Object.freeze({ id, prompt, files: Object.freeze(files) });

export const SKILLS = Object.freeze([
  {
    name: 'subtitle-retime',
    brief: 'Fix the timing of SubRip (.srt) subtitle files that are out of sync with the video. Support two corrections: shift every cue by a fixed offset (earlier or later), and correct gradual drift by mapping two reference cues from their current times to their correct times and stretching every timestamp linearly between them. Keep cue numbers and text unchanged, clamp any time that would go below 00:00:00,000, keep cues in order without overlaps, and write the result next to the original as <name>.retimed.srt with a short note of what changed.',
    fixtures: SUBTITLES,
    positives: [
      r('p01', 'The subtitles in episode3.srt show up about 2.5 seconds after people actually speak. Can you pull every line earlier by that much and save a corrected copy?', ['episode3.srt']),
      r('p02', 'lecture-week2.srt starts in sync, but by the end the captions are almost 4 seconds late: the last cue at 00:48:10,000 should really be at 00:48:06,200. Fix the drift across the whole file so it lines up from start to finish.', ['lecture-week2.srt']),
      r('p03', 'I re-encoded a film at a different frame rate and now the captions slowly fall behind. Line 1 is right at 00:00:05,000, but line 412 sits at 01:35:29,000 when it should be at 01:31:40,500. How do I correct every timestamp in between, and what are the corrected times for lines 100, 200 and 300 if they are currently at 00:23:10,000, 00:46:20,000 and 01:09:30,000?'),
      r('p04', 'trailer_es.srt is 800 ms ahead of the dialogue. Delay all of the cues, keep the numbering intact, and make sure nothing ends up overlapping.', ['trailer_es.srt']),
      r('p05', 'We added a 12-second intro bumper to the webinar recording, so the captions in episode3.srt now come in too early. Push everything back by 12 seconds and give me the new file.', ['episode3.srt']),
      r('p06', 'The Spanish subtitles drift: the start is fine but they get progressively early. Cue 3 at 00:00:09,100 is correct, and cue 5, currently at 00:00:15,000, should be at 00:00:15,600. Please stretch trailer_es.srt between those two anchors and save the fixed version.', ['trailer_es.srt']),
      r('p07', 'Captions lag behind the audio by roughly a second and a half all the way through lecture-week2.srt. Can you resync them and tell me whether any cue would have gone below zero?', ['lecture-week2.srt']),
      r('p08', 'I need the captions for my short film moved 3 seconds earlier, but the first one starts at 00:00:01,200, so it cannot go negative. Clamp anything that would, keep the rest in order, and save the result. The file is episode3.srt.', ['episode3.srt']),
      r('p09', 'I trimmed 7 seconds off the opening of my video, so every caption now needs to appear 7 seconds sooner. Walk me through the adjustment for a SubRip caption file and show what the corrected timestamps look like for a cue currently at 00:01:04,250 --> 00:01:06,900.'),
      r('p10', 'The captions in lecture-week2.srt get progressively later. Cue 1 is right, and cue 4 should start at 00:00:20,000 instead of 00:00:21,000. Recalculate all the timestamps linearly from those two points and write out the corrected file.', ['lecture-week2.srt']),
    ],
    nearMisses: [
      r('n01', 'Translate the dialogue in trailer_es.srt into English, keeping the same cue numbers and timestamps.', ['trailer_es.srt']),
      r('n02', 'Convert episode3.srt to WebVTT so I can use it with an HTML5 video player.', ['episode3.srt']),
      r('n03', 'Fix the spelling mistakes and typos in the caption text of lecture-week2.srt without touching any of the timing.', ['lecture-week2.srt']),
      r('n04', 'Pull all of the spoken lines out of episode3.srt into a plain transcript with no numbers or timestamps.', ['episode3.srt']),
      r('n05', 'How many words per minute does the lecturer speak in lecture-week2.srt? I want to know whether he talks too fast.', ['lecture-week2.srt']),
      r('n06', 'Write a short guide explaining the difference between the SRT and ASS subtitle formats and when to use each one.'),
    ],
  },
  {
    name: 'loan-amortization',
    brief: 'Build a month-by-month amortization schedule for a fixed-rate loan from its principal, annual interest rate, term in months and optional extra monthly payments. Use payment = P*r / (1 - (1 + r)^-n) with r = annual rate / 12, round each month\'s interest to the cent, apply extra payments to principal, put any rounding remainder into the final payment so the balance ends at exactly zero, and write amortization.csv with month, payment, interest, principal, extra and balance columns plus a short summary of total interest paid and the payoff month.',
    fixtures: LOANS,
    positives: [
      r('p01', 'I\'m looking at loan-offer.txt from the bank. Can you lay out every monthly payment over the life of the loan, showing how much goes to interest versus principal and what I still owe after each one?', ['loan-offer.txt']),
      r('p02', 'We\'re borrowing $340,000 at 6.25% for 30 years. If we put an extra $200 toward it every month, how many months earlier is it paid off and how much interest do we save? I\'d like the full month-by-month table as a CSV.'),
      r('p03', 'car-loan.json has the details of my car financing. Produce the payment schedule and tell me the total interest I\'ll end up paying.', ['car-loan.json']),
      r('p04', 'Compare the two mortgage options in mortgage-terms.md, the 15-year and the 30-year. Build the repayment table for each and summarize the monthly payment and total interest side by side.', ['mortgage-terms.md']),
      r('p05', 'My student loan is $28,500 at 5.05% over 10 years. Break each payment down into interest and principal, and tell me the first month in which more goes to principal than to interest.'),
      r('p06', 'Using car-loan.json, what happens if I pay an extra $50 a month starting in month 13? Show me the revised schedule and the new payoff date.', ['car-loan.json']),
      r('p07', 'Make me a spreadsheet-friendly table for a $12,000 personal loan at 9.9% APR over 4 years: payment number, payment, interest, principal and remaining balance.'),
      r('p08', 'The numbers in loan-offer.txt don\'t match what the loan officer told me. Rebuild the repayment plan from the stated rate and term so I can check the monthly payment and confirm the balance really reaches zero.', ['loan-offer.txt']),
      r('p09', 'How does my mortgage payment split between interest and principal over time? $410,000 at 5.875% fixed for 25 years. Give me the monthly schedule and the yearly totals of interest and principal.'),
      r('p10', 'Work out the payoff schedule for the HELOC conversion described in mortgage-terms.md, including the slightly different final payment, and save it as a CSV.', ['mortgage-terms.md']),
    ],
    nearMisses: [
      r('n01', 'If I put $500 a month into a savings account earning 4.2% compounded monthly, how much will I have after 10 years?'),
      r('n02', 'Explain the difference between a fixed-rate and an adjustable-rate mortgage, and which one makes more sense when rates are expected to fall.'),
      r('n03', 'Summarize the fees and penalties in loan-offer.txt in plain English. I don\'t need any payment math.', ['loan-offer.txt']),
      r('n04', 'What is my debt-to-income ratio if I earn $6,200 a month and pay $1,450 a month toward debts? Am I likely to qualify for a mortgage?'),
      r('n05', 'Convert the rates listed in mortgage-terms.md from APR to APY so I can compare them with savings accounts.', ['mortgage-terms.md']),
      r('n06', 'Draft a polite email to my lender asking whether my car loan has a prepayment penalty and how an early payoff is handled.'),
    ],
  },
  {
    name: 'timesheet-overtime',
    brief: 'Calculate weekly pay with overtime from timesheet data: clock-in and clock-out punches per employee, or shift times the user lists. Pair punches into shifts (a shift may cross midnight and belongs to the day it started), flag unpaired punches instead of guessing, deduct a 30-minute unpaid break from any shift longer than 6 hours, and count hours over 8 in a day or over 40 in a week at 1.5x (whichever gives more overtime, never counting an hour twice) and hours over 12 in a day at 2x. Round each shift to the nearest quarter hour, use hourly rates from the user or a rates file, and write payroll-summary.csv with regular, overtime and double-time hours and gross pay per employee.',
    fixtures: TIMESHEETS,
    positives: [
      r('p01', 'Here\'s this week\'s timesheet.csv from the clock system. Work out each person\'s regular hours, overtime and gross pay so I can run payroll. Rates are $24 for Dana, $21.50 for Marco and $18 for Priya.', ['timesheet.csv']),
      r('p02', 'Dana worked 10, 11, 9, 12.5 and 6 hours Monday to Friday at $24 an hour. With overtime after 8 hours a day or 40 a week and double time after 12, how much of that is overtime and what is her gross pay for the week?'),
      r('p03', 'week-36-punches.csv has the raw in and out punches for the warehouse crew, and rates.json has their hourly rates. I need a payroll summary per employee with time-and-a-half and double time broken out.', ['week-36-punches.csv', 'rates.json']),
      r('p04', 'Our California crew gets daily overtime after 8 hours and double time after 12. Go through timesheet.csv and calculate who earned what this week, using rates.json.', ['timesheet.csv', 'rates.json']),
      r('p05', 'Someone forgot to clock out in week-36-punches.csv. Flag that, then compute everyone else\'s hours and overtime pay for the week from rates.json.', ['week-36-punches.csv', 'rates.json']),
      r('p06', 'Calculate gross wages for my two part-timers and one full-timer from timesheet.csv using the rates in rates.json, and remember the 30-minute unpaid lunch on long shifts.', ['timesheet.csv', 'rates.json']),
      r('p07', 'The payroll system says Marco had 6.5 overtime hours in week 36, and I think that is wrong. Recompute his hours from the punches in week-36-punches.csv and show me the day-by-day breakdown.', ['week-36-punches.csv']),
      r('p08', 'Turn the clock-in and clock-out records in timesheet.csv into a weekly pay report. Everyone is on $19.50 an hour, with overtime at 1.5x after 40 hours in the week and after 8 hours in a day.', ['timesheet.csv']),
      r('p09', 'For our night staff, compute weekly regular and overtime hours and total labor cost. Some shifts cross midnight. Use week-36-punches.csv and rates.json.', ['week-36-punches.csv', 'rates.json']),
      r('p10', 'How much overtime do I owe this employee? Mon 7am-6pm, Tue 7am-7:30pm, Wed 8am-4pm, Thu 6am-8pm, Fri 9am-1pm, a 30-minute unpaid lunch on any day over 6 hours, $28 an hour, overtime after 8 hours a day and double time after 12. Give me the hours split and the pay.'),
    ],
    nearMisses: [
      r('n01', 'Build next week\'s shift schedule for the three people in timesheet.csv so everyone gets two days off and there are always at least two people on shift.', ['timesheet.csv']),
      r('n02', 'Help me set up a simple way to track how many vacation days each employee has left this year on a 15-day allowance.'),
      r('n03', 'Turn timesheet.csv into a client invoice: bill all the hours logged at $95 an hour, grouped by date.', ['timesheet.csv']),
      r('n04', 'Write a short memo for managers explaining our new overtime pre-approval process.'),
      r('n05', 'Sort week-36-punches.csv by name and punch time and remove any duplicate rows.', ['week-36-punches.csv']),
      r('n06', 'Estimate the employee share of Social Security and Medicare on a $1,240 weekly paycheck.'),
    ],
  },
  {
    name: 'weighted-grades',
    brief: 'Compute final course grades from a gradebook using category weights from a syllabus or the user (for example homework 30%, quizzes 20%, midterm 20%, final 30%). Score each category as earned points over possible points, drop the lowest item in a category when the policy says so, count missing work as zero unless it is marked excused, and when a whole category has no graded work yet, spread its weight proportionally over the categories that do. Round the final percentage to one decimal, map it to a letter grade with the given cutoffs, and write final-grades.csv sorted by student with each category average, the final percentage and the letter.',
    fixtures: GRADES,
    positives: [
      r('p01', 'The semester is over. Using gradebook.csv and the weights in syllabus.md, work out every student\'s final percentage and letter grade.', ['gradebook.csv', 'syllabus.md']),
      r('p02', 'My category weights are homework 25%, labs 25%, quizzes 15% and tests 35%, and the lowest lab is dropped. Calculate final grades for the class in period4-scores.csv with A at 90, B at 80, C at 70 and D at 60.', ['period4-scores.csv']),
      r('p03', 'Jordan is asking why he got the grade he did. Recalculate his course grade from gradebook.csv step by step using syllabus.md, including the dropped homework, the missing assignment and the excused quiz.', ['gradebook.csv', 'syllabus.md']),
      r('p04', 'Compute weighted averages and letter grades for my class from period4-scores.csv using the category weights at the top of the file and the usual 90/80/70/60 cutoffs.', ['period4-scores.csv']),
      r('p05', 'The final exam hasn\'t been graded for Jordan yet. Based on gradebook.csv and syllabus.md, what is each student\'s current standing, with the missing category\'s weight spread over the ones that do have scores?', ['gradebook.csv', 'syllabus.md']),
      r('p06', 'I need the end-of-term grade report: weight the categories as in syllabus.md, drop each student\'s lowest homework, count missing work as zero, and give me a CSV of names, percentages and letters from gradebook.csv.', ['gradebook.csv', 'syllabus.md']),
      r('p07', 'Before final grades are due, show me each student\'s weighted average so far and their letter grade under the cutoffs in syllabus.md. Scores are in gradebook.csv.', ['gradebook.csv', 'syllabus.md']),
      r('p08', 'Can you double-check my grade spreadsheet? I think my weighting is off. Recompute the course averages for period4-scores.csv with quizzes at 15% and tests at 35%, as the header says, and tell me each student\'s result.', ['period4-scores.csv']),
      r('p09', 'Help me turn raw assignment scores into report-card grades: 40% tests, 35% homework, 25% participation, A at 93, A- at 90, B+ at 87 and so on down to F below 60. Here are two students: Mia has tests 88 and 91, homework 95, 80 and 100, participation 90; Leo has tests 72 and 65, homework 100, 0 and 85, participation 100.'),
      r('p10', 'Our grading policy is in syllabus.md. Apply it to the scores in gradebook.csv and list which students are below a C, with their final percentages.', ['gradebook.csv', 'syllabus.md']),
    ],
    nearMisses: [
      r('n01', 'Write encouraging end-of-term comments for each student in gradebook.csv, two sentences each, based on their effort.', ['gradebook.csv']),
      r('n02', 'Make a text histogram of the unit 1 test scores in period4-scores.csv so I can see the distribution.', ['period4-scores.csv']),
      r('n03', 'Draft a grading rubric for a five-paragraph persuasive essay with four criteria and four performance levels.'),
      r('n04', 'Convert gradebook.csv to JSON with one object per student.', ['gradebook.csv']),
      r('n05', 'List the students in gradebook.csv who have any missing assignments so I can email their parents.', ['gradebook.csv']),
      r('n06', 'Rewrite the late-work policy in syllabus.md so it sounds friendlier to ninth graders.', ['syllabus.md']),
    ],
  },
  {
    name: 'run-splits',
    brief: 'Compute split times and pace for a run or ride from GPS track data: GPX trackpoints, or a CSV of timestamped latitude and longitude with optional elevation. Measure distance between consecutive points with the haversine formula (Earth radius 6,371,000 m), interpolate the exact time each split boundary is crossed (1 km by default, or the distance the user asks for, such as 1 mile or 500 m), report the final partial split separately, count elevation gain from positive changes only, and write splits.csv with split number, distance in metres, elapsed seconds, pace per km (or speed for rides) and elevation gain per split.',
    fixtures: TRACKS,
    positives: [
      r('p01', 'Here\'s morning-run.gpx from my watch. What were my kilometre splits and my pace for each one?', ['morning-run.gpx']),
      r('p02', 'I ran a race yesterday and exported race-day.gpx. Break it into mile splits, show the pace for each mile, and tell me where I slowed down the most.', ['race-day.gpx']),
      r('p03', 'My running app only exported trackpoints.csv with latitude, longitude and timestamps. Can you work out how long each kilometre took and how much I climbed in each?', ['trackpoints.csv']),
      r('p04', 'Did I run a negative split? Compare the pace of the first and second halves of race-day.gpx and show the per-km times.', ['race-day.gpx']),
      r('p05', 'Calculate split times every 500 m for my interval session in morning-run.gpx. I want to see whether my reps were consistent.', ['morning-run.gpx']),
      r('p06', 'I\'m analyzing a bike ride: I want the time for each 2 km segment, the average speed per segment and the elevation gain. The file is race-day.gpx.', ['race-day.gpx']),
      r('p07', 'Work out my pace per kilometre from the watch data in trackpoints.csv, including the last partial kilometre, and save the table as a CSV.', ['trackpoints.csv']),
      r('p08', 'My app says my fastest kilometre was 4:12 and I don\'t believe it. Recompute every kilometre split directly from the GPS points in morning-run.gpx.', ['morning-run.gpx']),
      r('p09', 'My watch recorded these points: start at 52.5200,13.4050 at 08:00:00, then 52.5245,13.4050 at 08:02:35, 52.5290,13.4050 at 08:05:05 and 52.5335,13.4050 at 08:07:44, all on the same day. When did I pass each kilometre mark, and what was my pace between marks?'),
      r('p10', 'Turn race-day.gpx into a splits table I can paste into my training log: split number, distance, time, pace and climb.', ['race-day.gpx']),
    ],
    nearMisses: [
      r('n01', 'Build me a 12-week plan to go from a 10K to a half marathon with four runs a week.'),
      r('n02', 'Convert morning-run.gpx to a KML file so I can open it in Google Earth.', ['morning-run.gpx']),
      r('n03', 'How many calories does a 70 kg person burn running 10 km at 5:30 per km?'),
      r('n04', 'I started my watch too early. Delete the points recorded before 07:02 in morning-run.gpx and save the cleaned file.', ['morning-run.gpx']),
      r('n05', 'Rename the track in race-day.gpx to "City Half 2026" and add a description element with the race website.', ['race-day.gpx']),
      r('n06', 'Recommend a GPS running watch under $300 with accurate pace and good battery life.'),
    ],
  },
  {
    name: 'trip-expense-settle',
    brief: 'Settle shared group expenses after a trip or among roommates. Read who paid, how much, in which currency, and who shared each cost (equally or by stated shares), convert everything to one settlement currency with the rates given, and compute each person\'s net balance (paid minus fair share). Then produce the smallest practical set of transfers that settles everyone: repeatedly match the largest debtor with the largest creditor, work in cents, and give any leftover cent to the largest creditor. Write settlement.md with a table of paid, share and balance per person and the list of transfers.',
    fixtures: EXPENSES,
    positives: [
      r('p01', 'We just got back from a weekend away and everything is logged in expenses.csv. Use 1 GBP = 1.17 EUR, and figure out who owes whom so we can settle up with as few transfers as possible.', ['expenses.csv']),
      r('p02', 'Five of us shared a cabin. Ana paid 620 for the rental, Ben 145 for groceries, Chloe 80 for gas shared only by her, Dev and Ena, and Dev paid 60 for firewood. Who should pay whom, and how much?'),
      r('p03', 'lisbon-trip.json has our trip spending, mostly in euros with one thing paid in dollars, plus the exchange rate we agreed. Work out everyone\'s balance in euros and the transfers to even it out.', ['lisbon-trip.json']),
      r('p04', 'My roommates and I keep a running log of shared bills in receipts-log.txt. Tally up the month and tell us the minimum payments needed to square things.', ['receipts-log.txt']),
      r('p05', 'Not everyone shared every expense in expenses.csv; some costs were only for two or three people. Split each cost among just the people involved (1 GBP = 1.17 EUR) and then tell us who owes what overall.', ['expenses.csv']),
      r('p06', 'Some costs in lisbon-trip.json are split by agreed shares instead of equally. Respect those shares and give us the final settlement with everyone\'s balance.', ['lisbon-trip.json']),
      r('p07', 'Let\'s settle the ski trip. Mia paid 312.40 for lift tickets for all four of us, Raj paid 96.75 for dinner for all four, Tom paid 58 for parking for just Mia and Tom, and Lea paid nothing. Show the net balances and the transfers.'),
      r('p08', 'I think I owe Jonas about 43 euros for the flat bills but I\'m not sure. Recompute everyone\'s balance from receipts-log.txt and list the payments that settle it.', ['receipts-log.txt']),
      r('p09', 'Create a settle-up summary for our group holiday from expenses.csv: what each person paid, their fair share, their net balance and who pays whom. The ferry was in pounds; use 1.17 euros per pound.', ['expenses.csv']),
      r('p10', 'Our band split the van, fuel and motels on tour, partly in pounds. With 1 GBP = 1.17 EUR, use expenses.csv to work out the fewest bank transfers that settle everything in euros.', ['expenses.csv']),
    ],
    nearMisses: [
      r('n01', 'Make a budget for a 10-day trip to Japan for two people, with daily spending limits by category.'),
      r('n02', 'Convert all the amounts in expenses.csv to US dollars at 1.08 USD per EUR and 1.27 USD per GBP and save a new file.', ['expenses.csv']),
      r('n03', 'Categorize the bills in receipts-log.txt into utilities, services and food and total each category.', ['receipts-log.txt']),
      r('n04', 'Write a friendly message reminding my friends to pay me back for the concert tickets.'),
      r('n05', 'What is a fair way to split rent between roommates when one bedroom is much bigger? Give me a few common approaches.'),
      r('n06', 'Check lisbon-trip.json for expenses that look like they were logged twice and list them.', ['lisbon-trip.json']),
    ],
  },
].map(s => Object.freeze({ ...s, fixtures: Object.freeze(s.fixtures), positives: Object.freeze(s.positives), nearMisses: Object.freeze(s.nearMisses) })));

export const FILE_MENTION = /\b[\w-]+\.(?:srt|txt|json|md|csv|gpx|vtt|kml)\b/g;

export function requestsFor(skill) {
  return [...skill.positives.map(q => ({ ...q, kind: 'positive' })), ...skill.nearMisses.map(q => ({ ...q, kind: 'near-miss' }))];
}

export function skillByName(name) {
  const skill = SKILLS.find(s => s.name === name);
  if (!skill) throw Error(`Unknown skill ${name}.`);
  return skill;
}
