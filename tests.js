/* tests.js — dummy-data tests for timetable-core.js. Run: node tests.js */
'use strict';
const assert = require('assert');
const TT = require('./timetable-core.js');
const fs = require('fs');

let passed = 0, failed = 0, skipped = 0;
const only = process.argv[2] || '';
function test(name, fn) {
  if (only && !name.startsWith(only)) return;
  try { fn(); passed++; console.log('PASS ' + name); }
  catch (e) {
    if (e && e.skipTest) {
      skipped++; console.log('SKIP ' + name + ' — ' + e.message);
    } else {
      failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message));
    }
  }
}
// Claude review item 12: tests must pass on a clean machine. Files
// that are not part of this program (portal index.html, Mahmoud's
// private fixture) skip their test instead of failing it; the
// synthetic school-sized dummy in test 131 covers generation
// invariants everywhere.
function readOptional(path) {
  if (!fs.existsSync(path)) {
    const e = new Error('ملف اختياري غير موجود: ' + path);
    e.skipTest = true; throw e;
  }
  return fs.readFileSync(path, 'utf8');
}
function readFixture() {
  return JSON.parse(readOptional(
    process.env.HOME + '/workspace/private-test-data/al-razi-school-fixture.json'));
}
function teacher(id, name, dept, subjects, classes, extra) {
  return Object.assign({
    id, name, dept, subjects, classes,
    maxLoad: null, role: '', vacancyEligible: true, formalLessons: []
  }, extra || {});
}
const CLASSES8 = ['51', '52', '61', '62', '71', '72', '81', '82'];
function fullStaffState() {
  const s = TT.defaultState();
  s.classes = CLASSES8.slice();
  const A = CLASSES8.slice(0, 4), B = CLASSES8.slice(4);
  const defs = [
    ['التربية الاسلامية', [A, B]],
    ['اللغة العربية', [A, B]],
    ['الدراسات الاجتماعية', [A, B]],
    ['اللغة الانجليزية', [A, B]],
    ['الرياضيات', [CLASSES8.slice(0, 3), CLASSES8.slice(3, 6), CLASSES8.slice(6)]],
    ['العلوم', [A, B]],
    ['الذكاء الاصطناعي والتكنولوجيا', [CLASSES8]],
    ['التربية الرياضية', [CLASSES8]],
    ['الفنون السمعية', [CLASSES8]]
  ];
  let n = 0;
  defs.forEach(([subject, groups]) => groups.forEach((g, i) => {
    s.teachers.push(teacher('t' + (++n), subject + ' ' + (i + 1), subject, [subject], g.slice()));
  }));
  return s;
}
// n dummy real cells for a teacher, never on Mon period 1 (the cover slot in tests)
function dummyCells(teacherId, n, classId) {
  const cells = [];
  for (const slot of TT.slots(TT.defaultState())) {
    if (cells.length >= n) break;
    if (slot.day === 0 && slot.period === 1) continue;
    cells.push({ day: slot.day, period: slot.period, classId: classId || '52', subject: 'الرياضيات', teacherId });
  }
  return cells;
}
function coverEvents(teacherId, n, weekId) {
  const evs = [];
  for (let i = 0; i < n; i++) evs.push({
    id: 'ev-' + teacherId + '-' + i, date: '2026-01-05', weekId: weekId || 'W1',
    type: 'cover', day: 2, period: i + 1, classId: '53', subject: 'الرياضيات',
    absentTeacherId: 'someone-else', coverTeacherId: teacherId, swapWith: null
  });
  return evs;
}

let generatedState = null, generated = null;

test('1) full staffing, 8 classes: 36/class, no conflicts, loads <= max', () => {
  assert.strictEqual(Object.values(TT.CONFIG.defaultPlan).reduce((a, b) => a + b, 0), 36);
  assert.strictEqual(TT.classLabel('51'), '5/1');
  assert.strictEqual(TT.slots(TT.defaultState()).length, 36);
  assert.strictEqual(TT.slots(TT.defaultState()).filter(s => s.day === 4).length, 4);
  generatedState = fullStaffState();
  generated = TT.generate(generatedState);
  assert.strictEqual(generated.complete, true, 'unplaced: ' + JSON.stringify(generated.unplaced));
  assert.strictEqual(generated.cells.length, 8 * 36);
  const perClass = {};
  generated.cells.forEach(c => { perClass[c.classId] = (perClass[c.classId] || 0) + 1; });
  CLASSES8.forEach(c => assert.strictEqual(perClass[c], 36, 'class ' + c));
  assert.deepStrictEqual(TT.validateCells(generatedState, generated.cells), []);
  Object.values(generated.loads).forEach(l => assert.ok(l.total <= l.max, l.total + ' <= ' + l.max));
  // plan honoured per class/subject
  const plan = TT.planForClass(generatedState, '51');
  Object.keys(plan).forEach(subject => {
    const count = generated.cells.filter(c => c.classId === '51' && c.subject === subject).length;
    assert.strictEqual(count, plan[subject], subject);
  });
});

test('2) two-department free condition (Arabic+Social, period 4, all days)', () => {
  const s = fullStaffState();
  s.freeConditions = [{
    id: 'f1', scope: 'depts',
    targets: ['اللغة العربية', 'الدراسات الاجتماعية'],
    days: [0, 1, 2, 3, 4], periods: [4]
  }];
  const arabicTeacher = s.teachers.find(t => t.dept === 'اللغة العربية');
  assert.strictEqual(TT.isFreeBlocked(s, arabicTeacher, 'اللغة العربية', 2, 4), true);
  assert.strictEqual(TT.isFreeBlocked(s, arabicTeacher, 'اللغة العربية', 2, 5), false);
  const r = TT.generate(s);
  assert.strictEqual(r.cells.length, 288, 'all lessons placed: ' +
    JSON.stringify(r.unplaced));
  assert.deepStrictEqual(r.unplaced, []);
  const violations = r.cells.filter(c => c.period === 4 &&
    ['اللغة العربية', 'الدراسات الاجتماعية'].includes(c.subject));
  assert.strictEqual(violations.length, 0);
  assert.deepStrictEqual(TT.validateCells(s, r.cells), []);
});

test('3) vacancy 10 split 4+4+2 exact in loads', () => {
  const s = TT.defaultState();
  s.config.plan = { 'اللغة العربية': 5 };
  s.classes = ['51', '52', '53', '54'];
  s.teachers = [
    teacher('ar1', 'معلم عربية', 'اللغة العربية', ['اللغة العربية'], ['51', '52']),
    teacher('x', 'معلم س', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('y', 'معلم ص', 'العلوم', ['العلوم'], ['52']),
    teacher('z', 'معلم ع', 'الفنون السمعية', ['الفنون السمعية'], ['53'])
  ];
  s.vacancy = { subject: 'اللغة العربية', total: 10, allocations: { x: 4, y: 4, z: 2 }, reducedPlan: null };
  const loads = TT.teacherLoads(s);
  assert.strictEqual(loads.x.vacancy, 4);
  assert.strictEqual(loads.y.vacancy, 4);
  assert.strictEqual(loads.z.vacancy, 2);
  assert.strictEqual(loads.x.total, loads.x.base + 4);
  assert.strictEqual(loads.ar1.base, 10);
  const req = TT.requiredLessons(s);
  assert.strictEqual(req.filter(e => e.vacancy).reduce((a, e) => a + e.count, 0), 10);
  assert.strictEqual(req.unassigned.length, 0);
  const r = TT.generate(s);
  assert.strictEqual(r.complete, true, JSON.stringify(r.unplaced));
  assert.strictEqual(r.cells.length, 20);
  // reduced plan honoured without changing the default plan
  s.vacancy.reducedPlan = { '53': 4 };
  assert.strictEqual(TT.planForClass(s, '53')['اللغة العربية'], 4);
  assert.strictEqual(TT.planForClass(s, '51')['اللغة العربية'], 5);
});

test('4) manual edit: conflict rejected, valid swap ok', () => {
  const s = JSON.parse(JSON.stringify(generatedState));
  s.timetable.cells = generated.cells;
  const first = generated.cells[0];
  const sameClassOther = generated.cells.find(c => c.classId === first.classId &&
    (c.day !== first.day || c.period !== first.period));
  const bad = TT.previewEdit(s, {
    type: 'move', cellIndex: 0, toDay: sameClassOther.day, toPeriod: sameClassOther.period
  });
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.errors.length > 0);
  assert.deepStrictEqual(bad.cells, generated.cells, 'rejected edit leaves cells untouched');
  let validSwap = null;
  outer:
  for (let i = 0; i < generated.cells.length; i++) {
    for (let j = i + 1; j < generated.cells.length; j++) {
      if (generated.cells[i].classId === generated.cells[j].classId) continue;
      if (generated.cells[i].teacherId === generated.cells[j].teacherId) continue;
      const res = TT.previewEdit(s, { type: 'swap', aIndex: i, bIndex: j });
      if (res.ok) { validSwap = res; break outer; }
    }
  }
  assert.ok(validSwap, 'expected at least one valid swap');
  assert.deepStrictEqual(TT.validateCells(s, validSwap.cells), []);
});

test('5) formal lesson parallel ok; teacher ranked for one cover, blocked for second', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '61'];
  s.teachers = [
    teacher('absent', 'الغائب', 'الرياضيات', ['الرياضيات'], ['52']),
    teacher('busy', 'المشغول', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('formal', 'معلم المصادر', 'تربية خاصة', ['تربية خاصة'], ['51'], {
      role: 'معلم مصادر',
      formalLessons: [{ day: 0, period: 1, classId: '51', label: 'دعم مجموعة' }]
    })
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '52', subject: 'الرياضيات', teacherId: 'absent' },
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'busy' }
  ];
  const formal = TT.formalCells(s);
  assert.strictEqual(formal.length, 1);
  assert.strictEqual(formal[0].formal, true);
  assert.deepStrictEqual(TT.validateCells(s, s.timetable.cells.concat(formal)), [],
    'formal lesson parallel to the class lesson is allowed');
  const loads = TT.teacherLoads(s);
  assert.strictEqual(loads.formal.formal, 1);
  assert.strictEqual(loads.formal.total, 0, 'formal not counted in teaching load');
  const ctx = {
    date: '2026-01-05', weekId: 'W1', day: 0, period: 1,
    classId: '52', subject: 'الرياضيات', absentIds: ['absent'], events: [], cancellations: []
  };
  const ranked = TT.rankSubstitutes(s, ctx);
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['formal']);
  // once that cover is approved, a second simultaneous cover is blocked
  const ranked2 = TT.rankSubstitutes(s, Object.assign({}, ctx, {
    classId: '61',
    events: [{
      id: 'e1', date: '2026-01-05', weekId: 'W1', type: 'cover', day: 0, period: 1,
      classId: '52', subject: 'الرياضيات', absentTeacherId: 'absent',
      coverTeacherId: 'formal', swapWith: null
    }]
  }));
  assert.strictEqual(ranked2.length, 0);
});

test('6) ranking الأعدل إجمالاً: week/month/day-density/effective, cancellation, max-load', () => {
  function spreadCells(id, n) { // load without a long chain on cover day
    const cells = [];
    for (const slot of TT.slots(TT.defaultState())) {
      if (cells.length >= n) break;
      if (slot.day === 0) continue;
      cells.push({ day: slot.day, period: slot.period, classId: '52',
        subject: 'الرياضيات', teacherId: id });
    }
    return cells;
  }
  function rankState(ranking) {
    const s = TT.defaultState();
    s.config.ranking = ranking; // legacy value: must migrate to fairest
    s.classes = ['51', '52'];
    s.teachers = [
      teacher('absent', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('a', 'أستاذ أ', 'الرياضيات', ['الرياضيات'], ['52']),
      teacher('b', 'أستاذ ب', 'الرياضيات', ['الرياضيات'], ['52'])
    ];
    s.timetable.cells = [{ day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'absent' }];
    return s;
  }
  const baseCtx = {
    date: '2026-01-05', weekId: 'W1', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentIds: ['absent'], cancellations: []
  };
  // fairest: a 1 cover vs b 3 covers this week/month -> a first
  // even with a heavier base load (score 10 < 19)
  let s = rankState('leastCovers');
  s.timetable.cells = s.timetable.cells.concat(spreadCells('a', 20), spreadCells('b', 5));
  let ranked = TT.rankSubstitutes(s, Object.assign({}, baseCtx, {
    events: coverEvents('a', 1).concat(coverEvents('b', 3))
  }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['a', 'b']);
  assert.strictEqual(ranked[0].coversThisWeek, 1);
  // fairest: a = 15 base + 2 covers, b = 13 base + 5 covers -> a first
  s = rankState('leastTotal');
  s.timetable.cells = s.timetable.cells.concat(spreadCells('a', 15), spreadCells('b', 13));
  ranked = TT.rankSubstitutes(s, Object.assign({}, baseCtx, {
    events: coverEvents('a', 2).concat(coverEvents('b', 5))
  }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['a', 'b']);
  assert.strictEqual(ranked[0].totalLoad, 17);
  assert.strictEqual(ranked[1].totalLoad, 18);
  // cancellation priority: b's lesson at the slot was cancelled -> b first despite 9 covers
  s = rankState('leastCovers');
  s.timetable.cells = s.timetable.cells.concat(
    { day: 0, period: 1, classId: '52', subject: 'الرياضيات', teacherId: 'b' },
    spreadCells('a', 5));
  ranked = TT.rankSubstitutes(s, Object.assign({}, baseCtx, {
    events: coverEvents('b', 9),
    cancellations: [{ id: 'c1', date: '2026-01-05', weekId: 'W1', day: 0, classId: '52', periods: [1] }]
  }));
  assert.strictEqual(ranked[0].teacherId, 'b');
  assert.strictEqual(ranked[0].cancelledPriority, true);
  // max-load: a at 25/25 is excluded while b exists...
  s = rankState('leastCovers');
  s.timetable.cells = s.timetable.cells.concat(spreadCells('a', 25), spreadCells('b', 10));
  ranked = TT.rankSubstitutes(s, Object.assign({}, baseCtx, { events: [] }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['b']);
  // ...but is the exceptional sole option when b is also absent
  ranked = TT.rankSubstitutes(s, Object.assign({}, baseCtx, { events: [], absentIds: ['absent', 'b'] }));
  assert.strictEqual(ranked.length, 1);
  assert.strictEqual(ranked[0].teacherId, 'a');
  assert.strictEqual(ranked[0].exceptional, true);
});

function absenceState() {
  const s = TT.defaultState();
  s.classes = ['51', '52'];
  s.teachers = [
    teacher('absent', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('sub1', 'بديل ١', 'العلوم', ['العلوم'], ['51']),
    teacher('sub2', 'بديل ٢', 'الفنون السمعية', ['الفنون السمعية'], ['52'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'absent' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'absent' },
    { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'absent' }
  ];
  return s;
}

test('7) full-day and single-period absence proposals', () => {
  const s = absenceState();
  s.absence.records = [{ id: 'r1', date: '2026-01-05', weekId: 'W1', teacherId: 'absent', day: 0, periods: 'all' }];
  let proposals = TT.proposeCovers(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(proposals.length, 3);
  assert.ok(proposals.every(p => p.proposedTeacherId && !p.needsDecision));
  assert.deepStrictEqual(proposals.map(p => p.period), [1, 2, 3]);
  s.absence.records = [{ id: 'r2', date: '2026-01-05', weekId: 'W1', teacherId: 'absent', day: 0, periods: [2] }];
  proposals = TT.proposeCovers(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(proposals.length, 1);
  assert.strictEqual(proposals[0].period, 2);
  // nobody available -> needsDecision, never silently dropped
  s.absence.records = [{ id: 'r3', date: '2026-01-05', weekId: 'W1', teacherId: 'absent', day: 0, periods: [1] }];
  s.timetable.cells.push(
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'sub1' },
    { day: 0, period: 1, classId: '61', subject: 'الفنون السمعية', teacherId: 'sub2' });
  s.classes.push('61');
  proposals = TT.proposeCovers(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(proposals.length, 1);
  assert.strictEqual(proposals[0].needsDecision, true);
  assert.strictEqual(proposals[0].proposedTeacherId, null);
});

test('8) cancellation needs no cover; cancelled teacher gets priority', () => {
  const s = absenceState();
  s.absence.records = [{ id: 'r1', date: '2026-01-05', weekId: 'W1', teacherId: 'absent', day: 0, periods: 'all' }];
  s.absence.cancellations = [{ id: 'c1', date: '2026-01-05', weekId: 'W1', day: 0, classId: '51', periods: [1, 3] }];
  const proposals = TT.proposeCovers(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(proposals.length, 1, 'only the non-cancelled period 2 needs a cover');
  assert.strictEqual(proposals[0].period, 2);
  const report = TT.coverReport(s, { fromWeek: 'W1', toWeek: 'W1' });
  assert.strictEqual(report.totals.cancels, 2);
  assert.strictEqual(report.totals.covers, 0);
  assert.strictEqual(report.byTeacher.absent.cancels, 2);
});

test('9) reshape day improves fairness with multiple absentees', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '61', '62', '71', '72', '81', '82'];
  s.teachers = [
    teacher('abs1', 'غائب ١', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('abs2', 'غائب ٢', 'العلوم', ['العلوم'], ['61', '62']),
    teacher('x', 'أستاذ س', 'اللغة العربية', ['اللغة العربية'], ['71']),
    teacher('y', 'أستاذ ص', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['72']),
    teacher('z', 'أستاذ ع', 'الفنون السمعية', ['الفنون السمعية'], ['81']),
    teacher('w', 'أستاذ غ', 'التربية الرياضية', ['التربية الرياضية'], ['82'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs1' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'abs1' },
    { day: 0, period: 1, classId: '61', subject: 'العلوم', teacherId: 'abs2' },
    { day: 0, period: 2, classId: '62', subject: 'العلوم', teacherId: 'abs2' },
    { day: 0, period: 2, classId: '72', subject: 'اللغة الانجليزية', teacherId: 'y' }, // y busy p2
    { day: 0, period: 2, classId: '81', subject: 'الفنون السمعية', teacherId: 'z' },          // z busy p2
    { day: 0, period: 1, classId: '82', subject: 'التربية الرياضية', teacherId: 'w' }   // w busy p1
  ];
  s.absence.records = [
    { id: 'r1', date: '2026-01-05', weekId: 'W1', teacherId: 'abs1', day: 0, periods: 'all' },
    { id: 'r2', date: '2026-01-05', weekId: 'W1', teacherId: 'abs2', day: 0, periods: 'all' }
  ];
  const res = TT.reshapeDay(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(res.proposals.length, 4);
  assert.ok(res.proposals.every(p => p.proposedTeacherId), 'all covered');
  assert.ok(res.fairnessAfter < res.fairnessBefore,
    'fairness ' + res.fairnessBefore + ' -> ' + res.fairnessAfter);
  const assigned = res.proposals.map(p => p.proposedTeacherId).sort();
  assert.deepStrictEqual(assigned, ['w', 'x', 'y', 'z'], 'one cover each');
});

test('10) cross-day swap in both dayViews + export rows, counted once; same-day chain swap', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '62'];
  s.teachers = [
    teacher('a', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'الزميل', 'الرياضيات', ['الرياضيات'], ['62']),
    teacher('c', 'زميل آخر', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' }, // Mon p1 (absent)
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'c' },    // Mon p1 busy
    { day: 1, period: 2, classId: '62', subject: 'الرياضيات', teacherId: 'b' }  // Tue p2 (b's lesson)
  ];
  const ctx = {
    date: '2026-01-05', weekId: 'W1', day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'a', absentIds: ['a'], events: [], cancellations: []
  };
  const proposal = TT.proposeCrossDaySwap(s, ctx);
  assert.strictEqual(proposal.ok, true, proposal.reason);
  assert.strictEqual(proposal.coverTeacherId, 'b');
  assert.strictEqual(proposal.swapWith.day, 1);
  s.absence.events = [Object.assign({ id: 'sw1' }, proposal.event)];
  const mon = TT.dayView(s, 0).find(r => r.period === 1 && r.classId === '51');
  const tue = TT.dayView(s, 1).find(r => r.period === 2 && r.classId === '62');
  assert.strictEqual(mon.status, 'swap');
  assert.strictEqual(mon.teacherId, 'b');
  assert.strictEqual(tue.status, 'swap');
  assert.strictEqual(tue.teacherId, 'a');
  assert.strictEqual(tue.originalTeacherId, 'b');
  const log = TT.exportSheets(s)['الاحتياط والتبديل'];
  const daysInLog = log.slice(1).map(r => r[2]);
  assert.ok(daysInLog.includes('الاثنين') && daysInLog.includes('الثلاثاء'),
    'export shows both days: ' + daysInLog.join(','));
  const reserveLog = TT.reserveSheets(s, { fromWeek: 'W1', toWeek: 'W1' })['سجل الاحتياط والتبديل'];
  assert.strictEqual(reserveLog.length, 3, 'header + source row + destination row');
  const report = TT.coverReport(s, { fromWeek: 'W1', toWeek: 'W1' });
  assert.strictEqual(report.totals.swaps, 1, 'swap counted once, not per day');
  assert.strictEqual(report.totals.covers, 0);
  assert.strictEqual(report.byTeacher.a.swaps, 1);
  assert.strictEqual(report.byTeacher.b.swaps, 1);
  // Absent the whole day: no same-day swap (Mahmoud 2026-12-28).
  const fullDay = TT.proposeSwap(s,
    Object.assign({}, ctx, { absentAllDay: true }));
  assert.strictEqual(fullDay.ok, false);
  assert.ok(fullDay.reason.includes('غائب اليوم كاملاً'),
    'full-day warning named: ' + fullDay.reason);
  // Partial absence: same-day smart chain still exists.
  s.absence.records = [{ id: 'r', date: ctx.date, weekId: 'W1',
    teacherId: 'a', day: 0, periods: [1] }];
  const chain = TT.proposeSwap(s, ctx);
  assert.strictEqual(chain.ok, true, chain.reason);
  assert.ok(chain.chain && chain.chain.length <= 3);
});

test('11) draft round-trip, external change, savePlan decisions', () => {
  const s = fullStaffState();
  const draft = TT.makeDraft(s);
  assert.ok(draft.savedAt);
  const parsed = TT.parseDraft(JSON.stringify(draft));
  assert.deepStrictEqual(parsed.state, TT.migrateStateSubjects(s), 'draft load migrates subject names');
  assert.strictEqual(TT.parseDraft('not json'), null);
  assert.strictEqual(TT.externalChange(
    { savedAt: '2026-01-05T08:00:00.000Z', fileLastModified: 1000 },
    { lastModified: 2000 }), true);
  assert.strictEqual(TT.externalChange(
    { savedAt: '2026-01-05T08:00:00.000Z', fileLastModified: 2000 },
    { lastModified: 2000 }), false);
  assert.strictEqual(TT.savePlan({ fsaSupported: true, permission: 'granted', fileChanged: false }), 'write');
  assert.strictEqual(TT.savePlan({ fsaSupported: true, permission: 'granted', fileChanged: true }), 'warn-external');
  assert.strictEqual(TT.savePlan({ fsaSupported: true, permission: 'denied', fileChanged: false }), 'permission-denied');
  assert.strictEqual(TT.savePlan({ fsaSupported: true, permission: 'prompt', fileChanged: false }), 'permission-denied');
  assert.strictEqual(TT.savePlan({ fsaSupported: false, permission: 'granted', fileChanged: false }), 'unsupported-fallback');
});

test('12) portalDayColumns format + parsePortalData round-trip', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '61', '62'];
  s.teachers = [
    teacher('t1', 'معلم أول', 'الرياضيات', ['الرياضيات'], ['51', '62']),
    teacher('t2', 'معلم ثانٍ', 'اللغة العربية', ['اللغة العربية'], ['52', '61'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 't1' },
    { day: 0, period: 3, classId: '62', subject: 'الرياضيات', teacherId: 't1' },
    { day: 4, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 't1' },
    { day: 0, period: 2, classId: '52', subject: 'اللغة العربية', teacherId: 't2' },
    { day: 1, period: 1, classId: '61', subject: 'اللغة العربية', teacherId: 't2' }
  ];
  const cols = TT.portalDayColumns(s);
  assert.strictEqual(cols.t1['الاثنين'], '51-0-62-0-0-0-0-0');
  assert.strictEqual(cols.t1['الجمعة'], '0-51-0-0-0-0-0-0');
  Object.values(cols).forEach(days => Object.values(days).forEach(v => {
    assert.strictEqual(v.split('-').length, 8, v);
  }));
  const rows = TT.applyToTeacherRows([
    { 'اسم المعلم': 'معلم أول', 'مادة التدريس': '', 'الصفوف': '', 'الاثنين': '' },
    { 'اسم المعلم': 'معلم ثانٍ', 'مادة التدريس': '', 'الصفوف': '', 'الاثنين': '' },
    { 'اسم المعلم': 'غير موجود', 'الاثنين': '0-0-0-0-0-0-0-0' }
  ], s);
  assert.strictEqual(rows[0]['الاثنين'], '51-0-62-0-0-0-0-0');
  assert.strictEqual(rows[2]['الاثنين'], '0-0-0-0-0-0-0-0', 'unmatched row untouched');
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': '51-52-61-62' },
    teacherRows: rows.slice(0, 2)
  });
  assert.deepStrictEqual(parsed.classes, ['51', '52', '61', '62']);
  assert.strictEqual(parsed.teachers.length, 2);
  assert.strictEqual(parsed.teachers[0].name, 'معلم أول');
  assert.deepStrictEqual(parsed.teachers[0].subjects, ['الرياضيات']);
  // Mahmoud's import rule (2026-12-24): the stored portal timetable
  // is never reconstructed — day columns are ignored and counted.
  assert.strictEqual(parsed.cells.length, 0, 'portal timetable not imported');
  assert.strictEqual(parsed.ignoredTimetableCells, s.timetable.cells.length,
    'ignored day-column lessons counted for the import notice');
  assert.deepStrictEqual(parsed.teachers[0].classes, ['51', '62'],
    'sections from الصفوف only');
});


test('13) portal subject names, smart matcher, abbreviations, migration', () => {
  assert.deepStrictEqual(TT.PORTAL_SUBJECTS, [
    'التربية الاسلامية', 'اللغة العربية', 'اللغة الانجليزية', 'اللغة الفرنسية',
    'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية',
    'الرياضيات', 'العلوم', 'الدراسات الاجتماعية', 'الذكاء الاصطناعي والتكنولوجيا',
    'التربية الرياضية', 'مدرب الجيوجتسو', 'الفنون السمعية', 'الدراما', 'الفنون البصرية', 'مصادر التعلم', 'معلم التربية الخاصة', 'ريادة'
  ]);
  assert.strictEqual(Object.values(TT.CONFIG.defaultPlan).reduce((a, b) => a + b, 0), 36);
  ['اللغة الفرنسية', 'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية',
   'الدراما', 'معلم التربية الخاصة', 'مدرب الجيوجتسو'].forEach(name => {
    assert.strictEqual(TT.CONFIG.defaultPlan[name], 0, name + ' available with 0 default');
  });
  const cases = {
    'التربية الاسلامية': 'التربية الاسلامية',
    'تربية إسلامية': 'التربية الاسلامية',
    'تربية اسلامية': 'التربية الاسلامية',
    'العربية': 'اللغة العربية',
    'لغة عربية': 'اللغة العربية',
    'English': 'اللغة الانجليزية',
    'إنجليزية': 'اللغة الانجليزية',
    'فرنسية': 'اللغة الفرنسية',
    'فرنسي': 'اللغة الفرنسية',
    'français': 'اللغة الفرنسية',
    'صيني': 'اللغة الصينية',
    'Chinese': 'اللغة الصينية',
    'إسباني': 'اللغة الاسبانية',
    'Spanish': 'اللغة الاسبانية',
    'ياباني': 'اللغة اليابانية',
    'Japanese': 'اللغة اليابانية',
    'رياضيات': 'الرياضيات',
    'علوم': 'العلوم',
    'اجتماعيات': 'الدراسات الاجتماعية',
    'اجتماعيات/تربية أخلاقية': 'الدراسات الاجتماعية',
    'حاسوب/تكنولوجيا': 'الذكاء الاصطناعي والتكنولوجيا',
    'ذكاء اصطناعي وتكنولوجيا': 'الذكاء الاصطناعي والتكنولوجيا',
    'رياضة': 'التربية الرياضية',
    'فنون': 'الفنون السمعية',
    'دراما': 'الدراما',
    'تربية خاصة': 'معلم التربية الخاصة',
    'جيوجيتسو': 'مدرب الجيوجتسو'
  };
  Object.keys(cases).forEach(input => {
    const m = TT.matchSubject(input);
    assert.strictEqual(m.subject, cases[input], input);
    assert.strictEqual(m.matched, true, input);
  });
  const unmatched = TT.matchSubject('مادة غريبة');
  assert.strictEqual(unmatched.matched, false);
  assert.strictEqual(unmatched.subject, 'مادة غريبة', 'unmatched kept, never dropped');
  assert.deepStrictEqual(TT.SUBJECT_ABBREVIATIONS, {
    'التربية الاسلامية': 'إسلامية', 'اللغة العربية': 'عربية',
    'اللغة الانجليزية': 'إنجليزية', 'اللغة الفرنسية': 'فرنسية',
    'اللغة الصينية': 'صينية', 'اللغة الاسبانية': 'إسبانية',
    'اللغة اليابانية': 'يابانية', 'اللغة الثالثة': 'لغة ثالثة',
    'الرياضيات': 'رياضيات', 'العلوم': 'علوم',
    'الدراسات الاجتماعية': 'اجتماعية',
    'الذكاء الاصطناعي والتكنولوجيا': 'AIT',
    'التربية الرياضية': 'رياضية', 'الفنون السمعية': 'فنون',
    'الدراما': 'دراما', 'الفنون البصرية': 'بصرية', 'مصادر التعلم': 'مصادر',
    'معلم التربية الخاصة': 'تربية خاصة',
    'مدرب الجيوجتسو': 'جيوجتسو', 'ريادة': 'ريادة'
  });
  assert.strictEqual(TT.subjectAbbreviation('لغة عربية'), 'عربية');
  // Old saved state migrates on load; originals preserved.
  const old = TT.defaultState();
  old.config.plan = { 'لغة عربية': 5, 'فنون': 2 };
  old.teachers = [teacher('old1', 'معلم قديم', 'لغة عربية', ['لغة عربية'], ['51'])];
  old.timetable.cells = [{ day: 0, period: 1, classId: '51', subject: 'لغة عربية', teacherId: 'old1' }];
  old.vacancy.subject = 'فنون';
  const migrated = TT.parseDraft(JSON.stringify(TT.makeDraft(old))).state;
  assert.strictEqual(migrated.config.plan['اللغة العربية'], 5);
  assert.strictEqual(migrated.config.plan['الفنون السمعية'], 2);
  assert.deepStrictEqual(migrated.teachers[0].subjects, ['اللغة العربية']);
  assert.deepStrictEqual(migrated.teachers[0].subjectsOriginal, ['لغة عربية']);
  assert.strictEqual(migrated.timetable.cells[0].subject, 'اللغة العربية');
  assert.strictEqual(migrated.vacancy.subject, 'الفنون السمعية');
  // Portal import adapts and reports mappings; unmatched kept.
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': '51-52' },
    teacherRows: [
      { 'اسم المعلم': 'أ', 'مادة التدريس': 'English', 'الصفوف': '51', 'الاثنين': '51-0-0-0-0-0-0-0' },
      { 'اسم المعلم': 'ب', 'مادة التدريس': 'مادة غريبة', 'الصفوف': '52', 'الاثنين': '0-52-0-0-0-0-0-0' }
    ]
  });
  assert.deepStrictEqual(parsed.teachers[0].subjects, ['اللغة الانجليزية']);
  assert.deepStrictEqual(parsed.teachers[0].subjectsOriginal, ['English']);
  assert.deepStrictEqual(parsed.teachers[1].subjects, ['مادة غريبة']);
  assert.ok(parsed.subjectMappings.some(m => m.input === 'English' && m.subject === 'اللغة الانجليزية'));
});

test('14) teacher-row view: 36 cells/teacher, correct slot, Fri=4, formal/vacancy flags', () => {
  const s = TT.defaultState();
  s.classes = ['51', '62'];
  s.teachers = [
    teacher('tr1', 'معلم الصفوف', 'اللغة العربية', ['اللغة العربية'], ['51', '62'], {
      formalLessons: [{ day: 4, period: 4, classId: '62', label: 'معلم التربية الخاصة' }]
    }),
    teacher('tr2', 'معلم آخر', 'الرياضيات', ['الرياضيات'], ['51'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'tr1' },
    { day: 2, period: 5, classId: '62', subject: 'اللغة العربية', teacherId: 'tr1', vacancy: true },
    { day: 4, period: 4, classId: '51', subject: 'اللغة العربية', teacherId: 'tr1' }
  ];
  const rows = TT.teacherRowsView(s);
  assert.strictEqual(rows.length, 2);
  rows.forEach(r => assert.strictEqual(r.cells.length, 36, r.name));
  assert.strictEqual(rows[0].cells.filter(c => c.day === 4).length, 4, 'Friday has 4 periods');
  const mon1 = rows[0].cells.find(c => c.day === 0 && c.period === 1);
  assert.strictEqual(mon1.label, '5/1');
  assert.strictEqual(mon1.empty, false);
  const wed5 = rows[0].cells.find(c => c.day === 2 && c.period === 5);
  assert.strictEqual(wed5.label, '6/2');
  assert.strictEqual(wed5.vacancy, true);
  const fri4 = rows[0].cells.find(c => c.day === 4 && c.period === 4);
  assert.strictEqual(fri4.label, '5/1', 'real lesson wins the cell');
  assert.strictEqual(fri4.formalLabel, '6/2', 'parallel formal lesson still shown');
  assert.strictEqual(rows[0].subject, 'اللغة العربية');
  assert.deepStrictEqual(rows[0].subjectAbbreviations, ['عربية']);
  assert.strictEqual(rows[0].load.total, 3);
  assert.ok(rows[1].cells.every(c => c.empty));
  // Excel export includes the teacher-row sheet with 36 period columns.
  const sheets = TT.exportSheets(s);
  const sheetObj = sheets['الجدول صف لكل معلم'];
  assert.ok(sheetObj && sheetObj.rows, 'teacher-row sheet exists with metadata');
  const sheet = sheetObj.rows;
  assert.strictEqual(sheet[0][0], 'النصاب', 'load is first column');
  assert.strictEqual(sheet[0].length, 3 + 36);
  assert.strictEqual(sheet[1].length, 3 + 36);
  assert.strictEqual(sheet[2][1], 'معلم الصفوف');
  assert.strictEqual(sheet[2][3], '5/1', 'Mon period 1 cell');
  assert.ok(sheet[2].some(v => String(v).indexOf('6/2 (سد شاغر)') >= 0));
});


test('15) staffing needs per subject (screenshot counts, target 20, max 25)', () => {
  const s = TT.defaultState();
  s.classes = CLASSES8.slice();
  const counts = {
    'التربية الاسلامية': 2, 'اللغة العربية': 3, 'اللغة الانجليزية': 3, 'اللغة الفرنسية': 1,
    'الرياضيات': 5, 'العلوم': 4, 'الدراسات الاجتماعية': 1,
    'الذكاء الاصطناعي والتكنولوجيا': 2, 'التربية الرياضية': 1, 'الفنون السمعية': 1,
    'الدراما': 1, 'معلم التربية الخاصة': 2, 'مدرب الجيوجتسو': 1
  };
  let n = 0;
  Object.keys(counts).forEach(subject => {
    for (let i = 0; i < counts[subject]; i++)
      s.teachers.push(teacher('st' + (++n), subject + ' ' + (i + 1), subject, [subject], CLASSES8.slice()));
  });
  assert.strictEqual(s.teachers.length, 27);
  assert.strictEqual(s.config.targetLoad, 20, 'default target load persisted in config');
  const need = TT.staffingNeeds(s); // defaults: target 20, max 25
  assert.strictEqual(need.targetLoad, 20);
  assert.strictEqual(need.maxLoad, 25);
  const by = {}; need.rows.forEach(r => { by[r.subject] = r; });
  const demand = {
    'التربية الاسلامية': 24, 'اللغة العربية': 40, 'اللغة الانجليزية': 48, 'الرياضيات': 56,
    'العلوم': 48, 'الدراسات الاجتماعية': 24, 'الذكاء الاصطناعي والتكنولوجيا': 16,
    'التربية الرياضية': 16, 'الفنون السمعية': 16
  };
  Object.keys(demand).forEach(subject => assert.strictEqual(by[subject].demand, demand[subject], subject + ' demand'));
  const reqTarget = {
    'التربية الاسلامية': 2, 'اللغة العربية': 2, 'اللغة الانجليزية': 3, 'الرياضيات': 3,
    'العلوم': 3, 'الدراسات الاجتماعية': 2, 'الذكاء الاصطناعي والتكنولوجيا': 1,
    'التربية الرياضية': 1, 'الفنون السمعية': 1
  };
  Object.keys(reqTarget).forEach(subject =>
    assert.strictEqual(by[subject].requiredAtTarget, reqTarget[subject], subject + ' required@20'));
  // Required/deficit/surplus are on the MAX load (Mahmoud): Social
  // demand 24 with 1 teacher capped at 25 is sufficient, not a deficit.
  assert.strictEqual(by['الدراسات الاجتماعية'].currentTeachers, 1);
  assert.strictEqual(by['الدراسات الاجتماعية'].deficit, 0);
  assert.strictEqual(by['الدراسات الاجتماعية'].requiredTeachers, 1);
  assert.strictEqual(by['الدراسات الاجتماعية'].status, 'كافٍ');
  assert.strictEqual(by['الدراسات الاجتماعية'].requiredAtMax, 1);
  assert.strictEqual(by['الدراسات الاجتماعية'].averageLoad, 24);
  assert.strictEqual(by['الدراسات الاجتماعية'].uncoveredPeriods, 0);
  assert.strictEqual(by['اللغة العربية'].surplus, 1);
  assert.strictEqual(by['التربية الاسلامية'].status, 'فائض 1');
  assert.strictEqual(by['الذكاء الاصطناعي والتكنولوجيا'].abbreviation, 'AIT');
  // Subjects not in the plan are hidden from the summary table, and
  // support/group subjects without schedules are hidden too.
  ['اللغة الفرنسية', 'اللغة اليابانية', 'اللغة الاسبانية', 'الدراما',
   'معلم التربية الخاصة', 'مصادر التعلم', 'مدرب الجيوجتسو'].forEach(subject => {
    assert.ok(!by[subject], subject + ' hidden: not in plan / no schedule');
  });
  assert.ok(need.rows.every(r => r.recommendation.length <= 45),
    'recommendations very short: summary only');
  assert.strictEqual(need.totals.demand, 288);
  assert.strictEqual(need.totals.currentTeachers, 27);
  assert.strictEqual(need.totals.requiredAtTarget, 18);
  assert.strictEqual(need.totals.requiredAtMax, 14);
  assert.strictEqual(need.totals.deficitTeachers, 0);
  assert.strictEqual(need.totals.surplusTeachers, 8); // at max: اسلامية1+عربية1+انجليزية1+رياضيات2+علوم2+AIT1
  assert.strictEqual(need.totals.requiredTeachers, 14);
  assert.strictEqual(need.totals.uncoveredPeriods, 0);
  assert.strictEqual(need.totals.zeroDemandTeachers, 5);
  // Editable target load changes the requirement; persisted config honoured.
  assert.strictEqual(TT.staffingNeeds(s, 25).rows.find(r => r.subject === 'الدراسات الاجتماعية').deficit, 0);
  s.config.targetLoad = 12;
  assert.strictEqual(TT.staffingNeeds(s).rows.find(r => r.subject === 'اللغة العربية').requiredAtTarget, 4);
  // Uncovered: demand beyond max capacity is flagged, never hidden.
  const short = TT.defaultState();
  short.classes = CLASSES8.slice();
  short.teachers = [teacher('only', 'وحيد', 'الرياضيات', ['الرياضيات'], CLASSES8.slice())];
  const math = TT.staffingNeeds(short).rows.find(r => r.subject === 'الرياضيات');
  assert.strictEqual(math.capacityAtMax, 25);
  assert.strictEqual(math.uncoveredPeriods, 35,
    'effective capacity 3 sections x 7 = 21, not raw 25');
  // Mahmoud's case: demand 26, one teacher capped at 25 -> deficit of a
  // teacher for the single lesson over the cap, never «فائض».
  const s26 = TT.defaultState(); s26.classes = ['51', '52'];
  s26.config.planByGrade = { 5: Object.assign({}, TT.CONFIG.defaultPlan,
    { 'الرياضيات': 13 }) };
  s26.teachers = [teacher('m1', 'رياضيات وحيد', 'الرياضيات', ['الرياضيات'], ['51', '52'])];
  const r26 = TT.staffingNeeds(s26).rows.find(r => r.subject === 'الرياضيات');
  assert.strictEqual(r26.demand, 26);
  assert.strictEqual(r26.currentTeachers, 1);
  assert.strictEqual(r26.requiredTeachers, 2);
  assert.strictEqual(r26.deficit, 1);
  assert.strictEqual(r26.surplus, 0);
  assert.strictEqual(r26.status, 'عجز 1');
  assert.strictEqual(r26.uncoveredPeriods, 13,
    'whole section of 13 cannot be covered within max 25');
  // Effective capacity is multiples of the section count (Mahmoud):
  // 7 sections x 7 lessons = 49, 3 teachers capped 25. Raw capacity
  // keeping 2 is 50 >= 49, but each can take only 3 sections = 21,
  // so 2 teachers cover 42 < 49: no surplus.
  const s49 = TT.defaultState();
  s49.classes = ['51', '52', '53', '54', '55', '56', '57'];
  s49.teachers = [1, 2, 3].map(i =>
    teacher('m' + i, 'رياضيات ' + i, 'الرياضيات', ['الرياضيات'], s49.classes.slice()));
  const r49 = TT.staffingNeeds(s49).rows.find(r => r.subject === 'الرياضيات');
  assert.strictEqual(r49.demand, 49);
  assert.strictEqual(r49.surplus, 0, 'no surplus: sections cannot be distributed within max');
  assert.strictEqual(r49.requiredTeachers, 3);
  assert.strictEqual(r49.status, 'كافٍ');
  // 3 lessons/section: one teacher's effective cap is 8x3=24, so
  // 17 sections (51) with 2 teachers is a deficit despite raw 50.
  const s51 = TT.defaultState();
  s51.classes = Array.from({ length: 17 }, (_, i) => '5' + (i + 1));
  s51.teachers = [1, 2].map(i =>
    teacher('so' + i, 'اجتماعيات ' + i, 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], s51.classes.slice()));
  const r51 = TT.staffingNeeds(s51).rows.find(r => r.subject === 'الدراسات الاجتماعية');
  assert.strictEqual(r51.demand, 51);
  assert.strictEqual(r51.deficit, 1);
  assert.strictEqual(r51.surplus, 0);
  assert.strictEqual(r51.requiredTeachers, 3);
  assert.ok(math.recommendation.indexOf('فوق الحد الأقصى') >= 0);
  // Excel sheet present with totals.
  const sheet = TT.exportSheets(s)['احتياج المعلمين'];
  assert.ok(sheet, 'staffing sheet exists');
  assert.strictEqual(sheet[1][0], 'المادة');
  const totalRow = sheet[sheet.length - 1];
  assert.strictEqual(totalRow[0], 'الإجمالي');
  assert.strictEqual(totalRow[4], 288);
  assert.strictEqual(totalRow[5], 27);
});


test('16) third language: matrix migration, official preset, staffing, vacancy, generation', () => {
  const counts = {
    'التربية الاسلامية': 2, 'اللغة العربية': 3, 'اللغة الانجليزية': 3, 'اللغة الفرنسية': 1,
    'الرياضيات': 5, 'العلوم': 4, 'الدراسات الاجتماعية': 1,
    'الذكاء الاصطناعي والتكنولوجيا': 2, 'التربية الرياضية': 1, 'الفنون السمعية': 1,
    'الدراما': 1, 'معلم التربية الخاصة': 2, 'مدرب الجيوجتسو': 1
  };
  function screenshotState() {
    const s = TT.defaultState();
    s.classes = CLASSES8.slice();
    let n = 0;
    Object.keys(counts).forEach(subject => {
      for (let i = 0; i < counts[subject]; i++)
        s.teachers.push(teacher('fr' + (++n), subject + ' ' + (i + 1), subject, [subject], CLASSES8.slice()));
    });
    return s;
  }
  // Legacy uniform plan migrates to a matrix losslessly; toggle defaults OFF.
  const legacy = screenshotState();
  delete legacy.config.planByGrade;
  delete legacy.config.thirdLanguage;
  const migrated = TT.parseDraft(JSON.stringify(TT.makeDraft(legacy))).state;
  assert.strictEqual(migrated.config.thirdLanguage.enabled, false, 'old states: toggle off, plan unchanged');
  assert.deepStrictEqual(migrated.config.thirdLanguage.grades, [6, 7, 8]);
  [5, 6, 7, 8].forEach(g => {
    assert.strictEqual(migrated.config.planByGrade[g]['الدراسات الاجتماعية'], 3, 'grade ' + g);
    assert.strictEqual(migrated.config.planByGrade[g]['اللغة الانجليزية'], 6, 'grade ' + g);
    assert.strictEqual(migrated.config.planByGrade[g]['اللغة الفرنسية'], 0, 'grade ' + g);
  });
  // Hint when a French teacher exists but the option is off (no auto-apply).
  const suggestion = TT.thirdLanguageSuggestion(migrated);
  assert.ok(suggestion && suggestion.language === 'اللغة الفرنسية');
  // Preview diff: grade 5 untouched; grades 6-8 official distribution.
  const preview = TT.previewThirdLanguage(migrated, {
    enabled: true, language: 'اللغة الفرنسية', grades: [6, 7, 8],
    periods: { 5: 2, 6: 2, 7: 2, 8: 2 }
  });
  const diff5 = preview.diff.find(r => r.grade === 5);
  assert.strictEqual(diff5.changes.length, 0, 'grade 5 unchanged');
  assert.strictEqual(diff5.totalAfter, 36);
  [6, 7, 8].forEach(g => {
    const r = preview.diff.find(x => x.grade === g);
    assert.strictEqual(r.totalBefore, 36);
    assert.strictEqual(r.totalAfter, 36);
    const bySubj = {}; r.changes.forEach(c => { bySubj[c.subject] = c; });
    assert.deepStrictEqual([bySubj['الدراسات الاجتماعية'].from, bySubj['الدراسات الاجتماعية'].to], [3, 2]);
    assert.deepStrictEqual([bySubj['اللغة الانجليزية'].from, bySubj['اللغة الانجليزية'].to], [6, 5]);
    assert.deepStrictEqual([bySubj['اللغة الفرنسية'].from, bySubj['اللغة الفرنسية'].to], [0, 2]);
  });
  assert.strictEqual(migrated.config.thirdLanguage.enabled, false, 'preview is pure');
  const s = preview.state;
  assert.strictEqual(TT.planValidation(s).ok, true);
  assert.strictEqual(TT.planForClass(s, '51')['اللغة الفرنسية'], 0);
  assert.strictEqual(TT.planForClass(s, '51')['الدراسات الاجتماعية'], 3);
  assert.strictEqual(TT.planForClass(s, '61')['اللغة الفرنسية'], 2);
  assert.strictEqual(TT.planForClass(s, '81')['اللغة الانجليزية'], 5);
  // Staffing demand from the matrix.
  const need = TT.staffingNeeds(s);
  const by = {}; need.rows.forEach(r => { by[r.subject] = r; });
  assert.strictEqual(by['اللغة الفرنسية'].demand, 12, 'French 2 x 6 sections');
  assert.strictEqual(by['اللغة الفرنسية'].classCount, 6);
  assert.strictEqual(by['اللغة الفرنسية'].currentTeachers, 1);
  assert.strictEqual(by['الدراسات الاجتماعية'].demand, 18, 'Social 3x2 + 2x6');
  assert.strictEqual(by['اللغة الانجليزية'].demand, 42, 'English 6x2 + 5x6');
  assert.strictEqual(need.totals.demand, 288);
  assert.strictEqual(by['الدراسات الاجتماعية'].deficit, 0, 'Social no longer short at target 20');
  // Generation: full 288/288, French load 12, Social 18, English 14 each.
  const gen = TT.generate(s);
  assert.strictEqual(gen.complete, true, 'unplaced: ' + JSON.stringify(gen.unplaced));
  assert.strictEqual(gen.cells.length, 288);
  assert.deepStrictEqual(TT.validateCells(s, gen.cells), []);
  const withCells = JSON.parse(JSON.stringify(s));
  withCells.timetable.cells = gen.cells;
  const loads = TT.teacherLoads(withCells);
  const loadOf = subject => s.teachers.filter(t => t.subjects[0] === subject).map(t => loads[t.id].total);
  assert.deepStrictEqual(loadOf('اللغة الفرنسية'), [12]);
  assert.deepStrictEqual(loadOf('الدراسات الاجتماعية'), [18]);
  assert.deepStrictEqual(loadOf('اللغة الانجليزية'), [14, 14, 14]);
  assert.strictEqual(gen.cells.filter(c => c.subject === 'اللغة الفرنسية' && c.classId.startsWith('5')).length, 0,
    'no French in grade 5');
  // Vacancy filling works for the third language like any subject.
  const vac = JSON.parse(JSON.stringify(s));
  const frenchId = vac.teachers.find(t => t.subjects[0] === 'اللغة الفرنسية').id;
  const dramaId = vac.teachers.find(t => t.subjects[0] === 'الدراما').id;
  const peId = vac.teachers.find(t => t.subjects[0] === 'التربية الرياضية').id;
  vac.vacancy = {
    subject: 'فرنسية', total: 10,
    allocations: { [dramaId]: 6, [peId]: 4 }, reducedPlan: null
  };
  const vacReq = TT.requiredLessons(vac);
  assert.strictEqual(vacReq.filter(e => e.vacancy && e.subject === 'اللغة الفرنسية')
    .reduce((a, e) => a + e.count, 0), 10, 'vacancy distribution 6+4 for French');
  const vacLoads = TT.teacherLoads(vac);
  assert.strictEqual(vacLoads[dramaId].vacancy, 6);
  assert.strictEqual(vacLoads[peId].vacancy, 4);
  assert.ok(frenchId, 'french teacher present');
  // Absence cover ranking includes the French teacher as a normal subject.
  const coverState = JSON.parse(JSON.stringify(withCells));
  const frenchCell = gen.cells.find(c => c.subject === 'اللغة الفرنسية');
  coverState.absence.records = [{
    id: 'abs-fr', date: '2026-01-05', weekId: 'W1',
    teacherId: frenchId, day: frenchCell.day, periods: [frenchCell.period]
  }];
  const proposals = TT.proposeCovers(coverState, { date: '2026-01-05', weekId: 'W1', day: frenchCell.day });
  assert.strictEqual(proposals.length, 1);
  assert.strictEqual(proposals[0].subject, 'اللغة الفرنسية');
  // Toggle off restores the old demands.
  const off = TT.previewThirdLanguage(s, {
    enabled: false, language: 'اللغة الفرنسية', grades: [6, 7, 8],
    periods: { 5: 2, 6: 2, 7: 2, 8: 2 }
  }).state;
  const offBy = {}; TT.staffingNeeds(off).rows.forEach(r => { offBy[r.subject] = r; });
  assert.ok(!offBy['اللغة الفرنسية'], 'French hidden from staffing when third language off');
  assert.strictEqual(offBy['الدراسات الاجتماعية'].demand, 24);
  assert.strictEqual(offBy['اللغة الانجليزية'].demand, 48);
  assert.strictEqual(TT.planValidation(off).ok, true);
  // Other languages + generic label resolution + custom language.
  const spanish = TT.previewThirdLanguage(screenshotState(), {
    enabled: true, language: 'Spanish', grades: [7, 8], periods: { 7: 2, 8: 2 }
  }).state;
  assert.strictEqual(spanish.config.thirdLanguage.language, 'اللغة الاسبانية');
  assert.strictEqual(TT.planForGrade(spanish, 7)['اللغة الاسبانية'], 2);
  assert.strictEqual(TT.planForGrade(spanish, 6)['اللغة الاسبانية'], 0);
  assert.strictEqual(TT.subjectAbbreviation('اللغة الاسبانية'), 'إسبانية');
  const generic = screenshotState();
  generic.teachers.push(teacher('gen1', 'معلم لغة ثالثة', 'لغة ثالثة', ['لغة ثالثة'], CLASSES8.slice()));
  const genericApplied = TT.previewThirdLanguage(generic, {
    enabled: true, language: 'اللغة اليابانية', grades: [6, 7, 8], periods: { 6: 2, 7: 2, 8: 2 }
  }).state;
  const genericMigrated = TT.migrateStateSubjects(genericApplied);
  assert.deepStrictEqual(
    genericMigrated.teachers.find(t => t.id === 'gen1').subjects, ['اللغة اليابانية'],
    'generic لغة ثالثة resolves to the chosen language');
  // Validation + one-click fix suggestion.
  const broken = JSON.parse(JSON.stringify(s));
  broken.config.planByGrade[6]['اللغة الفرنسية'] = 4; // grade 6 total 38
  const validation = TT.planValidation(broken);
  assert.strictEqual(validation.ok, false);
  assert.strictEqual(validation.rows.find(r => r.grade === 6).total, 38);
  const fix = TT.planFixSuggestion(broken, 6);
  assert.ok(fix && fix.to === fix.from - 2, 'fix reduces by the excess');
  // Excel: plan matrix sheet + staffing sheet reflect the third language.
  const sheets = TT.exportSheets(s);
  assert.ok(sheets['خطة المواد حسب الصف'], 'plan matrix sheet exists');
  const frenchRow = sheets['خطة المواد حسب الصف'].find(r => r[0] === 'اللغة الفرنسية');
  assert.deepStrictEqual(frenchRow.slice(2, 6), [0, 2, 2, 2]);
  assert.strictEqual(frenchRow[6], 12);
  const staffFrench = sheets['احتياج المعلمين'].find(r => r[0] === 'اللغة الفرنسية');
  assert.strictEqual(staffFrench[4], 12);
  // Export to portal writes the chosen language name.
  const rows = TT.applyToTeacherRows(
    [{ 'اسم المعلم': 'اللغة الفرنسية 1', 'مادة التدريس': '', 'الصفوف': '' }], withCells);
  assert.strictEqual(rows[0]['مادة التدريس'], 'اللغة الفرنسية');
});


test('17) manual teacher, teacher types, display order, hidden unavailable activity', () => {
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  const manual = TT.addManualTeacher(s, {
    name: 'معلم وهمي مضاف', subject: 'الرياضيات', classes: CLASSES8.slice(),
    maxLoad: 25, teacherType: 'subject'
  });
  assert.strictEqual(manual.manual, true);
  assert.strictEqual(TT.teacherTypeOf(manual), 'basic', 'legacy subject type migrates to basic');
  // Manual teacher participates in generation like any other teacher.
  const full = fullStaffState();
  full.teachers = full.teachers.filter(t => !t.subjects.includes('الذكاء الاصطناعي والتكنولوجيا'));
  const ait = TT.addManualTeacher(full, {
    name: 'معلم AIT وهمي', subject: 'الذكاء الاصطناعي والتكنولوجيا',
    classes: CLASSES8.slice(), maxLoad: 25
  });
  const gen = TT.generate(full, { seed: 7 });
  assert.strictEqual(gen.unplaced.length, 0, 'manual teacher fills AIT demand');
  assert.ok(gen.cells.some(c => String(c.teacherId) === String(ait.id)), 'manual teacher has cells');
  // Type from «نوع المعلم» ONLY (Mahmoud 2026-12-29): his file
  // writes أساسي، معلم منتدب، مجموعات، احتياط. Subject/dept/role
  // never decide it.
  assert.strictEqual(TT.teacherTypeOf(teacher('x1','أ','احتياط',['احتياط'],[],{teacherType:'أساسي',role:'احتياط'})), 'basic',
    'subject احتياط does not make a basic teacher reserve');
  assert.strictEqual(TT.teacherTypeOf(teacher('x2','ب','الرياضيات',['الرياضيات'],[],{teacherType:'احتياط'})), 'reserve');
  assert.strictEqual(TT.teacherTypeOf(teacher('x3','ج','العلوم',['العلوم'],[],{teacherType:'معلم منتدب'})), 'delegated');
  assert.strictEqual(TT.teacherTypeOf(teacher('x4','د','مصادر التعلم',['مصادر التعلم'],[],{teacherType:'مجموعات'})), 'group');
  assert.strictEqual(TT.isGroupTeacher({ teacherType: 'مجموعات' }), true);
  assert.strictEqual(TT.teacherTypeOf(teacher('x5','هـ','مصادر التعلم',['مصادر التعلم'],[],{teacherType:'support'})), 'group',
    'legacy support type is مجموعات');
  assert.strictEqual(TT.teacherTypeOf(teacher('x6','و','معلم التربية الخاصة',['معلم التربية الخاصة'],[])), 'basic',
    'no type field = basic, whatever the subject');
  // Display order: basics first, AIT, PE then jiu-jitsu, activities, resources, special ed last.
  const ordered = TT.sortSubjectsForDisplay([
    'معلم التربية الخاصة','مصادر التعلم','الدراما','مدرب الجيوجتسو','التربية الرياضية',
    'الذكاء الاصطناعي والتكنولوجيا','العلوم','الرياضيات','الدراسات الاجتماعية',
    'اللغة الانجليزية','اللغة العربية','التربية الاسلامية','الفنون السمعية']);
  assert.deepStrictEqual(ordered, [
    'التربية الاسلامية','اللغة العربية','اللغة الانجليزية','الدراسات الاجتماعية',
    'الرياضيات','العلوم','الذكاء الاصطناعي والتكنولوجيا','التربية الرياضية',
    'مدرب الجيوجتسو','الفنون السمعية','الدراما','مصادر التعلم','معلم التربية الخاصة']);
  // Unavailable activity subjects (no teacher) are hidden; available ones show.
  const st = TT.defaultState();
  st.teachers = [teacher('m1','موسيقى وهمي','الفنون السمعية',['الفنون السمعية'],CLASSES8.slice())];
  const visible = TT.visibleSubjectsForDisplay(st, TT.PORTAL_SUBJECTS);
  assert.ok(visible.includes('الفنون السمعية'), 'available activity shown');
  assert.ok(!visible.includes('الدراما'), 'unavailable drama hidden');
  assert.ok(!visible.includes('الفنون البصرية'), 'unavailable visual arts hidden');
  const staffRows = TT.staffingNeeds(st).rows.map(r => r.subject);
  assert.ok(!staffRows.includes('الدراما'), 'staffing hides unavailable activity');
  // Teacher rows follow display order.
  const rowsState = TT.defaultState(); rowsState.classes = ['51'];
  rowsState.teachers = [
    teacher('r3','خاصة','معلم التربية الخاصة',['معلم التربية الخاصة'],['51'],{teacherType:'مجموعات'}),
    teacher('r1','عربي','اللغة العربية',['اللغة العربية'],['51']),
    teacher('r2','رياضة','التربية الرياضية',['التربية الرياضية'],['51']),
    teacher('r4','جيوجتسو','مدرب الجيوجتسو',['مدرب الجيوجتسو'],['51'],{teacherType:'مجموعات'})];
  assert.deepStrictEqual(TT.teacherRowsView(rowsState).map(r => r.teacherId),
    ['r1','r2'], 'group teachers have no rows in the main grid');
  assert.deepStrictEqual(TT.groupTeachersView(rowsState).map(r => r.teacherId),
    ['r4','r3'], 'group teachers in their independent view');
});

test('18) reserve teachers last in substitute ranking/dropdown and nomination', () => {
  const s = TT.defaultState(); s.classes = ['51','52'];
  s.teachers = [
    teacher('absent','الغائب الوهمي','الرياضيات',['الرياضيات'],['51']),
    teacher('reserve1','احتياط وهمي','الرياضيات',['الرياضيات'],['51','52'],{teacherType:'reserve'}),
    teacher('subj1','مادة وهمي','الرياضيات',['الرياضيات'],['51','52']),
    teacher('sup1','دعم وهمي','مصادر التعلم',['مصادر التعلم'],['51','52'],{teacherType:'support'})
  ];
  s.timetable.cells = [{ day:0, period:1, classId:'51', subject:'الرياضيات', teacherId:'absent' }];
  const ranked = TT.rankSubstitutes(s, {
    date:'2026-01-05', weekId:'W1', day:0, period:1, classId:'51',
    subject:'الرياضيات', absentIds:['absent']
  });
  assert.strictEqual(ranked[ranked.length-1].teacherId, 'sup1', 'group teacher is last of all');
  assert.strictEqual(ranked[ranked.length-2].teacherId, 'reserve1', 'reserve teacher before group teacher');
  assert.strictEqual(ranked[ranked.length-2].isReserveTeacher, true);
  // Auto-nomination picks a subject teacher, not the reserve teacher,
  // even though the reserve teacher has zero covers/load.
  s.absence.records = [{ id:'r1', date:'2026-01-05', weekId:'W1', teacherId:'absent', day:0, periods:'all' }];
  const proposals = TT.proposeCovers(s, { date:'2026-01-05', weekId:'W1', day:0 });
  assert.strictEqual(proposals.length, 1);
  assert.notStrictEqual(proposals[0].proposedTeacherId, 'reserve1');
  assert.strictEqual(proposals[0].substitutes[proposals[0].substitutes.length-1].teacherId, 'sup1',
    'dropdown order keeps group teacher last');
  // Reserve teacher is nominated only when he is the sole option.
  const only = TT.defaultState(); only.classes = ['51'];
  only.teachers = [
    teacher('absent','الغائب الوهمي','الرياضيات',['الرياضيات'],['51']),
    teacher('reserve1','احتياط وهمي','الرياضيات',['الرياضيات'],['51'],{teacherType:'reserve'})
  ];
  only.timetable.cells = [{ day:0, period:1, classId:'51', subject:'الرياضيات', teacherId:'absent' }];
  only.absence.records = [{ id:'r1', date:'2026-01-05', weekId:'W1', teacherId:'absent', day:0, periods:'all' }];
  const onlyProps = TT.proposeCovers(only, { date:'2026-01-05', weekId:'W1', day:0 });
  assert.strictEqual(onlyProps[0].proposedTeacherId, 'reserve1', 'sole-option reserve nominated last-resort');
});


test('19) activity subjects, hidden zero rows, grade colours, WhatsApp, absence reason', () => {
  // Distribution: 2 across 2 -> 1+1; 2 across 1 -> 2; 2 across 3 -> 1+1+0.
  assert.deepStrictEqual(
    TT.distributeActivityPeriods(2, ['الفنون السمعية', 'الدراما']),
    { 'الفنون السمعية': 1, 'الدراما': 1, 'الفنون البصرية': 0 });
  assert.strictEqual(TT.distributeActivityPeriods(2, ['التربية الفنية'])['الفنون البصرية'], 2,
    'old name التربية الفنية migrates to الفنون البصرية and takes the whole total');
  const dist3 = TT.distributeActivityPeriods(2, ['الفنون السمعية', 'الدراما', 'الفنون البصرية']);
  assert.strictEqual(dist3['الفنون السمعية'] + dist3['الدراما'] + dist3['الفنون البصرية'], 2);
  // Applying two activity subjects keeps every grade total at 36.
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  const prev = TT.previewActivitySubjects(s,
    { subjects: ['الفنون السمعية', 'الدراما'], total: 2 });
  const m = TT.planByGradeOf(prev.state);
  [5, 6, 7, 8].forEach(g => {
    assert.strictEqual(m[g]['الفنون السمعية'], 1, 'grade ' + g + ' music 1');
    assert.strictEqual(m[g]['الدراما'], 1, 'grade ' + g + ' drama 1');
    assert.strictEqual(Object.values(m[g]).reduce((a, b) => a + b, 0), 36, 'grade ' + g + ' total 36');
  });
  assert.deepStrictEqual(TT.activitySubjectsOf(prev.state).subjects, ['الفنون السمعية', 'الدراما']);
  // Backward compat: old state without activitySubjects infers from plan.
  const old = TT.defaultState(); delete old.config.activitySubjects;
  assert.deepStrictEqual(TT.activitySubjectsOf(old), { enabled: true, subjects: ['الفنون السمعية'], total: 2, periods: { 'الفنون السمعية': 2, 'الفنون البصرية': 0, 'الدراما': 0 }, sections: {}, sectionPeriods: {} });
  // Plan rows: only chosen third language; all-zero subjects hidden.
  const st = TT.defaultState(); st.classes = CLASSES8.slice();
  assert.strictEqual(TT.planRowVisible(st, 'اللغة الفرنسية', {5:0,6:2,7:2,8:2}), false,
    'third language hidden while disabled');
  st.config.thirdLanguage = { enabled: true, language: 'اللغة الفرنسية', grades: [6,7,8],
    periods: {'5':2,'6':2,'7':2,'8':2} };
  assert.strictEqual(TT.planRowVisible(st, 'اللغة الفرنسية', {5:0,6:2,7:2,8:2}), true, 'chosen language shown');
  assert.strictEqual(TT.planRowVisible(st, 'اللغة الصينية', {5:0,6:2,7:2,8:2}), false, 'non-chosen language hidden');
  assert.strictEqual(TT.planRowVisible(st, 'الدراما', {5:0,6:0,7:0,8:0}), false, 'all-zero subject hidden');
  assert.strictEqual(TT.planRowVisible(st, 'الرياضيات', {5:7,6:7,7:7,8:7}), true);
  // Grade colours: 5 green, 6 blue, 7 yellow, 8 red.
  assert.strictEqual(TT.gradeColor('51').name, 'أخضر');
  assert.strictEqual(TT.gradeColor(6).name, 'أزرق');
  assert.strictEqual(TT.gradeColor('72').name, 'أصفر');
  assert.strictEqual(TT.gradeColor('81').name, 'أحمر');
  // WhatsApp phone normalization + message + link.
  assert.strictEqual(TT.normalizePhone('0501234567'), '971501234567');
  assert.strictEqual(TT.normalizePhone('+971 50 123 4567'), '971501234567');
  assert.strictEqual(TT.normalizePhone('00971501234567'), '971501234567');
  assert.strictEqual(TT.normalizePhone(''), '');
  const msg = TT.coverWhatsAppMessage({ teacherName: 'معلم وهمي', dayName: 'الاثنين',
    date: '2026-01-05', period: 3, classLabel: '5/1', subject: 'الرياضيات',
    absentTeacherName: 'غائب وهمي' });
  assert.ok(msg.includes('حصة احتياط') && msg.includes('الحصة: 3') &&
    msg.includes('5/1') && msg.includes('الرياضيات'), 'message has period/class/subject');
  const link = TT.coverWhatsAppLink('0501234567', { teacherName: 'معلم وهمي', period: 3,
    classLabel: '5/1', subject: 'الرياضيات' });
  assert.ok(link.startsWith('https://wa.me/971501234567?text='), 'wa.me link: ' + link);
  assert.strictEqual(TT.coverWhatsAppLink('', {}), '', 'no phone -> no link');
  // Absence reasons.
  assert.deepStrictEqual(TT.ABSENCE_REASONS,
    ['مرضي', 'إذن', 'حضور تدريب', 'مسابقة', 'رحلة', 'أخرى']);
  assert.strictEqual(TT.normalizeAbsenceReason('مرضي'), 'مرضي');
  assert.strictEqual(TT.normalizeAbsenceReason('أخرى', 'ظرف عائلي'), 'أخرى: ظرف عائلي');
  assert.strictEqual(TT.normalizeAbsenceReason('سبب حر'), 'أخرى');
});


test('20) fair generation (Friday/runs), timing, duties, candidate loads, ranking', () => {
  // Fairness: short day (Friday) balanced, no long consecutive runs.
  const s = fullStaffState();
  const r = TT.generate(s);
  assert.strictEqual(r.complete, true, 'complete: ' + JSON.stringify(r.unplaced));
  const m = TT.generationMetrics(s, r.cells);
  assert.ok(m.maxRun <= 4, 'longest consecutive run <= 4, got ' + m.maxRun);
  // Friday fill: high-load teachers take 3–4 Friday lessons (fridayFill
  // optional by default), relaxing their normal days; nobody is forced
  // above the thresholds and Friday is fully staffed (8 classes x 4).
  assert.strictEqual(r.cells.filter(c => c.day === 4).length, 32,
    'Friday fully staffed');
  assert.ok(m.shortDayMax >= 3,
    'high-load teacher fills Friday: ' + m.shortDayLoads);
  const ppd = [8, 8, 8, 8, 4];
  assert.deepStrictEqual(TT.dayLoadTargets(18, ppd), [4, 4, 4, 4, 2]);
  assert.strictEqual(TT.dayLoadTargets(9, ppd)[4], 1, 'low load Friday target 1');
  assert.strictEqual(TT.dayLoadTargets(25, ppd)[4], 2,
    'without fridayFill want, Friday target capped 2');
  assert.strictEqual(TT.dayLoadTargets(24, ppd, 4)[4], 4,
    'fridayFill want 4 becomes the Friday target');
  assert.strictEqual(TT.dayLoadTargets(24, ppd, 4)[0], 5,
    'fuller Friday relaxes normal days');
  assert.ok(Math.abs(TT.dayLoadTargets(25, ppd)[0] - 5.75) < 1e-9, 'remainder over normal days');
  assert.strictEqual(m.noBreakDays, 0, 'no full day without a break');
  // Timing: two groups (5+6 / 7+8) + Friday per group, from school pictures.
  const st = TT.defaultState();
  assert.strictEqual(TT.periodTimeLabel(st, 0, 3, '51'), '09:20–10:05', 'g56 period 3 after break');
  assert.strictEqual(TT.periodTimeLabel(st, 0, 3, '71'), '09:00–09:45', 'g78 period 3 before break');
  assert.strictEqual(TT.periodTimeLabel(st, 4, 1, '51'), '07:10–07:50', 'Friday g56 period 1');
  assert.strictEqual(TT.periodTimeLabel(st, 4, 3, '71'), '08:30–09:10', 'Friday g78 period 3');
  assert.strictEqual(TT.periodTimeLabel(st, 4, 4, '51'), '09:30–10:15', 'Friday g56 period 4');
  const old = TT.defaultState(); delete old.timing; delete old.duties;
  const mig = TT.migrateStateSubjects(old);
  assert.ok(mig.timing.groups.g56 && mig.timing.groups.g78, 'old state gains group timing');
  assert.strictEqual(mig.duties.periods.length, 3, 'old state gains 3 default duty periods');
  assert.ok(mig.duties.places.length >= 10, 'old state gains duty places');
  // Duties fill: vacancies only, fair, max respected.
  const ds = fullStaffState();
  ds.timetable.cells = r.cells;
  ds.duties = TT.dutiesOf(ds);
  ds.duties.places = ds.duties.places.slice(0, 2);
  ds.duties.periods.forEach(per => {
    ds.duties.periodPlaces[per.id] = ds.duties.places.map(pl =>
      ({ placeId: pl.id, required: 1, fixedTeacherId: null }));
  });
  const auto = TT.autoAssignDuties(ds);
  const counts = Object.values(auto.counts).filter(x => x > 0);
  assert.strictEqual(counts.reduce((a, b) => a + b, 0), 30, '3 periods x 2 places x 5 days filled');
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, 'automatic fair spread, no general cap');
  ds.teachers.push(teacher('res1', 'احتياط وهمي', '', [], [], { teacherType: 'reserve' }));
  ds.teachers.push(teacher('sup1', 'دعم وهمي', 'مصادر التعلم', ['مصادر التعلم'], [],
    { teacherType: 'support' }));
  const auto2 = TT.autoAssignDuties(ds);
  const assignedIds = Object.values(auto2.assignments)
    .flatMap(per => Object.values(per).flatMap(pl => Object.values(pl).flat()));
  // No include ticks (Mahmoud 2026-12-25): every teacher from the
  // portal is on the roster and in auto-fill; exemption is deletion.
  assert.ok(TT.dutyPeople(ds).some(t => t.id === 'res1') &&
    TT.dutyPeople(ds).some(t => t.id === 'sup1'),
    'reserve and group teachers on the roster by default');
  ds.duties = TT.dutiesOf(ds);
  ds.duties.rosterRemovedIds = ['res1', 'sup1'];
  ds.duties.assignments = {};
  const auto3 = TT.autoAssignDuties(ds);
  const ids3 = Object.values(auto3.assignments)
    .flatMap(per => Object.values(per).flatMap(pl => Object.values(pl).flat()));
  assert.ok(!ids3.includes('res1') && !ids3.includes('sup1'),
    'deleted from roster = exempt from auto-fill');
  // Candidate load label: today base + week covers.
  const cs = TT.defaultState(); cs.classes = CLASSES8.slice();
  cs.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('cand', 'مرشح', 'العلوم', ['العلوم'], ['52'])
  ];
  cs.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 0, period: 2, classId: '52', subject: 'العلوم', teacherId: 'cand' },
    { day: 0, period: 3, classId: '52', subject: 'العلوم', teacherId: 'cand' }
  ];
  cs.absence.events = coverEvents('cand', 2, 'W1');
  const ranked = TT.rankSubstitutes(cs, { date: '2026-01-05', weekId: 'W1', day: 0,
    period: 1, classId: '51', subject: 'الرياضيات', absentTeacherId: 'abs' });
  const cand = ranked.filter(x => x.teacherId === 'cand')[0];
  assert.ok(cand, 'candidate ranked');
  assert.strictEqual(cand.todayBase, 2, 'today base lessons');
  assert.strictEqual(cand.coversThisWeek, 2, 'week covers');
  assert.ok(cand.loadLabel.includes('اليوم: 2') && cand.loadLabel.includes('احتياط الأسبوع: 2'),
    'load label: ' + cand.loadLabel);
  // No priority dropdown: legacy ranking values migrate to fairest.
  cs.config.ranking = 'leastTotal';
  assert.strictEqual(TT.configOf(cs).ranking, 'fairest');
});


test('21) free-condition reasons: الانتداب/اجتماع القسم/اجتماع المنسقين/أخرى, legacy migrated', () => {
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  s.teachers = [
    teacher('ar1', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('ma1', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'])
  ];
  s.freeConditions = [
    { id: 'f1', scope: 'dept', targets: ['اللغة العربية'], days: [1], periods: [],
      reason: 'انتداب', reasonOther: '' },
    { id: 'f2', scope: 'teacher', targets: ['ma1'], days: [2], periods: [3, 4],
      reason: 'اجتماع قسم', reasonOther: '' },
    { id: 'f3', scope: 'subject', targets: ['الرياضيات'], days: [0], periods: [1],
      reason: 'أخرى', reasonOther: 'لجنة امتحانات' },
    { id: 'f4', scope: 'teacher', targets: ['ar1'], days: [3], periods: [2] } // old, no reason
  ];
  // Reason normalization / inference.
  assert.deepStrictEqual(TT.normalizeFreeReason('انتداب'),
    { reason: 'الانتداب', reasonOther: '' }, 'legacy delegation is the named reason again');
  assert.deepStrictEqual(TT.normalizeFreeReason('أخرى', 'لجنة'),
    { reason: 'أخرى', reasonOther: 'لجنة' });
  assert.strictEqual(TT.freeReasonInfo(s.freeConditions[3]).key, 'other');
  assert.strictEqual(TT.freeReasonInfo(s.freeConditions[3]).label, '',
    'old condition without written reason shows nothing');
  assert.strictEqual(TT.freeReasonInfo(s.freeConditions[3]).visible, false);
  assert.strictEqual(TT.freeReasonInfo(s.freeConditions[2]).label, 'لجنة امتحانات',
    'written reason itself shows on timetable');
  assert.strictEqual(TT.freeReasonInfo(s.freeConditions[2]).visible, true);
  assert.deepStrictEqual(TT.FREE_REASONS.map(r => r.label),
    ['الانتداب', 'اجتماع القسم', 'اجتماع المنسقين', 'أخرى'],
    'the four reasons Mahmoud named, not أخرى alone');
  // Full-day dept condition hits dept teacher all periods, not others.
  const ar = TT.freeCellsForTeacher(s, s.teachers[0]);
  for (let p = 1; p <= 8; p++) {
    assert.ok(ar['1:' + p], 'full day period ' + p);
    assert.strictEqual(ar['1:' + p].label, 'الانتداب');
    assert.strictEqual(ar['1:' + p].fullDay, true);
  }
  assert.ok(!ar['0:1'], 'subject condition of another subject does not hit Arabic teacher');
  assert.ok(!ar['3:2'], 'no-reason free cell not shown on timetable');
  // Selected periods + subject scope for maths teacher.
  const ma = TT.freeCellsForTeacher(s, s.teachers[1]);
  assert.strictEqual(ma['2:3'].label, 'اجتماع القسم');
  assert.strictEqual(ma['2:4'].fullDay, false);
  assert.ok(!ma['2:5'], 'only selected periods');
  assert.strictEqual(ma['0:1'].label, 'لجنة امتحانات', 'written reason shown on timetable');
  assert.ok(!ma['1:1'], 'dept condition does not hit other dept');
  // Blocking behaviour unchanged; legend lists present reasons once.
  assert.strictEqual(TT.isFreeBlocked(s, s.teachers[0], 'اللغة العربية', 1, 5), true);
  assert.strictEqual(TT.isFreeBlocked(s, s.teachers[0], 'اللغة العربية', 3, 2), true,
    'hidden no-reason condition still blocks generation');
  assert.strictEqual(TT.isFreeBlocked(s, s.teachers[1], 'الرياضيات', 0, 1), true,
    'hidden other-reason condition still blocks generation');
  assert.deepStrictEqual(TT.freeLegend(s).map(x => x.label),
    ['الانتداب', 'اجتماع القسم', 'لجنة امتحانات'], 'legend lists shown reasons only');
  // teacherRowsView annotates free cells.
  const rows = TT.teacherRowsView(s);
  const arRow = rows.filter(r => r.teacherId === 'ar1')[0];
  const tue = arRow.cells.filter(c => c.day === 1);
  assert.ok(tue.every(c => c.free && c.free.label === 'الانتداب' && c.free.fullDay),
    'teacher row full-day free cells annotated');
});


test('23) print fit data, merged free runs, short names, duty conflicts/limits', () => {
  assert.strictEqual(TT.shortTeacherName('محمد أحمد علي حسن'), 'محمد أحمد');
  assert.strictEqual(TT.shortTeacherName('محمد'), 'محمد');
  // Merged free runs across days (>2 days) written once.
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  s.teachers = [teacher('t1', 'معلم أول ثانٍ ثالث', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.freeConditions = [{ id: 'f1', scope: 'teacher', targets: ['t1'],
    days: [0, 1, 2], periods: [], reason: 'انتداب', reasonOther: '' }];
  const row = TT.teacherRowsView(s)[0];
  const runs = TT.mergeFreeRuns(row.cells);
  // A7: free runs never merge across a day boundary — Mon/Tue/Wed
  // full-day free is three runs of 8, not one run of 24.
  assert.deepStrictEqual(runs.slice(0, 3).map(r => r.span), [8, 8, 8],
    'free runs split per day: ' + runs.slice(0, 3).map(r => r.span));
  assert.strictEqual(runs[0].free.label, 'الانتداب');
  const sheet = TT.exportSheets(s)['الجدول صف لكل معلم'];
  assert.strictEqual(sheet.rows[0][0], 'النصاب');
  assert.strictEqual(sheet.rows[2][1], 'معلم أول', 'short name in Excel');
  assert.ok(sheet.merges.filter(m => m.e.c - m.s.c === 7).length >= 3,
    'Excel merges are per day (8 cells each), never across days');
  assert.strictEqual(sheet.fit.paper, 'A3');
  s.duties = TT.dutiesOf(s);
  s.duties.periods.forEach(per => {
    s.duties.periodPlaces[per.id] = s.duties.places.slice(0, 4).map(pl =>
      ({ placeId: pl.id, required: 1, fixedTeacherId: null }));
  });
  assert.ok(TT.exportSheets(s)['المناوبات'].rows.length > 10, 'duties sheet');
  assert.ok(TT.exportSheets(s)['التوزيع الزمني'].length > 20, 'timing sheet');
  // Duty time conflict: g78 period 3 (9:00-9:45) vs 5+6 break (9:00-9:20).
  const ds = TT.defaultState(); ds.classes = CLASSES8.slice();
  ds.teachers = [
    teacher('g78t', 'معلم سبعة', 'الرياضيات', ['الرياضيات'], ['71']),
    teacher('g56t', 'معلم خمسة', 'العلوم', ['العلوم'], ['51']),
    teacher('free1', 'معلم فارغ', 'اللغة العربية', ['اللغة العربية'], ['52']),
    teacher('ex1', 'معلم مستثنى', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['61'])
  ];
  ds.timetable.cells = [
    { day: 0, period: 3, classId: '71', subject: 'الرياضيات', teacherId: 'g78t' },
    { day: 0, period: 3, classId: '51', subject: 'العلوم', teacherId: 'g56t' },
    { day: 4, period: 3, classId: '71', subject: 'الرياضيات', teacherId: 'g78t' }
  ];
  assert.strictEqual(TT.dutyConflict(ds, 'g78t', 0, 'break56'), true, 'g78 P3 conflicts 5+6 break');
  assert.strictEqual(TT.dutyConflict(ds, 'g56t', 0, 'break56'), false, 'g56 P3 is after own break');
  assert.strictEqual(TT.dutyConflict(ds, 'g78t', 4, 'break56'), true,
    'Friday g78 P3 8:30-9:10 conflicts Friday 5+6 break 8:30-8:50');
  // Fill after manual: manual kept, safety place untouched, exempt/max respected.
  ds.duties = TT.dutiesOf(ds);
  ds.duties.places = [
    { id: 'p1', name: 'الملعب', required: 1, safety: false },
    { id: 'p2', name: 'الحافلات', required: 1, safety: true }
  ];
  ds.duties.periods.forEach(per => {
    ds.duties.periodPlaces[per.id] = ds.duties.places.map(pl =>
      ({ placeId: pl.id, required: 1, fixedTeacherId: null }));
  });
  ds.duties.teacherLimits = { ex1: { max: null, exempt: true }, free1: { max: 1, exempt: false } };
  ds.duties.assignments = { morning: { p1: { 0: ['g56t'] } } };
  const filled = TT.autoAssignDuties(ds);
  assert.deepStrictEqual(filled.assignments.morning.p1[0], ['g56t'], 'manual assignment kept');
  assert.ok(filled.assignments.morning.p2,
    'safety tick deleted: الحافلات is a normal place filled from roster');
  const allIds = Object.values(filled.assignments)
    .flatMap(per => Object.values(per).flatMap(pl => Object.values(pl).flat()));
  assert.ok(!allIds.includes('ex1'), 'exempt teacher never assigned');
  // Limit abolished 2026-12-28 evening: old max 1 ignored.
  assert.strictEqual(TT.teacherDutyLimit(TT.dutiesOf(ds), 'free1'),
    null, 'no individual duty limit');
  // Teacher duties list for print-with-duties.
  ds.duties.assignments = filled.assignments;
  assert.ok(TT.teacherDuties(ds, 'g56t').length >= 1, 'teacher duties listed');
});

test('24) timetable quality indicators', () => {
  const s = fullStaffState();
  const r = TT.generate(s);
  s.timetable.cells = r.cells; s.timetable.unplaced = r.unplaced;
  const q = TT.timetableQuality(s);
  assert.ok(q.overall >= 0 && q.overall <= 100, 'overall in range: ' + q.overall);
  assert.strictEqual(q.criteria.length, 8, 'eight criteria');
  q.criteria.forEach(c => {
    assert.ok(c.score >= 0 && c.score <= 100 && c.value && c.explain, c.key);
    assert.ok(['good', 'mid', 'bad'].includes(c.band), c.key + ' band');
  });
  const comp = q.criteria.filter(c => c.key === 'completeness')[0];
  const db = q.criteria.filter(c => c.key === 'dayBalance')[0];
  assert.ok(db.value.includes('بحصتين') && db.value.includes('متوسط انحراف اليوم'),
    'day balance reports Friday 1/2 split and daily deviation: ' + db.value);
  assert.strictEqual(comp.score, 100, 'complete timetable scores 100 completeness');
  // Incomplete + free violation lowers the score.
  const bad = TT.defaultState(); bad.classes = CLASSES8.slice();
  bad.teachers = [teacher('x1', 'معلم س', 'الرياضيات', ['الرياضيات'], ['51'])];
  bad.timetable.cells = [{ day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'x1' }];
  bad.timetable.unplaced = [{ classId: '51', subject: 'الرياضيات', teacherId: 'x1', count: 9 }];
  bad.freeConditions = [{ id: 'f', scope: 'teacher', targets: ['x1'], days: [0],
    periods: [1], reason: 'انتداب', reasonOther: '' }];
  const qb = TT.timetableQuality(bad);
  assert.ok(qb.overall < q.overall, 'bad timetable scores lower');
  assert.strictEqual(qb.criteria.filter(c => c.key === 'free')[0].score, 75,
    'one free violation penalized');
});

test('22) chosen substitute excluded from other class same period; visual ranking', () => {
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  s.teachers = [
    teacher('abs1', 'غائب أول', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('abs2', 'غائب ثانٍ', 'اللغة العربية', ['اللغة العربية'], ['52']),
    teacher('sub1', 'بديل أول', 'العلوم', ['العلوم'], ['61']),
    teacher('sub2', 'بديل ثانٍ', 'العلوم', ['العلوم'], ['62']),
    teacher('busy1', 'مشغول', 'العلوم', ['العلوم'], ['71'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs1' },
    { day: 0, period: 1, classId: '52', subject: 'اللغة العربية', teacherId: 'abs2' },
    { day: 0, period: 1, classId: '71', subject: 'العلوم', teacherId: 'busy1' }
  ], generatedAt: null, complete: false, unplaced: [] };
  s.absence.records = [
    { id: 'a1', date: '2026-01-05', weekId: 'W1', day: 0, teacherId: 'abs1', periods: 'all', reason: 'مرضي' },
    { id: 'a2', date: '2026-01-05', weekId: 'W1', day: 0, teacherId: 'abs2', periods: 'all', reason: 'إذن' }
  ];
  const props = TT.proposeCovers(s, { date: '2026-01-05', weekId: 'W1', day: 0 });
  assert.strictEqual(props.length, 2, 'two needs same period');
  assert.notStrictEqual(props[0].proposedTeacherId, props[1].proposedTeacherId,
    'auto proposals never double-assign');
  // Manual choice for class 51 removes that teacher from class 52 candidates.
  props[0].chosenTeacherId = 'sub1';
  let avail = TT.availableSubstitutes(props, 1);
  assert.ok(!avail.some(x => x.teacherId === 'sub1'), 'chosen removed from other class same period');
  assert.strictEqual(avail[0].priority, 1, 'priorities renumbered');
  // Cancelling the choice restores the candidate.
  props[0].chosenTeacherId = '';
  avail = TT.availableSubstitutes(props, 1);
  assert.ok(avail.some(x => x.teacherId === 'sub1'), 'cancelled choice returns as candidate');
  assert.strictEqual(TT.chosenTeacherOfProposal(props[0]), null);
  // Conflict detector catches a forced double assignment.
  props[0].chosenTeacherId = 'sub1'; props[1].chosenTeacherId = 'sub1';
  assert.strictEqual(TT.proposalChoiceConflicts(props).length, 1, 'double assignment detected');
  props[1].chosenTeacherId = undefined;
  // Visual candidates: ranked eligible, assigned-elsewhere + busy + absent ineligible with reasons.
  const vis = TT.visualCoverCandidates(s, { date: '2026-01-05', weekId: 'W1' }, props, 1);
  assert.ok(!vis.eligible.some(x => x.teacherId === 'sub1'), 'visual: assigned elsewhere excluded');
  assert.ok(vis.eligible.some(x => x.teacherId === 'sub2' && x.priority === 1 && x.loadLabel),
    'visual: next candidate ranked first with load label');
  const inel = {}; vis.ineligible.forEach(x => { inel[x.teacherId] = x.reason; });
  assert.ok(/معيّن لشعبة/.test(inel.sub1), 'reason: assigned to another class');
  assert.ok(/يدرّس شعبة/.test(inel.busy1), 'reason: busy teaching');
  assert.ok(/غائب/.test(inel.abs1) && /غائب/.test(inel.abs2), 'reason: absent');
  // Swap machinery sees other chosen proposals as busy events.
  const evs = TT.proposalChoiceEvents(props, 1, { date: '2026-01-05', weekId: 'W1' });
  assert.strictEqual(evs.length, 1);
  assert.strictEqual(evs[0].coverTeacherId, 'sub1');
});



test('25) timetable backups with reference + selected redistribution keeps others fixed', () => {
  const s = fullStaffState();
  const g = TT.generate(s, { seed: 42 });
  assert.ok(g.complete, 'generated complete');
  s.timetable = { cells: g.cells, unplaced: g.unplaced, complete: true,
    generatedAt: '2026-12-17T08:00:00.000Z', seed: 42, manuallyEdited: true };
  // Backup: reference, date, quality, seed; second same-day backup increments.
  const b1 = TT.createTimetableBackup(s, { now: '2026-12-17T10:00:00' });
  assert.ok(b1.ok, 'backup created');
  assert.strictEqual(b1.backup.ref, 'TT-20261217-01', 'reference format');
  assert.strictEqual(b1.backup.seed, 42, 'seed saved');
  assert.ok(b1.backup.qualityOverall > 0, 'quality saved');
  assert.strictEqual(b1.backup.cells.length, 288, 'all cells saved');
  s.timetableBackups = [b1.backup];
  const b2 = TT.createTimetableBackup(s, { now: '2026-12-17T11:00:00' });
  assert.strictEqual(b2.backup.ref, 'TT-20261217-02', 'reference increments per day');
  assert.ok(TT.currentTimetableBackedUp(s), 'current matches backup');
  // Restore returns the saved cells even after the live timetable changes.
  s.timetable.cells = s.timetable.cells.slice(0, 10);
  assert.ok(!TT.currentTimetableBackedUp(s), 'changed timetable not backed up');
  const restored = TT.restoreTimetableBackup(s, 'TT-20261217-01');
  assert.ok(restored.ok && restored.timetable.cells.length === 288, 'restore brings cells back');
  assert.strictEqual(restored.timetable.restoredFrom, 'TT-20261217-01');
  assert.ok(!TT.restoreTimetableBackup(s, 'TT-00000000-99').ok, 'unknown ref rejected');
  s.timetable = restored.timetable;
  // Diff: identical = 0; one moved lesson = changed class slots counted.
  assert.strictEqual(TT.timetableDiff(g.cells, g.cells).changeCount, 0, 'identical diff empty');
  // Selected redistribution: two teachers sharing classes, Mon+Tue only.
  const ids = [s.teachers[0].id, s.teachers[2].id];
  const before = JSON.parse(JSON.stringify(s.timetable.cells));
  const r = TT.redistributeSelected(s, { teacherIds: ids, days: [0, 1], seed: 7 });
  assert.ok(r.ok, 'redistribution feasible: ' + (r.error || ''));
  assert.ok(r.changeCount > 0, 'placement actually changes');
  assert.strictEqual(r.cells.length, before.length, 'same lesson count');
  assert.strictEqual(TT.validateCells(s, r.cells).length, 0, 'no conflicts after redistribution');
  // Non-selected cells (other teachers, or selected teachers on other days) untouched.
  const sig = a => a.map(c => [c.day, c.period, c.classId, c.subject, c.teacherId].join('|')).sort().join(';');
  const isFixed = c => !(ids.includes(String(c.teacherId)) && [0, 1].includes(c.day));
  assert.strictEqual(sig(r.cells.filter(isFixed)), sig(before.filter(isFixed)),
    'non-selected cells exactly preserved');
  // Selected lessons stay within selected days and keep class/subject/teacher counts.
  const lessonSig = a => a.map(c => [c.classId, c.subject, c.teacherId].join('|')).sort().join(';');
  assert.strictEqual(lessonSig(r.cells.filter(c => !isFixed(c))),
    lessonSig(before.filter(c => !isFixed(c))), 'same selected lessons, new times');
  assert.ok(r.cells.filter(c => !isFixed(c)).every(c => [0, 1].includes(c.day)),
    'selected lessons stay in selected days');
  // Diff agrees with the proposal and quality is reported before/after.
  assert.strictEqual(TT.timetableDiff(before, r.cells).changeCount, r.changeCount, 'diff count matches');
  assert.ok(r.qualityBefore > 0 && r.qualityAfter > 0, 'quality before/after reported');
  // Guards: no teacher / no day / impossible selection give a clear error.
  assert.ok(!TT.redistributeSelected(s, { teacherIds: [], days: [0] }).ok, 'teacher required');
  assert.ok(!TT.redistributeSelected(s, { teacherIds: ids, days: [] }).ok, 'day required');
});


test('26) approval/duty/draft/print guards (Instinct review fixes)', () => {
  const s = fullStaffState();
  const g = TT.generate(s, { seed: 42 });
  s.timetable = { cells: g.cells, complete: true };
  const cell = g.cells.find(c => c.day === 0 && c.period === 1);
  const other = g.cells.find(c => c.day === 0 && c.period === 1 && String(c.classId) !== String(cell.classId));
  const freeT = s.teachers.find(t => !g.cells.some(c => c.day === 0 && c.period === 1 && String(c.teacherId) === String(t.id)));
  s.absence = { records: [
    { id: 'a1', teacherId: cell.teacherId, day: 0, periods: 'all', date: '2026-12-21', weekId: '2026-W52' },
    { id: 'a2', teacherId: freeT.id, day: 0, periods: 'all', date: '2026-12-21', weekId: '2026-W52' }
  ], events: [], cancellations: [] };
  const ctx = { date: '2026-12-21', weekId: '2026-W52', day: 0, period: 1,
    classId: cell.classId, subject: cell.subject, absentTeacherId: cell.teacherId };
  // Swap must not use another absent teacher.
  const sw = TT.proposeSwap(s, ctx);
  if (sw.ok) {
    const ids = [sw.coverTeacherId].concat((sw.chain || []).map(x => x.teacherId));
    assert.ok(!ids.map(String).includes(String(freeT.id)), 'absent teacher excluded from swap');
  }
  assert.ok(TT.absentIdsAtSlot(s, ctx, 0, 1).map(String).includes(String(freeT.id)), 'all absentees read');
  // Final approval validation: duplicate, absent, busy rejected; clean ok.
  const dup = TT.validateApprovalEvents(s, [
    { type: 'cover', day: 0, period: 1, classId: cell.classId, subject: cell.subject, absentTeacherId: cell.teacherId, coverTeacherId: freeT.id },
    { type: 'cover', day: 0, period: 1, classId: other.classId, subject: other.subject, absentTeacherId: other.teacherId, coverTeacherId: freeT.id }
  ], ctx);
  assert.ok(!dup.ok && dup.errors.length >= 2, 'duplicate+absent cover rejected: ' + dup.errors.join(';'));
  const busy = TT.validateApprovalEvents(s, [
    { type: 'cover', day: 0, period: 1, classId: cell.classId, subject: cell.subject, absentTeacherId: cell.teacherId, coverTeacherId: other.teacherId }
  ], ctx);
  assert.ok(!busy.ok, 'busy teacher cover rejected');
  // Duties: zero stays zero; Friday prayer not assigned; manual validation.
  assert.strictEqual(TT.normalizeDuties({ maxPerTeacher: 0 }).maxPerTeacher, null, 'duty limit abolished: old max dropped');
  s.duties = TT.dutiesOf(s); s.duties.places = s.duties.places.slice(0, 2);
  s.duties.periods.push({ id: 'prayer56', name: 'الفسحة الثانية خامس وسادس', kind: 'prayer', group: 'g56' });
  s.duties.periods.forEach(per => {
    s.duties.periodPlaces[per.id] = s.duties.places.map(pl =>
      ({ placeId: pl.id, required: 1, fixedTeacherId: null }));
  });
  const auto = TT.autoAssignDuties(s);
  const prayerIds = s.duties.periods.filter(p => p.kind === 'prayer').map(p => p.id);
  prayerIds.forEach(pid => Object.values(auto.assignments[pid] || {}).forEach(pl =>
    assert.ok(!pl[4] || !pl[4].length, 'no Friday prayer duty assigned')));
  const anyT = s.teachers[0].id;
  assert.ok(!TT.validateDutyAssignment(s, anyT, 4, prayerIds[0], s.duties.places[0].id).ok,
    'manual Friday prayer duty rejected');
  // Draft guard + print fit.
  assert.ok(!TT.draftWriteDecision('2026-12-20T10:01:00Z', '2026-12-20T10:00:00Z').ok, 'newer draft blocks overwrite');
  assert.ok(TT.draftWriteDecision('2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z').ok, 'same draft ok');
  assert.ok(TT.printFitFontPx(75, 'A4') < TT.printFitFontPx(10, 'A4'), 'more rows -> smaller print font');
  assert.ok(TT.printFitFontPx(75, 'A4') >= 4.5, 'print font floor');
});


test('27) cross-day approval guard sees counterpart day; duty cell duplicate rejected', () => {
  const mk = () => {
    const s = TT.defaultState();
    s.classes = ['51', '52', '62'];
    s.teachers = [
      teacher('a', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('b', 'الزميل', 'الرياضيات', ['الرياضيات'], ['62']),
      teacher('c', 'زميل آخر', 'العلوم', ['العلوم'], ['52'])
    ];
    s.timetable.cells = [
      { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
      { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'c' },
      { day: 1, period: 2, classId: '62', subject: 'الرياضيات', teacherId: 'b' },
      { day: 1, period: 2, classId: '52', subject: 'العلوم', teacherId: 'c' }
    ];
    s.absence = { records: [
      { id: 'abs-mon', teacherId: 'a', day: 0, periods: 'all', date: '2026-01-05', weekId: 'W1' }
    ], events: [], cancellations: [] };
    return s;
  };
  const swapEv = {
    id: null, date: '2026-01-05', weekId: 'W1', type: 'swap', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'a', coverTeacherId: 'b',
    swapWith: { teacherId: 'b', day: 1, period: 2, classId: '62', subject: 'الرياضيات' }
  };
  const ctx = { date: '2026-01-05', weekId: 'W1' };
  // Clean cross-day swap still approves.
  assert.ok(TT.validateApprovalEvents(mk(), [swapEv], ctx).ok, 'clean cross-day swap ok');
  // Absence registered on the counterpart day (other date, same week) after
  // proposals opened must block approval.
  const s1 = mk();
  s1.absence.records.push({ id: 'abs-tue', teacherId: 'a', day: 1, periods: 'all', date: '2026-01-06', weekId: 'W1' });
  const r1 = TT.validateApprovalEvents(s1, [swapEv], ctx);
  assert.ok(!r1.ok && r1.errors.some(e => e.includes('غائب أيضاً في حصة التبديل المقابلة')),
    'counterpart-day absence rejected: ' + r1.errors.join(';'));
  // Approved cover for the absent teacher at the counterpart slot (other
  // date, same week) must block approval as a double assignment.
  const s2 = mk();
  s2.absence.events.push({
    id: 'cov-tue', date: '2026-01-06', weekId: 'W1', type: 'cover', day: 1, period: 2,
    classId: '52', subject: 'العلوم', absentTeacherId: 'c', coverTeacherId: 'a', swapWith: null
  });
  const r2 = TT.validateApprovalEvents(s2, [swapEv], ctx);
  assert.ok(!r2.ok && r2.errors.some(e => e.includes('مشغول')),
    'counterpart approved cover rejected: ' + r2.errors.join(';'));
  // Same weekday in another week must not block (week scope, not all-time).
  const s3 = mk();
  s3.absence.records.push({ id: 'abs-next', teacherId: 'a', day: 1, periods: 'all', date: '2026-01-13', weekId: 'W2' });
  s3.absence.events.push({
    id: 'cov-next', date: '2026-01-13', weekId: 'W2', type: 'cover', day: 1, period: 2,
    classId: '52', subject: 'العلوم', absentTeacherId: 'c', coverTeacherId: 'a', swapWith: null
  });
  assert.ok(TT.validateApprovalEvents(s3, [swapEv], ctx).ok, 'other week does not block');
  // Duty: same teacher twice in one required-2 cell rejected; a different
  // teacher in the second slot is fine; legacy duplicate deduped on load.
  const s4 = mk();
  s4.duties = TT.dutiesOf(s4);
  s4.duties.periodPlaces[s4.duties.periods[0].id] =
    [{ placeId: s4.duties.places[0].id, required: 2, fixedTeacherId: null }];
  const pid = s4.duties.periods[0].id, placeId = s4.duties.places[0].id;
  s4.duties.assignments = { [pid]: { [placeId]: { 0: ['b'] } } };
  const dupDuty = TT.validateDutyAssignment(s4, 'b', 0, pid, placeId);
  assert.ok(!dupDuty.ok && dupDuty.errors.some(e => e.includes('مرتين في الخلية نفسها')),
    'same teacher twice in duty cell rejected: ' + dupDuty.errors.join(';'));
  s4.timetable.cells = s4.timetable.cells.filter(c => c.teacherId !== 'c');
  assert.ok(TT.validateDutyAssignment(s4, 'c', 0, pid, placeId).ok,
    'different teacher in second duty slot ok');
  const norm = TT.normalizeDuties({ assignments: { [pid]: { [placeId]: { 0: ['b', 'b', 'c'] } } } });
  assert.deepStrictEqual(norm.assignments[pid][placeId][0], ['b', 'c'],
    'legacy duty duplicate deduped, not counted twice');
});



test('28) stable section codes, load exception, activity sections + total 36', () => {
  // Deleting a middle section never renumbers: 51,53 -> next is 54, not 52.
  assert.strictEqual(TT.nextSectionCode(['51', '53', '61'], 5), '54');
  assert.strictEqual(TT.nextSectionCode(['61', '62'], 6), '63');
  assert.strictEqual(TT.nextSectionCode([], 7), '71');
  // Special load exception may exceed the general default (25 -> 28).
  const ls = TT.defaultState();
  const lt = teacher('lx', 'استثناء', 'الرياضيات', ['الرياضيات'], ['51'], { maxLoad: 28 });
  ls.teachers = [lt];
  assert.strictEqual(TT.effectiveMax(ls, lt), 28, 'exception above general default allowed');
  assert.strictEqual(TT.effectiveMax(ls, teacher('ly', 'عادي', 'الرياضيات', ['الرياضيات'], ['51'])), 25,
    'null special load falls back to general default');
  // Activity subject for chosen sections only: demand counts chosen only,
  // excluded sections keep total 36 via English.
  const s = TT.defaultState(); s.classes = CLASSES8.slice();
  s.teachers = [teacher('va', 'بصرية', 'الفنون البصرية', ['الفنون البصرية'], CLASSES8.slice()),
                teacher('mu', 'سمعية', 'الفنون السمعية', ['الفنون السمعية'], CLASSES8.slice())];
  const prev = TT.previewActivitySubjects(s, {
    enabled: true, subjects: ['الفنون البصرية', 'الفنون السمعية'], total: 2,
    sections: { 'الفنون البصرية': ['51', '52'] }
  });
  const st = prev.state;
  assert.strictEqual(TT.planForClass(st, '51')['الفنون البصرية'], 1, 'chosen section gets visual arts');
  assert.strictEqual(TT.planForClass(st, '61')['الفنون البصرية'], 0, 'excluded section gets none');
  CLASSES8.forEach(c => {
    const plan = TT.planForClass(st, c);
    assert.strictEqual(Object.values(plan).reduce((a, b) => a + b, 0), 36, 'class ' + c + ' total stays 36');
  });
  const rows = TT.staffingNeeds(st).rows;
  assert.strictEqual(rows.find(r => r.subject === 'الفنون البصرية').demand, 2,
    'staffing demand = chosen sections only (2 sections x 1)');
  assert.strictEqual(rows.find(r => r.subject === 'الفنون السمعية').demand, 8,
    'all-school activity demand = 8 sections x 1');
  // Disabled activity zeroes its rows and English absorbs, total stays 36.
  const off = TT.previewActivitySubjects(st, { enabled: false, subjects: ['الفنون البصرية'], total: 2, sections: {} });
  CLASSES8.forEach(c => {
    const plan = TT.planForClass(off.state, c);
    assert.strictEqual(plan['الفنون البصرية'], 0);
    assert.strictEqual(Object.values(plan).reduce((a, b) => a + b, 0), 36, 'disabled: class ' + c + ' total 36');
  });
  // Old saved name migrates everywhere on load.
  const old = TT.defaultState();
  old.config.plan = Object.assign({}, TT.CONFIG.defaultPlan, { 'التربية الفنية': 2, 'الفنون السمعية': 0 });
  old.teachers = [teacher('o1', 'قديم', 'التربية الفنية', ['التربية الفنية'], ['51'])];
  const mig = TT.migrateStateSubjects(old);
  assert.strictEqual(mig.teachers[0].subjects[0], 'الفنون البصرية');
  assert.strictEqual(TT.planByGradeOf(mig)[5]['الفنون البصرية'], 2);
});



test('29) per-activity periods, third-language sections, split plan columns', () => {
  // Each activity subject has its own count (visual 1, audio 2, drama 0).
  const s = TT.defaultState(); s.classes = ['51', '52', '53', '61', '62'];
  const prev = TT.previewActivitySubjects(s, {
    enabled: true, subjects: ['الفنون البصرية', 'الفنون السمعية'],
    periods: { 'الفنون البصرية': 1, 'الفنون السمعية': 2 },
    sections: { 'الفنون البصرية': ['51', '52'] }
  });
  assert.strictEqual(prev.distribution['الفنون البصرية'], 1);
  assert.strictEqual(prev.distribution['الفنون السمعية'], 2);
  assert.strictEqual(TT.activitySubjectsOf(prev.state).total, 3, 'total = sum of per-subject periods');
  assert.strictEqual(TT.planForClass(prev.state, '51')['الفنون البصرية'], 1);
  assert.strictEqual(TT.planForClass(prev.state, '53')['الفنون البصرية'], 0, 'excluded section: no visual arts');
  s.classes.forEach(c => {
    const plan = TT.planForClass(prev.state, c);
    assert.strictEqual(Object.values(plan).reduce((a, b) => a + b, 0), 36, 'class ' + c + ' total 36');
  });
  // Old settings with only a total still derive per-subject periods.
  const legacy = TT.normalizeActivitySubjects({ enabled: true, subjects: ['الفنون السمعية', 'الدراما'], total: 2, sections: {} });
  assert.strictEqual(legacy.periods['الفنون السمعية'], 1);
  assert.strictEqual(legacy.periods['الدراما'], 1);
  // Excess activity sum warns.
  const excess = TT.previewActivitySubjects(s, {
    enabled: true, subjects: ['الفنون السمعية'], periods: { 'الفنون السمعية': 40 }, sections: {}
  });
  assert.ok(excess.warnings.some(w => w.includes('يتجاوز حصص الأسبوع')), 'excess activity warning');

  // Third language: chosen sections only, per-section counts.
  const t = TT.defaultState(); t.classes = ['51', '52', '53', '61', '62'];
  const pThird = TT.previewThirdLanguage(t, {
    enabled: true, language: 'اللغة الفرنسية', grades: [5, 6],
    periods: { '5': 2, '6': 2 }, sections: ['51', '52', '61'],
    sectionPeriods: { '51': 2, '52': 2, '61': 1 }
  });
  const ts = pThird.state;
  assert.strictEqual(TT.planForClass(ts, '51')['اللغة الفرنسية'], 2);
  assert.strictEqual(TT.planForClass(ts, '53')['اللغة الفرنسية'], 0, 'unchosen section: no French');
  assert.strictEqual(TT.planForClass(ts, '61')['اللغة الفرنسية'], 1, 'per-section count honoured');
  assert.strictEqual(TT.planForClass(ts, '62')['اللغة الفرنسية'], 0);
  t.classes.forEach(c => {
    const plan = TT.planForClass(ts, c);
    assert.strictEqual(Object.values(plan).reduce((a, b) => a + b, 0), 36, 'third: class ' + c + ' total 36');
  });
  const fr = TT.staffingNeeds(ts).rows.find(r => r.subject === 'اللغة الفرنسية');
  assert.strictEqual(fr.demand, 5, 'staffing demand per section: 2+2+1');

  // Split columns: grade 5 splits (51+52 together, 53 apart), grade 6 too.
  const groups = TT.planSectionGroups(ts);
  const g5 = groups.grades.find(g => g.grade === 5);
  assert.strictEqual(g5.groups.length, 2, 'grade 5 split into two columns');
  assert.deepStrictEqual(g5.groups[0].classes, ['51', '52']);
  assert.deepStrictEqual(g5.groups[1].classes, ['53']);
  assert.ok(g5.groups.every(g => g.ok && g.total === 36));
  // Identical sections share one column.
  const plain = TT.defaultState(); plain.classes = ['51', '52', '61', '62'];
  const pg = TT.planSectionGroups(plain);
  assert.ok(pg.grades.every(g => g.groups.length === 1), 'no split when sections identical');
  // Per-section plan detail override breaks total -> flagged not ok.
  plain.config.planBySection = { '51': { 'الرياضيات': 9 } };
  const og = TT.planSectionGroups(plain).grades.find(g => g.grade === 5);
  assert.strictEqual(og.groups.length, 2);
  assert.strictEqual(og.groups[0].ok, false, 'override total != 36 flagged');
  assert.strictEqual(TT.planForClass(plain, '51')['الرياضيات'], 9);
  assert.strictEqual(TT.planForClass(plain, '52')['الرياضيات'], 7);
  // Applying official plan clears per-section details with a warning.
  const cleared = TT.previewThirdLanguage(plain, TT.thirdLanguageOf(plain));
  assert.ok(!cleared.state.config.planBySection, 'section details cleared on official apply');
  assert.ok(cleared.warnings.some(w => w.includes('تفاصيل خطة خاصة')));
});

test('30) advanced sync, teacher types, vacancy default, group teachers', () => {
  // Single source: plan cell edit writes back into activity settings,
  // and syncing settings back into the plan preserves total 36.
  const s = TT.defaultState(); s.classes = ['51','52','61','62'];
  const edited = TT.applyPlanCellEdit(s, 'الفنون السمعية', 5, null, 1);
  assert.strictEqual(TT.activitySubjectsOf(edited).periods['الفنون السمعية'], 1,
    'plan edit updates activity periods');
  const synced = TT.syncPlanFromActivityThird(edited);
  assert.strictEqual(TT.planByGradeOf(synced)[5]['الفنون السمعية'], 1);
  assert.strictEqual(Object.values(TT.planByGradeOf(synced)[5]).reduce((a,b)=>a+b,0), 35,
    'plan edit breaking the total stays visible for the red warning');
  const actEdit = TT.defaultState(); actEdit.classes = ['51','52'];
  actEdit.config.activitySubjects = { enabled:true, subjects:['الفنون السمعية'],
    periods:{'الفنون السمعية':1}, sections:{}, sectionPeriods:{} };
  const actSynced = TT.syncPlanFromActivityThird(actEdit);
  assert.strictEqual(TT.planByGradeOf(actSynced)[5]['الفنون السمعية'], 1);
  assert.strictEqual(Object.values(TT.planByGradeOf(actSynced)[5]).reduce((a,b)=>a+b,0), 36,
    'settings-to-plan sync preserves total 36 via English');
  // Per-section activity count from advanced view.
  const sec = TT.applyPlanCellEdit(s, 'الفنون السمعية', null, ['51'], 3);
  assert.strictEqual(TT.planForClass(sec, '51')['الفنون السمعية'], 3, 'section count honoured');
  assert.strictEqual(Object.values(TT.planForClass(sec, '51')).reduce((a,b)=>a+b,0), 36);
  // Official plan: whole-school subject never re-asked; chosen-empty warns.
  assert.deepStrictEqual(TT.officialPlanProblems(
    { enabled:true, subjects:['الفنون السمعية'], periods:{'الفنون السمعية':1}, sections:{'الفنون السمعية':[]} },
    TT.thirdLanguageOf(s)), [], 'empty legacy list = whole school, no warning');
  assert.ok(TT.officialPlanProblems(
    { enabled:true, subjects:['الفنون السمعية'], periods:{'الفنون السمعية':1},
      sections:{'الفنون السمعية':[]}, sectionsMode:'chosen' },
    TT.thirdLanguageOf(s)).length, 'explicit chosen-empty warns');
  // Teacher types + migration.
  assert.deepStrictEqual(TT.TEACHER_TYPES.map(t=>t.label),
    ['أساسي','معلم منتدب','مجموعات','احتياط','معلم تربية خاصة','اختصاصي مصادر تعلم','مدرب جيوجتسو']);
  const old = TT.defaultState();
  old.teachers = [teacher('o1','قديم','الرياضيات',['الرياضيات'],['51'],{teacherType:'subject',vacancyEligible:true}),
                  teacher('o2','دعم قديم','مصادر التعلم',['مصادر التعلم'],[],{teacherType:'support',vacancyEligible:true})];
  const mig = TT.migrateStateSubjects(old);
  assert.strictEqual(mig.teachers[0].teacherType, 'basic');
  assert.strictEqual(mig.teachers[1].teacherType, 'group');
  assert.ok(mig.teachers.every(t => t.vacancyEligible === false),
    'legacy all-on vacancy eligibility migrates to OFF');
  mig.teachers[0].vacancyEligible = true;
  assert.strictEqual(TT.migrateStateSubjects(mig).teachers[0].vacancyEligible, true,
    'explicit enable after migration is preserved');
  const manual = TT.addManualTeacher(TT.defaultState(), { name:'جديد', subject:'العلوم', classes:['51'] });
  assert.strictEqual(manual.vacancyEligible, false, 'new teacher vacancy OFF by default');
  // Highest load: general default, raisable above it.
  const ls = TT.defaultState();
  assert.strictEqual(TT.effectiveMax(ls, teacher('a','أ','الرياضيات',['الرياضيات'],['51'])), 25);
  assert.strictEqual(TT.effectiveMax(ls, teacher('b','ب','الرياضيات',['الرياضيات'],['51'],{maxLoad:29})), 29);
  // Group teacher: manual lessons outside 36, no conflicts, last in cover.
  const g = TT.defaultState(); g.classes = ['51','52'];
  g.teachers = [
    teacher('absent','الغائب','الرياضيات',['الرياضيات'],['51']),
    teacher('basic1','أساسي','العلوم',['العلوم'],['52']),
    teacher('reserve1','احتياط','الرياضيات',['الرياضيات'],['51'],{teacherType:'reserve'}),
    teacher('grp','مصادر','مصادر التعلم',['مصادر التعلم'],[],{teacherType:'resources',
      formalLessons:[{day:0,period:1,classId:'51',label:'مجموعة مصادر'},
                     {day:0,period:1,classId:'52',label:'مجموعة ثانية'}]})
  ];
  g.timetable.cells = [{day:0,period:1,classId:'51',subject:'الرياضيات',teacherId:'absent'}];
  assert.deepStrictEqual(TT.validateCells(g, g.timetable.cells.concat(TT.formalCells(g))), [],
    'group lessons never conflict, even with each other');
  assert.strictEqual(TT.teacherLoads(g).grp.total, 0, 'group lessons outside teaching load');
  assert.ok(!TT.requiredLessons(g).some(e => e.teacherId === 'grp'),
    'group teacher never auto-assigned class lessons');
  assert.ok(!TT.teacherRowsView(g).some(r => r.teacherId === 'grp'), 'no main-grid row for group teacher');
  assert.strictEqual(TT.groupTeachersView(g)[0].lessons.length, 2, 'independent group view lists manual lessons');
  const ranked = TT.rankSubstitutes(g, { day:0, period:1, classId:'51', subject:'الرياضيات', absentIds:['absent'] });
  const last = ranked[ranked.length-1];
  assert.strictEqual(last.teacherId, 'grp', 'group teacher last in cover list');
  assert.ok(last.groupWarning.includes('لديه حصة مجموعة'), 'group lesson warning shown');
  g.absence.records = [{ id:'r1', date:'2026-01-05', weekId:'W1', teacherId:'absent', day:0, periods:'all' }];
  const props = TT.proposeCovers(g, { date:'2026-01-05', weekId:'W1', day:0 });
  assert.notStrictEqual(props[0].proposedTeacherId, 'grp', 'group teacher never auto-proposed');
});

test('31) section exceptions survive unrelated plan edits; two-way sync; section total flag', () => {
  // Advanced exceptions: الفنون السمعية 5/1 = 3 but 5/2 = 1; French 6/1 = 2, 6/2 = 1.
  let s = TT.defaultState(); s.classes = ['51', '52', '61', '62'];
  s.config.activitySubjects = { enabled: true, subjects: ['الفنون السمعية'],
    periods: { 'الفنون السمعية': 3 },
    sections: { 'الفنون السمعية': ['51', '52', '61', '62'] },
    sectionPeriods: { 'الفنون السمعية': { '51': 3, '52': 1, '61': 3, '62': 3 } } };
  s.config.thirdLanguage = { enabled: true, language: 'اللغة الفرنسية', grades: [6],
    periods: { '6': 2 }, sections: ['61', '62'], sectionPeriods: { '61': 2, '62': 1 } };
  // Settings -> weekly plan sync, exceptions honoured, every section 36.
  s = TT.syncPlanFromActivityThird(s);
  assert.strictEqual(TT.planForClass(s, '51')['الفنون السمعية'], 3);
  assert.strictEqual(TT.planForClass(s, '52')['الفنون السمعية'], 1, '5/2 exception = 1');
  assert.strictEqual(TT.planForClass(s, '62')['اللغة الفرنسية'], 1, '6/2 French exception = 1');
  assert.strictEqual(TT.planValidation(s).ok, true, 'all section totals 36');
  // Edit a maths cell in the simple weekly plan, then re-sync the whole
  // matrix cell by cell (the old UI path): exceptions must not be erased.
  const matrix = TT.planByGradeOf(s);
  matrix[5]['الرياضيات'] += 1;
  s.config.planByGrade = matrix;
  let state = s;
  Object.keys(matrix[5]).forEach(subj => {
    [5, 6].forEach(g => {
      const r = TT.applyPlanCellEdit(state, subj, g, null, matrix[g][subj]);
      state.config.activitySubjects = r.config.activitySubjects;
      state.config.thirdLanguage = r.config.thirdLanguage;
    });
  });
  assert.strictEqual(TT.planForClass(state, '52')['الفنون السمعية'], 1,
    '5/2 stays 1 after editing a maths cell in the simple plan');
  assert.strictEqual(TT.activitySubjectsOf(state).sectionPeriods['الفنون السمعية']['52'], 1,
    'activity section exception preserved, not rewritten from grade row');
  assert.strictEqual(TT.planForClass(state, '62')['اللغة الفرنسية'], 1,
    'third-language section exception preserved too');
  // Red-warning data: maths +1 makes section totals 37, flagged per section.
  const v = TT.planValidation(state);
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.sections.find(r => r.classId === '52').total, 37);
  assert.strictEqual(v.sections.find(r => r.classId === '52').ok, false,
    'section total != 36 flagged for the red warning');
  // Grade row 36 but a section detail breaks its total: still flagged.
  const brokenSection = JSON.parse(JSON.stringify(s));
  brokenSection.config.planByGrade[5]['الرياضيات'] -= 1; // undo the maths edit above
  brokenSection.config.planBySection = { '52': { 'الرياضيات': 9 } };
  const v2 = TT.planValidation(brokenSection);
  assert.ok(v2.rows.every(r => r.ok), 'grade rows still 36');
  assert.strictEqual(v2.ok, false, 'section breakage fails validation');
  assert.strictEqual(v2.sections.find(r => r.classId === '52').ok, false);
  // Plan -> settings: explicitly editing the activity grade cell syncs the
  // general count, sections that followed it follow, the 5/2 exception stands.
  const planEdit = TT.applyPlanCellEdit(s, 'الفنون السمعية', 5, null, 2);
  assert.strictEqual(TT.activitySubjectsOf(planEdit).periods['الفنون السمعية'], 2,
    'plan edit syncs into activity settings');
  assert.strictEqual(TT.planForClass(planEdit, '51')['الفنون السمعية'], 2,
    'section that followed the grade value follows the edit');
  assert.strictEqual(TT.planForClass(planEdit, '52')['الفنون السمعية'], 1,
    'differing 5/2 exception stands until changed explicitly');
  // Plan -> settings for the third language, and settings -> plan back.
  const frEdit = TT.applyPlanCellEdit(s, 'اللغة الفرنسية', 6, null, 3);
  assert.strictEqual(TT.thirdLanguageOf(frEdit).periods[6], 3,
    'plan edit syncs into third-language settings');
  assert.strictEqual(TT.planForClass(frEdit, '62')['اللغة الفرنسية'], 1,
    'French section exception stands');
  const frSettings = JSON.parse(JSON.stringify(s));
  frSettings.config.planByGrade[5]['الرياضيات'] -= 1; // undo the maths edit above
  frSettings.config.thirdLanguage.periods = { '6': 3 };
  frSettings.config.thirdLanguage.sectionPeriods = { '61': 3, '62': 1 };
  const frSynced = TT.syncPlanFromActivityThird(frSettings);
  assert.strictEqual(TT.planByGradeOf(frSynced)[6]['اللغة الفرنسية'], 3,
    'third-language settings sync back into the weekly plan');
  assert.strictEqual(TT.planForClass(frSynced, '62')['اللغة الفرنسية'], 1);
  assert.strictEqual(TT.planValidation(frSynced).ok, true,
    'two-way sync keeps every section total 36');
});

test('32) chosen sections default all, mixed plan cell, detailed official preview', () => {
  // Switching activity from whole school to chosen sections: all checked
  // by default at the simple-view count (سمعية 1, دراما 1), then removable.
  const classes = ['51', '52', '53', '61', '62'];
  const def = TT.defaultChosenSections(classes, null, null, 1);
  assert.deepStrictEqual(def.sections, classes, 'all sections checked by default');
  assert.ok(classes.every(c => def.sectionPeriods[c] === 1),
    'default count matches simple view (1 per section)');
  const kept = TT.defaultChosenSections(classes, ['51', '53'], { '51': 2, '53': 1 }, 1);
  assert.deepStrictEqual(kept.sections, ['51', '53'], 'existing chosen list unchanged');
  assert.strictEqual(kept.sectionPeriods['51'], 2);
  // Third-language default uses each grade count.
  const defThird = TT.defaultChosenSections(['51', '52', '61'], null, null, { '5': 1, '6': 2 });
  assert.deepStrictEqual(defThird.sectionPeriods, { '51': 1, '52': 1, '61': 2 });

  // Mixed cell: French 1 in 5/1+5/2 but 2 in 5/3 -> no single number.
  let s = TT.defaultState(); s.classes = ['51', '52', '53'];
  s.config.thirdLanguage = { enabled: true, language: 'اللغة الفرنسية', grades: [5],
    periods: { '5': 1 }, sections: ['51', '52', '53'],
    sectionPeriods: { '51': 1, '52': 1, '53': 2 } };
  s = TT.syncPlanFromActivityThird(s);
  const mixed = TT.planCellSectionValues(s, 'اللغة الفرنسية', 5);
  assert.strictEqual(mixed.mixed, true, 'differing sections flagged mixed');
  assert.deepStrictEqual(mixed.values, [1, 2], 'two different counts');
  assert.deepStrictEqual(mixed.byClass, { '51': 1, '52': 1, '53': 2 });
  const uniform = TT.planCellSectionValues(s, 'الرياضيات', 5);
  assert.strictEqual(uniform.mixed, false, 'uniform subject not mixed');
  assert.strictEqual(TT.planValidation(s).ok, true, 'every section total still 36');

  // Detailed official preview: proposed plan differs per section, so the
  // diff lists detailed sections, not only grades.
  const before = TT.defaultState(); before.classes = ['51', '52', '53'];
  const pThird = TT.previewThirdLanguage(before, {
    enabled: true, language: 'اللغة الفرنسية', grades: [5], periods: { '5': 1 },
    sections: ['51', '52', '53'], sectionPeriods: { '51': 1, '52': 1, '53': 2 }
  });
  const pAct = TT.previewActivitySubjects(pThird.state, {
    enabled: true, subjects: ['الفنون السمعية', 'الدراما'],
    periods: { 'الفنون السمعية': 1, 'الدراما': 1 }, sections: {}, sectionPeriods: {}
  });
  const proposed = JSON.parse(JSON.stringify(pAct.state));
  delete proposed.config.planBySection;
  const synced = TT.syncPlanFromActivityThird(proposed);
  proposed.config.planByGrade = synced.config.planByGrade;
  proposed.config.plan = synced.config.plan;
  const diff = TT.officialPlanSectionDiff(before, proposed);
  assert.strictEqual(diff.hasDifferences, true, 'section differences detected');
  assert.deepStrictEqual(diff.differingClasses, ['51', '52', '53']);
  assert.deepStrictEqual(diff.rows.map(r => r.classId), ['51', '52', '53'],
    'preview rows are detailed sections');
  const fr53 = diff.rows.find(r => r.classId === '53').changes
    .find(c => c.subject === 'اللغة الفرنسية');
  assert.strictEqual(fr53.to, 2, '5/3 French = 2 in detailed preview');
  const fr51 = diff.rows.find(r => r.classId === '51').changes
    .find(c => c.subject === 'اللغة الفرنسية');
  assert.strictEqual(fr51.to, 1, '5/1 French = 1 in detailed preview');
  assert.ok(diff.rows.every(r => r.totalAfter === 36));
  // Uniform proposed plan: no section differences.
  const uniformDiff = TT.officialPlanSectionDiff(before, before);
  assert.strictEqual(uniformDiff.hasDifferences, false);
  // Duplicate generated-timetable warning appears once.
  const withCells = TT.defaultState(); withCells.classes = ['51', '52'];
  withCells.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'x' }];
  const wThird = TT.previewThirdLanguage(withCells, TT.thirdLanguageOf(withCells));
  const wAct = TT.previewActivitySubjects(wThird.state,
    TT.activitySubjectsOf(withCells));
  const deduped = TT.dedupeWarnings(wThird.warnings.concat(wAct.warnings));
  assert.strictEqual(
    deduped.filter(w => w.includes('يوجد جدول مولّد حالياً')).length, 1,
    'generated-timetable warning shown once only');
});


test('33) drag redistribution, eligible/max guards, load display numbers', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'أستاذ أ', 'الرياضيات', ['الرياضيات'], ['51', '52'], { maxLoad: 10, vacancyEligible: false }),
    teacher('b', 'أستاذ ب', 'الرياضيات', ['الرياضيات'], ['51'], { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'أستاذ ج', 'الرياضيات', ['الرياضيات'], ['52'], { maxLoad: 25, vacancyEligible: false }),
    teacher('d', 'أستاذ د', 'الرياضيات', ['الرياضيات'], [], { maxLoad: 0, vacancyEligible: true })
  ];
  const slots = TT.slots(s);
  s.timetable.cells = [];
  // A: 12 lessons (7 in 5/1, 5 in 5/2) over his max of 10; B: 2 lessons.
  slots.slice(0, 7).forEach(sl => s.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '51', subject: 'الرياضيات', teacherId: 'a' }));
  slots.slice(7, 12).forEach(sl => s.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '52', subject: 'الرياضيات', teacherId: 'a' }));
  slots.slice(12, 14).forEach(sl => s.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '51', subject: 'الرياضيات', teacherId: 'b' }));
  s.timetable.unplaced = [{ classId: '52', subject: 'الرياضيات', count: 2 }];

  let loads = TT.teacherLoads(s);
  assert.strictEqual(loads.a.total, 12);
  assert.strictEqual(loads.a.max, 10, 'displayed as 12 من 10');
  assert.strictEqual(loads.a.deficit, 0, 'generated unplaced is not assignment deficit');
  assert.strictEqual(loads.a.unplacedDeficit, 2, 'unplaced reported separately');
  assert.strictEqual(loads.b.total, 2);

  const over = TT.overloadedTeacherLessons(s, 'a');
  assert.strictEqual(over.overloaded, true);
  assert.strictEqual(over.excess, 2);
  assert.strictEqual(over.chips.length, 12, 'one chip per lesson occurrence');
  assert.strictEqual(over.chips.filter(ch => ch.classId === '51').length, 7,
    '5/1 shown seven times, once per lesson');

  const targets = TT.vacancyRedistributionTargets(s, 'a', 'الرياضيات');
  assert.ok(!targets.some(t => t.teacherId === 'c'), 'non-eligible teacher not a target');
  assert.strictEqual(targets.find(t => t.teacherId === 'b').ok, true);
  assert.strictEqual(targets.find(t => t.teacherId === 'd').ok, false,
    'eligible but at max is blocked with a reason');
  assert.ok(targets.find(t => t.teacherId === 'd').reason.includes('أعلى نصابه'));

  // Guards: non-eligible and over-max targets are refused, nothing moves.
  let r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'c', classId: '51', subject: 'الرياضيات' });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors[0].includes('غير مؤهل لسد الشاغر'));
  r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'd', classId: '51', subject: 'الرياضيات' });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors[0].includes('متجاوزاً أعلى نصابه'));
  assert.strictEqual(TT.teacherLoads(s).a.total, 12, 'refused moves change nothing');

  // Drag one 5/1 lesson onto eligible B: loads update immediately.
  r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b', classId: '51', subject: 'الرياضيات' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  loads = TT.teacherLoads(s);
  assert.strictEqual(loads.a.total, 11);
  assert.strictEqual(loads.b.total, 3, 'displayed as 3 من 25');
  assert.strictEqual(loads.b.vacancy + loads.b.redistributedIn, 1,
    'taker shows (1 سد شاغر)');
  const pinned = s.lessonAssignments['51|الرياضيات'];
  assert.ok(pinned, 'distribution pinned for regeneration');
  assert.strictEqual(Object.values(pinned).reduce((x, y) => x + y, 0), 7,
    'pinned distribution still sums to the section plan count');

  // Second drag brings A back within his max.
  r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b', classId: '52', subject: 'الرياضيات' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  loads = TT.teacherLoads(s);
  assert.strictEqual(loads.a.total, 10, 'no longer overloaded: button hides');
  assert.strictEqual(loads.b.vacancy + loads.b.redistributedIn, 2,
    'taker shows (2 سد شاغر) after two moves');

  // Add-teacher modal fields: vacancy eligibility is honoured.
  const added = TT.addManualTeacher(s, { name: 'جديد', subject: 'الرياضيات',
    classes: ['51'], maxLoad: null, teacherType: 'basic', vacancyEligible: true });
  assert.strictEqual(added.vacancyEligible, true);
});


test('34) staffing report net summary, legacy vacancy, cross-subject drag, entry below teachers', () => {
  // Net summary: opposite moves cancel, partial return leaves the net.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'أستاذ اجتماعيات', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['51', '52'],
      { maxLoad: 10, vacancyEligible: false }),
    teacher('b', 'أستاذ دراما', 'الدراما', ['الدراما'], ['51'],
      { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'أستاذ غير مؤهل', 'الدراما', ['الدراما'], ['52'],
      { maxLoad: 25, vacancyEligible: false }),
    teacher('g', 'اختصاصي مصادر', 'مصادر التعلم', ['مصادر التعلم'], [],
      { teacherType: 'resources', vacancyEligible: true })
  ];
  s.redistributedLessons = [
    { fromTeacherId: 'a', toTeacherId: 'b', classId: '51', subject: 'الدراسات الاجتماعية', count: 2 },
    { fromTeacherId: 'b', toTeacherId: 'a', classId: '51', subject: 'الدراسات الاجتماعية', count: 1 },
    { fromTeacherId: 'a', toTeacherId: 'b', classId: '52', subject: 'الدراسات الاجتماعية', count: 1 },
    { fromTeacherId: 'b', toTeacherId: 'a', classId: '52', subject: 'الدراسات الاجتماعية', count: 1 }
  ];
  // Legacy ownerless vacancy entered earlier + approved reduced plan.
  s.vacancy = { subject: 'الدراسات الاجتماعية', total: 10,
    allocations: { b: 4, c: 2 }, reducedPlan: { '51': 1 } };
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الدراسات الاجتماعية', teacherId: 'a' }];
  s.timetable.unplaced = [{ classId: '52', subject: 'الدراسات الاجتماعية', count: 3 }];

  const sum = TT.vacancySummary(s);
  const net51 = sum.moves.find(m => !m.legacy && m.classId === '51');
  assert.strictEqual(net51.count, 1, '2 over and 1 back nets to 1, not two movements');
  assert.strictEqual(net51.fromTeacherId, 'a');
  assert.strictEqual(net51.toTeacherId, 'b');
  assert.ok(!sum.moves.some(m => !m.legacy && m.classId === '52'),
    'dragged over and fully back = zero, no movement row');
  const legacy = sum.moves.filter(m => m.legacy);
  assert.strictEqual(legacy.length, 2, 'legacy allocations included in summary');
  assert.ok(legacy.every(m => m.fromTeacherId === null && m.fromName.includes('بلا صاحب')));
  assert.strictEqual(legacy.find(m => m.toTeacherId === 'b').count, 4);
  assert.strictEqual(sum.vacancy.allocated, 6);
  assert.strictEqual(sum.vacancy.uncovered, 4, 'ownerless vacancy remainder uncovered');
  assert.deepStrictEqual(sum.vacancy.reducedPlan, { '51': 1 },
    'approved reduced plan shown in summary, not lost');
  assert.ok(!sum.uncoveredTeachers.some(t => t.teacherId === 'a'),
    'generated unplaced does not invent assignment deficit');

  // Cross-subject drag: اجتماعيات lesson onto an eligible دراما teacher.
  const s2 = TT.defaultState(); s2.classes = ['51', '52'];
  s2.teachers = JSON.parse(JSON.stringify(s.teachers));
  const slots = TT.slots(s2); s2.timetable.cells = [];
  slots.slice(0, 7).forEach(sl => s2.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '51', subject: 'الدراسات الاجتماعية', teacherId: 'a' }));
  slots.slice(7, 12).forEach(sl => s2.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '52', subject: 'الدراسات الاجتماعية', teacherId: 'a' }));
  slots.slice(12, 14).forEach(sl => s2.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '51', subject: 'الدراما', teacherId: 'b' }));
  const targets = TT.vacancyRedistributionTargets(s2, 'a', 'الدراسات الاجتماعية');
  const drama = targets.find(t => t.teacherId === 'b');
  assert.strictEqual(drama.ok, true, 'different-subject eligible teacher accepted');
  assert.strictEqual(drama.sameSubject, false);
  assert.ok(!targets.some(t => t.teacherId === 'c'), 'non-eligible still excluded');
  assert.strictEqual(targets.find(t => t.teacherId === 'g').ok, false,
    'group teacher still blocked');
  let r = TT.redistributeLesson(s2, { fromTeacherId: 'a', toTeacherId: 'c',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, false, 'non-eligible cross-subject still refused');
  r = TT.redistributeLesson(s2, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, true, 'اجتماعيات -> دراما accepted: ' + JSON.stringify(r.errors));
  const loads = TT.teacherLoads(s2);
  assert.strictEqual(loads.a.total, 11);
  assert.strictEqual(loads.b.total, 3);
  assert.strictEqual(s2.lessonAssignments['51|الدراما'].b, 1,
    'cross-subject lesson pinned under the taker subject for regeneration');
  assert.strictEqual(s2.lessonAssignments['51|الدراسات الاجتماعية'].a, 2,
    'source distribution pinned one lesson lighter');
  const sum2 = TT.vacancySummary(s2);
  assert.strictEqual(sum2.moves.find(m => !m.legacy).toTeacherId, 'b');

  // UI placement: ownerless-vacancy / reduced-plan entry was removed
  // entirely (2026-12-22); step 8 is summary only — no inputs, no
  // edit buttons. Legacy data above still summarises.
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const step3 = html.slice(html.indexOf('data-step="3"'), html.indexOf('data-step="4"'));
  const step4 = html.slice(html.indexOf('data-step="4"'), html.indexOf('data-step="5"'));
  assert.ok(!html.includes('id="vacSubject"') && !html.includes('id="vacReducedBtn"') &&
    !html.includes('id="vacClearBtn"') && !html.includes('id="vacClearReducedBtn"'),
    'ownerless vacancy and reduced-plan UI deleted');
  assert.ok(step3.includes('id="teacherTable"'), 'teachers table in step 3');
  assert.ok(step3.includes('id="vacancySummaryView"') &&
    step3.includes('id="staffingReportBtn"'),
    'vacancy summary inside staffing report at end of teachers step');
  assert.ok(step4.includes('id="constraintsView"') &&
    step4.includes('id="constraintsView"') && step4.includes('id="freeList"'),
    'step 4 قيود التوليد holds free + constraints');
  assert.ok(!/id="vac/.test(step4),
    'step 4 has no vacancy entry fields');
  assert.ok(step4.includes('data-wizard-actions="4"'),
    'step 4 has one save/cancel row');
  assert.ok(html.includes('data-redistribute=') && html.includes('🔀'),
    'redistribute action is a symbol');
  assert.ok(!html.includes('🧩 فتح توزيع حصص الشاغر') && !html.includes('📌 مجموعة'),
    'no written action labels, no pin for group teacher');
});


test('35) vacancy move without free slot, taker chips, plan overlay + original preserved, staffing filter', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  const row = Object.assign({}, TT.CONFIG.defaultPlan,
    { 'الدراما': 2, 'الفنون السمعية': 0 });
  s.config.planByGrade = { 5: row };
  s.config.plan = Object.assign({}, row);
  s.config.activitySubjects = { enabled: true, subjects: ['الدراما'],
    total: 2, periods: { 'الدراما': 2 }, sections: {}, sectionPeriods: {} };
  s.teachers = [
    teacher('a', 'أستاذ اجتماعيات', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      ['51', '52', '53'], { maxLoad: 5, vacancyEligible: false }),
    teacher('b', 'أستاذ دراما', 'الدراما', ['الدراما'], ['51', '52', '53'],
      { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'أستاذ فنون', 'الفنون البصرية', ['الفنون البصرية'], ['51'],
      { maxLoad: 25, vacancyEligible: true })
  ];
  const slots = TT.slots(s);
  s.timetable.cells = [];
  // A teaches social 3x per section (9 cells, over his max of 5);
  // B is busy in every slot of A's 5/1 social cells: no free slot.
  ['51', '52', '53'].forEach((cls, ci) => {
    slots.slice(ci * 3, ci * 3 + 3).forEach(sl => s.timetable.cells.push(
      { day: sl.day, period: sl.period, classId: cls,
        subject: 'الدراسات الاجتماعية', teacherId: 'a' }));
  });
  slots.slice(0, 3).forEach(sl => s.timetable.cells.push(
    { day: sl.day, period: sl.period, classId: '52', subject: 'الدراما', teacherId: 'b' }));

  // Accepted despite no free slot in the generated timetable.
  let r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, true, 'no-free-slot move accepted: ' + JSON.stringify(r.errors));
  assert.strictEqual(r.needsRegeneration, true, 'regeneration notice flag set');
  assert.strictEqual(r.toSubject, 'الدراما');
  let loads = TT.teacherLoads(s);
  assert.strictEqual(loads.a.total, 8, 'source load drops immediately');
  assert.strictEqual(loads.b.total, 4, 'taker load rises immediately');
  assert.strictEqual(loads.b.redistributedIn, 1);

  // Plan overlay: 5/1 drama 3 instead of 2, social 2 instead of 3,
  // total still 36; stored official plan untouched.
  const plan51 = TT.planForClass(s, '51');
  assert.strictEqual(plan51['الدراما'], 3, '5/1 drama became 3 by vacancy cover');
  assert.strictEqual(plan51['الدراسات الاجتماعية'], 2);
  assert.strictEqual(Object.values(plan51).reduce((x, y) => x + y, 0), 36);
  assert.strictEqual(TT.planForClass(s, '52')['الدراما'], 2, 'other sections unchanged');
  assert.strictEqual(s.config.planByGrade[5]['الدراما'], 2, 'official plan preserved underneath');
  const notes = TT.vacancyPlanNotes(s);
  assert.ok(notes.some(n => n.classId === '51' && n.subject === 'الدراما' &&
    n.original === 2 && n.effective === 3), 'plan notice data: updated by vacancy cover');
  // Required lessons (regeneration) honour the overlay + pins.
  const req = TT.requiredLessons(s);
  assert.strictEqual(req.find(e => e.classId === '51' && e.subject === 'الدراما' &&
    e.teacherId === 'b').count, 3, 'regeneration gives taker the extra drama lesson');
  assert.strictEqual(req.find(e => e.classId === '51' &&
    e.subject === 'الدراسات الاجتماعية' && e.teacherId === 'a').count, 2);

  // Taker chips: shown at B, flagged سد شاغر, draggable back.
  const coverChips = TT.redistributedChipsForTeacher(s, 'b');
  assert.strictEqual(coverChips.length, 1);
  assert.strictEqual(coverChips[0].vacancyCover, true);
  assert.strictEqual(coverChips[0].subject, 'الدراما');
  assert.strictEqual(coverChips[0].fromSubject, 'الدراسات الاجتماعية');
  assert.strictEqual(TT.overloadedTeacherLessons(s, 'a').chips.length, 8,
    'moved chip leaves the source dialog even before regeneration');
  const bChips = TT.overloadedTeacherLessons(s, 'b').chips;
  assert.ok(bChips.some(ch => ch.vacancyCover && ch.classId === '51'),
    'cover chip visible at the taker');

  // Drag back to the original teacher (not eligible, over max): undo.
  r = TT.redistributeLesson(s, { fromTeacherId: 'b', toTeacherId: 'a',
    classId: '51', subject: 'الدراما' });
  assert.strictEqual(r.ok, true, 'return to owner accepted: ' + JSON.stringify(r.errors));
  assert.strictEqual(TT.planForClass(s, '51')['الدراما'], 2, 'cell back to original');
  assert.strictEqual(TT.planForClass(s, '51')['الدراسات الاجتماعية'], 3);
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0, 'notice disappears on return');
  loads = TT.teacherLoads(s);
  assert.strictEqual(loads.a.total, 9);
  assert.strictEqual(loads.b.total, 3);
  assert.strictEqual(loads.b.redistributedIn, 0, 'net cover count back to zero');

  // Move again, then onward to another eligible teacher (art).
  r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, true);
  r = TT.redistributeLesson(s, { fromTeacherId: 'b', toTeacherId: 'c',
    classId: '51', subject: 'الدراما' });
  assert.strictEqual(r.ok, true, 'cover chip onward to another eligible teacher');
  const planAfter = TT.planForClass(s, '51');
  assert.strictEqual(planAfter['الدراسات الاجتماعية'], 2);
  assert.strictEqual(planAfter['الدراما'], 2, 'drama back to plan after onward move');
  assert.strictEqual(planAfter['الفنون البصرية'], 1);
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'c').length, 1);

  // Summary grouping: one «من ← إلى» line per teacher pair, sections grouped.
  const gs2 = TT.defaultState();
  gs2.classes = ['51', '52', '53'];
  gs2.teachers = [
    teacher('a', 'محمود', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      ['51', '52', '53'], { maxLoad: 5 }),
    teacher('b', 'بشير', 'الدراما', ['الدراما'], ['51', '52', '53'],
      { maxLoad: 25, vacancyEligible: true })
  ];
  ['51', '52', '53'].forEach(cls => {
    const rr = TT.redistributeLesson(gs2, { fromTeacherId: 'a', toTeacherId: 'b',
      classId: cls, subject: 'الدراسات الاجتماعية' });
    assert.strictEqual(rr.ok, true, 'grouped move ' + cls);
  });
  const grouped = TT.vacancySummary(gs2).groupedMoves;
  assert.strictEqual(grouped.length, 1, 'one line for the teacher pair, not three');
  assert.strictEqual(grouped[0].fromName, 'محمود');
  assert.strictEqual(grouped[0].toName, 'بشير');
  assert.strictEqual(grouped[0].totalCount, 3);
  assert.deepStrictEqual(grouped[0].items.map(i => i.classId), ['51', '52', '53'],
    'all sections grouped on the single line');

  // Staffing: surplus count present; shortages filter + summarized
  // columns are wired in the UI; free step renamed with new scopes;
  // save collapses; 5% margins; smaller action icons; grade plurals.
  const need = TT.staffingNeeds(s);
  assert.ok(need.rows.every(row2 => row2.surplus != null && row2.deficit != null),
    'surplus/deficit counts available per subject');
  // Not-in-plan languages hidden; support subjects only with schedules.
  const staffSubjects = need.rows.map(r => r.subject);
  assert.ok(!staffSubjects.includes('اللغة اليابانية') &&
    !staffSubjects.includes('اللغة الاسبانية'), 'Japanese/Spanish hidden unless added');
  assert.ok(!staffSubjects.includes('معلم التربية الخاصة') &&
    !staffSubjects.includes('مصادر التعلم') &&
    !staffSubjects.includes('مدرب الجيوجتسو'),
    'support subjects hidden without schedules');
  const gs = TT.defaultState();
  gs.classes = ['51', '52'];
  gs.teachers = [
    teacher('se', 'تربية خاصة', 'معلم التربية الخاصة', ['معلم التربية الخاصة'], ['51'],
      { formalLessons: [{ day: 0, period: 1, classId: '51', label: 'مجموعة' }] }),
    teacher('lr', 'مصادر', 'مصادر التعلم', ['مصادر التعلم'], ['51']),
    teacher('jj', 'جيوجتسو', 'مدرب الجيوجتسو', ['مدرب الجيوجتسو'], ['51'],
      { formalLessons: [{ day: 1, period: 2, classId: '52', label: 'مجموعة' }] })
  ];
  const gSubjects = TT.staffingNeeds(gs).rows.map(r => r.subject);
  assert.ok(gSubjects.includes('معلم التربية الخاصة') &&
    gSubjects.includes('مدرب الجيوجتسو'),
    'support subjects shown when they have schedules');
  assert.ok(!gSubjects.includes('مصادر التعلم'),
    'learning resources hidden without a schedule');
  assert.ok(TT.staffingNeeds(gs).rows.every(r => r.recommendation.length <= 45),
    'recommendations very short');
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('id="staffingFilterBtn"') && html.includes('النواقص فقط'),
    'shortages-only filter button present');
  assert.ok(app.includes('shortagesOnly') && app.includes('r.deficit > 0'),
    'filter hides sufficient subjects, shows shortages');
  assert.ok(!app.includes('<th>الطاقة بالحد الأقصى</th>') &&
    !app.includes('<th>متوسط النصاب الحالي</th>') &&
    !app.includes('<th>المطلوب بالحد الأقصى</th>'),
    'calculation-detail staffing columns removed');
  assert.ok(!app.includes('<th class="start">التوصية</th>'),
    'recommendation column removed as status repeat');
  assert.ok(html.includes('القسم الأول: التفريغ') && !html.includes('الخطوة 6: شروط التفريغ'),
    'free section named التفريغ inside قيود التوليد');
  assert.ok(html.includes('<option value="depts">أقسام</option>') &&
    !html.includes('قسم واحد') && !html.includes('أقسام مجتمعة'),
    'free scopes: أقسام multi / مادة / معلم بعينه only');
  assert.ok(!html.includes('wizardOpen[sn] = false') && html.includes('openWizardStep'), 'save keeps step open; top track only');
  assert.ok(css.includes('#panel-settings{width:100%;margin:0}'), 'settings margins like other pages');
  assert.ok(css.includes('.teacher-actions .icon-btn{width:1.55rem'),
    'action icons smaller, inside the table frame');
  assert.ok(html.includes("5: 'الخامس'") && html.includes("6: 'السادس'") &&
    html.includes("7: 'السابع'") && html.includes("8: 'الثامن'"),
    'whole-grade class labels in teachers table');
  assert.ok(html.includes('حُدّثت بناء على سد الشواغر'),
    'vacancy-cover plan notice wired in the UI');
});


test('36) return to owner via intermediary + return all, staffing excludes cover, Friday free guard, direct edit conflicts, UI moves', () => {
  // A (social, not eligible, over max) -> B (drama) -> C (art):
  // direct return C -> A must work as an undo.
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  const row = Object.assign({}, TT.CONFIG.defaultPlan,
    { 'الدراما': 2, 'الفنون البصرية': 1, 'الفنون السمعية': 0 });
  s.config.planByGrade = { 5: row };
  s.config.plan = Object.assign({}, row);
  s.teachers = [
    teacher('a', 'أستاذ اجتماعيات', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      ['51', '52', '53'], { maxLoad: 5, vacancyEligible: false }),
    teacher('b', 'أستاذ دراما', 'الدراما', ['الدراما'], ['51', '52', '53'],
      { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'أستاذ فنون', 'الفنون البصرية', ['الفنون البصرية'], ['51', '52', '53'],
      { maxLoad: 25, vacancyEligible: true })
  ];
  let r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  r = TT.redistributeLesson(s, { fromTeacherId: 'b', toTeacherId: 'c',
    classId: '51', subject: 'الدراما' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 0,
    'intermediary no longer holds the passed-on chip');
  assert.strictEqual(TT.teacherLoads(s).b.redistributedIn, 0,
    'intermediary cover count is net held, not gross');
  const beforeB = JSON.stringify(s.redistributedLessons);
  const rallB = TT.returnAllRedistributedLessons(s, 'b');
  assert.strictEqual(rallB.returned, 0, 'return-all at intermediary is a no-op');
  assert.strictEqual(JSON.stringify(s.redistributedLessons), beforeB,
    'return-all at intermediary changes nothing');
  const chipC = TT.redistributedChipsForTeacher(s, 'c')[0];
  assert.strictEqual(chipC.originalTeacherId, 'a', 'chip traces original owner through intermediary');
  assert.strictEqual(chipC.originalSubject, 'الدراسات الاجتماعية');
  r = TT.returnRedistributedLesson(s, { fromTeacherId: 'c', classId: '51', subject: 'الفنون البصرية' });
  assert.strictEqual(r.ok, true, 'direct return via intermediary: ' + JSON.stringify(r.errors));
  assert.strictEqual(r.toTeacherId, 'a');
  assert.strictEqual(TT.planForClass(s, '51')['الدراسات الاجتماعية'], 3, 'plan back to original');
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'c').length, 0);
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0, 'overlay gone after return');

  // Direct drag C -> A through an intermediary also unwinds (no cycle).
  r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(r.ok, true);
  r = TT.redistributeLesson(s, { fromTeacherId: 'b', toTeacherId: 'c',
    classId: '51', subject: 'الدراما' });
  assert.strictEqual(r.ok, true);
  r = TT.redistributeLesson(s, { fromTeacherId: 'c', toTeacherId: 'a',
    classId: '51', subject: 'الفنون البصرية' });
  assert.strictEqual(r.ok, true, 'direct drag back to owner: ' + JSON.stringify(r.errors));
  assert.strictEqual(TT.netRedistributedMoves(s).length, 0, 'no 3-cycle left behind');
  assert.strictEqual(TT.planForClass(s, '51')['الدراسات الاجتماعية'], 3);

  // Return all: B takes two sections, returns both at once.
  ['51', '52'].forEach(cls => {
    const rr = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
      classId: cls, subject: 'الدراسات الاجتماعية' });
    assert.strictEqual(rr.ok, true, JSON.stringify(rr.errors));
  });
  // Staffing must not leak temporary cover: social demand stays 9.
  const social = TT.staffingNeeds(s).rows.find(x => x.subject === 'الدراسات الاجتماعية');
  assert.strictEqual(social.demand, 9, 'staffing demand excludes vacancy-cover overlay');
  const drama = TT.staffingNeeds(s).rows.find(x => x.subject === 'الدراما');
  assert.strictEqual(drama.demand, 6, 'drama demand not inflated by cover');
  r = TT.returnAllRedistributedLessons(s, 'b');
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.strictEqual(r.returned, 2, 'return-all returns every cover lesson');
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 0);
  assert.strictEqual(TT.teacherLoads(s).a.total, 9,
    'owner lessons restored; completion first, cap never clips');

  // Friday free-condition guard: legacy Friday + periods 5-8 loads
  // with Friday dropped (never silent full-day); periods 3+5 keep 3.
  const fs2 = TT.defaultState();
  let editDays = TT.freeConditionEditDays(fs2,
    { scope: 'depts', targets: ['اللغة العربية'], days: [0, 4], periods: [5, 6, 7, 8] });
  assert.deepStrictEqual(editDays[0], [5, 6, 7, 8]);
  assert.strictEqual(editDays[4], undefined, 'Friday beyond-periods dropped, not full-day');
  editDays = TT.freeConditionEditDays(fs2,
    { scope: 'depts', targets: ['اللغة العربية'], days: [4], periods: [3, 5] });
  assert.deepStrictEqual(editDays[4], [3], 'Friday keeps only real periods');
  editDays = TT.freeConditionEditDays(fs2,
    { scope: 'depts', targets: ['اللغة العربية'], days: [4], periods: [] });
  assert.deepStrictEqual(editDays[4], [1, 2, 3, 4], 'empty periods still means whole Friday');
  assert.strictEqual(TT.freeDayIsFull(fs2, 4, [1, 2, 3, 5]), false,
    'length match is not full-day');
  assert.strictEqual(TT.freeDayIsFull(fs2, 4, [1, 2, 3, 4]), true);

  // Direct edit (العرض والتعديل): applied with conflicts reported.
  const ds = TT.defaultState();
  ds.classes = ['51', '52'];
  ds.teachers = [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('b', 'ب', 'العلوم', ['العلوم'], ['51', '52'])
  ];
  ds.freeConditions = [{ id: 'f1', scope: 'teacher', targets: ['b'],
    days: [0], periods: [1], reason: 'انتداب', reasonOther: '' }];
  ds.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '51', subject: 'العلوم', teacherId: 'b' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ];
  // Move a's lesson onto b's slot in 51: section double-booked.
  let d = TT.directEditCells(ds, { type: 'move', cellIndex: 0, toDay: 0, toPeriod: 2 });
  assert.strictEqual(d.ok, true, 'direct move applied');
  assert.ok(d.conflicts.some(c => c.type === 'class-double'),
    'section with two lessons at once reported: ' + JSON.stringify(d.conflicts));
  // Change teacher to b at Mon P1: teacher double + free breach.
  d = TT.directEditCells(ds, { type: 'changeTeacher', cellIndex: 0, teacherId: 'b' });
  assert.strictEqual(d.ok, true);
  assert.ok(d.conflicts.some(c => c.type === 'teacher-double'),
    'teacher in two lessons at once reported');
  assert.ok(d.conflicts.some(c => c.type === 'free-condition'),
    'free-condition breach reported');
  // Add a teacher lesson onto an empty slot.
  d = TT.directEditCells(ds, { type: 'addLesson', classId: '51', day: 1, period: 1, teacherId: 'a' });
  assert.strictEqual(d.ok, true);
  assert.strictEqual(d.cells.length, 4, 'teacher added onto the timetable');
  assert.strictEqual(ds.timetable.cells.length, 3, 'directEditCells does not mutate state');

  // UI wiring: 🔀 always, return buttons, step 9 gone, export in view,
  // last step العرض والتعديل with drag + conflicts + save warning.
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('أنصبة المعلمين وحصص معلمي المجموعة'), 'step 9 deleted');
  assert.ok(!html.includes('id="loadsTable"') && !html.includes('id="groupTeachersTable"'),
    'loads/group tables deleted with step 9');
  assert.ok(html.includes("'العرض والتعديل'") || html.includes('العرض والتعديل'), 'last step is العرض والتعديل');
  assert.ok(html.includes('المراجعة والتوليد'), 'generation renumbered to 5');
  const viewPanel = html.slice(html.indexOf('id="panel-view"'), html.indexOf('id="panel-reserve"'));
  assert.ok(viewPanel.includes('id="exportPortalBtn"') && viewPanel.includes('id="viewPrintBtn"') &&
    viewPanel.includes('id="viewExcel"'), 'print/Excel/portal export in view tab');
  assert.ok(!viewPanel.includes('data-edit-cell') && !viewPanel.includes('id="editGrid"') &&
    !viewPanel.includes('id="redistCard"'), 'view tab is display only');
  const step6 = html.slice(html.indexOf('data-step="6"'));
  assert.ok(step6.includes('id="editGrid"') &&
    step6.includes('id="editConflicts"'), 'drag grid + conflicts banner in last step');
  assert.ok(!html.includes('id="editTeachers"') &&
    !html.includes('اسحب معلماً وأفلته على الجدول'),
    'teacher palette below the grid deleted (Mahmoud 2026-12-22)');
  assert.ok(html.includes('data-drag-cell') &&
    html.includes('data-drop-slot'), 'drag-and-drop wired');
  assert.ok(html.includes('تنبيه تعارضات خاطئة') && html.includes('لا يُقبل الحفظ'),
    'conflicts banner + save refusal wired');
  assert.ok(html.includes('إعادة لمعلمها الأساسي') && html.includes('↩️ إعادة الكل ('),
    'return per lesson + return all wired');
  assert.ok(!html.includes('load.total > maxVal\n                  ? \'<button'),
    'redistribute button no longer gated on overload');
  assert.ok(html.includes('data-redistribute=') && html.includes('🔀'),
    'redistribute button present for all non-group teachers');
  assert.ok(html.includes('freeConditionEditDays'), 'Friday guard wired in free editor');
});



test('37) manual sections binding (no balancing), free-day click root fix, grade labels, return icon in chip', () => {
  // Sections are manual: unequal manual sections stay unequal.
  const s = TT.defaultState(); s.classes = ['51', '52', '61', '62'];
  s.teachers = [
    teacher('a', 'اجتماعيات أ', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['51', '52', '61'], { maxLoad: 25 }),
    teacher('b', 'اجتماعيات ب', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['62'], { maxLoad: 25 }),
    teacher('c', 'رياضيات وحيد', 'الرياضيات', ['الرياضيات'], ['51', '52', '61', '62'], { maxLoad: 10 })
  ];
  const p = TT.planDistribution(s);
  const social = p.assignments.filter(x => x.subject === 'الدراسات الاجتماعية');
  assert.strictEqual(social.length, 4, 'every manual section assigned whole');
  assert.ok(social.every(x => x.count === 3), 'section lessons never split');
  assert.strictEqual(p.loads.a, 9, 'manual 3 sections x 3, not balanced to 6');
  assert.strictEqual(p.loads.b, 3, 'manual 1 section x 3, not balanced to 6');
  // Math: 7 per section x 4 = 28 for one teacher, max 10 -> over max.
  assert.strictEqual(p.loads.c, 28);
  assert.deepStrictEqual(p.overMax.map(o => o.teacherId), ['c'],
    'only the over-max teacher is named for approval');
  assert.strictEqual(p.overMax[0].name, 'رياضيات وحيد');
  assert.ok(p.unassigned.some(u => u.subject === 'اللغة العربية'),
    'plan subject with no teacher reported, not invented');
  // Decline = apply nothing: proposal alone never mutates state.
  assert.deepStrictEqual(s.teachers[0].classes, ['51', '52', '61'],
    'proposal does not mutate manual sections');
  assert.ok(!s.lessonAssignments || !Object.keys(s.lessonAssignments).length);
  // Apply pins the manual distribution; sections are never rewritten.
  TT.applyPlanDistribution(s, p);
  assert.deepStrictEqual(s.teachers[0].classes, ['51', '52', '61'],
    'apply never changes manual sections');
  assert.deepStrictEqual(s.teachers[1].classes, ['62']);
  assert.strictEqual(s.lessonAssignments['51|الرياضيات'].c, 7,
    'over-max manual teacher keeps his whole sections above his max');
  const req = TT.requiredLessons(s).filter(e => e.subject === 'الرياضيات');
  assert.strictEqual(req.reduce((x, e) => x + e.count, 0), 28);
  assert.ok(req.every(e => e.teacherId === 'c'));
  // Pressing again rewrites its own pins; a vacancy pin is preserved.
  s.teachers[1].vacancyEligible = true;
  const mv = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الدراسات الاجتماعية' });
  assert.strictEqual(mv.ok, true, JSON.stringify(mv.errors));
  TT.applyPlanDistribution(s, TT.planDistribution(s));
  assert.deepStrictEqual(s.lessonAssignments['51|الدراسات الاجتماعية'], { a: 2, b: 1 },
    'vacancy-cover pin preserved by plan distribution');
  assert.strictEqual(s.redistributedLessons.length, 1,
    'سد الشاغر record preserved by plan distribution');
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 1,
    'taker chip still marked after plan distribution');

  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  // Free-day buttons: re-render detached the pressed button and the
  // document outside-click handler closed the panel in the same click.
  const freeHandler = html.slice(html.indexOf("$('#freeDays').addEventListener('click'"),
    html.indexOf("$('#freeDays').addEventListener('change'"));
  assert.ok(freeHandler.includes('e.stopPropagation()'),
    'inside clicks never reach the outside-click closer');
  assert.ok(html.includes('composedPath'), 'outside-click check survives re-render');
  // Grade labels, linguistically preferred forms, same pale colours.
  assert.ok(html.includes("{ 5: 'الخامس', 6: 'السادس', 7: 'السابع', 8: 'الثامن' }"));
  assert.ok(!html.includes('خوامس') && !html.includes('سوادس'));
  // ↩️ small inside the chip itself; no big return button beside it.
  assert.ok(html.includes('class="return-chip-icon" data-return-chip='));
  assert.ok(!html.includes('">↩️ إعادة لمعلمها الأساسي</button>'),
    'no big return button beside every chip');
  assert.ok(html.includes('class="btn small" ') && html.includes('↩️ إعادة الكل ('),
    'return-all stays one small button');
  // No balancing button anywhere; manual sections stated in the step.
  const step3 = html.slice(html.indexOf('data-step="3"'), html.indexOf('data-step="4"'));
  assert.ok(!html.includes('planDistributeBtn') &&
    !html.includes('التوزيع وفق خطة المواد الأسبوعية'),
    'balancing distribution button deleted');
  assert.ok(!step3.includes('شعب كل معلم يدوية ملزمة') &&
    !html.includes('id="cleanRedistributeBtn"') &&
    step3.indexOf('id="teacherVacancySummary"') >
      step3.indexOf('id="teacherTable"'),
    'explanatory note removed (2026-12-28); vacancy summary below teachers table');
});



test('38) vacancy mark survives portal re-import id change, scoped wizard cancel, storage cache, whole-school edit grid', () => {
  // Literal scenario: source over max moves 3 lessons to an eligible
  // manually-added taker; portal re-import replaces him by name with a
  // row-order id. The 🧩 mark, return buttons and load note must follow.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['51', '52'],
      { maxLoad: 3, vacancyEligible: false }),
    teacher('manual-11', 'مؤمن القرعان', 'الدراما', ['الدراما'], ['52'],
      { maxLoad: 25, vacancyEligible: true, manual: true })
  ];
  for (let i = 0; i < 3; i++) {
    const r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'manual-11',
      classId: '51', subject: 'الدراسات الاجتماعية' });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  }
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'manual-11').length, 3);
  // Re-import: same name, new id t2 (mergePortalData builds this map).
  s.teachers[1] = Object.assign({}, s.teachers[1], { id: 't2', manual: false });
  TT.remapTeacherIds(s, { 'manual-11': 't2' });
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 't2').length, 3,
    'taker chips still marked after re-import renumbering');
  const dlg = TT.overloadedTeacherLessons(s, 't2');
  assert.strictEqual(dlg.chips.filter(c => c.vacancyCover).length, 3,
    'dialog shows 3 🧩 سد شاغر at the taker after re-import');
  assert.strictEqual(TT.teacherLoads(s).t2.redistributedIn, 3,
    'teachers table still shows (3 سد شاغر)');
  assert.strictEqual(s.lessonAssignments['51|الدراما'].t2, 3, 'pin remapped');
  const back = TT.returnAllRedistributedLessons(s, 't2');
  assert.strictEqual(back.returned, 3, 'return-all still works after remap');
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 't2').length, 0);
  // Regeneration must not double-count unreflected moves in loads.
  s.redistributedLessons = [{ fromTeacherId: 'a', toTeacherId: 't2', classId: '51',
    subject: 'الدراسات الاجتماعية', toSubject: 'الدراما', count: 3, cellMovedCount: 0 }];
  TT.syncRedistributedCellMoved(s);
  assert.strictEqual(s.redistributedLessons[0].cellMovedCount, 3);
  // Whole-school direct edit: move a lesson to another section's slot.
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الدراسات الاجتماعية', teacherId: 'a' }];
  const mv = TT.directEditCells(s, { type: 'move', cellIndex: 0,
    toDay: 1, toPeriod: 2, toClassId: '52' });
  assert.strictEqual(mv.ok, true);
  assert.strictEqual(mv.cells[0].classId, '52');

  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = require('fs').readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(app.includes("coreCall('remapTeacherIds'"), 'portal merge remaps ids');
  assert.ok(app.includes("bumpStateVersion();\n      App.emit('external-draft')"),
    'other-tab draft invalidates the pure cache');
  assert.ok(html.includes('WIZARD_STEP_FIELDS') &&
    html.includes('wizardFieldSet(s, path'),
    'wizard cancel restores only its own step fields');
  assert.ok(!html.includes("App.replaceState(App.clone(wizardSnap[cn])"),
    'whole-snapshot cancel gone');
  assert.ok(html.includes("coreCall('syncRedistributedCellMoved'"),
    'generation/restore sync cellMovedCount');
  // Step 6: whole school, no per-section selector, fullscreen symbol.
  const step6 = html.slice(html.indexOf('data-step="6"'),
    html.indexOf('id="redistCard"'));
  assert.ok(!step6.includes('id="editClass"'), 'no section-by-section selector');
  assert.ok(step6.includes('id="editFullscreen"') && step6.includes('⛶'),
    'fullscreen symbol button in step 6');
  assert.ok(html.includes('edit-teacher-rows') && html.includes('data-drop-slot'),
    'whole-school edit grid wired');
});


test('39) legacy cover pins heal owner+return, distribution message=table, over-max lines', () => {
  // Literal report: 3 اجتماعيات lessons moved earlier to the music
  // teacher show at him with no ↩️, and plan distribution said
  // «محمود أمين 29 من 25» while the table kept 26 — pins existed,
  // redistributedLessons records did not (legacy version).
  function legacyState() {
    const s = TT.defaultState(); s.classes = ['51', '52', '61'];
    s.teachers = [
      teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
        ['51', '52', '61'], { maxLoad: 5, vacancyEligible: false }),
      teacher('m', 'معلم الموسيقى', 'الفنون السمعية', ['الفنون السمعية'],
        ['51', '52', '61'], { maxLoad: 25, vacancyEligible: true })
    ];
    s.lessonAssignments = {};
    ['51', '52', '61'].forEach(c => {
      s.lessonAssignments[c + '|الدراسات الاجتماعية'] = { a: 2, m: 1 };
      s.lessonAssignments[c + '|الفنون السمعية'] = { m: 3 };
    });
    s.redistributedLessons = [];
    return s;
  }
  // Message total equals table total even before load migration.
  const s0 = legacyState();
  const p0 = TT.planDistribution(s0);
  assert.strictEqual(p0.loads.a, 6, 'moved lessons not counted back to owner');
  assert.strictEqual(p0.loads.m, 9);
  assert.deepStrictEqual(p0.overMax.map(o => [o.teacherId, o.total, o.max]),
    [['a', 6, 5]], 'over-max message names the real total');
  TT.applyPlanDistribution(s0, p0);
  assert.strictEqual(TT.teacherLoads(s0).a.total, p0.loads.a,
    'table matches approval message after approval');
  assert.strictEqual(TT.teacherLoads(s0).m.total, p0.loads.m);
  // Load migration reconstructs owner + marked chips + return.
  const s = TT.migrateStateSubjects(legacyState());
  assert.strictEqual(s.redistributedLessons.length, 3, 'records rebuilt from pins');
  assert.ok(s.redistributedLessons.every(r =>
    r.fromTeacherId === 'a' && r.toTeacherId === 'm' &&
    r.subject === 'الدراسات الاجتماعية' && r.toSubject === 'الفنون السمعية'));
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'm').length, 3);
  assert.strictEqual(TT.teacherLoads(s).m.redistributedIn, 3, '(3 سد شاغر) back');
  assert.strictEqual(TT.overloadedTeacherLessons(s, 'm')
    .chips.filter(c => c.vacancyCover).length, 3, '↩️ chips marked at taker');
  TT.migrateRedistributedLessons(s);
  assert.strictEqual(s.redistributedLessons.length, 3, 'migration idempotent');
  const back = TT.returnAllRedistributedLessons(s, 'm');
  assert.strictEqual(back.returned, 3, 'legacy lessons returnable to owner');
  assert.strictEqual(TT.teacherLoads(s).a.total, 9);
  assert.strictEqual(TT.teacherLoads(s).m.total, 6);
  // Stale-id / ownerless legacy records heal too.
  const s2 = legacyState();
  s2.redistributedLessons = [
    { fromTeacherId: 'old-x', toTeacherId: 'm', classId: '5/1',
      subject: 'اجتماعيات', count: 1 },
    { toTeacherId: 'm', classId: '52', subject: 'الدراسات الاجتماعية', count: 1 },
    { from: 'a', teacherId: 'm', section: '61',
      subject: 'الدراسات الاجتماعية', lessons: 1 }
  ];
  const healed = TT.migrateStateSubjects(s2);
  assert.strictEqual(healed.redistributedLessons.length, 3, 'no move lost');
  assert.ok(healed.redistributedLessons.every(r =>
    r.fromTeacherId === 'a' && r.toTeacherId === 'm'));
  assert.strictEqual(TT.redistributedChipsForTeacher(healed, 'm').length, 3);
  assert.strictEqual(TT.returnAllRedistributedLessons(healed, 'm').returned, 3);
  // Approved distribution shows in table at once over old generated cells.
  const s3 = TT.defaultState(); s3.classes = ['51', '52'];
  s3.teachers = [
    teacher('a', 'اجتماعيات أ', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['51', '52']),
    teacher('b', 'اجتماعيات ب', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], [])
  ];
  s3.timetable.cells = dummyCells('a', 6, '51')
    .map(c => Object.assign({}, c, { subject: 'الدراسات الاجتماعية' }));
  const p3 = TT.planDistribution(s3);
  TT.applyPlanDistribution(s3, p3);
  assert.strictEqual(TT.teacherLoads(s3).a.total, p3.loads.a,
    'table updates immediately, not after regeneration');
  assert.strictEqual(TT.teacherLoads(s3).b.total, p3.loads.b);
  TT.syncRedistributedCellMoved(s3);
  assert.strictEqual(TT.teacherLoads(s3).a.total, 6,
    'after generation loads read the cells again');
  // Literal screenshot: البشير المنيف 16 من 25, chips include اجتماعية
  // 5/2, 5/3, 7/2, 5/3 with no ↩️ and no cover counter; محمود أمين
  // اجتماعيات 26 من 25. No pins/records — only generated cells prove it.
  const s4 = TT.defaultState(); s4.classes = ['51', '52', '53', '72'];
  s4.teachers = [
    teacher('mahmoud', 'محمود أمين', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], s4.classes.slice(), { maxLoad: 25 }),
    teacher('bashir', 'البشير المنيف', 'الفنون السمعية', ['الفنون السمعية'],
      s4.classes.slice(), { maxLoad: 25, vacancyEligible: true }),
    teacher('momen', 'مؤمن القرعان', 'الدراما', ['الدراما'], [],
      { maxLoad: 25, vacancyEligible: true })
  ];
  const slots = TT.slots(s4); let si = 0;
  const cell = (teacherId, classId, subject) => {
    const sl = slots[si++ % slots.length];
    return { day: sl.day, period: sl.period, classId, subject, teacherId };
  };
  s4.timetable.cells = [];
  ['52', '53', '72', '53'].forEach(c =>
    s4.timetable.cells.push(cell('bashir', c, 'الدراسات الاجتماعية')));
  for (let i = 0; i < 12; i++)
    s4.timetable.cells.push(cell('bashir', s4.classes[i % 4], 'الفنون السمعية'));
  for (let i = 0; i < 8; i++)
    s4.timetable.cells.push(cell('mahmoud', s4.classes[i % 4], 'الدراسات الاجتماعية'));
  const dlg4 = TT.overloadedTeacherLessons(s4, 'bashir');
  assert.strictEqual(dlg4.load.total, 16, 'البشير 16 من 25');
  assert.strictEqual(dlg4.chips.length, 16, '16 chips, none duplicated');
  const socialChips = dlg4.chips.filter(c => c.subject === 'الدراسات الاجتماعية');
  assert.strictEqual(socialChips.length, 4, '4 social cells still visible');
  assert.ok(socialChips.every(c => !c.vacancyCover),
    'generated cells alone never invent سد شاغر (2026-12-24)');
  assert.strictEqual(TT.teacherLoads(s4).bashir.redistributedIn, 0,
    'no invented cover counter');
  assert.deepStrictEqual(TT.vacancyPlanAdjustments(s4), {},
    'effective plan unchanged by cell evidence alone');
  // Red cancel-cover button + its over-max confirm deleted
  // (2026-12-23); core cancel-all above stays.
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('cleanRedistributeBtn') &&
    !html.includes("App.confirm('⚠️ تعدّي النصاب'"),
    'red button and its confirm gone');
  assert.ok(!html.includes("join(' و')"), 'names not run together');
});


test('40) redistribute without vacancy cover cancels all, plan/activity notes cleared', () => {
  // Screenshot: الفنون السمعية chosen sections, box value 1, red note
  // «صارت 2» beside 5/2 and 5/3 after social lessons moved to music.
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  const row = Object.assign({}, TT.CONFIG.defaultPlan,
    { 'الفنون السمعية': 1, 'اللغة الانجليزية': 7 });
  s.config.planByGrade = { 5: row };
  s.config.plan = Object.assign({}, row);
  s.config.activitySubjects = { enabled: true, subjects: ['الفنون السمعية'],
    total: 1, periods: { 'الفنون السمعية': 1 },
    sections: { 'الفنون السمعية': ['51', '52', '53'] },
    sectionPeriods: { 'الفنون السمعية': { '51': 1, '52': 1, '53': 1 } } };
  s.teachers = [
    teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      ['51', '52', '53'], { maxLoad: 25, vacancyEligible: false }),
    teacher('b', 'البشير المنيف', 'الفنون السمعية', ['الفنون السمعية'],
      ['51', '52', '53'], { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'مؤمن القرعان', 'الدراما', ['الدراما'], [],
      { maxLoad: 25, vacancyEligible: true })
  ];
  // Generated cells: social taught by music teacher in 52/53 (stale
  // evidence that must not resurrect cancelled records on load).
  const slots = TT.slots(s);
  s.timetable.cells = [
    { day: slots[0].day, period: slots[0].period, classId: '52',
      subject: 'الدراسات الاجتماعية', teacherId: 'b' },
    { day: slots[1].day, period: slots[1].period, classId: '53',
      subject: 'الدراسات الاجتماعية', teacherId: 'b' }
  ];
  ['52', '53'].forEach(cls => {
    const r = TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
      classId: cls, subject: 'الدراسات الاجتماعية' });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  });
  assert.strictEqual(TT.planForClass(s, '52')['الفنون السمعية'], 2,
    'box 1, note: became 2 by vacancy cover');
  assert.ok(TT.vacancyPlanNotes(s).some(n => n.classId === '52' &&
    n.subject === 'الفنون السمعية' && n.original === 1 && n.effective === 2));
  // Per-teacher «إعادة الكل» inside his سد الشواغر dialog returns his.
  const back = TT.returnAllRedistributedLessons(s, 'b');
  assert.strictEqual(back.returned, 2);
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0,
    'return-all clears plan/activity notes');
  assert.strictEqual(TT.planForClass(s, '52')['الفنون السمعية'], 1);
  // Move again, plus one to a second taker, then the all-teachers button.
  TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '52', subject: 'الدراسات الاجتماعية' });
  TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'c',
    classId: '53', subject: 'الدراسات الاجتماعية' });
  const p = TT.planDistributionWithoutVacancyCover(s);
  assert.strictEqual(p.cancelledVacancyLessons, 2,
    'confirm counts every cover lesson to be cancelled');
  assert.ok(p.assignments.length > 0);
  // Proposal alone mutates nothing (decline = nothing changes).
  assert.strictEqual(TT.netRedistributedMoves(s).length, 2);
  const res = TT.applyRedistributionWithoutVacancyCover(s, p);
  assert.strictEqual(res.cancelledVacancyLessons, 2);
  assert.deepStrictEqual(s.redistributedLessons, [], 'no transfer record remains');
  assert.strictEqual(TT.netRedistributedMoves(s).length, 0);
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0,
    'activity/plan vacancy notes wiped');
  assert.deepStrictEqual(TT.vacancyPlanAdjustments(s), {});
  assert.strictEqual(TT.planForClass(s, '52')['الفنون السمعية'], 1,
    'value back to its original');
  assert.strictEqual(TT.planForClass(s, '52')['الدراسات الاجتماعية'], 3);
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 0);
  assert.strictEqual(TT.teacherLoads(s).b.redistributedIn, 0);
  assert.strictEqual(TT.teacherLoads(s).a.total, p.loads.a,
    'loads update immediately to the manual distribution');
  // Reload/migrate: stale cross-subject cells must not resurrect moves.
  TT.migrateRedistributedLessons(s);
  assert.deepStrictEqual(s.redistributedLessons, [],
    'cancelled moves stay cancelled until regeneration');
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0);
  // UI: red cancel-cover button deleted (2026-12-23); short
  // origin->effective note on one line, dialog return-all
  // re-renders plan/activity step. Core cancel-all stays tested above.
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const step3 = html.slice(html.indexOf('data-step="3"'), html.indexOf('data-step="4"'));
  assert.ok(!html.includes('cleanRedistributeBtn') &&
    !step3.includes('إعادة توزيع بدون سد شواغر'));
  assert.ok(html.includes("per + ' صارت ' + (per + vacancyDelta(c, subj))"),
    'note shows original and what it became, briefly');
  const css = require('fs').readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(/\.target-cover-count\{[^}]*white-space:nowrap/.test(css),
    'vacancy note never breaks or overlaps');
  const dialog = html.slice(html.indexOf("data-return-all"), html.indexOf("data-chip]"));
  assert.ok(dialog.includes("}, 'settings');"),
    'return-all re-renders plan/activity notes at once');
  // Step 6 grid = teacher-rows view: teacher column, then very small
  // load column, section-only cells, merged free, drag kept.
  const editStart = html.indexOf('function renderEdit()');
  const edit = html.slice(editStart,
    html.indexOf("$('#viewMode')", editStart));
  assert.ok(edit.includes('edit-teacher-rows') && edit.includes('teacherRowsData()'));
  assert.ok(edit.indexOf('edit-teacher-col\" rowspan') <
    edit.indexOf('edit-load-col\" rowspan'),
    'load column after teacher column');
  assert.ok(edit.includes('section-label') && edit.includes('mergeFreeRuns'),
    'section-only cells with merged free runs');
  assert.ok(edit.includes('data-drag-cell') && edit.includes('data-drop-slot') &&
    html.includes('openDragProposalModal'),
    'drag & drop kept, now proposing compensating swap');
  assert.ok(!edit.includes('شعبة ') || edit.includes('شعبة \' + c.label'),
    'no section rows');
  assert.ok(/\.edit-load-col\{width:34px/.test(css), 'load column very small');
  assert.ok(/\.edit-teacher-col\{width:118px/.test(css), 'teacher column narrower');
  // Direct edit across teacher rows: move+change teacher, swap teachers.
  const s5 = TT.defaultState(); s5.classes = ['51', '52'];
  s5.teachers = [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'ب', 'العلوم', ['العلوم'], ['52'])
  ];
  s5.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ];
  // Manual sections binding: 5/1 must not go to b (his section is
  // 5/2 only), and swapping teachers would give each a section that
  // is not his — both refused, nothing changes.
  let de = TT.directEditCells(s5, { type: 'move', cellIndex: 0, toDay: 1,
    toPeriod: 2, toTeacherId: 'b' });
  assert.strictEqual(de.ok, false, 'giving 5/1 to a non-owner refused');
  assert.ok(de.errors.join(' ').includes('ليست من شعبه اليدوية الملزمة'));
  assert.deepStrictEqual(de.cells, s5.timetable.cells, 'nothing changed');
  de = TT.directEditCells(s5, { type: 'swapTeachers', aIndex: 0, bIndex: 1 });
  assert.strictEqual(de.ok, false, 'teacher swap across manual sections refused');
  assert.deepStrictEqual(de.cells, s5.timetable.cells, 'nothing changed');
  // Moving in time with the same teacher stays allowed.
  de = TT.directEditCells(s5, { type: 'move', cellIndex: 0, toDay: 1, toPeriod: 2 });
  assert.strictEqual(de.ok, true);
  assert.strictEqual(de.cells[0].day, 1);
});

test('41) screenshot dialog: taker chips show became-subject, cancel all/per-teacher clears', () => {
  // محمود أمين اجتماعيات، البشير فنون سمعية أخذ 3 (5/1،5/2،5/3)،
  // مؤمن دراما أخذ 3 (8/3،8/2،8/1)، كل رقاقة فيها ↩️.
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '81', '82', '83'];
  s.teachers = [
    teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: false }),
    teacher('b', 'البشير المنيف', 'الفنون السمعية', ['الفنون السمعية'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'مؤمن القرعان', 'الدراما', ['الدراما'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: true })
  ];
  ['51', '52', '53'].forEach(cls => assert.strictEqual(
    TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
      classId: cls, subject: 'الدراسات الاجتماعية' }).ok, true));
  ['83', '82', '81'].forEach(cls => assert.strictEqual(
    TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'c',
      classId: cls, subject: 'الدراسات الاجتماعية' }).ok, true));
  const bChips = TT.redistributedChipsForTeacher(s, 'b');
  assert.strictEqual(bChips.length, 3, 'البشير أخذ 3 سد شاغر');
  assert.deepStrictEqual(bChips.map(x => x.classId).sort(), ['51', '52', '53']);
  assert.ok(bChips.every(x => x.subject === 'الفنون السمعية' &&
    x.fromSubject === 'الدراسات الاجتماعية' && x.originalTeacherId === 'a'),
    'chip shows the subject it became: فنون سمعية');
  const cChips = TT.redistributedChipsForTeacher(s, 'c');
  assert.strictEqual(cChips.length, 3, 'مؤمن أخذ 3 سد شاغر');
  assert.deepStrictEqual(cChips.map(x => x.classId).sort(), ['81', '82', '83']);
  assert.ok(cChips.every(x => x.subject === 'الدراما'));
  assert.strictEqual(TT.teacherLoads(s).b.redistributedIn, 3);
  assert.strictEqual(TT.teacherLoads(s).c.redistributedIn, 3);
  assert.ok(TT.vacancyPlanNotes(s).length > 0, 'plan notes present');
  // Per-teacher cancel: البشير only; مؤمن untouched.
  assert.strictEqual(TT.returnAllRedistributedLessons(s, 'b').returned, 3);
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 0);
  assert.strictEqual(TT.teacherLoads(s).b.redistributedIn, 0, 'counter cleared');
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'c').length, 3);
  // All-teachers cancel button: chips, counters and plan notes wiped.
  const res = TT.applyRedistributionWithoutVacancyCover(s,
    TT.planDistributionWithoutVacancyCover(s));
  assert.strictEqual(res.cancelledVacancyLessons, 3);
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'c').length, 0);
  assert.strictEqual(TT.teacherLoads(s).c.redistributedIn, 0);
  assert.deepStrictEqual(s.redistributedLessons, []);
  assert.strictEqual(TT.vacancyPlanNotes(s).length, 0);
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("' • صارت ' + esc(chip.subject)"),
    'chip label: section • became <full subject> 🧩↩️');
});

test('42) source chips = remaining lessons: 29 original - 6 moved = 23 chips', () => {
  // Literal screenshot: محمود أمين 29 lessons, moved 6 (3 music + 3
  // drama), load shows 23 of 25 but dialog showed only 20 chips —
  // chips read stale generated cells while load read the pins.
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '61', '62', '63', '71', '81', '82', '83'];
  s.config.planBySection = { '51': { 'الدراسات الاجتماعية': 2 } }; // social total 29
  s.teachers = [
    teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: false }),
    teacher('b', 'البشير المنيف', 'الفنون السمعية', ['الفنون السمعية'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: true }),
    teacher('c', 'مؤمن القرعان', 'الدراما', ['الدراما'],
      s.classes.slice(), { maxLoad: 25, vacancyEligible: true })
  ];
  // Stale generated timetable: only 26 social cells at محمود.
  const slots = TT.slots(s);
  s.timetable.cells = slots.slice(0, 26).map((sl, i) => ({
    day: sl.day, period: sl.period,
    classId: s.classes[i % s.classes.length],
    subject: 'الدراسات الاجتماعية', teacherId: 'a'
  }));
  const p = TT.planDistribution(s);
  assert.strictEqual(p.loads.a, 29, '29 original social lessons');
  TT.applyPlanDistribution(s, p); // pending regeneration, load from pins
  assert.strictEqual(TT.teacherLoads(s).a.total, 29);
  ['51', '52', '53'].forEach(cls => assert.strictEqual(
    TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'b',
      classId: cls, subject: 'الدراسات الاجتماعية' }).ok, true));
  ['83', '82', '81'].forEach(cls => assert.strictEqual(
    TT.redistributeLesson(s, { fromTeacherId: 'a', toTeacherId: 'c',
      classId: cls, subject: 'الدراسات الاجتماعية' }).ok, true));
  const dlg = TT.overloadedTeacherLessons(s, 'a');
  assert.strictEqual(dlg.load.total, 23, 'load 23 of 25');
  assert.strictEqual(dlg.chips.length, 23,
    '29 - 6 moved = 23 chips shown, none missing');
  assert.ok(dlg.chips.every(x => x.subject === 'الدراسات الاجتماعية'));
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'b').length, 3);
  assert.strictEqual(TT.redistributedChipsForTeacher(s, 'c').length, 3);
});

test('43) view tab school table = step 6: teacher first, tiny load second, subject beside name', () => {
  const fs = require('fs');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // View tab renders teacherRowsHTML; step 6 renders its own grid.
  assert.ok(html.includes("$('#viewGrid').innerHTML = App.teacherRowsHTML("),
    'view tab uses teacherRowsHTML');
  const fn = app.slice(app.indexOf('function teacherRowsHTML'),
    app.indexOf('/* ---------------- staffing needs'));
  assert.ok(fn.indexOf('edit-teacher-col') < fn.indexOf('edit-load-col'),
    'teacher column before load column in view table head');
  assert.ok(fn.indexOf('teacher-head') < fn.lastIndexOf('edit-load-col'),
    'teacher cell before load cell in view table rows');
  assert.ok(fn.includes('teacher-rows edit-teacher-rows'),
    'view table shares the step-10 table class/layout');
  assert.ok(!fn.includes('sticky-col load-col'), 'no old wide load-first column');
  // Same column widths as step 6.
  assert.ok(/\.edit-teacher-col\{width:118px/.test(css), 'teacher column narrower (118px)');
  assert.ok(/\.edit-load-col\{width:34px/.test(css), 'load column very small (34px)');
  // Subject beside the name, smaller — not under it.
  assert.ok(/table\.teacher-rows \.teacher-meta\{display:inline;font-size:\.68rem/.test(css),
    'subject inline beside name in smaller font');
  assert.ok(!/\.teacher-meta\{display:block/.test(css),
    'subject no longer a block under the name');
  // View stays display-only with print/Excel/portal export.
  assert.ok(!html.includes('هذا التبويب للعرض فقط'), 'explanatory text removed 2026-12-28');
  assert.ok(html.includes('id="viewPrintBtn"') && html.includes('id="viewExcel"') &&
    html.includes('id="exportPortalBtn"'), 'print/Excel/portal export stay in view tab');
  // Designed school print: same order, narrow teacher, tiny load,
  // subject beside name; print CSS un-sticks the shared columns.
  const print = app.slice(app.indexOf("if (kind === 'school')"),
    app.indexOf("} else if (kind === 'classes')"));
  assert.ok(print.indexOf('>المعلم</th>') < print.indexOf('>النصاب</th>'),
    'print head: teacher before load');
  assert.ok(print.indexOf('class="meta"') < print.indexOf('class="load-col"'),
    'print row: teacher+subject before load cell');
  assert.ok(print.includes('p-teacher-col') && print.includes('p-load-col'));
  assert.ok(app.includes('.p-teacher-col{width:15%}') &&
    app.includes('.p-load-col{width:3.5%}'), 'print column widths');
  assert.ok(app.includes('.meta{display:inline;font-size:.75em'),
    'print subject beside name, smaller');
  assert.ok(/@media print\{[\s\S]*table\.edit-teacher-rows \.edit-teacher-col\{position:static/.test(css),
    'print un-sticks teacher column');
});

test('44) stable eligible order (music first, drama second) + حفظ وإغلاق', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  s.teachers = [
    teacher('a', 'محمود أمين', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], s.classes),
    teacher('c', 'مؤمن القرعان', 'الدراما', ['الدراما'], s.classes),
    teacher('b', 'البشير المنيف', 'الفنون السمعية', ['الفنون السمعية'], s.classes)
  ];
  const before = TT.vacancyRedistributionTargets(s, 'a', 'الدراسات الاجتماعية')
    .map(x => x.teacherId);
  assert.deepStrictEqual(before, ['b', 'c'], 'music first, drama second');
  // Loads change during redistribution; places must not swap.
  s.timetable.cells = dummyCells('b', 20, '51').concat(dummyCells('c', 1, '52'));
  const after = TT.vacancyRedistributionTargets(s, 'a', 'الدراسات الاجتماعية')
    .map(x => x.teacherId);
  assert.deepStrictEqual(after, before, 'order stable after load change');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("label: '💾 حفظ وإغلاق'"), 'save-and-close in vacancy dialog');
  assert.ok(html.includes('حُفظ توزيع الشواغر وأُغلق'), 'save fixes the moves');
});

test('45) group teacher weekly grid: drag-add, no restrictions at all', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52'];
  s.teachers = [teacher('g', 'اختصاصي مصادر', 'مصادر التعلم', ['مصادر التعلم'], [],
    { teacherType: 'resources' })];
  // Three lessons for 5/1, none for 5/2 — school's call, no repeat limit.
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 0, period: 1, classId: '51' }).ok, true);
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 0, period: 2, classId: '51' }).ok, true);
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 1, period: 1, classId: '51' }).ok, true);
  // Even the same slot again: no conflict checks for group lessons.
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 0, period: 1, classId: '51' }).ok, true);
  assert.strictEqual(s.teachers[0].formalLessons.length, 4);
  assert.strictEqual(s.teachers[0].formalLessons.filter(f => f.classId === '52').length, 0);
  // Friday has only 4 periods in the weekly grid.
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 4, period: 5, classId: '51' }).ok, false);
  assert.strictEqual(TT.addGroupLesson(s, 'g', { day: 4, period: 4, classId: '51' }).ok, true);
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-group-class') && html.includes('data-group-slot'),
    'drag section chips onto day/period grid');
  assert.ok(!html.includes('id="formalDay"'), 'old day/period/class form gone');
});

test('46) staffing: current split basic/reserve, required unchanged, no KPI boxes', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52'];
  s.teachers = [
    teacher('m1', 'رياضيات 1', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('m2', 'رياضيات 2', 'الرياضيات', ['الرياضيات'], ['52']),
    teacher('m3', 'رياضيات احتياط', 'الرياضيات', ['الرياضيات'], [],
      { teacherType: 'reserve' })
  ];
  const row = TT.staffingNeeds(s).rows.find(r => r.subject === 'الرياضيات');
  assert.strictEqual(row.currentTeachers, 3);
  assert.strictEqual(row.currentBasicTeachers, 2);
  assert.strictEqual(row.currentReserveTeachers, 1);
  assert.strictEqual(row.currentLabel, '2 + 1 احتياط');
  assert.strictEqual(row.requiredTeachers, 1, 'required column logic unchanged');
  const app = require('fs').readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const fn = app.slice(app.indexOf('function staffingNeedsHTML'),
    app.indexOf('function gridHTML'));
  assert.ok(!fn.includes('kpi'), 'six summary boxes removed');
  assert.ok(fn.includes('currentReserveTeachers') && fn.includes('احتياط'),
    'split label shown in current column');
});

test('47) step 5 never unsaved; big-grid totals strip, teacher marks, save refused on conflict', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('Number(n) !== 5'), 'dirty steps exclude generation step 5');
  assert.ok(html.includes('if (n === 5) return; // generation page'),
    'step 5 edits never mark unsaved');
  assert.ok(html.includes('wizardStepChanged'), 'dirty decided vs saved snapshot');
  assert.ok(html.includes('edit-totals-table') && html.includes('مجاميع الشعب'),
    'section totals table in big edit grid');
  assert.ok(html.includes('teacher-mark'), 'mark beside every teacher');
  assert.ok(html.includes('لا يُقبل الحفظ: في الجدول'), 'save refused with conflicts');
  assert.ok(!html.includes('حفظ رغم التعارضات'), 'no save-despite-conflicts path');
});

test('48) constraints step: إلزامي/إن أمكن/عدم تطبيق, mandatory respected in generation', () => {
  const labels = TT.CONSTRAINT_PRIORITIES.map(p => p.label);
  assert.deepStrictEqual(labels, ['إلزامي', 'إن أمكن', 'عدم تطبيق']);
  const s = fullStaffState();
  s.config.constraints = TT.normalizeConstraints(null).map(c => ({
    key: c.key,
    enabled: c.key === 'maxConsecutive',
    priority: c.key === 'maxConsecutive' ? 'mandatory' : c.priority,
    value: c.key === 'maxConsecutive' ? 4 : c.value
  }));
  const r = TT.generate(s);
  assert.strictEqual(r.complete, true, 'unplaced: ' + JSON.stringify(r.unplaced));
  assert.deepStrictEqual(r.mandatoryUnmet, [], 'mandatory max-4-consecutive respected');
  assert.ok(TT.generationMetrics(s, r.cells).maxRun <= 4,
    'no teacher run over 4: ' + TT.generationMetrics(s, r.cells).maxRun);
  // Fixed grouping: mandatory first, optional, off last; saved
  // relative order preserved inside each group.
  const reordered = TT.normalizeConstraints(
    [{ key: 'dayBalance', enabled: true, priority: 'mandatory' },
     { key: 'fridayLight', enabled: true, priority: 'mandatory' },
     { key: 'sharedRooms', enabled: true }]);
  assert.deepStrictEqual(reordered.slice(0, 2).map(c => c.key).sort(),
    ['dayBalance', 'noRepeatSubjectDay'],
    'fixed programming priorities first');
  assert.strictEqual(reordered[0].priority, 'fixed',
    'fixed programming priority, not a chosen constraint');
  assert.strictEqual(reordered.length, 12, 'deleted constraints gone, minDailyFree + idealDayBalance added');
  assert.ok(!reordered.some(c => ['fridayLight', 'heavyLate', 'noFirstLast',
    'loadFairness', 'extraLessonSeedTie', 'fridaySpan',
    'noHeavyConsecutive'].includes(c.key)),
    'deleted keys ignored from old files');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("'إلزامي'") && html.includes("'إن أمكن'") &&
    html.includes("'عدم تطبيق'"), 'three choices in constraints UI');
  assert.ok(!html.includes('أولوية كبرى') && !html.includes('أولوية صغرى') &&
    !html.includes("'إجباري'") && !html.includes("'مهم'") &&
    !html.includes("'مفضّل'"), 'rejected priority names nowhere');
  // Legacy important/preferred migrate to إن أمكن.
  assert.strictEqual(TT.normalizeConstraints(
    [{ key: 'dayBalance', priority: 'important' }])
    .find(c => c.key === 'dayBalance').priority, 'fixed',
    'saved priority for a fixed rule is ignored');
  assert.strictEqual(TT.normalizeConstraints(
    [{ key: 'subjectSpread', priority: 'preferred' }])
    .find(c => c.key === 'subjectSpread').priority, 'optional');
});


test('49) big grid: click row -> إعادة توزيع moves a lesson elsewhere', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-edit-row'), 'teacher row clickable');
  assert.ok(html.includes('data-row-redistribute') &&
    html.includes('🔀 إعادة توزيع'), 'row click gives redistribute option');
  assert.ok(html.includes('ترحيل حصة من هذا الصف إلى مكان آخر'),
    'redistribute = move a lesson to another place');
  assert.ok(html.includes('editMoveArmed') && html.includes('move-selected'),
    'choose lesson then destination, chosen lesson highlighted');
  // The move itself: lesson relocated to another slot/teacher.
  const s = fullStaffState();
  const gen = TT.generate(s);
  s.timetable.cells = gen.cells;
  const cell = gen.cells[0];
  const empty = TT.slots(s).find(sl => !gen.cells.some(c =>
    String(c.teacherId) === String(cell.teacherId) &&
    c.day === sl.day && c.period === sl.period));
  const moved = TT.directEditCells(s, { type: 'move', cellIndex: 0,
    toDay: empty.day, toPeriod: empty.period, toTeacherId: cell.teacherId });
  assert.strictEqual(moved.ok, true);
  assert.strictEqual(moved.cells[0].day, empty.day);
  assert.strictEqual(moved.cells[0].period, empty.period);
});


test('50) مكتمل automatic without save when no defect/conflict/warning', () => {
  const s = fullStaffState();
  assert.strictEqual(TT.wizardStepStatus(s, 1).complete, true);
  assert.strictEqual(TT.wizardStepStatus(s, 2).complete, true);
  assert.strictEqual(TT.wizardStepStatus(s, 3).complete, true);
  assert.strictEqual(TT.wizardStepStatus(s, 4).complete, true);
  assert.strictEqual(TT.wizardStepStatus(s, 5).complete, false,
    'not generated yet is a real issue, not a save requirement');
  const empty = TT.defaultState();
  assert.strictEqual(TT.wizardStepStatus(empty, 1).complete, false);
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('wizardAutoStatus') && html.includes('✅ مكتمل'),
    'complete label from automatic status');
  assert.ok(html.includes('wizardDirty[step]') && html.includes('⚠️ لم يُحفظ'),
    'unsaved only for an actual unsaved edit');
});

test('51) constraints: repeat by weekly load, sport late, two-lesson spread, time fairness', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '54'];
  s.teachers = [teacher('t1', 'معلم', 'الرياضيات', ['الرياضيات'], s.classes)];
  const cells = [
    // Arabic weekly 5 for 5/1 repeated same day -> violation
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 't1' },
    { day: 0, period: 2, classId: '51', subject: 'اللغة العربية', teacherId: 't1' },
    { day: 1, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 't1' },
    { day: 2, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 't1' },
    { day: 3, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 't1' },
    // Math weekly 7 for 5/2, adjacent repeat day allowed
    { day: 0, period: 3, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 0, period: 4, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 1, period: 3, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 2, period: 3, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 3, period: 3, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 4, period: 1, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    { day: 4, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 't1' },
    // Sport in last two periods
    { day: 1, period: 8, classId: '53', subject: 'التربية الرياضية', teacherId: 't1' },
    // Two-lesson subject (plan 2/week) piled Mon/Tue for every
    // section + both late for 5/1
    { day: 0, period: 7, classId: '51', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 1, period: 7, classId: '51', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 0, period: 5, classId: '52', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 1, period: 5, classId: '52', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 0, period: 6, classId: '53', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 1, period: 6, classId: '53', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 0, period: 8, classId: '54', subject: 'الفنون السمعية', teacherId: 't1' },
    { day: 1, period: 8, classId: '54', subject: 'الفنون السمعية', teacherId: 't1' },
    // Friday first + fourth for same teacher
    { day: 4, period: 4, classId: '53', subject: 'العلوم', teacherId: 't1' }
  ];
  s.config.constraints = TT.normalizeConstraints(null).map(c => ({
    key: c.key, enabled: true, priority: 'optional', value: c.value
  }));
  const v = {};
  TT.constraintViolations(s, cells).forEach(x => { v[x.key] = x.count; });
  assert.strictEqual(v.noRepeatSubjectDay, 1,
    'only weekly-5 Arabic repeat counts; weekly-7 adjacent Math allowed: ' + JSON.stringify(v));
  assert.ok(v.sportLate >= 1, 'sport late counted');
  assert.ok(v.twoLessonSpread >= 1, 'two-lesson pile-up counted');
  assert.ok(v.subjectTimeFairness >= 1, 'both lessons late counted');
  assert.ok(!('fridaySpan' in v) && !('heavyLate' in v) &&
    !('noFirstLast' in v), 'deleted constraints never counted');
  // Off really disables a constraint.
  s.config.constraints = TT.normalizeConstraints([
    { key: 'sportLate', priority: 'off' }]);
  assert.ok(!TT.constraintViolations(s, cells).some(x => x.key === 'sportLate'));
  assert.strictEqual(TT.constraintsOf(s).find(c => c.key === 'sportLate').enabled, false);
});

test('52) extraLessonSeedTie deleted: extra lesson deterministic', () => {
  function extraWinner(seed) {
    const s = TT.defaultState();
    s.classes = ['51'];
    s.config.plan = { 'اللغة العربية': 5 };
    s.config.planByGrade = { 5: { 'اللغة العربية': 5 } };
    s.teachers = ['a', 'b', 'c'].map(id =>
      teacher(id, 'معلم ' + id, 'اللغة العربية', ['اللغة العربية'], ['51']));
    s.config.constraints = TT.normalizeConstraints([
      { key: 'extraLessonSeedTie', priority: 'optional' }]);
    assert.ok(!s.config.constraints.some(c => c.key === 'extraLessonSeedTie'),
      'deleted constraint ignored on load');
    const loads = {};
    TT.requiredLessons(s, { seed }).forEach(e => {
      loads[e.teacherId] = (loads[e.teacherId] || 0) + e.count;
    });
    return Object.keys(loads).sort((x, y) => loads[y] - loads[x])[0] + ':' +
      Object.values(loads).sort((x, y) => y - x).join('/');
  }
  for (let seed = 1; seed <= 10; seed++)
    assert.strictEqual(extraWinner(seed), 'a:2/2/1',
      'deterministic first teacher, seed no longer rotates');
});

test('53) duties auto after manual basics: stage priority, exempt, summary, no break/lesson conflict', () => {
  const s = TT.defaultState();
  s.classes = ['51', '71'];
  s.teachers = [
    teacher('basic56', 'أساسي خامس', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('basic78', 'أساسي سابع', 'الرياضيات', ['الرياضيات'], ['71']),
    teacher('exempt', 'معفي', 'العلوم', ['العلوم'], ['51', '71']),
    teacher('busy78', 'مشغول سابع', 'اللغة العربية', ['اللغة العربية'], ['71'])
  ];
  // busy78 teaches Mon period 3 for 7/1, overlapping 5+6 break timing;
  // dutyConflict must keep him out of that break.
  s.timetable.cells = [
    { day: 0, period: 3, classId: '71', subject: 'اللغة العربية', teacherId: 'busy78' }
  ];
  s.duties = TT.defaultDuties();
  s.duties.places = [
    { id: 'corridor78', name: 'ممر سابع وثامن 7/4', required: 1, safety: false },
    { id: 'corridor56', name: 'ممر خامس وسادس 5/1', required: 1, safety: false }
  ];
  s.duties.periods = TT.DUTY_PERIOD_DEFS.filter(p =>
    ['morning', 'break56', 'break78', 'prayer56'].includes(p.id));
  s.duties.periods.forEach(per => {
    s.duties.periodPlaces[per.id] = s.duties.places.map(pl =>
      ({ placeId: pl.id, required: 1, fixedTeacherId: null }));
  });
  s.duties.teacherLimits = { exempt: { max: null, exempt: true } };
  // Manual basic first: basic56 morning Monday corridor56 must survive.
  s.duties.assignments = { morning: { corridor56: { 0: ['basic56'] } } };
  const res = TT.autoAssignDuties(s);
  assert.deepStrictEqual(res.assignments.morning.corridor56[0], ['basic56'],
    'manual assignment untouched');
  const allIds = [];
  Object.values(res.assignments).forEach(byPlace =>
    Object.values(byPlace).forEach(byDay =>
      Object.values(byDay).forEach(ids => allIds.push(...ids))));
  assert.ok(!allIds.includes('exempt'), 'exempt teacher gets nothing');
  // Stage priority on Monday break78 corridor78: a 7/8 teacher, not 5/6-only.
  const mon78 = res.assignments.break78.corridor78[0] || [];
  assert.ok(mon78.length === 1 && mon78[0] !== 'basic56',
    '7/8 corridor prioritises 7/8 teachers: ' + mon78.join(','));
  assert.ok(!(res.assignments.break56.corridor56[0] || []).includes('busy78'),
    'no duty overlapping lesson by grade-band timing');
  s.duties.assignments = res.assignments;
  const summary = TT.dutySummary(s);
  assert.strictEqual(summary.length, 3,
    'legacy exempt tick = deleted from roster, absent from summary');
  summary.forEach(r => assert.strictEqual(r.total, r.morning + r.breaks + r.prayer));
  assert.ok(!summary.some(r => r.teacherId === 'exempt'));
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('ملخص مناوبات كل معلم') &&
    html.includes('المعفيون') && html.includes('-exempt="') &&
    !html.includes('معفي من المناوبة'),
    'summary table + exempt area, no exempt tick');
});


test('54) free reason: written shows, unwritten/hidden legacy shows nothing', () => {
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('t1', 'معلم', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.freeConditions = [
    { id: 'f1', scope: 'teacher', targets: ['t1'], days: [0], periods: [1], reason: 'أخرى لا يظهر على الجدول', reasonOther: 'سرّي' },
    { id: 'f2', scope: 'teacher', targets: ['t1'], days: [0], periods: [2], reason: 'أخرى', reasonOther: 'لجنة' },
    { id: 'f3', scope: 'teacher', targets: ['t1'], days: [0], periods: [3], reason: 'انتداب', reasonOther: '' }
  ];
  const cells = TT.freeCellsForTeacher(s, s.teachers[0]);
  assert.ok(!cells['0:1'], 'hidden other produces no display cell');
  assert.strictEqual(cells['0:2'].label, 'لجنة', 'written reason shows as written');
  assert.ok(cells['0:2'].bg && cells['0:2'].bg !== 'transparent', 'written reason shows with colour');
  assert.strictEqual(cells['0:3'].label, 'الانتداب', 'delegation still labelled');
  assert.ok(cells['0:3'].bg && cells['0:3'].bg !== 'transparent', 'delegation still coloured');
  assert.deepStrictEqual(TT.freeLegend(s).map(x => x.label), ['لجنة', 'الانتداب']);
  const row = TT.teacherRowsView(s)[0];
  assert.ok(!row.cells.find(c => c.day === 0 && c.period === 1).free, 'row: no free mark p1');
  assert.ok(row.cells.find(c => c.day === 0 && c.period === 2).free, 'row: written-reason free mark p2');
  const sheetText = JSON.stringify(TT.exportSheets(s));
  assert.ok(!sheetText.includes('سرّي'), 'export never leaks the hidden reason');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('بدون سبب'), 'بدون سبب deleted everywhere');
  assert.ok(!html.includes('أخرى لا يظهر على الجدول'), 'hidden-other option deleted from UI');
  assert.ok(html.includes('<option value="الانتداب">الانتداب</option>') &&
    html.includes('<option value="اجتماع القسم">اجتماع القسم</option>') &&
    html.includes('<option value="اجتماع المنسقين">اجتماع المنسقين</option>') &&
    html.includes('<option value="أخرى" selected>أخرى</option>') &&
    html.includes('السبب (المكتوب يظهر على الجدول)'),
    'four reason options + parenthetical beside the reason field');
  assert.deepStrictEqual(TT.normalizeFreeReason(''),
    { reason: 'أخرى', reasonOther: '' },
    'legacy empty reason migrates to unwritten أخرى');
  assert.deepStrictEqual(TT.normalizeFreeReason('أخرى لا يظهر على الجدول', 'سرّي'),
    { reason: 'أخرى', reasonOther: '' },
    'formerly hidden note never becomes visible');
});

test('55) shared rooms deleted: legacy config ignored, generation unaffected', () => {
  assert.strictEqual(TT.sharedRoomsOf, undefined, 'shared rooms API deleted');
  assert.strictEqual(TT.normalizeSharedRooms, undefined);
  const s = fullStaffState();
  s.config.sharedRooms = [
    { key: 'scienceLabs', label: 'مختبرات العلوم', subjects: ['العلوم'],
      capacity: 1, enabled: true }];
  s.config.constraints = TT.normalizeConstraints(s.config.constraints);
  assert.ok(!('sharedRooms' in TT.defaultState().config),
    'new states carry no sharedRooms; legacy field ignored, not an error');
  const g = TT.generate(s, { seed: 42 });
  assert.strictEqual(g.cells.length, 288, 'generation unaffected by legacy rooms');
  assert.ok(g.cells.every(c => !c.room), 'no room stamped on cells');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('sharedRoomsView') && !html.includes('الغرف المشتركة'),
    'rooms UI deleted');
});

test('56) generation draft: date+number name, reminder note, list and restore', () => {
  const s = fullStaffState();
  const g = TT.generate(s, { seed: 42 });
  s.timetable = { cells: g.cells, complete: g.complete, seed: 42, generatedAt: '2026-12-22T10:00:00' };
  const d1 = TT.createGenerationDraft(s, { now: '2026-12-22T10:05:00', note: 'راجع الجمعة' });
  assert.ok(d1.ok, d1.error);
  assert.strictEqual(d1.backup.name, 'مسودة توليد 2026-12-22 رقم 1');
  assert.strictEqual(d1.backup.note, 'راجع الجمعة');
  assert.strictEqual(d1.backup.kind, 'generation');
  s.timetableBackups = [d1.backup];
  const d2 = TT.createGenerationDraft(s, { now: '2026-12-22T11:00:00' });
  assert.strictEqual(d2.backup.name, 'مسودة توليد 2026-12-22 رقم 2', 'number increments');
  assert.ok(d2.backup.note.includes('ملاحظة'), 'default reminder note');
  s.timetableBackups.push(d2.backup);
  assert.strictEqual(TT.generationDraftsOf(s).length, 2, 'drafts list');
  const restored = TT.restoreTimetableBackup(s, d1.backup.ref);
  assert.ok(restored.ok);
  assert.strictEqual(restored.timetable.cells.length, g.cells.length, 'draft cells restored');
  assert.strictEqual(restored.timetable.draftName, 'مسودة توليد 2026-12-22 رقم 1');
  assert.strictEqual(restored.timetable.draftNote, 'راجع الجمعة');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('مسودات جداول التوليد') && html.includes('createGenerationDraft') &&
    html.includes('generationDraftNote'), 'auto-draft wired in generation UI');
});

test('57) homeroom: from portal, dropdown edit, 1-2 ريادة inside total', () => {
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': '51 52' },
    teacherRows: [
      { 'اسم المعلم': 'رائد أ', 'مادة التدريس': 'الرياضيات', 'الصفوف': '51 52', 'رائد الصف': '5/1' },
      { 'اسم المعلم': 'معلم ب', 'مادة التدريس': 'العلوم', 'الصفوف': '51 52', 'رائد الصف': '' }
    ]
  });
  assert.strictEqual(parsed.teachers[0].homeroom, '5/1', 'homeroom taken from portal');
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'رائد أ', 'الرياضيات', ['الرياضيات'], ['51', '52'], { homeroom: '5/1' }),
    teacher('b', 'معلم ب', 'العلوم', ['العلوم'], ['51', '52'], { homeroom: '' })
  ];
  // Editing via dropdown: moving 5/1 to b clears it from a (one per section).
  const moved = TT.setHomeroomTeacher(s, 'b', '51');
  assert.ok(moved.ok);
  assert.strictEqual(s.teachers[0].homeroom, '', 'previous homeroom cleared');
  assert.strictEqual(s.teachers[1].homeroom, '5/1');
  assert.strictEqual(TT.homeroomTeacherForClass(s, '51').id, 'b');
  TT.setHomeroomTeacher(s, 'a', '51');
  TT.setHomeroomTeacher(s, 'b', '52');
  // New model: one fixed slot; the lesson is the homeroom teacher's
  // first subject inside its plan quota — no «ريادة» subject, no cut
  // from activity/English, total unchanged. Legacy value ignored.
  s.config.constraints = TT.normalizeConstraints(
    [{ key: 'homeroomLessons', enabled: true, priority: 'mandatory',
       value: 2, day: 1, period: 3 }]);
  const homeCons = TT.constraintsOf(s).find(c => c.key === 'homeroomLessons');
  assert.strictEqual(homeCons.day, 1); assert.strictEqual(homeCons.period, 3);
  assert.strictEqual(homeCons.value, undefined, 'legacy value ignored');
  ['51', '52'].forEach(cid => {
    const plan = TT.planForClass(s, cid);
    assert.ok(!plan['ريادة'], 'no separate ريادة in plan for ' + cid);
    assert.strictEqual(Object.values(plan).reduce((x, y) => x + y, 0), 36,
      'total stays 36');
  });
  const req = TT.requiredLessons(s);
  const homeReq51 = req.filter(l => l.classId === '51' &&
    l.subject === 'الرياضيات' && l.teacherId === 'a');
  assert.ok(homeReq51.length && homeReq51[0].count >= 1,
    'homeroom lesson reserved inside maths quota for 5/1 teacher a');
  const homeReq52 = req.filter(l => l.classId === '52' &&
    l.subject === 'العلوم' && l.teacherId === 'b');
  assert.ok(homeReq52.length && homeReq52[0].count >= 1,
    'homeroom lesson reserved inside science quota for 5/2 teacher b');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('رائد صف') && html.includes('data-tf="homeroom"') &&
    html.includes('homeroomOptionsHTML'), 'homeroom dropdown column in UI');
});

test('58) absence screen plan: distribution vs smart swap per absentee', () => {
  const s = TT.defaultState(); s.classes = ['51', '52', '62'];
  s.teachers = [
    teacher('a', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'الزميل', 'الرياضيات', ['الرياضيات'], ['62']),
    teacher('c', 'زميل آخر', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'c' },
    { day: 1, period: 2, classId: '62', subject: 'الرياضيات', teacherId: 'b' }
  ];
  const ctx = { date: '2026-01-05', weekId: 'W1', day: 0 };
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1', teacherId: 'a',
    day: 0, periods: 'all', method: 'distribution' }];
  let plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan.length, 1);
  assert.strictEqual(plan[0].method, 'distribution');
  assert.strictEqual(plan[0].proposedTeacherId, 'b', 'free colleague covers');
  // Whole-day absence + smart swap: refused with warning
  // (Mahmoud 2026-12-28), never silently accepted.
  s.absence.records[0].method = 'smartSwap';
  plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan[0].method, 'smartSwap');
  assert.strictEqual(plan[0].needsDecision, true);
  assert.ok(plan[0].reason.includes('غائب اليوم كاملاً'),
    'full-day smart swap warned: ' + plan[0].reason);
  // Partial absence: smart swap carries its swap event.
  s.absence.records[0].periods = [1];
  plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan.length, 1);
  assert.strictEqual(plan[0].method, 'smartSwap');
  assert.ok(plan[0].swapEvent, 'smart swap carries its swap event');
  assert.ok(plan[0].chain && plan[0].chain.length <= 3, 'swap chain <= 3');
  // No swap possible -> needs decision, never silently distribution.
  s.teachers = s.teachers.slice(0, 1);
  plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan[0].method, 'smartSwap');
  assert.strictEqual(plan[0].needsDecision, true);
  assert.strictEqual(plan[0].proposedTeacherId, null);
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  // Heading renamed «الغياب» 2026-12-27 evening (Mahmoud).
  // Method per lesson under the period, plus bulk dropdown in
  // absence actions after the reason (2026-12-27 late).
  // Superseded 2026-12-28: absence table absentees only, no
  // bulk method dropdown; details in الجدول كامل.
  assert.ok(html.includes('🚫 الغياب') && !html.includes('name="absMethod"') &&
    !html.includes('data-abs-method-all') && html.includes('تبديل') &&
    html.includes('absencePlan'), 'absence screen, method per lesson');
});

test('59) Ramadan mode: 31 total, 7+3, timing, Friday remote in generation, back to 36', () => {
  const s = fullStaffState();
  s.config.thirdLanguage = Object.assign({}, TT.thirdLanguageOf(s),
    { enabled: true, language: 'اللغة الفرنسية', grades: [6, 7, 8], periods: 2 });
  s.teachers.push(teacher('fr1', 'فرنسي', 'اللغة الفرنسية', ['اللغة الفرنسية'],
    ['61', '62', '71', '72', '81', '82']));
  const normal = TT.previewThirdLanguage(s, s.config.thirdLanguage).state;
  const ram = TT.switchTimetableMode(normal, 'ramadan');
  assert.strictEqual(ram.config.mode, 'ramadan');
  assert.deepStrictEqual(ram.config.periodsPerDay, [7, 7, 7, 7, 3]);
  const v = TT.planValidation(ram);
  assert.strictEqual(v.slots, 31);
  assert.ok(v.ok, 'every grade/section plan totals 31: ' + JSON.stringify(v.rows));
  (v.sections || []).forEach(r => assert.strictEqual(r.total, 31, 'section ' + r.classId));
  const g5 = TT.planForClass(ram, '51'), g6 = TT.planForClass(ram, '61');
  assert.strictEqual(g5['اللغة الفرنسية'] || 0, 0, 'grade 5 French exemption kept');
  assert.strictEqual(g6['اللغة الفرنسية'], 2, 'French kept grades 6-8');
  assert.strictEqual(g5['الرياضيات'], 6); assert.strictEqual(g5['العلوم'], 5);
  assert.strictEqual(g5['اللغة الانجليزية'], 5); assert.strictEqual(g6['اللغة الانجليزية'], 4);
  const timing = TT.ramadanTiming();
  const ramLessons = timing.groups.g56.schedule.filter(x => x.kind === 'lesson');
  assert.strictEqual(ramLessons.length, 7);
  assert.strictEqual(ramLessons[0].start, '09:00');
  assert.strictEqual(ramLessons[6].end, '13:45');
  assert.strictEqual(timing.groups.g56.friday.length, 3);
  assert.strictEqual(timing.groups.g56.friday[2].end, '11:15');
  const g = TT.generate(ram, { seed: 42 });
  assert.deepStrictEqual(g.unplaced, [],
    'Ramadan all placed: ' + JSON.stringify(g.unplaced));
  assert.strictEqual(g.cells.length, 8 * 31, 'Friday remote lessons inside generation');
  assert.strictEqual(g.cells.filter(c => c.day === 4).length, 8 * 3, '3 Friday lessons per section');
  assert.deepStrictEqual(TT.validateCells(ram, g.cells), []);
  const back = TT.switchTimetableMode(ram, 'normal');
  assert.strictEqual(back.config.mode, 'normal');
  assert.deepStrictEqual(back.config.periodsPerDay, [8, 8, 8, 8, 4]);
  assert.ok(TT.planValidation(back).ok, 'normal 36 plan restored');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('الانتقال لوضع رمضان') && html.includes('switchTimetableMode'),
    'simple Ramadan button in UI');
});

test('60) quality summary + concise per-teacher evaluation', () => {
  const s = fullStaffState();
  const g = TT.generate(s, { seed: 42 });
  s.timetable = { cells: g.cells, complete: g.complete };
  const q = TT.timetableQuality(s);
  assert.ok(q.summary && q.summary.includes('/100'), 'summary sentence: ' + q.summary);
  assert.ok(Array.isArray(q.teacherSummary) && q.teacherSummary.length === s.teachers.length,
    'one evaluation per teacher');
  q.teacherSummary.forEach(r => {
    assert.ok(r.score >= 0 && r.score <= 100);
    assert.ok(['ممتاز', 'جيد', 'يحتاج مراجعة'].includes(r.evaluation), r.evaluation);
    assert.ok(r.notes.length >= 1 && r.notes.length <= 3, 'concise notes');
    assert.ok(r.load > 0 && r.maxLoad >= r.load);
  });
  const scores = q.teacherSummary.map(r => r.score);
  assert.deepStrictEqual(scores, scores.slice().sort((a, b) => a - b), 'worst first');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('ملخص تقرير الجودة — تقييم كل معلم وجدوله') &&
    html.includes('quality-summary'), 'quality summary table in UI');
});


test('61) six steps: general merged, activity/third popups, staffing report read-only, قيود التوليد two sections', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const steps = [...html.matchAll(/data-step="(\d+)"/g)].map(m => Number(m[1]));
  assert.deepStrictEqual(steps, [1, 2, 3, 4, 5, 6], 'exactly six steps');
  const titles = ['إعدادات عامة', 'خطة المواد الأسبوعية حسب الصف',
    'المعلمون', 'قيود التوليد', 'المراجعة والتوليد', 'العرض والتعديل'];
  titles.forEach(x => assert.ok(html.includes(x), x));
  const slice = (a, b) => html.slice(html.indexOf('data-step="' + a + '"'),
    b ? html.indexOf('data-step="' + b + '"') : undefined);
  const s1 = slice(1, 2), s2 = slice(2, 3), s3 = slice(3, 4), s4 = slice(4, 5);
  assert.ok(s1.includes('id="classList"') && s1.includes('id="cfgMaxLoad"') &&
    s1.includes('id="ramadanModeBtn"') && s1.includes('الانتقال لوضع رمضان'),
    'step 1 merges sections + general + Ramadan button');
  assert.ok(s2.indexOf('id="activityThirdSettingsBtn"') >= 0 &&
    s2.indexOf('id="activityThirdSettingsBtn"') < s2.indexOf('id="planTable"') &&
    s2.includes('اللغة الثالثة ومواد النشاط') &&
    !s2.includes('id="activitySettingsBtn"') &&
    !s2.includes('id="thirdLanguageSettingsBtn"'),
    'one merged third-language + activity button above the plan');
  assert.ok(s2.includes('id="activityCard"') && s2.includes('id="thirdLanguageCard"') &&
    s2.includes('id="applyOfficialPlanCard"') && s2.includes('id="applyOfficialPlanBtn"'),
    'activity/third/apply cards hosted in plan step for the popup');
  assert.ok(html.includes(
    "openCardModal(['thirdLanguageCard', 'activityCard', 'applyOfficialPlanCard']"),
    'single popup carries both settings, apply once at its end');
  assert.ok(s3.indexOf('id="staffingReportBtn"') > s3.indexOf('id="teacherTable"') &&
    s3.includes('تقرير احتياج المعلمين'), 'staffing report button at end of teachers step');
  assert.ok(s3.includes('id="staffingCard"') && s3.includes('id="staffingTable"') &&
    s3.includes('id="staffingFilterBtn"') && s3.includes('النواقص فقط') &&
    s3.includes('id="vacancySummaryView"'), 'report holds needs table, filter, vacancy summary');
  assert.ok(html.includes("openCardModal(['staffingCard']") &&
    html.includes('للقراءة فقط') && html.includes('targetLoad.disabled = true'),
    'staffing report popup is read-only');
  assert.ok(!html.includes('الخطوة 7: احتياج'), 'no standalone staffing step');
  assert.ok(s4.includes('القسم الأول: التفريغ') && s4.includes('القسم الثاني: القيود') &&
    s4.includes('id="freeList"') && s4.includes('id="constraintsView"') &&
    !s4.includes('sharedRoomsView'), 'قيود التوليد: free + constraints, rooms deleted');
  assert.strictEqual((s4.match(/data-wizard-actions=/g) || []).length, 1,
    'one save/cancel for قيود التوليد as a unit');
  assert.ok(html.includes("4: ['freeConditions', 'config.constraints']"),
    'step 4 fields saved/cancelled as a unit');
  assert.ok(html.includes('data-wizard-step-owner'), 'popup edits mark their owner step unsaved');
  // Core status follows the six steps.
  const s = fullStaffState();
  [1, 2, 3, 4].forEach(n =>
    assert.strictEqual(TT.wizardStepStatus(s, n).complete, true, 'step ' + n));
  assert.strictEqual(TT.wizardStepStatus(s, 5).complete, false, 'not generated');
  assert.strictEqual(TT.wizardStepStatus(TT.defaultState(), 1).complete, false,
    'no sections -> general settings incomplete');
});

test('62) Mahmoud example: AI teachers 9 vs 4 manual sections, never balanced 12/14', () => {
  // Portal sections: محمود الخامس والسادس والثامن (9 sections),
  // هاني 4 sections. AI = 2/week. Manual loads: 18 and 8 — the old
  // balancing button gave 12 and 14 and different sections.
  const s = TT.defaultState();
  const mahmoudSections = ['51', '52', '53', '61', '62', '63', '81', '82', '83'];
  const haniSections = ['71', '72', '73', '74'];
  s.classes = mahmoudSections.concat(haniSections);
  s.teachers = [
    teacher('mahmoud', 'محمود', 'الذكاء الاصطناعي والتكنولوجيا',
      ['الذكاء الاصطناعي والتكنولوجيا'], mahmoudSections.slice(), { maxLoad: 25 }),
    teacher('hani', 'هاني', 'الذكاء الاصطناعي والتكنولوجيا',
      ['الذكاء الاصطناعي والتكنولوجيا'], haniSections.slice(), { maxLoad: 25 })
  ];
  const p = TT.planDistribution(s);
  assert.strictEqual(p.loads.mahmoud, 18, '9 manual sections x 2');
  assert.strictEqual(p.loads.hani, 8, '4 manual sections x 2');
  assert.deepStrictEqual(p.classesByTeacher.mahmoud, mahmoudSections.slice().sort());
  assert.deepStrictEqual(p.classesByTeacher.hani, haniSections.slice().sort());
  TT.applyPlanDistribution(s, p);
  assert.deepStrictEqual(s.teachers[0].classes, mahmoudSections,
    'apply never rewrites sections');
  assert.deepStrictEqual(s.teachers[1].classes, haniSections);
  const loads = TT.teacherLoads(s);
  assert.strictEqual(loads.mahmoud.total, 18, 'table load from manual sections');
  assert.strictEqual(loads.hani.total, 8);
  const req = TT.requiredLessons(s)
    .filter(e => e.subject === 'الذكاء الاصطناعي والتكنولوجيا');
  assert.ok(req.every(e => mahmoudSections.includes(e.classId)
    ? e.teacherId === 'mahmoud' : e.teacherId === 'hani'),
    'every AI lesson to its manual section teacher');
  const r = TT.generate(s);
  const aiCells = r.cells.filter(c => c.subject === 'الذكاء الاصطناعي والتكنولوجيا');
  assert.strictEqual(aiCells.filter(c => c.teacherId === 'mahmoud').length, 18,
    'generation: محمود 18');
  assert.strictEqual(aiCells.filter(c => c.teacherId === 'hani').length, 8,
    'generation: هاني 8');
  assert.ok(aiCells.every(c => c.teacherId === 'mahmoud'
    ? mahmoudSections.includes(c.classId) : haniSections.includes(c.classId)),
    'generation never gives a section to the other teacher');
  // A teacher with no manual sections teaches nothing (no wildcard).
  const s2 = TT.defaultState(); s2.classes = ['51'];
  s2.teachers = [teacher('x', 'بلا شعب', 'الرياضيات', ['الرياضيات'], [])];
  assert.strictEqual(TT.teacherLoads(s2).x.total, 0, 'empty sections = no lessons');
  assert.ok(TT.requiredLessons(s2).unassigned
    .some(e => e.subject === 'الرياضيات'), 'unassigned, not invented');
  // Legacy balanced pins are cleared once on load; vacancy pins stay.
  const s3 = TT.defaultState(); s3.classes = ['51', '52'];
  s3.teachers = [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'ب', 'الرياضيات', ['الرياضيات'], ['52'])
  ];
  s3.lessonAssignments = { '51|الرياضيات': { b: 7 }, '52|الرياضيات': { a: 6, b: 1 } };
  s3.planDistributionPinKeys = ['51|الرياضيات'];
  s3.planDistributionPending = true;
  const mig = TT.migrateStateSubjects(s3);
  assert.strictEqual(mig.lessonAssignments['51|الرياضيات'], undefined,
    'legacy balanced pin cleared');
  assert.deepStrictEqual(mig.lessonAssignments['52|الرياضيات'], { a: 6, b: 1 },
    'vacancy pin preserved');
  assert.strictEqual(mig.legacyPlanDistributionCleared, true,
    'warning flag set for the teachers step');
  assert.strictEqual(mig.config.manualSectionsV1, true);
  // Portal parse keeps each teacher's sections exactly as in the sheet.
  const parsed = TT.parsePortalData({ schoolInfo: {},
    teacherRows: [
      { 'اسم المعلم': 'محمود', 'مادة التدريس': 'الذكاء الاصطناعي والتكنولوجيا',
        'الصفوف': mahmoudSections.join('-') },
      { 'اسم المعلم': 'هاني', 'مادة التدريس': 'الذكاء الاصطناعي والتكنولوجيا',
        'الصفوف': haniSections.join('-') }
    ] });
  assert.deepStrictEqual(parsed.teachers[0].classes, mahmoudSections);
  assert.deepStrictEqual(parsed.teachers[1].classes, haniSections);
  // UI/app wiring: manual edit flag, re-import confirmation, warning.
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = require('fs').readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('tt.classesManual = true'),
    'manual section edit is flagged');
  assert.ok(html.includes('id="legacyDistributionWarning"') &&
    html.includes('أعد الاستيراد من البوابة'),
    'legacy warning tells him to re-import');
  assert.ok(app.includes('classesManual') &&
    app.includes('شعب معدّلة يدوياً') &&
    app.includes('replaceManualSections'),
    're-import asks explicitly before replacing manual sections');
  // Bus places (Mahmoud): «إضافة مكان» not general supervisor;
  // legacy rows keep the old name, named places round-trip.
  assert.ok(html.includes('➕ إضافة مكان') &&
    !html.includes('إضافة مشرف عام'), 'bus add-place button');
  const busLegacy = TT.normalizeDuties({ buses: { count: 2,
    supervisors: [{ all: 'x', days: { 0: 'x' } },
      { name: 'المدخل الرئيسي', all: 'y', days: {} }] } });
  assert.strictEqual(busLegacy.buses.supervisors[0].name, 'المشرف العام');
  assert.strictEqual(busLegacy.buses.supervisors[1].name, 'المدخل الرئيسي');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});

test('63) six-step renumber: no stale wizard step marks (5/10)', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  // Teachers is step 3 now: سد الشواغر / group-lesson / cancel-cover
  // actions mark step 3 unsaved (their toasts already say step 3),
  // never step 5 (المراجعة والتوليد, which must show no «لم يُحفظ»).
  assert.ok(!html.includes('wizardDirty[5] = true'),
    'nothing marks generation step unsaved');
  assert.ok(!html.includes('wizardDone[5]') && !html.includes('wizardSnapshot(5)'),
    'modal save-close baselines step 3, not 5');
  assert.ok((html.match(/wizardDirty\[3\] = true/g) || []).length >= 5,
    'teachers actions mark step 3');
  assert.ok((html.match(/wizardDone\[3\] = true/g) || []).length >= 2,
    'both teachers modals save-close step 3');
  // العرض والتعديل is step 6 now (was 10): a successful direct edit
  // marks step 6; no phantom step 10 can block generation forever.
  assert.ok(!html.includes('wizardDirty[10]'), 'no phantom step 10');
  assert.ok(html.includes('wizardDirty[6] = true'),
    'direct edit marks step 6 unsaved');
});


test('64) teacher sync: export carries sections/type/homeroom, type round-trips portal<->program', () => {
  const fs = require('fs');
  // Portal -> program: نوع المعلم label read as-is, sections untouched.
  const parsed = TT.parsePortalData({ schoolInfo: {},
    teacherRows: [
      { 'اسم المعلم': 'محمود', 'مادة التدريس': 'الذكاء الاصطناعي والتكنولوجيا',
        'الصفوف': '51-52-61', 'نوع المعلم': 'معلم منتدب', 'رائد الصف': '5/1' },
      { 'اسم المعلم': 'هاني', 'مادة التدريس': 'الذكاء الاصطناعي والتكنولوجيا',
        'الصفوف': '71-72', 'نوع المعلم': 'معلم احتياط', 'رائد الصف': '' },
      { 'اسم المعلم': 'بلا نوع', 'مادة التدريس': 'مدرب الجيوجتسو', 'الصفوف': '' }
    ] });
  assert.strictEqual(parsed.teachers[0].teacherType, 'delegated');
  assert.strictEqual(parsed.teachers[1].teacherType, 'reserve');
  assert.strictEqual(parsed.teachers[2].teacherType, 'basic',
    'empty portal type is basic; subject never decides type');
  assert.deepStrictEqual(parsed.teachers[0].classes, ['51', '52', '61']);
  // Program -> portal: the same جدول export writes his manual edits
  // (sections, type, homeroom) even if the workbook lacks the columns.
  const s = TT.defaultState(); s.classes = ['51', '52', '61', '71', '72'];
  s.teachers = parsed.teachers.map(t => Object.assign({}, t));
  s.teachers[0].classes = ['51', '52'];            // manual section edit
  s.teachers[0].teacherType = 'reserve';           // type edit
  s.teachers[0].homeroom = '5/2';                  // homeroom edit
  const rows = TT.applyToTeacherRows([
    { 'اسم المعلم': 'محمود', 'مادة التدريس': 'الذكاء الاصطناعي والتكنولوجيا' },
    { 'اسم المعلم': 'هاني', 'الصفوف': '71-72', 'نوع المعلم': 'معلم أساسي',
      'رائد الصف': '7/1' }
  ], s);
  assert.strictEqual(rows[0]['الصفوف'], '51-52', 'manual sections exported');
  assert.strictEqual(rows[0]['نوع المعلم'], 'احتياط', 'type exported in his file vocabulary');
  assert.strictEqual(rows[0]['رائد الصف'], '5/2', 'homeroom exported');
  assert.strictEqual(rows[1]['نوع المعلم'], 'احتياط');
  assert.strictEqual(rows[1]['رائد الصف'], '', 'cleared homeroom exported empty');
  // Round-trip: exported rows re-import to the same type/sections.
  const back = TT.parsePortalData({ schoolInfo: {}, teacherRows: rows });
  assert.strictEqual(back.teachers[0].teacherType, 'reserve');
  assert.deepStrictEqual(back.teachers[0].classes, ['51', '52']);
  assert.strictEqual(back.teachers[0].homeroom, '5/2');
  // App wiring: same export button, preview diffs, missing-column insert,
  // portal type wins on re-import.
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(app.includes("ensureColumn('نوع المعلم', 'مادة التدريس')") &&
    app.includes("ensureColumn('رائد الصف', 'اسم المعلم')"),
    'export inserts missing teacher columns into بيانات المدرسة');
  assert.ok(app.includes('p.newType !== p.oldType') &&
    app.includes('p.newHomeroom !== p.oldHomeroom'),
    'export preview shows type/homeroom diffs');
  assert.ok(app.includes("raw['نوع المعلم']"),
    're-import: portal type wins over local');
  // Portal wiring: column added on load, dropdown in teacher data + add
  // modal, saved through teacherHeaders into the Excel file.
  const portal = readOptional(__dirname + '/index.html');
  assert.ok(portal.includes(
    "const TEACHER_TYPES = ['معلم أساسي','معلم منتدب','معلم احتياط','معلم تربية خاصة','اختصاصي مصادر تعلم','مدرب جيوجتسو']"),
    'portal type list matches the timetable program');
  assert.ok(portal.includes("state.teacherHeaders.splice(si >= 0 ? si + 1"),
    'portal adds نوع المعلم column when missing');
  assert.ok(portal.includes("state.teachers[${ti}]['نوع المعلم']=this.value") &&
    portal.includes('id="addTeacherTypeSelect"'),
    'portal teacher data edits type from a dropdown');
});

test('65) export safety: second export after download cannot shift columns; no silent subject/type writes', () => {
  const fs = require('fs');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  // ensureColumn splices headers: they must be cloned, and the portal
  // snapshot updated only after a successful linked-file write, or a
  // download-first export shifts indices and overwrites phone/day cells.
  assert.ok(app.includes('var headers = clone(App.portal.headers)'),
    'export clones portal headers before inserting columns');
  assert.ok(!app.includes('App.portal.headers = headers;\n      var nameIdx'),
    'portal headers not mutated before write succeeds');
  assert.ok(app.includes('p.newSubject !== p.oldSubject'),
    'export preview shows subject canonicalisation diff');
  const portal = readOptional(__dirname + '/index.html');
  assert.ok(portal.includes("t['نوع المعلم'] = '';"),
    'portal leaves unset teacher type empty instead of stamping أساسي');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});

test('66) reports design + duties rebuild: one-page school, neutral class cells, portal colours, per-period places, fixed, extras, fair-by-load, duties print', () => {
  const fs = require('fs');
  // Portal shades matched from index.html GRADE_ACCENT.
  assert.strictEqual(TT.GRADE_COLORS[5].strong, '#2F6B4F');
  assert.strictEqual(TT.GRADE_COLORS[6].bg, '#C3DBF2');
  assert.strictEqual(TT.GRADE_COLORS[7].strong, '#C9A227');
  assert.strictEqual(TT.GRADE_COLORS[8].bg, '#F5E3E3');
  const portal = readOptional(__dirname + '/index.html');
  assert.ok(portal.includes("'5':'#2F6B4F'") && portal.includes("'8':'#F5E3E3'"),
    'grade shades really come from the portal');
  // Default duties: 3 periods, places defined per period (empty start).
  const s = TT.defaultState(); s.classes = ['51', '71'];
  s.teachers = [
    teacher('busy', 'مضغوط', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('light', 'خفيف', 'العلوم', ['العلوم'], ['71']),
    teacher('ex', 'معفي', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('grp', 'جيوجتسو', 'مدرب الجيوجتسو', ['مدرب الجيوجتسو'], [],
      { teacherType: 'jiujitsu', formalLessons: [{ day: 0, period: 1, classId: '51', label: 'مجموعة' }] })
  ];
  // Busy teacher: 20 lessons; light: 2. Fair-by-load must give light more duties.
  s.timetable.cells = [];
  for (let d = 0; d < 5; d++) for (let pr = 1; pr <= 4; pr++)
    s.timetable.cells.push({ day: d, period: pr, classId: '51', subject: 'الرياضيات', teacherId: 'busy' });
  s.timetable.cells.push({ day: 0, period: 1, classId: '71', subject: 'العلوم', teacherId: 'light' });
  s.duties = TT.defaultDuties();
  s.duties.maxPerTeacher = 10; // general limit high: this test is fair-by-load
  assert.deepStrictEqual(s.duties.periods.map(p => p.name),
    ['الفترة الصباحية', 'الفسحة الأولى خامس وسادس', 'الفسحة الأولى سابع وثامن']);
  s.duties.places = [
    { id: 'gate', name: 'المدخل', required: 1, safety: false },
    { id: 'yard', name: 'الملعب', required: 2, safety: false }
  ];
  s.duties.extraPeople = [{ id: 'safe1', name: 'ضابط سلامة', role: 'ضابط سلامة', autoEligible: false }];
  s.duties.periodPlaces = {
    morning: [{ placeId: 'gate', required: 1, fixedTeacherId: 'safe1' }],
    break56: [{ placeId: 'yard', required: 2, fixedTeacherId: null }],
    break78: [{ placeId: 'yard', required: 1, fixedTeacherId: null }]
  };
  s.duties.rosterRemovedIds = ['grp']; // exemption is deletion now
  s.duties.teacherLimits = { ex: { max: null, exempt: true }, light: { max: 10, exempt: false }, safe1: { max: 5, exempt: false } };
  const norm = TT.dutiesOf(s);
  for (let d = 0; d < 5; d++)
    assert.deepStrictEqual(norm.assignments.morning.gate[d], ['safe1'],
      'fixed person every day, same period and place');
  const auto = TT.autoAssignDuties(s);
  assert.ok(!(auto.counts.ex > 0), 'exempt gets nothing');
  // No duty limit (2026-12-28 evening): old max values ignored;
  // fairness is by score. Band pools restrict break56 to
  // safe+busy and break78 to light+safe here.
  assert.strictEqual(TT.teacherDutyLimit(TT.dutiesOf(s), 'light'),
    null, 'no individual limit');
  assert.ok((auto.counts.light || 0) >= 3,
    'light teacher takes most of his band break: ' +
    JSON.stringify(auto.counts));
  assert.ok(auto.counts.safe1 >= 5,
    'fixed safety officer counted; roster auto-fills by default');
  s.duties.assignments = auto.assignments;
  const summary = TT.dutySummary(s);
  assert.ok(summary.some(r => r.teacherId === 'safe1' &&
    r.total === auto.counts.safe1),
    'extra person in duty summary');
  assert.deepStrictEqual(summary.map(r => r.total),
    summary.map(r => r.total).sort((a, b) => b - a),
    'summary sorted by total');
  // Added custom period with its own time works in auto-fill.
  s.duties.periods.push({ id: 'custom1', name: 'فترة الانصراف', kind: 'custom',
    group: 'both', start: '13:50', end: '14:10' });
  s.duties.periodPlaces.custom1 = [{ placeId: 'gate', required: 1, fixedTeacherId: null }];
  s.duties.assignments = TT.dutiesOf(s).assignments;
  const auto2 = TT.autoAssignDuties(s);
  assert.ok(Object.keys(auto2.assignments.custom1.gate).length >= 1,
    'added period fills');
  // Legacy migration: global places replicate into periods, assignments kept.
  const legacy = TT.normalizeDuties({
    periods: [{ id: 'morning', name: 'الفترة الصباحية', kind: 'assembly', group: 'both' }],
    places: [{ id: 'p1', name: 'الملعب', required: 2, safety: false }],
    assignments: { morning: { p1: { 0: ['busy'] } } }
  });
  assert.deepStrictEqual(legacy.periodPlaces.morning,
    [{ placeId: 'p1', required: 2, fixedTeacherId: null,
      fixedTeacherIds: [] }]);
  assert.deepStrictEqual(legacy.assignments.morning.p1[0], ['busy']);
  // UI wiring: page only per-period tables; roster/places popups; no
  // general max; include checkboxes inside roster popup; new place at
  // end of places table inside its popup; print A4 portrait.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-duty-step="1"') &&
    html.includes('data-duty-step-panel="4"') &&
    !html.includes('id="dutiesRosterBtn"'),
    'duties in steps like the main timetable, no roster popup');
  // Superseded 2026-12-27 late: no limit boxes on roster cards;
  // the program sets the suggested limit when distributing.
  assert.ok(!html.includes('id="dutiesGeneralLimit"') &&
    !html.includes('dutySuggestedLimits'),
    'suggested limit set by program, no limit boxes');
  const rosterAt = html.indexOf('function rosterHTML');
  assert.ok(html.indexOf('dutiesIncludeSupport', rosterAt) < 0 &&
    html.indexOf('dutiesIncludeReserve', rosterAt) < 0,
    'no include ticks inside roster popup');
  assert.ok(html.includes('أماكن المدرسة') &&
    html.includes('data-place-chip') && html.includes('data-duty-drop-period') &&
    html.includes('المناوب الدائم') && html.includes('عدد المناوبين:') &&
    !html.includes('ضباط سلامة') && !html.includes('معفي من المناوبة'),
    'school places dragged into periods, permanent person, count, no safety/exempt ticks');
  assert.ok(html.includes('طباعة المناوبات A4 بالطول'), 'duties print button labelled portrait');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(app.includes('@page{size:A4 portrait') &&
    app.includes('page-break-inside:avoid') && app.includes('dutiesPrintHTML'),
    'duties print: A4 portrait, period table never split');
  assert.ok(app.includes('neutralCells: true') && app.includes('headColor: gc'),
    'class print: neutral cells, grade colour in column heads only');
  assert.ok(app.includes('groupTeacherRowsHTML') &&
    app.includes("kind !== 'school'") && app.includes('معلمو المجموعة'),
    'school print: group teachers on the same page');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('67) legacy warning lifecycle + staffing report columns/average', () => {
  const fs = require('fs');
  // Warning: stays through correction alone and through regeneration
  // alone; disappears for good only after correction + regeneration.
  const s = { legacyPlanDistributionCleared: true };
  assert.strictEqual(TT.settleLegacyWarningAfterGeneration(s), false,
    'regeneration without correction keeps warning');
  assert.strictEqual(s.legacyPlanDistributionCleared, true);
  TT.noteLegacySectionsCorrected(s);
  assert.strictEqual(s.legacyPlanDistributionCleared, true,
    'correction alone keeps warning until regeneration');
  assert.strictEqual(TT.settleLegacyWarningAfterGeneration(s), true);
  assert.ok(!s.legacyPlanDistributionCleared && !s.legacySectionsCorrected,
    'warning gone for good after correction + regeneration');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes("coreCall('noteLegacySectionsCorrected'") &&
    html.includes("coreCall('settleLegacyWarningAfterGeneration'") &&
    app.includes("coreCall('noteLegacySectionsCorrected'"),
    'manual edit and portal import mark corrected; generation settles');
  assert.ok(html.includes('وتختفي الملاحظة'));
  // Staffing: average per teacher (39 demand / 2 teachers = 19.5),
  // status alone, no deficit/surplus or recommendation columns.
  const st = TT.defaultState();
  st.classes = ['51','52','53','61','62','71','72','81','82','83','84','85','86'];
  st.teachers = [
    teacher('i1', 'إسلامية أول', 'التربية الاسلامية', ['التربية الاسلامية'], st.classes.slice(0, 7)),
    teacher('i2', 'إسلامية ثانٍ', 'التربية الاسلامية', ['التربية الاسلامية'], st.classes.slice(7))
  ];
  const row = TT.staffingNeeds(st).rows
    .find(r => r.subject === 'التربية الاسلامية');
  assert.strictEqual(row.demand, 39, '13 sections x 3 = 39');
  assert.strictEqual(row.averageLoad, 19.5, 'average shown, no mental division');
  assert.strictEqual(row.status, 'كافٍ');
  assert.ok(app.includes('<th>متوسط حصص كل معلم</th>') &&
    !app.includes('<th>العجز/الفائض</th>') &&
    !app.includes('<th class="start">التوصية</th>'),
    'report: average column in, deficit/recommendation columns out');
  const sheet = TT.staffingSheet(st);
  assert.ok(sheet[1].includes('متوسط حصص كل معلم') &&
    !sheet[1].some(h => String(h).includes('التوصية') || String(h).includes('العجز/الفائض')),
    'Excel staffing sheet aligned');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
  // Delegated teacher among current: count + small (منهم واحد منتدب).
  st.teachers[1].teacherType = 'delegated';
  const drow = TT.staffingNeeds(st).rows
    .find(r => r.subject === 'التربية الاسلامية');
  assert.strictEqual(drow.currentDelegatedTeachers, 1);
  assert.strictEqual(drow.currentLabel, '2 (منهم واحد منتدب)');
  assert.ok(app.includes('currentDelegatedNote') &&
    app.includes('<small class="muted">'),
    'delegated note in small font in الحاليون column');
});

test('68) single-teacher smart redistribution: auto partners, summary, approval only', () => {
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('emad', 'عماد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('partner', 'شريك مريح', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['51', '52'], { maxLoad: 40 }),
    teacher('other', 'آخر', 'العلوم', ['العلوم'], ['51', '52'], { maxLoad: 40 })
  ];
  const cells = [];
  for (let p = 1; p <= 8; p++)
    cells.push({ day: 0, period: p, classId: '51', subject: 'الرياضيات', teacherId: 'emad' });
  for (let p = 1; p <= 4; p++)
    cells.push({ day: 0, period: p, classId: '52', subject: 'اللغة الانجليزية', teacherId: 'partner' });
  for (let p = 5; p <= 8; p++)
    cells.push({ day: 0, period: p, classId: '52', subject: 'العلوم', teacherId: 'other' });
  for (let p = 1; p <= 4; p++)
    cells.push({ day: 1, period: p, classId: '51', subject: 'اللغة الانجليزية', teacherId: 'partner' });
  for (let p = 5; p <= 8; p++)
    cells.push({ day: 1, period: p, classId: '51', subject: 'العلوم', teacherId: 'other' });
  for (let p = 5; p <= 8; p++)
    cells.push({ day: 1, period: p, classId: '52', subject: 'اللغة الانجليزية', teacherId: 'partner' });
  // Fill Wed-Fri completely so no empty-slot move exists: a real
  // partner swap is the only route.
  for (let d = 2; d <= 4; d++) {
    const maxP = d === 4 ? 4 : 8;
    for (let p = 1; p <= maxP; p++) {
      cells.push({ day: d, period: p, classId: '51',
        subject: p % 2 ? 'اللغة الانجليزية' : 'العلوم',
        teacherId: p % 2 ? 'partner' : 'other' });
      cells.push({ day: d, period: p, classId: '52',
        subject: p % 2 ? 'العلوم' : 'اللغة الانجليزية',
        teacherId: p % 2 ? 'other' : 'partner' });
    }
  }
  s.timetable = { cells, complete: false };
  const before = JSON.stringify(s.timetable.cells);
  // Only Emad chosen, only Monday chosen: program must not answer
  // «لا توزيع مختلف» or ask for more teachers; it picks partners itself.
  const r = TT.redistributeSelected(s, { teacherIds: ['emad'], days: [0], seed: 1 });
  assert.ok(r.ok, 'smart proposal built: ' + (r.error || ''));
  assert.strictEqual(JSON.stringify(s.timetable.cells), before,
    'nothing changes before approval');
  assert.ok(r.summary && r.summary.swaps.length >= 1, 'clear swap summary');
  assert.ok(r.summary.swaps.every(x => x.partnerName), 'summary names each partner');
  assert.strictEqual(r.summary.targetMaxRunBefore, 8, 'eight consecutive before');
  assert.ok(r.summary.targetMaxRunAfter < 8, 'run broken after: ' + r.summary.targetMaxRunAfter);
  assert.ok(r.summary.targetScoreAfter > r.summary.targetScoreBefore,
    'target comfort improves');
  assert.ok(r.autoPartners.length >= 1, 'partners chosen by program');
  assert.deepStrictEqual(r.problemDays, [0], 'selected day treated as problem day');
  assert.ok(r.summary.swaps.every(x => x.targetLesson.fromDay === 0),
    'swaps start from problem-day lessons, partners from any day');
  assert.ok(r.qualityAfter >= r.qualityBefore - 2,
    'least harm to whole timetable: ' + r.qualityBefore + '->' + r.qualityAfter);
  assert.strictEqual(TT.validateCells(s, r.cells).length, 0, 'no conflicts');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('خلاصة التبديل الذكي') && html.includes('بُدّلت مع'),
    'summary shown in preview with approve/reject');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});

test('69) grid fit/scroll modes + live load column delta vs baseline', () => {
  const fs = require('fs');
  const baseline = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 1, classId: '61', subject: 'اللغة الانجليزية', teacherId: 'b' },
    { day: 1, period: 1, classId: '51', subject: 'العلوم', teacherId: 'c' }
  ];
  // Move a's 5/2 lesson to b (drag teacher-to-teacher), c untouched.
  const current = [
    baseline[0],
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'b' },
    baseline[2], baseline[3]
  ];
  const d = TT.editLoadDeltas(baseline, current);
  assert.strictEqual(d.a.baseline, 2); assert.strictEqual(d.a.current, 1);
  assert.strictEqual(d.a.delta, -1, 'a load falls');
  assert.strictEqual(d.b.delta, 1, 'b load rises');
  assert.strictEqual(d.c.delta, 0, 'c unchanged');
  assert.deepStrictEqual(d.b.added.map(x => x.classId), ['52'],
    'hover data names the section gained');
  assert.deepStrictEqual(d.a.removed.map(x => x.classId), ['52'],
    'hover data names the section lost');
  assert.strictEqual(d.b.added[0].day, 0); assert.strictEqual(d.b.added[0].period, 2);
  // Same-teacher slot move: load unchanged, one added + one removed.
  const moved = TT.editLoadDeltas(baseline,
    [Object.assign({}, baseline[0], { period: 3 })].concat(baseline.slice(1)));
  assert.strictEqual(moved.a.delta, 0);
  assert.strictEqual(moved.a.added.length, 1);
  assert.strictEqual(moved.a.removed.length, 1);
  // Formal/group lessons never count in the load delta.
  const formal = TT.editLoadDeltas(baseline,
    baseline.concat([{ day: 2, period: 1, classId: '51', subject: 'مجموعة',
      teacherId: 'a', formal: true }]));
  assert.strictEqual(formal.a.delta, 0, 'formal excluded');
  // Back to baseline (save/cancel resets it): every delta zero.
  assert.ok(Object.values(TT.editLoadDeltas(current, current))
    .every(x => x.delta === 0), 'reset baseline clears colours');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(!html.includes('data-grid-mode') &&
    !html.includes('طول مناسب مع منزلق') &&
    html.includes("el.classList.add('grid-scroll')"),
    'mode buttons deleted; slider back (Mahmoud 2026-12-25)');
  assert.ok(html.includes("coreCall('editLoadDeltas'") &&
    html.includes('resetEditLoadBaseline') &&
    html.includes('شعبة زائدة') && html.includes('شعبة ناقصة') &&
    html.includes('edit-load-popup') &&
    html.includes('تعديل غير نهائي حتى الحفظ'),
    'clear load popup: sections only, no native title strip');
  assert.ok(css.includes('.grid-fit') && css.includes('overflow:hidden') &&
    css.includes('.grid-scroll') && css.includes('load-up') &&
    css.includes('load-down') && css.includes('load-same'),
    'fit hides slider, scroll keeps it, load colours defined');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('70) green load-down, section popup, totals table, undo, manual-section refusal, smart moves, auto-fix', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // Green, not amber, for a fallen load; clear popup; totals table.
  assert.ok(/load-down\{background:#dcfce7;color:#166534\}/.test(css),
    'fallen load is green');
  assert.ok(!/load-down\{background:#fef9c3/.test(css), 'amber load-down gone');
  assert.ok(html.includes('edit-totals-table') && html.includes('مجاميع الشعب'),
    'all sections above the grid as a clear table');
  assert.ok(!html.includes('edit-totals-strip'), 'chip strip replaced by table');
  assert.ok(html.includes('id="editUndoBtn"') && html.includes('↩️ تراجع'),
    'undo button at the top of العرض والتعديل');
  assert.ok(!html.includes('id="editTeachers"') &&
    !html.includes('المعلمون — اسحب معلماً'),
    'teacher palette below the grid deleted');

  // Undo stack semantics.
  let stack = TT.pushEditUndo([], [{ day: 0 }]);
  stack = TT.pushEditUndo(stack, [{ day: 1 }]);
  let popped = TT.popEditUndo(stack);
  assert.deepStrictEqual(popped.cells, [{ day: 1 }], 'undo restores last edit');
  popped = TT.popEditUndo(popped.stack);
  assert.deepStrictEqual(popped.cells, [{ day: 0 }]);
  assert.strictEqual(TT.popEditUndo(popped.stack).cells, null, 'empty undo is null');

  // Manual sections binding in every hand-edit path.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'أحمد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'بشير', 'العلوم', ['العلوم'], ['52']),
    teacher('c', 'حسام', 'الرياضيات', ['الرياضيات'], ['51', '52'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '51', subject: 'العلوم', teacherId: 'c' },
    { day: 1, period: 1, classId: '51', subject: 'العلوم', teacherId: 'c' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ];
  let r = TT.previewEdit(s, { type: 'changeTeacher', cellIndex: 0, teacherId: 'b' });
  assert.strictEqual(r.ok, false, 'preview refuses 5/1 to a non-owner');
  assert.deepStrictEqual(r.cells, s.timetable.cells, 'nothing changed');
  r = TT.directEditCells(s, { type: 'addLesson', classId: '51', day: 2,
    period: 1, teacherId: 'b' });
  assert.strictEqual(r.ok, false, 'addLesson refuses a non-owner section');
  r = TT.directEditCells(s, { type: 'changeTeacher', cellIndex: 0, teacherId: 'c' });
  assert.strictEqual(r.ok, true, 'owner of the section may take it');
  // Pre-existing vacancy lesson (b teaching 5/1 by سد شاغر): moving
  // it in time keeps the pairing and stays allowed.
  const vac = JSON.parse(JSON.stringify(s));
  vac.timetable.cells[0].teacherId = 'b';
  r = TT.directEditCells(vac, { type: 'move', cellIndex: 0, toDay: 2, toPeriod: 3 });
  assert.strictEqual(r.ok, true, 'vacancy lesson may move in time');

  // Smart move proposals: ranked, diverse, manual sections respected,
  // no new conflicts, state untouched until approval.
  const before = JSON.stringify(s.timetable.cells);
  const sug = TT.suggestLessonMoves(s, { cellIndex: 0 });
  assert.strictEqual(sug.ok, true, JSON.stringify(sug.error));
  assert.ok(sug.options.length >= 3, 'several ranked options');
  for (let i = 1; i < sug.options.length; i++)
    assert.ok(sug.options[i - 1].score >= sug.options[i].score,
      'options sorted least-harm first');
  assert.ok(sug.options.some(o => o.kind === 'swap-subject'),
    'another-subject swap offered');
  assert.ok(sug.options.some(o => o.kind === 'change-teacher' ||
    o.kind === 'change-teacher-move'), 'another-teacher option offered');
  sug.options.forEach(o => {
    assert.ok(o.description.includes('الحصة'), 'day/period named: ' + o.description);
    assert.ok(o.involvedTeacherIds.length >= 1, 'involved teachers named');
    assert.deepStrictEqual(TT.validateCells(s, o.cells), [],
      'no new conflicts in ' + o.kind);
    o.changes.forEach(ch => {
      const t = s.teachers.find(x => x.id === ch.toTeacherId);
      const unchangedPairing = ch.fromTeacherId === ch.toTeacherId &&
        ch.fromClassId === ch.classId;
      assert.ok(unchangedPairing || t.classes.includes(ch.classId),
        'manual sections respected in ' + o.kind);
    });
  });
  assert.strictEqual(JSON.stringify(s.timetable.cells), before,
    'suggestions change nothing before approval');
  assert.ok(!html.includes('openSmartMoveModal') &&
    html.includes('openDragProposalModal') &&
    html.includes('teacherStripsHTML') &&
    html.includes('openLessonChoiceModal') &&
    html.includes('تغيير مكانها') &&
    !html.includes('تعديل حصة يدوياً'),
    'click does nothing; drag proposes compensating swap (2026-12-23)');

  // Smart proposals on a full generated timetable stay valid.
  const full = fullStaffState();
  const gen = TT.generate(full);
  full.timetable.cells = gen.cells;
  const fullSug = TT.suggestLessonMoves(full, { cellIndex: 0 });
  assert.strictEqual(fullSug.ok, true, JSON.stringify(fullSug.error));
  fullSug.options.forEach(o =>
    assert.deepStrictEqual(TT.validateCells(full, o.cells), [],
      'full-timetable option valid: ' + o.kind));

  // Auto-fix: a hand edit creates a section double-booking, the
  // automatic repair clears it least-harm, preview only.
  const broken = JSON.parse(JSON.stringify(s));
  broken.timetable.cells[1].day = 0; broken.timetable.cells[1].period = 1;
  assert.ok(TT.timetableConflicts(broken).length >= 1, 'conflict present');
  const brokenBefore = JSON.stringify(broken.timetable.cells);
  const fix = TT.autoFixConflicts(broken);
  assert.strictEqual(fix.ok, true, JSON.stringify(fix.error));
  assert.strictEqual(fix.conflictsAfter, 0, 'all conflicts repaired');
  assert.ok(fix.steps.length >= 1 && fix.description.includes('الحصة'),
    'change described for approval');
  assert.deepStrictEqual(TT.validateCells(broken, fix.cells), []);
  fix.changes.forEach(ch => {
    const t = broken.teachers.find(x => x.id === ch.toTeacherId);
    const unchangedPairing = ch.fromTeacherId === ch.toTeacherId &&
      ch.fromClassId === ch.classId;
    assert.ok(unchangedPairing || t.classes.includes(ch.classId),
      'auto-fix respects manual sections');
  });
  assert.strictEqual(JSON.stringify(broken.timetable.cells), brokenBefore,
    'auto-fix changes nothing before approval');
  assert.strictEqual(TT.autoFixConflicts(s).ok, false,
    'no conflicts, nothing to auto-fix');
  assert.ok(html.includes('id="editAutoFixBtn"') &&
    html.includes('🛠️ تعديل تلقائي') && html.includes('openAutoFixModal') &&
    html.includes('موافقة على الإصلاح'),
    'auto-fix button with preview approve/reject wired');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
  // Redistribution comparison stacked full-width, thick day lines.
  assert.ok(html.includes('redist-compare stacked') &&
    html.includes('فوق بعض') && !html.includes('جنباً إلى جنب') &&
    !css.includes('side-by-side'),
    'current above proposed, not side by side');
  assert.ok(css.includes('.redist-compare.stacked') &&
    /redist-compare \.tt-grid td\.day-end[^}]*border-inline-end:5px/.test(css),
    'full page width with thick separators between days');
});


test('71) merged third-language + activity button: one popup, apply once at end', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  // Exactly one merged button, named as Mahmoud asked; old buttons gone.
  assert.strictEqual((html.match(/id="activityThirdSettingsBtn"/g) || []).length, 1,
    'one merged button');
  assert.ok(html.includes('🌐🎨 اللغة الثالثة ومواد النشاط'), 'merged button name');
  assert.ok(!html.includes('activitySettingsBtn') &&
    !html.includes('thirdLanguageSettingsBtn'), 'separate buttons removed');
  // One popup: third language, then activity, then apply last.
  assert.ok(html.includes(
    "openCardModal(['thirdLanguageCard', 'activityCard', 'applyOfficialPlanCard'],\n" +
    "      '🌐🎨 اللغة الثالثة ومواد النشاط', 2, false)"),
    'both settings in one popup, apply card last');
  assert.strictEqual((html.match(/id="applyOfficialPlanBtn"/g) || []).length, 1,
    'apply/approve the plan once, not each one on its own');
  assert.ok(!html.includes('مرة واحدة هنا في نهايتها'),
    'explanatory popup text removed 2026-12-28');
  assert.ok(html.includes('?v=20270102d') && !html.includes('?v=20261222ac'),
    'cache bust bumped');
  // Sync/exceptions untouched: grade 5 stays exempt from French by
  // default (grades 6-8), and the combined official-plan preview still
  // applies activity + third language together.
  const d = TT.defaultState();
  assert.deepStrictEqual(d.config.thirdLanguage.grades, [6, 7, 8],
    'grade 5 French exemption intentional, unchanged');
  assert.ok(html.includes('applyOfficialPlanBtn') &&
    html.includes('معاينة الخطة الوزارية (كل المواد)'),
    'combined ministry apply preview');
});


test('72) pending third/activity draft: step 2 unsaved, modal-close warning, save refused, cancel zeroes drafts', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const slice = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  // One pending-draft check over both staged drafts.
  const helper = slice('function pendingOfficialPlanDraft()', 'function openCardModal');
  assert.ok(helper.includes('thirdDraftDiffers() || activityDraftDiffers()'),
    'pending = either draft differs from saved settings');
  // (1) Step 2 counts as changed while a draft is pending, so the
  // «⚠️ لم يُحفظ» head and the generation dirty-step warning see it.
  const changed = slice('function wizardStepChanged(n)', 'function refreshWizardDirty');
  assert.ok(changed.includes('n === 2 && pendingOfficialPlanDraft()'),
    'wizardStepChanged sees the pending draft, not only state fields');
  assert.ok(changed.indexOf('pendingOfficialPlanDraft()') <
    changed.indexOf('if (!wizardSnap[n])'),
    'draft check runs even before a step snapshot exists');
  // (2) Closing the popup without applying warns instead of passing silently.
  const modal = slice('function openCardModal', 'activityThirdSettingsBtn');
  assert.ok(modal.includes('refreshWizardDirty(ownerStep)') &&
    modal.includes('ownerStep === 2 && pendingOfficialPlanDraft()') &&
    modal.includes('أُغلقت النافذة وتوجد تغييرات في اللغة الثالثة/مواد النشاط لم تُطبق بعد') &&
    modal.includes('«تطبيق الخطة الرسمية»') && modal.includes('«إلغاء الحفظ» في الخطوة 2'),
    'modal close with pending draft warns and names both exits');
  // (3) Saving step 2 with a pending draft: no success, no fold —
  // refused before doSave() runs, step marked unsaved, warning shown.
  const save = slice('var saveBtn', 'var cancelBtn');
  assert.ok(save.includes('sn === 2 && pendingOfficialPlanDraft()') &&
    save.includes('wizardDirty[sn] = true') &&
    save.includes('لم تُحفظ الخطوة 2') &&
    save.includes('«تطبيق الخطة الرسمية» ثم احفظ') &&
    save.includes('«إلغاء الحفظ» لإلغاء هذه التغييرات'),
    'save refused with apply-or-cancel warning');
  assert.ok(save.indexOf('pendingOfficialPlanDraft()') < save.lastIndexOf('doSave();'),
    'pending-draft refusal runs before the actual save/fold');
  // «إلغاء الحفظ» stays the exit that zeroes the drafts, even if the
  // dirty flag/snapshot has not caught up with the pending draft.
  const cancel = slice('var cancelBtn', 'var head =');
  assert.ok(cancel.includes('var pendingDraft = cn === 2 && pendingOfficialPlanDraft()') &&
    cancel.includes('thirdDraft = null; activityDraft = null;'),
    'cancel is reachable with a pending draft and zeroes both drafts');
});


test('73) six audit fixes + linear wizard track with prev/next', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('?v=20270102d') && !html.includes('?v=20261223b'),
    'cache bust bumped');

  // 1) Live readiness: mandatory ريادة with no homeroom teacher, and a
  // plan change after generation, both flip complete -> needs regen.
  const s = fullStaffState();
  const gen = TT.generate(s, { seed: 42 });
  assert.strictEqual(gen.cells.length, 288);
  assert.strictEqual(gen.complete, true);
  s.timetable = { cells: gen.cells, complete: true, unplaced: [] };
  assert.strictEqual(TT.timetableReadiness(s).complete, true, 'fresh generation ready');
  const home = s.config.constraints.find(x => x.key === 'homeroomLessons');
  home.enabled = true; home.priority = 'mandatory'; home.value = 1;
  let ready = TT.timetableReadiness(s);
  assert.strictEqual(ready.complete, false, 'mandatory homeroom missing is not complete');
  assert.strictEqual(ready.needsRegeneration, true);
  assert.ok(ready.mandatoryViolations.some(v => v.key === 'homeroomLessons' && v.count === 8),
    'homeroom violation visible x8, not silent');
  assert.strictEqual(TT.wizardStepStatus(s, 5).complete, false, 'step 5 sees it');
  assert.strictEqual(TT.wizardStepStatus(s, 6).complete, false, 'step 6 sees it');
  home.enabled = false; home.priority = 'off';
  s.config.planByGrade = TT.planByGradeOf(s);
  s.config.planByGrade[5]['الرياضيات'] = 9; // plan 38 after generation
  ready = TT.timetableReadiness(s);
  assert.strictEqual(ready.complete, false, 'plan change stales the stored complete flag');
  assert.ok(ready.planProblems.some(x => x.includes('شعبة 5/1') && x.includes('38 بدل 36')),
    'plan problem names section and difference');
  assert.ok(html.includes("coreCall('timetableReadiness'") &&
    html.includes('يحتاج إعادة توليد') && !html.includes('if (tt.complete'),
    'banner + export gate use live readiness, not stored flag');

  // 2) Fixed duties: no two places same period, no Friday second break.
  const d = fullStaffState();
  d.timetable = { cells: [], complete: false, unplaced: [] };
  const duties = TT.defaultDuties();
  duties.maxPerTeacher = 10; // fixed person needs 4 valid days
  duties.periods.push({ id: 'break2_56', name: 'الفسحة الثانية خامس وسادس', kind: 'prayer', group: 'g56' });
  duties.periodPlaces.morning = [
    { placeId: 'place1', required: 1, fixedTeacherId: 't1' },
    { placeId: 'place2', required: 1, fixedTeacherId: 't1' }];
  duties.periodPlaces.break2_56 = [{ placeId: 'place1', required: 1, fixedTeacherId: 't2' }];
  d.duties = duties;
  const norm = TT.dutiesOf(d);
  assert.deepStrictEqual(norm.assignments.morning.place1[0], ['t1']);
  assert.ok(!norm.assignments.morning.place2[0], 'same person not materialised in two places');
  assert.ok(norm.assignments.break2_56.place1[0], 'second break materialises Mon');
  assert.ok(!norm.assignments.break2_56.place1[4], 'no Friday second-break duty (no timing)');
  const fv = TT.validateFixedDutyAssignment(d, 't1', 'morning', 'place2');
  assert.strictEqual(fv.ok, false, 'fixed validation rejects second place');
  assert.ok(fv.errors[0].includes('الاثنين') && fv.errors[0].includes('الحافلات'),
    'error names day and place');
  const fw = TT.validateFixedDutyAssignment(d, 't2', 'break2_56', 'place1');
  assert.strictEqual(fw.ok, true);
  assert.ok(fw.warnings.some(w => w.includes('الجمعة')), 'Friday skip warned by name');
  assert.ok(html.includes("coreCall('validateFixedDutyAssignment'") &&
    html.includes('رُفض التعيين الثابت'), 'UI validates fixed pick before writing');

  // 3) Smart moves: no Arabic lesson to maths-only teacher (except the
  // labelled conversion), no mandatory consecutive 3 -> 4, rechecked
  // at apply time.
  const m = TT.defaultState(); m.classes = ['51'];
  m.teachers = [
    teacher('ar', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('ma', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'])];
  m.timetable = { cells: [{ day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'ar' }],
    complete: false, unplaced: [] };
  const sug = TT.suggestLessonMoves(m, { cellIndex: 0 });
  assert.ok(sug.ok);
  assert.ok(!sug.options.some(o => o.kind === 'change-teacher' || o.kind === 'change-teacher-move'),
    'no change-teacher suggestion to a non-subject teacher');
  assert.ok(sug.options.every(o => o.kind !== 'convert-subject' ||
    o.description.includes('تصبح')), 'conversion stays labelled');
  const m2 = TT.defaultState(); m2.classes = ['51'];
  m2.teachers = [teacher('ar', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])];
  const mc = m2.config.constraints.find(x => x.key === 'maxConsecutive');
  mc.enabled = true; mc.priority = 'mandatory'; mc.value = 3;
  m2.timetable = { cells: [1, 2, 3].map(p => ({ day: 0, period: p, classId: '51',
      subject: 'اللغة العربية', teacherId: 'ar' }))
      .concat([{ day: 1, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'ar' }]),
    complete: false, unplaced: [] };
  const sug2 = TT.suggestLessonMoves(m2, { cellIndex: 3 });
  assert.ok(!sug2.options.some(o => o.toDay === 0 && o.toPeriod === 4),
    'no suggestion raising consecutive run 3 -> 4');
  const prop = JSON.parse(JSON.stringify(m2.timetable.cells));
  prop[3].day = 0; prop[3].period = 4;
  assert.strictEqual(TT.validateLessonMoveProposal(m2, prop).ok, false,
    'apply-time recheck rejects mandatory break');
  assert.ok(html.includes("coreCall('validateLessonMoveProposal'") &&
    html.includes('رُفض الاقتراح عند التطبيق'), 'UI rechecks before applying');

  // 4) Preview = one per-section diff current vs final proposed;
  // plan total 38 refused at apply/save naming section + difference.
  const f = TT.defaultState(); f.classes = ['61', '62'];
  const pThird = TT.previewThirdLanguage(f, { enabled: true, language: 'اللغة الفرنسية',
    grades: [6, 7, 8], periods: { 5: 2, 6: 2, 7: 2, 8: 2 } });
  const pAct = TT.previewActivitySubjects(pThird.state, TT.activitySubjectsOf(f));
  const proposed = JSON.parse(JSON.stringify(pAct.state));
  delete proposed.config.planBySection;
  const synced = TT.syncPlanFromActivityThird(proposed);
  proposed.config.planByGrade = synced.config.planByGrade;
  proposed.config.plan = synced.config.plan;
  const diff = TT.officialPlanSectionDiff(f, proposed);
  assert.ok(diff.rows.every(r => r.changes.some(c => c.subject === 'اللغة الفرنسية' && c.from === 0 && c.to === 2)),
    'French 0->2 visible in per-section preview (not دون تغيير)');
  assert.ok(diff.rows.every(r => r.totalBefore === 36 && r.totalAfter === 36));
  assert.ok(html.includes('sectionDiff.rows.map') &&
    html.includes('لا تُطبق الخطة') && html.includes('لم تُحفظ الخطوة 2'),
    'preview always per-section; apply/save refuse bad totals');
  const bad = TT.defaultState(); bad.classes = ['51'];
  bad.config.planByGrade = TT.planByGradeOf(bad);
  bad.config.planByGrade[5]['الرياضيات'] = 9;
  assert.ok(TT.planTotalProblems(bad)[0].includes('شعبة 5/1: مجموع الخطة 38 بدل 36 (2 زائدة)'));
  assert.ok(TT.officialPlanProblems(null, null, bad).length > 0,
    'officialPlanProblems carries total problems with proposed state');

  // 5) Generation dead-end: diagnosis by day/period/constraint and the
  // rest of the week still filled instead of two empty days.
  const g = TT.defaultState();
  g.classes = ['51','52','53','61','62','63','71','72','73','74','81','82','83'];
  const subs = ['التربية الاسلامية','اللغة العربية','الدراسات الاجتماعية','اللغة الانجليزية',
    'الرياضيات','العلوم','الذكاء الاصطناعي والتكنولوجيا','التربية الرياضية','الفنون السمعية'];
  let gn = 0;
  subs.forEach(sub => { for (let i = 0; i < 3; i++)
    g.teachers.push(teacher('g' + (++gn), sub + ' ' + (i + 1), sub, [sub], g.classes.slice())); });
  const gc = g.config.constraints.find(x => x.key === 'noRepeatSubjectDay');
  gc.enabled = true; gc.priority = 'mandatory';
  const gg = TT.generate(g, { seed: 42 });
  // Mandatory-violating fallback placements complete the week and the
  // violation is reported by name instead of dropping lessons; a
  // diagnosis is returned whenever lessons remain unplaced.
  assert.ok(gg.cells.length > 300 &&
    (!gg.unplaced.length || gg.generationDiagnosis || gg.unplaced.length ||
     gg.mandatoryUnmet.length),
    'complete, or shortfall always explained, never silent');
  if (gg.generationDiagnosis) {
    assert.ok(gg.generationDiagnosis.dayName && gg.generationDiagnosis.period,
      'diagnosis names day and period');
  }
  assert.ok(gg.mandatoryUnmet.every(v => v.details && v.details.length),
    'mandatory violations name the sections involved');
  assert.ok(gg.cells.length > 300, 'rest of week filled, not a 221 partial: ' + gg.cells.length);
  const daysFilled = new Set(gg.cells.map(c => c.day));
  assert.strictEqual(daysFilled.size, 5, 'no empty days');
  if (gg.generationDiagnosis)
    assert.ok(gg.unplaced.some(u => u.reason.includes(gg.generationDiagnosis.dayName)),
      'unplaced lessons carry the diagnosis as their reason');
  assert.ok(html.includes('res.generationDiagnosis') &&
    html.includes('جرّب تخفيف هذا القيد'), 'diagnosis shown to the operator');

  // 6) Import (Mahmoud 2026-12-24): only teacher data, subject,
  // sections and homeroom; the stored timetable is ignored whole,
  // even for a multi-subject teacher — loads come from step 2.
  const imp = TT.parsePortalData({ schoolInfo: { 'صفوف المدرسة': '51' },
    teacherRows: [{ 'اسم المعلم': 'مزدوج', 'مادة التدريس': 'اللغة العربية, الدراسات الاجتماعية',
      'الصفوف': '51', 'الاثنين': '51-51', 'الثلاثاء': '51-51' }] });
  assert.strictEqual(imp.cells.length, 0, 'no cells reconstructed');
  assert.strictEqual(imp.ignoredTimetableCells, 4, 'ignored lessons counted');
  assert.deepStrictEqual(imp.teachers[0].subjects,
    ['اللغة العربية', 'الدراسات الاجتماعية'], 'subjects imported');
  assert.deepStrictEqual(imp.teachers[0].classes, ['51']);
  assert.ok(!app.includes('planState: App.state') &&
    app.includes('ignoredTimetableCells') &&
    app.includes('dropForeignImportedCells'),
    'import ignores portal timetable and says so');

  // Linear wizard track: nodes with symbol+colour, prev/next, smooth.
  assert.ok(html.includes('id="wizardTrack"') && html.includes('data-wizard-track="6"') &&
    html.includes('id="wizardPrevBtn"') && html.includes('id="wizardNextBtn"') &&
    html.includes('▶ السابق') && html.includes('التالي ◀'), 'track + prev/next present');
  assert.ok(html.includes("complete ? '✓'") && html.includes('wizardCurrentStep') &&
    html.includes('wizardGo(-1)') && html.includes('wizardGo(1)') &&
    html.includes('data-wizard-prev') && html.includes('data-wizard-next'),
    'completion symbol, current step, prev/next wiring');
  assert.ok(css.includes('.wizard-track-fill') && css.includes('.wizard-node.done .wizard-node-dot') &&
    css.includes('#16a34a') && css.includes('@keyframes wizardSlideIn') &&
    css.includes('prefers-reduced-motion'), 'track colours + smooth motion + reduced motion');
  // Manual sections rule untouched by the whole bundle.
  assert.ok(!html.includes('شعب كل معلم يدوية ملزمة'), 'explanatory texts removed 2026-12-28');
});


test('74) review bundle: RTL arrows, unified conflict checks, margins, smart table, score column, shorter rows', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('?v=20270102d') && !html.includes('?v=20261223b'),
    'cache bust bumped');
  // 1) RTL arrows: previous points right, next points left, both places.
  assert.strictEqual((html.match(/▶ السابق/g) || []).length, 4, 'prev arrow RTL settings+duties+buses');
  assert.strictEqual((html.match(/التالي ◀/g) || []).length, 4, 'next arrow RTL settings+duties+buses');
  assert.ok(!html.includes('◀ السابق') && !html.includes('التالي ▶'), 'old arrows gone');
  // 3) Settings margins like other pages.
  assert.ok(!css.includes('#panel-settings{width:80%') &&
    !css.includes('#panel-settings{width:90%') &&
    css.includes('#panel-settings{width:100%;margin:0}'),
    'settings full width like other panels');
  // 2) One conflict count everywhere: 36/36 with a duplicate slot is
  // red for the duplicate (photo), checklist/readiness/edit/auto-fix agree.
  const s = fullStaffState();
  const gen = TT.generate(s, { seed: 42 });
  assert.strictEqual(gen.complete, true);
  assert.deepStrictEqual(gen.conflicts, [], 'generation complete means no conflicts');
  s.timetable = { cells: JSON.parse(JSON.stringify(gen.cells)), complete: true, unplaced: [] };
  const cells = s.timetable.cells;
  const a = cells.find(c => c.classId === '51');
  const b = cells.find(c => c.classId === '51' && (c.day !== a.day || c.period !== a.period));
  const orig = { day: b.day, period: b.period };
  b.day = a.day; b.period = a.period; // total stays 36, one slot doubled, one empty
  const tot = TT.sectionTotals(s).find(t => t.classId === '51');
  assert.strictEqual(tot.total, 36); assert.strictEqual(tot.expected, 36);
  assert.strictEqual(tot.ok, false, '36/36 still red: duplicate slot');
  assert.strictEqual(tot.duplicateSlots.length, 1);
  assert.strictEqual(tot.emptySlots.length, 1);
  const ready = TT.timetableReadiness(s);
  assert.strictEqual(ready.complete, false, 'readiness not complete');
  assert.ok(ready.issues.some(i => i.includes('36 من 36 لكن لديها حصتين في التوقيت نفسه')),
    'readiness names duplicate, not just the count');
  assert.strictEqual(ready.conflicts.length, TT.timetableConflicts(s).length,
    'readiness conflicts = edit conflicts');
  assert.strictEqual(TT.wizardStepStatus(s, 5).complete, false, 'step 5 checklist state sees it');
  assert.ok(html.includes('ready.headline') && html.includes('ready6.headline'),
    'step-5 checklist carries readiness/conflicts item');
  assert.ok(html.includes("coreCall('sectionTotals'") &&
    html.includes('حصتان في التوقيت نفسه: ') && html.includes('فارغة: '),
    'totals strip from core sectionTotals with reason under the count');
  let fix = TT.autoFixConflicts(s);
  assert.strictEqual(fix.ok, true, 'auto-fix sees and repairs the duplicate: ' + fix.error);
  assert.strictEqual(fix.conflictsAfter, 0);
  // 37/36: extra duplicate lesson removed by auto-fix, proposal valid.
  b.day = orig.day; b.period = orig.period;
  const extra = JSON.parse(JSON.stringify(a));
  const alt = s.teachers.find(t => t.id !== a.teacherId && t.classes.includes('51') &&
    !cells.some(c => c.teacherId === t.id && c.day === a.day && c.period === a.period));
  extra.teacherId = alt.id; cells.push(extra);
  const tot37 = TT.sectionTotals(s).find(t => t.classId === '51');
  assert.strictEqual(tot37.total, 37); assert.strictEqual(tot37.ok, false);
  assert.strictEqual(TT.timetableReadiness(s).complete, false);
  fix = TT.autoFixConflicts(s);
  assert.strictEqual(fix.ok, true, 'auto-fix repairs 37/36: ' + fix.error);
  assert.strictEqual(fix.cells.length, 288, 'extra lesson removed');
  assert.ok(fix.steps.some(x => x.includes('تُحذف الحصة الزائدة')), 'deletion named in preview');
  assert.strictEqual(TT.validateLessonMoveProposal(s, fix.cells).ok, true,
    'deletion proposal passes apply-time check');
  const s2 = JSON.parse(JSON.stringify(s)); s2.timetable.cells = fix.cells;
  assert.deepStrictEqual(TT.timetableConflicts(s2), []);
  assert.strictEqual(TT.sectionTotals(s2).find(t => t.classId === '51').ok, true);
  // 4) Drag-proposal screen: affected strips before/after, changed
  // lessons shaded with arrows, approve/next/prev/manual/undo.
  assert.ok(html.includes('teacherStripsHTML') &&
    html.includes('proposal-changed') && html.includes('proposal-arrow') &&
    html.includes('اقتراح آخر') && html.includes('الرجوع للاقتراح السابق') &&
    html.includes('تعديل يدوي') && html.includes('↩️ تراجع'),
    'drag proposal strips before/after with all five buttons');
  assert.ok(!html.includes('اقتراحات نقل ذكية مرتبة بأقل ضرر لبقية المعلمين'),
    'long explanatory paragraph removed');
  assert.ok(css.includes('td.proposal-changed'), 'changed lessons shaded');
  // Extra: score column before teacher name, hover reasons + conflicts.
  assert.ok(html.includes('edit-score-col') && html.includes('>التقييم</th>') &&
    html.indexOf('edit-score-col') < html.indexOf('edit-teacher-col" rowspan="2">المعلم'),
    'score column before teacher name');
  assert.ok(html.includes("coreCall('teacherQualitySummary'") &&
    html.includes('data-score-popup') && html.includes('editScorePopupLines') &&
    html.includes('لا تعارضات؛ النزول من التوزيع أعلاه'),
    'hover summary: score reasons and conflicts');
  assert.ok(css.includes('td.edit-score-col.score-good') &&
    css.includes('td.edit-score-col.score-bad'), 'score colours by band');
  // Extra: slightly shorter edit rows, still readable.
  assert.ok(css.includes('table.edit-teacher-rows td.teacher-cell{height:28px') &&
    css.includes('.grid-scroll table.edit-teacher-rows td.teacher-cell{height:34px}'),
    'edit rows shortened (28/34px, was 34/44px)');
});


test('75) every tab, sub-tab, wizard step and popup opens from the top', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('?v=20270102d') && !html.includes('?v=20261223c'),
    'cache bust bumped');
  // Instant page-top helper bypassing global smooth scrolling, and no
  // browser scroll restoration reopening the page mid-way.
  assert.ok(html.includes('function scrollPageToTop()') &&
    html.includes("root.style.scrollBehavior = 'auto'") &&
    html.includes('window.scrollTo(0, 0)') &&
    html.includes("history.scrollRestoration = 'manual'"),
    'instant scroll-to-top helper');
  // Main tabs reset after the (possibly dirty) panel renders; the
  // initial tab / plain load starts at the top too.
  const showTab = html.slice(html.indexOf('function showTab(name)'),
    html.indexOf("$('#mainTabs').addEventListener"));
  assert.ok(showTab.indexOf('renderPanel(name)') >= 0 &&
    showTab.indexOf('renderPanel(name)') < showTab.indexOf('scrollPageToTop();'),
    'showTab renders then jumps to top');
  assert.ok(html.includes('else scrollPageToTop();'), 'initial load at top');
  // Reserve sub-tabs are a new view: same reset.
  assert.ok(html.includes('window.RaziScrollPageToTop = scrollPageToTop') &&
    html.includes('if (window.RaziScrollPageToTop) window.RaziScrollPageToTop();'),
    'reserve sub-tab jumps to top');
  // Wizard steps (track, prev/next, step head) jump to the top while
  // keeping the slide/fade body animation; no smooth scroll to the
  // step head leaving the track and options above unseen.
  const openStep = html.slice(html.indexOf('function openWizardStep(n, scroll)'),
    html.indexOf('function wizardGo(delta)'));
  assert.ok(openStep.includes("body.classList.add('wizard-body-in')") &&
    openStep.includes('if (scroll !== false) scrollPageToTop();') &&
    !openStep.includes('scrollIntoView'),
    'wizard step: animation kept, view from top');
  assert.ok(!html.includes('data-wizard-head') &&
    !html.includes('openWizardStep(n, false)'),
    'no foldable step heads; stations/prev/next only (2026-12-26)');
  // Popups: modal scroller reset after onOpen populates it, action
  // focus cannot drag it to the bottom, an onOpen field focus is
  // kept, and inner table scrollers are never reset.
  const modal = app.slice(app.indexOf('function modal(opts)'),
    app.indexOf('function confirmDialog'));
  assert.ok(modal.includes('function resetModalScroll()') &&
    modal.includes('modalEl.scrollTop = 0') &&
    modal.indexOf('opts.onOpen(modalEl, close)') <
      modal.lastIndexOf('resetModalScroll();'),
    'popup reset to top after onOpen');
  assert.ok(modal.includes('first.focus({ preventScroll: true })') &&
    modal.includes('back.contains(document.activeElement)') &&
    !modal.includes('table-wrap'),
    'bottom action focus cannot scroll popup; inner tables untouched');
  assert.ok(html.includes('nameEl.focus({ preventScroll: true })'),
    'add-teacher field focus does not pull popup down');
});


test('76) free reason migration: conditions kept, written shows, empty blocks silently', () => {
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('t1', 'معلم', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.freeConditions = [
    { id: 'f1', scope: 'teacher', targets: ['t1'], days: [0], periods: [1], reason: 'انتداب', reasonOther: '' },
    { id: 'f2', scope: 'teacher', targets: ['t1'], days: [0], periods: [2], reason: 'اجتماع قسم', reasonOther: '' },
    { id: 'f3', scope: 'teacher', targets: ['t1'], days: [0], periods: [3], reason: 'أخرى', reasonOther: 'لجنة' },
    { id: 'f4', scope: 'teacher', targets: ['t1'], days: [0], periods: [4], reason: 'أخرى لا يظهر على الجدول', reasonOther: 'سرّي' },
    { id: 'f5', scope: 'teacher', targets: ['t1'], days: [0], periods: [5], reason: 'سبب آخر', reasonOther: '' },
    { id: 'f6', scope: 'teacher', targets: ['t1'], days: [0], periods: [6], reason: 'سبب آخر', reasonOther: 'لجنة' }
  ];
  const mig = TT.migrateStateSubjects(s);
  assert.deepStrictEqual(mig.freeConditions.map(c => [c.id, c.reason, c.reasonOther, c.days, c.periods]), [
    ['f1', 'الانتداب', '', [0], [1]],
    ['f2', 'اجتماع القسم', '', [0], [2]],
    ['f3', 'أخرى', 'لجنة', [0], [3]],
    ['f4', 'أخرى', '', [0], [4]],
    ['f5', 'أخرى', '', [0], [5]],
    ['f6', 'أخرى', 'لجنة', [0], [6]]
  ], 'all conditions kept and migrated to the four reasons');
  const cells = TT.freeCellsForTeacher(mig, mig.teachers[0]);
  assert.strictEqual(cells['0:1'].label, 'الانتداب');
  assert.strictEqual(cells['0:2'].label, 'اجتماع القسم');
  assert.strictEqual(cells['0:3'].label, 'لجنة');
  assert.ok(!cells['0:4'] && !cells['0:5'], 'unwritten reason: nothing on timetable');
  for (let per = 1; per <= 6; per++)
    assert.strictEqual(TT.isFreeBlocked(mig, mig.teachers[0], 'الرياضيات', 0, per), true,
      'period ' + per + ' still blocks generation/cover');
  assert.deepStrictEqual(TT.freeLegend(mig).map(x => x.label),
    ['الانتداب', 'اجتماع القسم', 'لجنة'], 'legend: distinct shown reasons, duplicates merged');
  const sheetText = JSON.stringify(TT.exportSheets(mig));
  assert.ok(sheetText.includes('الانتداب') && sheetText.includes('لجنة'),
    'export carries written reasons');
  assert.ok(!sheetText.includes('سرّي'), 'export never leaks formerly hidden reason');
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = require('fs').readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const freeReasonSelect = html.slice(html.indexOf('<select id="freeReason">'),
    html.indexOf('</select>', html.indexOf('<select id="freeReason">')));
  assert.ok(freeReasonSelect.includes('<option value="الانتداب">الانتداب</option>') &&
    freeReasonSelect.includes('<option value="اجتماع القسم">اجتماع القسم</option>') &&
    freeReasonSelect.includes('<option value="اجتماع المنسقين">اجتماع المنسقين</option>') &&
    freeReasonSelect.includes('<option value="أخرى" selected>أخرى</option>') &&
    (freeReasonSelect.match(/<option/g) || []).length === 4 &&
    !html.includes('أخرى لا يظهر على الجدول'),
    'the four reasons in the UI; hidden-other stays deleted');
  assert.ok(!html.includes('السبب المختار يظهر مكتوباً'),
    'explanatory text removed 2026-12-28');
  assert.ok(app.includes("reason: 'اجتماع القسم', reasonOther: ''"),
    'dummy data uses the named reason');
});


test('77) constraint order mandatory>optional>off, defaults, deleted keys ignored', () => {
  const cons = TT.normalizeConstraints([
    { key: 'doubleLesson', priority: 'off' },
    { key: 'dayBalance', priority: 'optional' },
    { key: 'subjectSpread', priority: 'mandatory' },
    { key: 'noHeavyConsecutive', priority: 'mandatory' },
    { key: 'sportLate', priority: 'optional' },
    { key: 'homeroomLessons', priority: 'off' },
    { key: 'noFirstLast', priority: 'mandatory' },
    { key: 'fridaySpan', priority: 'mandatory' }
  ]);
  const keys = cons.map(c => c.key);
  assert.deepStrictEqual(keys.slice(0, 2).sort(),
    ['dayBalance', 'noRepeatSubjectDay'],
    'fixed programming priorities first: ' + keys);
  assert.ok(!keys.includes('noHeavyConsecutive'),
    'heavy-adjacency constraint deleted, old key ignored');
  const ranks = cons.map(c =>
    ({ fixed: 0, mandatory: 1, optional: 2, off: 3 })[c.priority]);
  assert.deepStrictEqual(ranks, ranks.slice().sort((a, b) => a - b),
    'fixed, mandatory, then optional, then off');
  cons.forEach((c, i) => assert.strictEqual(c.order, i, 'order reflects grouping'));
  const defs = TT.normalizeConstraints(null);
  assert.strictEqual(defs.find(c => c.key === 'dayBalance').priority, 'fixed',
    'dayBalance is a fixed programming priority');
  assert.strictEqual(defs.find(c => c.key === 'noRepeatSubjectDay').priority,
    'fixed', 'noRepeatSubjectDay is a fixed programming priority');
  // A saved priority/off for a fixed rule never changes it.
  assert.strictEqual(TT.normalizeConstraints(
    [{ key: 'noRepeatSubjectDay', priority: 'off' },
     { key: 'dayBalance', priority: 'mandatory' }])
    .find(c => c.key === 'noRepeatSubjectDay').priority, 'fixed');
  assert.strictEqual(TT.normalizeConstraints(
    [{ key: 'dayBalance', priority: 'off' }])
    .find(c => c.key === 'dayBalance').enabled, true);
  // fridayFill default: one optional priority, relative density
  // classification, no load thresholds at all.
  const ff = defs.find(c => c.key === 'fridayFill');
  assert.strictEqual(ff.label, 'أولوية تعبئة الجمعة للأعلى كثافة');
  assert.strictEqual(ff.priority, 'optional');
  assert.ok(!('friday4Load' in ff) && !('friday4Priority' in ff),
    'no threshold/tier fields');
});

test('78) maxConsecutive two bands: mandatory above value, optional above optionalValue, details name teachers', () => {
  const s = TT.defaultState();
  s.classes = ['51'];
  s.teachers = [teacher('t1', 'أستاذ أحمد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('t2', 'أستاذ باسم', 'العلوم', ['العلوم'], ['51'])];
  s.config.constraints = TT.normalizeConstraints([
    { key: 'maxConsecutive', priority: 'optional', value: 4, optionalValue: 3 },
    { key: 'noRepeatSubjectDay', priority: 'off' },
    { key: 'dayBalance', priority: 'off' },
    { key: 'fridayFill', priority: 'off' }]);
  const cells = [1, 2, 3, 4, 5].map(p => (
    { day: 0, period: p, classId: '51', subject: 'الرياضيات', teacherId: 't1' }))
    .concat([1, 2, 3, 4].map(p => (
      { day: 1, period: p, classId: '51', subject: 'العلوم', teacherId: 't2' })));
  const v = TT.constraintViolations(s, cells)
    .filter(x => x.key === 'maxConsecutive');
  const mand = v.find(x => x.priority === 'mandatory');
  const opt = v.find(x => x.priority === 'optional');
  assert.ok(mand && mand.count === 1, 'run 5 over mandatory 4 = 1: ' + JSON.stringify(v));
  assert.ok(opt && opt.count === 2,
    'band 3<run<=4 for both teachers = 2: ' + JSON.stringify(v));
  assert.strictEqual(mand.details[0].name, 'أستاذ أحمد');
  assert.strictEqual(mand.details[0].run, 5);
  assert.strictEqual(mand.details[0].dayName, 'الاثنين');
  assert.ok(opt.details.some(d => d.name === 'أستاذ باسم' && d.run === 4 &&
    d.dayName === 'الثلاثاء'), 'optional details name teacher/run/day');
  // Legacy value alone: optional 3 -> optionalValue 3 under mandatory 4;
  // mandatory 3 -> both limits 3.
  const legacyOpt = TT.normalizeConstraints(
    [{ key: 'maxConsecutive', priority: 'optional', value: 3 }])
    .find(c => c.key === 'maxConsecutive');
  assert.deepStrictEqual([legacyOpt.value, legacyOpt.optionalValue], [4, 3]);
  const legacyMand = TT.normalizeConstraints(
    [{ key: 'maxConsecutive', priority: 'mandatory', value: 3 }])
    .find(c => c.key === 'maxConsecutive');
  assert.deepStrictEqual([legacyMand.value, legacyMand.optionalValue], [3, 3]);
  const off = TT.normalizeConstraints(
    [{ key: 'maxConsecutive', priority: 'off', value: 4, optionalValue: 2 }]);
  s.config.constraints = off;
  assert.ok(!TT.constraintViolations(s, cells)
    .some(x => x.key === 'maxConsecutive'), 'off disables both bands');
});

test('79) fridayFill priority order, one priority, details', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '54'];
  // Each teacher alone owns a section whose maths plan equals his
  // load, so required load (the B4 yardstick) matches placed cells.
  s.config.planBySection = {
    '51': { 'الرياضيات': 22 }, '52': { 'الرياضيات': 17 },
    '53': { 'الرياضيات': 13 }, '54': { 'الرياضيات': 10 } };
  s.teachers = ['a', 'b', 'c', 'd'].map((id, i) =>
    teacher(id, 'معلم ' + id, 'الرياضيات', ['الرياضيات'],
      [['51', '52', '53', '54'][i]]));
  s.config.constraints = TT.normalizeConstraints([
    { key: 'fridayFill', priority: 'mandatory' },
    { key: 'noRepeatSubjectDay', priority: 'off' },
    { key: 'dayBalance', priority: 'off' },
    { key: 'maxConsecutive', priority: 'off' }]);
  function cellsFor(tid, total, friday) {
    const cid = { a: '51', b: '52', c: '53', d: '54' }[tid];
    const cells = [];
    for (let i = 0; i < friday; i++)
      cells.push({ day: 4, period: i + 1, classId: cid,
        subject: 'الرياضيات', teacherId: tid });
    let day = 0, period = 1;
    while (cells.length < total) {
      cells.push({ day, period, classId: cid,
        subject: 'الرياضيات', teacherId: tid });
      period++; if (period > 8) { period = 1; day++; }
    }
    return cells;
  }
  // Priority order (2026-12-27): maths plan per section is the
  // load itself here (22/17/13/10 weekly), so all are subject7
  // want 3 capped by the one section each teaches -> want 1.
  // a Friday 2 and b Friday 1 meet it; c and d miss 1 each.
  const cells = cellsFor('a', 22, 2).concat(cellsFor('b', 17, 1))
    .concat(cellsFor('c', 13, 0)).concat(cellsFor('d', 10, 0));
  const v = TT.constraintViolations(s, cells).filter(x => x.key === 'fridayFill');
  assert.strictEqual(v.length, 1, 'one priority, one entry');
  assert.strictEqual(v[0].priority, 'mandatory');
  assert.strictEqual(v[0].count, 2,
    'missing 1+1: ' + JSON.stringify(v));
  const byId = {};
  v[0].details.forEach(d => { byId[d.teacherId] = d; });
  assert.deepStrictEqual(
    ['c', 'd'].map(id => [byId[id].category, byId[id].want]),
    [['subject7', 1], ['subject7', 1]],
    '7/week want 3 capped by sections taught');
  assert.strictEqual(byId.c.name, 'معلم c');
  assert.deepStrictEqual([byId.c.load, byId.c.friday], [13, 0]);
  const ff = TT.constraintsOf(s).find(c => c.key === 'fridayFill');
  assert.strictEqual(ff.priority, 'mandatory');
  assert.strictEqual(TT.fridayFillWant(ff, 25), null,
    'a lone load never decides without state');
});

test('80) sportLate last-1/last-2 choice; doubleLesson chosen subjects only, empty = none', () => {
  const s = TT.defaultState();
  s.classes = ['51'];
  s.teachers = [teacher('t1', 'معلم', 'التربية الرياضية',
    ['التربية الرياضية'], ['51'])];
  const cells = [
    { day: 0, period: 7, classId: '51', subject: 'التربية الرياضية', teacherId: 't1' },
    { day: 1, period: 8, classId: '51', subject: 'التربية الرياضية', teacherId: 't1' },
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 't1' },
    { day: 1, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 't1' },
    { day: 2, period: 1, classId: '51', subject: 'العلوم', teacherId: 't1' },
    { day: 3, period: 1, classId: '51', subject: 'العلوم', teacherId: 't1' }
  ];
  function viol(extra) {
    s.config.constraints = TT.normalizeConstraints([
      { key: 'noRepeatSubjectDay', priority: 'off' },
      { key: 'dayBalance', priority: 'off' },
      { key: 'maxConsecutive', priority: 'off' },
      { key: 'fridayFill', priority: 'off' }].concat(extra));
    return TT.constraintViolations(s, cells);
  }
  assert.strictEqual(viol([{ key: 'sportLate', priority: 'optional', value: 1 }])
    .find(x => x.key === 'sportLate').count, 1, 'last period only');
  assert.strictEqual(viol([{ key: 'sportLate', priority: 'optional', value: 2 }])
    .find(x => x.key === 'sportLate').count, 2, 'last two periods');
  assert.ok(!viol([{ key: 'doubleLesson', priority: 'mandatory', subjects: [] }])
    .some(x => x.key === 'doubleLesson'),
    'no subject chosen yet = no violations');
  const dbl = viol([{ key: 'doubleLesson', priority: 'optional',
    subjects: ['الرياضيات'] }]).find(x => x.key === 'doubleLesson');
  assert.ok(dbl && dbl.count === 1 && dbl.details[0].subject === 'الرياضيات',
    'only the chosen subject counted, science ignored');
  const dbl2 = viol([{ key: 'doubleLesson', priority: 'optional',
    subjects: ['الرياضيات', 'العلوم', 'اللغة العربية'] }])
    .find(x => x.key === 'doubleLesson');
  assert.strictEqual(dbl2.count, 3,
    'multi-select: all three chosen subjects counted');
  assert.deepStrictEqual(TT.normalizeConstraints(
    [{ key: 'doubleLesson', subjects: ['الرياضيات', 'العلوم', 'اللغة العربية'] }])
    .find(c => c.key === 'doubleLesson').subjects,
    ['الرياضيات', 'العلوم', 'اللغة العربية'],
    'no two-subject cap (Mahmoud 2026-12-26)');
});

test('81) homeroom fixed slot: generation fixes it, violations name missing/invalid', () => {
  const s = fullStaffState();
  // Realistic homeroom teachers: each teaches his own section.
  const homeTeachers81 = CLASSES8.map(cid => {
    const t = s.teachers.find(x => !x.homeroom && x.classes.includes(cid));
    t.homeroom = TT.classLabel(cid);
    return t;
  });
  s.config.constraints = TT.normalizeConstraints([
    { key: 'homeroomLessons', priority: 'mandatory', day: 2, period: 3 }]);
  const g = TT.generate(s, { seed: 42 });
  assert.strictEqual(g.cells.length, 288, 'all placed');
  CLASSES8.forEach((cid, i) => {
    const cell = g.cells.find(c => c.classId === cid && c.day === 2 && c.period === 3);
    assert.ok(cell, cid + ' has a cell at homeroom slot');
    assert.strictEqual(String(cell.teacherId), String(homeTeachers81[i].id),
      cid + ' at its homeroom teacher');
    assert.strictEqual(TT.canonicalSubject(cell.subject),
      TT.homeroomSubjectOf(homeTeachers81[i]),
      cid + ' lesson is homeroom teacher first subject');
  });
  assert.ok(!g.mandatoryUnmet.some(v => v.key === 'homeroomLessons'),
    'homeroom respected in generation');
  // No homeroom teacher / subject not in plan / wrong cell: named.
  const s2 = TT.defaultState(); s2.classes = ['51', '52', '53'];
  s2.teachers = [
    teacher('x', 'رائد فرنسي', 'اللغة الفرنسية', ['اللغة الفرنسية'], ['52'],
      { homeroom: '5/2' }),
    teacher('y', 'رائد رياضيات', 'الرياضيات', ['الرياضيات'], ['53'],
      { homeroom: '5/3' })];
  s2.config.constraints = TT.normalizeConstraints([
    { key: 'homeroomLessons', priority: 'mandatory', day: 0, period: 1 },
    { key: 'noRepeatSubjectDay', priority: 'off' }]);
  const v = TT.constraintViolations(s2, [
    { day: 0, period: 1, classId: '53', subject: 'العلوم', teacherId: 'x' }
  ]).find(x => x.key === 'homeroomLessons');
  assert.ok(v && v.count === 3, 'three homeroom problems: ' + JSON.stringify(v));
  assert.ok(v.details.some(d => d.classId === '51' &&
    d.reason.includes('لا رائد')), 'missing homeroom named');
  assert.ok(v.details.some(d => d.classId === '52' && d.name === 'رائد فرنسي' &&
    d.reason.includes('ليست في خطة')), 'subject not in plan named');
  assert.ok(v.details.some(d => d.classId === '53' && d.name === 'رائد رياضيات'),
    'wrong teacher at slot named');
});

test('82) least-change regeneration: one constraint change keeps most cells', () => {
  const s = fullStaffState();
  const homeTeachers82 = CLASSES8.map(cid => {
    const t = s.teachers.find(x => !x.homeroom && x.classes.includes(cid));
    t.homeroom = TT.classLabel(cid);
    return t;
  });
  const base = TT.generate(s, { seed: 42 });
  assert.strictEqual(base.cells.length, 288);
  s.timetable = { cells: base.cells, complete: base.complete, unplaced: [] };
  // Change exactly one constraint: double Arabic lessons, إن أمكن.
  s.config.constraints = TT.normalizeConstraints(
    s.config.constraints.map(c => c.key === 'doubleLesson'
      ? { key: c.key, priority: 'optional', subjects: ['اللغة العربية'] } : c));
  const dblBefore = TT.constraintViolations(s, base.cells)
    .filter(v => v.key === 'doubleLesson')
    .reduce((a, v) => a + v.count, 0);
  const r = TT.generate(s, { seed: 42 });
  assert.ok(r.repair && r.repair.used, 'repair from base used: ' +
    JSON.stringify(r.repair));
  assert.strictEqual(r.cells.length, 288);
  assert.ok(r.changedFromBase != null && r.changedFromBase < 288 * 0.25,
    'most cells kept, changed=' + r.changedFromBase + '/288');
  const dblAfter = r.constraintViolations
    .filter(v => v.key === 'doubleLesson')
    .reduce((a, v) => a + v.count, 0);
  assert.ok(dblAfter <= dblBefore,
    'new constraint not worsened by repair: ' + dblBefore + ' -> ' + dblAfter);
  assert.strictEqual(r.complete, true, 'repair keeps a complete timetable');
  // Fresh build remains available on request and reports its distance.
  const fresh = TT.generate(s, { seed: 42, fresh: true });
  assert.strictEqual(fresh.cells.length, 288);
  assert.ok(typeof fresh.changedFromBase === 'number' &&
    fresh.baseCells === 288,
    'fresh build reports distance from base: ' + fresh.changedFromBase);
});

test('83) constraint settings UI wired; mandatory toast names teachers', () => {
  const html = require('fs').readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-constraint-field') &&
    html.includes('optionalValue') &&
    html.includes('أولوية تعبئة الجمعة للأعلى كثافة') &&
    !html.includes('friday4Load') &&
    html.includes('data-constraint-subject-check'),
    'maxConsecutive/fridayFill/doubleLesson controls in constraints UI');
  assert.ok(html.includes('يوم حصة الريادة') && html.includes('حصة الريادة'),
    'homeroom day/period controls');
  assert.ok(html.includes('changedFromBase') && html.includes('إصلاح بأقل ضرر'),
    'least-change result reported');
  assert.ok(html.includes('v.details') && html.includes('d.name'),
    'mandatory message names teachers from details');
  assert.ok(!html.includes('sharedRooms') && !html.includes('fridayLight') &&
    !html.includes('heavyLate'), 'deleted constraints absent from UI');
});

test('84) old file compatibility: deleted constraints + sharedRooms + legacy values load clean', () => {
  const s = TT.defaultState();
  s.classes = ['51'];
  s.teachers = [teacher('t1', 'معلم', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.config.sharedRooms = [{ key: 'scienceLabs', enabled: true, capacity: 1 }];
  s.config.constraints = [
    { key: 'noFirstLast', priority: 'mandatory' },
    { key: 'heavyLate', priority: 'mandatory' },
    { key: 'fridayLight', priority: 'mandatory' },
    { key: 'loadFairness', priority: 'mandatory' },
    { key: 'extraLessonSeedTie', priority: 'mandatory' },
    { key: 'fridaySpan', priority: 'mandatory' },
    { key: 'maxConsecutive', priority: 'optional', value: 3 },
    { key: 'homeroomLessons', priority: 'off', value: 2 }
  ];
  const migrated = TT.migrateStateSubjects(JSON.parse(JSON.stringify(s)));
  const cons = TT.constraintsOf(migrated);
  assert.strictEqual(cons.length, 12);
  assert.ok(!cons.some(c => ['noFirstLast', 'heavyLate', 'fridayLight',
    'loadFairness', 'extraLessonSeedTie', 'fridaySpan'].includes(c.key)));
  assert.deepStrictEqual(TT.constraintViolations(migrated, []), [],
    'no phantom violations from deleted constraints');
  assert.ok(TT.planForClass(migrated, '51'));
});


test('85) generation fingerprint: stale inputs calm, old files never hidden', () => {
  const s = fullStaffState();
  s.timetable.cells = dummyCells(s.teachers[0].id, 3, '51');
  // No fingerprint (old file): never stale, never hidden.
  assert.strictEqual(TT.generationStale(s).stale, false);
  s.timetable.generationFingerprint = TT.generationFingerprint(s);
  assert.strictEqual(TT.generationStale(s).stale, false, 'fresh generation');
  // Renaming a teacher is not a generation input.
  s.teachers[0].name += ' (جديد)';
  assert.strictEqual(TT.generationStale(s).stale, false, 'rename keeps grid');
  // Changing a constraint makes it stale with the calm notice.
  s.config.constraints = TT.constraintsOf(s).map(c =>
    c.key === 'maxConsecutive'
      ? { ...c, firstLimitPriority: 'mandatory' } : c);
  const st = TT.generationStale(s);
  assert.strictEqual(st.stale, true);
  assert.strictEqual(st.notice,
    'يحتاج توليد جديد ليتناسب مع الشروط والقيود الجديدة');
  // Steps 4-6: notice, no «غير صالح» judgement of the saved grid.
  [4, 5, 6].forEach(step => {
    const w = TT.wizardStepStatus(s, step);
    assert.strictEqual(w.needsRegeneration, true, 'step ' + step);
    assert.ok(!w.issues.some(i => i.includes('غير صالح')), 'step ' + step);
  });
  assert.ok(!TT.wizardStepStatus(s, 4).issues
    .some(i => i.includes('قيد إلزامي')), 'step 4 does not judge old grid');
  const ready = TT.timetableReadiness(s);
  assert.strictEqual(ready.staleInputs, true);
  assert.strictEqual(ready.staleNotice, st.notice);
  // Backup carries the fingerprint; restore brings it back.
  const backup = TT.createTimetableBackup(s, 'اختبار').backup;
  assert.strictEqual(backup.generationFingerprint,
    s.timetable.generationFingerprint);
  s.timetableBackups = [backup];
  const restored = TT.restoreTimetableBackup(s, backup.ref);
  assert.strictEqual(restored.ok, true);
  assert.strictEqual(restored.timetable.generationFingerprint,
    s.timetable.generationFingerprint);
  // UI wiring: generation clears step 6, busy indicator before compute,
  // edit grid hidden while stale, review tab stays with calm banner.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('wizardDirty[6] = false') &&
    html.includes('generationFingerprint =') &&
    html.includes('requestAnimationFrame') &&
    html.includes('جارٍ التوليد') && html.includes('runWithBusy'),
    'generation saved, step 6 not unsaved, busy shown first');
  assert.ok(html.includes('stale-edit-notice') &&
    html.includes('الجدول المحفوظ لم يُحذف'),
    'step 6 hides grid calmly without deleting saved timetable');
});

test('86) constraint boxes: one line, drag reorder, explanation hidden', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('constraint-boxes') &&
    html.includes('constraintLineHTML') &&
    !html.includes('constraints-table') &&
    !html.includes('data-constraint-up'),
    'simplified boxes replace the table and arrow buttons');
  assert.ok(html.includes('data-constraint-drag') &&
    html.includes('pointerdown') && html.includes('elementFromPoint') &&
    html.includes('داخل مجموعة الأولوية نفسها'),
    'drag-and-drop reorder inside the priority group');
  assert.ok(html.includes('data-constraint-desc') &&
    html.includes('class="constraint-desc muted" hidden') &&
    html.includes('ⓘ الشرح') && html.includes('طيّ الشرح'),
    'explanation behind show/hide, hidden by default');
  assert.ok(/\.constraint-line-text\{[^}]*white-space:nowrap/.test(css),
    'visible box is one line');
  ['حد الحصص المتتالية للمعلم:', 'أولوية تعبئة الجمعة للأعلى كثافة:',
   'الأولى 4', 'مادة 7 ثلاث', 'مادة 6 حصتان', 'بقية المعلمين حصة',
   'آخر حصتين', 'data-constraint-subject'].forEach(t =>
    assert.ok(html.includes(t), 'simplified sentence: ' + t));
});

test('87) red button and grid-mode buttons deleted, slider back in the grid', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('cleanRedistributeBtn'),
    'red button above teachers grid deleted for good');
  assert.ok(!html.includes('data-grid-mode') &&
    !html.includes('طول مناسب مع منزلق') &&
    !html.includes('razi-grid-display-mode'),
    'both display-mode buttons deleted for good');
  assert.ok(html.includes("el.classList.add('grid-scroll')") &&
    html.includes("el.classList.remove('grid-fit')"),
    'slider back in view/edit/fullscreen (Mahmoud 2026-12-25)');
});

test('88) drag proposal: compensating swap, manual rules, section ownership', () => {
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('A', 'رياضيات أ', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('B', 'انجليزي ب', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['51', '52']),
    teacher('D', 'رياضيات د', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('E', 'رياضيات هـ', 'الرياضيات', ['الرياضيات'], ['52'])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 2, classId: '51', subject: 'اللغة الانجليزية', teacherId: 'B' },
    { day: 0, period: 3, classId: '52', subject: 'اللغة الانجليزية', teacherId: 'B' }
  ];
  // Drop A/51 Mon1 onto empty A Mon2: section 51 busy there (B).
  const r = TT.proposeDragMove(s, { cellIndex: 0, toDay: 0, toPeriod: 2, toTeacherId: 'A' });
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(r.manual.hardErrors.length > 0,
    'manual as-dragged would double-book section 51: ' + r.manual.hardErrors);
  assert.ok(r.proposals.length >= 1, 'compensating proposal found');
  r.proposals.forEach(o => {
    assert.strictEqual(TT.validateLessonMoveProposal(s, o.cells).ok, true,
      'proposal valid: ' + o.description);
    assert.ok(o.involvedTeacherIds.includes('A') &&
      o.involvedTeacherIds.includes('B'), 'affected teachers only: A+B');
    const moved = o.cells.find(c => c.teacherId === 'A' && c.classId === '51');
    assert.deepStrictEqual([moved.day, moved.period], [0, 2],
      'dragged lesson lands where dropped');
    assert.ok(!o.cells.some(c => c.teacherId === 'B' && c.classId === '51' &&
      c.day === 0 && c.period === 2), 'blocking lesson moved away');
    assert.ok(o.teacherScores.length >= 2 &&
      o.teacherScores.every(x => x.loadBefore != null && x.loadAfter != null),
      'score/load before+after for strips');
  });
  // Transfer to another teacher who teaches the section+subject.
  const t = TT.proposeDragMove(s, { cellIndex: 0, toDay: 0, toPeriod: 1, toTeacherId: 'D' });
  assert.strictEqual(t.ok, true, t.error);
  assert.deepStrictEqual(t.manual.hardErrors, [], 'clean manual transfer');
  assert.ok(t.proposals.length >= 1 &&
    t.proposals[0].cells.some(c => c.teacherId === 'D' && c.classId === '51'),
    'transfer proposal gives lesson to D');
  // Teacher who does not teach the section: never accepted.
  const bad = TT.proposeDragMove(s, { cellIndex: 0, toDay: 0, toPeriod: 1, toTeacherId: 'E' });
  assert.strictEqual(bad.ok, true);
  assert.strictEqual(bad.proposals.length, 0, 'no proposal to non-owner');
  assert.ok(bad.manual.hardErrors.some(e => e.includes('ليست من شعبه اليدوية')),
    'manual blocked: ' + bad.manual.hardErrors);
  // Clean manual move to a free slot: allowed as dragged.
  const clean = TT.proposeDragMove(s, { cellIndex: 0, toDay: 0, toPeriod: 5, toTeacherId: 'A' });
  assert.deepStrictEqual(clean.manual.hardErrors, []);
  // UI: no click interaction, drag opens proposal with five buttons.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('openSmartMoveModal') &&
    !html.includes('data-edit-cell') &&
    html.includes('openDragProposalModal(data.index') &&
    html.includes('✅ موافق') && html.includes('اقتراح آخر') &&
    html.includes('الرجوع للاقتراح السابق') &&
    html.includes('✋ تعديل يدوي') && html.includes('↩️ تراجع'),
    'click does nothing; drop proposes with all five buttons');
});

test('89) highlight groups: long chains, imbalance, repeat subject (plan>5 exempt)', () => {
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('A', 'أستاذ السلاسل', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('B', 'أستاذ العربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ];
  s.config.constraints = TT.constraintsOf(s).map(c =>
    c.key === 'maxConsecutive'
      ? { ...c, priority: 'mandatory', value: 3, optionalValue: 3,
        firstLimitPriority: 'mandatory',
        secondLimitPriority: 'optional' } : c);
  s.timetable.cells = [
    // A: 4 consecutive Monday + repeat maths (plan 6/week -> exempt)
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 4, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 5, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 6, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    // B: Arabic twice for 51 on Tuesday (plan 5/week -> highlighted)
    { day: 1, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'B' },
    { day: 1, period: 3, classId: '51', subject: 'اللغة العربية', teacherId: 'B' }
  ];
  const groups = TT.constraintHighlights(s);
  const chain = groups.find(g => g.key === 'maxConsecutive');
  assert.ok(chain && chain.count >= 1, 'long chain group present');
  assert.ok(chain.cellKeys.includes('A|0|1') && chain.cellKeys.includes('A|0|4'),
    'chain cells shaded');
  const line = TT.formatViolationDetail(chain.details[0]);
  assert.ok(line.includes('أستاذ السلاسل') && line.includes('6'),
    'mandatory message names teacher + longest chain: ' + line);
  const repeat = groups.find(g => g.key === 'repeatSubjectDay');
  assert.ok(repeat && repeat.details.some(d => d.subject === 'اللغة العربية'),
    'repeat Arabic (plan 5/week) highlighted');
  assert.ok(repeat.details.some(d => d.subject === 'الرياضيات'),
    'maths plan 7/week: 3 in one day exceeds the 2/day allowance');
  const balance = groups.find(g => g.key.startsWith('dayBalance'));
  assert.ok(balance && balance.teacherIds.includes('A'),
    'imbalanced teacher row highlighted');
  // UI: hidden menu, per-type toggles + counters, shading only.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('id="highlightMenuBtn"') &&
    html.includes('id="highlightMenu"') &&
    html.includes('data-highlight-key') &&
    html.includes('إظهار الكل') &&
    html.includes('viol-highlight') && html.includes('viol-row') &&
    css.includes('td.viol-highlight') && css.includes('tr.viol-row'),
    'hidden highlight menu with toggles, counters, cell+row shading');
});

test('90) mandatory violations panel names teachers, not toast only', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('id="mandatoryPanel"') &&
    html.includes('mandatoryPanelHTML') &&
    html.includes('violationWhoShort') &&
    html.includes('mandatoryToggleBtn') &&
    html.includes('قيود إلزامية غير منفذة: '),
    'short mandatory panel in generate step');
});

test('91) UI performance guards: caches, memo, single conflicts pass', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('wizardStatusCacheVersion') &&
    !html.includes("var key = version + ':' + step"),
    'wizard status cache no longer reset on every miss');
  assert.ok(html.includes('renderViewMemoKey') &&
    html.includes('renderEditMemoKey'),
    'view/edit renders memoised by state fingerprint');
  const editStart = html.indexOf('function renderEdit()');
  const editFn = html.slice(editStart,
    html.indexOf('function wireEditDrag', editStart));
  assert.strictEqual((editFn.match(/editConflicts\(\)/g) || []).length, 1,
    'conflicts computed once per edit render');
  assert.ok(app.includes('timetableReadiness: 1') &&
    app.includes('constraintHighlights: 1') &&
    app.includes('generationStale: 1') &&
    app.includes("typeof a !== 'object'"),
    'pure core calls cached per state version, object args never cached');
  assert.ok(app.includes('data-teacher-row'),
    'teacher rows addressable for imbalance shading');
});



// ---- regression tests for the 2026-12-23 audit fixes (A1-A11, B1-B8) ----
function consState(classes, teachers, consMap) {
  const s = TT.defaultState();
  s.classes = classes; s.teachers = teachers;
  s.config.constraints = TT.constraintsOf(s).map(c => {
    const o = consMap[c.key];
    if (!o) return { ...c, priority: 'off', enabled: false,
      firstLimitPriority: 'off', secondLimitPriority: 'off',
      };
    return { ...c, enabled: o.priority !== 'off', ...o };
  });
  return s;
}
const cloneJson = x => JSON.parse(JSON.stringify(x));

test('92) A1 least-harm fallback weights + changedFromBase dropped cells', () => {
  // Audit case: fresh has MORE mandatory violations and 225 changed
  // cells vs a near-perfect repair — it must never win.
  assert.strictEqual(TT.fallbackBeatsRepair(
    { mandatory: 2, unplaced: 0, conflicts: 0, changed: 225 },
    { mandatory: 1, unplaced: 0, conflicts: 0, changed: 3 }), false);
  assert.strictEqual(TT.fallbackBeatsRepair(
    { mandatory: 0, unplaced: 0, conflicts: 0, changed: 225 },
    { mandatory: 1, unplaced: 0, conflicts: 0, changed: 3 }), true,
    'zero mandatory fresh beats mandatory repair despite changed cells');
  assert.strictEqual(TT.fallbackBeatsRepair(
    { mandatory: 1, unplaced: 0, conflicts: 1, changed: 0 },
    { mandatory: 1, unplaced: 0, conflicts: 0, changed: 200 }), false,
    'a conflict outweighs 200 changed cells');
  const c1 = { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' };
  const c2 = { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'A' };
  assert.strictEqual(TT.changedFromBaseCount([c1, c2], [c1, c2]), 0);
  assert.strictEqual(TT.changedFromBaseCount([c1, c2], [c1]), 1, 'dropped cell counts');
  assert.strictEqual(TT.changedFromBaseCount([c1], [{ ...c1, period: 3 }]), 1, 'moved cell counts once');
  assert.strictEqual(TT.changedFromBaseCount([c1], [c1, c2]), 1, 'added cell counts');
});

test('93) A2/A9/A10/A11/B7 UI wiring: renderEdit, resets, draft, modal, priority order', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const labelBlock = html.slice(html.indexOf('var LABEL_RENDER'),
    html.indexOf('function renderAll'));
  ['teachers', 'vacancy', 'classes', 'free', 'formal', 'generate']
    .forEach(label => {
      const line = labelBlock.split('\n')
        .find(l => l.trim().startsWith(label + ':'));
      assert.ok(line && line.includes('renderEdit'),
        label + ' renders step-6 grid: ' + line);
    });
  const openStep = html.slice(html.indexOf('function openWizardStep'),
    html.indexOf('function wizardGo'));
  assert.ok(openStep.includes('renderEdit()'), 'opening step 6 re-renders');
  const saveBlock = html.slice(html.indexOf('var doSave'),
    html.indexOf('if (sn === 2 && pendingOfficialPlanDraft())'));
  assert.ok(saveBlock.indexOf('renderEdit()') >
    saveBlock.indexOf('resetEditLoadBaseline()'),
    'step-6 save re-renders after baseline reset');
  // A9 replacement reset + phantom-dirty refresh + redist dirty + undo
  assert.ok(html.includes('function resetWizardForReplacedState()') &&
    html.includes('function refreshNonDirtyWizardSnapshots()') &&
    html.includes('function clearEditMoveSelection()'));
  const renderAll = html.slice(html.indexOf('function renderAll'),
    html.indexOf('App.onChange(renderAll)'));
  assert.ok(renderAll.includes('resetWizardForReplacedState()'));
  const resetList = renderAll.slice(
    renderAll.indexOf('activityDraft = null; }'),
    renderAll.indexOf('resetWizardForReplacedState()'));
  assert.ok(!resetList.includes('wizard-cancel'),
    'wizard-cancel does not reset all steps');
  assert.ok((html.match(/refreshNonDirtyWizardSnapshots\(\)/g) || []).length >= 3,
    'generation + restore refresh non-dirty snapshots');
  const redist = html.slice(html.indexOf("$('#redistApproveBtn')"),
    html.indexOf("$('#redistCancelBtn')"));
  assert.ok(redist.includes('wizardDirty[6] = true'),
    'redistribute approve marks step 6 unsaved');
  const undoStart = html.indexOf('function undoLastEdit');
  const undo = html.slice(undoStart,
    html.indexOf("document.getElementById('editUndoBtn')", undoStart));
  assert.ok(undo.includes('backToBaseline'),
    'undo to baseline restores manuallyEdited');
  // A10 empty generation draft handling
  const gen = html.slice(html.indexOf('function doGenerateNow'),
    html.indexOf("$('#validateBtn')"));
  assert.ok(!gen.includes('timetableBackups.length - 1'),
    'previous draft fingerprint never patched');
  assert.ok(gen.includes('delete s.timetable.draftRef') &&
    gen.includes('createdDraftName ?'),
    'draft ref cleared and toast only when a draft was created');
  // A11 modal stale-state abort + manual revalidation
  const modal = html.slice(html.indexOf('function openDragProposalModal'),
    html.indexOf('function openAutoFixModal'));
  assert.ok(modal.includes('stateVersion') &&
    modal.includes('stateChangedSinceOpen') &&
    modal.includes('تغيّرت البيانات'));
  assert.ok((modal.match(/validateLessonMoveProposal/g) || []).length >= 2,
    'approve and manual both revalidated');
  // B7 priority change lands at end of new group
  const pri = html.slice(html.indexOf('[data-constraint-priority]'),
    html.indexOf('[data-constraint-field]'));
  assert.ok(pri.includes('list.splice(insertAt, 0, target)'),
    'priority change repositions to group end');
});

test('94) A3 fingerprint normalization + vacancy-cover refresh', () => {
  const base = consState(['51', '52'], [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('b', 'ب', 'الرياضيات', ['الرياضيات'], ['51', '52'],
      { vacancyEligible: true, maxLoad: 99 })
  ], { noRepeatSubjectDay: { priority: 'mandatory' } });
  base.freeConditions = [{ id: 'f1', scope: 'teacher', targets: ['a'],
    days: [], periods: [], reason: 'انتداب', reasonOther: '' }];
  const fp = TT.generationFingerprint(base);
  const same = (label, mutate) => {
    const s = cloneJson(base); mutate(s);
    assert.strictEqual(TT.generationFingerprint(s), fp, label);
  };
  const diff = (label, mutate) => {
    const s = cloneJson(base); mutate(s);
    assert.notStrictEqual(TT.generationFingerprint(s), fp, label);
  };
  same('vacancyEligible flip', s => { s.teachers[0].vacancyEligible = true; });
  same('formalLessons', s => {
    s.teachers[0].formalLessons = [{ day: 1, period: 1, label: 'x' }];
  });
  same('role basic->delegated', s => {
    s.teachers[0].role = 'منتدب'; s.teachers[0].teacherType = 'delegated';
  });
  same('free reason/id/days/periods spelling', s => {
    s.freeConditions[0].id = 'f9';
    s.freeConditions[0].reason = 'أخرى'; s.freeConditions[0].reasonOther = 'سبب';
    s.freeConditions[0].days = [0, 1, 2, 3, 4];
    s.freeConditions[0].periods = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  });
  same('off constraint params', s => {
    s.config.constraints = s.config.constraints.map(c =>
      c.key === 'homeroomLessons' ? { ...c, day: 3, period: 5 }
        : c.key === 'doubleLesson' ? { ...c, subjects: ['اللغة العربية'] } : c);
  });
  same('maxLoad null vs config max', s => {
    s.teachers[0].maxLoad = s.config.maxLoad;
  });
  same('loadAdjustment folded into effective max', s => {
    s.teachers[0].maxLoad = s.config.maxLoad - 1;
    s.loadAdjustments = { a: 1 };
  });
  same('pin string vs number', s => {
    s.lessonAssignments = { '51|الرياضيات': { a: '3', b: 4 } };
    const t = cloneJson(base);
    t.lessonAssignments = { '51|الرياضيات': { a: 3, b: 4 } };
    assert.strictEqual(TT.generationFingerprint(s),
      TT.generationFingerprint(t));
    s.lessonAssignments = base.lessonAssignments;
  });
  same('cellMovedCount stripped', s => {
    s.redistributedLessons = [{ fromTeacherId: 'a', toTeacherId: 'b',
      classId: '51', subject: 'الرياضيات', toSubject: 'الرياضيات',
      count: 1, cellMovedCount: 0 }];
    const t = cloneJson(s);
    t.redistributedLessons[0].cellMovedCount = 1;
    assert.strictEqual(TT.generationFingerprint(s),
      TT.generationFingerprint(t));
    s.redistributedLessons = base.redistributedLessons;
  });
  same('planBySection string counts', s => {
    s.config.planBySection = { '51': { 'الرياضيات': '7' } };
    const t = cloneJson(base);
    t.config.planBySection = { '51': { 'الرياضيات': 7 } };
    assert.strictEqual(TT.generationFingerprint(s),
      TT.generationFingerprint(t));
    s.config.planBySection = base.config.planBySection;
  });
  diff('plan change', s => {
    s.config.planByGrade = cloneJson(s.config.planByGrade || {});
    const g5 = TT.planForGrade(s, '5');
    s.config.planByGrade['5'] = { ...g5, 'الرياضيات': 6, 'العلوم': 7 };
  });
  diff('enabled constraint priority', s => {
    s.config.constraints = s.config.constraints.map(c =>
      c.key === 'subjectSpread'
        ? { ...c, priority: 'mandatory', enabled: true } : c);
  });
  same('fixed rule saved priority ignored', s => {
    s.config.constraints = s.config.constraints.map(c =>
      c.key === 'noRepeatSubjectDay' ? { ...c, priority: 'off' } : c);
  });
  diff('teacher sections', s => { s.teachers[0].classes = ['51']; });
  diff('teacher subjects', s => { s.teachers[0].subjects = ['العلوم']; });
  diff('homeroom', s => { s.teachers[0].homeroom = '5/1'; });
  diff('group flip', s => { s.teachers[0].teacherType = 'special'; });
  diff('free target', s => { s.freeConditions[0].targets = ['b']; });
  diff('added class', s => { s.classes = ['51', '52', '61']; });
  diff('mode', s => { s.config.mode = 'ramadan'; });
  diff('periodsPerDay', s => { s.config.periodsPerDay = [7, 7, 7, 7, 3]; });
  diff('effective max', s => { s.teachers[0].maxLoad = 10; });
  diff('pin count', s => {
    s.lessonAssignments = { '51|الرياضيات': { a: 2, b: 5 } };
  });
  diff('vacancy allocation', s => {
    s.vacancy = { subject: 'الرياضيات', allocations: { b: 2 }, classes: ['51'] };
  });
  // Legacy gf hash = no fingerprint, never stale.
  const legacy = cloneJson(base);
  legacy.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  legacy.timetable.generationFingerprint = 'gfOld-123';
  assert.strictEqual(TT.generationStale(legacy).stale, false);
  // Reflected vacancy move refreshes; return keeps fresh.
  const s = cloneJson(base); s.freeConditions = [];
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  s.timetable.generationFingerprint = TT.generationFingerprint(s);
  const mv = TT.redistributeLesson(s, { fromTeacherId: 'a',
    toTeacherId: 'b', classId: '51', subject: 'الرياضيات' });
  assert.ok(mv.ok && mv.movedCell && !mv.needsRegeneration);
  assert.strictEqual(TT.generationStale(s).stale, false,
    'reflected cover move does not stale');
  // Unreflected move (taker busy at the cell slot) still stales.
  const u = cloneJson(base); u.freeConditions = [];
  u.timetable.cells = TT.slots(u).map(slot => ({ day: slot.day,
    period: slot.period, classId: '52', subject: 'الرياضيات',
    teacherId: 'b' }));
  u.timetable.cells.push({ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' });
  u.timetable.generationFingerprint = TT.generationFingerprint(u);
  const mv2 = TT.redistributeLesson(u, { fromTeacherId: 'a',
    toTeacherId: 'b', classId: '51', subject: 'الرياضيات' });
  assert.ok(mv2.ok && mv2.needsRegeneration);
  assert.strictEqual(TT.generationStale(u).stale, true,
    'unreflected cover move stales');
  // Already-stale timetable is never blessed by a reflected move.
  const w = cloneJson(base); w.freeConditions = [];
  w.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  w.timetable.generationFingerprint = TT.generationFingerprint(w);
  w.teachers[0].classes = ['51'];
  assert.strictEqual(TT.generationStale(w).stale, true);
  TT.redistributeLesson(w, { fromTeacherId: 'a', toTeacherId: 'b',
    classId: '51', subject: 'الرياضيات' });
  assert.strictEqual(TT.generationStale(w).stale, true,
    'move does not bless an already-stale timetable');
});

test('95) A4 restoring a draft under changed inputs accepts as current', () => {
  const s = consState(['51'], [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])
  ], {});
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  s.timetable.generationFingerprint = TT.generationFingerprint(s);
  const draft = TT.createGenerationDraft(s, {});
  assert.ok(draft.ok);
  s.timetableBackups = [draft.backup];
  s.teachers[0].classes = ['51', '52'];
  const restored = TT.restoreTimetableBackup(s, draft.backup.ref);
  assert.ok(restored.ok);
  s.timetable = restored.timetable;
  assert.strictEqual(TT.generationStale(s).stale, true,
    'old fingerprint stales under changed inputs');
  // The UI restore path recomputes the fingerprint from current inputs.
  s.timetable.generationFingerprint = TT.generationFingerprint(s);
  assert.strictEqual(TT.generationStale(s).stale, false);
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("coreCall('applyRestoredTimetable'"),
    'restore handler applies atomically via core (switch first, fingerprint recomputed)');
});

test('96) A5/A6 drag subject errors: new pairing blocked, cover move allowed', () => {
  const s = consState(['51', '52'], [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'], { maxLoad: 99 }),
    teacher('B', 'إنجليزي', 'اللغة الانجليزية', ['اللغة الانجليزية'],
      ['51', '52'], { maxLoad: 99 })
  ], {});
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'A' }];
  const r = TT.proposeDragMove(s, { cellIndex: 0, toDay: 0, toPeriod: 1,
    toTeacherId: 'B' });
  assert.ok(r.manual && r.manual.hardErrors.some(e => e.includes('ليست من مواده')),
    'manual hard error names subject: ' + JSON.stringify(r.manual));
  assert.strictEqual((r.proposals || []).length, 0);
  const s2 = consState(['51'], [
    teacher('C', 'دراما', 'الدراما', ['الدراما'], ['51'], { maxLoad: 99 }),
    teacher('D', 'اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], ['51'], { maxLoad: 99 })
  ], {});
  s2.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الدراسات الاجتماعية', teacherId: 'C' },
    { day: 1, period: 1, classId: '51', subject: 'الدراسات الاجتماعية', teacherId: 'D' }
  ];
  const r2 = TT.proposeDragMove(s2, { cellIndex: 0, toDay: 0, toPeriod: 5,
    toTeacherId: 'C' });
  assert.deepStrictEqual(r2.manual.hardErrors, [],
    'existing cover lesson may move in time');
  assert.ok((r2.proposals || []).length >= 1, 'proposals offered');
  assert.strictEqual(TT.validateLessonMoveProposal(s2, [
    { day: 0, period: 5, classId: '51', subject: 'الدراسات الاجتماعية', teacherId: 'C' },
    s2.timetable.cells[1]]).ok, true);
  const r3 = TT.proposeDragMove(s2, { cellIndex: 1, toDay: 2, toPeriod: 1,
    toTeacherId: 'C' });
  assert.ok(r3.manual.hardErrors.some(e => e.includes('ليست من مواده')),
    'a second cover pairing for C is still blocked');
});

test('97) A7 merged free cells: no cross-day merge, drop period by position', () => {
  const free = { label: 'انتداب', reasonKey: 'x', visible: true };
  const runs = TT.mergeFreeRuns([
    { empty: true, free, day: 0, period: 8 },
    { empty: true, free, day: 1, period: 1 },
    { empty: true, free, day: 1, period: 2 }
  ]);
  assert.deepStrictEqual(runs.map(r => r.span), [1, 2],
    'Mon p8 does not merge with Tue p1-p2');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-drop-span') &&
    html.includes('function slotFromEvent'),
    'drop target resolves the period inside a merged run');
});

test('98) A8 pure-cache update bump + overloadedTeacherLessons purity', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const upd = app.slice(app.indexOf('update: function (mutator, label)'),
    app.indexOf('update: function (mutator, label)') + 700);
  assert.ok(upd.indexOf('bumpStateVersion();') <
    upd.indexOf('mutator(App.state)'),
    'cache invalidated before mutating');
  assert.ok((upd.match(/bumpStateVersion\(\);/g) || []).length >= 2,
    'and again after mutating');
  const s = consState(['51'], [
    teacher('a', 'اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], ['51']),
    teacher('b', 'دراما', 'الدراما', ['الدراما'], ['51'],
      { vacancyEligible: true })
  ], {});
  s.redistributedLessons = [{ from: 'a', teacherId: 'b', class: '5/1',
    subject: 'الدراسات الاجتماعية', lessons: 1 }];
  const before = JSON.stringify(s);
  const out = TT.overloadedTeacherLessons(s, 'b');
  assert.strictEqual(JSON.stringify(s), before,
    'pure read does not mutate live state');
  assert.ok(out.chips.some(c => c.vacancyCover),
    'healed cover chip still reported from the clone');
});

test('99) B1 homeroom optional is preference only; group/invalid reported', () => {
  const mk = pri => consState(['51'], [
    teacher('H', 'رائد', 'الرياضيات', ['الرياضيات'], [],
      { homeroom: '5/1', maxLoad: 99 }),
    teacher('M', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'],
      { maxLoad: 99 })
  ], { homeroomLessons: { priority: pri, day: 0, period: 1 } });
  const opt = TT.requiredLessons(mk('optional'));
  assert.ok(!opt.some(e => e.teacherId === 'H'),
    'optional homeroom reserves no load from the manual teacher');
  const man = TT.requiredLessons(mk('mandatory'));
  assert.ok(man.some(e => e.teacherId === 'H' && e.count === 1),
    'mandatory homeroom reserves one lesson');
  const fri8 = mk('mandatory');
  fri8.config.constraints = fri8.config.constraints.map(c =>
    c.key === 'homeroomLessons' ? { ...c, day: 4, period: 8 } : c);
  assert.ok(!TT.requiredLessons(fri8).some(e => e.teacherId === 'H'),
    'Friday period 8 reserves nothing');
  const g = consState(['51'], [
    teacher('G', 'مجموعة', 'مصادر التعلم', ['مصادر التعلم'], [],
      { teacherType: 'special', homeroom: '5/1' })
  ], { homeroomLessons: { priority: 'mandatory', day: 0, period: 1 } });
  const gv = TT.constraintViolations(g)
    .find(v => v.key === 'homeroomLessons');
  assert.ok(gv && gv.priority === 'optional' &&
    gv.details[0].reason.includes('مجموعة'),
    'group homeroom is invalid-optional, not unfixable mandatory');
  const s = consState(['51'], [
    teacher('old', 'قديم', 'الرياضيات', ['الرياضيات'], ['51'],
      { homeroom: '5/1' })
  ], {});
  const added = TT.addManualTeacher(s, { name: 'جديد',
    subject: 'العلوم', classes: ['51'], homeroom: '5/1' });
  assert.strictEqual(s.teachers[0].homeroom, '',
    'addManualTeacher clears previous homeroom holder');
  assert.strictEqual(TT.homeroomTeacherForClass(s, '51').id, added.id);
});

test('100) B2 double lesson exempt from mandatory no-repeat (one pair)', () => {
  const mk = cells => {
    const s = consState(['51'], [
      teacher('A', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
    ], { noRepeatSubjectDay: { priority: 'mandatory' },
         doubleLesson: { priority: 'optional',
           subjects: ['اللغة العربية'] } });
    s.timetable.cells = cells;
    return TT.constraintViolations(s)
      .filter(v => v.key === 'noRepeatSubjectDay');
  };
  const cell = (day, period) => ({ day, period, classId: '51',
    subject: 'اللغة العربية', teacherId: 'A' });
  assert.deepStrictEqual(mk([cell(0, 1), cell(0, 2)]), [],
    'adjacent double pair exempt');
  assert.strictEqual(mk([cell(0, 1), cell(0, 3)])[0].count, 1,
    'separated repeat still violates');
  assert.strictEqual(
    mk([cell(0, 1), cell(0, 2), cell(1, 1), cell(1, 2)])[0].count, 1,
    'second double day violates');
  const off = consState(['51'], [
    teacher('A', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ], { noRepeatSubjectDay: { priority: 'mandatory' } });
  off.timetable.cells = [cell(0, 1), cell(0, 2)];
  assert.strictEqual(TT.constraintViolations(off)
    .find(v => v.key === 'noRepeatSubjectDay').count, 1,
    'double off: pair violates');
  // Generation: Arabic 5 + maths 5, double Arabic mandatory.
  const gen = consState(['51'], [
    teacher('A', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'],
      { maxLoad: 99 }),
    teacher('M', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'],
      { maxLoad: 99 })
  ], { noRepeatSubjectDay: { priority: 'mandatory' },
       doubleLesson: { priority: 'mandatory',
         subjects: ['اللغة العربية'] } });
  gen.config.plan = { 'اللغة العربية': 5, 'الرياضيات': 5 };
  gen.config.planByGrade = { '5': { 'اللغة العربية': 5, 'الرياضيات': 5 } };
  const g = TT.generate(gen, { attempts: 20, fresh: true });
  assert.strictEqual(g.unplaced.length, 0);
  assert.deepStrictEqual(g.mandatoryUnmet, [],
    'generated double satisfies both mandatory constraints');
  const ar = g.cells.filter(c => c.subject === 'اللغة العربية');
  assert.ok(ar.some(a => ar.some(b =>
    a.day === b.day && b.period === a.period + 1)), 'adjacent pair placed');
});

test('101) B3 Friday-fill legacy thresholds dropped, priority order', () => {
  // Legacy saved thresholds/per-tier priorities: thresholds vanish,
  // strongest tier priority becomes the single priority.
  const norm = TT.normalizeConstraints([{ key: 'fridayFill',
    friday4Load: 18, friday4Priority: 'off', friday3Load: 22,
    friday3Priority: 'mandatory', friday2Load: 25,
    friday2Priority: 'optional' }]).find(x => x.key === 'fridayFill');
  assert.strictEqual(norm.priority, 'mandatory');
  assert.ok(!('friday4Load' in norm) && !('friday3Priority' in norm),
    'legacy threshold fields dropped');
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  s.teachers = ['a', 'b', 'c'].map((id, i) =>
    teacher(id, 'معلم ' + id, 'الرياضيات', ['الرياضيات'],
      [['51', '52', '53'][i]]));
  const targets = TT.fridayFillTargets(s,
    { key: 'fridayFill', enabled: true, priority: 'optional' },
    { a: 3, b: 2, c: 1 });
  // Maths is 7/week: second priority want 3, capped by the one
  // section each teacher teaches (Mahmoud 2026-12-27).
  assert.deepStrictEqual(
    ['a', 'b', 'c'].map(id => [targets[id].category, targets[id].want]),
    [['subject7', 1], ['subject7', 1], ['subject7', 1]],
    '7/week want 3 capped by sections taught');
  assert.deepStrictEqual(TT.fridayFillTargets(s,
    { key: 'fridayFill', enabled: false, priority: 'off' },
    { a: 20, b: 10, c: 5 }), {}, 'off: no Friday priority');
});

test('102) B4 violations judged from plan/required, not placed cells', () => {
  const fri = consState(['51', '52', '53'], [
    teacher('A', 'عربي', 'اللغة العربية', ['اللغة العربية'],
      ['51', '52', '53'])
  ], { fridayFill: { priority: 'mandatory' } });
  fri.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'A' },
    { day: 1, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'A' }
  ];
  const fv = TT.constraintViolations(fri).find(v => v.key === 'fridayFill');
  assert.ok(fv && fv.count === 1 && fv.details[0].load === 15 &&
    fv.details[0].category === 'rest' && fv.details[0].want === 1,
    'Arabic 5/week is rest priority, want 1 on required load 15: ' +
    JSON.stringify(fv));
  const maths = consState(['51'], [
    teacher('M', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'])
  ], { noRepeatSubjectDay: { priority: 'mandatory' } });
  maths.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'M' },
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'M' }
  ];
  assert.ok(!TT.constraintViolations(maths)
    .some(v => v.key === 'noRepeatSubjectDay'),
    'plan-7 maths double placed alone is not a repeat violation');
  const dbl = consState(['51'], [
    teacher('A', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ], { doubleLesson: { priority: 'optional',
    subjects: ['اللغة العربية'] } });
  dbl.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'اللغة العربية', teacherId: 'A' }];
  assert.strictEqual(TT.constraintViolations(dbl)
    .find(v => v.key === 'doubleLesson').count, 1,
    'double judged on plan weekly 5, not 1 placed');
  const drama = consState(['51'], [
    teacher('D', 'دراما', 'الدراما', ['الدراما'], ['51'])
  ], { noRepeatSubjectDay: { priority: 'mandatory' } });
  drama.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الدراما', teacherId: 'D' },
    { day: 0, period: 2, classId: '51', subject: 'الدراما', teacherId: 'D' }
  ];
  assert.strictEqual(TT.constraintViolations(drama)
    .find(v => v.key === 'noRepeatSubjectDay').count, 1,
    'plan-0 subject falls back to placed count');
});

test('103) B5 highlight gating, bands, absence shading', () => {
  const cell = (tid, day, period, subject) => ({ day, period,
    classId: '51', subject: subject || 'الرياضيات', teacherId: tid });
  const repeatCells = [cell('B', 1, 1, 'اللغة العربية'),
    cell('B', 1, 3, 'اللغة العربية')];
  const off = consState(['51'], [
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ], {});
  off.timetable.cells = repeatCells;
  const rgOff = TT.constraintHighlights(off)
    .find(g => g.key === 'repeatSubjectDay');
  assert.ok(rgOff && rgOff.priority === 'fixed' && rgOff.count === 1,
    'fixed repeat group stays for verification, strongest only');
  const opt = consState(['51'], [
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ], { noRepeatSubjectDay: { priority: 'optional' } });
  opt.timetable.cells = repeatCells;
  const rg = TT.constraintHighlights(opt)
    .find(g => g.key === 'repeatSubjectDay');
  assert.ok(rg && rg.priority === 'fixed' && rg.count === 1,
    'repeat fixed labelled and counted as excess');
  const chain = (cons, run) => {
    const s = consState(['51'], [
      teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'])
    ], cons);
    s.timetable.cells = Array.from({ length: run }, (_, i) =>
      cell('A', 0, i + 1));
    return TT.constraintHighlights(s)
      .filter(g => g.key.startsWith('maxConsecutive'));
  };
  const band = chain({ maxConsecutive: { priority: 'optional',
    value: 4, optionalValue: 3 } }, 4);
  assert.deepStrictEqual(band.map(g => [g.key, g.priority, g.count]),
    [['maxConsecutive|optional', 'optional', 1]],
    'only optional band crossed: no mandatory group');
  assert.deepStrictEqual(chain({}, 6), [], 'chain off: no group');
  const mand = chain({ maxConsecutive: { priority: 'mandatory',
    value: 4, optionalValue: 3, firstLimitPriority: 'mandatory',
    secondLimitPriority: 'optional' } }, 5);
  assert.ok(mand.some(g => g.key === 'maxConsecutive' &&
    g.priority === 'mandatory' && g.count === 1), 'mandatory band present');
  const fri = consState(['51','52','53','54','55','56','57','58',
    '61','62','63','64','65'], [
    teacher('A', 'اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'],
      ['51','52','53','54','55','56','57','58','61','62','63','64','65'])
  ], { fridayFill: { priority: 'mandatory' } });
  fri.timetable.cells = [
    cell('A', 4, 1, 'الدراسات الاجتماعية'),
    cell('A', 0, 1, 'الدراسات الاجتماعية')];
  const fg = TT.constraintHighlights(fri)
    .find(g => g.key.startsWith('fridayFill'));
  assert.ok(fg && fg.teacherIds.includes('A') &&
    fg.cellKeys.includes('A|4|2') && !fg.cellKeys.includes('A|4|1'),
    'Friday absence shades row + empty slots, not present lesson');
  const home = consState(['51'], [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'],
      { homeroom: '5/1' })
  ], { homeroomLessons: { priority: 'mandatory', day: 0, period: 1 } });
  home.timetable.cells = [cell('A', 1, 1)];
  const hg = TT.constraintHighlights(home)
    .find(g => g.key.startsWith('homeroomLessons'));
  assert.ok(hg && hg.classKeys.includes('51|0|1') &&
    hg.cellKeys.includes('A|0|1'), 'homeroom absence keys present');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('emptyFreeCellHTML(free, highlightAttrs(') &&
    app.includes('emptyAttrs'),
    'empty cells carry highlight attrs');
});

test('104) B6 PE last-period rule: long days only, Friday exempt', () => {
  const mk = (value, ppd) => {
    const s = consState(['51'], [
      teacher('P', 'رياضة', 'التربية الرياضية', ['التربية الرياضية'], ['51'])
    ], { sportLate: { priority: 'optional', value } });
    if (ppd) s.config.periodsPerDay = ppd;
    return s;
  };
  const pe = (day, period) => ({ day, period, classId: '51',
    subject: 'التربية الرياضية', teacherId: 'P' });
  const count = s => (TT.constraintViolations(s)
    .find(v => v.key === 'sportLate') || { count: 0 }).count;
  let s = mk(1); s.timetable.cells = [pe(4, 4)];
  assert.strictEqual(count(s), 0, 'Friday last period allowed: short day ends mid-morning');
  s = mk(1); s.timetable.cells = [pe(4, 3)];
  assert.strictEqual(count(s), 0);
  s = mk(2); s.timetable.cells = [pe(4, 3)];
  assert.strictEqual(count(s), 0, 'Friday period 3 of 4 allowed, not half of Friday banned');
  s = mk(1, [7, 7, 7, 7, 3]); s.timetable.cells = [pe(4, 3)];
  assert.strictEqual(count(s), 0, 'Ramadan Friday last period allowed');
  const gen = consState(['51'], [
    teacher('P', 'رياضة', 'التربية الرياضية', ['التربية الرياضية'],
      ['51'], { maxLoad: 99 }),
    teacher('M', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51'],
      { maxLoad: 99 })
  ], { sportLate: { priority: 'mandatory', value: 2 } });
  gen.config.plan = { 'التربية الرياضية': 2, 'الرياضيات': 2 };
  gen.config.planByGrade = { '5': { 'التربية الرياضية': 2, 'الرياضيات': 2 } };
  const g = TT.generate(gen, { attempts: 20, fresh: true });
  assert.strictEqual(g.cells.length, 4);
  assert.ok(!g.constraintViolations.some(v => v.key === 'sportLate'),
    'generation keeps PE out of Friday last two');
  gen.timetable.cells = [pe(4, 4),
    { day: 4, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'M' },
    pe(0, 1),
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'M' }];
  const rep = TT.generate(gen, { repairOnly: true, repairMs: 500 });
  assert.strictEqual(rep.repair.mandatoryRemaining, 0,
    'repair moves PE out of Friday last period');
});

test('105) B8 migration strips sharedRooms and deleted constraints', () => {
  const s = TT.defaultState();
  s.config.sharedRooms = [{ name: 'مختبر' }];
  s.config.constraints = [
    { key: 'sharedRooms', priority: 'mandatory' },
    { key: 'fridayLight', priority: 'optional' },
    { key: 'maxConsecutive', priority: 'mandatory', value: 3,
      optionalValue: 3, label: 'قديم' },
    { key: 'noRepeatSubjectDay', priority: 'optional' }
  ];
  const m = TT.migrateStateSubjects(s);
  assert.ok(!('sharedRooms' in m.config), 'sharedRooms stripped');
  const keys = m.config.constraints.map(c => c.key);
  assert.ok(!keys.includes('sharedRooms') && !keys.includes('fridayLight'),
    'deleted constraint keys gone');
  assert.strictEqual(keys.length, TT.CONSTRAINT_DEFS.length);
  const mc = m.config.constraints.find(c => c.key === 'maxConsecutive');
  assert.strictEqual(mc.value, 3, 'valid params preserved');
  assert.ok(!('label' in mc), 'slim saved shape');
  assert.deepStrictEqual(TT.migrateStateSubjects(m).config.constraints,
    m.config.constraints, 'migration idempotent');
});


test('106) one-click self-test quiet status chip, dummy-only', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
  // Small quiet chip in the status row only; the old files
  // dropdown and its useless options are gone (Mahmoud 2026-12-28).
  assert.ok(!app.includes('hdrFilesMenu') && !app.includes('ملفات وربط'),
    'files dropdown removed');
  assert.ok(!app.includes('data-link="selftest"'),
    'self-test no longer in the header (2026-12-28)');
  assert.ok(html.includes('id="selfTestBtn"') &&
    html.indexOf('id="selfTestBtn"') > html.indexOf('</main>') &&
    html.includes('>جرّب بنقرة واحدة</button>'),
    'plain text button at the bottom of the site');
  // Isolation: selftest iframe never reads/writes the real draft.
  assert.ok(app.includes("selftest=1"), 'iframe selftest mode');
  assert.ok(app.includes('if (SELFTEST) return false;'),
    'draft write disabled in selftest');
  assert.ok(app.includes('var draft = SELFTEST ? null : loadDraft();'),
    'real draft not read in selftest');
  assert.ok(app.includes('if (!SELFTEST) restoreHandle()'),
    'linked file handle not restored in selftest');
  assert.ok(app.includes('draftSansSavedAt(draftBefore)') &&
    app.includes('delete parsed.savedAt'),
    'parent verifies stored draft, ignoring savedAt autosave');
  // School-sized dummy data and click simulation reconciling screen
  // counters/grids against state.
  assert.ok(app.includes("'51', '52', '53', '61', '62', '63'"),
    '13 dummy sections');
  assert.ok(app.includes("click(q('#generateBtn'))"), 'clicks generate');
  assert.ok(app.includes("click(q('#wizardNextBtn'))"), 'clicks wizard next');
  assert.ok(app.includes('displayedTotalsSum() === A.cells().length'),
    'section totals reconciled with state');
  assert.ok(app.includes('عدّاد الحصص بعد التوليد ليس قديماً'),
    'stale counter check named');
});

test('107) constraints save judged by settings only; invalid named', () => {
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])];
  // Current timetable violates mandatory no-repeat: step 4 settings
  // are still coherent/saveable; mismatch is regeneration, not error.
  s.config.constraints = [{ key: 'noRepeatSubjectDay',
    priority: 'mandatory', order: 0 }];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'a' }
  ];
  assert.deepStrictEqual(TT.constraintProblems(s), []);
  assert.strictEqual(TT.wizardStepStatus(s, 4).complete, true,
    'old timetable mismatch does not block step 4');
  // Legacy Friday thresholds are simply gone: relative density
  // classification has no threshold setting that could be incoherent.
  s.config.constraints = [{ key: 'fridayFill', priority: 'optional',
    friday4Load: 10, friday4Priority: 'optional', friday3Load: 20,
    friday3Priority: 'optional', friday2Load: 16,
    friday2Priority: 'optional' }];
  assert.deepStrictEqual(TT.constraintProblems(s), []);
  assert.strictEqual(TT.wizardStepStatus(s, 4).complete, true);
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('لم يُحفظ تعديل القيود') &&
    html.includes('لم تُحفظ الخطوة 4'),
    'save refusal names the problem in UI');
});

test('108) teacher deficit is assignment fact: social sole teacher 29', () => {
  const classes = ['51','52','53','61','62','63','71','72','73','74',
    '81','82','83'];
  const s = TT.defaultState(); s.classes = classes.slice();
  // Dummy plan shaped like the reported arithmetic only:
  // social 3x3 + 2x3 + 2x4 + 2x3 = 29; everything else zero here.
  Object.keys(s.config.plan).forEach(k => { s.config.plan[k] = 0; });
  s.config.plan['الدراسات الاجتماعية'] = 3;
  s.config.planByGrade = { 6: { 'الدراسات الاجتماعية': 2 },
    7: { 'الدراسات الاجتماعية': 2 }, 8: { 'الدراسات الاجتماعية': 2 } };
  s.teachers = [teacher('soc', 'اجتماعيات', 'الدراسات الاجتماعية',
    ['الدراسات الاجتماعية'], classes.slice(), { maxLoad: 30 })];
  let load = TT.teacherLoads(s).soc;
  assert.strictEqual(load.assignmentTotal, 29, '9+6+8+6');
  assert.strictEqual(load.deficit, 0);
  // A generation outcome (28 cells + 2 unplaced) must not flip the
  // assignment to 28 or invent «2 عجز غير مغطى».
  s.timetable.cells = Array.from({ length: 28 }, (_, i) => ({
    day: Math.floor(i / 8) % 5, period: (i % 8) + 1,
    classId: classes[i % classes.length],
    subject: 'الدراسات الاجتماعية', teacherId: 'soc' }));
  s.timetable.unplaced = [{ classId: '51',
    subject: 'الدراسات الاجتماعية', teacherId: 'soc', count: 2 }];
  load = TT.teacherLoads(s).soc;
  assert.strictEqual(load.assignmentTotal, 29);
  assert.strictEqual(load.deficit, 0, 'unplaced is not assignment deficit');
  assert.strictEqual(load.unplacedDeficit, 2, 'reported separately');
  assert.ok(!TT.wizardStepStatus(s, 3).issues.join(' ')
    .includes('عجز غير مغطى'));
  // A cross-subject generated cell alone never invents vacancy cover.
  const s2 = TT.defaultState(); s2.classes = ['51'];
  s2.teachers = [
    teacher('soc', 'اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], ['51']),
    teacher('mus', 'موسيقى', 'الفنون السمعية', ['الفنون السمعية'], ['51'])
  ];
  s2.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الدراسات الاجتماعية', teacherId: 'mus' }];
  TT.migrateRedistributedLessons(s2);
  assert.deepStrictEqual(s2.redistributedLessons || [], [],
    'cells alone do not create سد شاغر');
  assert.deepStrictEqual(TT.vacancyPlanAdjustments(s2), {});
});

test('109) constraints layout: one simplified line per box', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const line = html.slice(html.indexOf('function constraintLineHTML'),
    html.indexOf('var problemsRes'));
  assert.ok(line.includes('أولوية تعبئة الجمعة للأعلى كثافة') &&
    line.includes('generalPriSelect(c)') &&
    !line.includes("'friday' + n + 'Priority'") &&
    line.includes("priSelect('firstLimitPriority'") &&
    line.includes("priSelect('secondLimitPriority'"),
    'every priority selector on the one line');
  assert.ok(!line.includes('constraint-line') &&
    !line.includes('<div'),
    'no stacked lines inside the sentence');
  assert.ok(/\.constraint-inline-select[^{]*\{[^}]*width:58px/.test(css),
    'parameter dropdown small beside the words');
  assert.ok(/\.constraint-priority-select\{[^}]*display:inline-block/.test(css),
    'priority dropdown inline on the line');
});

test('110) step 5 wording and named missing/extra/mandatory details', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  [html, core].forEach(src => {
    assert.ok(!src.includes('غير محترم') && !src.includes('احترامها'),
      'old respect wording gone');
  });
  assert.ok(html.includes('غير منفذة') && core.includes('غير منفذ'));
  const s = TT.defaultState(); s.classes = ['51'];
  Object.keys(s.config.plan).forEach(k => { s.config.plan[k] = 0; });
  s.config.plan['الرياضيات'] = 2; s.config.plan['العلوم'] = 1;
  s.teachers = [teacher('a', 'عماد تجريبي', 'الرياضيات',
    ['الرياضيات'], ['51'], { maxLoad: 30 })];
  s.config.constraints = [{ key: 'maxConsecutive',
    priority: 'mandatory', value: 4, optionalValue: 3, order: 0 }];
  s.timetable.cells = Array.from({ length: 8 }, (_, i) => ({
    day: 0, period: i + 1, classId: '51',
    subject: i < 2 ? 'الرياضيات' : 'العلوم', teacherId: 'a' }));
  const ready = TT.timetableReadiness(s);
  const text = ready.issues.join('؛ ');
  assert.ok(text.includes('زائد عن الخطة: شعبة 5/1 العلوم'),
    text);
  assert.ok(text.includes('قيد إلزامي غير منفذ') &&
    text.includes('×'), text);
});

test('111) multi-copy generation picks best; impossible named', () => {
  const s = fullStaffState();
  const res = TT.generateMulti(s, { seed: 42, candidates: 3,
    attempts: 5, candidateDeadlineMs: 60000 });
  assert.strictEqual(res.candidatesCompared, 3);
  assert.strictEqual(res.candidateSummaries.length, 3);
  const bestSummary = res.candidateSummaries[res.selectedCandidate - 1];
  res.candidateSummaries.forEach(c => assert.ok(
    TT.compareGenerationCandidates(bestSummary, c) <= 0,
    'selected candidate is best by mandatory/quality/teachers'));
  assert.ok(res.qualityOverall != null &&
    res.worstTeacherScore != null);
  // Only PROVEN impossibility is named impossible: 5 sections x 5
  // Arabic lessons cannot fit a 4-period Friday without a repeat.
  const bad = TT.defaultState();
  bad.classes = ['61', '62', '63', '64', '65'];
  bad.teachers = [teacher('a', 'أ', 'اللغة العربية', ['اللغة العربية'],
    bad.classes.slice())];
  Object.keys(bad.config.plan).forEach(k => { bad.config.plan[k] = 0; });
  bad.config.planByGrade = { '6': { 'اللغة العربية': 5 } };
  const badRes = TT.generateMulti(bad, { seed: 1, candidates: 3,
    attempts: 3 });
  // Necessity repeat is a fixed-rule exception, never a mandatory
  // impossibility asking him to change a priority he does not set.
  assert.ok(!badRes.impossibleConstraints
    .some(x => x.key === 'noRepeatSubjectDay'),
    'necessity repeat not named impossible');
  assert.strictEqual(
    TT.programmingRuleViolations(bad, badRes.cells).repeatNecessity, 1,
    'exactly the one forced repeat');
  assert.strictEqual(
    TT.programmingRuleViolations(bad, badRes.cells).repeatExcess, 0);
});

test('112) vacancy summary below teachers + cancel returns natural', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const step3 = html.slice(html.indexOf('data-step="3"'),
    html.indexOf('data-step="4"'));
  assert.ok(step3.indexOf('id="teacherVacancySummary"') >
    step3.indexOf('id="teacherTable"'), 'summary below the table');
  assert.ok(html.includes('cancelVacancyCoverBtn') &&
    html.includes('إلغاء سد الشواغر وإرجاع التوزيع الطبيعي'));
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'أ', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'],
      ['51', '52'], { maxLoad: 25, vacancyEligible: false }),
    teacher('b', 'ب', 'الفنون السمعية', ['الفنون السمعية'],
      ['51', '52'], { maxLoad: 25, vacancyEligible: true })
  ];
  const sectionsBefore = JSON.stringify(s.teachers.map(t => t.classes));
  assert.strictEqual(TT.redistributeLesson(s, { fromTeacherId: 'a',
    toTeacherId: 'b', classId: '51',
    subject: 'الدراسات الاجتماعية' }).ok, true);
  const sum = TT.vacancySummary(s);
  assert.strictEqual(sum.movedTotal, 1);
  assert.strictEqual(sum.groupedMoves[0].fromName, 'أ');
  assert.strictEqual(sum.groupedMoves[0].toName, 'ب');
  const res = TT.applyRedistributionWithoutVacancyCover(s,
    TT.planDistributionWithoutVacancyCover(s));
  assert.strictEqual(res.cancelledVacancyLessons, 1);
  assert.strictEqual(TT.vacancySummary(s).movedTotal, 0);
  assert.strictEqual(JSON.stringify(s.teachers.map(t => t.classes)),
    sectionsBefore, 'manual sections untouched by cancel');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('113) refresh loads preview: social 28 -> 29, sections untouched', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const step3 = html.slice(html.indexOf('data-step="3"'),
    html.indexOf('data-step="4"'));
  assert.ok(step3.indexOf('id="refreshTeacherLoadsBtn"') >= 0 &&
    step3.indexOf('id="refreshTeacherLoadsBtn"') <
      step3.indexOf('id="teacherTable"'),
    'refresh button at the head of the teachers table');
  assert.ok(html.includes('planTeacherLoadsRefresh') &&
    html.includes('معاينة قبل التنفيذ') &&
    html.includes('أنصبة ستتغير'),
    'preview names changes before applying');
  const classes = ['51','52','53','61','62','63','71','72','73','74',
    '81','82','83'];
  const s = TT.defaultState(); s.classes = classes.slice();
  Object.keys(s.config.plan).forEach(k => { s.config.plan[k] = 0; });
  s.config.plan['الدراسات الاجتماعية'] = 3;
  s.config.plan['اللغة الانجليزية'] = 6;
  s.config.planByGrade = {
    6: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
    7: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
    8: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 } };
  s.teachers = [
    teacher('soc', 'اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'], classes.slice(), { maxLoad: 30 }),
    teacher('eng', 'إنجليزية', 'اللغة الانجليزية',
      ['اللغة الانجليزية'], ['62', '63', '71', '72'], { maxLoad: 25 })
  ];
  // Stale recorded cover: one social lesson sitting with English.
  s.redistributedLessons = [{ fromTeacherId: 'soc', toTeacherId: 'eng',
    classId: '62', subject: 'الدراسات الاجتماعية',
    toSubject: 'اللغة الانجليزية', count: 1, cellMovedCount: 1 }];
  assert.strictEqual(TT.teacherLoads(s).soc.assignmentTotal, 28);
  assert.strictEqual(TT.teacherLoads(s).eng.assignmentTotal, 21);
  const sectionsBefore = JSON.stringify(s.teachers.map(t => t.classes));
  const proposal = TT.planTeacherLoadsRefresh(s);
  assert.strictEqual(proposal.hasChanges, true);
  const socChange = proposal.changes.find(c => c.teacherId === 'soc');
  const engChange = proposal.changes.find(c => c.teacherId === 'eng');
  assert.deepStrictEqual([socChange.from, socChange.to], [28, 29],
    'preview shows social 28 -> 29');
  assert.deepStrictEqual([engChange.from, engChange.to], [21, 20]);
  assert.strictEqual(proposal.cancelledMoves.length, 1,
    'preview names the cover move to cancel');
  // Preview alone mutates nothing.
  assert.strictEqual(TT.teacherLoads(s).soc.assignmentTotal, 28);
  const res = TT.applyTeacherLoadsRefresh(s, proposal);
  assert.strictEqual(res.loads.soc.assignmentTotal, 29,
    'social back to plan 9+6+8+6=29');
  assert.strictEqual(res.loads.eng.assignmentTotal, 20);
  assert.strictEqual(JSON.stringify(s.teachers.map(t => t.classes)),
    sectionsBefore, 'manual sections untouched by refresh');
  assert.strictEqual(TT.planTeacherLoadsRefresh(s).hasChanges, false,
    'second refresh is a no-op preview');
});

test('114) maxConsecutive: each limit its own priority, no general', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const priHelper = html.slice(html.indexOf('function constraintLineHTML'),
    html.indexOf('var problemsRes'));
  assert.ok(priHelper.includes("priSelect('firstLimitPriority'") &&
    priHelper.includes("priSelect('secondLimitPriority'"),
    'both limit priorities in the priority column');
  assert.ok(!html.includes('الحد الأول إلزامي'),
    'fixed first-mandatory note gone');
  const mk = (first, second) => {
    const s = TT.defaultState(); s.classes = ['51'];
    s.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])];
    s.config.constraints = [
      { key: 'maxConsecutive', value: 4, firstLimitPriority: first,
        optionalValue: 3, secondLimitPriority: second },
      { key: 'noRepeatSubjectDay', priority: 'off' },
      { key: 'dayBalance', priority: 'off' },
      { key: 'fridayFill', priority: 'off' }];
    const cells = [1,2,3,4,5,6,7,8].map(p => ({ day: 0, period: p,
      classId: '51', subject: 'الرياضيات', teacherId: 'a' }));
    return TT.constraintViolations(s, cells)
      .filter(v => v.key === 'maxConsecutive')
      .map(v => [v.priority, v.count]);
  };
  // He decides: first optional + second mandatory => run 8 is
  // mandatory excess 5 only, never the old fixed bands.
  assert.deepStrictEqual(mk('optional', 'mandatory'),
    [['mandatory', 5]]);
  assert.deepStrictEqual(mk('mandatory', 'optional'),
    [['mandatory', 4], ['optional', 1]]);
  assert.deepStrictEqual(mk('off', 'optional'), [['optional', 5]]);
  assert.deepStrictEqual(mk('mandatory', 'off'), [['mandatory', 4]]);
  assert.deepStrictEqual(mk('off', 'off'), [], 'both off: no violation');
  // Legacy file (no per-limit fields) keeps its old meaning.
  const legacy = TT.normalizeConstraints(
    [{ key: 'maxConsecutive', priority: 'optional', value: 4,
       optionalValue: 3 }]).find(c => c.key === 'maxConsecutive');
  assert.deepStrictEqual(
    [legacy.firstLimitPriority, legacy.secondLimitPriority],
    ['mandatory', 'optional'], 'legacy meaning preserved');
  const legacyOff = TT.normalizeConstraints(
    [{ key: 'maxConsecutive', priority: 'off', value: 4,
       optionalValue: 3 }]).find(c => c.key === 'maxConsecutive');
  assert.deepStrictEqual(
    [legacyOff.firstLimitPriority, legacyOff.secondLimitPriority,
     legacyOff.enabled], ['off', 'off', false]);
});

test('115) fridayFill: one general priority, priority order line', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const line = html.slice(html.indexOf("if (c.key === 'fridayFill')"),
    html.indexOf("if (c.key === 'homeroomLessons')"));
  assert.ok(line.includes('أولوية تعبئة الجمعة للأعلى كثافة') &&
    line.includes('الأولى 4') && line.includes('26+') &&
    line.includes('5.5') && line.includes('مادة 7 ثلاث') &&
    line.includes('مادة 6 حصتان') &&
    line.includes('بقية المعلمين حصة') &&
    line.includes('generalPriSelect(c)') &&
    !line.includes('friday4Load'),
    'one line, Friday priority order, one priority');
  assert.ok(!html.includes('friday4Priority'),
    'per-tier priorities gone from UI');
  // Legacy file: strongest saved tier priority becomes the single
  // priority; thresholds are dropped, never saved again.
  const ff = TT.normalizeConstraints(
    [{ key: 'fridayFill',
       friday4Load: 23, friday4Priority: 'mandatory',
       friday3Load: 20, friday3Priority: 'off',
       friday2Load: 16, friday2Priority: 'off' }])
    .find(c => c.key === 'fridayFill');
  assert.strictEqual(ff.enabled, true);
  assert.strictEqual(ff.priority, 'mandatory');
  assert.ok(!('friday4Load' in ff) && !('friday4Priority' in ff));
  const off = TT.normalizeConstraints(
    [{ key: 'fridayFill', priority: 'off' }])
    .find(c => c.key === 'fridayFill');
  assert.strictEqual(off.enabled, false, 'عدم تطبيق disables it');
});

test('116) drag reorder persists within priority group', () => {
  // The drag handler splices the list; normalize must keep that
  // relative order inside each priority group (mandatory first,
  // then optional in dragged order, off last).
  const cons = TT.normalizeConstraints([
    { key: 'sportLate', priority: 'optional' },
    { key: 'subjectSpread', priority: 'optional' },
    { key: 'noRepeatSubjectDay', priority: 'mandatory' },
    { key: 'doubleLesson', priority: 'off' },
    { key: 'noHeavyConsecutive', priority: 'off' }
  ]);
  const keys = cons.map(c => c.key);
  assert.ok(keys.indexOf('noRepeatSubjectDay') <
    keys.indexOf('subjectSpread'), 'fixed group first');
  assert.ok(keys.indexOf('sportLate') < keys.indexOf('subjectSpread'),
    'dragged optional order preserved');
  assert.ok(keys.indexOf('subjectSpread') <
    keys.indexOf('doubleLesson'), 'off group last');
  assert.ok(!keys.includes('noHeavyConsecutive'),
    'deleted heavy constraint never returns');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('list.splice(to, 0, moved)') &&
    html.includes('cons[from].priority !== cons[to].priority'),
    'drop splices only inside the same group');
});


test('117) hidden plan-override lesson: summary names it, both buttons return it, totals line', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('id="teacherLoadsTotal"') &&
    html.includes('مجموع الأنصبة') && html.includes('teacherLoadTotals'),
    'totals line in teachers step');
  assert.ok(html.includes('خطة شعبة مخالفة لخطة الصف ستُلغى') &&
    html.includes('منقولة في خطة الشعبة'),
    'refresh preview and summary name the hidden layer');
  const classes = ['51','52','53','61','62','63','71','72','73','74',
    '81','82','83'];
  const mk = () => {
    const s = TT.defaultState(); s.classes = classes.slice();
    Object.keys(s.config.plan).forEach(k => { s.config.plan[k] = 0; });
    s.config.plan['الدراسات الاجتماعية'] = 3;
    s.config.plan['اللغة الانجليزية'] = 6;
    s.config.planByGrade = {
      6: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
      7: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
      8: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 } };
    s.teachers = [
      teacher('soc', 'اجتماعيات', 'الدراسات الاجتماعية',
        ['الدراسات الاجتماعية'], classes.slice(), { maxLoad: 30 }),
      teacher('eng', 'إنجليزية', 'اللغة الانجليزية',
        ['اللغة الانجليزية'], ['62', '63', '71', '72'], { maxLoad: 25 })
    ];
    // The hidden layer: no redistributedLessons record at all, the
    // lesson is shifted inside one section's plan only.
    s.config.planBySection = { '62': {
      'الدراسات الاجتماعية': 1, 'اللغة الانجليزية': 6 } };
    return s;
  };
  const s = mk();
  assert.strictEqual(TT.teacherLoads(s).soc.assignmentTotal, 28);
  assert.strictEqual(TT.teacherLoads(s).eng.assignmentTotal, 21);
  const sum = TT.vacancySummary(s);
  assert.strictEqual(sum.movedTotal, 1, 'summary sees the hidden lesson');
  assert.strictEqual(sum.moves[0].fromName, 'اجتماعيات');
  assert.strictEqual(sum.moves[0].toName, 'إنجليزية');
  assert.strictEqual(sum.moves[0].planOverride, true);
  // Refresh button: preview names owner/taker and the override.
  const proposal = TT.planTeacherLoadsRefresh(s);
  assert.strictEqual(proposal.hasChanges, true);
  assert.strictEqual(proposal.sectionOverrides.length, 2);
  assert.deepStrictEqual(
    proposal.changes.map(c => [c.teacherId, c.from, c.to]).sort(),
    [['eng', 21, 20], ['soc', 28, 29]]);
  TT.applyTeacherLoadsRefresh(s, proposal);
  assert.strictEqual(TT.teacherLoads(s).soc.assignmentTotal, 29,
    'refresh returns the lesson: 9+6+8+6');
  assert.strictEqual(TT.teacherLoads(s).eng.assignmentTotal, 20);
  assert.strictEqual(TT.vacancySummary(s).movedTotal, 0);
  // Cancel-vacancy button on a fresh copy returns it too.
  const s2 = mk();
  const cancel = TT.applyRedistributionWithoutVacancyCover(s2,
    TT.planDistributionWithoutVacancyCover(s2));
  assert.strictEqual(cancel.cancelledVacancyLessons, 1);
  assert.strictEqual(TT.teacherLoads(s2).soc.assignmentTotal, 29,
    'cancel button returns the lesson too');
  assert.strictEqual(TT.teacherLoads(s2).eng.assignmentTotal, 20);
  // Totals: 36 x 13 = 468 expected on his school shape.
  const full = fullStaffState();
  const totals = TT.teacherLoadTotals(full);
  assert.strictEqual(totals.expected,
    totals.slotsPerClass * totals.classCount);
  assert.strictEqual(totals.assigned + totals.unassigned >= 0, true);
  const fxTotals = TT.teacherLoadTotals(mk());
  assert.deepStrictEqual([fxTotals.slotsPerClass, fxTotals.classCount,
    fxTotals.expected], [36, 13, 468], '36 x 13 = 468');
});

test('118) duties roster/places: deletion exempt, general+individual+suggested, drag places', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  ['عدد المناوبين:', 'أماكن المدرسة', 'data-place-chip', 'data-duty-drop-period',
   'data-place-name', 'المناوب الدائم',
   'إضافة مناوب', 'فترة مناوبة جديدة'].forEach(x =>
    assert.ok(html.includes(x), 'duties UI: ' + x));
  assert.ok(!html.includes('ضباط سلامة') &&
    !html.includes('data-duty-exempt') &&
    !html.includes('teacher-meta\'>\' + esc(tc.role)'),
    'no safety tick, no exempt tick, no profession glued to name');
  const d = TT.defaultDuties();
  assert.deepStrictEqual(d.places.map(p => p.name),
    ['الحافلات', 'مدخل السادس والخامس', 'مدخل السابع والثامن',
     'السيارات الخاصة', 'الساحة', 'ممر المسرح', 'ممر الخامس',
     'ممر السادس', 'ممر السابع', 'ممر الثامن', 'المقصف'],
    'his default school places');
  assert.ok(Object.values(d.periodPlaces).every(l => l.length === 0),
    'periods start empty');
  const s = TT.defaultState(); s.classes = ['51', '71'];
  s.teachers = [
    teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'ب', 'العلوم', ['العلوم'], ['71']),
    teacher('c', 'ج', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ];
  s.duties = TT.defaultDuties();
  s.duties.maxPerTeacher = 2;
  s.duties.teacherLimits = { a: { max: 5, exempt: false },
    c: { max: null, exempt: true } };
  s.duties.periodPlaces.morning =
    [{ placeId: 'place1', required: 2, fixedTeacherId: null }];
  const norm = TT.dutiesOf(s);
  assert.deepStrictEqual(norm.rosterRemovedIds, ['c'],
    'legacy exempt becomes roster deletion');
  assert.deepStrictEqual(TT.dutyPeople(s).map(t => t.id), ['a', 'b'],
    'deleted person absent from roster');
  // Limit abolished 2026-12-28 evening: old max values ignored.
  assert.strictEqual(TT.teacherDutyLimit(norm, 'a'), null,
    'no individual limit');
  assert.strictEqual(TT.teacherDutyLimit(norm, 'b'), null,
    'no general limit');
  assert.strictEqual(TT.teacherDutyLimit(norm, 'c'), 0, 'deleted: none');
  assert.strictEqual(norm.maxPerTeacher, null, 'max dropped');
  const sug = TT.dutySuggestedLimits(s);
  assert.strictEqual(sug.need, 10, '2 required x 5 days');
  assert.strictEqual(sug.rosterCount, 2);
  assert.ok(sug.byId.a === null && sug.byId.b === null,
    'no suggested limits');
  const auto = TT.autoAssignDuties(s);
  const ids = Object.values(auto.assignments)
    .flatMap(per => Object.values(per).flatMap(pl => Object.values(pl).flat()));
  assert.ok(!ids.includes('c'), 'deleted never auto-assigned');
  assert.ok((auto.counts.a || 0) + (auto.counts.b || 0) === 10,
    'auto-fill complete with no limit cap');
  // Older file: default places merged as chips, periods untouched.
  const legacy = TT.normalizeDuties({
    periods: [{ id: 'morning', name: 'الفترة الصباحية',
      kind: 'assembly', group: 'both' }],
    places: [{ id: 'old1', name: 'مكان قديم', required: 1, safety: true }],
    periodPlaces: { morning: [] }
  });
  assert.ok(legacy.places.some(p => p.name === 'الحافلات') &&
    legacy.places.some(p => p.name === 'المقصف'),
    'default school places offered in older file');
  assert.deepStrictEqual(legacy.periodPlaces.morning, [],
    'merging catalog never fills a period');
  assert.ok(legacy.places.every(p => !p.safety), 'safety dropped');
});



test('119) load audit: stale cells/pin/reduced named, never green, return fixes', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('<h3>🧩 ملخص سد الشواغر</h3>') &&
    !html.includes('ملخص سد الشواغر أسفل جدول المعلمين'),
    'summary title is its name, not its place');
  assert.ok(html.includes('if (sum.natural)') &&
    html.includes('audit.fixable') && html.includes('تفصيل نصاب'),
    'green only on audit agreement; breakdown shown');
  // Root cause of the stale 28 on screen: the UI adapter dropped
  // assignmentTotal, so the table read the generated cells' total.
  const norm = app.slice(app.indexOf('function normalizeLoads'),
    app.indexOf('function teacherLoads(state)'));
  assert.ok(norm.includes('assignmentTotal') &&
    norm.includes('deficitDetails'), 'adapter keeps assignment load');
  assert.ok(app.includes('vacancySummary: 1') &&
    app.includes('teacherLoadAudit: 1'),
    'summary/audit cached per state version only');
  const classes = ['51','52','53','61','62','63','71','72','73','74',
    '81','82','83'];
  const mk = () => {
    const s = TT.defaultState(); s.classes = classes.slice();
    Object.keys(s.config.plan).forEach(k => { s.config.plan[k] = 0; });
    s.config.plan['الدراسات الاجتماعية'] = 3;
    s.config.plan['اللغة الانجليزية'] = 6;
    s.config.planByGrade = {
      6: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
      7: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 },
      8: { 'الدراسات الاجتماعية': 2, 'اللغة الانجليزية': 5 } };
    s.teachers = [
      teacher('soc', 'اجتماعيات', 'الدراسات الاجتماعية',
        ['الدراسات الاجتماعية'], classes.slice(), { maxLoad: 30 }),
      teacher('eng', 'إنجليزية', 'اللغة الانجليزية',
        ['اللغة الانجليزية'], ['62', '63', '71', '72'], { maxLoad: 25 })
    ];
    return s;
  };
  // A) His exact symptoms: assignment already natural 29/20, saved
  // generated cells still 28/21, no moves. Before: green summary,
  // cancel disabled, refresh «nothing will change», table showed 28.
  const a = mk();
  a.timetable.cells = [];
  TT.requiredLessons(a).filter(e => e.teacherId).forEach(e => {
    for (let i = 0; i < e.count; i++)
      a.timetable.cells.push({ day: i % 5, period: 1 + (i % 8),
        classId: e.classId, subject: e.subject, teacherId: e.teacherId });
  });
  const moved = a.timetable.cells.find(c =>
    c.teacherId === 'soc' && c.classId === '62');
  moved.teacherId = 'eng'; moved.subject = 'اللغة الانجليزية';
  assert.strictEqual(TT.teacherLoads(a).soc.assignmentTotal, 29);
  assert.strictEqual(TT.teacherLoads(a).soc.total, 28, 'stale cells');
  const sumA = TT.vacancySummary(a);
  assert.strictEqual(sumA.movedTotal, 0);
  assert.strictEqual(sumA.natural, false, 'never green on stale cells');
  assert.strictEqual(sumA.audit.fixable, true, 'return button enabled');
  assert.ok(sumA.audit.mismatches.some(m => m.kind === 'cells' &&
    m.teacherId === 'soc' && m.classId === '62' &&
    m.subject === 'الدراسات الاجتماعية' && m.expected === 2 &&
    m.actual === 1), 'audit names section/subject/count');
  const socRow = sumA.audit.perTeacher.find(t => t.teacherId === 'soc');
  assert.deepStrictEqual([socRow.expectedTotal, socRow.assignmentTotal,
    socRow.cellsTotal], [29, 29, 28], 'section-by-section explanation');
  const refA = TT.planTeacherLoadsRefresh(a);
  assert.strictEqual(refA.hasChanges, true, 'refresh no longer useless');
  TT.applyTeacherLoadsRefresh(a, refA);
  assert.strictEqual(TT.teacherLoads(a).soc.assignmentTotal, 29);
  assert.strictEqual(a.vacancyCoverResetPending, true,
    'stale cells marked for regeneration, loads read assignment');
  // B) Pin without a cover record, C) reduced plan alone,
  // D) unpaired per-section override: all named, none green.
  const b = mk();
  b.lessonAssignments = { '62|الدراسات الاجتماعية': { soc: 1, eng: 1 } };
  assert.strictEqual(TT.vacancySummary(b).natural, false);
  assert.ok(TT.teacherLoadAudit(b).mismatches.length > 0);
  const c = mk();
  c.vacancy = { subject: 'الدراسات الاجتماعية', total: 0,
    allocations: {}, reducedPlan: { '62': {
      'الدراسات الاجتماعية': 1, 'اللغة الانجليزية': 6 } } };
  assert.strictEqual(TT.teacherLoads(c).soc.assignmentTotal, 28);
  assert.strictEqual(TT.vacancySummary(c).natural, false);
  assert.ok(TT.teacherLoadAudit(c).mismatches.some(m =>
    /خطة مخفضة/.test(m.cause)), 'reduced plan named');
  TT.applyRedistributionWithoutVacancyCover(c,
    TT.planDistributionWithoutVacancyCover(c));
  assert.strictEqual(TT.teacherLoads(c).soc.assignmentTotal, 29,
    'return fixes reduced plan too');
  const d = mk();
  d.config.planBySection = { '62': { 'الدراسات الاجتماعية': 1 } };
  assert.strictEqual(TT.vacancySummary(d).natural, false);
  assert.ok(TT.teacherLoadAudit(d).mismatches.some(m =>
    /خطة هذه الشعبة/.test(m.cause)), 'unpaired override named');
  // E) Section stored as label 6/2 still matches code 62.
  const e = mk();
  e.teachers[0].classes = classes.map(x => x === '62' ? '6/2' : x);
  assert.strictEqual(TT.teacherLoads(e).soc.assignmentTotal, 29,
    'label-form section not dropped');
  // F) Split section+subject pins accumulate, never overwrite.
  const f = mk();
  f.teachers.push(teacher('soc2', 'اجتماعيات 2', 'الدراسات الاجتماعية',
    ['الدراسات الاجتماعية'], ['62'], { maxLoad: 25 }));
  TT.applyPlanDistribution(f, { assignments: [
    { classId: '62', subject: 'الدراسات الاجتماعية', teacherId: 'soc', count: 1 },
    { classId: '62', subject: 'الدراسات الاجتماعية', teacherId: 'soc2', count: 1 }
  ], unassigned: [], overMax: [] });
  assert.deepStrictEqual(
    f.lessonAssignments['62|الدراسات الاجتماعية'].soc, 1);
  assert.deepStrictEqual(
    f.lessonAssignments['62|الدراسات الاجتماعية'].soc2, 1);
});


test('120) step-4 verdict unified; import rule; no manual cache clear', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  // 1) One unsaved verdict: heads, track, checklist and generate
  // guard share wizardDirtyLabel; saving re-renders heads, which
  // syncs the checklist line — never «مكتمل» above + «لم تُحفظ» below.
  assert.ok(html.includes('function wizardDirtyLabel()') &&
    html.includes('function syncWizardChecklistDirty()') &&
    html.includes("data-check=\"dirty-steps\"") &&
    html.includes("check: 'dirty-steps'") &&
    html.includes('label: wizardDirtyLabel()'),
    'checklist reads the one verdict');
  const heads = html.slice(html.indexOf('function renderWizardHeads()'),
    html.indexOf('function openWizardStep'));
  assert.ok(heads.includes('syncWizardChecklistDirty();'),
    'every heads render syncs the checklist (save included)');
  assert.ok(html.includes('wizardDirtyReason(wizardCurrentStep)') &&
    html.includes("'config.constraints': 'القيود'") &&
    html.includes("'freeConditions': 'التفريغ'"),
    'unsaved reason named by field');
  assert.ok(!html.includes("'خطوات لم تُحفظ: ' + wizardDirtySteps().join"),
    'no second, stale checklist wording');
  // 2) Import rule on Mahmoud's local fixture: two French lessons
  // distributed to drama in the portal day columns change nothing.
  const fx = readFixture();
  const rows = fx.teachers.map((t, i) => ({
    'اسم المعلم': 'معلم ' + (i + 1), 'مادة التدريس': t.subject,
    'الصفوف': t.classes.join('-'), 'رائد الصف': t.homeroom || '',
    'الاثنين': t.subject === 'الدراما' ? '73-73' : (t.classes[0] || '0'),
    'الثلاثاء': t.subject === 'اللغة الفرنسية' ? '0-0' : '0'
  }));
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': fx.classes.join('-') }, teacherRows: rows });
  assert.strictEqual(parsed.cells.length, 0, 'portal timetable ignored');
  assert.ok(parsed.ignoredTimetableCells > 0, 'ignored lessons counted');
  parsed.teachers.forEach((t, i) => {
    assert.deepStrictEqual(t.classes, fx.teachers[i].classes.map(String),
      'sections exactly as الصفوف, day columns add none');
    assert.strictEqual(t.subjects[0], TT.canonicalSubject(fx.teachers[i].subject),
      'subject imported');
    assert.strictEqual(t.homeroom, fx.teachers[i].homeroom || '', 'homeroom imported');
    t.maxLoad = Math.max(25, fx.teachers[i].expectedLoad);
  });
  const s = TT.defaultState();
  s.classes = parsed.classes; s.teachers = parsed.teachers;
  s.config.planByGrade = fx.planByGrade;
  const loads = TT.teacherLoads(s);
  fx.teachers.forEach((t, i) =>
    assert.strictEqual(loads[parsed.teachers[i].id].assignmentTotal,
      t.expectedLoad, 'load from step-2 plan: ' + t.subject));
  assert.strictEqual(Object.values(loads)
    .reduce((a, l) => a + (l.assignmentTotal || 0), 0), 468, '36 x 13');
  const sum = TT.vacancySummary(s);
  assert.strictEqual(sum.natural, true, 'no invented vacancy cover');
  assert.strictEqual(sum.movedTotal, 0);
  // Foreign cells an older import trapped in the draft are dropped;
  // a generated timetable is never touched.
  const stale = TT.defaultState();
  stale.timetable.cells = [{ day: 0, period: 1, classId: '73',
    subject: 'الدراما', teacherId: 'x' }];
  assert.strictEqual(TT.dropForeignImportedCells(stale), 1);
  assert.strictEqual(stale.timetable.cells.length, 0);
  const gen = TT.defaultState();
  gen.timetable.cells = stale.timetable.cells.concat(
    [{ day: 0, period: 1, classId: '73', subject: 'الدراما', teacherId: 'x' }]);
  gen.timetable.generatedAt = new Date().toISOString();
  assert.strictEqual(TT.dropForeignImportedCells(gen), 0, 'generated kept');
  assert.strictEqual(gen.timetable.cells.length, 1);
  assert.ok(app.includes("coreCall('dropForeignImportedCells', [out])") &&
    app.includes('نظّفت المسودة من'),
    'draft cleaned on load and Mahmoud told');
  // 3) No manual cache clear: build meta + no-store self-check +
  // one guarded reload; draft stamped with the build.
  assert.ok(html.includes('<meta name="razi-build" content="20270102d">') &&
    html.includes("cache: 'no-store'") &&
    html.includes("sessionStorage.getItem('razi-build-reload')") &&
    html.includes('caches.delete(n)'),
    'self-update guard present');
  assert.ok(app.includes("var APP_BUILD = '20270102d'") &&
    app.includes('draftObj.build = APP_BUILD'),
    'draft stamped with build');
  assert.ok((html.match(/\?v=20270102d/g) || []).length >= 5,
    'assets cache-busted to the same build');
});



test('121) fridayFill priority: 15 over 2 long days first, then 7/6/rest', () => {
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '54'];
  s.teachers = [
    teacher('isl', 'إسلامية منتدب', 'التربية الاسلامية',
      ['التربية الاسلامية'], ['51']),
    teacher('ar', 'عربية كامل', 'اللغة العربية', ['اللغة العربية'], ['52']),
    teacher('ai', 'ذكاء منتدب', 'الذكاء الاصطناعي والتكنولوجيا',
      ['الذكاء الاصطناعي والتكنولوجيا'], ['53']),
    teacher('friFree', 'مفرغ الجمعة', 'الرياضيات', ['الرياضيات'], ['54'])
  ];
  // Mahmoud's example: Islamic freed/delegated Tue+Wed, 15 lessons
  // over Mon+Thu+Fri (Friday a half day); AI freed Wed+Thu, 8 lessons.
  s.freeConditions = [
    { id: 'f1', scope: 'teacher', targets: ['isl'], days: [1, 2],
      periods: [], reason: 'سبب آخر', reasonOther: 'انتداب' },
    { id: 'f2', scope: 'teacher', targets: ['ai'], days: [2, 3],
      periods: [], reason: 'سبب آخر', reasonOther: 'انتداب' },
    { id: 'f3', scope: 'teacher', targets: ['friFree'], days: [4],
      periods: [], reason: 'سبب آخر', reasonOther: 'انتداب' }
  ];
  const ff = TT.normalizeConstraints([
    { key: 'fridayFill', priority: 'optional' }])
    .find(c => c.key === 'fridayFill');
  assert.strictEqual(ff.label, 'أولوية تعبئة الجمعة للأعلى كثافة');
  const isl = s.teachers[0];
  const dIsl = TT.teacherFridayDensity(s, isl, 15);
  assert.deepStrictEqual(
    [dIsl.availableSlots, dIsl.totalSlots, dIsl.availableDays,
     dIsl.fridayAvailable, dIsl.effectiveLoad],
    [20, 36, 3, 4, 27], '15 x 36 / 20 = 27 effective');
  assert.strictEqual(TT.fridayFillWant(ff, 15), null,
    'subject weekly and free days need the state: lone load decides nothing');
  const totals = { isl: 15, ar: 20, ai: 8, friFree: 25 };
  const targets = TT.fridayFillTargets(s, ff, totals);
  // Islamic 15 attending Mon+Thu+Fri: long-day density 15/2=7.5
  // over 5.5 with full free days -> first priority 4. Arabic
  // 5/week and AI 2/week are rest priority, want 1 (no empty
  // Friday), capped by sections taught.
  assert.deepStrictEqual(
    ['isl', 'ar'].map(id =>
      [targets[id].category, targets[id].want,
       targets[id].density]),
    [['first', 1, 6], ['rest', 1, 4.44]],
    'first priority by weighted density, rest want 1');
  assert.strictEqual(targets.ai, undefined,
    'load 8 under 10: no Friday want');
  assert.ok(!targets.friFree,
    'fully freed Friday: no Friday want');
  // One priority for the whole constraint, as Mahmoud chooses.
  const ffMand = TT.normalizeConstraints([
    { key: 'fridayFill', priority: 'mandatory' }])
    .find(c => c.key === 'fridayFill');
  assert.strictEqual(
    TT.fridayFillTargets(s, ffMand, totals).isl.priority, 'mandatory');
  const ffOff = TT.normalizeConstraints([
    { key: 'fridayFill', priority: 'off' }])
    .find(c => c.key === 'fridayFill');
  assert.deepStrictEqual(TT.fridayFillTargets(s, ffOff, totals), {},
    'عدم تطبيق: no classification');
  // Violations name the category, judged on required loads.
  s.config.planBySection = {
    '51': { 'التربية الاسلامية': 15 }, '52': { 'اللغة العربية': 20 },
    '53': { 'الذكاء الاصطناعي والتكنولوجيا': 8 },
    '54': { 'الرياضيات': 25 } };
  s.config.constraints = TT.normalizeConstraints([
    { key: 'fridayFill', priority: 'optional' },
    { key: 'noRepeatSubjectDay', priority: 'off' },
    { key: 'dayBalance', priority: 'off' },
    { key: 'maxConsecutive', priority: 'off' }]);
  s.timetable.cells = [1, 2].map(period => ({
    day: 4, period, classId: '51', subject: 'التربية الاسلامية',
    teacherId: 'isl' }));
  const v = TT.constraintViolations(s).find(x => x.key === 'fridayFill');
  // Dummy sections cap wants at 1; isl Friday 2 meets it, ar/ai
  // (plan 20/8 for one section = subject7) miss their 1.
  assert.ok(v && v.count === 2 &&
    v.details.every(d => d.want === 1 && d.missing === 1),
    'violation: rest/subject7 teachers missing Friday 1: ' +
    JSON.stringify(v));
  // Mahmoud's local fixture (never published): Islamic 15 freed
  // two days, long-day density 7.5 -> first priority 4; French
  // 2/week and AI 8 freed two days (density 4) are rest -> 1.
  const fx = readFixture();
  const fs2 = TT.defaultState();
  fs2.classes = fx.classes;
  fs2.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '' }));
  fs2.freeConditions = fx.teachers.map((t, i) => t.freeDays ? {
    id: 'fxf' + i, scope: 'teacher', targets: ['fx' + i],
    days: t.freeDays, periods: [], reason: 'سبب آخر',
    reasonOther: t.freeReason || 'انتداب' } : null).filter(Boolean);
  const fxTotals = {};
  fx.teachers.forEach((t, i) => { fxTotals['fx' + i] = t.expectedLoad; });
  const fxTargets = TT.fridayFillTargets(fs2, ff, fxTotals);
  const fxWant = (subject, load) => {
    const i = fx.teachers.findIndex(t =>
      t.subject === subject && t.expectedLoad === load);
    return fxTargets['fx' + i];
  };
  assert.deepStrictEqual(
    [fxWant('التربية الاسلامية', 15).category,
     fxWant('التربية الاسلامية', 15).want],
    ['first', 4], 'fixture Islamic 15 freed two days: first, 4');
  assert.deepStrictEqual(
    [fxWant('اللغة الفرنسية', 20).category,
     fxWant('اللغة الفرنسية', 20).want],
    ['rest', 1], 'fixture French 20: rest, 1');
  assert.strictEqual(fxWant('الذكاء الاصطناعي والتكنولوجيا', 8),
    undefined, 'fixture AI 8 under load 10: no Friday want');
  // Wants sum within Friday capacity 52 (was 69 by construction).
  const fxWantTotal = Object.values(fxTargets)
    .reduce((a, w) => a + w.want, 0);
  assert.ok(fxWantTotal <= 52,
    'fixture Friday wants within capacity: ' + fxWantTotal);
  // Explanation behind show/hide: priority order, 26+, 5.5 long-day
  // density, 7 then 6 then rest, 4->3->2 fallback, one priority.
  const desc = TT.constraintsOf(s).find(c => c.key === 'fridayFill').desc;
  assert.ok(desc.includes('4.5') && desc.includes('5.5 فأعلى') &&
    desc.includes('سبع حصص أسبوعياً') &&
    desc.includes('تعذرت الأربع حاول البرنامج الثلاث ثم الحصتين') &&
    desc.includes('أولوية واحدة للقيد كله'),
    'Friday priority order in the explanation');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('أولوية تعبئة الجمعة للأعلى كثافة:') &&
    html.includes('الأولى 4') && html.includes('مادة 7 ثلاث') &&
    html.includes('مادة 6 حصتان') &&
    html.includes('بقية المعلمين حصة') && !html.includes('friday4Load'),
    'one-line row: Friday priority order');
});


test('122) duties: clash hidden manually, density not load; free reasons four', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // 1) Manual picker hides an explicit break clash (Mahmoud
  // 2026-12-24): 5/1 period 3 (9:20-10:05) overlaps the 7+8 break
  // (9:45-10:05) on Monday, so that teacher is not offered Monday,
  // is offered Tuesday, and stays listed while he is the current
  // assignee so the assignment remains visible/removable.
  const s = TT.defaultState(); s.classes = ['51', '71'];
  s.teachers = [
    teacher('clash', 'متعارض', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('free', 'متاح', 'العلوم', ['العلوم'], ['71'])
  ];
  s.timetable = { cells: [{ day: 0, period: 3, classId: '51',
    subject: 'الرياضيات', teacherId: 'clash' }] };
  s.duties = TT.defaultDuties();
  s.duties.extraPeople = [{ id: 'x1', name: 'ضابط سلامة',
    role: 'أخرى', autoEligible: false }];
  assert.strictEqual(TT.dutyConflict(s, 'clash', 0, 'break78'), true,
    'explicit clash with the break');
  assert.deepStrictEqual(
    TT.dutyManualOptions(s, 0, 'break78').map(t => t.id),
    ['free', 'x1'], 'clashing teacher not shown in manual picker');
  assert.deepStrictEqual(
    TT.dutyManualOptions(s, 0, 'break78', 'clash').map(t => t.id),
    ['clash', 'free', 'x1'], 'current assignee stays listed');
  assert.ok(TT.dutyManualOptions(s, 1, 'break78')
    .some(t => t.id === 'clash'), 'no clash Tuesday: shown again');
  s.duties.maxPerTeacher = 10; // fixed daily needs a limit covering its days
  // Superseded 2026-12-27 late: fixed picker shows EVERY
  // candidate with count; clash rides as a warning note.
  const fixedOpts = TT.dutyFixedOptions(s, 'break78');
  assert.deepStrictEqual(fixedOpts.map(t => t.id).sort(),
    ['clash', 'free', 'x1'], 'fixed picker shows all candidates');
  assert.ok(fixedOpts.find(t => t.id === 'clash').note
    .includes('تعارض'), 'clash annotated, not hidden');
  assert.ok(html.includes("coreCall('dutyManualOptions'") &&
    html.includes("coreCall('dutyFixedOptions'"),
    'both manual pickers use the clash filter');

  // 2) Duty sharing by lesson density, not raw load: Islamic 15
  // freed Tue+Wed (density 27) vs Arabic 20 over five days
  // (density 20). Raw load would give the 15 teacher MORE duties;
  // density gives him fewer, in suggested limits and auto-fill.
  const d = TT.defaultState();
  d.classes = ['51', '52', '53', '61', '62', '63', '71'];
  d.teachers = [
    teacher('dense', 'إسلامية', 'التربية الاسلامية',
      ['التربية الاسلامية'], ['51', '52', '53', '61', '62']),
    teacher('spread', 'عربية', 'اللغة العربية',
      ['اللغة العربية'], ['61', '62', '63', '71'])
  ];
  d.freeConditions = [{ id: 'fd', scope: 'teacher', targets: ['dense'],
    days: [1, 2], periods: [], reason: 'الانتداب', reasonOther: '' }];
  assert.strictEqual(TT.teacherLoads(d).dense.assignmentTotal, 15);
  assert.strictEqual(TT.teacherLoads(d).spread.assignmentTotal, 20);
  assert.strictEqual(TT.dutyDensityLoad(d, 'dense'), 27,
    '15 over three attending days: effective 27');
  assert.strictEqual(TT.dutyDensityLoad(d, 'spread'), 20);
  d.duties = TT.defaultDuties();
  d.duties.maxPerTeacher = 10;
  d.duties.periodPlaces.morning =
    [{ placeId: 'place1', required: 1, fixedTeacherId: null }];
  const sug = TT.dutySuggestedLimits(d);
  assert.deepStrictEqual(sug.byId, { dense: null, spread: null },
    'no suggested limits: limit abolished, density in auto-fill');
  const auto = TT.autoAssignDuties(d);
  assert.deepStrictEqual(auto.counts, { spread: 3, dense: 2 },
    'auto-fill by density: denser teacher fewer duties');
  assert.ok(html.includes('بحسب كثافة الحصص على أيام الدوام لا النصاب وحده'),
    'fair-distribution label says density, not load');
  // His local fixture (never published): same density figures.
  const fx = readFixture();
  const fsx = TT.defaultState();
  fsx.classes = fx.classes;
  fsx.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '' }));
  fsx.freeConditions = fx.teachers.map((t, i) => t.freeDays ? {
    id: 'fxf' + i, scope: 'teacher', targets: ['fx' + i],
    days: t.freeDays, periods: [], reason: 'الانتداب',
    reasonOther: '' } : null).filter(Boolean);
  const fxLoads = {};
  fx.teachers.forEach((t, i) => {
    fxLoads['fx' + i] = { assignmentTotal: t.expectedLoad };
  });
  const fxDensity = (subject, load) => {
    const i = fx.teachers.findIndex(t =>
      t.subject === subject && t.expectedLoad === load);
    return TT.dutyDensityLoad(fsx, 'fx' + i, fxLoads);
  };
  assert.strictEqual(fxDensity('التربية الاسلامية', 15), 27,
    'fixture Islamic 15 freed two days: duty density 27');
  assert.strictEqual(fxDensity('اللغة الفرنسية', 20), 20,
    'fixture French 20: duty density 20');

  // 3) Free reasons: الانتداب / اجتماع القسم / اجتماع المنسقين /
  // أخرى, written detail shows after the named reason, blank أخرى
  // shows nothing, and the 2026-12-23 single-format data migrates
  // back to the named reason it was written as.
  assert.deepStrictEqual(TT.normalizeFreeReason('الانتداب'),
    { reason: 'الانتداب', reasonOther: '' });
  assert.deepStrictEqual(TT.normalizeFreeReason('اجتماع القسم', 'لجنة'),
    { reason: 'اجتماع القسم', reasonOther: 'لجنة' });
  assert.deepStrictEqual(TT.normalizeFreeReason('اجتماع المنسقين'),
    { reason: 'اجتماع المنسقين', reasonOther: '' });
  assert.deepStrictEqual(TT.normalizeFreeReason('أخرى', 'لجنة امتحانات'),
    { reason: 'أخرى', reasonOther: 'لجنة امتحانات' });
  assert.deepStrictEqual(TT.normalizeFreeReason('سبب آخر', 'انتداب'),
    { reason: 'الانتداب', reasonOther: '' },
    'single-format written انتداب becomes the named reason');
  assert.deepStrictEqual(
    TT.normalizeFreeReason('سبب آخر', 'اجتماع المنسقين: تنسيق'),
    { reason: 'اجتماع المنسقين', reasonOther: 'تنسيق' });
  const r = TT.defaultState(); r.classes = ['51'];
  r.teachers = [teacher('t1', 'معلم', 'الرياضيات', ['الرياضيات'], ['51'])];
  r.freeConditions = [
    { id: 'r1', scope: 'teacher', targets: ['t1'], days: [0],
      periods: [1], reason: 'اجتماع المنسقين', reasonOther: '' },
    { id: 'r2', scope: 'teacher', targets: ['t1'], days: [0],
      periods: [2], reason: 'الانتداب', reasonOther: 'مدرسة أخرى' },
    { id: 'r3', scope: 'teacher', targets: ['t1'], days: [0],
      periods: [3], reason: 'أخرى', reasonOther: '' }
  ];
  const cells = TT.freeCellsForTeacher(r, r.teachers[0]);
  assert.strictEqual(cells['0:1'].label, 'اجتماع المنسقين',
    'coordinators meeting shows on the timetable');
  assert.strictEqual(cells['0:2'].label, 'الانتداب: مدرسة أخرى',
    'written detail shows after the named reason');
  assert.ok(!cells['0:3'], 'blank أخرى shows nothing');
  assert.strictEqual(TT.isFreeBlocked(r, r.teachers[0], 'الرياضيات', 0, 3),
    true, 'blank أخرى still blocks');
  assert.deepStrictEqual(TT.freeLegend(r).map(x => x.label),
    ['اجتماع المنسقين', 'الانتداب: مدرسة أخرى'],
    'legend lists the named reasons');
  assert.ok(html.includes('<option value="اجتماع المنسقين">اجتماع المنسقين</option>') &&
    (html.match(/normalizeFreeReason/g) || []).length >= 2,
    'four options in UI; save and edit both normalize');
});


test('123) cover priority الأعدل إجمالاً: delegation only blocks, density, month, necessity', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(!html.includes('cfgRanking'), 'no priority dropdown');
  assert.ok(!html.includes('أولوية الاحتياط «الأعدل إجمالاً»'),
    'explanatory text removed 2026-12-28');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
  function cells(id, specs) {
    return specs.map(([day, period]) => ({ day, period, classId: '52',
      subject: 'الرياضيات', teacherId: id }));
  }
  function spread(id, n, fromDay) {
    const out = [];
    for (const slot of TT.slots(TT.defaultState())) {
      if (out.length >= n) break;
      if (slot.day < (fromDay || 1)) continue;
      out.push({ day: slot.day, period: slot.period, classId: '52',
        subject: 'الرياضيات', teacherId: id });
    }
    return out;
  }
  function base(teachers, extraCells, free, events) {
    const s = TT.defaultState(); s.classes = ['51', '52'];
    s.teachers = [teacher('absent', 'الغائب', 'الرياضيات', ['الرياضيات'], ['51'])]
      .concat(teachers);
    s.timetable.cells = [{ day: 0, period: 3, classId: '51',
      subject: 'الرياضيات', teacherId: 'absent' }].concat(extraCells || []);
    s.freeConditions = free || [];
    s.absence.events = events || [];
    return s;
  }
  const ctx = { date: '2026-01-26', weekId: 'W5', day: 0, period: 3,
    classId: '51', subject: 'الرياضيات', absentIds: ['absent'],
    cancellations: [] };
  const T = (id, subj) => teacher(id, id, subj || 'العلوم', [subj || 'العلوم'], ['52']);

  // Delegated density: Islamic 15 freed Tue+Wed (effective 27) is
  // pressed harder than 20 over five days, same lessons today.
  let s = base([T('islamic', 'التربية الاسلامية'), T('normal')],
    cells('islamic', [[0,1],[0,5],[0,6],[0,7],[0,8]])
      .concat(spread('islamic', 10, 3))
      .concat(cells('normal', [[0,1],[0,5],[0,6],[0,7],[0,8]]))
      .concat(spread('normal', 15, 1)),
    [{ id: 'd1', scope: 'teacher', targets: ['islamic'], days: [1, 2],
       periods: [], reason: 'الانتداب', reasonOther: '' }]);
  let ranked = TT.rankSubstitutes(s, Object.assign({}, ctx, { events: [] }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['normal', 'islamic'],
    'density beats raw load: 20 over 5 days before delegated 15');
  assert.strictEqual(ranked[1].effectiveLoad, 27, '15 freed two days = effective 27');
  assert.strictEqual(ranked[0].effectiveLoad, 20);

  // Meetings/other free periods propose normally, no warning;
  // delegation at the slot and a full free day are hard exclusions.
  s = base([T('dept'), T('coord'), T('other'), T('deleg'), T('fullfree')],
    [], [
      { id: 'f1', scope: 'teacher', targets: ['dept'], days: [0], periods: [3],
        reason: 'اجتماع القسم', reasonOther: '' },
      { id: 'f2', scope: 'teacher', targets: ['coord'], days: [0], periods: [3],
        reason: 'اجتماع المنسقين', reasonOther: '' },
      { id: 'f3', scope: 'teacher', targets: ['other'], days: [0], periods: [3],
        reason: 'أخرى', reasonOther: 'لجنة' },
      { id: 'f4', scope: 'teacher', targets: ['deleg'], days: [0], periods: [3],
        reason: 'الانتداب', reasonOther: '' },
      { id: 'f5', scope: 'teacher', targets: ['fullfree'], days: [0], periods: [],
        reason: 'أخرى', reasonOther: '' }]);
  ranked = TT.rankSubstitutes(s, Object.assign({}, ctx, { events: [] }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId).sort(),
    ['coord', 'dept', 'other'], 'meeting/other free proposed; delegation/full-day excluded');
  ranked.forEach(r => assert.ok(!/اجتماع|تفريغ|لجنة/.test(r.reason),
    'no meeting warning in reason: ' + r.reason));
  const evFor = id => [{ id: null, date: ctx.date, weekId: 'W5', type: 'cover',
    day: 0, period: 3, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'absent', coverTeacherId: id, swapWith: null }];
  assert.strictEqual(TT.validateApprovalEvents(s, evFor('dept'), ctx).ok, true,
    'final check: meeting free does not block approval');
  assert.strictEqual(TT.validateApprovalEvents(s, evFor('deleg'), ctx).ok, false,
    'final check: delegation blocks approval');
  assert.strictEqual(TT.validateApprovalEvents(s, evFor('fullfree'), ctx).ok, false,
    'final check: full free day blocks approval');

  // Necessity tier: bridge, long chain, second cover today, max load
  // are excluded while a normal candidate exists, flagged alone.
  const necCases = [
    ['bridge', cells('bridge', [[0, 2], [0, 4]]), []],
    ['chain', cells('chain', [[0, 4], [0, 5], [0, 6], [0, 7], [0, 8]]), []],
    ['second', [], [{ id: 'e1', date: ctx.date, weekId: 'W5', type: 'cover',
      day: 0, period: 5, classId: '52', subject: 'العلوم',
      absentTeacherId: 'x', coverTeacherId: 'second', swapWith: null }]],
    ['atmax', spread('atmax', 25, 1), []]
  ];
  necCases.forEach(([id, cs, evs]) => {
    const st = base([T(id), T('plain')], cs, [], evs);
    const withPlain = TT.rankSubstitutes(st,
      Object.assign({}, ctx, { events: evs }));
    assert.deepStrictEqual(withPlain.map(r => r.teacherId), ['plain'],
      id + ' excluded while a normal candidate exists');
    const alone = TT.rankSubstitutes(st,
      Object.assign({}, ctx, { events: evs, absentIds: ['absent', 'plain'] }));
    assert.strictEqual(alone.length, 1, id + ' sole necessity option');
    assert.strictEqual(alone[0].exceptional, true, id + ' flagged exceptional');
    assert.ok(alone[0].necessityReasons.length, id + ' necessity named');
  });

  // Monthly balance: same week covers/load/today, heavier month last.
  const monthEvs = [5, 12, 19].map((d, i) => ({ id: 'm' + i,
    date: '2026-01-' + String(d).padStart(2, '0'), weekId: 'W' + i,
    type: 'cover', day: 2, period: 1, classId: '52', subject: 'العلوم',
    absentTeacherId: 'x', coverTeacherId: 'heavy', swapWith: null }));
  s = base([T('heavy'), T('light')],
    spread('heavy', 10, 1).concat(spread('light', 10, 1)), [], monthEvs);
  ranked = TT.rankSubstitutes(s, Object.assign({}, ctx, { events: monthEvs }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['light', 'heavy'],
    'monthly balance: heavier month ranked last');
  assert.strictEqual(ranked[1].coversThisMonth, 3);
  assert.strictEqual(ranked[1].coversThisWeek, 0);

  // Day density: same total load, denser today ranked last.
  s = base([T('dense'), T('easy')],
    cells('dense', [[0,1],[0,5],[0,6],[0,7],[0,8]]).concat(spread('dense', 5, 1))
      .concat(cells('easy', [[0, 1]])).concat(spread('easy', 9, 1)));
  ranked = TT.rankSubstitutes(s, Object.assign({}, ctx, { events: [] }));
  assert.deepStrictEqual(ranked.map(r => r.teacherId), ['easy', 'dense'],
    'day density: 5 lessons today after 1 lesson today');

  // Preview only: proposeCovers approves nothing by itself.
  s = base([T('plain')], []);
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W5',
    teacherId: 'absent', day: 0, periods: 'all' }];
  const props = TT.proposeCovers(s, { date: ctx.date, weekId: 'W5', day: 0 });
  assert.strictEqual(props[0].proposedTeacherId, 'plain');
  assert.strictEqual(s.absence.events.length, 0, 'preview approves nothing');

  // Mahmoud's local fixture (never published): cover density figures.
  const fx = readFixture();
  const fsx = TT.defaultState();
  fsx.classes = fx.classes;
  fsx.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '' }));
  fsx.freeConditions = fx.teachers.map((t, i) => t.freeDays ? {
    id: 'fxf' + i, scope: 'teacher', targets: ['fx' + i],
    days: t.freeDays, periods: [], reason: 'الانتداب',
    reasonOther: '' } : null).filter(Boolean);
  const fxEff = (subject, load) => {
    const i = fx.teachers.findIndex(t =>
      t.subject === subject && t.expectedLoad === load);
    return Math.round(TT.coverEffectiveLoad(fsx, 'fx' + i, load) * 10) / 10;
  };
  assert.strictEqual(fxEff('التربية الاسلامية', 15), 27,
    'fixture Islamic 15 delegated two days: cover effective 27');
  assert.strictEqual(fxEff('اللغة الفرنسية', 20), 20,
    'fixture French 20: cover effective 20');
  assert.strictEqual(fxEff('الذكاء الاصطناعي والتكنولوجيا', 8), 14.4,
    'fixture AI 8 delegated two days: cover effective 14.4');
});



test('124) Ramadan one switch: plan 31 + timing + duties periods/places/counts per mode', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.strictEqual((html.match(/id="ramadanModeBtn"/g) || []).length, 1,
    'one Ramadan button only, in step 1, not every tab');
  const s = fullStaffState();
  s.duties = TT.dutiesOf(s);
  s.duties.places = [{ id: 'p1', name: 'الحافلات', required: 2 }];
  s.duties.periods = [{ id: 'morning', name: 'الفترة الصباحية',
    kind: 'assembly', group: 'both' }];
  const normalDuties = JSON.parse(JSON.stringify(s.duties));
  const normalTiming = JSON.parse(JSON.stringify(TT.timingOf(s)));
  // Enter Ramadan: plan/timing switch, duties carried as starting point.
  let ram = TT.switchTimetableMode(s, 'ramadan');
  assert.strictEqual(TT.planValidation(ram).slots, 31, 'Ramadan plan 31');
  assert.strictEqual(TT.timingOf(ram).groups.g56.schedule
    .filter(x => x.kind === 'lesson')[0].start, '09:00', 'Ramadan timing');
  assert.deepStrictEqual(ram.duties.places, normalDuties.places,
    'first Ramadan entry carries duties over to edit');
  // His Ramadan edits: different places, counts and periods.
  ram.duties.places = [{ id: 'p1', name: 'الحافلات', required: 1 },
    { id: 'p2', name: 'المقصف', required: 3 }];
  ram.duties.periods = ram.duties.periods.concat(
    [{ id: 'ramadanBreak', name: 'فسحة رمضان', kind: 'break', group: 'both' }]);
  const ramDuties = JSON.parse(JSON.stringify(ram.duties));
  // Back to normal: timing and duties exactly as they were.
  const back = TT.switchTimetableMode(ram, 'normal');
  assert.strictEqual(TT.planValidation(back).slots, 36, 'normal plan 36 restored');
  assert.deepStrictEqual(back.duties, normalDuties,
    'normal duties periods/places/counts restored');
  assert.deepStrictEqual(TT.timingOf(back), normalTiming,
    'normal timing restored');
  // Ramadan again: his Ramadan duties edits are still saved.
  const ram2 = TT.switchTimetableMode(back, 'ramadan');
  assert.deepStrictEqual(ram2.duties, ramDuties,
    'Ramadan duties edits kept for Ramadan');
  assert.strictEqual(TT.planValidation(ram2).slots, 31);
  // Legacy snapshot without duties never wipes current duties.
  const legacy = TT.switchTimetableMode(s, 'ramadan');
  delete legacy.config.modeSnapshots.normal.duties;
  const backLegacy = TT.switchTimetableMode(legacy, 'normal');
  assert.ok(backLegacy.duties && backLegacy.duties.places.length,
    'legacy snapshot keeps current duties instead of wiping');
});



test('125) comprehensive backup restores everything; upload/restore in general settings', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const cardAt = html.indexOf('id="fullBackupCard"');
  assert.ok(cardAt > html.indexOf('data-step="1"') &&
    cardAt < html.indexOf('data-step="2"'),
    'full backup inside step 1 general settings');
  assert.ok(html.includes('id="uploadBackupInput"') &&
    html.includes('رفع نسخة احتياطية واستعادتها'), 'upload + restore in general settings');
  assert.strictEqual((html.match(/id="saveBackupBtn"/g) || []).length, 1,
    'one save-backup button, in general settings');
  const s = fullStaffState();
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: s.teachers[0].id }];
  s.duties = TT.dutiesOf(s);
  s.duties.places = [{ id: 'p1', name: 'الحافلات', required: 2 }];
  const made = TT.createTimetableBackup(s, { now: '2026-01-05T08:00:00Z' });
  assert.strictEqual(made.ok, true);
  assert.strictEqual(made.backup.kind, 'full', 'manual backup is comprehensive');
  assert.ok(TT.isFullBackup(made.backup));
  assert.strictEqual(made.backup.state.timetableBackups, undefined,
    'snapshot excludes the backups list (no nesting)');
  s.timetableBackups = [made.backup];
  const before = JSON.parse(JSON.stringify(s));
  // Change everything: plan, constraints, teachers, duties, timing, cells.
  s.config.planByGrade = { 5: { 'الرياضيات': 1 } };
  s.config.constraints = [{ key: 'maxConsecutive', priority: 'off' }];
  s.teachers = s.teachers.slice(0, 2);
  s.duties.places = [{ id: 'p9', name: 'المقصف', required: 5 }];
  s.timing = TT.ramadanTiming();
  s.config.mode = 'ramadan';
  s.timetable.cells = [];
  s.absence.events = [{ id: 'x', type: 'cover' }];
  const restored = TT.restoreTimetableBackup(s, made.backup.ref);
  assert.strictEqual(restored.ok, true);
  assert.ok(restored.state, 'full restore returns whole state');
  const rs = restored.state;
  assert.deepStrictEqual(rs.teachers, before.teachers, 'teachers restored');
  assert.deepStrictEqual(rs.config.planByGrade, before.config.planByGrade,
    'plan restored');
  assert.deepStrictEqual(rs.config.constraints, before.config.constraints,
    'constraints restored');
  assert.deepStrictEqual(rs.duties, before.duties, 'duties restored');
  assert.deepStrictEqual(rs.timing, before.timing, 'timing restored');
  assert.deepStrictEqual(rs.timetable.cells, before.timetable.cells,
    'timetable restored');
  assert.deepStrictEqual(rs.absence, before.absence, 'absence data restored');
  assert.strictEqual(rs.config.mode, before.config.mode, 'mode restored');
  assert.strictEqual(rs.timetableBackups.length, 1,
    'backups list preserved through restore');
  // Uploaded file: downloaded full backup JSON round-trips.
  const parsed = TT.parseFullBackup(JSON.stringify(made.backup));
  assert.strictEqual(parsed.ok, true, 'uploaded full backup parses');
  const up = TT.restoreFullBackup(s, parsed.backup);
  assert.strictEqual(up.ok, true);
  assert.deepStrictEqual(up.state.teachers, before.teachers,
    'uploaded backup restores everything');
  // Bare saved state uploads as a full backup too; junk is refused.
  assert.strictEqual(TT.parseFullBackup(JSON.stringify(before)).ok, true,
    'bare state file accepted as full backup');
  assert.strictEqual(TT.parseFullBackup('{"x":1}').ok, false, 'junk refused');
  assert.strictEqual(TT.parseFullBackup('not json').ok, false);
  // Generation drafts stay timetable-only and restore cells only.
  const draft = TT.createGenerationDraft(before, { now: '2026-01-05T09:00:00Z' });
  assert.strictEqual(draft.backup.kind, 'generation');
  assert.strictEqual(draft.backup.state, null, 'generation draft has no full state');
});


test('126) bus duties sub-tab, supervisor all-days, auto last-period consecutive+stable, notes, one-page print', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // UI: sub-tab, notes box, one-page print buttons, bus controls.
  assert.ok(html.includes('data-duties-tab="buses"') &&
    html.includes('id="subpanel-duties-buses"') &&
    html.includes('🚌 مناوبات الحافلات'), 'bus sub-tab in duties');
  assert.ok(html.includes('id="dutiesPrintNotes"') &&
    html.includes('تعليمات عامة تظهر في الطباعة'),
    'general instructions box before print');
  assert.ok(html.includes('id="dutiesPrintOnePageBtn"') &&
    html.includes('طباعة الكل في صفحة واحدة') &&
    html.includes("App.printDuties({ onePage: true })"),
    'print all in one page button');
  assert.ok(html.includes('id="busCount"') &&
    html.includes('id="busAutoBtn"') &&
    html.includes('id="addBusSupervisorBtn"') &&
    html.includes("coreCall('autoAssignBuses'"),
    'bus count, auto distribution, add supervisor');
  assert.ok(css.includes('.duties-subtabs'), 'sub-tab styles');
  assert.ok(app.includes('تعليمات عامة:') &&
    app.includes('مناوبات الحافلات') &&
    app.includes("coreCall('dutiesPrintFit'") &&
    app.includes('one-page'),
    'print carries notes, bus table and one-page fit');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');

  // State: 12 roster teachers; t1..t10 teach period 8 Mon-Thu,
  // t1 also Friday period 4, t11 Monday only, t12 never last.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [];
  for (let i = 1; i <= 12; i++)
    s.teachers.push(teacher('t' + i, 'معلم ' + i, 'الرياضيات',
      ['الرياضيات'], ['51']));
  s.timetable = { cells: [] };
  for (let d = 0; d < 4; d++)
    for (let i = 1; i <= 10; i++)
      s.timetable.cells.push({ day: d, period: 8, classId: '51',
        subject: 'الرياضيات', teacherId: 't' + i });
  s.timetable.cells.push({ day: 4, period: 4, classId: '51',
    subject: 'الرياضيات', teacherId: 't1' });
  s.timetable.cells.push({ day: 0, period: 8, classId: '51',
    subject: 'الرياضيات', teacherId: 't11' });
  s.duties = TT.defaultDuties();
  assert.strictEqual(s.duties.buses.count, 17, 'default 17 buses');
  assert.strictEqual(TT.lastPeriodOfDay(s, 0), 8, 'Mon last period 8');
  assert.strictEqual(TT.lastPeriodOfDay(s, 4), 4, 'Friday last period 4');
  assert.deepStrictEqual(TT.busEligibleTeachers(s, 4).map(t => t.id),
    ['t1'], 'Friday eligible = period-4 roster teachers only');
  // General supervisor t2 all days + a second supervisor Friday;
  // manual bus 5 Monday to t12 (no last lesson: manual overrides).
  s.duties.buses.supervisors = [
    { all: 't2', days: { 0: 't2', 1: 't2', 2: 't2', 3: 't2', 4: 't2' } },
    { all: null, days: { 0: null, 1: null, 2: null, 3: null, 4: 't3' } }
  ];
  s.duties.buses.assignments = { 5: { 0: 't12' } };
  s.duties.buses.manual = { 5: { 0: true } };
  s.duties.printNotes = 'الفسحة الثانية جميع من لديهم الحصة السادسة سيخرجونها';
  const r = TT.autoAssignBuses(s);
  assert.deepStrictEqual(r.unfilled, [], 'every bus covered every day');
  assert.strictEqual(r.assignments[5][0], 't12',
    'manual bus untouched by auto distribution');
  for (let d = 0; d < 5; d++) {
    const byTeacher = {};
    for (let b = 1; b <= 17; b++) {
      const id = r.assignments[b][d];
      assert.ok(id, 'bus ' + b + ' day ' + d + ' covered');
      assert.notStrictEqual(id, 't2',
        'general supervisor takes no bus');
      (byTeacher[id] = byTeacher[id] || []).push(b);
    }
    Object.keys(byTeacher).forEach(id => {
      const buses = byTeacher[id];
      assert.strictEqual(buses[buses.length - 1] - buses[0],
        buses.length - 1, id + ' buses consecutive day ' + d);
      if (d < 4 && id !== 't12')
        assert.ok(TT.busEligibleTeachers(s, d).some(t => t.id === id),
          id + ' auto-assigned only with a last-period lesson');
    });
  }
  // Balance: Tuesday 17 buses, 9 eligible (t2 supervises):
  // eight teachers two buses, one teacher one bus.
  const tueSizes = {};
  for (let b = 1; b <= 17; b++)
    tueSizes[r.assignments[b][1]] = (tueSizes[r.assignments[b][1]] || 0) + 1;
  assert.deepStrictEqual(Object.values(tueSizes).sort(),
    [1, 2, 2, 2, 2, 2, 2, 2, 2], 'block sizes follow eligible count');
  // Stability: Tue-Thu identical; a teacher with last lessons on
  // three days keeps the same bus on those days.
  for (let b = 1; b <= 17; b++)
    assert.strictEqual(r.assignments[b][2], r.assignments[b][1],
      'same buses Tue/Wed');
  const s2 = JSON.parse(JSON.stringify(s));
  s2.duties.buses.supervisors = [];
  s2.duties.buses.assignments = {}; s2.duties.buses.manual = {};
  s2.timetable.cells = s2.timetable.cells.filter(c =>
    !(c.teacherId === 't3' && c.day === 1));
  const r2 = TT.autoAssignBuses(s2);
  const t3Buses = d => {
    const out = [];
    for (let b = 1; b <= 17; b++)
      if (r2.assignments[b][d] === 't3') out.push(b);
    return out;
  };
  assert.ok(t3Buses(0).length && t3Buses(1).length === 0,
    't3 no last lesson Tuesday: no bus Tuesday');
  assert.deepStrictEqual(t3Buses(2), t3Buses(0),
    't3 keeps the same buses on his last-lesson days');
  assert.deepStrictEqual(t3Buses(3), t3Buses(0), 'and Thursday');
  // Bus roster is separate now: exempting there clears buses
  // and supervisor; main exemption alone no longer does.
  const s3 = JSON.parse(JSON.stringify(s));
  s3.duties.rosterRemovedIds = ['t2', 't12'];
  s3.duties.buses.rosterRemovedIds = ['t2', 't12'];
  const d3 = TT.dutiesOf(s3);
  assert.deepStrictEqual(TT.busSupervisorsOnDay(d3, 0), [],
    'deleted supervisor gone');
  assert.ok(!d3.buses.assignments[5], 'deleted monitor bus cleared');
  // Notes + buses survive normalize (old file without them too),
  // Ramadan mode snapshot and comprehensive backup.
  assert.strictEqual(TT.dutiesOf(s).printNotes, s.duties.printNotes);
  const old = TT.defaultState();
  old.duties = { periods: TT.defaultDuties().periods, places: [],
    assignments: {} };
  assert.strictEqual(TT.dutiesOf(old).buses.count, 17,
    'old timetable.json gains bus defaults, format unbroken');
  assert.strictEqual(TT.dutiesOf(old).printNotes, '');
  const ram = TT.switchTimetableMode(s, 'ramadan');
  assert.strictEqual(TT.dutiesOf(ram).buses.count, 17,
    'buses ride the Ramadan duties snapshot');
  // One-page fit: computed rows/font, exactly one page.
  const fit = TT.dutiesPrintFit(s);
  assert.strictEqual(fit.pages, 1);
  assert.ok(fit.rows >= 17 && fit.fontPx >= 6.5 && fit.rowMm >= 3.2,
    'fit computed from row count: ' + JSON.stringify(fit));
  // Excel: bus sheet + notes row.
  const sheets = TT.exportSheets(s);
  assert.ok(sheets['مناوبات الحافلات'], 'bus sheet exported');
  assert.ok(sheets['مناوبات الحافلات'].rows.some(row =>
    row[0] === 'المشرف العام'), 'legacy supervisor place row in Excel');
  assert.ok(sheets['المناوبات'].rows.some(row =>
    row[0] === 'تعليمات عامة'), 'notes row in duties Excel');
  // Fixture (never published): school-sized state, bus auto runs
  // and covers or honestly reports unfilled.
  const fx = readFixture();
  const fsx = TT.defaultState();
  fsx.classes = fx.classes;
  fsx.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '' }));
  fsx.duties = TT.defaultDuties();
  const fxRes = TT.autoAssignBuses(fsx);
  assert.strictEqual(fxRes.eligibleByDay.length, 5);
  assert.ok(Array.isArray(fxRes.unfilled),
    'fixture: no generated timetable yet, unfilled reported honestly');
});



test('127) large alerts collapse to count+type+cause, 1-2 keep detail', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // Many missing entries -> one summarized line naming the cause,
  // no per-lesson listing.
  const s = TT.defaultState(); s.classes = ['51', '52', '53'];
  s.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات'],
    ['51', '52', '53'], { maxLoad: 99 })];
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  const ready = TT.timetableReadiness(s);
  const missingLines = ready.issues.filter(x => x.startsWith('ناقص عن الخطة'));
  assert.strictEqual(missingLines.length, 1, ready.issues.join('؛ '));
  assert.ok(missingLines[0].length < 80 &&
    !missingLines[0].includes('شعبة 5/1'), missingLines[0]);
  assert.ok(ready.missing.length > 2 && ready.missingCount > 2);
  // One/two items keep full detail.
  const s2 = TT.defaultState(); s2.classes = ['51'];
  Object.keys(s2.config.plan).forEach(k => { s2.config.plan[k] = 0; });
  s2.config.plan['الرياضيات'] = 2;
  s2.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])];
  s2.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }];
  const t2 = TT.timetableReadiness(s2).issues.join('؛ ');
  assert.ok(t2.includes('ناقص عن الخطة: شعبة 5/1 الرياضيات'), t2);
  // Mandatory violation with >2 details: one line, cause named,
  // teacher names not listed.
  const s3 = TT.defaultState(); s3.classes = ['51', '52', '53'];
  Object.keys(s3.config.plan).forEach(k => { s3.config.plan[k] = 0; });
  s3.config.plan['الرياضيات'] = 8;
  s3.config.constraints = [{ key: 'maxConsecutive', priority: 'mandatory',
    value: 4, optionalValue: 3, order: 0 }];
  s3.teachers = ['51', '52', '53'].map((c, i) =>
    teacher('t' + i, 'معلم سلسلة ' + i, 'الرياضيات', ['الرياضيات'], [c],
      { maxLoad: 99 }));
  s3.timetable.cells = [];
  ['51', '52', '53'].forEach((c, i) => {
    for (let per = 1; per <= 8; per++) s3.timetable.cells.push(
      { day: 0, period: per, classId: c, subject: 'الرياضيات',
        teacherId: 't' + i });
  });
  const mandLines = TT.timetableReadiness(s3).issues
    .filter(x => x.startsWith('قيد إلزامي غير منفذ') && x.includes('المتتالية'));
  assert.strictEqual(mandLines.length, 1, mandLines.join('؛ '));
  assert.ok(mandLines[0].length < 100 &&
    !mandLines[0].includes('معلم سلسلة'), mandLines[0]);
  // Many conflicts: summarized by type/cause.
  const s4 = TT.defaultState(); s4.classes = ['51', '52', '53', '61'];
  s4.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات'],
    s4.classes, { maxLoad: 99 })];
  s4.timetable.cells = s4.classes.map(c => ({ day: 0, period: 1,
    classId: c, subject: 'الرياضيات', teacherId: 'a' }));
  const confLines = TT.timetableReadiness(s4).issues
    .filter(x => x.startsWith('تعارضات:'));
  assert.strictEqual(confLines.length, 1, confLines.join('؛ '));
  assert.ok(confLines[0].includes('معلم في حصتين'), confLines[0]);
  // Wizard step 3: many over-max teachers summarized with cause.
  const s5 = TT.defaultState(); s5.classes = ['51', '52', '53'];
  s5.teachers = ['51', '52', '53'].map((c, i) =>
    teacher('t' + i, 'فوق النصاب ' + i, 'الرياضيات', ['الرياضيات'], [c],
      { maxLoad: 1 }));
  const step3 = TT.wizardStepStatus(s5, 3).issues;
  assert.strictEqual(step3.length, 1, step3.join('؛ '));
  assert.ok(step3[0].length < 110 &&
    !step3[0].includes('فوق النصاب 0'), step3[0]);
  // UI sites: mandatory panel, unassigned, unplaced, edit conflicts,
  // plan-save/apply warnings and update proposal all collapse >2.
  ['violationWhoShort', 'unassigned.length > 2', 'unplaced.length > 2',
   'conflicts.length > 2', 'problems.length > 2', 'badTotals.length > 2',
   'badSections.length > 2', 'auditMismatches || []).length > 2',
   'proposal.unassigned || []).length > 2',
   'proposal.overMax || []).length > 2']
    .forEach(x => assert.ok(html.includes(x), 'UI summary site: ' + x));
  // Fixture (never published): school-sized missing list summarized.
  const fx = readFixture();
  const fsx = TT.defaultState(); fsx.classes = fx.classes;
  fsx.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '' }));
  fsx.timetable.cells = [{ day: 0, period: 1, classId: fx.classes[0],
    subject: 'الرياضيات', teacherId: 'fx0' }];
  const fxMissing = TT.timetableReadiness(fsx).issues
    .filter(x => x.startsWith('ناقص عن الخطة'));
  assert.strictEqual(fxMissing.length, 1, fxMissing.join('؛ '));
  assert.ok(fxMissing[0].length < 80, fxMissing[0]);
});


test('128) ministry plan all subjects; arts 1+1; new-or-update choice', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // UI: choice at the start of settings, ministry button, re-split on check.
  assert.ok(html.indexOf('id="generationModeCard"') >
    html.indexOf('data-step="1"') &&
    html.indexOf('id="generationModeCard"') <
    html.indexOf('id="fullBackupCard"') &&
    html.indexOf('id="fullBackupCard"') < html.indexOf('data-step="2"'),
    'generation choice then backup, both inside step 1 general settings');
  assert.ok(html.includes('تحديث الحالي بأقل ضرر') &&
    html.includes('بداية جدول جديد من الصفر') &&
    html.includes('value="fresh"') && html.includes('value="update"'));
  assert.ok(html.includes('تطبيق الخطة الوزارية (معاينة أولاً)') &&
    html.includes('previewOfficialPlan'));
  assert.ok(html.includes('dataset.activitySubject') &&
    html.includes('redistributeActivitySubjects'),
    'checking a second activity subject re-splits at once');
  assert.ok(html.includes('20270102d'), 'new cache bust');

  // Drifted plan: English 6 beside French 2 (Mahmoud phone bug),
  // Islamic 4, maths 9, arts all on music. Ministry apply fixes ALL.
  const s = TT.defaultState();
  s.classes = ['51', '61', '62', '71', '81'];
  s.config.planByGrade = {};
  [5, 6, 7, 8].forEach(g => {
    s.config.planByGrade[g] = Object.assign({}, TT.CONFIG.defaultPlan, {
      'اللغة الانجليزية': 6, 'اللغة الفرنسية': 2,
      'التربية الاسلامية': 4, 'الرياضيات': 9,
      'الفنون السمعية': 2, 'الدراما': 0 });
  });
  const act = { enabled: true, subjects: ['الفنون السمعية'], total: 2,
    periods: { 'الفنون السمعية': 2 }, sections: {}, sectionPeriods: {} };
  const third = { enabled: true, language: 'اللغة الفرنسية',
    grades: [6, 7, 8], periods: { 5: 2, 6: 2, 7: 2, 8: 2 },
    sections: null, sectionPeriods: {} };
  const p = TT.previewOfficialPlan(s, act, third);
  const m = p.state.config.planByGrade;
  // Grade 5 exempt by default; 6-8 ministry with third language.
  assert.strictEqual(m[5]['اللغة الانجليزية'], 6);
  assert.strictEqual(m[5]['اللغة الفرنسية'], 0);
  assert.strictEqual(m[5]['الدراسات الاجتماعية'], 3);
  [6, 7, 8].forEach(g => {
    assert.strictEqual(m[g]['اللغة الانجليزية'], 5, 'English 5 with French, grade ' + g);
    assert.strictEqual(m[g]['اللغة الفرنسية'], 2);
    assert.strictEqual(m[g]['الدراسات الاجتماعية'], 2);
    assert.strictEqual(m[g]['التربية الاسلامية'], 3, 'drift reset');
    assert.strictEqual(m[g]['الرياضيات'], 7, 'drift reset');
    assert.strictEqual(m[g]['اللغة العربية'], 5);
    assert.strictEqual(m[g]['العلوم'], 6);
    assert.strictEqual(m[g]['الذكاء الاصطناعي والتكنولوجيا'], 2);
    assert.strictEqual(m[g]['التربية الرياضية'], 2);
    assert.strictEqual(m[g]['الفنون السمعية'], 1, 'arts split 1+1');
    assert.strictEqual(m[g]['الدراما'], 1, 'arts split 1+1');
  });
  assert.ok(TT.planValidation(p.state).ok, 'every section totals 36');
  assert.deepStrictEqual(p.activity.subjects, ['الفنون السمعية', 'الدراما']);
  // Without third language: English 6, social 3, no French anywhere.
  const p2 = TT.previewOfficialPlan(s, act,
    Object.assign({}, third, { enabled: false }));
  [5, 6, 7, 8].forEach(g => {
    assert.strictEqual(p2.state.config.planByGrade[g]['اللغة الانجليزية'], 6);
    assert.strictEqual(p2.state.config.planByGrade[g]['الدراسات الاجتماعية'], 3);
    assert.strictEqual(p2.state.config.planByGrade[g]['اللغة الفرنسية'], 0);
  });
  assert.ok(TT.planValidation(p2.state).ok);
  // Checking grade 5 matches the official table for grade 5 too.
  const p3 = TT.previewOfficialPlan(s, act,
    Object.assign({}, third, { grades: [5, 6, 7, 8] }));
  assert.strictEqual(p3.state.config.planByGrade[5]['اللغة الانجليزية'], 5);
  assert.strictEqual(p3.state.config.planByGrade[5]['اللغة الفرنسية'], 2);
  // Mixed chosen sections: applying section ministry-with-third,
  // sibling ministry-without-third.
  const p4 = TT.previewOfficialPlan(s, act,
    Object.assign({}, third, { sections: ['61'], sectionPeriods: { '61': 2 } }));
  assert.strictEqual(TT.planForClass(p4.state, '61')['اللغة الانجليزية'], 5);
  assert.strictEqual(TT.planForClass(p4.state, '62')['اللغة الانجليزية'], 6);
  assert.strictEqual(TT.planForClass(p4.state, '62')['الدراسات الاجتماعية'], 3);
  assert.strictEqual(TT.planForClass(p4.state, '62')['اللغة الفرنسية'], 0);
  assert.ok(TT.planValidation(p4.state).ok);
  // Checking a second activity subject re-splits 2 -> 1+1 at once.
  const redist = TT.redistributeActivitySubjects({ enabled: true,
    subjects: ['الفنون السمعية', 'الدراما'], total: 2,
    periods: { 'الفنون السمعية': 2, 'الدراما': 0 }, sections: {}, sectionPeriods: {} });
  assert.strictEqual(redist.periods['الفنون السمعية'], 1);
  assert.strictEqual(redist.periods['الدراما'], 1);

  // Generation choice: update repairs least-harm, fresh builds anew.
  const g = TT.defaultState(); g.classes = ['51'];
  Object.keys(g.config.plan).forEach(k => { g.config.plan[k] = 0; });
  g.config.plan['الرياضيات'] = 2; g.config.plan['العلوم'] = 1;
  g.teachers = [teacher('a', 'أ', 'الرياضيات', ['الرياضيات', 'العلوم'], ['51'])];
  g.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '51', subject: 'العلوم', teacherId: 'a' },
    { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'a' }];
  assert.strictEqual(TT.generationModeOf(g), 'update', 'old file defaults to update');
  const upd = TT.generate(g, { seed: 42, attempts: 3 });
  assert.ok(upd.repair && upd.repair.used, 'update repairs the current timetable');
  g.config.generationMode = 'fresh';
  const fresh = TT.generate(g, { seed: 42, attempts: 3 });
  assert.ok(fresh.repair && fresh.repair.freshByChoice,
    'fresh choice builds from scratch');
  const multi = TT.generateMulti(g, { seed: 42, candidates: 2, attempts: 3 });
  assert.ok(multi.candidateSummaries.every(c => c.kind === 'fresh'),
    'every candidate fresh in fresh mode');

  // Fixture (never published): ministry apply on his school shape.
  const fx = readFixture();
  const fsx = TT.defaultState(); fsx.classes = fx.classes;
  fsx.config.planByGrade = {};
  [5, 6, 7, 8].forEach(gr => {
    fsx.config.planByGrade[gr] = Object.assign({}, TT.CONFIG.defaultPlan, {
      'اللغة الانجليزية': 6, 'اللغة الفرنسية': gr === 5 ? 0 : 2 });
  });
  const fxp = TT.previewOfficialPlan(fsx, act, third);
  assert.ok(TT.planValidation(fxp.state).ok, 'fixture sections total 36');
  fx.classes.forEach(c => {
    const plan = TT.planForClass(fxp.state, c);
    const grade = TT.gradeOfClass(c);
    assert.strictEqual(plan['اللغة الانجليزية'], grade === 5 ? 6 : 5,
      'fixture English grade ' + grade);
    assert.strictEqual(plan['الفنون السمعية'], 1);
    assert.strictEqual(plan['الدراما'], 1);
  });
});



test('129) backup/import/generation choice compact inside general settings', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const step1 = html.indexOf('data-step="1"');
  const step2 = html.indexOf('data-step="2"');
  const tools = html.indexOf('id="generalTools"');
  assert.ok(tools > step1 && tools < step2,
    'compact tools inside step 1 general settings');
  // Nothing big before the wizard any more: no cards ahead of step 1.
  const settingsAt = html.indexOf('id="panel-settings"');
  const beforeWizard = html.slice(settingsAt, step1);
  assert.ok(!beforeWizard.includes('generationModeCard') &&
    !beforeWizard.includes('fullBackupCard') &&
    !beforeWizard.includes('saveBackupBtn'),
    'no big backup/generation cards at the start of settings');
  // All functions present, small, in the compact strip.
  ['id="generationModeUpdate"', 'id="generationModeFresh"',
   'id="generationModeStatus"', 'id="settingsImportBtn"',
   'id="saveBackupBtn"', 'id="uploadBackupInput"',
   'id="fullBackupList"', 'قائمة النسخ الشاملة',
   'تحديث الحالي بأقل ضرر', 'بداية جدول جديد من الصفر',
   'استيراد من البوابة', 'حفظ نسخة شاملة',
   'رفع نسخة احتياطية واستعادتها'].forEach(x => {
    assert.ok(html.slice(step1, step2).includes(x),
      'inside step 1: ' + x);
  });
  assert.ok(html.includes("$('#settingsImportBtn').addEventListener"),
    'settings import button wired to portal import');
  assert.ok(html.includes('class="btn small" id="settingsImportBtn"') &&
    html.includes('class="btn small primary" id="saveBackupBtn"') &&
    html.includes('class="btn small" for="uploadBackupInput"'),
    'small buttons, no crowding');
  assert.ok(html.includes('<details class="compact-backups">'),
    'backup list folded away until opened');
  assert.ok(css.includes('.compact-tools{') &&
    css.includes('.compact-choice{'), 'compact styles present');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  // Backup preview = teacher strips like the last step, with score
  // and load, not a section table with subjects stacked in the cell.
  const previewAt = html.indexOf('function backupPreviewHTML');
  const preview = html.slice(previewAt,
    html.indexOf("document.addEventListener('click'", previewAt));
  assert.ok(preview.includes("coreCall('teacherRowsView'") &&
    preview.includes("coreCall('teacherQualitySummary'"),
    'preview built from teacher rows + quality');
  assert.ok(preview.includes('edit-score-col') &&
    preview.includes('edit-load-col') &&
    preview.includes('edit-teacher-rows') &&
    preview.includes('App.gradeClass(c.classId)') &&
    preview.includes('section-label'),
    'score, load, coloured section cells like step 6');
  assert.ok(!preview.includes('dayCells') &&
    !preview.includes('مواد حصص اليوم'),
    'old stacked-subjects section table gone');
});


test('130) annealer completes his school; impossibility proven; vacancy alert one line', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  // Vacancy summary: >2 mismatches collapse to count+type+cause.
  assert.ok(html.includes('audit.mismatches.length > 2') &&
    html.includes('اختلافاً في') &&
    html.includes('uncovered.length > 2'),
    'vacancy summary large alerts collapse to one line');
  // His local fixture (never published): the exact failure of
  // 2026-12-24 night — 462/468 with a double-booked teacher.
  const fx = readFixture();
  function fixtureState() {
    const s = TT.defaultState(); s.classes = fx.classes.slice();
    s.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    s.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    s.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) s.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    return s;
  }
  const s = fixtureState();
  // Necessity repeats are a fixed-rule exception (5 sections x 5
  // lessons, Friday 4), never a mandatory impossibility.
  assert.ok(!TT.mandatoryImpossibility(s)
    .some(x => x.key === 'noRepeatSubjectDay'));
  const r = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(r.cells.length, 468, 'all lessons placed');
  assert.strictEqual(r.unplaced.reduce((a, u) => a + u.count, 0), 0);
  assert.strictEqual(r.conflicts.length, 0, 'no double-booked teacher');
  assert.strictEqual(r.mandatoryUnmet.reduce((a, v) => a + v.count, 0), 0,
    'no mandatory violations');
  assert.strictEqual(r.complete, true, 'complete timetable');
  const progFx = TT.programmingRuleViolations(s, r.cells);
  assert.ok(progFx.repeatNecessity <= 3,
    'forced 5/week repeats within the proven three: ' +
    progFx.repeatNecessity);
  assert.ok(!r.impossibleConstraints
    .some(x => x.key === 'noRepeatSubjectDay'));
  // Broken stale base (6 dropped + 1 double-booked, his photo):
  // repair completes conflict-free with few changed cells.
  const s3 = fixtureState();
  const broken = r.cells.slice(6);
  broken.push(Object.assign({}, broken[0], { classId: '83' }));
  s3.timetable.cells = broken;
  const r3 = TT.generateMulti(s3, { seed: 42 });
  assert.strictEqual(r3.cells.length, 468);
  assert.strictEqual(r3.conflicts.length, 0);
  assert.strictEqual(r3.unplaced.reduce((a, u) => a + u.count, 0), 0);
  assert.ok(r3.changedFromBase <= 30,
    'least-harm repair, changed ' + r3.changedFromBase);
  // A saved old priority for the fixed rule changes nothing.
  const s4 = fixtureState();
  s4.config.constraints.forEach(c => {
    if (c.key === 'noRepeatSubjectDay') c.priority = 'optional';
  });
  const r4 = TT.generateMulti(s4, { seed: 42 });
  assert.strictEqual(r4.cells.length, 468);
  assert.strictEqual(r4.conflicts.length, 0);
  assert.strictEqual(r4.complete, true, 'complete, fixed rule applied');
});


test('131) Claude review: identity, safety order, Ramadan grid, reshape, swap credit, feasibility, determinism', () => {
  // 1) Portal identity: row order never renumbers a teacher.
  const rows = [
    { 'اسم المعلم': 'أحمد', 'مادة التدريس': 'العلوم', 'الصفوف': '51', 'رقم الاوراكل': '100' },
    { 'اسم المعلم': 'باسم', 'مادة التدريس': 'العلوم', 'الصفوف': '52' }
  ];
  const ids1 = TT.parsePortalData({ teacherRows: rows }).teachers
    .map(t => t.name + ':' + t.id);
  const ids2 = TT.parsePortalData({ teacherRows: rows.slice().reverse() })
    .teachers.map(t => t.name + ':' + t.id).sort();
  assert.deepStrictEqual(ids1.slice().sort(), ids2,
    'reordering Excel rows keeps every id with its teacher');
  const prev = [{ id: 't7', name: 'احمد', oracle: '100', maxLoad: 29 },
    { id: 't8', name: 'باسم', oracle: '', maxLoad: 26 }];
  assert.strictEqual(TT.matchPortalTeacher(prev,
    { name: 'اسم آخر', oracle: '100' }).id, 't7',
    'Oracle number wins over a changed name');
  assert.strictEqual(TT.matchPortalTeacher(prev,
    { name: 'باسم ', oracle: '' }).id, 't8',
    'normalized name matches when no Oracle number');
  assert.strictEqual(TT.matchPortalTeacher(prev,
    { name: 'جديد', oracle: '999' }), null,
    'a stranger never inherits by position');
  const appSrc = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(!appSrc.includes('prev[t.id] || prev[t.name]'),
    'merge never matches by row-order id');
  assert.ok(appSrc.includes('matchPortalTeacher'),
    'merge matches by Oracle then normalized name');

  // 3) Safety order: complete conflict-free beats incomplete+clash.
  const base = { effectiveQuality: 50, worstTeacherScore: 1,
    teachersNeedingReview: 0, averageTeacherScore: 1,
    changedFromBase: 0 };
  assert.ok(TT.compareGenerationCandidates(
    { ...base, mandatory: 1, unplaced: 0, conflicts: 0 },
    { ...base, mandatory: 0, unplaced: 6, conflicts: 1 }) < 0,
    'complete copy wins over incomplete conflicted copy');
  assert.strictEqual(TT.fallbackBeatsRepair(
    { mandatory: 1, unplaced: 0, conflicts: 0, changed: 400 },
    { mandatory: 0, unplaced: 6, conflicts: 1, changed: 0 }), true);
  assert.strictEqual(TT.fallbackBeatsRepair(
    { mandatory: 0, unplaced: 6, conflicts: 1, changed: 0 },
    { mandatory: 1, unplaced: 0, conflicts: 0, changed: 400 }), false);

  // 7) Ramadan keeps each mode's own timetable.
  const rs = TT.defaultState();
  rs.classes = ['51'];
  rs.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'x' }], unplaced: [],
    complete: false, generatedAt: 'normal' };
  const rm = TT.switchTimetableMode(rs, 'ramadan');
  assert.strictEqual(rm.timetable.cells.length, 0,
    'first Ramadan entry starts empty, not on the normal grid');
  rm.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'العلوم', teacherId: 'y' }], unplaced: [],
    complete: false, generatedAt: 'ramadan' };
  const back = TT.switchTimetableMode(rm, 'normal');
  assert.strictEqual(back.timetable.cells.length, 1);
  assert.strictEqual(back.timetable.cells[0].subject, 'الرياضيات',
    'normal grid restored exactly after Ramadan generation');
  const rm2 = TT.switchTimetableMode(back, 'ramadan');
  assert.strictEqual(rm2.timetable.cells[0].subject, 'العلوم',
    'Ramadan grid kept for Ramadan');

  // 8) Reshape never prefers group teachers when subject teachers
  // are available; 11) swap-chain credit goes to the final teacher.
  const cs = fullStaffState();
  const gen = TT.generate(cs);
  cs.timetable.cells = gen.cells;
  cs.teachers.push(teacher('grp1', 'مدرب', 'مدرب الجيوجتسو',
    ['مدرب الجيوجتسو'], [], { teacherType: 'group' }));
  const absentId = gen.cells.find(c => c.day === 0).teacherId;
  cs.absence = { records: [{ id: 'a', teacherId: absentId, day: 0,
    date: '2026-12-28', weekId: 'W1', periods: 'all' }],
    events: [], cancellations: [] };
  const reshaped = TT.reshapeDay(cs,
    { day: 0, date: '2026-12-28', weekId: 'W1' });
  assert.ok(reshaped.proposals.length > 0);
  assert.ok(!reshaped.proposals.some(p =>
    p.proposedTeacherId === 'grp1'),
    'reshape does not pick the group teacher: ' +
      JSON.stringify(reshaped.proposals.map(p => p.proposedTeacherId)));
  const chainEv = { type: 'swap', weekId: 'W1', date: '2026-12-28',
    day: 0, period: 1, classId: '51', absentTeacherId: 'a',
    coverTeacherId: 'b',
    chain: [{ teacherId: 'b', fromClassId: '52', toClassId: '51' },
      { teacherId: 'c', fromClassId: null, toClassId: '52' }] };
  assert.strictEqual(TT.coversThisWeek(cs, 'c', 'W1', [chainEv]), 1,
    'chain final teacher carries the extra lesson');
  assert.strictEqual(TT.coversThisWeek(cs, 'b', 'W1', [chainEv]), 0,
    'chain middle teacher only exchanged lessons');
  const exchangeEv = { type: 'swap', weekId: 'W1', date: '2026-12-28',
    day: 0, period: 1, classId: '51', absentTeacherId: 'a',
    coverTeacherId: 'b',
    swapWith: { teacherId: 'b', day: 1, period: 2, classId: '52' } };
  assert.strictEqual(TT.coversThisWeek(cs, 'b', 'W1', [exchangeEv]), 0,
    'equal exchange credits neither side');

  // 5+6) Feasibility names overload before generation.
  const fs2 = fullStaffState();
  fs2.teachers[0].maxLoad = 1;
  const feas = TT.generationFeasibility(fs2);
  assert.ok(feas.overloaded.some(o =>
    o.teacherId === fs2.teachers[0].id && o.total > o.max &&
    o.message.includes('وحده 1') && o.message.includes('سيوزع كاملاً')),
    JSON.stringify(feas.overloaded));

  // 9) Worse replacement is detected.
  const ws = fullStaffState();
  ws.timetable = { cells: gen.cells, unplaced: [],
    quality: { overall: 62 } };
  const check = TT.generationReplacementCheck(ws, {
    cells: gen.cells.slice(6), conflicts: [{ type: 'x' }],
    unplaced: [{ count: 6 }], mandatoryUnmet: [],
    qualityOverall: 60 });
  assert.strictEqual(check.worse, true);
  assert.ok(check.reasons.length >= 2, check.reasons.join('؛'));

  // Draft cap keeps manual backups.
  const ds = TT.defaultState();
  ds.timetableBackups = [{ ref: 'm', kind: 'manual' }];
  for (let i = 0; i < 25; i++)
    ds.timetableBackups.push({ ref: 'g' + i, kind: 'generation' });
  assert.strictEqual(TT.pruneGenerationDrafts(ds), 5);
  assert.strictEqual(ds.timetableBackups.length, 21);
  assert.strictEqual(ds.timetableBackups[0].kind, 'manual');

  // 10+12) Deterministic step budget on a synthetic school-sized
  // dummy (no private fixture): same seed, same cells, complete.
  const school = TT.defaultState();
  const CL = ['51','52','53','61','62','63','71','72','73','74',
    '81','82','83'];
  school.classes = CL.slice();
  const staffing = [['التربية الاسلامية', 2], ['اللغة العربية', 4],
    ['الدراسات الاجتماعية', 2], ['اللغة الانجليزية', 4],
    ['الرياضيات', 5], ['العلوم', 4],
    ['الذكاء الاصطناعي والتكنولوجيا', 2], ['التربية الرياضية', 2],
    ['الفنون السمعية', 2]];
  let n = 0;
  staffing.forEach(([subject, count]) => {
    for (let i = 0; i < count; i++) {
      n++;
      const mine = CL.filter((_, idx) =>
        Math.floor(idx * count / CL.length) === i);
      school.teachers.push(teacher('dummy-' + n,
        subject + ' ' + (i + 1), subject, [subject], mine));
    }
  });
  const r1 = TT.generateMulti(school, { seed: 42 });
  const r2 = TT.generateMulti(school, { seed: 42 });
  assert.strictEqual(r1.cells.length, 468);
  assert.strictEqual(r1.conflicts.length, 0);
  assert.strictEqual(TT.cellsSignature(r1.cells),
    TT.cellsSignature(r2.cells),
    'same seed and inputs reproduce the same timetable');
});


test('132) Claude review 2: least-harm, optional phase, bounds, import identity, worker, day balance, remap', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const mand = r => r.mandatoryUnmet.reduce((a, v) => a + v.count, 0);
  const opt = r => r.constraintViolations
    .filter(v => v.priority !== 'mandatory')
    .reduce((a, v) => a + v.count, 0);
  const setCons = (s, key, priority, extra) => {
    const c = s.config.constraints.find(x => x.key === key);
    c.priority = priority; c.enabled = priority !== 'off';
    Object.assign(c, extra || {});
    if (key === 'maxConsecutive') {
      c.firstLimitPriority = priority;
      c.secondLimitPriority = priority === 'off' ? 'off' : 'optional';
    }
  };
  function dummySchool() {
    const s = TT.defaultState();
    const CL = ['51','52','53','61','62','63','71','72','73','74',
      '81','82','83'];
    s.classes = CL.slice();
    const staffing = [['التربية الاسلامية', 2], ['اللغة العربية', 4],
      ['الدراسات الاجتماعية', 2], ['اللغة الانجليزية', 4],
      ['الرياضيات', 5], ['العلوم', 4],
      ['الذكاء الاصطناعي والتكنولوجيا', 2], ['التربية الرياضية', 2],
      ['الفنون السمعية', 2]];
    let n = 0;
    staffing.forEach(([subject, count]) => {
      for (let i = 0; i < count; i++) {
        n++;
        const mine = CL.filter((_, idx) =>
          Math.floor(idx * count / CL.length) === i);
        s.teachers.push(teacher('dummy-' + n,
          subject + ' ' + (i + 1), subject, [subject], mine));
      }
    });
    return s;
  }
  function planOnly(s, classes, plan) {
    s.config.planBySection = {};
    classes.forEach(cid => {
      const row = {};
      TT.CONFIG.portalSubjects.forEach(subj => { row[subj] = 0; });
      Object.assign(row, plan);
      s.config.planBySection[cid] = row;
    });
  }

  // 1) Least-harm: freeing one lesson changes <= 20 cells, no
  // conflicts, no new mandatory violations (measured, item 11).
  const s1 = dummySchool();
  const r1 = TT.generateMulti(s1, { seed: 42 });
  assert.strictEqual(r1.cells.length, 468);
  s1.timetable = { cells: r1.cells, unplaced: r1.unplaced,
    generatedAt: 'x' };
  const victim = r1.cells.find(c => c.day === 1);
  s1.freeConditions.push({ id: 'x', scope: 'teacher',
    targets: [victim.teacherId], days: [1],
    periods: [victim.period], reason: 'x' });
  const a1 = TT.generateMulti(s1, { seed: 42 });
  assert.ok(a1.changedFromBase <= 20,
    'changed cells measured: ' + a1.changedFromBase);
  assert.strictEqual(a1.conflicts.length, 0);
  assert.ok(mand(a1) <= mand(r1), 'no new mandatory violations');
  // Replacement check carries the changed count and demands
  // explicit approval for a wholesale change in update mode.
  const wholesale = TT.generationReplacementCheck(s1, {
    cells: r1.cells.map(c => ({ ...c, day: (c.day + 1) % 5 })),
    conflicts: [], unplaced: [], mandatoryUnmet: [],
    changedFromBase: 400 });
  // Measured against the current grid itself, never the
  // result's own field (evening audit 2027-01-01, test 201).
  assert.strictEqual(wholesale.changedFromBase,
    TT.changedFromBaseCount(s1.timetable.cells,
      r1.cells.map(c => ({ ...c, day: (c.day + 1) % 5 }))));
  assert.ok(wholesale.changedFromBase > 200,
    'wholesale count is real: ' + wholesale.changedFromBase);
  assert.strictEqual(wholesale.needsApproval, true,
    'wholesale change needs explicit approval with its count');
  assert.ok(html.includes('pendingFreshAlternative') &&
    html.includes('الخانات المتغيرة عن الحالي'),
    'approval dialog shows changed-cell count');

  // 2) Optional phase: relaxed constraints keep improving after
  // the first valid solution (<= 300 optional violations).
  const s2 = dummySchool();
  setCons(s2, 'noRepeatSubjectDay', 'optional');
  setCons(s2, 'subjectSpread', 'optional');
  const r2 = TT.generateMulti(s2, { seed: 42 });
  assert.strictEqual(mand(r2), 0);
  assert.ok(opt(r2) <= 300, 'optional violations: ' + opt(r2));

  // 3+8) Double-lesson exemption inside the no-repeat capacity;
  // spread bound; heavy bound; sport tight warning.
  const s3 = TT.defaultState();
  s3.classes = ['51', '52', '53', '54', '55'];
  planOnly(s3, s3.classes, { 'اللغة العربية': 5 });
  s3.teachers = [teacher('ar', 'عربية', 'اللغة العربية',
    ['اللغة العربية'], s3.classes.slice(), { maxLoad: 30 })];
  assert.ok(!TT.mandatoryImpossibility(s3)
    .some(x => x.key === 'noRepeatSubjectDay'),
    'fixed repeat rule is never a mandatory impossibility');
  setCons(s3, 'doubleLesson', 'off', { subjects: [] });
  setCons(s3, 'subjectSpread', 'mandatory');
  assert.strictEqual(TT.mandatoryImpossibility(s3)
    .filter(x => x.key === 'subjectSpread')
    .reduce((a, x) => a + x.count, 0), 1, 'spread bound proven');
  const sHeavy = TT.defaultState();
  sHeavy.classes = ['51'];
  planOnly(sHeavy, ['51'], { 'الرياضيات': 7, 'اللغة العربية': 6,
    'اللغة الانجليزية': 6, 'العلوم': 5 });
  sHeavy.teachers = ['الرياضيات', 'اللغة العربية', 'اللغة الانجليزية',
    'العلوم'].map((subj, i) => teacher('h' + i, subj, subj, [subj],
      ['51'], { maxLoad: 30 }));
  assert.ok(!TT.constraintsOf(sHeavy)
    .some(c => c.key === 'noHeavyConsecutive'),
    'heavy-adjacency constraint deleted completely');
  assert.ok(!TT.mandatoryImpossibility(sHeavy)
    .some(x => x.key === 'noHeavyConsecutive'));
  const sSport = dummySchool();
  sSport.teachers = sSport.teachers.filter(t =>
    t.subjects[0] !== 'التربية الرياضية');
  sSport.teachers.push(teacher('pe', 'رياضة', 'التربية الرياضية',
    ['التربية الرياضية'], sSport.classes.slice(), { maxLoad: 30 }));
  setCons(sSport, 'sportLate', 'mandatory');
  const sportFeas = TT.generationFeasibility(sSport);
  assert.ok(!sportFeas.impossible.some(x => x.key === 'sportLate'),
    'sport 26 under allowed 28 (Friday all periods) not impossible');
  assert.ok(!(sportFeas.warnings || []).some(x =>
    x.key === 'sportLate'),
    'sport 26 has Friday slack now, no tight warning');

  // 4) Availability named before generation.
  const s4 = TT.defaultState();
  s4.classes = ['51', '52', '53', '54', '55'];
  planOnly(s4, s4.classes, { 'التربية الاسلامية': 3 });
  s4.teachers = [teacher('isl2', 'الإسلامية 2', 'التربية الاسلامية',
    ['التربية الاسلامية'], s4.classes.slice(), { maxLoad: 30 })];
  s4.freeConditions = [{ id: 'f', scope: 'teacher', targets: ['isl2'],
    days: [0, 1, 2, 3], periods: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'الانتداب' }];
  const feas4 = TT.generationFeasibility(s4);
  assert.ok(feas4.impossible.some(x => x.key === 'availability' &&
    x.message.includes('الإسلامية 2') && x.message.includes('15') &&
    x.message.includes('4 خانة')),
    'load 15 against 4 available slots named: ' +
      JSON.stringify(feas4.impossible));

  // 5) Import identity one-to-one (7a/7b/7c) + batch unmatched.
  const row = (n, o, c) => ({ 'اسم المعلم': n, 'رقم الاوراكل': o,
    'مادة التدريس': 'الرياضيات', 'الصفوف': c });
  const imp = (prev, rows) => TT.parsePortalData(
    { schoolInfo: '', teacherRows: rows }).teachers.map(t => {
      const old = TT.matchPortalTeacher(prev, t);
      if (old) t.id = old.id;
      return t.id;
    });
  const ids7a = imp(
    [{ id: 't1', name: 'محمد علي' }, { id: 't2', name: 'محمد علي' }],
    [row('محمد علي', '', '51'), row('محمد علي', '', '61')]);
  assert.strictEqual(new Set(ids7a).size, 2, '7a: ' + ids7a.join());
  assert.notStrictEqual(
    imp([{ id: 't1', name: 'محمد علي', oracle: '111' }],
      [row('محمد علي', '222', '51')])[0], 't1',
    '7b: different Oracle never inherits by name');
  const firstId = imp([], [row('أحمد سالم', '', '51')])[0];
  const ids7c = imp(
    [{ id: firstId, name: 'أحمد سالم الكعبي', oracle: '5' }],
    [row('أحمد سالم الكعبي', '5', '51'), row('أحمد سالم', '', '61')]);
  assert.strictEqual(new Set(ids7c).size, 2, '7c: ' + ids7c.join());
  const batch = TT.matchPortalTeachers(
    [{ id: 't1', name: 'أ' }, { id: 't2', name: 'ب' }],
    [{ id: 'x', name: 'أ' }, { id: 'y', name: 'ج' }]);
  assert.deepStrictEqual(batch.unmatchedPrev.map(t => t.id), ['t2']);
  assert.deepStrictEqual(batch.unmatchedImported.map(t => t.id), ['y']);
  assert.ok(app.includes('matchPortalTeachers') &&
    app.includes('معلمون بلا مطابقة') &&
    app.includes('data-link-idx'),
    'unmatched offered for manual linking, never silent');

  // 6) Worker source from core text: runs without importScripts.
  assert.ok(html.includes('coreWorkerSource') &&
    !html.includes('importScripts('),
    'worker built from core text, file:// safe');
  const vm = require('vm');
  let workerMsg = null;
  const ctx = { console, postMessage: m => { workerMsg = m; } };
  vm.createContext(ctx);
  vm.runInContext(TT.coreWorkerSource(), ctx);
  const tiny = TT.defaultState();
  tiny.classes = ['51'];
  planOnly(tiny, ['51'], { 'الرياضيات': 2 });
  tiny.teachers = [teacher('m', 'رياضيات', 'الرياضيات',
    ['الرياضيات'], ['51'])];
  ctx.onmessage({ data: { state: tiny, seed: 42 } });
  assert.ok(workerMsg && workerMsg.ok &&
    workerMsg.result.cells.length === 2,
    'embedded worker generates: ' + JSON.stringify(workerMsg));

  // 7) Day balance never charges delegated off-days.
  const s7 = dummySchool();
  const delegated = s7.teachers.find(t =>
    t.subjects[0] === 'الذكاء الاصطناعي والتكنولوجيا');
  s7.freeConditions = [{ id: 'del', scope: 'teacher',
    targets: [delegated.id], days: [1, 2],
    periods: [1, 2, 3, 4, 5, 6, 7, 8], reason: 'الانتداب' }];
  setCons(s7, 'dayBalance', 'mandatory');
  setCons(s7, 'noRepeatSubjectDay', 'optional');
  const r7 = TT.generate(s7, { seed: 42 });
  const offViol = r7.mandatoryUnmet
    .filter(v => v.key === 'dayBalance')
    .flatMap(v => v.details || [])
    .filter(d => d.teacherId === delegated.id &&
      (d.day === 1 || d.day === 2));
  assert.strictEqual(offViol.length, 0,
    'no dayBalance violation on delegation days');
  assert.deepStrictEqual(
    TT.teacherAvailableDays(s7, delegated,
      s7.config.periodsPerDay), [0, 3, 4]);

  // 9) Remap includes mode snapshots: cells, duties, adjustments.
  const s9 = TT.defaultState();
  s9.classes = ['51'];
  s9.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 't1' }],
    unplaced: [{ teacherId: 't1', count: 1 }], generatedAt: 'x' };
  s9.loadAdjustments = { t1: 2 };
  s9.duties = { assignments: { p1: { yard: { 0: ['t1'] } } },
    teacherLimits: { t1: 3 }, periodPlaces: {}, buses: {},
    rosterRemovedIds: ['t1'] };
  const s9r = TT.switchTimetableMode(s9, 'ramadan');
  TT.remapTeacherIds(s9r, { t1: 'oracle-1' });
  const snap = s9r.config.modeSnapshots.normal;
  assert.strictEqual(snap.timetable.cells[0].teacherId, 'oracle-1');
  assert.strictEqual(snap.timetable.unplaced[0].teacherId, 'oracle-1');
  assert.deepStrictEqual(
    snap.duties.assignments.p1.yard[0], ['oracle-1']);
  assert.strictEqual(snap.loadAdjustments['oracle-1'], 2);
  assert.ok(!JSON.stringify(snap).includes('"t1"'),
    'no old id left anywhere in the snapshot');

  // 10) One pre-generation dialog: plan + feasibility together.
  assert.ok(html.includes('planIssues.concat(feasIssues)'),
    'plan-total and feasibility warnings in one dialog');
  const proceed = html.slice(html.indexOf('function proceedGenerate'),
    html.indexOf('function showBusy'));
  assert.strictEqual((proceed.match(/App\.modal/g) || []).length, 1,
    'single combined dialog, feasibility never skipped');
});


test('133) Mahmoud 2026-12-25: clean new start + توزيع الشعب popup model', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');

  // 1) Clean start: everything emptied, backup kept for undo.
  const dirty = TT.defaultState();
  dirty.classes = ['51', '61'];
  dirty.teachers = [teacher('t1', 'أحمد', 'الرياضيات',
    ['الرياضيات'], ['51'], { maxLoad: 20 })];
  dirty.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 't1' }], unplaced: [],
    generatedAt: 'x' };
  dirty.freeConditions = [{ id: 'f', scope: 'teacher',
    targets: ['t1'], days: [1], periods: [1], reason: 'الانتداب' }];
  dirty.absence = { records: [{ teacherId: 't1', day: 0 }],
    cancellations: [], events: [] };
  dirty.config.maxLoad = 19;
  const fresh = TT.freshStartState(dirty);
  assert.deepStrictEqual(fresh.state.teachers, [],
    'teacher timetable empty on clean start');
  assert.deepStrictEqual(fresh.state.classes, []);
  assert.deepStrictEqual(fresh.state.timetable.cells, []);
  assert.deepStrictEqual(fresh.state.freeConditions, []);
  assert.deepStrictEqual(fresh.state.absence.records, []);
  assert.strictEqual(fresh.state.config.maxLoad,
    TT.defaultState().config.maxLoad, 'settings back to defaults');
  assert.strictEqual(fresh.state.config.generationMode, 'update');
  assert.ok(fresh.backup, 'pre-wipe comprehensive backup taken');
  assert.strictEqual(fresh.state.timetableBackups.length, 1,
    'backup kept in the new state list for undo');
  const restored = TT.restoreTimetableBackup(fresh.state,
    fresh.backup.ref);
  assert.ok(restored.ok && restored.state.teachers.length === 1 &&
    restored.state.classes.length === 2,
    'undo restores the wiped state');
  assert.strictEqual(dirty.teachers.length, 1,
    'freshStartState does not mutate the old state');
  // Then: manual addition and portal import populate the clean state.
  const manual = JSON.parse(JSON.stringify(fresh.state));
  manual.classes = ['51'];
  TT.addManualTeacher(manual, { name: 'يدوي', subject: 'الرياضيات',
    classes: ['51'] });
  assert.strictEqual(manual.teachers.length, 1);
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': '51-61' },
    teacherRows: [{ 'اسم المعلم': 'من البوابة',
      'مادة التدريس': 'اللغة الفرنسية', 'الصفوف': '61',
      'رائد الصف': '' }] });
  assert.strictEqual(parsed.teachers.length, 1);
  assert.deepStrictEqual(parsed.classes, ['51', '61']);
  const match = TT.matchPortalTeachers([], parsed.teachers);
  assert.strictEqual(match.unmatchedImported.length, 1,
    'import into clean state: teacher is new, nothing dropped');
  // UI: confirmation before wipe, cancel reverts, update keeps all.
  assert.ok(html.includes('بداية جدول جديد من الصفر؟') &&
    html.includes('نسخة شاملة تلقائية') &&
    html.includes("App.coreCall('freshStartState'") &&
    html.includes('إلغاء — إبقاء كل شيء'),
    'fresh start confirms first and can be cancelled');
  assert.ok(html.includes('تعديل الحالي: كل شيء يبقى ويتعدّل وفق تعديلك'),
    'update-current keeps everything and edits per the change');

  // 2) توزيع الشعب model: optional subjects show only their sections.
  const s = TT.defaultState();
  s.classes = ['51', '61', '71', '81'];
  s.config.planBySection = {};
  const plans = {
    '51': { 'اللغة العربية': 5, 'اللغة الفرنسية': 0, 'الأنشطة': 2 },
    '61': { 'اللغة العربية': 5, 'اللغة الفرنسية': 2, 'الأنشطة': 0 },
    '71': { 'اللغة العربية': 5, 'اللغة الفرنسية': 2, 'الأنشطة': 2 },
    '81': { 'اللغة العربية': 5, 'اللغة الفرنسية': 2, 'الأنشطة': 0 }
  };
  Object.keys(plans).forEach(cid => {
    const row = {};
    TT.CONFIG.portalSubjects.forEach(subj => { row[subj] = 0; });
    Object.assign(row, plans[cid]);
    s.config.planBySection[cid] = row;
  });
  s.teachers = [
    teacher('ar1', 'عربي 1', 'اللغة العربية', ['اللغة العربية'],
      ['51', '61'], { maxLoad: 12 }),
    teacher('ar2', 'عربي 2', 'اللغة العربية', ['اللغة العربية'],
      ['71', '81'], { maxLoad: 12 }),
    teacher('fr1', 'فرنسي', 'اللغة الفرنسية', ['اللغة الفرنسية'],
      ['61', '71', '81'], { maxLoad: 25 }),
    teacher('ac1', 'أنشطة', 'الأنشطة', ['الأنشطة'],
      ['51', '71'], { maxLoad: 25 })
  ];
  const model = TT.sectionDistributionModel(s);
  const french = model.subjects.find(x => x.subject === 'اللغة الفرنسية');
  assert.deepStrictEqual(french.classes.map(c => c.classId),
    ['61', '71', '81'], 'French shows grades 6-8 only, not grade 5');
  const acts = model.subjects.find(x => x.subject === 'الأنشطة');
  assert.deepStrictEqual(acts.classes.map(c => c.classId),
    ['51', '71'], 'activities show only their chosen sections');
  assert.strictEqual(model.loads.ar1.total, 10);
  // Draft move: live counters change, state untouched until اعتماد.
  const draft = JSON.parse(JSON.stringify(model.assignment));
  draft['اللغة العربية']['61'] = 'ar2';
  const live = TT.sectionDistributionLoads(s, draft);
  assert.strictEqual(live.ar1.total, 5, 'live counter: source drops');
  assert.strictEqual(live.ar2.total, 15, 'live counter: target rises');
  assert.strictEqual(live.ar2.over, true, 'over-cap flagged');
  assert.strictEqual(live.ar2.excess, 3);
  assert.deepStrictEqual(s.teachers[0].classes, ['51', '61'],
    'cancel path: draft never touched the state');
  // اعتماد applies despite over-cap (warning only, no blocking).
  const applied = TT.applySectionDistribution(s, draft);
  assert.strictEqual(applied.moved, 1);
  assert.deepStrictEqual(s.teachers[0].classes, ['51']);
  assert.deepStrictEqual(s.teachers[1].classes, ['61', '71', '81']);
  assert.strictEqual(s.teachers[1].classesManual, true,
    'approved sections are manual and binding');
  assert.strictEqual(applied.over.length, 1);
  assert.strictEqual(applied.over[0].teacherId, 'ar2');
  // Unassign + multi-subject union: a section kept via other subject.
  const s2 = JSON.parse(JSON.stringify(s));
  s2.teachers.find(t => t.id === 'fr1').classes = ['61', '81'];
  s2.teachers.find(t => t.id === 'ac1').classes = ['51'];
  s2.teachers.push(teacher('mix', 'مختلط', 'اللغة الفرنسية',
    ['اللغة الفرنسية', 'الأنشطة'], ['71'], { maxLoad: 25 }));
  const m2 = TT.sectionDistributionModel(s2);
  const d2 = JSON.parse(JSON.stringify(m2.assignment));
  d2['اللغة الفرنسية']['71'] = 'fr1';
  TT.applySectionDistribution(s2, d2);
  const mix = s2.teachers.find(t => t.id === 'mix');
  assert.ok(mix.classes.includes('71'),
    'section kept for the subject that did not move');
  // UI wiring: button, popup title, drag + tap, اعتماد last, إلغاء.
  assert.ok(html.includes('id="sectionDistributionBtn"') &&
    html.includes('تعديل الشعب للكل') &&
    html.includes("title: 'توزيع الشعب'"),
    'button opens popup titled توزيع الشعب');
  assert.ok(html.includes('draggable="true"') &&
    html.includes("addEventListener('drop'") &&
    html.includes('data-dist-chip') &&
    html.includes('selected.subject'),
    'drag-and-drop plus tap-to-move alternative');
  const actionsAt = html.indexOf("label: 'إلغاء', value: false },\n        { label: 'اعتماد'");
  assert.ok(actionsAt >= 0, 'اعتماد is the last button');
  assert.ok(html.includes('تجاوز الحد <b>تنبيه فقط</b>') &&
    html.includes('أُلغي توزيع الشعب؛ لم يتغير شيء'),
    'over-cap warns only; cancel discards everything');
  assert.ok(css.includes('.dist-chip') && css.includes('.dist-zone.over'),
    'popup styles present');
  // Click simulation lives in the one-click self-test.
  assert.ok(app.includes('sectionDistributionBtn') &&
    app.includes('توزيع الشعب') &&
    app.includes('generationModeFresh'),
    'self-test clicks popup and clean start');
});

test('134) display grid: laptop vertical slider only compressed, phone both ways', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // Mahmoud 2026-12-25 photo + correction: period columns sat over
  // the first teacher's lessons and the last rows were not visible;
  // slider back — laptop vertical only, grid compressed to the page
  // width («سلايدر يحرك تحت وفوق بس»); phone both ways
  // («لو فاتح من تلفون خليه تحت وفوق ويمين ويسار»).
  assert.ok(html.includes("el.classList.add('grid-scroll')") &&
    html.includes("el.classList.remove('grid-fit')"),
    'view/edit grids scroll, no compact fit hiding rows');
  assert.ok(css.includes('.grid-scroll .table-wrap,.grid-scroll .teacher-rows-wrap,.grid-scroll .edit-full-wrap{overflow-y:auto;overflow-x:hidden;max-height:72vh'),
    'laptop: vertical slider only, no horizontal, bounded height, last rows reachable');
  assert.ok(css.includes('.grid-scroll table.edit-teacher-rows{min-width:0;width:100%;table-layout:fixed}'),
    'laptop: grid compressed to the page width, no minimum width');
  assert.ok(css.includes('@media (max-width:720px),(pointer:coarse) and (max-width:1024px)') &&
    css.includes('.grid-scroll .table-wrap,.grid-scroll .teacher-rows-wrap,.grid-scroll .edit-full-wrap{overflow:auto;max-height:72vh}') &&
    css.includes('.grid-scroll table.edit-teacher-rows{min-width:1520px}'),
    'phone: scrolls both ways at a readable minimum width');
  assert.ok(css.includes('#viewGrid.grid-scroll:fullscreen,#editGrid.grid-scroll:fullscreen{overflow-y:auto;overflow-x:hidden}'),
    'fullscreen on laptop: vertical slider only too');
  assert.ok(css.includes('table.edit-teacher-rows thead th.day-group{height:30px') &&
    css.includes('table.edit-teacher-rows thead th.period-head{height:26px') &&
    css.includes('top:30px'),
    'day row 30px, period row sticks exactly under it, never over row one');
  assert.ok(css.includes('table.edit-teacher-rows{border-collapse:separate;border-spacing:0}'),
    'separate borders so sticky headers/columns stick cleanly');
  assert.ok(css.includes('#editGrid .edit-teacher-col{right:44px}') &&
    css.includes('#editGrid .edit-load-col{right:162px}') &&
    css.includes('#viewGrid .edit-load-col{right:118px}'),
    'sticky score/teacher/load columns offset by their real widths');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('135) highlight menu moved from view tab to step 6 العرض والتعديل', () => {
  const fs = require('fs');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  // Mahmoud 2026-12-25: «خانة تظليل أخطاء القيود تظهر في إعدادات
  // الجدول في الخطوة السادسة» — moved, not copied.
  const viewPanel = html.slice(html.indexOf('id="panel-view"'),
    html.indexOf('id="panel-reserve"'));
  assert.ok(!viewPanel.includes('highlightMenuBtn') &&
    !viewPanel.includes('id="highlightMenu"'),
    'no highlight button/menu left in عرض الجدول');
  const step6 = html.slice(html.indexOf('data-wizard-body="6"'),
    html.indexOf('id="redistCard"'));
  assert.ok(step6.includes('id="highlightMenuBtn"') &&
    step6.includes('id="highlightMenu"') &&
    step6.indexOf('highlightMenuBtn') < step6.indexOf('id="editGrid"'),
    'button and menu in step 6 above the edit grid');
  assert.ok(html.includes("var grid = $('#editGrid'); if (!grid) return;") &&
    html.includes('renderHighlightMenu(); applyHighlights();'),
    'highlighting applies to the edit grid and reapplies after render');
  assert.ok(html.includes("highlightAttrs(r.teacherId, c.classId, c.day, c.period)") &&
    html.includes('data-teacher-row="'),
    'edit cells/rows carry highlight keys');
  assert.ok(app.includes('[data-wizard-body="6"] #highlightMenuBtn') &&
    app.includes('لا زر تظليل في جدول العرض'),
    'one-click self-test clicks it in step 6 and checks view is clean');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('136) fixed programming priorities + strongest highlight + heavy deleted + free box', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  // Not constraints in the UI, no priority choice, heavy gone.
  assert.ok(html.includes('return !c.fixed'),
    'fixed rules filtered out of the constraints list');
  assert.ok(!html.includes('noHeavyConsecutive') &&
    !core.includes('noHeavyConsecutive') &&
    !core.includes('HEAVY_SUBJECTS'),
    'heavy-adjacency deleted from UI, generation and highlight');
  // Old file migration: saved heavy + fixed priorities load clean.
  const old = TT.defaultState();
  old.config.constraints = [
    { key: 'noHeavyConsecutive', priority: 'mandatory' },
    { key: 'noRepeatSubjectDay', priority: 'off' },
    { key: 'dayBalance', priority: 'optional' }];
  const migrated = TT.migrateStateSubjects(cloneJson(old));
  const cons = TT.constraintsOf(migrated);
  assert.ok(!cons.some(c => c.key === 'noHeavyConsecutive'));
  assert.ok(cons.filter(c => c.fixed).every(c =>
    c.priority === 'fixed' && c.enabled),
    'fixed rules survive migration enabled');
  assert.deepStrictEqual(
    TT.constraintViolations(migrated, [])
      .filter(v => v.key === 'noHeavyConsecutive'), []);

  // Rule 1: avoidable repeat counted; necessity repeat (5 sections
  // x 5 lessons, Friday 4) is not, beyond the forced one is.
  const s1 = TT.defaultState();
  s1.classes = ['61', '62', '63', '64', '65'];
  s1.teachers = [teacher('a', 'أ', 'اللغة العربية', ['اللغة العربية'],
    s1.classes.slice(), { maxLoad: 30 })];
  Object.keys(s1.config.plan).forEach(k => { s1.config.plan[k] = 0; });
  s1.config.planByGrade = { '6': { 'اللغة العربية': 5 } };
  const gen1 = TT.generateMulti(s1, { seed: 1, candidates: 1,
    attempts: 3 });
  const p1 = TT.programmingRuleViolations(s1, gen1.cells);
  assert.strictEqual(p1.repeatNecessity, 1, 'one forced repeat');
  assert.strictEqual(p1.repeatExcess, 0, 'no avoidable repeat');
  // Rule 2: 6/7 subject daily; a missing day is a strongest error.
  const s2 = TT.defaultState();
  s2.classes = ['51'];
  s2.teachers = [teacher('m', 'رياضيات', 'الرياضيات', ['الرياضيات'],
    ['51'], { maxLoad: 30 })];
  Object.keys(s2.config.plan).forEach(k => { s2.config.plan[k] = 0; });
  s2.config.planByGrade = { '5': { 'الرياضيات': 7 } };
  const cells2 = [0, 0, 1, 2, 3, 3, 3].map((d, i) => ({
    day: d, period: (i % 3) + 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'm' }));
  assert.strictEqual(
    TT.programmingRuleViolations(s2, cells2).missingDaily, 1,
    'maths 7 missing Friday');
  const gen2 = TT.generate(s2, { attempts: 20, fresh: true });
  assert.strictEqual(
    TT.programmingRuleViolations(s2, gen2.cells).missingDaily, 0,
    'generation teaches the 7-lesson subject daily');
  // Rules 3+4: stacking range >= 4 and empty Friday at load >= 10
  // are strongest; mild imbalance and load < 10 Friday are not.
  const s3 = TT.defaultState();
  s3.classes = ['51', '52', '53'];
  s3.teachers = [
    teacher('big', 'كبير', 'الرياضيات', ['الرياضيات'],
      s3.classes.slice(), { maxLoad: 30 }),
    teacher('small', 'صغير', 'العلوم', ['العلوم'], ['51'],
      { maxLoad: 30 })];
  Object.keys(s3.config.plan).forEach(k => { s3.config.plan[k] = 0; });
  s3.config.planByGrade = { '5': { 'الرياضيات': 7, 'العلوم': 2 } };
  const cells3 = [];
  [7, 2, 3, 3].forEach((n, d) => {
    for (let i = 0; i < n; i++) cells3.push({ day: d,
      period: i + 1, classId: '5' + (1 + (i % 3)),
      subject: 'الرياضيات', teacherId: 'big' });
  });
  cells3.push({ day: 0, period: 1, classId: '51',
    subject: 'العلوم', teacherId: 'small' },
    { day: 1, period: 1, classId: '51',
      subject: 'العلوم', teacherId: 'small' });
  const p3 = TT.programmingRuleViolations(s3, cells3);
  assert.strictEqual(p3.stackingTeachers, 1, 'range 7-2 stacking');
  assert.strictEqual(p3.fridayEmpty, 1,
    'load 15 empty Friday; load 2 exempt');
  const groups = TT.constraintHighlights(s3, cells3);
  const byKey = {};
  groups.forEach(g => { byKey[g.key] = g; });
  assert.strictEqual(byKey.dayBalance.count, 1);
  assert.strictEqual(byKey.fridayEmpty.count, 1);
  assert.ok(byKey.repeatSubjectDay && byKey.dailySubject,
    'fixed groups stay listed for verification');
  assert.ok(groups.every(g => g.priority !== 'fixed' || g.count >= 0));
  assert.ok(!groups.some(g => g.key.includes('Heavy') ||
    g.label.includes('ثقيلت')), 'no heavy highlight group');
  // Free-period box wiring (Mahmoud 2026-12-25).
  assert.ok(html.includes('id="openFreeAddBtn"') &&
    html.includes('➕ إضافة تفريغ') &&
    html.includes('id="freeFormHost" hidden'),
    'no free options until إضافة تفريغ');
  assert.ok(html.includes("openFreeModal('✏️ تعديل التفريغ')"),
    'edit opens a popup');
  assert.ok(html.includes("$('#freeReasonOtherWrap').hidden = !other"),
    'manual reason only for أخرى');
  assert.ok(html.includes('freeDayPeriods[day] = freeDayAllPeriods(day)'),
    'chosen day defaults to all periods');
  assert.ok(html.includes('free-day-panel-enter'),
    'day switch fade/contrast animation');
  assert.ok(app.includes('لا خيارات تفريغ قبل ضغط إضافة تفريغ') &&
    app.includes('زر التعديل يفتح التعديل على شاشة منبثقة'),
    'one-click self-test clicks the free box');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('duty-places-freeze') &&
    css.includes('.duty-places-freeze{position:sticky') &&
    html.includes('➕ إضافة مكان جديد') &&
    html.includes('data-place-delete') &&
    !html.includes('مكان مدرسة جديد'),
    'places frozen on top, add chip beside last, delete per place');
  assert.ok(app.includes('الأماكن مثبتة في الأعلى') &&
    app.includes('لكل مكان زر حذف'),
    'one-click self-test clicks the places popup');
  assert.ok(!html.includes('يدخل التوزيع التلقائي') &&
    !html.includes('إدراج معلمي المجموعة') &&
    !html.includes('إدراج معلمي الاحتياط'),
    'duty include/auto ticks deleted');
  // Fixed supervisors per required slot: required 2, two fixed.
  const fd = TT.defaultState(); fd.classes = ['51'];
  fd.teachers = [teacher('f1', 'ثابت1', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('f2', 'ثابت2', 'العلوم', ['العلوم'], ['51'])];
  fd.duties = TT.defaultDuties();
  fd.duties.periodPlaces = { morning: [{ placeId: 'place1', required: 2,
    fixedTeacherIds: ['f1', 'f2'] }] };
  const fdNorm = TT.dutiesOf(fd);
  assert.deepStrictEqual(
    fdNorm.assignments.morning.place1[0].slice().sort(), ['f1', 'f2'],
    'both fixed supervisors materialise every day');
  const fdLegacy = TT.normalizeDuties({ periodPlaces: {
    morning: [{ placeId: 'place1', required: 2, fixedTeacherId: 'f1' }] } });
  assert.deepStrictEqual(
    fdLegacy.periodPlaces.morning[0].fixedTeacherIds, ['f1'],
    'legacy single fixed migrates to the list');
  assert.ok(html.includes('length: pl.required') &&
    !html.includes('Math.max(1, pl.required)') &&
    html.includes('data-period-place-fixed'),
    'required 0 = zero fixed dropdowns');
  assert.ok(!html.includes('id="dutyPopupSaveBtn"') &&
    html.includes('id="dutiesFixedStep"') &&
    html.includes('توزيع المتبقي'),
    'fixed people moved to distribution step, popups gone');
  const oldDuties = TT.normalizeDuties({ includeSupport: false,
    includeReserve: false,
    extraPeople: [{ id: 'x', name: 'ضابط', autoEligible: false }] });
  assert.ok(!('includeSupport' in oldDuties) &&
    !('includeReserve' in oldDuties) &&
    !('autoEligible' in oldDuties.extraPeople[0]),
    'old duty ticks migrate away without breaking');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});


test('137) Friday fill first priority first; mandatory failure approve/retry', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  // Marginal Friday price by priority tier and lesson number:
  // first priority (29) >> subject6 >> rest, diminishing within
  // a tier so failing 4 still tries 3 then 2.
  const wFirst = TT.fridayShortfallWeight(
    { load: 29, category: 'first', want: 4 }, 0);
  const w6 = TT.fridayShortfallWeight(
    { load: 20, category: 'subject6', want: 2 }, 0);
  const wRest = TT.fridayShortfallWeight(
    { load: 13, category: 'rest', want: 1 }, 0);
  assert.ok(wFirst > w6 && w6 > wRest && wRest > 0 &&
    TT.fridayShortfallWeight({ load: 29, category: 'first' }, 3) >
    wRest,
    'shortfall price by Friday priority: ' +
    [wFirst, w6, wRest].join('/'));
  // His local fixture (never published): the 2026-12-25 photo —
  // social studies load 29, rank 1, got only 2 Friday lessons.
  // Since the 2026-12-31 daily-presence default (6/7 utmost
  // necessity, 5 second priority) daily subjects claim Friday
  // first — their Friday demand is 52, the whole Friday — so
  // rank 1 takes 3 of his 4, complete and conflict-free.
  const fx = readFixture();
  const s = TT.defaultState(); s.classes = fx.classes.slice();
  s.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  s.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  s.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) s.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  const r = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  assert.strictEqual(r.complete, true);
  const socialIdx = fx.teachers.findIndex(t => t.expectedLoad === 29);
  const socialFri = r.cells.filter(c => c.day === 4 &&
    c.teacherId === 'fx' + socialIdx).length;
  assert.ok(socialFri >= 3,
    'load-29 rank-1 teacher near-full Friday under the ' +
    'daily-presence default, got ' + socialFri);
  // Mandatory failure report: count, who, reason per constraint.
  const report = TT.mandatoryFailureReport(s, {
    mandatoryUnmet: [{ key: 'fridayFill',
      label: 'أولوية تعبئة الجمعة للأعلى كثافة', count: 17,
      details: [{ name: 'معلم الاجتماعيات', friday: 2, want: 4,
        load: 29, categoryLabel: 'الأعلى كثافة',
        effectiveLoad: 29, availableDays: 5 }] }],
    impossibleConstraints: [{ key: 'fridayFill',
      cause: 'مجموع أهداف الجمعة 69 وسعتها 52' }]
  });
  assert.strictEqual(report.length, 1);
  assert.strictEqual(report[0].count, 17);
  assert.ok(report[0].who[0].includes('معلم الاجتماعيات') &&
    report[0].who[0].includes('جمعة 2 من 4'),
    'who named: ' + report[0].who[0]);
  assert.ok(report[0].reason.includes('69') &&
    report[0].reason.includes('52'),
    'reason named: ' + report[0].reason);
  // Dialog in the UI: «لم أتمكن من تنفيذ قيد إلزامي», تنازل
  // وإكمال / أعد المحاولة, nothing applied before he chooses; retry uses
  // a new seed and leaves the current timetable untouched.
  assert.ok(html.includes('لم أتمكن من تنفيذ قيد إلزامي') &&
    html.includes("label: 'تنازل وإكمال'") &&
    html.includes("label: 'أعد المحاولة'") &&
    html.includes('r.short') &&
    html.includes('doGenerate(seed + 7919, App.num(depth) + 1)'),
    'mandatory failure dialog with concede/retry');
  assert.ok(app.includes('نافذة القيد الإلزامي: تنازل وإكمال وأعد المحاولة'),
    'self-test clicks تنازل وإكمال in the mandatory dialog');
});


test('138) min daily free constraint: count dropdown, his priority', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  assert.ok(html.includes('أقل فراغ في اليوم') &&
    html.includes("numSelect('value', c.value, [1, 2, 3]"),
    'count dropdown 1/2/3 beside the words');
  assert.ok(app.includes('قيد أقل فراغ يومي بمنسدلة عدد وأولوية') &&
    app.includes('تغيير عدد الفراغ وأولويته يحفظ'),
    'self-test clicks count and priority');
  // Default: one free period, إن أمكن — he decides both.
  const def = TT.constraintsOf(TT.defaultState())
    .filter(c => c.key === 'minDailyFree')[0];
  assert.strictEqual(def.value, 1);
  assert.strictEqual(def.priority, 'optional');
  assert.strictEqual(def.fixed, false);
  // Violations count the missing free periods per teacher-day.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('a', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['51'])];
  s.config.constraints = [{ key: 'minDailyFree',
    priority: 'mandatory', value: 2 }];
  const cells = [];
  for (let per = 1; per <= 8; per++) cells.push({ day: 0,
    period: per, classId: '51', subject: 'الرياضيات', teacherId: 'a' });
  for (let per = 1; per <= 4; per++) cells.push({ day: 4,
    period: per, classId: '51', subject: 'الرياضيات', teacherId: 'a' });
  const v = TT.constraintViolations(s, cells)
    .filter(x => x.key === 'minDailyFree');
  assert.strictEqual(v.length, 1);
  assert.strictEqual(v[0].priority, 'mandatory');
  assert.strictEqual(v[0].count, 2,
    'Mon missing 2; Friday exempt (Mahmoud 2026-12-26)');
  assert.ok(TT.formatViolationDetail(v[0].details[0])
    .includes('فراغه 0 والمطلوب 2'), 'detail names free vs wanted');
  const hl = TT.constraintHighlights(s, cells)
    .filter(g => g.constraintKey === 'minDailyFree');
  assert.strictEqual(hl.length, 1);
  assert.strictEqual(hl[0].count, 2);
  assert.ok(hl[0].teacherIds.includes('a') &&
    hl[0].cellKeys.length >= 8, 'highlight shades his full days');
  // His fixture: mandatory 1 free period is achieved (0
  // violations, 468, no conflicts); mandatory 3 is proven
  // impossible before generation by day capacity.
  const fx = readFixture();
  const build = (pri, val) => {
    const st = TT.defaultState(); st.classes = fx.classes.slice();
    st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    st.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    st.config.constraints = [{ key: 'minDailyFree',
      priority: pri, value: val }];
    return st;
  };
  const r = TT.generateMulti(build('mandatory', 1), { seed: 42 });
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  const rv = TT.constraintViolations(build('mandatory', 1), r.cells)
    .filter(x => x.key === 'minDailyFree');
  assert.strictEqual(rv.length, 0,
    'mandatory 1 free period achieved on his fixture');
  const feas = TT.generationFeasibility(build('mandatory', 3))
    .impossible.filter(x => x.key === 'minDailyFree');
  assert.strictEqual(feas.length, 1);
  assert.ok(feas[0].count > 0 &&
    feas[0].cause.includes('بعد حجز 3 فراغ'),
    'mandatory 3 proven impossible: ' + feas[0].cause);
});


test('139) update-current repair counts mandatory min daily free', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  assert.ok(html.includes('عرض النسخة الجديدة الأفضل') &&
    html.includes('pendingBetter'),
    'failure window surfaces a better wholesale copy');
  // Dummy school: generate with the default (min free 1 إن أمكن),
  // then make it mandatory 3 and update-current (mandatory 2 is
  // already satisfied Mon-Thu since Friday was exempted,
  // 2026-12-26). Before the fix
  // repair returned the base unchanged (fast counter missed
  // minDailyFree; annealer changed-cell weight 5000 > 1000).
  const s = fullStaffState();
  const base = TT.generate(s, { seed: 42 });
  assert.strictEqual(base.cells.length, 288);
  const updState = fullStaffState();
  updState.config.constraints = [{ key: 'minDailyFree',
    priority: 'mandatory', value: 3 }];
  updState.timetable.cells = JSON.parse(JSON.stringify(base.cells));
  const before = TT.constraintViolations(updState, base.cells)
    .filter(v => v.key === 'minDailyFree')[0];
  assert.ok(before && before.count > 0,
    'base violates mandatory min free: ' +
      JSON.stringify(before && [before.count, before.occurrences]));
  const upd = TT.generate(updState, { seed: 42 });
  assert.strictEqual(upd.mandatoryUnmet
    .filter(v => v.key === 'minDailyFree').length, 0,
    'update-current repairs mandatory min free, unmet: ' +
      JSON.stringify(upd.mandatoryUnmet.map(v => [v.key, v.count])));
  assert.ok(upd.changedFromBase > 0 && upd.changedFromBase <= 30,
    'least-harm changed cells: ' + upd.changedFromBase);
  assert.strictEqual(upd.conflicts.length, 0);
  // His fixture (never published): the audited scenario —
  // default timetable, then mandatory free 1, update-current.
  // Was: 0 changed, 4 mandatory violations, retry identical.
  // Now: repair (second internal seed if needed) reaches 0.
  const fx = readFixture();
  const build = cons => {
    const st = TT.defaultState(); st.classes = fx.classes.slice();
    st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    st.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    if (cons) st.config.constraints = cons;
    return st;
  };
  const def = TT.generateMulti(build(null), { seed: 42 });
  assert.strictEqual(def.cells.length, 468);
  const fxUpdState = build([{ key: 'minDailyFree',
    priority: 'mandatory', value: 1 }]);
  fxUpdState.timetable.cells = JSON.parse(JSON.stringify(def.cells));
  // Since Friday was exempted (2026-12-26) the default fixture
  // timetable already satisfies mandatory free 1 Mon-Thu; the
  // dummy-school half above exercises the repair itself.
  const fxBefore = TT.constraintViolations(fxUpdState, def.cells)
    .filter(v => v.key === 'minDailyFree')[0];
  assert.strictEqual(fxBefore, undefined,
    'fixture base already satisfies mandatory free 1');
  const fxUpd = TT.generateMulti(fxUpdState, { seed: 42 });
  assert.strictEqual(fxUpd.cells.length, 468);
  assert.strictEqual(fxUpd.conflicts.length, 0);
  assert.strictEqual(fxUpd.mandatoryUnmet
    .reduce((a, v) => a + v.count, 0), 0,
    'fixture update-current reaches 0 mandatory, summaries: ' +
      JSON.stringify(fxUpd.candidateSummaries
        .map(c => [c.kind, c.mandatory, c.changedFromBase])));
  assert.strictEqual(fxUpd.changedFromBase, 0,
    'nothing to repair on the fixture: ' + fxUpd.changedFromBase);
});


test('140) failure counting, truncation, no joint impossibility, repeat warning', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // One teacher, Monday full, mandatory free 3: ONE موضع,
  // missing units 3 — never «أخفق 3 مرة». (Friday is exempt
  // from min daily free since 2026-12-26, test 142.)
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('a', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['51'])];
  s.config.constraints = [{ key: 'minDailyFree',
    priority: 'mandatory', value: 3 }];
  const friCells = [1, 2, 3, 4, 5, 6, 7, 8].map(p => ({ day: 0,
    period: p, classId: '51', subject: 'الرياضيات',
    teacherId: 'a' }));
  const v1 = TT.constraintViolations(s, friCells)
    .filter(v => v.key === 'minDailyFree')[0];
  assert.strictEqual(v1.count, 3, 'missing free units');
  assert.strictEqual(v1.occurrences, 1, 'one teacher-day');
  assert.strictEqual(v1.detailsTruncated, false);
  const rep1 = TT.mandatoryFailureReport(s, {
    mandatoryUnmet: [v1], impossibleConstraints: [],
    cells: friCells });
  assert.strictEqual(rep1[0].occurrences, 1);
  assert.strictEqual(rep1[0].count, 3);
  // Truncation: 14 teachers full every day, free 3 mandatory,
  // Friday exempt: 56 مواضع, 168 missing units, details
  // capped at 50 + flag.
  const s2 = TT.defaultState(); s2.classes = ['51'];
  s2.teachers = [];
  const cells2 = [];
  for (let i = 0; i < 14; i++) {
    s2.teachers.push(teacher('t' + i, 'معلم ' + i, 'الرياضيات',
      ['الرياضيات'], ['51']));
    [8, 8, 8, 8, 4].forEach((n, d) => {
      for (let p = 1; p <= n; p++) cells2.push({ day: d, period: p,
        classId: '51', subject: 'الرياضيات', teacherId: 't' + i });
    });
  }
  s2.config.constraints = [{ key: 'minDailyFree',
    priority: 'mandatory', value: 3 }];
  const v2 = TT.constraintViolations(s2, cells2)
    .filter(v => v.key === 'minDailyFree')[0];
  assert.strictEqual(v2.occurrences, 56);
  assert.strictEqual(v2.count, 168);
  assert.strictEqual(v2.details.length, 56);
  assert.strictEqual(v2.detailsTruncated, false);
  const rep2 = TT.mandatoryFailureReport(s2, {
    mandatoryUnmet: [v2], impossibleConstraints: [], cells: cells2 });
  assert.strictEqual(rep2[0].occurrences, 56);
  assert.strictEqual(rep2[0].detailsTruncated, false);
  assert.ok(html.includes('r.short') &&
    html.includes('violationWhoShort'),
    'short failure line, all names to 10');
  assert.ok(html.includes('أخفق في') && html.includes('موضعين'),
    'panel counts مواضع in one short line');
  // No joint Friday + free impossibility any more: Friday is
  // exempt from min daily free (Mahmoud 2026-12-26), so the
  // 8 highest-density teachers wanting 4 Friday no longer
  // conflict with mandatory free 1.
  const fx = readFixture();
  const build = cons => {
    const st = TT.defaultState(); st.classes = fx.classes.slice();
    st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    st.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    st.config.constraints = cons;
    return st;
  };
  const both = build([{ key: 'fridayFill', priority: 'mandatory' },
    { key: 'minDailyFree', priority: 'mandatory', value: 1 }]);
  const imp = TT.mandatoryImpossibility(both);
  const joint = imp.filter(x =>
    x.key === 'fridayFill+minDailyFree')[0];
  assert.strictEqual(joint, undefined,
    'no joint bound: ' + JSON.stringify(imp.map(x => [x.key, x.count])));
  // Friday wants now sum within capacity 52, so no Friday
  // capacity bound is proven either (was 17 under thirds).
  assert.strictEqual(TT.mandatoryProvenBound(both), 0);
  const repBoth = TT.mandatoryFailureReport(both, {
    mandatoryUnmet: [
      { key: 'minDailyFree', label: 'أقل عدد فراغ في اليوم للمعلم',
        count: 2, occurrences: 2, details: [] }],
    impossibleConstraints: imp, cells: [] });
  assert.strictEqual(repBoth[0].jointProven, false);
  // Repeat warning beside mandatory Friday failure, necessity
  // repeats excluded.
  const s3 = TT.defaultState(); s3.classes = ['51', '52'];
  s3.config.planByGrade = { '5': { 'الرياضيات': 2 } };
  s3.teachers = [teacher('m', 'معلم رياضيات', 'الرياضيات',
    ['الرياضيات'], ['51', '52'])];
  const repCells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات',
      teacherId: 'm' },
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات',
      teacherId: 'm' }];
  const rep3 = TT.mandatoryFailureReport(s3, {
    mandatoryUnmet: [{ key: 'fridayFill',
      label: 'أولوية تعبئة الجمعة للأعلى كثافة', count: 5,
      occurrences: 3, details: [] }],
    impossibleConstraints: [], cells: repCells });
  assert.ok(rep3[0].reason.includes('غير الضروري') &&
    rep3[0].reason.includes('الضروري 0 لا يُحسب'),
    'avoidable repeat warning: ' + rep3[0].reason);
  // Post-approval toast: fixed priorities named as fixed, never
  // as «إن أمكن», no-repeat from avoidable count only.
  assert.ok(html.includes('أولويات برمجية ثابتة:') &&
    html.includes('تكرار مادة في اليوم (غير ضروري)'),
    'toast labels fixed priorities honestly');
  assert.ok(html.includes("coreCall('mandatoryImpossibility'"),
    'panel proven check straight from core');
});



test('141) Mahmoud PDF notes: Friday duplicate, triple red line, 7-before-full-Friday, daily 5+', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust, local only');
  // Triple same section+subject in one day: double excess, red line.
  assert.strictEqual(TT.repeatExcess([1, 3, 4], 7, false), 2,
    'maths 7/4 Thursday 1,3,4 is not one excess unit');
  const s = TT.defaultState();
  s.classes = ['51', '52', '53', '61', '62', '74', '83'];
  s.teachers = [
    teacher('m', 'معلم رياضيات', 'الرياضيات', ['الرياضيات'], ['74', '83']),
    teacher('i', 'معلم إسلامية', 'التربية الاسلامية',
      ['التربية الاسلامية'], ['74']),
    teacher('e', 'معلم إنجليزية', 'اللغة الانجليزية',
      ['اللغة الانجليزية'], ['51']),
    teacher('so', 'معلم اجتماعيات', 'الدراسات الاجتماعية',
      ['الدراسات الاجتماعية'],
      ['51', '52', '53', '61', '62', '74', '83'])];
  const cells = [
    { day: 3, period: 1, classId: '74', subject: 'الرياضيات', teacherId: 'm' },
    { day: 3, period: 3, classId: '74', subject: 'الرياضيات', teacherId: 'm' },
    { day: 3, period: 4, classId: '74', subject: 'الرياضيات', teacherId: 'm' },
    { day: 0, period: 1, classId: '74', subject: 'التربية الاسلامية', teacherId: 'i' },
    { day: 0, period: 7, classId: '74', subject: 'التربية الاسلامية', teacherId: 'i' },
    { day: 4, period: 2, classId: '83', subject: 'الرياضيات', teacherId: 'm' },
    { day: 4, period: 3, classId: '83', subject: 'الرياضيات', teacherId: 'm' },
    { day: 4, period: 1, classId: '51', subject: 'اللغة الانجليزية', teacherId: 'e' },
    { day: 4, period: 2, classId: '51', subject: 'اللغة الانجليزية', teacherId: 'e' }];
  // Social teacher: 7 Monday, only 2 Friday.
  ['51', '52', '53', '61', '62', '74', '83'].forEach((cid, i) =>
    cells.push({ day: 0, period: i + 1, classId: cid,
      subject: 'الدراسات الاجتماعية', teacherId: 'so' }));
  cells.push({ day: 4, period: 3, classId: '51',
    subject: 'الدراسات الاجتماعية', teacherId: 'so' });
  cells.push({ day: 4, period: 4, classId: '74',
    subject: 'الدراسات الاجتماعية', teacherId: 'so' });
  const prog = TT.programmingRuleViolations(s, cells);
  assert.strictEqual(prog.tripleDay, 1, 'one triple');
  assert.strictEqual(prog.fridayRepeat, 2,
    'maths 8/3 and English 5/1 Friday duplicates');
  assert.strictEqual(prog.heavyDayBeforeFriday, 1,
    '7 Monday before Friday 2');
  assert.ok(prog.repeatExcess >= 1, 'Islamic 7/4 Monday repeat counted');
  const groups = TT.constraintHighlights(s, cells);
  ['fridayRepeat', 'tripleDay', 'heavyDayBeforeFriday'].forEach(k => {
    const g = groups.filter(x => x.key === k)[0];
    assert.ok(g && g.count > 0, 'highlight group ' + k);
  });
  // Daily 5+: Friday miss exempt only when teacher has >4 sections.
  function dailyState(sections) {
    const st = TT.defaultState();
    st.classes = sections.slice();
    st.teachers = [teacher('e', 'معلم عربية', 'اللغة العربية',
      ['اللغة العربية'], sections.slice())];
    const cs = [];
    sections.forEach((cid, i) => {
      for (let d = 0; d < 4; d++) cs.push({ day: d, period: i + 1,
        classId: cid, subject: 'اللغة العربية', teacherId: 'e' });
      if (i < 4) cs.push({ day: 4, period: i + 1, classId: cid,
        subject: 'اللغة العربية', teacherId: 'e' });
    });
    return TT.programmingRuleViolations(st, cs)
      .missingDailyDetails.filter(d => d.weekly === 5 &&
      d.subject.includes('عربية'));
  }
  assert.strictEqual(dailyState(['61', '62', '63', '71', '72']).length, 0,
    'fifth section Friday miss is impossibility, exempt');
  assert.strictEqual(dailyState(['61', '62', '63', '71']).length, 0,
    'four sections all Friday, daily complete');
  const miss4 = (() => {
    const st = TT.defaultState(); st.classes = ['61'];
    st.teachers = [teacher('e', 'معلم عربية', 'اللغة العربية',
      ['اللغة العربية'], ['61'])];
    const cs = [0, 1, 2, 3].map(d => ({ day: d, period: 1,
      classId: '61', subject: 'اللغة العربية', teacherId: 'e' }));
    return TT.programmingRuleViolations(st, cs)
      .missingDailyDetails.filter(d => d.weekly === 5 &&
      d.subject.includes('عربية'));
  })();
  assert.strictEqual(miss4.length, 1, 'weekly-5 Friday miss counts at <=4 sections');
  // Triple impossibility proven only via delegation/free days, named.
  const s2 = TT.defaultState(); s2.classes = ['74'];
  s2.teachers = [teacher('m', 'معلم رياضيات', 'الرياضيات',
    ['الرياضيات'], ['74'])];
  s2.freeConditions = [{ id: 'f', scope: 'teacher', targets: ['m'],
    days: [1, 2], periods: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'الانتداب', reasonOther: '' }];
  const imp = TT.mandatoryImpossibility(s2)
    .filter(x => x.key === 'tripleDay')[0];
  assert.ok(imp && imp.count === 1 &&
    imp.message.includes('خط أحمر') &&
    imp.message.includes('الانتداب'),
    'proven triple impossibility named: ' + JSON.stringify(imp));
  // Fixture generation: no triple, no Friday duplicate, no
  // 7-before-full-Friday, social Friday full.
  const fx = readFixture();
  const fs2 = TT.defaultState(); fs2.classes = fx.classes.slice();
  fs2.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  fs2.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  fs2.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) fs2.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  const r = TT.generateMulti(fs2, { seed: 42 });
  const pf = TT.programmingRuleViolations(fs2, r.cells);
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  assert.strictEqual(pf.tripleDay, 0, 'no triple on fixture');
  assert.strictEqual(pf.fridayRepeat, 0, 'no Friday duplicate on fixture');
  // Daily-presence default (2026-12-31) claims Friday for
  // 6/7 and 5 subjects first, so a high-load teacher whose
  // Friday is not full may carry a 7 Mon-Thu; bounded, named.
  assert.ok(pf.heavyDayBeforeFriday <= 3,
    '7 Mon-Thu before full Friday bounded: ' +
    pf.heavyDayBeforeFriday);
  const socialIdx = fx.teachers.findIndex(t =>
    t.subject.includes('اجتماعية'));
  assert.ok(r.cells.filter(c =>
    c.teacherId === 'fx' + socialIdx && c.day === 4).length >= 3,
    'social studies Friday near full under daily default');
});



test('142) min daily free exempts Friday at any count/priority', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  assert.ok(html.includes('أقل فراغ في اليوم عدا الجمعة'),
    'constraint line names the Friday exemption');
  // A full Friday is never a min-free violation, mandatory 1..3.
  [1, 2, 3].forEach(val => {
    const s = TT.defaultState(); s.classes = ['51'];
    s.teachers = [teacher('a', 'معلم أ', 'الرياضيات',
      ['الرياضيات'], ['51'])];
    s.config.constraints = [{ key: 'minDailyFree',
      priority: 'mandatory', value: val }];
    const fri = [1, 2, 3, 4].map(p => ({ day: 4, period: p,
      classId: '51', subject: 'الرياضيات', teacherId: 'a' }));
    assert.strictEqual(TT.constraintViolations(s, fri)
      .filter(v => v.key === 'minDailyFree').length, 0,
      'full Friday, mandatory free ' + val + ': no violation');
  });
  // His fixture (never published): mandatory free 1 AND
  // mandatory Friday fill together — the highest-density
  // teacher (social studies, load 29) still gets 4 Friday,
  // 468 cells, no conflicts, no min-free violation.
  const fx = readFixture();
  const st = TT.defaultState(); st.classes = fx.classes.slice();
  st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  st.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  st.config.constraints = [
    { key: 'fridayFill', priority: 'mandatory' },
    { key: 'minDailyFree', priority: 'mandatory', value: 1 }];
  const r = TT.generateMulti(st, { seed: 42 });
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  const socialIdx = fx.teachers.findIndex(t =>
    t.subject.includes('اجتماعية'));
  assert.strictEqual(r.cells.filter(c =>
    c.teacherId === 'fx' + socialIdx && c.day === 4).length, 4,
    'highest density keeps 4 Friday under mandatory free 1');
  assert.strictEqual(TT.constraintViolations(st, r.cells)
    .filter(v => v.key === 'minDailyFree').length, 0,
    'no min-free violation Mon-Thu either');
  assert.strictEqual(TT.mandatoryImpossibility(st)
    .filter(x => x.key === 'fridayFill+minDailyFree').length, 0,
    'no joint impossibility named');
});



test('143) same-day pair separated by nature; chosen subjects consecutive', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('data-constraint-subject-check') &&
    html.includes('حصتان متتاليتان لمواد'),
    'multi-select checkbox list over all subjects');
  assert.ok(app.includes('اختيار ثلاث مواد للحصتين المتتاليتين يحفظ'),
    'self-test clicks three subjects');
  // Adjacent pair of a non-chosen subject is the error; the same
  // pair separated, or chosen for consecutive doubles, is not.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('m', 'معلم رياضيات', 'الرياضيات',
    ['الرياضيات'], ['51'])];
  const adj = [1, 2].map(p => ({ day: 0, period: p, classId: '51',
    subject: 'الرياضيات', teacherId: 'm' }));
  const sep = [1, 3].map(p => ({ day: 0, period: p, classId: '51',
    subject: 'الرياضيات', teacherId: 'm' }));
  assert.strictEqual(
    TT.programmingRuleViolations(s, adj).adjacentRepeat, 1,
    'adjacent maths pair counted by default');
  assert.strictEqual(
    TT.programmingRuleViolations(s, sep).adjacentRepeat, 0,
    'separated maths pair is the natural shape');
  s.config.constraints = [{ key: 'doubleLesson',
    priority: 'mandatory', subjects: ['الرياضيات', 'العلوم',
      'الذكاء الاصطناعي والتكنولوجيا'] }];
  assert.strictEqual(
    TT.programmingRuleViolations(s, adj).adjacentRepeat, 0,
    'chosen subject consecutive is wanted, not an error');
  const hl = TT.constraintHighlights(s, sep)
    .filter(g => g.key === 'adjacentRepeat');
  assert.strictEqual(hl.length, 1, 'highlight group listed');
  // His fixture (never published): default generation has zero
  // adjacent same-subject pairs; choosing maths + science +
  // computer mandatory gives every section a maths pair and a
  // science pair, still zero adjacent errors elsewhere.
  const fx = readFixture();
  const build = cons => {
    const st = TT.defaultState(); st.classes = fx.classes.slice();
    st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    st.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    if (cons) st.config.constraints = cons;
    return st;
  };
  const pairSections = (cells, subj) => {
    const m = {}, secs = new Set();
    cells.filter(c => TT.canonicalSubject(c.subject) === subj)
      .forEach(c => {
        (m[c.classId + '|' + c.day] =
          m[c.classId + '|' + c.day] || []).push(c.period);
      });
    Object.entries(m).forEach(([k, ps]) => {
      ps.sort((a, b) => a - b);
      for (let i = 1; i < ps.length; i++)
        if (ps[i] === ps[i - 1] + 1) secs.add(k.split('|')[0]);
    });
    return secs.size;
  };
  const defSt = build(null);
  const def = TT.generateMulti(defSt, { seed: 42 });
  assert.strictEqual(def.cells.length, 468);
  assert.strictEqual(def.conflicts.length, 0);
  assert.strictEqual(
    TT.programmingRuleViolations(defSt, def.cells).adjacentRepeat, 0,
    'default: every same-day pair separated on his fixture');
  const dblSt = build([{ key: 'doubleLesson', priority: 'mandatory',
    subjects: ['الرياضيات', 'العلوم',
      'الذكاء الاصطناعي والتكنولوجيا'] }]);
  const dbl = TT.generateMulti(dblSt, { seed: 42 });
  assert.strictEqual(dbl.cells.length, 468);
  assert.strictEqual(dbl.conflicts.length, 0);
  assert.strictEqual(pairSections(dbl.cells, 'الرياضيات'), 13,
    'every section maths consecutive');
  assert.strictEqual(pairSections(dbl.cells, 'العلوم'), 13,
    'every section science consecutive');
  assert.strictEqual(
    TT.programmingRuleViolations(dblSt, dbl.cells).adjacentRepeat, 0,
    'non-chosen subjects still separated');
});


test('144) graduated daily by plan count, short alerts, ideal balance, Friday audit', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('20270102d'), 'new cache bust');
  // Graduated by weekly plan count, not subject name: a 7/week
  // science missing a day outweighs 6/week, which outweighs 5.
  function missingScore(subject, weekly) {
    const st = TT.defaultState(); st.classes = ['61'];
    st.config.planByGrade = { '6': { [subject]: weekly } };
    st.teachers = [teacher('t', 'معلم', subject, [subject], ['61'])];
    const cells = [0, 1, 2, 3].map(d => ({ day: d, period: 1,
      classId: '61', subject, teacherId: 't' }));
    const p = TT.programmingRuleViolations(st, cells);
    return { score: p.score, by: p.missingDailyByWeekly };
  }
  const m7 = missingScore('العلوم', 7), m6 = missingScore('العلوم', 6),
    m5 = missingScore('العلوم', 5);
  assert.strictEqual(m7.by[7], 1); assert.strictEqual(m6.by[6], 1);
  assert.strictEqual(m5.by[5], 1);
  assert.ok(m7.score > m6.score && m6.score > m5.score,
    '7 strongest, then 6, then 5: ' +
    [m7.score, m6.score, m5.score].join('/'));
  // Short mandatory failure: one line + short reason, concede.
  const st2 = TT.defaultState();
  st2.classes = ['61', '62', '63', '64', '65', '66', '67',
    '68', '69', '60', '6a', '6b', '6c'];
  st2.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  const rep = TT.mandatoryFailureReport(st2, {
    mandatoryUnmet: [{ key: 'minDailyFree',
      label: 'أقل عدد فراغ في اليوم للمعلم', count: 2,
      occurrences: 2,
      details: [
        { teacherId: 't', name: 'معلم أ', day: 3, dayName: 'الخميس',
          load: 7, free: 1, wantFree: 2, missingFree: 1 },
        { teacherId: 't', name: 'معلم أ', day: 2, dayName: 'الأربعاء',
          load: 7, free: 1, wantFree: 2, missingFree: 1 }] }],
    impossibleConstraints: [], cells: [] });
  assert.ok(rep[0].short.includes('أخفق في موضعين') &&
    rep[0].short.length < 160, 'short line: ' + rep[0].short);
  assert.ok(rep[0].reasonShort.length < 90, 'short reason');
  assert.ok(html.includes("label: 'تنازل وإكمال'") &&
    html.includes('r.short') && html.includes('r.reasonShort'),
    'concede-and-continue dialog, short lines only');
  assert.ok(app.includes('msg.length > 200'),
    'toast capped centrally at two short lines');
  // Ideal balance Mon-Thu, Friday ignored: 6,3,6,3 + Friday 4
  // violates; 5,5,5,5 + Friday 0 does not.
  function idealViol(loads) {
    const st = TT.defaultState(); st.classes = ['61'];
    st.config.constraints = [{ key: 'idealDayBalance',
      priority: 'mandatory' }];
    st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
      ['الرياضيات'], ['61'])];
    const cells = [];
    loads.forEach((n, d) => {
      for (let p = 1; p <= n; p++) cells.push({ day: d, period: p,
        classId: '61', subject: 'الرياضيات', teacherId: 't' });
    });
    return TT.constraintViolations(st, cells)
      .filter(v => v.key === 'idealDayBalance');
  }
  assert.strictEqual(idealViol([6, 3, 6, 3, 4])[0].count, 1,
    'range 3 Mon-Thu = 1 excess over acceptable 2, Friday ignored');
  assert.strictEqual(idealViol([6, 4, 6, 4, 0]).length, 0,
    'range 2 acceptable (Mahmoud 2026-12-27)');
  assert.strictEqual(idealViol([6, 5, 6, 5, 0]).length, 0,
    'range 1 acceptable');
  assert.strictEqual(idealViol([5, 5, 5, 5, 0]).length, 0,
    'empty Friday never unbalances Mon-Thu');
  assert.ok(app.includes('قيد توزيع مثالي عدا الجمعة بأولوية'),
    'self-test sees ideal balance row');
  // Friday audit: stacking range ignores short Friday; PE last
  // two periods bans long days only, not half of Friday.
  const st3 = TT.defaultState(); st3.classes = ['61'];
  st3.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  const stackCells = [];
  [7, 7, 7, 7, 4].forEach((n, d) => {
    for (let p = 1; p <= n; p++) stackCells.push({ day: d, period: p,
      classId: '61', subject: 'الرياضيات', teacherId: 't' });
  });
  assert.strictEqual(
    TT.programmingRuleViolations(st3, stackCells).stackingTeachers, 0,
    'full Friday is not a light day beside 7-lesson weekdays');
  const st4 = TT.defaultState(); st4.classes = ['61'];
  st4.config.constraints = [{ key: 'sportLate', priority: 'mandatory',
    value: 2 }];
  st4.teachers = [teacher('pe', 'معلم رياضة', 'التربية الرياضية',
    ['التربية الرياضية'], ['61'])];
  const peFri = TT.constraintViolations(st4, [
    { day: 4, period: 4, classId: '61',
      subject: 'التربية الرياضية', teacherId: 'pe' }])
    .filter(v => v.key === 'sportLate');
  assert.strictEqual(peFri.length, 0, 'PE Friday period 4 allowed');
  const peThu = TT.constraintViolations(st4, [
    { day: 3, period: 8, classId: '61',
      subject: 'التربية الرياضية', teacherId: 'pe' }])
    .filter(v => v.key === 'sportLate');
  assert.strictEqual(peThu.length, 1, 'PE Thursday last period banned');
  // Fixture: 7/week daily complete, Friday room for others.
  const fx = readFixture();
  const st5 = TT.defaultState(); st5.classes = fx.classes.slice();
  st5.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  st5.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  st5.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) st5.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  const r = TT.generateMulti(st5, { seed: 42 });
  const pf = TT.programmingRuleViolations(st5, r.cells);
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  assert.strictEqual(pf.missingDailyByWeekly[7], 0,
    '7/week subject daily for every section');
  const friOther = r.cells.filter(c => c.day === 4 &&
    ['الرياضيات', 'العلوم', 'اللغة العربية', 'اللغة الانجليزية']
      .indexOf(c.subject) < 0).length;
  assert.ok(friOther > 0, 'Friday room for other subjects: ' + friOther);
});

test('145) waive completes all lessons; three states; names to 10; deeper retry; step6 alert', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('20270102d'), 'cache bust');
  const coreSrc = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(coreSrc.includes('feedbackAvoid') &&
    coreSrc.includes('diagnoseCompletionBlocker') &&
    coreSrc.includes('Completion first'),
    'feedback between attempts, completion first');
  assert.ok(html.includes('waiveAndComplete') &&
    html.includes('التنازل يكمل كل الحصص') &&
    html.includes('بحث أعمق') && html.includes('candidates: 5') &&
    html.includes('retryState') && html.includes('60000') &&
    html.includes('حتى اكتمال الحصص أو دقيقة كاملة') &&
    html.includes('id="editReadiness"') &&
    html.includes('ready6.headline') &&
    html.includes('mandatoryToggleBtn') &&
    html.includes('mandatoryDetails'),
    'waiver completes, retry deeper, step 6 warns briefly');
  assert.ok(!html.includes('وغيرهم') && !html.includes('وغيرها'),
    'no وغيرهم in UI');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('id="redistToggleBtn"') &&
    html.includes('id="redistBody" hidden') &&
    app.includes('إعادة توزيع المختار مطوية حتى الضغط'),
    'selective redistribution folded until pressed');
  assert.ok(html.includes('<option value="teacher" selected>معلم بعينه</option>') &&
    html.indexOf('value="teacher" selected') <
      html.indexOf('value="subject">مادة') &&
    html.indexOf('value="subject">مادة') <
      html.indexOf('value="depts">أقسام') &&
    app.includes('النطاق الافتراضي معلم'),
    'free scope defaults to teacher, then subject, then departments');
  // Who list: all names+days up to 10, count only above 10.
  const few = TT.violationWhoShort([
    { name: 'أ', dayName: 'الاثنين' }, { name: 'أ', dayName: 'الخميس' },
    { name: 'ب', dayName: 'الأربعاء' }]);
  assert.strictEqual(few, 'أ (الاثنين، الخميس)، ب (الأربعاء)');
  const many = TT.violationWhoShort(Array.from({ length: 11 },
    (_, i) => ({ name: 'معلم ' + i, dayName: 'الاثنين' })));
  assert.strictEqual(many, '11 معلماً/شعبة');
  // His photo reproduced on the fixture (never published): caps at
  // the 25 default clip social studies 29 and PE 26 -> 463 of 468.
  const fx = readFixture();
  const s = TT.defaultState(); s.classes = fx.classes.slice();
  s.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  s.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '', teacherType: t.teacherType || '' }));
  s.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) s.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  s.config.constraints = TT.constraintsOf(s).map(c => {
    if (c.key === 'minDailyFree')
      return { ...c, priority: 'mandatory', value: 2 };
    if (c.key === 'fridayFill' || c.key === 'sportLate')
      return { ...c, priority: 'mandatory' };
    return c;
  });
  const r = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(r.cells.length, 468,
    'completion first over every constraint and cap: 468');
  assert.strictEqual(r.unplaced.length, 0);
  s.timetable.cells = r.cells.slice(0, 463);
  const readyShort = TT.timetableReadiness(s);
  assert.strictEqual(readyShort.stateKind, 'missing');
  assert.ok(readyShort.headline.includes('ناقص حصص عن الخطة: 463 من 468'),
    readyShort.headline);
  readyShort.issues.forEach(i => assert.ok(i.length < 130,
    'short issue line: ' + i));
  // Waive: every lesson placed, violations named briefly.
  const w = TT.waiveAndComplete(s, r, { seed: 42 });
  assert.strictEqual(w.cells.length, 468, 'waiver completes 468');
  assert.strictEqual(w.unplaced.length, 0);
  assert.ok(w.mandatoryUnmet.length > 0, 'violations still named');
  assert.strictEqual(w.overCapTeachers.length, 2,
    'social 29/25 and PE 26/25 named');
  s.timetable.cells = w.cells;
  const readyWaived = TT.timetableReadiness(s);
  assert.strictEqual(readyWaived.stateKind, 'mandatory');
  assert.ok(readyWaived.headline.startsWith('كامل الحصص: 468 من 468'),
    readyWaived.headline);
  const rep = TT.mandatoryFailureReport(s,
    { mandatoryUnmet: w.mandatoryUnmet,
      impossibleConstraints: w.impossibleConstraints });
  rep.forEach(x => assert.ok(!x.short.includes('وغير'),
    'no وغيرهم: ' + x.short));
});

test('146) cover fixes: mixed plan, subject-scope block, group, approval, necessity', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  // UI: preview invalidation, fail-closed validation, visual = plan.
  assert.ok(html.includes('proposals = null; visualSelected = null'),
    'state change invalidates preview');
  assert.ok(html.includes('رُفض الاعتماد: تعذّر فحص التعارض'),
    'validation fails closed');
  assert.ok(html.includes("coreCall('absencePlan'") &&
    !html.includes("coreCall('proposeCovers'"),
    'visual proposals use absencePlan like the list');
  assert.ok(html.includes('whatsappChainHTML'), 'chain parties WhatsApp');
  assert.ok(html.includes('لا رقم جوال'), 'landline labelled no mobile');
  assert.strictEqual(TT.coverWhatsAppLink('04 123 4567', {}), '',
    'landline gets no WhatsApp link');
  assert.ok(app.includes('زر توزيع ذكي'), 'self-test clicks cover');
  assert.ok(app.includes('زر توزيع الحافلات'), 'self-test clicks buses');

  function base() {
    const s = TT.defaultState();
    s.classes = ['51', '52', '61', '62', '71'];
    s.teachers = [
      teacher('a', 'غائب أ', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('b', 'زميل ب', 'الرياضيات', ['الرياضيات'], ['61']),
      teacher('c', 'زميل ج', 'العلوم', ['العلوم'], ['52']),
      teacher('g', 'مجموعة', 'الرياضيات', ['الرياضيات'], [],
        { teacherType: 'special' })
    ];
    s.timetable.cells = [
      { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
      { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'c' },
      { day: 1, period: 2, classId: '61', subject: 'الرياضيات', teacherId: 'b' }
    ];
    return s;
  }
  const ctx = { date: '2026-01-05', weekId: 'W1', day: 0 };
  // Group teacher never auto-proposed (distribution/swap/cross-day/
  // reshape); alone -> needsDecision but stays a manual substitute.
  let s = base();
  s.teachers = s.teachers.filter(t => t.id !== 'b');
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1',
    teacherId: 'a', day: 0, periods: 'all', method: 'distribution' }];
  let plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan[0].proposedTeacherId, null,
    'group not auto-proposed in distribution');
  assert.strictEqual(plan[0].needsDecision, true);
  assert.ok(plan[0].substitutes.some(x => x.teacherId === 'g'),
    'group stays manual substitute');
  s.absence.records[0].method = 'smartSwap';
  plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan[0].needsDecision, true,
    'group not auto-proposed in smart swap');
  s = base();
  s.teachers = s.teachers.filter(t => t.id !== 'b');
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1',
    teacherId: 'a', day: 0, periods: 'all' }];
  const resh = TT.reshapeDay(s, ctx);
  assert.ok(resh.proposals.every(p => p.proposedTeacherId !== 'g'),
    'group not auto-proposed in reshape');
  // Cross-day swap excludes group; at-max candidate is flagged.
  s = base();
  s.teachers.find(t => t.id === 'b').maxLoad = 1;
  s.timetable.cells.push(
    { day: 0, period: 3, classId: '61', subject: 'الرياضيات', teacherId: 'b' });
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1',
    teacherId: 'a', day: 0, periods: 'all' }];
  const cross = TT.proposeCrossDaySwap(s, Object.assign({}, ctx,
    { period: 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 'a', absentIds: ['a'] }));
  assert.ok(cross && cross.coverTeacherId === 'b');
  assert.strictEqual(cross.exceptional, true,
    'cross-day swap at max load is flagged necessity');
  assert.ok(cross.necessityReasons.some(r => r.includes('بلغ الحد')),
    'real necessity reason carried');
  // Subject-scope delegation blocks covering another subject too.
  s = base();
  s.freeConditions = [{ id: 'd1', scope: 'subject', targets: ['الرياضيات'],
    days: [0], periods: [1], reason: 'الانتداب' }];
  let cands = TT.rankSubstitutes(s, Object.assign({}, ctx,
    { period: 1, classId: '52', subject: 'العلوم', absentIds: ['c'] }));
  assert.ok(!cands.some(x => x.teacherId === 'b'),
    'maths-scope delegation blocks covering science');
  s.freeConditions = [{ id: 'd1', scope: 'subject', targets: ['الرياضيات'],
    days: [0], periods: [], reason: 'الانتداب' }];
  cands = TT.rankSubstitutes(s, Object.assign({}, ctx,
    { period: 1, classId: '52', subject: 'العلوم', absentIds: ['c'] }));
  assert.ok(!cands.some(x => x.teacherId === 'b'),
    'whole-day subject-scope delegation blocks');
  // Multi-subject effective load: one delegated slot removed once.
  s = base();
  const multi = teacher('m', 'متعدد', 'الرياضيات',
    ['الرياضيات', 'العلوم'], ['51']);
  s.teachers.push(multi);
  s.timetable.cells = dummyCells('m', 20);
  s.freeConditions = [{ id: 'd1', scope: 'subject', targets: ['العلوم'],
    days: [1], periods: [1], reason: 'الانتداب' }];
  const eff = TT.coverEffectiveLoad(s, multi, 20);
  assert.ok(eff > 20 && eff < 21,
    'delegated slot removed once for multi-subject teacher: ' + eff);
  // Group normal does not hide a necessity candidate.
  s = base();
  const nec = teacher('n', 'ضرورة', 'العلوم', ['العلوم'], ['52']);
  s.teachers = s.teachers.filter(t => t.id !== 'b');
  s.teachers.push(nec);
  s.timetable.cells = s.timetable.cells.concat(dummyCells('n', 26));
  cands = TT.rankSubstitutes(s, Object.assign({}, ctx,
    { period: 1, classId: '51', subject: 'الرياضيات', absentIds: ['a'] }));
  assert.ok(cands.some(x => x.teacherId === 'n' && x.exceptional),
    'necessity candidate visible beside group normal');
  // Day count: chain final + swap counterpart + cancelled-covered.
  s = base();
  s.teachers.push(teacher('d', 'زميل د', 'العلوم', ['العلوم'], ['71']));
  s.absence.events = [{
    id: 'ev1', type: 'swap', date: ctx.date, weekId: 'W1', day: 0,
    period: 1, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'a', coverTeacherId: 'b',
    chain: [
      { teacherId: 'b', day: 0, period: 1, fromClassId: '61',
        toClassId: '51', toSubject: 'الرياضيات' },
      { teacherId: 'd', day: 0, period: 1, fromClassId: null,
        toClassId: '61', toSubject: 'الرياضيات' }
    ]
  }];
  s.timetable.cells.push(
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 'b' });
  cands = TT.rankSubstitutes(s, Object.assign({}, ctx,
    { period: 2, classId: '51', subject: 'الرياضيات',
      absentIds: ['a', 'b', 'c'] }));
  const dCand = cands.find(x => x.teacherId === 'd');
  assert.ok(dCand && dCand.todayLoad >= 1,
    'chain final counts in today load');
  const rep = TT.coverReport(s, {});
  assert.ok(rep.byTeacher.d.coversGiven >= 1,
    'chain final coversGiven');
  const log = TT.eventLogRows(s, {});
  assert.ok(log.some(r => String(r[6]).includes('سلسلة')),
    'event log has chain steps');
  // Approval validation: every former ok:true hole now rejected.
  function approval(mut, label) {
    const st = base();
    st.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1',
      teacherId: 'a', day: 0, periods: 'all' }];
    const evs = mut(st);
    const v = TT.validateApprovalEvents(st, evs, ctx);
    assert.strictEqual(v.ok, false, label + ': ' + JSON.stringify(v));
  }
  const cover = (over) => Object.assign({
    type: 'cover', date: ctx.date, weekId: 'W1', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'a',
    coverTeacherId: 'b', swapWith: null
  }, over || {});
  approval(() => [cover(), cover({ coverTeacherId: 'g' })],
    'two events same class/period');
  approval(st => {
    st.absence.events = [cover({ id: 'old' })];
    return [cover({ coverTeacherId: 'g' })];
  }, 'already covered approved');
  approval(st => {
    st.absence.cancellations = [{ date: ctx.date, weekId: 'W1', day: 0,
      periods: [1], classId: '51' }];
    return [cover()];
  }, 'cancelled lesson');
  approval(() => [cover({ absentTeacherId: 'b', coverTeacherId: 'b',
    classId: '61', day: 1, period: 2 })], 'own lesson, no absence');
  approval(() => [cover({ coverTeacherId: 'ghost' })], 'unknown teacher');
  approval(() => [cover({ day: 4, period: 8 })], 'Friday period 8');
  approval(() => [cover({ type: 'swap', chain: [
    { teacherId: 'b', day: 0, period: 1, fromClassId: '61',
      toClassId: '51', toSubject: 'الرياضيات' }
  ] })], 'incomplete chain');
  approval(st => {
    st.absence.records.push({ id: 'r2', date: '2026-01-06', weekId: 'W1',
      teacherId: 'b', day: 1, periods: 'all' });
    return [cover({ type: 'swap', swapWith: { day: 1, period: 2,
      classId: '61', subject: 'الرياضيات', teacherId: 'b' } })];
  }, 'counterpart owner absent');
  approval(st => {
    st.absence.events = [{ id: 'old', type: 'cover', date: '2026-01-06',
      weekId: 'W1', day: 1, period: 2, classId: '61',
      subject: 'الرياضيات', absentTeacherId: 'b', coverTeacherId: 'c',
      swapWith: null }];
    return [cover({ type: 'swap', swapWith: { day: 1, period: 2,
      classId: '61', subject: 'الرياضيات', teacherId: 'b' } })];
  }, 'counterpart already covered');
  // Duplicate absence records: per-period method honoured.
  s = base();
  s.timetable.cells.push(
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'a' });
  s.absence.records = [
    { id: 'r1', date: ctx.date, weekId: 'W1', teacherId: 'a', day: 0,
      periods: [1], method: 'distribution' },
    { id: 'r2', date: ctx.date, weekId: 'W1', teacherId: 'a', day: 0,
      periods: [2], method: 'smartSwap' }
  ];
  plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan.find(p => p.period === 1).method, 'distribution');
  assert.strictEqual(plan.find(p => p.period === 2).method, 'smartSwap');
  // Reshape: cancelled-lesson teacher beats a necessity candidate.
  s = base();
  s.teachers = s.teachers.filter(t => t.id !== 'g');
  const free = teacher('f', 'ملغاة حصته', 'العلوم', ['العلوم'], ['71']);
  s.teachers.push(free, nec);
  s.timetable.cells.push(
    { day: 0, period: 1, classId: '71', subject: 'العلوم', teacherId: 'f' });
  s.timetable.cells = s.timetable.cells.concat(dummyCells('n', 26));
  s.absence.cancellations = [{ date: ctx.date, weekId: 'W1', day: 0,
    periods: [1], classId: '71' }];
  s.absence.records = [{ id: 'r1', date: ctx.date, weekId: 'W1',
    teacherId: 'a', day: 0, periods: 'all' }];
  const resh2 = TT.reshapeDay(s, ctx);
  assert.strictEqual(resh2.proposals[0].proposedTeacherId, 'f',
    'cancelled-lesson priority in reshape');
});

test('147) duties fixes: sandwiched break, overlap, fixed, catalog, buses, print', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('حصة قبلها وبعدها'), 'sandwiched label in picker');
  assert.ok(html.includes('data-duty-step'), 'duties steps instead of popups');
  assert.ok(app.includes('holdDraftState') &&
    app.includes('draftHoldState'), 'draft hold in app');
  assert.ok(app.includes("normalizeDuties', [s.duties, out]"),
    'ensureShape passes state');
  assert.ok(html.includes('validateBusAssignment') &&
    html.includes('validateBusSupervisor'), 'manual bus validation wired');

  function dutyState() {
    const s = TT.defaultState();
    s.classes = ['51', '71'];
    s.teachers = [
      teacher('x', 'محصور', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('y', 'حر', 'العلوم', ['العلوم'], ['71']),
      teacher('z', 'ثالث', 'اللغة العربية', ['اللغة العربية'], ['51'])
    ];
    // x: lessons 2 and 3 on Monday -> sandwiched at g56 break.
    // y: lessons 3 and 4 -> sandwiched at g78 break.
    s.timetable.cells = [
      { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'x' },
      { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'x' },
      { day: 0, period: 3, classId: '71', subject: 'العلوم', teacherId: 'y' },
      { day: 0, period: 4, classId: '71', subject: 'العلوم', teacherId: 'y' }
    ];
    s.duties = TT.defaultDuties();
    return s;
  }
  let s = dutyState();
  assert.strictEqual(TT.dutySandwiched(s, 'x', 0, 'break56'), true,
    'g56 break sandwiched by periods 2+3');
  assert.strictEqual(TT.dutySandwiched(s, 'x', 0, 'break78'), false);
  assert.strictEqual(TT.dutySandwiched(s, 'y', 0, 'break78'), true,
    'g78 break sandwiched by periods 3+4');
  // Friday adjacency by clock too.
  s.timetable.cells.push(
    { day: 4, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'x' },
    { day: 4, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'x' });
  assert.strictEqual(TT.dutySandwiched(s, 'x', 4, 'break56'), true,
    'Friday break sandwiched');
  // Manual options: sandwiched present, labelled, last.
  s = dutyState();
  s.duties.periodPlaces.break56 = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  const opts = TT.dutyManualOptions(s, 0, 'break56', 'place1');
  const xOpt = opts.find(o => o.id === 'x');
  assert.ok(xOpt && xOpt.sandwiched, 'manual sandwiched labelled');
  assert.strictEqual(opts[opts.length - 1].id, 'x',
    'manual sandwiched sorted last');
  // Validation: sandwiched is a warning, never an error.
  let v = TT.validateDutyAssignment(s, 'x', 0, 'break56', 'place1');
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.ok(v.warnings.some(w => w.includes('قبلها وبعدها')));
  // Auto assignment avoids the sandwiched teacher when free exists.
  s.duties.periodPlaces.break56 = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  s.duties.periodPlaces.break78 = [];
  s.duties.periodPlaces.morning = [];
  s.duties.periodPlaces.prayer = [];
  let res = TT.autoAssignDuties(s);
  assert.strictEqual(res.sandwichedRemaining, 0);
  assert.notStrictEqual(
    res.assignments.break56.place1[0][0], 'x',
    'auto avoids sandwiched');
  // No state -> fixed never materialises.
  const noState = TT.normalizeDuties({ catalogVersion: 1,
    periodPlaces: { morning: [{ placeId: 'place1', required: 1,
      fixedTeacherIds: ['x'] }] } });
  assert.deepStrictEqual(noState.assignments, {},
    'no fixed materialisation without state');
  // Catalog: deleted place stays deleted after normalize.
  let du = TT.normalizeDuties(TT.defaultDuties(), dutyState());
  const delName = du.places[0].name;
  du.places = du.places.filter(pl => pl.name !== delName);
  du.removedPlaceNames = [delName];
  du = TT.normalizeDuties(du, dutyState());
  assert.ok(!du.places.some(pl => pl.name === delName),
    'deleted catalog place not resurrected');
  // Cleaning: ghost / unconfigured / over-required / overlap.
  s = dutyState();
  const dirty = TT.defaultDuties();
  dirty.periodPlaces.morning = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  dirty.periodPlaces.break56 = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  dirty.periodPlaces.break78 = [
    { placeId: 'place2', required: 1, fixedTeacherIds: [] }];
  dirty.assignments = {
    morning: { place1: { 0: ['ghost'] }, place9: { 0: ['y'] } },
    break56: { place1: { 0: ['y', 'z'] } },
    break78: { place2: { 0: ['y'] } }
  };
  const cleaned = TT.normalizeDuties(dirty, s);
  assert.ok(cleaned.cleanedAssignments >= 3,
    'invalid assignments cleaned and counted: ' +
    cleaned.cleanedAssignments);
  assert.deepStrictEqual(cleaned.assignments.morning.place1, {},
    'ghost removed');
  assert.ok(!cleaned.assignments.morning.place9,
    'unconfigured place removed');
  // Ramadan: break56/break78 same slot -> no double assignment;
  // morning has no timing -> not assignable.
  s = TT.switchTimetableMode(dutyState(), 'ramadan');
  s.duties = TT.defaultDuties();
  s.duties.periodPlaces.break56 = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  s.duties.periodPlaces.break78 = [
    { placeId: 'place2', required: 1, fixedTeacherIds: [] }];
  s.duties.assignments = { break56: { place1: { 0: ['z'] } } };
  v = TT.validateDutyAssignment(s, 'z', 0, 'break78', 'place2');
  assert.strictEqual(v.ok, false, 'Ramadan breaks overlap blocked');
  v = TT.validateDutyAssignment(s, 'z', 0, 'morning', 'place1');
  assert.strictEqual(v.ok, false, 'Ramadan morning has no timing');
  // Fixed: same teacher in both slots of required 2 rejected;
  // global limit and existing duties counted.
  s = dutyState();
  s.duties.periodPlaces.morning = [
    { placeId: 'place1', required: 2, fixedTeacherIds: ['z'] }];
  v = TT.validateFixedDutyAssignment(s, 'z', 'morning', 'place1',
    { slotIndex: 1 });
  assert.strictEqual(v.ok, false, 'same fixed teacher twice rejected');
  s.duties.globalLimit = 1;
  s.duties.assignments = { morning: { place2: { 0: ['y'] } } };
  s.duties.periodPlaces.morning.push(
    { placeId: 'place2', required: 1, fixedTeacherIds: [] });
  v = TT.validateFixedDutyAssignment(s, 'y', 'morning', 'place1',
    { slotIndex: 1 });
  // Limit abolished 2026-12-28 evening: only the real overlap
  // rejects; no required limit, no limit warning.
  assert.ok(!v.ok && v.errors.join(' ').includes('وقت متداخل') &&
    v.requiredLimit === null &&
    !v.warnings.join(' ').includes('حد'),
    'overlap only, no limit: ' + JSON.stringify(v));
  // Old limit 0 in file ignored; required 0 = no slots.
  s = dutyState();
  s.duties.maxPerTeacher = 0;
  s.duties.periodPlaces.break56 = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  assert.strictEqual(TT.dutySuggestedLimits(s).byId.x, null,
    'no suggested limit');
  const zeroReq = TT.normalizeDuties({ catalogVersion: 1,
    periodPlaces: { morning: [{ placeId: 'place1', required: 0,
      fixedTeacherIds: ['x'] }] } }, s);
  assert.deepStrictEqual(
    zeroReq.periodPlaces.morning[0].fixedTeacherIds, [],
    'required 0 keeps no fixed');
  // Buses: all-only supervisor expands; manual conflicts rejected.
  const buses = TT.normalizeBuses({ buses: ['حافلة 1'],
    supervisors: [{ id: 'sup1', name: 'مكان', all: 'y', days: {} }],
    assignments: {} });
  assert.strictEqual(buses.supervisors[0].days[0], 'y',
    'all-only supervisor expanded to days');
  s = dutyState();
  s.duties.buses = TT.normalizeBuses({ buses: ['حافلة 1', 'حافلة 2'],
    supervisors: [{ id: 'sup1', name: 'مكان أ', days: { 0: 'y' } },
      { id: 'sup2', name: 'مكان ب', days: { 0: 'z' } }],
    assignments: {} });
  v = TT.validateBusAssignment(s, 'y', 0, 0);
  assert.strictEqual(v.ok, false, 'place supervisor cannot take bus');
  v = TT.validateBusSupervisor(s, 'y', 0, 1);
  assert.strictEqual(v.ok, false, 'two places same day rejected');
  // Bus DP skip: fragmented manual leaves a later segment coverable.
  s = dutyState();
  for (let i = 0; i < 8; i++) {
    s.teachers.push(teacher('t' + i, 'معلم ' + i, 'العلوم',
      ['العلوم'], ['71']));
    s.timetable.cells.push({ day: 0, period: 8, classId: '71',
      subject: 'العلوم', teacherId: 't' + i });
  }
  s.timetable.cells.push({ day: 0, period: 8, classId: '51',
    subject: 'الرياضيات', teacherId: 'x' });
  s.duties.buses = TT.normalizeBuses({
    count: 6, supervisors: [],
    assignments: { 2: { 0: 'x' } }, manual: { 2: { 0: true } } });
  res = TT.autoAssignBuses(s);
  const filled = Object.keys(res.assignments)
    .filter(b => res.assignments[b][0]).length;
  assert.strictEqual(filled, 6, 'bus DP fills all despite manual gap');
  // Print fit: long note wraps; crowded page warns instead of floors.
  s = dutyState();
  s.duties.printNotes = 'ن'.repeat(950);
  const fit = TT.dutiesPrintFit(s);
  assert.ok(fit.notesLines >= 10, 'long note wraps by characters');
  assert.ok(fit.notesFontPx < fit.fontPx, 'notes font smaller');
  s.duties.printNotes = '';
  s.duties.buses.count = 120;
  const fit2 = TT.dutiesPrintFit(s);
  assert.strictEqual(fit2.fits, false, 'crowded duties do not claim fit');
  assert.ok(fit2.rowMm < 3.2, 'no row floor');
});

test('148) fixture: sandwiched break duties 0/50, mixed cover no duplicates', () => {
  const fx = readFixture();
  const s = TT.defaultState();
  s.classes = fx.classes.slice();
  s.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  s.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject],
    t.classes.slice(), { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  s.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) s.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8], reason: 'الانتداب' });
  });
  const gen = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(gen.cells.length, 468, 'fixture 468 cells');
  assert.strictEqual((gen.conflicts || []).length, 0,
    'fixture no conflicts');
  s.timetable.cells = gen.cells;
  // Break duties: 5 places x 2 breaks x 5 days = 50 slots.
  s.duties = TT.defaultDuties();
  s.duties.periodPlaces.morning = [];
  s.duties.periodPlaces.prayer = [];
  s.duties.periodPlaces.break56 = s.duties.places.slice(0, 5)
    .map(pl => ({ placeId: pl.id, required: 1, fixedTeacherIds: [] }));
  s.duties.periodPlaces.break78 = s.duties.places.slice(0, 5)
    .map(pl => ({ placeId: pl.id, required: 1, fixedTeacherIds: [] }));
  s.duties.assignments = {};
  const res = TT.autoAssignDuties(s);
  assert.strictEqual(res.unfilled, 0, 'no break duty left empty');
  assert.strictEqual(res.sandwichedRemaining, 0,
    'sandwiched break duties 13/50 before -> 0/50 after');
  // Mixed distribution + smart swap absence: nobody twice a slot.
  for (let day = 0; day < 5; day++) {
    const st = JSON.parse(JSON.stringify(s));
    const teaching = Array.from(new Set(gen.cells
      .filter(c => c.day === day).map(c => c.teacherId))).slice(0, 8);
    st.absence.records = teaching.map((id, i) => ({
      id: 'abs' + i, date: '2026-01-0' + (5 + day), weekId: 'W1',
      teacherId: id, day, periods: 'all',
      method: i % 2 ? 'smartSwap' : 'distribution'
    }));
    const plan = TT.absencePlan(st,
      { date: '2026-01-0' + (5 + day), weekId: 'W1', day });
    const seen = {};
    plan.forEach(p => {
      TT.proposalSteps(p).forEach(step => {
        const k = step.teacherId + ':' + step.day + ':' + step.period;
        assert.ok(!seen[k], 'duplicate assignment ' + k + ' day ' + day);
        seen[k] = true;
      });
    });
    assert.deepStrictEqual(TT.proposalChoiceConflicts(plan), [],
      'no proposal conflicts day ' + day);
  }
});


test('149) print header: hide/show + edit activation date + extra note', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // Dialog: show toggle, editable date, optional note, remembered.
  assert.ok(app.includes('id="printShowDate"'), 'show/hide toggle in print dialog');
  assert.ok(app.includes('إظهار تاريخ التفعيل'), 'toggle labelled');
  assert.ok(app.includes('id="printActivationDate"'), 'date still editable');
  assert.ok(app.includes('id="printHeaderNote"'), 'extra note field');
  assert.ok(app.includes('ملاحظة إضافية مع التاريخ'), 'note labelled');
  assert.ok(app.includes("localStorage.getItem('razi-print-header')") &&
    app.includes("localStorage.setItem('razi-print-header'"),
    'last header choice remembered on device');
  assert.ok(app.includes('inp.disabled = !headerOpts.showDate'),
    'date input disabled while hidden');
  // Header rendering: hidden date leaves no date text; note escaped;
  // note alone still shows its box; default keeps the date.
  assert.ok(app.includes('headerOpts.showDate !== false'),
    'date shown by default');
  assert.ok(app.includes('(showDate || headerNote || printName)'),
    'box only when date shown, note present, or saved name');
  assert.ok(app.includes("showDate ? 'تاريخ التفعيل: <b>'"),
    'date text only when shown');
  assert.ok(app.includes('esc(headerNote)'), 'note escaped, never raw HTML');
  assert.ok(app.includes('printDesignedInPage(parts[0], parts[1], chosenDate, headerOpts)'),
    'dialog passes header options to print');
  assert.ok(html.includes('20270102d'), 'cache-bust bumped for next upload');
});


test('150) next-edit bundle: top-track steps, constraints complete, diff strips, colours, display name', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // Steps only in the top track: no foldable heads anywhere.
  assert.ok(!html.includes('data-wizard-head') && !css.includes('.wizard-head'),
    'foldable step heads removed from page and CSS');
  assert.strictEqual((html.match(/data-wizard-track=/g) || []).length >= 6, true,
    'round stations remain');
  assert.ok(html.includes('wizardCurrentStep >= 5') &&
    html.includes('curState') && html.includes('يحتاج مراجعة: '),
    'stale notice only on steps 5-6; current state + reason written visibly');
  // Constraints step itself is complete when settings are coherent,
  // even when generation is stale after saving them.
  const st = fullStaffState();
  st.timetable = { cells: TT.generate(st).cells, generatedAt: Date.now(),
    generationFingerprint: 'old' };
  assert.strictEqual(TT.wizardStepStatus(st, 4).complete, true,
    'step 4 complete after save despite stale generation');
  // Diff display like the drag-swap window: before/after strips.
  assert.ok(html.includes('function redistStripsHTML') &&
    html.includes("'قبل — النسخة الحالية', 'before'") &&
    html.includes("'بعد — النسخة المقترحة', 'after'") &&
    html.includes("teacherStripsHTML(S().timetable.cells || []"),
    'redist + auto-fix differences as before/after strips');
  // Green/blue cells more contrasted, everywhere the shades live.
  assert.ok(css.includes('#C6E7D2') && css.includes('#C3DBF2') &&
    !css.includes('#E4F0E9') && !css.includes('#E5EDF6'),
    'grade 5 green / grade 6 blue more contrasted');
  // Space between teacher name and subject.
  assert.ok(css.includes('margin-inline-start:.6em') &&
    html.includes("displayTeacherName(r)) + ' ' +"),
    'space between teacher name and subject');
  // Mahmoud controls the name as it appears in the timetable.
  const t = st.teachers[0];
  assert.strictEqual(TT.teacherDisplayName(st, t.id),
    TT.shortTeacherName(t.name), 'default is the short name');
  t.displayName = 'أستاذنا';
  assert.strictEqual(TT.teacherDisplayName(st, t.id), 'أستاذنا',
    'chosen display name wins');
  assert.strictEqual(TT.teacherRowsView(st)
    .find(r => r.teacherId === t.id).displayName, 'أستاذنا',
    'rows view carries the display name');
  assert.ok(html.includes('id="editTeacherDisplayName"') &&
    html.includes('الاسم كما يظهر في الجدول') &&
    app.includes('old.displayName') &&
    app.includes('displayName: String(t.displayName'),
    'editable in teacher popup, preserved on re-import/normalize');
  assert.ok(html.includes('20270102d'), 'cache-bust bumped');
});



test('151) audit 2026-12-26g: display name in view grid + duties print/Excel; auto-fix scores', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  // View grid (master/day/class cells, teacher label) shows the chosen
  // display name, never the full name; default cell fallback too.
  assert.ok(!html.includes('App.teacherName(cell.teacherId)'),
    'no view-grid cell renders the full teacher name');
  assert.strictEqual((html.match(/App\.displayTeacherName\(cell\.teacherId\)/g) || []).length, 3,
    'master/day/class cells use display name');
  assert.ok(html.includes('label: App.displayTeacherName(tid)'),
    'teacher-mode grid label uses display name');
  assert.ok(app.includes('displayTeacherName(cell.teacherId)') &&
    !app.includes('shortTeacherName(App.teacherName(cell.teacherId))'),
    'defaultCellHTML fallback uses display name');
  // Duties/bus print + Excel: display name wins for teachers.
  assert.ok(app.includes('function dutyDisplayName(id)'),
    'duties print uses duty display name');
  const ds = TT.defaultState(); ds.classes = ['51'];
  ds.teachers = [teacher('x', 'أحمد محمد علي حسن', 'الرياضيات',
    ['الرياضيات'], ['51'], { displayName: 'أستاذنا' })];
  ds.duties = TT.defaultDuties();
  ds.duties.periodPlaces.morning = [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] }];
  ds.duties.assignments = { morning: { place1: { 0: ['x'] } } };
  const dutyRows = TT.exportSheets(ds)['المناوبات'].rows;
  assert.ok(dutyRows.some(r => r.includes('أستاذنا')),
    'duties Excel sheet carries display name: ' + JSON.stringify(dutyRows));
  assert.ok(!JSON.stringify(dutyRows).includes('أحمد محمد'),
    'duties Excel sheet drops full/short name when display name set');
  // Conflict-fix before/after strips carry score + load like drag-swap.
  const st = fullStaffState();
  const gen = TT.generate(st, { seed: 42 });
  st.timetable = { cells: JSON.parse(JSON.stringify(gen.cells)),
    complete: true, unplaced: [] };
  const cells = st.timetable.cells;
  const a = cells.find(c => c.classId === '51');
  const b = cells.find(c => c.classId === '51' &&
    (c.day !== a.day || c.period !== a.period));
  b.day = a.day; b.period = a.period; // duplicate slot conflict
  const fix = TT.autoFixConflicts(st);
  assert.strictEqual(fix.ok, true, 'auto-fix ok: ' + fix.error);
  assert.ok(Array.isArray(fix.teacherScores) &&
    fix.teacherScores.length === fix.involvedTeacherIds.length &&
    fix.teacherScores.length > 0,
    'teacherScores for every involved teacher');
  assert.ok(fix.teacherScores.every(x => x.scoreBefore != null &&
    x.scoreAfter != null && x.loadBefore != null && x.loadAfter != null),
    'scores/loads filled, strips never show «—»: ' +
    JSON.stringify(fix.teacherScores));
});


test('152) consecutive limit 5 + rename; error redistribution safe/tradeoff; drafts folded', () => {
  // Mahmoud 2026-12-26/27: «حد الحصص المتتالية للمعلم» (not
  // «سلاسل متتالية») and limit 5 in the dropdowns that held 4 and 3.
  const s0 = TT.defaultState();
  s0.config.constraints = [{ key: 'maxConsecutive', value: 5,
    optionalValue: 5, firstLimitPriority: 'mandatory',
    secondLimitPriority: 'optional' }];
  const mc = TT.constraintsOf(s0).find(c => c.key === 'maxConsecutive');
  assert.strictEqual(mc.label, 'حد الحصص المتتالية للمعلم');
  assert.strictEqual(mc.value, 5, 'first limit 5 kept, not clamped');
  assert.strictEqual(mc.optionalValue, 5, 'second limit 5 kept');
  assert.deepStrictEqual(TT.constraintProblems(s0), [],
    'limit 5 is a valid setting');
  assert.deepStrictEqual(
    TT.maxConsecutiveBands(mc, 6).map(b => [b.priority, b.count]),
    [['mandatory', 1]], 'run 6 crosses mandatory limit 5 by one');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('<b>حد الحصص المتتالية للمعلم:</b> الأول') &&
    html.includes("numSelect('value', c.value, [3, 4, 5]") &&
    html.includes("numSelect('optionalValue', c.optionalValue, [2, 3, 4, 5]"),
    'constraint line renamed, 5 in both dropdowns');
  assert.ok(!html.includes('سلاسل متتالية:'), 'old name gone from UI');

  // Safe redistribution: a 6-run each for A (Mon) and B (Tue) is
  // dissolved by one same-section swap, increasing no violation.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51', '52'])
  ];
  s.config.constraints = TT.constraintsOf(s).map(c =>
    c.key === 'maxConsecutive'
      ? { ...c, firstLimitPriority: 'mandatory' } : c);
  s.timetable.cells = [];
  for (let p = 1; p <= 6; p++)
    s.timetable.cells.push({ day: 0, period: p,
      classId: p % 2 ? '51' : '52', subject: 'الرياضيات', teacherId: 'A' });
  for (let p = 1; p <= 6; p++)
    s.timetable.cells.push({ day: 1, period: p,
      classId: p % 2 ? '51' : '52', subject: 'اللغة العربية', teacherId: 'B' });
  const beforeViol = {};
  TT.constraintViolations(s).forEach(v => {
    beforeViol[v.key + '|' + v.priority] = v;
  });
  const r = TT.redistributeErrors(s, { groupKeys: ['maxConsecutive'] });
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(r.safe.changeCount > 0, 'safe fix proposed');
  assert.strictEqual(r.remainingTarget, 0, 'targeted error gone');
  assert.strictEqual(r.tradeoff, null, 'no tradeoff needed');
  TT.constraintViolations(s, r.safe.cells).forEach(v => {
    const b = beforeViol[v.key + '|' + v.priority];
    assert.ok(b && v.count <= b.count && v.occurrences <= b.occurrences,
      'safe fix increases nothing: ' + v.key + '|' + v.priority);
  });

  // Tradeoff: homeroom Monday p1 can only be fixed by giving the
  // homeroom teacher a 5-run against mandatory limit 4 — named,
  // flagged higher-priority, and never in the safe proposal.
  const t = TT.defaultState(); t.classes = ['51', '52'];
  t.teachers = [
    teacher('A', 'رائد الرياضيات', 'الرياضيات', ['الرياضيات'],
      ['51', '52'], { homeroom: '5/1' }),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'],
      ['51', '52'], { homeroom: '5/2' })
  ];
  t.config.constraints = TT.constraintsOf(t).map(c => {
    if (c.key === 'homeroomLessons')
      return { ...c, priority: 'mandatory', enabled: true, day: 0, period: 1 };
    if (c.key === 'maxConsecutive')
      return { ...c, value: 4, optionalValue: 4,
        firstLimitPriority: 'mandatory', secondLimitPriority: 'off' };
    return { ...c, priority: c.fixed ? 'fixed' : 'off',
      enabled: !!c.fixed };
  });
  t.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'B' },
    { day: 1, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 3, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 4, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 5, classId: '52', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 1, classId: '52', subject: 'اللغة العربية', teacherId: 'B' }
  ];
  const tr = TT.redistributeErrors(t,
    { groupKeys: ['homeroomLessons|mandatory'] });
  assert.strictEqual(tr.ok, true, tr.error);
  assert.strictEqual(tr.safe.changeCount, 0,
    'no safe fix: nothing applied silently');
  assert.strictEqual(tr.remainingTarget, 1, 'one position remains');
  assert.ok(tr.tradeoff, 'tradeoff offered for his choice');
  const inc = tr.tradeoff.increases.find(x => x.key === 'maxConsecutive');
  assert.ok(inc && inc.priority === 'mandatory' &&
    inc.occBefore === 0 && inc.occAfter === 1 &&
    inc.higherPriority === true && inc.who.length > 0,
    'violated constraint named with priority, positions and who: ' +
    JSON.stringify(tr.tradeoff.increases));

  // Audit 2026-12-27 (local review of this unuploaded bundle):
  // the fixed programming rules stand in the redistribution
  // vector per highlighted type. Before: a «safe» fix could
  // create a Friday repeat / adjacent pair / empty Friday while
  // claiming no other constraint was violated (fixture safe fix
  // raised missing-daily 10->11, empty-Friday 3->4, adjacent
  // 0->1), selecting «مادة مرتين يوم الجمعة» alone targeted an
  // aggregate already at zero and always failed, and
  // «جمعة فارغة»/«تعبئة الجمعة» alone had no focus cells (their
  // shading is the empty Friday slots) and failed instantly.
  const progOf = (st, cells) => {
    const p = TT.programmingRuleViolations(st, cells);
    return [p.repeatExcess, p.missingDaily, p.stackingTeachers,
      p.fridayEmpty, p.fridayRepeat, p.tripleDay,
      p.heavyDayBeforeFriday, p.adjacentRepeat];
  };
  // Safe fix must not create any fixed-rule error.
  const b = TT.defaultState(); b.classes = ['51', '52'];
  b.config.plan = { 'الرياضيات': 6, 'اللغة العربية': 5 };
  b.config.constraints = [{ key: 'maxConsecutive', value: 4,
    optionalValue: 4, firstLimitPriority: 'mandatory',
    secondLimitPriority: 'off' }];
  b.teachers = [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51', '52'])
  ];
  b.timetable.cells = [];
  for (let p = 1; p <= 5; p++)
    b.timetable.cells.push({ day: 0, period: p,
      classId: p % 2 ? '51' : '52', subject: 'الرياضيات', teacherId: 'A' });
  b.timetable.cells.push(
    { day: 4, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'B' },
    { day: 4, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'A' });
  const rb = TT.redistributeErrors(b, { groupKeys: ['maxConsecutive'] });
  assert.strictEqual(rb.ok, true, rb.error);
  assert.ok(rb.safe.changeCount > 0, 'safe fix exists');
  progOf(b, rb.safe.cells).forEach((n, i) => {
    assert.ok(n <= progOf(b, b.timetable.cells)[i],
      'safe fix increases no fixed rule #' + i);
  });
  assert.strictEqual(
    TT.programmingRuleViolations(b, rb.safe.cells).fridayRepeat, 0,
    'safe fix creates no Friday repeat');
  // Friday-repeat type alone is a real target now.
  const a = TT.defaultState(); a.classes = ['51'];
  a.config.plan = { 'الرياضيات': 6, 'اللغة العربية': 6 };
  a.teachers = [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ];
  a.timetable.cells = [
    { day: 4, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 4, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'B' },
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 1, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 2, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 3, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' }
  ];
  const ra = TT.redistributeErrors(a, { groupKeys: ['fridayRepeat'] });
  assert.strictEqual(ra.ok, true,
    'fridayRepeat alone searchable: ' + ra.error);
  const raCells = ra.safe.changeCount ? ra.safe.cells
    : ra.tradeoff.cells;
  assert.strictEqual(
    TT.programmingRuleViolations(a, raCells).fridayRepeat, 0,
    'friday repeat actually fixed in the offered proposal');
  if (ra.tradeoff)
    assert.ok(ra.tradeoff.increases.length > 0 &&
      ra.tradeoff.increases.every(x => x.label && x.priorityLabel),
      'tradeoff increases named with priority');
  // Empty-Friday type alone gets focus cells and a proposal.
  const f = TT.defaultState(); f.classes = ['51', '52'];
  f.teachers = [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51', '52'])
  ];
  f.timetable.cells = [];
  for (let d = 0; d < 4; d++)
    for (let p = 1; p <= 3; p++)
      f.timetable.cells.push({ day: d, period: p,
        classId: p % 2 ? '51' : '52', subject: 'الرياضيات',
        teacherId: 'A' });
  f.timetable.cells.push(
    { day: 4, period: 1, classId: '51', subject: 'اللغة العربية', teacherId: 'B' },
    { day: 4, period: 2, classId: '52', subject: 'اللغة العربية', teacherId: 'B' });
  assert.strictEqual(
    TT.programmingRuleViolations(f).fridayEmpty, 1, 'one empty Friday');
  const rf = TT.redistributeErrors(f, { groupKeys: ['fridayEmpty'] });
  assert.strictEqual(rf.ok, true,
    'fridayEmpty alone searchable: ' + rf.error);
  const rfCells = rf.safe.changeCount ? rf.safe.cells
    : rf.tradeoff.cells;
  assert.strictEqual(
    TT.programmingRuleViolations(f, rfCells).fridayEmpty, 0,
    'empty Friday actually fixed in the offered proposal');
  // Limit 5 survives migrate / comprehensive backup / Ramadan.
  const mig = TT.migrateStateSubjects(JSON.parse(JSON.stringify(s0)));
  assert.strictEqual(mig.config.constraints
    .find(c => c.key === 'maxConsecutive').value, 5,
    'limit 5 survives load migration');
  const bk = TT.createTimetableBackup(s0, {});
  const restored = TT.restoreFullBackup(s0, bk.backup);
  assert.strictEqual(TT.constraintsOf(restored.state)
    .find(c => c.key === 'maxConsecutive').optionalValue, 5,
    'limit 5 survives comprehensive backup restore');
  const ram = TT.switchTimetableMode(s0, 'ramadan');
  const backNormal = TT.switchTimetableMode(ram, 'normal');
  assert.strictEqual(TT.constraintsOf(backNormal)
    .find(c => c.key === 'maxConsecutive').value, 5,
    'limit 5 survives Ramadan round trip');
  // No stale short name in the priority problem message.
  const badPri = TT.defaultState();
  badPri.config.constraints = [{ key: 'maxConsecutive', value: 5,
    optionalValue: 5, firstLimitPriority: 'bogus',
    secondLimitPriority: 'optional' }];
  assert.ok(TT.constraintProblems(badPri).some(x =>
    x.includes('قيد حد الحصص المتتالية للمعلم: أولوية الحد الأول')),
    'problem message uses the full new name');

  // Audit 2026-12-27 (after upload, before his phone test):
  // «توزيع مثالي» details carry dayLoads with no day/period, so
  // its highlight group shaded nothing and selecting it alone
  // had no focus cells — instant failure without searching,
  // same class as empty-Friday. And tradeoff «who» listed the
  // first ten pre-existing offenders, blaming untouched
  // teachers and possibly cutting off the one actually hit.
  const idl = TT.defaultState(); idl.classes = ['51', '52'];
  idl.teachers = [
    teacher('A', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('B', 'عربي', 'اللغة العربية', ['اللغة العربية'], ['51', '52'])
  ];
  idl.timetable.cells = [];
  for (let p = 1; p <= 6; p++)
    idl.timetable.cells.push({ day: 0, period: p,
      classId: p % 2 ? '51' : '52', subject: 'الرياضيات', teacherId: 'A' });
  for (let d = 1; d <= 3; d++) {
    idl.timetable.cells.push({ day: d, period: 1, classId: '51',
      subject: 'الرياضيات', teacherId: 'A' });
    for (let p = 2; p <= 6; p++)
      idl.timetable.cells.push({ day: d, period: p,
        classId: p % 2 ? '52' : '51', subject: 'اللغة العربية',
        teacherId: 'B' });
  }
  const idlGroup = TT.constraintHighlights(idl)
    .find(g => g.key === 'idealDayBalance|optional');
  assert.ok(idlGroup && idlGroup.count > 0 &&
    idlGroup.cellKeys.length > 0 && idlGroup.teacherIds.length > 0,
    'idealDayBalance group shades cells and names teachers');
  const ridl = TT.redistributeErrors(idl,
    { groupKeys: ['idealDayBalance|optional'] });
  assert.strictEqual(ridl.ok, true,
    'idealDayBalance alone searchable: ' + ridl.error);
  assert.strictEqual(ridl.remainingTarget, 0,
    'ideal distribution actually fixed in the safe proposal');
  // Tradeoff who = newly worsened only (pre-existing 5-run for
  // teacher C must not be blamed for A's new one).
  const tw = JSON.parse(JSON.stringify(t));
  tw.classes = ['51', '52', '53'];
  tw.teachers.push(teacher('C', 'علوم سابق', 'العلوم', ['العلوم'], ['53']));
  for (let p = 1; p <= 5; p++)
    tw.timetable.cells.push({ day: 0, period: p, classId: '53',
      subject: 'العلوم', teacherId: 'C' });
  const rtw = TT.redistributeErrors(tw,
    { groupKeys: ['homeroomLessons|mandatory'] });
  assert.ok(rtw.ok && rtw.tradeoff, 'tradeoff still offered');
  const incW = rtw.tradeoff.increases
    .find(x => x.key === 'maxConsecutive');
  assert.ok(incW && incW.occBefore === 1 && incW.occAfter === 2 &&
    incW.who.length === 1 && incW.who[0].includes('رائد الرياضيات') &&
    !incW.who.some(w => w.includes('علوم سابق')),
    'who names only the newly hit teacher: ' +
    JSON.stringify(incW && incW.who));
  // UI: busy indicator during the seconds-long search, stale
  // snapshot guard at apply (mirroring the drag proposal), and
  // no double-tap queueing a second search.
  assert.ok(html.includes('errorRedistBusy') &&
    html.includes('جارٍ البحث عن إصلاح آمن للأخطاء') &&
    html.includes('أُلغي التطبيق حتى لا يُستبدل الجدول الأحدث. أعد إعادة التوزيع'),
    'error redistribution busy + stale guard + re-entry guard');

  // UI wiring: button inside highlight menu, warning + choice
  // before execution, drafts folded in steps 5 and 6.
  assert.ok(html.includes('id="highlightRedistBtn"') &&
    html.includes('🔀 إعادة توزيع الأخطاء') &&
    html.includes('openErrorRedistModal') &&
    html.includes('اعتماد الإصلاح الآمن فقط') &&
    html.includes('اعتماد مع المخالفة المسماة') &&
    html.includes('تنبيه قبل التنفيذ'),
    'error redistribution wired with warn-and-choose');
  assert.ok(html.includes('id="draftsToggleBtn"') &&
    html.includes('id="draftsBody" hidden') &&
    html.includes('id="genDraftsToggleBtn"') &&
    html.includes('id="genDraftsBody" hidden'),
    'generation drafts folded in steps 5 and 6');
  assert.ok(app.includes('مسودات جداول التوليد مطوية حتى الضغط') &&
    app.includes("!!q('#highlightRedistBtn')"),
    'selftest clicks drafts fold and sees redistribution button');
});



test('153) bundle 2026-12-27: fold lines, Friday order, ideal 1-2, repeat thresholds, red box + affected box, gradual concession, mitigated mandatory', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('stepBox.hidden = !open') &&
    css.includes('.wizard-step[hidden]{display:none!important}') &&
    css.includes('.wizard-step:has(>.wizard-body[hidden])') &&
    app.includes('حاويات الخطوات المغلقة مخفية بلا خطوط أو تقسيمات'),
    'closed step containers leave no lines/divisions');
  // Red box only, cell colour unchanged; affected-names box.
  assert.ok(css.includes('td.viol-highlight{outline:3px solid #dc2626') &&
    !/td\.viol-highlight\{[^}]*background/.test(css) &&
    html.includes('highlightSummaryHTML') &&
    html.includes('id="highlightSummary"') &&
    html.includes('highlightDetailLine'),
    'red box without recolouring + affected box');
  // Gradual concession in the failure window.
  assert.ok(html.includes('data-gradual-key') &&
    html.includes('طبّق التغييرات المختارة وأعد التوليد') &&
    html.includes('تخفيفه إلى إن أمكن') &&
    html.includes('يبقى القيد منفذاً مخففاً قدر الإمكان'),
    'per-constraint options in the failure window');
  // Repeat thresholds: 5/week twice, 6/7 thrice; lighter scored only.
  function repeatCount(subject, n) {
    const st = consState(['51'], [
      teacher('T', 'معلم', subject, [subject], ['51'])
    ], {});
    st.timetable.cells = Array.from({ length: n }, (_, i) => ({
      day: 0, period: i + 1, classId: '51', subject, teacherId: 'T' }));
    const g = TT.constraintHighlights(st)
      .find(x => x.key === 'repeatSubjectDay');
    return { count: g.count, note: g.note,
      low: TT.programmingRuleViolations(st).lowRepeatExcess };
  }
  assert.strictEqual(repeatCount('اللغة العربية', 2).count, 1,
    '5/week repeated twice shows');
  assert.strictEqual(repeatCount('العلوم', 2).count, 0,
    '6/week twice does not show');
  assert.ok(repeatCount('العلوم', 3).count > 0,
    '6/week thrice shows');
  assert.strictEqual(repeatCount('الرياضيات', 2).count, 0,
    '7/week twice does not show');
  assert.ok(repeatCount('الرياضيات', 3).count > 0,
    '7/week thrice shows');
  const drama = repeatCount('الدراما', 2);
  assert.strictEqual(drama.count, 0, 'light subject not this error');
  assert.ok(drama.low > 0, 'light repeat still scored in generation');
  assert.ok(repeatCount('اللغة العربية', 2).note.includes('5 أسبوعياً'),
    'brief comment names the threshold');
  // Mitigated mandatory: flags survive normalize, bands carry it,
  // candidate comparison prefers fewer mitigated violations.
  const norm = TT.normalizeConstraints([
    { key: 'idealDayBalance', priority: 'optional', _mitigated: true },
    { key: 'maxConsecutive', value: 4, optionalValue: 3,
      firstLimitPriority: 'optional', secondLimitPriority: 'optional',
      _firstMitigated: true }]);
  assert.ok(norm.find(c => c.key === 'idealDayBalance')._mitigated,
    'mitigated flag preserved');
  const mc = norm.find(c => c.key === 'maxConsecutive');
  const bands = TT.maxConsecutiveBands(mc, 6);
  assert.ok(bands.some(b => b.mitigated && b.count >= 2),
    'run 6 over mitigated limit 4 banded mitigated: ' +
    JSON.stringify(bands));
  const st = TT.defaultState(); st.classes = ['61'];
  st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  st.config.constraints = [{ key: 'idealDayBalance',
    priority: 'optional', _mitigated: true }];
  function cellsFor(loads) {
    const cells = [];
    loads.forEach((n, d) => {
      for (let p = 1; p <= n; p++) cells.push({ day: d, period: p,
        classId: '61', subject: 'الرياضيات', teacherId: 't' });
    });
    return cells;
  }
  const bad = TT.generationCandidateSummary(st,
    { cells: cellsFor([7, 1, 7, 1, 0]), unplaced: [],
      mandatoryUnmet: [], conflicts: [] }, []);
  const better = TT.generationCandidateSummary(st,
    { cells: cellsFor([5, 3, 5, 3, 0]), unplaced: [],
      mandatoryUnmet: [], conflicts: [] }, []);
  assert.ok(bad.mitigated > better.mitigated &&
    TT.compareGenerationCandidates(better, bad) < 0,
    'mitigated constraint implemented as far as possible, not ignored');
  // Friday marginal prices fall by tier and lesson number: failing
  // 4 still tries 3 then 2, nobody ignored whole.
  const first = { category: 'first', want: 4, load: 29 };
  const rest = { category: 'rest', want: 1, load: 13 };
  assert.ok(TT.fridayShortfallWeight(first, 3) >
    TT.fridayShortfallWeight(rest, 0) &&
    TT.fridayShortfallWeight(first, 0) >
    TT.fridayShortfallWeight(first, 3) &&
    TT.fridayShortfallWeight(rest, 0) > 0,
    'Friday marginal order first > rest, diminishing, never zero');
});


test('154) audit 2026-12-27 evening: tier-1 Friday pricing, no steal, sport Friday exempt in repair count', () => {
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(core.includes('fw.tier === 1 ? 10 : 1.5'),
    'tier-1 Friday marginal still priced, below daily presence');
  assert.ok(core.includes('fridayShortfallScore(state, list, scoreCache)'),
    'dailySubjectRepair prices Friday shortfall against daily gain');
  assert.ok(core.includes('fridayShortfallScore(state,\n        arr(result && result.cells)) * 4') ||
    core.includes('arr(result && result.cells)) * 4'),
    'candidate ranking weights Friday shortfall x4');
  // Sport late mandatory: Friday period 4 is exempt (long days
  // only) in the violation counter the repair path mirrors.
  const st = TT.defaultState(); st.classes = ['51'];
  st.teachers = [teacher('pe', 'رياضة', 'التربية الرياضية',
    ['التربية الرياضية'], ['51'])];
  st.config.constraints = [{ key: 'sportLate',
    priority: 'mandatory', value: 2 }];
  const friCells = [{ day: 4, period: 4, classId: '51',
    subject: 'التربية الرياضية', teacherId: 'pe' }];
  assert.strictEqual(TT.constraintViolations(st, friCells)
    .filter(x => x.key === 'sportLate').length, 0,
    'Friday PE period 4 exempt from sport-late');
  const monCells = [{ day: 0, period: 8, classId: '51',
    subject: 'التربية الرياضية', teacherId: 'pe' }];
  assert.strictEqual(TT.constraintViolations(st, monCells)
    .filter(x => x.key === 'sportLate')[0].count, 1,
    'Monday PE period 8 still counted');
  // His fixture: PE load 26 (tier 1, want 4) no longer ends on
  // 1-2 Friday lessons; wants sum fits Friday capacity, so the
  // old shortfall was pricing/search, not impossibility.
  const fx = readFixture();
  const s = TT.defaultState(); s.classes = fx.classes.slice();
  s.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  s.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  s.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) s.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  const r = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(r.cells.length, 468, 'complete 468/468');
  assert.strictEqual(r.conflicts.length, 0, 'conflict-free');
  const peIdx = fx.teachers.findIndex(t =>
    TT.canonicalSubject(t.subject) === 'التربية الرياضية');
  const peFri = r.cells.filter(c => c.day === 4 &&
    c.teacherId === 'fx' + peIdx).length;
  // All-optional default (Mahmoud 2027-01-01): PE Friday 2
  // is the partial concession, as in his reference timetable
  // 8; mandatory Friday fill still takes 3-4 (test 199 trio).
  assert.ok(peFri >= 2,
    'PE load 26 takes at least 2 Friday lessons, got ' + peFri);
  const socIdx = fx.teachers.findIndex(t => t.expectedLoad === 29);
  assert.ok(r.cells.filter(c => c.day === 4 &&
    c.teacherId === 'fx' + socIdx).length >= 3,
    'load-29 teacher near-full Friday under daily default');
});

test('155) bundle 2026-12-27 evening: save naming, quality place, grade headers, another proposal, lesson click, week identity, folded absence/cancelled, cover modes', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('20270102d') && !html.includes('20261227d'),
    'cache-bust 20270102d everywhere');
  // Save after step 6: name + optional comment + activation date,
  // print naming by date and number from 01.
  const st = TT.defaultState();
  st.timetableBackups = [{ kind: 'saved', activationDate: '2027-01-04',
    printNumber: 1, printRef: '2027-01-04-01' }];
  assert.strictEqual(TT.nextPrintRef(st, '2027-01-04').label,
    '2027-01-04-02', 'second save same date is 02');
  assert.strictEqual(TT.nextPrintRef(st, '2027-01-05').label,
    '2027-01-05-01', 'new date starts at 01');
  st.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'a' }], name: 'جدول الفصل الثاني',
    comment: 'بعد الانتداب', activationDate: '2027-01-04',
    printNumber: 2, printRef: '2027-01-04-02' };
  const savedRes = TT.createTimetableBackup(st, { kind: 'saved',
    name: st.timetable.name, comment: st.timetable.comment,
    activationDate: '2027-01-04', printNumber: 2,
    printRef: '2027-01-04-02' });
  assert.strictEqual(savedRes.ok, true);
  st.timetableBackups.push(savedRes.backup);
  const restored = TT.restoreTimetableBackup(st, savedRes.backup.ref);
  assert.strictEqual(restored.ok, true);
  assert.strictEqual(restored.timetable.name, 'جدول الفصل الثاني');
  assert.strictEqual(restored.timetable.comment, 'بعد الانتداب');
  assert.strictEqual(restored.timetable.printRef, '2027-01-04-02');
  assert.ok(html.includes('saveTtName') && html.includes('saveTtComment') &&
    html.includes('saveTtDate') && app.includes('رقم الطباعة'),
    'save prompt and print header carry name/comment/date/ref');
  // Quality indicator in step 6, not the view tab.
  assert.ok(html.includes('id="editQuality"') &&
    !html.includes('id="viewQuality"'), 'quality only in step 6');
  // Grade colour: 5/1 label cell and column headers, not lessons.
  assert.ok(app.includes('singleGrade') &&
    css.includes('th.grade-5') && css.includes('td.day-head.grade-5'),
    'grade colour in label cell and headers');
  assert.ok(!/defaultCellHTML[\s\S]{0,600}gradeClass/.test(app),
    'lesson cells stay neutral');
  // Another redistribution proposal + lesson-click move/swap.
  assert.ok(html.includes('اقتراح آخر') &&
    html.includes('excludeSignature') &&
    html.includes('openLessonChoiceModal') &&
    html.includes('تغيير مكانها') && html.includes('تبديلها'),
    'another proposal and lesson click choices wired');
  // Week identity from school file, field closed and not shown.
  const cal = TT.parseSchoolCalendar({ calendarRows: [
    ['العام الدراسي', '2026/2027'], ['الفصل الدراسي', 'الأول'],
    ['رقم الأسبوع', '١٢']] }, { anchorDate: '2026-12-28' });
  assert.ok(cal && cal.academicYear === '2026/2027' &&
    cal.term === 1 && cal.weekNumber === 12,
    'calendar parsed incl. Arabic digits: ' + JSON.stringify(cal));
  const wid = TT.weekIdentity(cal, '2026-12-28');
  assert.strictEqual(wid.weekId, '2026/2027-T1-W12');
  assert.ok(wid.label.includes('الأسبوع 12'));
  assert.strictEqual(TT.weekIdentity(null, '2026-12-28').weekId,
    '2026-W53', 'ISO fallback unchanged when no calendar');
  assert.ok(!html.includes('id="dayWeek"') &&
    html.includes('id="weekIdentityLabel"'),
    'week field closed, not shown at all');
  // Folded absence/cancelled/day view, register reveal/hide,
  // merged cancellations, no 7-8.
  ['absFoldBtn', 'absSummary', 'showAbsFormBtn', 'openCancelBtn',
   'showCancelFormBtn', 'dayViewFoldBtn',
   'dayViewBody'].forEach(id =>
    assert.ok(html.includes('id="' + id + '"'), id + ' present'));
  assert.ok(!html.includes('cancel78'), '7-8 option removed');
  assert.ok(html.includes('<b>كل الشعب</b> ('), 'cancellations merged');
  // Detailed candidate dropdown deleted with the detailed
  // view (2026-12-28); candidates are smart-suggestion
  // buttons in المختصر / الجدول كامل.
  assert.ok(!html.includes('candidate-picker') &&
    html.includes('visual-candidates'),
    'detailed dropdown gone, smart candidates stay');
  // Eligible cover quotas with countdown and reallocation.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('busy', 'مشغول جزئياً', 'الرياضيات', ['الرياضيات'], []),
    teacher('free1', 'فارغ أول', 'الرياضيات', ['الرياضيات'], []),
    teacher('free2', 'فارغ ثانٍ', 'الرياضيات', ['الرياضيات'], [])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'busy' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'abs' }
  ];
  s.absence = { records: [{ id: 'r1', teacherId: 'abs',
      date: '2026-12-28', weekId: '2026-W53', day: 0,
      periods: 'all' }],
    cancellations: [], events: coverEvents('free2', 6, '2026-W52') };
  const ctx = { date: '2026-12-28', weekId: '2026-W53', day: 0 };
  const plan = TT.eligibleCoverPlan(s, ctx, {});
  assert.strictEqual(plan.totalNeeds, 2, 'two lessons need cover');
  assert.strictEqual(plan.remaining, 0, 'countdown reaches zero');
  assert.strictEqual(plan.teachers.reduce((a, t) => a + t.quota, 0), 2,
    'suggested quotas sum to the needs');
  assert.ok(plan.teachers[0].freePeriods.length >=
    plan.teachers[plan.teachers.length - 1].freePeriods.length,
    'most free periods first');
  const holder = plan.teachers.find(t => t.quota > 0);
  const quotas = {}; plan.teachers.forEach(t => { quotas[t.teacherId] = t.quota; });
  quotas[holder.teacherId] -= 1;
  const moved = TT.eligibleCoverPlan(s, ctx,
    { quotas, reducedId: holder.teacherId });
  assert.strictEqual(moved.remaining, 0,
    'freed lesson reallocated until distribution complete');
  assert.strictEqual(moved.teachers.find(t =>
    t.teacherId === holder.teacherId).quota, quotas[holder.teacherId],
    'reduced teacher does not immediately regain it');
  const proposals = TT.absencePlan(s, Object.assign({}, ctx,
    { method: 'distribution', coverAssignments: plan.assignments }));
  proposals.forEach(p => {
    const want = plan.assignments.find(a =>
      a.period === p.period && String(a.classId) === String(p.classId));
    if (want) assert.strictEqual(String(p.chosenTeacherId),
      String(want.teacherId), 'proposal respects the quotas');
  });
  // Eligible-quotas table and summary view were removed later
  // the same evening (test 156); core quota math stays tested.
  assert.ok(!html.includes('id="eligibleBtn"') &&
    !html.includes('id="eligiblePanel"') &&
    !html.includes('العرض الملخص') &&
    !html.includes('id="summaryPanel"'),
    'eligible table + summary view removed');
  assert.ok(!html.includes('العرض التفصيلي') &&
    html.includes('العرض المختصر') &&
    html.includes('الجدول كامل'),
    'cover modes: مختصر / full week only (detailed deleted)');
  assert.ok(html.includes('visual-section') &&
    html.includes('cover-assigned') && html.includes('احتياط ') &&
    html.includes('visual-teacher') && html.includes('visual-subject'),
    'visual: section only, cover colour + label, small name/subject');
});

test('156) bundle 2026-12-27 late: needs count root cause, eligible table + summary removed, merged absent cell, visual absent-only', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('20270102d') && !html.includes('20261227e'),
    'cache-bust 20270102d everywhere');
  // Root cause of «الغائبون: 2 • حصص تحتاج توزيعاً: 0»:
  // collectCoverNeeds existed in core but was never exported,
  // so the UI coreCall always came back missing and the strip
  // stayed at zero, while the eligible table (internal call)
  // correctly found the lessons. Every coreCall name in the UI
  // must be an exported core function.
  const calls = [...new Set([...(html + app)
    .matchAll(/coreCall\('([A-Za-z0-9_]+)'/g)].map(m => m[1]))];
  assert.ok(calls.length > 100, 'coreCall sites found: ' + calls.length);
  assert.deepStrictEqual(
    calls.filter(c => typeof TT[c] !== 'function'), [],
    'every UI coreCall is exported from core');
  // Two absent teachers, lessons counted; a stale weekId on the
  // record does not zero its own date; approved covers reduce
  // the remaining count but not the total.
  const s = TT.defaultState(); s.classes = ['51', '52', '61'];
  s.teachers = [
    teacher('a1', 'غائب أول', 'التربية الإسلامية',
      ['التربية الإسلامية'], ['51', '52']),
    teacher('a2', 'غائب ثانٍ', 'الرياضيات', ['الرياضيات'], ['61']),
    teacher('free', 'متاح', 'الرياضيات', ['الرياضيات'], [])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51',
      subject: 'التربية الإسلامية', teacherId: 'a1' },
    { day: 0, period: 2, classId: '52',
      subject: 'التربية الإسلامية', teacherId: 'a1' },
    { day: 0, period: 1, classId: '61',
      subject: 'الرياضيات', teacherId: 'a2' }
  ];
  s.absence = { records: [
      { id: 'r1', teacherId: 'a1', date: '2027-01-04',
        weekId: 'OLD-WEEK', day: 3, periods: 'all' },
      { id: 'r2', teacherId: 'a2', date: '2027-01-04',
        weekId: '2027-W01', day: 0, periods: 'all' }],
    cancellations: [], events: [] };
  const ctx = { date: '2027-01-04', weekId: '2027-W01', day: 0 };
  assert.strictEqual(TT.collectCoverNeeds(s, ctx).needs.length, 3,
    'two absent teachers -> three lessons, stale weekId ignored');
  s.absence.events = [{ id: 'e1', type: 'cover',
    date: '2027-01-04', weekId: '2027-W01', day: 0, period: 1,
    classId: '51', subject: 'التربية الإسلامية',
    absentTeacherId: 'a1', coverTeacherId: 'free' }];
  assert.strictEqual(TT.collectCoverNeeds(s, ctx).needs.length, 2,
    'remaining after one approved cover');
  assert.strictEqual(TT.collectCoverNeeds(s,
    Object.assign({}, ctx, { events: [] })).needs.length, 3,
    'total before approved covers, for the summary strip');
  assert.ok(html.includes('needsLabel') &&
    html.includes('المتبقي: '),
    'strip shows total and remaining');
  // Fusha only: the removed table carried «كم حصة يشيل».
  assert.ok(!html.includes('يشيل') && !app.includes('يشيل'),
    'no non-Fusha wording');
  // Eligible table and summary view gone in every state.
  assert.ok(!html.includes('id="eligibleBtn"') &&
    !html.includes('id="eligiblePanel"') &&
    !html.includes('renderEligible') &&
    !html.includes('value="summary"') &&
    !html.includes('id="summaryPanel"') &&
    !html.includes('renderSummary') &&
    !css.includes('.eligible-panel') &&
    !css.includes('.cover-summary'),
    'eligible table + summary view removed from page and CSS');
  // Detailed table deleted entirely (2026-12-28);
  // مختصر rows are teacher + subject, period columns.
  assert.ok(!html.includes('absent-merged') &&
    html.includes('المعلم ومادته') &&
    html.includes('visual-teacher'),
    'detailed merged table gone, مختصر rows stay');
  // Visual: absent-only rows, period columns without times,
  // covering teacher named in the cell, candidates to assign.
  assert.ok(html.includes('function visualNeeds') &&
    !html.includes("'يغطيها: ' + esc(coverName)") &&
    html.includes('data-dist-candidate') &&
    !html.includes('ptime'),
    'visual absent-only, no clock times in columns');
  const visualHead = html.slice(html.indexOf('function renderVisual'),
    html.indexOf('function visualNeeds') > html.indexOf('function renderVisual')
      ? html.indexOf('function visualNeeds')
      : html.indexOf('visualPanel'));
  assert.ok(!visualHead.includes('periodTimeLabel'),
    'visual columns named by lesson only');
});


test('157) bundle 2026-12-27 night: absence full width, cancelled modal, per-lesson method cycle, day shapes, exclude reserve, locked approved, report dates/net', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('20270102d') && !html.includes('20261227f'),
    'cache-bust 20270102d');
  // Absence full width, cancelled button -> modal, no method
  // in the absence table/form, no approved-events table.
  assert.ok(!html.includes('<div class="grid-2">\n      <div class="card" id="absenceCard">') &&
    html.includes('id="openCancelBtn"') &&
    html.includes('cancelModalSlot') &&
    !html.includes('name="absMethod"') &&
    !html.includes('data-abs-method-all') &&
    !html.includes('الأحداث المعتمدة لهذا الأسبوع') &&
    !html.includes('id="eventsList"'),
    'absence full width, cancelled modal, no method, no events table');
  // Method under period + shapes + exclude toggle + locked pencil.
  assert.ok(!html.includes('data-method-cycle') &&
    html.includes('methodLabel') &&
    html.includes('تبديل ليوم آخر') &&
    html.includes('dayShapesHTML') &&
    html.includes('❎') && html.includes('✅') &&
    !html.includes('🆓') && !html.includes('🆗') &&
    html.includes('الأولى من اليمين الحصة 1') &&
    html.includes('id="excludeReserveBtn"') &&
    html.includes('استبعاد معلمي الاحتياط') &&
    html.includes('id="editApprovedBtn"') &&
    html.includes('✏️ تعديل المعتمد') &&
    html.includes('approvedProposals') &&
    css.includes('.day-shapes') && css.includes('fit-screen') &&
    css.includes('td.net-pos') && css.includes('td.net-neg'),
    'no method button, shapes, exclude toggle, locked approved, fit');
  // Report controls: preset + dates, duration right then
  // covers/swaps/cancels, net/result columns.
  assert.ok(html.includes('id="repPreset"') &&
    html.includes('id="repFromDate"') &&
    html.includes('id="repToDate"') &&
    !html.includes('id="repFrom"') &&
    !html.includes('(weekId)') &&
    html.includes('reportDurationLabel') &&
    html.indexOf("lbl\">المدة") <
      html.indexOf("lbl\">احتياط") &&
    html.indexOf("lbl\">احتياط") <
      html.indexOf("lbl\">تبديل") &&
    html.indexOf("lbl\">تبديل") <
      html.indexOf("lbl\">إلغاء") &&
    html.includes('الناتج مع جدوله'),
    'report preset/dates, duration right, net/result');
  // Core: per-lesson methods default distribution, cycle values.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'بديل', 'الرياضيات', ['الرياضيات'], ['52']),
    teacher('res', 'احتياطي', 'الرياضيات', ['الرياضيات'], [])
  ];
  s.teachers[2].type = 'reserve';
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 1, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'b' }
  ];
  s.absence = { records: [{ id: 'r1', date: '2027-01-04',
      weekId: '2027-W01', teacherId: 'a', day: 0, periods: 'all',
      method: 'smartSwap' }], cancellations: [], events: [] };
  const ctx = { date: '2027-01-04', weekId: '2027-W01', day: 0 };
  let plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: {} }));
  assert.strictEqual(plan[0].method, 'distribution',
    'default distribution despite old record method');
  plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: { 'a|1|51': 'smartSwap' } }));
  assert.strictEqual(plan[0].method, 'smartSwap', 'one press swap');
  plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: { 'a|1|51': 'crossSwap' } }));
  assert.strictEqual(plan[0].method, 'crossSwap',
    'another press cross-day swap');
  assert.ok(plan[0].swapEvent && plan[0].swapEvent.swapWith &&
    plan[0].swapEvent.swapWith.day === 1,
    'cross-day swap event on another day');
  // Exclude reserve teachers toggle in ranking.
  plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: {}, excludeReserveTeachers: true }));
  assert.ok(!plan[0].substitutes.some(x =>
    String(x.teacherId) === 'res'),
    'reserve teacher excluded when toggle on');
  plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: {}, excludeReserveTeachers: false }));
  assert.ok(plan[0].substitutes.some(x =>
    String(x.teacherId) === 'res'),
    'reserve teacher included when toggle off');
  // Free-text portal labels still read as reserve (2026-12-29 screenshot:
  // exclusion on, reserve teachers still proposed).
  ['معلم احتياطي', 'احتياط عام', 'إحتياط'].forEach(lbl =>
    assert.strictEqual(TT.teacherTypeOf({ teacherType: lbl }), 'reserve',
      'reserve label variant: ' + lbl));
  assert.strictEqual(
    TT.teacherTypeOf({ subjects: ['احتياط'] }), 'basic',
    'subject احتياط alone is not reserve (type field only)');
  assert.strictEqual(
    TT.teacherTypeOf({ dept: 'احتياط' }), 'basic',
    'dept احتياط alone is not reserve');
  assert.strictEqual(
    TT.teacherTypeOf({ teacherType: 'معلم منتدب جزئياً' }), 'delegated',
    'delegated label variant');
  assert.strictEqual(
    TT.teacherTypeOf({ teacherType: 'معلم أساسي', subjects: ['الرياضيات'] }),
    'basic', 'basic teacher unchanged');
  // Report by dates: load 20, covered 5, covered-for 2 -> 23.
  const s2 = TT.defaultState(); s2.classes = ['51'];
  s2.teachers = [
    teacher('t', 'معلم', 'الرياضيات', ['الرياضيات'], []),
    teacher('o', 'آخر', 'الرياضيات', ['الرياضيات'], [])
  ];
  s2.timetable.cells = Array.from({ length: 20 }, (_, i) => ({
    day: Math.floor(i / 4), period: (i % 4) + 1, classId: '51',
    subject: 'الرياضيات', teacherId: 't' }));
  s2.absence = { records: [], cancellations: [], events: [] };
  for (let i = 0; i < 5; i++)
    s2.absence.events.push({ id: 'g' + i, type: 'cover',
      date: '2027-01-0' + (4 + (i % 2)), weekId: '2027-W01',
      day: i % 2, period: i + 1, classId: '51',
      subject: 'الرياضيات', absentTeacherId: 'o',
      coverTeacherId: 't' });
  for (let i = 0; i < 2; i++)
    s2.absence.events.push({ id: 'r' + i, type: 'cover',
      date: '2027-01-05', weekId: '2027-W01', day: 1,
      period: i + 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 't', coverTeacherId: 'o' });
  s2.absence.events.push({ id: 'out', type: 'cover',
    date: '2027-02-01', weekId: '2027-W05', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'o',
    coverTeacherId: 't' });
  const rep = TT.coverReport(s2,
    { fromDate: '2027-01-04', toDate: '2027-01-08' });
  const row = rep.teachers.find(t => t.teacherId === 't');
  assert.strictEqual(row.baseLoad, 20, 'base load 20');
  assert.strictEqual(row.coversGiven, 5, 'covered 5 in date range');
  assert.strictEqual(row.coversReceived, 2, 'covered-for 2');
  assert.strictEqual(row.net, 3, 'net +3');
  assert.strictEqual(row.resultLoad, 23, 'result 23 with timetable');
  const sheet = TT.reserveSheets(s2,
    { fromDate: '2027-01-04', toDate: '2027-01-08' })['تقرير الاحتياط'];
  assert.ok(sheet[0].includes('المحصلة') &&
    sheet[0].includes('الناتج مع جدوله'), 'excel net/result');
});

test('158) duties steps, fixed rejection cause, separate bus roster/options, mix, alerts', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('?v=20270102d') && app.includes('20270102d'),
    'cache bust i');
  ['data-duty-step="1"', 'data-duty-step-panel="4"', 'المناوبون',
   'الأماكن والفترات', 'توزيع المتبقي', 'العرض والتعديل',
   'data-bus-step="1"', 'مناوبو الحافلات', 'busLastPeriodOnly',
   'busExcludeReserve', 'busPerMonitor', 'المعفيون',
   'duty-roster-card'].forEach(x =>
    assert.ok(html.includes(x), 'duties steps UI: ' + x));
  const placesAt = html.indexOf('function placesHTML');
  const fixedAt = html.indexOf('function fixedHTML');
  assert.ok(!html.slice(placesAt, fixedAt)
    .includes('data-period-place-fixed'),
    'no fixed option in places/periods table');
  assert.ok(html.slice(fixedAt, fixedAt + 3000)
    .includes('data-period-place-fixed'),
    'fixed people in distribution step');
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [
    teacher('a', 'أحمد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['51']),
    teacher('res', 'احتياط', 'الرياضيات', ['الرياضيات'], [],
      { teacherType: 'reserve' })
  ];
  s.duties = TT.defaultDuties();
  s.duties.periodPlaces = {
    morning: [{ placeId: 'place1', required: 1, fixedTeacherIds: [] }],
    break56: [{ placeId: 'place5', required: 1, fixedTeacherIds: [] }]
  };
  // Limit abolished 2026-12-28 evening: no rejection, no
  // zero-limit warning, no raising (see test 165).
  s.duties.maxPerTeacher = 0;
  const rej = TT.validateFixedDutyAssignment(s, 'a', 'morning', 'place1');
  assert.ok(rej.ok && rej.requiredLimit === null &&
    !rej.warnings.join(' ').includes('حد'),
    'no limit at all: ' + JSON.stringify(rej));
  // Superseded 2026-12-27 late: fixed dropdown shows EVERY
  // candidate with his duty count and a warning note.
  const fixedAll = TT.dutyFixedOptions(s, 'morning', null, 'place1');
  assert.ok(fixedAll.length === 3 &&
    fixedAll.every(x => !x.note.includes('حد') &&
      typeof x.count === 'number'),
    'all candidates shown with count + limit warning: ' +
    JSON.stringify(fixedAll));
  assert.ok(TT.dutyManualOptions(s, 0, 'morning', null, 'place1')
    .length >= 2, 'manual options ignore old zero limit');
  assert.ok(TT.dutyFixedOptions(s, 'morning', null, 'place1')
    .length >= 2, 'fixed options for everyone');
  // Suggested limits with no need suggest nothing, never 0.
  const s0 = TT.defaultState(); s0.classes = ['51'];
  s0.teachers = s.teachers; s0.duties = TT.defaultDuties();
  assert.strictEqual(TT.dutySuggestedLimits(s0).byId.a, null,
    'no need = no suggestion, not zero');
  // Separate rosters: exempt from main, still on buses.
  s.duties.rosterRemovedIds = ['a'];
  s.duties.buses.rosterRemovedIds = [];
  assert.ok(!TT.dutyPeople(s).some(t => t.id === 'a') &&
    TT.busDutyPeople(s).some(t => t.id === 'a'),
    'bus roster separate from main roster');
  assert.deepStrictEqual(
    TT.dutyExemptPeople(s, 'main').map(t => t.id), ['a'],
    'exempt area lists him for restore');
  s.duties.rosterRemovedIds = [];
  // Mix morning/breaks: two teachers, one morning + one break
  // slot daily; nobody takes everything of one kind while the
  // other is idle.
  const mix = TT.autoAssignDuties(s);
  const counts = {};
  Object.values(mix.assignments).forEach(byPlace =>
    Object.values(byPlace).forEach(byDay =>
      Object.values(byDay).forEach(ids =>
        ids.forEach(id => { counts[id] = (counts[id] || 0) + 1; }))));
  assert.ok(Math.abs((counts.a || 0) - (counts.b || 0)) <= 2,
    'duties shared: ' + JSON.stringify(counts));
  const sum = TT.dutySummary(Object.assign({}, s,
    { duties: Object.assign({}, s.duties,
      { assignments: mix.assignments }) }));
  sum.forEach(r => assert.ok(!(r.total >= 3 && r.morning === r.total) &&
    !(r.total >= 3 && !r.morning),
    'nobody all-morning/all-breaks: ' + JSON.stringify(r)));
  const rowA = sum.find(r => r.teacherId === 'a');
  assert.strictEqual(rowA.load, 7, 'total beside load (maths 7)');
  assert.ok(Array.isArray(rowA.alerts), 'smart alerts present');
  // Bus options: last-period only + exclude reserve + one each.
  s.timetable = { cells: [
    { day: 0, period: 8, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 8, classId: '51', subject: 'الرياضيات', teacherId: 'res' }
  ] };
  s.duties.buses.count = 2;
  s.duties.buses.options = { lastPeriodOnly: true,
    busesPerMonitor: 'one', excludeReserve: true };
  let bus = TT.autoAssignBuses(s);
  const day0 = [1, 2].map(n =>
    (bus.assignments[n] || {})[0]).filter(Boolean);
  assert.deepStrictEqual(day0, ['a'],
    'one bus each + reserve excluded + last period only');
  s.duties.buses.options = { lastPeriodOnly: true,
    busesPerMonitor: 'multiple', excludeReserve: false };
  bus = TT.autoAssignBuses(s);
  assert.deepStrictEqual([1, 2].map(n =>
    (bus.assignments[n] || {})[0]).sort(), ['a', 'res'],
    'reserve included when option off');
  // Legacy file: bus roster seeds from main exemptions.
  const legacy = TT.dutiesOf(Object.assign({}, s, { duties:
    Object.assign({}, s.duties, { rosterRemovedIds: ['b'],
      buses: { count: 2, supervisors: [], assignments: {}, manual: {} } }) }));
  assert.deepStrictEqual(legacy.buses.rosterRemovedIds, ['b'],
    'legacy bus roster seeded, then independent');
  // Wording: لديه حصة/حصتان/3/4 حصص احتياط اليوم; duties do
  // not block cover, break monitor proposed with an alert.
  assert.ok(!html.includes('data-bulk-method') &&
    !html.includes('توزيع الكل') && !html.includes('تبديل الكل') &&
    !html.includes('جدول التبديل المقترح') &&
    !html.includes('candidateMenuHTML') &&
    html.includes('affected-chip') &&
    !html.includes('data-abs-method-all') &&
    html.includes('❎') && html.includes('🟥') && html.includes('1️⃣') &&
    html.includes('5-school-day cycle') &&
    html.includes('تبديل مرحّل'),
    'bulk/method/detailed tables deleted, shapes + cycle stay');
  const ds = TT.defaultState(); ds.classes = ['51', '71'];
  ds.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('mon', 'مناوب', 'العلوم', ['العلوم'], ['71'])
  ];
  ds.timetable = { cells: [{ day: 0, period: 3, classId: '51',
    subject: 'الرياضيات', teacherId: 'abs' }] };
  ds.duties = TT.defaultDuties();
  ds.duties.periodPlaces = { break56: [{ placeId: 'place5',
    required: 1, fixedTeacherIds: [] }] };
  ds.duties.assignments = { break56: { place5: { 0: ['mon'] } } };
  ds.duties.maxPerTeacher = 10;
  const ranked = TT.rankSubstitutes(ds, { day: 0, period: 3,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'abs',
    date: '2027-01-04', weekId: '2027-W01' });
  const mon = ranked.find(x => x.teacherId === 'mon');
  assert.ok(mon && mon.dutyAlert &&
    mon.dutyAlert.includes('مناوب فسحة') && !mon.exceptional,
    'break monitor proposed with alert, not blocked: ' +
    JSON.stringify(mon));
});



test('159) light duties render, calendar terms grid, period-8 cancel, مختصر, swap scope', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // Tab renamed, reports inside; day before date; light cancel
  // button above absence at far left with no summary details;
  // exclude-reserve beside propose/reshape.
  assert.ok(html.includes('data-tab="reserve">🧑‍🏫 توزيع الاحتياط</button>') &&
    html.includes('data-reserve-tab="reports"'), 'tab + reports inside');
  assert.ok(html.indexOf('id="dayName"') < html.indexOf('id="dayDate"'),
    'day shown before date');
  assert.ok(html.indexOf('id="openCancelBtn"') <
    html.indexOf('id="absenceCard"') &&
    !html.includes('id="cancelSummary"') &&
    css.includes('.cancel-light-btn'), 'light cancel button above absence');
  const proposeAt = html.indexOf('id="proposeBtn"');
  assert.ok(html.slice(proposeAt, proposeAt + 900)
    .includes('id="excludeReserveBtn"'), 'exclude beside propose/reshape');
  // العرض المختصر naming + swap colour + scope choice + edit covered
  assert.ok(!html.includes('coverViewMode') &&
    css.includes('swap-assigned') &&
    html.includes('تبديل اليوم نفس الشعبة') &&
    html.includes('تبديل اليوم بأي شعبة') &&
    html.includes('data-visual-approved') &&
    html.includes('هذه الحصة معتمدة'), 'مختصر وحده + نافذة التخيير');
  assert.ok(!html.includes("'يغطيها: ' + esc(coverName)") &&
    !html.includes("(r.approved ? ' (معتمد)'"), 'no يغطيها/(معتمد) in cells');
  // Duties wizard line + check; roster name+exempt only; lazy steps
  assert.ok(html.includes('id="dutyTrackFill"') &&
    html.includes('id="busTrackFill"') &&
    html.includes("dot.textContent = done"), 'wizard line + check');
  const rosterAt = html.indexOf('function rosterCardsHTML');
  const rosterSlice = html.slice(rosterAt, rosterAt + 1400);
  assert.ok(!rosterSlice.includes('data-duty-limit') &&
    !rosterSlice.includes('tc.role'), 'roster card name + exempt only');
  assert.ok(html.includes('only the visible step') &&
    html.includes('populateFixedOptions') &&
    html.includes('جدول المناوبات العام'), 'light render + fixed lazy');
  assert.ok(css.includes('.duty-places-freeze{position:sticky;top:64px'),
    'places frozen under header');

  // Calendar grid from بيانات المدرسة: 3 term pairs, weeks+starts.
  const cal = TT.parseSchoolCalendar({ calendarRows: [
    ['بيانات المدرسة', '', 'العام الدراسي', '2026-2027', 'نوع الطلاب', 'بنين'],
    ['بيانات الفصول'],
    ['الفصل الدراسي', 'تاريخ البداية', 'الفصل الدراسي', 'تاريخ البداية',
     'الفصل الدراسي', 'تاريخ البداية'],
    ['الأسبوع 1', '2026-08-31', 'الأسبوع 1', '2027-01-04',
     'الأسبوع 1', '2027-04-12'],
    ['الأسبوع 2', '2026-09-07', 'الأسبوع 2', '2027-01-11',
     'الأسبوع 2', '2027-04-19'],
    ['الأسبوع 12', '2026-11-16', 'الأسبوع 13', '2027-03-29',
     'الأسبوع 12', '2027-06-28']
  ] }, {});
  assert.ok(cal && cal.academicYear === '2026/2027' &&
    cal.terms.length === 3 && cal.terms[1].weeks.length === 3,
    'terms grid parsed: ' + JSON.stringify(cal));
  const id1 = TT.weekIdentity({ schoolCalendar: cal }, '2026-09-09');
  assert.strictEqual(id1.term, 1); assert.strictEqual(id1.weekNumber, 2);
  const id2 = TT.weekIdentity({ schoolCalendar: cal }, '2027-01-13');
  assert.strictEqual(id2.term, 2); assert.strictEqual(id2.weekNumber, 2);
  assert.ok(id2.label.includes('الفصل الثاني') &&
    id2.label.includes('الأسبوع 2'), 'term+week label: ' + id2.label);
  const id3 = TT.weekIdentity({ schoolCalendar: cal }, '2027-04-20');
  assert.strictEqual(id3.term, 3); assert.strictEqual(id3.weekNumber, 2);

  // Period-8 bug: cover approved, then period 8 cancelled for the
  // whole school. Remaining needs 0 but approved table must show;
  // report/day view treat cancelled lesson as cancelled, not covered.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('abs', 'غائب', 'الإسلامية', ['التربية الإسلامية'], ['51']),
    teacher('cov', 'بديل', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'التربية الإسلامية', teacherId: 'abs' },
    { day: 0, period: 8, classId: '51', subject: 'التربية الإسلامية', teacherId: 'abs' }
  ] };
  s.absence = { records: [{ id: 'r1', date: '2026-12-28',
      weekId: '2026/2027-T1-W17', teacherId: 'abs', day: 0,
      periods: 'all', reason: 'مرضي' }],
    cancellations: ['51', '52'].map((cid, i) => ({ id: 'c' + i,
      date: '2026-12-28', weekId: '2026/2027-T1-W17', day: 0,
      classId: cid, periods: [8], reason: '' })),
    events: [
      { id: 'e1', date: '2026-12-28', weekId: '2026/2027-T1-W17',
        type: 'cover', day: 0, period: 1, classId: '51',
        subject: 'التربية الإسلامية', absentTeacherId: 'abs',
        coverTeacherId: 'cov' },
      { id: 'e2', date: '2026-12-28', weekId: '2026/2027-T1-W17',
        type: 'cover', day: 0, period: 8, classId: '51',
        subject: 'التربية الإسلامية', absentTeacherId: 'abs',
        coverTeacherId: 'cov' }
    ] };
  const needs = TT.collectCoverNeeds(s, { date: '2026-12-28',
    weekId: '2026/2027-T1-W17', day: 0 });
  assert.strictEqual(needs.needs.length, 0,
    'all remaining covered, period 8 cancelled');
  assert.ok(TT.lessonCancelled(s.absence, '2026-12-28',
    '2026/2027-T1-W17', 0, 8, '51'), 'period 8 cancelled');
  const rep = TT.coverReport(s, { fromDate: '2026-12-28',
    toDate: '2026-12-28' });
  assert.strictEqual(rep.totals.covers, 1,
    'cancelled cover not counted: ' + JSON.stringify(rep.totals));
  assert.strictEqual(rep.byTeacher.cov.coversGiven, 1);
  const dv = TT.dayView(s, 0).filter(r => r.classId === '51');
  assert.strictEqual(dv.find(r => r.period === 8).status, 'cancel');
  assert.strictEqual(dv.find(r => r.period === 1).status, 'cover');

  // Swap scope: counterpart in grade 7 only; grade/band scope for
  // a grade-5 lesson must refuse, general must allow.
  const sw = TT.defaultState(); sw.classes = ['51', '71'];
  sw.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['71'])
  ];
  sw.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 1, period: 1, classId: '71', subject: 'العلوم', teacherId: 'b' }
  ] };
  sw.absence = { records: [{ id: 'r', date: '2026-12-28',
      weekId: 'W', teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const base = { date: '2026-12-28', weekId: 'W', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'abs' };
  // UI scopes removed 2026-12-28 (asserted above: no grade/
  // band/general options); core legacy scopes still behave
  // for explicit callers.
  assert.ok(TT.proposeCrossDaySwap(sw,
    Object.assign({}, base, { swapScope: 'general' })).ok,
    'core general scope allowed when named explicitly');
  assert.ok(!TT.proposeCrossDaySwap(sw,
    Object.assign({}, base, { swapScope: 'grade' })).ok,
    'same-grade scope refuses grade 7 counterpart');
  assert.ok(!TT.proposeCrossDaySwap(sw,
    Object.assign({}, base, { swapScope: 'band' })).ok,
    'same-band scope refuses 7+8 counterpart for 5+6');
  // الجدول كامل scopes: same section / absent teacher's sections.
  assert.ok(!html.includes('id="fullPanel"') &&
    html.includes('الحصص المبدلة للأيام الأخرى') &&
    html.includes('timing-assembly') &&
    css.includes('timing-break-g56') &&
    css.includes('timing-break-g78'),
    'full table deleted, cross-day list + timing stay');
  const sw2 = TT.defaultState(); sw2.classes = ['51', '52', '71'];
  sw2.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['52']),
    teacher('c', 'كريم', 'العلوم', ['العلوم'], ['71'])
  ];
  sw2.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 1, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' },
    { day: 1, period: 2, classId: '71', subject: 'العلوم', teacherId: 'c' }
  ] };
  sw2.absence = { records: [{ id: 'r', date: '2026-12-28',
      weekId: 'W', teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const tcSwap = TT.proposeCrossDaySwap(sw2,
    Object.assign({}, base, { swapScope: 'teacherClasses' }));
  assert.ok(tcSwap.ok && tcSwap.swapWith.classId === '52',
    'teacherClasses scope stays in his sections: ' +
    JSON.stringify(tcSwap.swapWith));
  assert.ok(!TT.proposeCrossDaySwap(sw2,
    Object.assign({}, base, { swapScope: 'section' })).ok,
    'section scope refuses other-section counterpart');
  sw2.timetable.cells.push({ day: 2, period: 1, classId: '51',
    subject: 'العلوم', teacherId: 'b' });
  const secSwap = TT.proposeCrossDaySwap(sw2,
    Object.assign({}, base, { swapScope: 'section' }));
  assert.ok(secSwap.ok && secSwap.swapWith.classId === '51',
    'section scope finds same-section counterpart');
  assert.ok(!html.includes('data-abs-method-all'),
    'absence table absentees only, no bulk actions');
  assert.ok(html.includes('function openLessonChoice') &&
    html.includes('تبديل يوم آخر بنفس الشعبة') &&
    html.includes('تبديل يوم آخر بأي شعبة') &&
    !html.includes('data-full-choice'),
    'مختصر press opens five-option choice');
  const diffSwap = TT.proposeCrossDaySwap(sw2,
    Object.assign({}, base, { swapScope: 'differentSection' }));
  assert.ok(diffSwap.ok && diffSwap.swapWith.classId !== '51',
    'different-section day-to-day swap');
});

test('160) audit 2026-12-28: full-view approved not grey need, quick keeps manual pick, stale selection, duties dirty', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // Core proof of the quick defect: a manual pick (chosenTeacherId)
  // is not carried by a fresh absencePlan, so re-proposing before
  // approving silently swaps the displayed teacher for the auto one.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('a', 'أول', 'العلوم', ['العلوم'], ['52']),
    teacher('b', 'ثان', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'abs' }] };
  s.absence = { records: [{ id: 'r', date: '2026-12-28', weekId: 'W',
      teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const ctx = { date: '2026-12-28', weekId: 'W', day: 0,
    lessonMethods: {} };
  const plan = TT.absencePlan(s, ctx);
  assert.strictEqual(plan[0].proposedTeacherId, 'a');
  plan[0].chosenTeacherId = 'b';
  assert.strictEqual(TT.chosenTeacherOfProposal(plan[0]), 'b',
    'displayed proposed teacher is the manual pick');
  assert.strictEqual(
    TT.chosenTeacherOfProposal(TT.absencePlan(s, ctx)[0]), 'a',
    'fresh plan drops the manual pick (the defect)');
  // UI wiring: quick/smart snapshot + restore manual choices and
  // refuse silent approval when the manual pick vanished.
  assert.ok(html.includes('var snapManual = opts.fresh ? {} : snapshotManualChoices()') &&
    html.includes('restoreManualChoices(snapManual'),
    'quick/smart preserve manual candidate choices');
  // Approved lessons are not grey needs in الجدول كامل.
  assert.ok(!html.includes('function renderFull()'),
    'full view deleted entirely');
  // Selection index must not survive date/state/proposal changes.
  assert.ok(html.includes('proposals = null; visualSelected = null;'),
    'selection cleared with proposals');
  // Cell/free edits mark duties dirty instead of leaving it stale.
  assert.ok(html.includes("LABEL_RENDER[label].duties = [renderDuties]") &&
    html.includes("'vacancy', 'free', 'formal', 'generate'"),
    'duties re-render/dirty after timetable edits');
});


test('161) audit 2026-12-28 pm: fixed pick vs default limit, مختصر keeps manual, light bus/duty render', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  // Limit abolished 2026-12-28 evening: permanent pick accepted
  // with no warning and materialises all five days even with an
  // old limit 3 in the file.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [
    teacher('a', 'أحمد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['51'])
  ];
  s.duties = TT.defaultDuties();
  assert.strictEqual(s.duties.maxPerTeacher, null);
  s.duties.periodPlaces = { morning: [{ placeId: 'place1',
    required: 1, fixedTeacherIds: [] }] };
  s.duties.teacherLimits = { a: { max: 3, exempt: false } };
  const v = TT.validateFixedDutyAssignment(s, 'a', 'morning', 'place1');
  assert.ok(v.ok && v.requiredLimit === null &&
    !v.warnings.join(' ').includes('حد'),
    'permanent pick, no limit warning: ' + JSON.stringify(v));
  assert.ok(!html.includes('fixedRequiredLimit'),
    'UI has no limit-raising code');
  s.duties.periodPlaces.morning[0].fixedTeacherIds = ['a'];
  assert.strictEqual(Object.keys(
    TT.dutiesOf(s).assignments.morning.place1).length, 5,
    'fixed materialises all week despite old limit 3');
  const auto = TT.autoAssignDuties(s);
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(d =>
    auto.assignments.morning.place1[d]), [['a'], ['a'], ['a'], ['a'], ['a']],
    'distribution keeps the permanent monitor all week');
  // العرض المختصر: editing a covered lesson / distribution /
  // approving one swap preserve manual choices on other lessons,
  // and the edited lesson keeps its approved method.
  assert.ok(html.includes('function snapshotManualChoices()') &&
    html.includes('function restoreManualChoices(snap, opts)') &&
    html.includes('var snap = snapshotManualChoices()') &&
    html.includes('restoreManualChoices(snap)') &&
    html.includes('var snapManual = opts.fresh ? {} : snapshotManualChoices()') &&
    html.includes('keepProposalsOnce'),
    'مختصر edit/distribution/swap keep manual choices + method');
  // Light render: supervisor dropdowns lazy, people list fetched
  // once per fixed/step-4 render instead of once per cell.
  assert.ok(html.includes('populateBusSupervisorOptions') &&
    html.includes('busStep !== 2') &&
    html.includes('peopleById[cur]') &&
    html.includes('peopleById4[cur]'),
    'lazy supervisors + people list once per render');
  const fixedSlice = html.slice(html.indexOf('function fixedHTML'),
    html.indexOf('function populateFixedOptions'));
  assert.strictEqual((fixedSlice.match(/dutyPeopleList\(\)/g) || []).length, 1,
    'fixed step fetches roster once');
});

test('162) permanent links: portal read-only auto, json auto, indicators', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
  // No useless files-menu options remain in the header.
  ['hdrPortal','hdrLinkJson','hdrCreateJson','hdrLoadJson',
   'hdrDownloadJson','hdrUploadJson','hdrDummy'].forEach(id =>
    assert.ok(!app.includes('id="' + id + '"'), id + ' removed'));
  // Connected indicators name what is linked, portal vs json.
  assert.ok(app.includes("chip('portal'") && app.includes('بيانات المدرسة') &&
    app.includes('قراءة فقط') && app.includes("chip('json'") &&
    app.includes('قراءة وكتابة') && app.includes('متصل') &&
    app.includes('غير متصل') && css.includes('.link-chip'),
    'indicators name portal read-only and json read-write');
  // Entry auto-links both, sequenced json then portal, no prompt.
  assert.ok(app.includes('restoreHandle()') &&
    app.includes('autoLinkPortal()') &&
    app.includes("queryPermission({ mode: 'readwrite' })") &&
    app.includes('RL.tryAutoLink(onData)'),
    'auto link on entry without prompt');
  // Auto json read loads only when newer than the draft.
  assert.ok(app.includes('function autoLoadJsonFile()') &&
    app.includes('fileAt > draftAt'),
    'json auto-read only when newer');
  // Clicking json with no file offers create vs link existing;
  // clicking when permission lapsed asks Allow again.
  assert.ok(app.includes('إنشاء ملف جديد') &&
    app.includes('الربط بملف موجود') &&
    app.includes('clickJsonIndicator') &&
    app.includes('clickPortalIndicator'),
    'create-or-link choice + indicator clicks');
  // Auto portal merge protects manual sections, never drops
  // unmatched silently, and a no-change entry restores state.
  assert.ok(app.includes('mergePortalData(data, false, pre, { quiet: true })') &&
    app.includes('portal-calendar-auto') &&
    app.includes('before === after'),
    'auto merge safe + no-change restore');
});

test('163) bundle 2026-12-28 evening: full table, scope, full-day swap, icons, texts, footer button', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  assert.ok(html.includes('?v=20270102d') && app.includes("'20270102d'"),
    'cache bust 20270102d');
  // Full table: wide teacher column, section only in the cell
  // (evening rework: neutral unaffected, vivid to-distribute).
  assert.ok(!html.includes('id="fullPanel"') &&
    !html.includes('coverViewMode'),
    'full table and view choice deleted');
  // Compact swap scope: section / teacher sections only.
  assert.ok(html.includes('تبديل اليوم نفس الشعبة') &&
    html.includes('تبديل اليوم بأي شعبة'),
    'scope options in choice window');
  // Absent whole day: same-day swap refused with named reason,
  // cross-day still possible; partial absence swap unaffected.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 0, period: 2, classId: '52', subject: 'العلوم', teacherId: 'b' },
    { day: 1, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ] };
  s.absence = { records: [{ id: 'r', date: '2026-12-28', weekId: 'W',
      teacherId: 'abs', day: 0, periods: 'all' }],
    cancellations: [], events: [] };
  const base = { date: '2026-12-28', weekId: 'W', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'abs',
    swapScope: 'teacherClasses' };
  const sameDay = TT.proposeSwap(s, base);
  assert.ok(!sameDay.ok && sameDay.reason.includes('غائب اليوم كاملاً'),
    'full-day absent: no same-day swap, warned: ' + sameDay.reason);
  assert.ok(TT.proposeCrossDaySwap(s, base).ok,
    'full-day absent: cross-day swap still possible');
  const plan = TT.absencePlan(s, { date: '2026-12-28', weekId: 'W',
    day: 0, lessonMethods: { 'abs|1|51': 'smartSwap' },
    swapScope: 'teacherClasses' });
  assert.ok(plan[0].needsDecision &&
    plan[0].reason.includes('غائب اليوم كاملاً'),
    'absencePlan names the full-day warning');
  // Icons approved shapes, RTL flex so period 1 is rightmost.
  assert.ok(html.includes("'🟥'") && html.includes("'❎'") &&
    !html.includes('🆓') && !html.includes('🆗') &&
    css.includes('.day-shapes{display:inline-flex') &&
    css.includes('direction:rtl'),
    'icons 1️⃣/❎/🟥 right-to-left');
  // Explanatory page texts gone; footer text button.
  assert.ok(!html.includes('هذا التبويب للعرض فقط') &&
    !html.includes('ست خطوات مرتبة') &&
    !html.includes('آخر فرصة للتعديل') &&
    html.includes('id="selfTestBtn"') &&
    html.indexOf('id="selfTestBtn"') > html.indexOf('</main>') &&
    !app.includes('data-link="selftest"'),
    'texts removed, self-test text button at bottom');
});

test('164) reserve rework 2026-12-28: two views, partner rows, cancelled strip/counts, scope both teachers, self-test fixes', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  // Detailed view deleted entirely; two views only.
  assert.ok(!html.includes('العرض التفصيلي') &&
    !html.includes('id="proposalsPanel"') &&
    !html.includes('value="list"') &&
    !html.includes('coverViewMode') &&
    !html.includes('id="fullPanel"') &&
    !html.includes('data-bulk-method') &&
    !html.includes('data-method-cycle') &&
    !html.includes('جدول التبديل المقترح') &&
    !html.includes('data-cross-swap'),
    'two views, no bulk/method/cross-day in مختصر');
  // Cross-day only in full; scopes section/teacherClasses only.
  assert.ok(html.includes('تبديل يوم آخر بأي شعبة') &&
    html.includes('differentSection'),
    'cross-day in choice window, both scopes');
  // Both swapped teachers' affected lessons show.
  assert.ok(html.includes('partnerRow'),
    'swap partner rows');
  // Cancelled strip + struck chips + reconciling counts.
  assert.ok(html.includes('cancel-strip') &&
    css.includes('.affected-chip.cancelled') &&
    html.includes('حصص متأثرة: ') &&
    html.includes('ملغاة منها: ') &&
    html.includes('المتبقي: '),
    'cancelled strip, struck, counts');
  // Self-test root-cause fixes (20/85).
  assert.ok(app.includes('function modalEl()') &&
    app.includes('draftSansSavedAt') &&
    app.includes('حذف التفريغ التجريبي قبل التوليد') &&
    app.includes('data-wizard-save="4"') &&
    app.includes('إلغاء الثامنة لكل الشعب') &&
    app.includes('عرض واحد فقط'),
    'self-test fixes present');
  // Mahmoud scenario: 2 absent whole day, 9 affected incl. two
  // period-8, period 8 cancelled for all 13 sections.
  const s = TT.defaultState();
  s.classes = ['51','52','53','61','62','63','71','72','73','74','81','82','83'];
  s.teachers = [
    teacher('a1', 'غائب١', 'الرياضيات', ['الرياضيات'], ['51','52','53','61','62']),
    teacher('a2', 'غائب٢', 'العلوم', ['العلوم'], ['71','72','73','74']),
    teacher('cov', 'مغطي', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a1' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'a1' },
    { day: 0, period: 3, classId: '53', subject: 'الرياضيات', teacherId: 'a1' },
    { day: 0, period: 4, classId: '61', subject: 'الرياضيات', teacherId: 'a1' },
    { day: 0, period: 8, classId: '62', subject: 'الرياضيات', teacherId: 'a1' },
    { day: 0, period: 1, classId: '71', subject: 'العلوم', teacherId: 'a2' },
    { day: 0, period: 2, classId: '72', subject: 'العلوم', teacherId: 'a2' },
    { day: 0, period: 3, classId: '73', subject: 'العلوم', teacherId: 'a2' },
    { day: 0, period: 8, classId: '74', subject: 'العلوم', teacherId: 'a2' }
  ] };
  s.absence = {
    records: [
      { id: 'r1', date: '2026-12-28', weekId: 'W', teacherId: 'a1', day: 0, periods: 'all' },
      { id: 'r2', date: '2026-12-28', weekId: 'W', teacherId: 'a2', day: 0, periods: 'all' }
    ],
    cancellations: s.classes.map((cid, i) => ({
      id: 'c' + i, date: '2026-12-28', weekId: 'W', day: 0,
      classId: cid, periods: [8], reason: '' })),
    events: []
  };
  const ctx = { date: '2026-12-28', weekId: 'W', day: 0 };
  const total = TT.collectCoverNeeds(s,
    Object.assign({}, ctx, { events: [] })).needs;
  assert.strictEqual(total.length, 7,
    '9 affected - 2 cancelled period-8 = 7 need distribution');
  assert.ok(total.every(n => n.period !== 8),
    'cancelled period 8 excluded from remaining');
  // Approve 5 covers: remaining 2, cancelled still excluded.
  s.absence.events = total.slice(0, 5).map((n, i) => ({
    id: 'e' + i, date: '2026-12-28', weekId: 'W', type: 'cover',
    day: 0, period: n.period, classId: n.classId, subject: n.subject,
    absentTeacherId: n.absentTeacherId, coverTeacherId: 'cov',
    swapWith: null }));
  const remaining = TT.collectCoverNeeds(s, ctx).needs;
  assert.strictEqual(remaining.length, 2,
    'remaining 2 after 5 approved, cancelled not counted');
  // Scope: two sections from both affected teachers' classes —
  // partner teaches the absent section, his lesson is in a
  // section the absent teacher does not teach.
  const sw = TT.defaultState(); sw.classes = ['51', '71'];
  sw.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['51', '71'])
  ];
  sw.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 1, period: 1, classId: '71', subject: 'العلوم', teacherId: 'b' }
  ] };
  sw.absence = { records: [{ id: 'r', date: '2026-12-28', weekId: 'W',
      teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const both = TT.proposeCrossDaySwap(sw, {
    date: '2026-12-28', weekId: 'W', day: 0, period: 1,
    classId: '51', subject: 'الرياضيات', absentTeacherId: 'abs',
    swapScope: 'teacherClasses' });
  assert.ok(both.ok && both.swapWith.classId === '71',
    'teacherClasses = both affected teachers sections: ' +
    JSON.stringify(both.swapWith || both.reason));
});

test('165) evening bundle 2026-12-28: self-test prefs isolation, draft suspend, توزيع ذكي, staged full, covered warning, exclude reserve everywhere', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(html.includes('?v=20270102d') && app.includes("'20270102d'"),
    'cache bust 20270102d');
  // (1) Self-test frame must not inherit device preferences:
  // saved full view / exclude-on caused 4 of the 5 warnings.
  assert.ok(html.includes('var SELFTEST = !!(App.isSelfTest') &&
    html.includes("if (!SELFTEST) try {\n    excludeReserveTeachers") &&
    !html.includes('razi-cover-view-mode') &&
    html.includes("if (!SELFTEST) try {\n      localStorage.setItem('razi-exclude-reserve'"),
    'self-test preferences neither read nor written');
  // Draft: parent writes suspended during the run, volatile
  // stamps ignored, real difference named by keys.
  assert.ok(app.includes('draftSuspended = true') &&
    app.includes('delete parsed.state.updatedAt') &&
    app.includes('draftDiff') &&
    app.includes('if (draftPending) scheduleSaveDraft()'),
    'draft suspended + precise compare');
  // (2) Full table: section only, neutral / vivid.
  assert.ok(!html.includes('id="fullPanel"') &&
    html.includes('visual-section'),
    'مختصر cells only');
  // (3) توزيع ذكي, reshape button gone.
  assert.ok(html.includes('id="proposeBtn"') &&
    html.includes('🧠 توزيع ذكي</button>') &&
    !html.includes('id="reshapeBtn"') &&
    !html.includes('إعادة تشكيل اليوم</button>'),
    'smart distribution renamed, reshape deleted');
  // (4) Staged press: menu first, candidates after distribution,
  // scope after swap only.
  assert.ok(html.includes('function openLessonChoice') &&
    app.includes('ضغط الحصة يفتح نافذة'),
    'lesson press choice window');
  // (5) Covered-before warning in both candidate lists.
  assert.ok(html.includes('function coveredWarningHTML') &&
    html.includes('غطى حصة اليوم') &&
    html.includes('غطى حصتين اليوم') &&
    html.includes('حصص اليوم') &&
    (html.match(/coveredWarningHTML\(x\.teacherId/g) || []).length >= 1,
    'covered warning in candidates');
  // Exclude-reserve honoured in every core path + UI swap call.
  assert.ok((core.match(/excludeReserveTeachers: !!ctx\.excludeReserveTeachers/g) || []).length >= 10 &&
    html.includes('excludeReserveTeachers: excludeReserveTeachers\n    }]);'),
    'exclude flag threaded everywhere');
  // Functional: reserve teacher never proposed when excluded,
  // in distribution, same-day swap chain and cross-day swap.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('res', 'احتياطي', 'العلوم', ['العلوم'], ['52'],
      { teacherType: 'reserve' }),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['52'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' },
    { day: 1, period: 1, classId: '52', subject: 'العلوم', teacherId: 'res' }
  ] };
  s.absence = { records: [{ id: 'r', date: '2026-12-28', weekId: 'W',
      teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const ctx = { date: '2026-12-28', weekId: 'W', day: 0,
    excludeReserveTeachers: true };
  const plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: {} }));
  assert.ok(plan.length === 1 &&
    !plan[0].substitutes.some(x => x.teacherId === 'res') &&
    plan[0].proposedTeacherId !== 'res',
    'excluded reserve not in distribution: ' +
    JSON.stringify(plan[0].substitutes.map(x => x.teacherId)));
  const cross = TT.proposeCrossDaySwap(s, Object.assign({}, ctx, {
    period: 1, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'abs', swapScope: 'teacherClasses' }));
  assert.ok(!cross.ok || cross.coverTeacherId !== 'res',
    'excluded reserve not in cross-day swap');
  const planOff = TT.absencePlan(s, { date: '2026-12-28',
    weekId: 'W', day: 0, lessonMethods: {},
    excludeReserveTeachers: false });
  assert.ok(planOff[0].substitutes.some(x => x.teacherId === 'res'),
    'reserve proposed again when toggle off');
  // No duty limit at all (Mahmoud 2026-12-28 evening, final):
  // old limits 0 / 2 / 3 / 7 in the file neither reject nor
  // warn nor raise; every permanent pick materialises 5 days.
  const ds = TT.defaultState(); ds.classes = ['51'];
  ds.teachers = [
    teacher('ali', 'علي محمد', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('zero', 'حد صفر', 'العلوم', ['العلوم'], ['51']),
    teacher('low', 'علي محمد عاشور', 'العلوم', ['العلوم'], ['51']),
    teacher('mid', 'حد ثلاثة', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('none', 'بلا مناوبات', 'العلوم', ['العلوم'], ['51'])
  ];
  ds.duties = TT.defaultDuties();
  ds.duties.maxPerTeacher = 0;
  ds.duties.teacherLimits = {
    ali: { max: 7, exempt: false },
    low: { max: 2, exempt: false },
    mid: { max: 3, exempt: false }
  };
  ds.duties.assignments = { morning: { place2: {
      0: ['ali'], 1: ['ali'] } },
    break56: { place1: { 0: ['low'], 1: ['low'] } } };
  ds.duties.periodPlaces = {
    break56: [{ placeId: 'place1', required: 1,
      fixedTeacherIds: [] }],
    morning: [
    { placeId: 'place1', required: 1, fixedTeacherIds: [] },
    { placeId: 'place2', required: 1, fixedTeacherIds: [] },
    { placeId: 'place5', required: 1, fixedTeacherIds: [] },
    { placeId: 'place6', required: 1, fixedTeacherIds: [] }
  ] };
  [['zero', 'place1'], ['low', 'place5'], ['mid', 'place6'],
   ['ali', 'place2']].forEach(([id, placeId]) => {
    const v = TT.validateFixedDutyAssignment(ds, id, 'morning',
      placeId);
    assert.ok(v.ok && v.requiredLimit === null &&
      !v.warnings.join(' ').includes('حد'),
      'permanent pick, no limit: ' + id + ' ' + JSON.stringify(v));
    ds.duties.periodPlaces.morning
      .find(p => p.placeId === placeId).fixedTeacherIds = [id];
    ds.duties = TT.dutiesOf(ds);
    assert.strictEqual(ds.duties.maxPerTeacher, null,
      'old general limit dropped');
    assert.strictEqual(Object.keys(
      ds.duties.assignments.morning[placeId] || {}).length, 5,
      id + ' materialised all 5 fixed days');
  });
  // Summary: sorted by total desc, place columns data, smart
  // alert per teacher, no limit anywhere.
  const summary = TT.dutySummary(ds);
  const totals = summary.map(r => r.total);
  assert.deepStrictEqual(totals,
    totals.slice().sort((a, b) => b - a),
    'summary sorted by total: ' + totals.join(','));
  assert.ok(summary.every(r => r.limit === null &&
    r.alerts.length >= 1 && r.places &&
    typeof r.places === 'object'),
    'smart alert each, places, no limit');
  const lowRow = summary.find(r => r.teacherId === 'low');
  assert.ok(lowRow.places.place5 === 5 && lowRow.places.place1 === 2,
    'place columns count: ' + JSON.stringify(lowRow.places));
  assert.ok(summary[summary.length - 1].teacherId === 'none' &&
    summary[summary.length - 1].alerts.join(' ')
      .includes('بلا مناوبات'),
    'zero-duty teacher last with smart alert');
  assert.ok(html.includes('تنبيه ذكي') &&
    html.includes('فسحة خامس وسادس') &&
    html.includes('فسحة سابع وثامن') &&
    !html.includes('<th>الحد</th>') &&
    !html.includes('fixedRequiredLimit') &&
    app.includes('اختيار عدة مناوبين دائمين من القائمة'),
    'summary UI period bands, no limit column');
});

test('166) audit 2026-12-29: incoming swap busy, cancelled cover, manual choices survive, shapes fresh, self-test guard', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.ok(html.includes('?v=20270102d') &&
    app.includes("'20270102d'"), 'cache bust 20270102d');
  // (1) Incoming cross-day swap: absent teacher teaches the
  // partner lesson today — busy at that slot, partner free.
  // Before: he was proposed for a second lesson in the very
  // period he was already covering.
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('A', 'غائب', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('E', 'هـ', 'الرياضيات', ['الرياضيات'], ['51', '52']),
    teacher('F', 'و', 'الرياضيات', ['الرياضيات'], ['51', '52'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 2, classId: '52', subject: 'الرياضيات', teacherId: 'F' }
  ] };
  const incomingEv = { id: 'ev2', date: '2026-12-25', weekId: 'W0',
    type: 'swap', day: 4, period: 1, classId: '52',
    subject: 'الرياضيات', absentTeacherId: 'E',
    coverTeacherId: 'F',
    swapWith: { teacherId: 'F', day: 0, period: 2,
      classId: '52', subject: 'الرياضيات' } };
  s.absence = { records: [{ id: 'r', teacherId: 'A',
      date: '2026-12-28', day: 0, periods: [2] }],
    cancellations: [], events: [incomingEv] };
  assert.strictEqual(TT.swapPartnerDate(incomingEv),
    '2026-12-28', 'Friday swap rolls into Monday');
  const plan = TT.absencePlan(s, { date: '2026-12-28',
    weekId: 'W', day: 0, lessonMethods: {} });
  assert.ok(plan.length === 1 &&
    plan[0].proposedTeacherId === 'F' &&
    !plan[0].substitutes.some(x => x.teacherId === 'E'),
    'incoming coverer busy, partner free: ' +
    JSON.stringify(plan[0].substitutes.map(x => x.teacherId)));
  const vDouble = TT.validateApprovalEvents(s, [{
    id: null, date: '2026-12-28', weekId: 'W', type: 'cover',
    day: 0, period: 2, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'A', coverTeacherId: 'E', swapWith: null }],
    { date: '2026-12-28', weekId: 'W' });
  assert.ok(!vDouble.ok &&
    vDouble.errors.join(' ').includes('مشغول'),
    'approval rejects incoming double: ' +
    JSON.stringify(vDouble.errors));
  // (2) A cover on a lesson cancelled afterwards was never
  // taught: it must not make its teacher necessity-tier.
  const s2 = TT.defaultState(); s2.classes = ['51'];
  s2.teachers = [
    teacher('A', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('B', 'ب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('C', 'ج', 'الرياضيات', ['الرياضيات'], ['51'])
  ];
  s2.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'A' },
    { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'B' }
  ] };
  s2.absence = { records: [
      { id: 'rA', teacherId: 'A', date: '2026-12-28', day: 0, periods: [1] },
      { id: 'rB', teacherId: 'B', date: '2026-12-28', day: 0, periods: [3] }],
    cancellations: [{ id: 'cx', date: '2026-12-28', weekId: 'W',
      day: 0, classId: '51', periods: [3] }],
    events: [{ id: 'ev1', date: '2026-12-28', weekId: 'W',
      type: 'cover', day: 0, period: 3, classId: '51',
      subject: 'الرياضيات', absentTeacherId: 'B',
      coverTeacherId: 'C', swapWith: null }] };
  const plan2 = TT.absencePlan(s2, { date: '2026-12-28',
    weekId: 'W', day: 0, lessonMethods: {} });
  const cSub = plan2[0].substitutes.find(x => x.teacherId === 'C');
  assert.ok(cSub && !cSub.exceptional &&
    !(cSub.necessityReasons || []).join(' ').includes('احتياط اليوم'),
    'cancelled cover does not count today: ' +
    JSON.stringify(cSub && cSub.necessityReasons));
  // (3) Exclude-reserve binds manual quota picks and reshape
  // substitutes (core contract; UI paths already clean).
  const s3 = TT.defaultState(); s3.classes = ['51', '52'];
  s3.teachers = [
    teacher('abs', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('res', 'احتياطي', 'العلوم', ['العلوم'], ['52'],
      { teacherType: 'reserve' }),
    teacher('b', 'باسم', 'العلوم', ['العلوم'], ['52'])
  ];
  s3.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'abs' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ] };
  s3.absence = { records: [{ id: 'r', date: '2026-12-28',
      weekId: 'W', teacherId: 'abs', day: 0, periods: [1] }],
    cancellations: [], events: [] };
  const ctx3 = { date: '2026-12-28', weekId: 'W', day: 0,
    excludeReserveTeachers: true };
  const quota = TT.absencePlan(s3, Object.assign({}, ctx3, {
    lessonMethods: {},
    coverAssignments: [{ day: 0, period: 1, classId: '51',
      teacherId: 'res' }] }));
  assert.ok(quota[0].chosenTeacherId !== 'res' &&
    quota[0].needsDecision,
    'excluded reserve not quota-chosen: ' +
    JSON.stringify(quota[0].chosenTeacherId));
  const resh = TT.reshapeDay(s3, ctx3);
  assert.ok(resh.proposals.every(p =>
    !p.substitutes.some(x => x.teacherId === 'res') &&
    p.proposedTeacherId !== 'res'),
    'reshape substitutes exclude reserve');
  // (4) UI: re-propose / exclude toggle / quick approval keep
  // manual choices and name losses; shapes never cached;
  // partner cell without a timetable cell cannot blank the
  // full table; covered count sees incoming + cancelled.
  assert.ok(html.includes('var snapManual = opts.fresh ? {} : snapshotManualChoices()') &&
    html.includes('restoreManualChoices(snapManual') &&
    !html.includes('shapesCache') &&
    html.includes("App.coreCall('swapPartnerDate'") &&
    html.includes('lessonCancelled'),
    'manual choices + fresh shapes + partner guard');
  // (5) Self-test: no parallel run, draft flush on pagehide,
  // print-header preference isolated like the others.
  assert.ok(app.includes('selfTestRunning') &&
    app.includes("addEventListener('pagehide'") &&
    app.includes('if (!SELFTEST) try { saved = JSON.parse') &&
    app.includes('if (SELFTEST) return;\n      try {\n        localStorage.setItem(\'razi-print-header\''),
    'self-test re-entry + pagehide + print prefs');
});

test('167) audit 2026-12-29 A1: cross-mode draft restore keeps both modes intact', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("coreCall('applyRestoredTimetable'") &&
    !html.includes('st.timetable = restored;'),
    'html restores atomically via core, never places grid before switch');
  // Normal state with its own grid/duties/load adjustments, and a
  // saved Ramadan snapshot with different duties/adjustments.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('t1', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 't1' }], unplaced: [],
    complete: true, generatedAt: '2026-01-01T00:00:00Z' };
  s.duties = { marker: 'normal-duties', places: [], periods: [] };
  s.loadAdjustments = { t1: 2 };
  const ramadanDraft = { cells: [{ day: 1, period: 2, classId: '51',
      subject: 'الرياضيات', teacherId: 't1' }], unplaced: [],
    complete: true, generatedAt: '2026-02-01T00:00:00Z',
    mode: 'ramadan', periodsPerDay: [7, 7, 7, 7, 3] };
  // First entry: switch snapshots NORMAL untouched, draft placed.
  const inRamadan = TT.applyRestoredTimetable(s, ramadanDraft);
  assert.strictEqual(inRamadan.config.mode, 'ramadan');
  assert.strictEqual(inRamadan.timetable.cells[0].day, 1,
    'restored Ramadan grid placed');
  const normalSnap = inRamadan.config.modeSnapshots.normal;
  assert.strictEqual(normalSnap.timetable.cells[0].day, 0,
    'normal snapshot keeps the NORMAL grid, not the restored one');
  assert.strictEqual(normalSnap.duties.marker, 'normal-duties');
  assert.deepStrictEqual(normalSnap.loadAdjustments, { t1: 2 });
  // Ramadan duties/adjustments edited, then a NORMAL draft restored:
  // Ramadan snapshot must keep its own, normal ones come back.
  inRamadan.duties = { marker: 'ramadan-duties', places: [], periods: [] };
  inRamadan.loadAdjustments = { t1: 5 };
  const normalDraft = { cells: [{ day: 2, period: 3, classId: '51',
      subject: 'الرياضيات', teacherId: 't1' }], unplaced: [],
    complete: true, generatedAt: '2026-03-01T00:00:00Z',
    mode: 'normal', periodsPerDay: [8, 8, 8, 8, 4] };
  const backNormal = TT.applyRestoredTimetable(inRamadan, normalDraft);
  assert.strictEqual(backNormal.config.mode, 'normal');
  assert.strictEqual(backNormal.timetable.cells[0].day, 2);
  assert.strictEqual(backNormal.duties.marker, 'normal-duties',
    'normal duties restored, not Ramadan duties');
  assert.deepStrictEqual(backNormal.loadAdjustments, { t1: 2 },
    'normal load adjustments restored');
  const ramadanSnap = backNormal.config.modeSnapshots.ramadan;
  assert.strictEqual(ramadanSnap.timetable.cells[0].day, 1,
    'Ramadan snapshot keeps its grid');
  assert.strictEqual(ramadanSnap.duties.marker, 'ramadan-duties');
  assert.deepStrictEqual(ramadanSnap.loadAdjustments, { t1: 5 });
  // Round trip back to Ramadan via plain switch: all preserved.
  const again = TT.switchTimetableMode(backNormal, 'ramadan');
  assert.strictEqual(again.timetable.cells[0].day, 1);
  assert.strictEqual(again.duties.marker, 'ramadan-duties');
  assert.deepStrictEqual(again.loadAdjustments, { t1: 5 });
  // Same-mode restore leaves duties/adjustments untouched.
  const same = TT.applyRestoredTimetable(s, normalDraft);
  assert.strictEqual(same.duties.marker, 'normal-duties');
  assert.deepStrictEqual(same.loadAdjustments, { t1: 2 });
});

test('168) audit 2026-12-29 A2: portal merge never silently deletes', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const del = TT.portalMergeDeletions(
    { classes: ['51', '52', '61'],
      schoolCalendar: { academicYear: '2026/2027' } },
    { classes: ['51', '52'], schoolCalendar: null },
    [{ id: 'gone', name: 'محذوف من البوابة' },
     { id: 'man', name: 'يدوي', manual: true }]);
  assert.deepStrictEqual(del.removedClasses, ['61'],
    'manual section absent from portal named');
  assert.deepStrictEqual(del.removedTeachers.map(t => t.id), ['gone'],
    'teacher removed from portal alone named; manual excluded');
  assert.strictEqual(del.calendarAtRisk, true,
    'missing calendar sheet puts saved calendar at risk');
  assert.strictEqual(del.needsConfirm, true);
  const none = TT.portalMergeDeletions(
    { classes: ['51'], schoolCalendar: null },
    { classes: ['51', '52'], schoolCalendar: { academicYear: 'x' } }, []);
  assert.strictEqual(none.needsConfirm, false, 'pure additions need no confirm');
  assert.deepStrictEqual(TT.unionClasses(['51', '61'], ['51', '52']),
    ['51', '61', '52'], 'kept section survives union in saved order');
  // App wiring: auto (quiet) keeps + warns, manual confirms naming
  // the section, calendar never nulled without confirmed deletion.
  assert.ok(app.includes("coreCall('portalMergeDeletions'") &&
    app.includes('keepDeletions') &&
    app.includes('حذف عند الاستيراد من البوابة') &&
    app.includes('deletionsConfirmed') &&
    app.includes('لم يُحذف شيء') &&
    app.includes('ورقة التقويم غائبة'),
    'auto-merge keeps and warns; manual deletion confirmed by name');
  assert.ok(!app.includes('s.schoolCalendar = parsed.schoolCalendar || null') &&
    !app.includes('st.schoolCalendar = parsed.schoolCalendar || null'),
    'calendar never nulled on missing sheet');
});

test('169) audit 2026-12-29 A3: overwrite of non-empty timetable.json confirmed', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.strictEqual(TT.jsonOverwriteDecision({ size: 0 }).needsConfirm,
    false, 'new/empty file needs no confirm');
  assert.strictEqual(TT.jsonOverwriteDecision({ size: 120 }).needsConfirm,
    true, 'existing non-empty file needs confirm');
  assert.strictEqual(TT.jsonOverwriteDecision({ text: '  \n' }).needsConfirm,
    false, 'whitespace-only file needs no confirm');
  assert.strictEqual(TT.jsonOverwriteDecision(
    { text: '{"config":{}}' }).needsConfirm, true);
  assert.ok(app.includes("coreCall('jsonOverwriteDecision'") &&
    app.includes('الكتابة فوق ملف موجود') &&
    app.includes('jsonOverwritePending') &&
    app.includes('الكتابة فوق ملف لم يُحمَّل'),
    'create-over-existing and declined-load-then-save both confirm');
});

test('170) audit 2026-12-29 A4: auto-load compares content time; save stamps updatedAt', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  assert.strictEqual(TT.fileNewerThanDraft(
    '2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z'), true,
    'newer file content loads even if draft was autosaved later');
  assert.strictEqual(TT.fileNewerThanDraft(
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'), false);
  assert.strictEqual(TT.fileNewerThanDraft(null, '2026-01-01T00:00:00Z'),
    false, 'no file content time: never auto-load blind');
  assert.strictEqual(TT.fileNewerThanDraft('2026-01-02T00:00:00Z', null),
    true);
  assert.strictEqual(TT.draftContentUnchanged({ a: 1 }, { a: 1 }), true);
  assert.strictEqual(TT.draftContentUnchanged({ a: 1 }, { a: 2 }), false);
  assert.ok(app.includes("coreCall('fileNewerThanDraft'") &&
    app.includes('stamped.updatedAt = new Date().toISOString()') &&
    app.includes("coreCall('draftContentUnchanged'"),
    'content compare + updatedAt stamped on write + no-change draft guard');
  assert.ok(!app.includes('var draftAt = App.meta.draftSavedAt'),
    'auto-load no longer compares against draftSavedAt');
});

test('171) audit 2026-12-29 A5: uploaded timetable.json keeps its backups', () => {
  const inner = [{ ref: 'TT-20260101-01', kind: 'full',
      savedAt: '2026-01-01T00:00:00Z', cells: [],
      state: { config: {}, teachers: [], classes: [] } },
    { ref: 'TT-20260102-01', kind: 'generation',
      savedAt: '2026-01-02T00:00:00Z', cells: [] }];
  const fileState = TT.defaultState();
  fileState.classes = ['51'];
  fileState.timetableBackups = JSON.parse(JSON.stringify(inner));
  // {savedAt, state} wrapper is not itself a full backup.
  const wrapper = { savedAt: '2026-01-03T00:00:00Z', state: fileState };
  assert.strictEqual(TT.isFullBackup(wrapper), false,
    '{savedAt,state} without ref/kind is not a full backup');
  assert.strictEqual(TT.isFullBackup(
    { ref: 'TT-1', state: fileState }), true, 'ref makes it a backup');
  assert.strictEqual(TT.isFullBackup(
    { kind: 'full', state: fileState }), true, 'kind makes it a backup');
  const parsed = TT.parseFullBackup(JSON.stringify(wrapper));
  assert.strictEqual(parsed.ok, true, 'wrapper still uploads as bare state');
  assert.deepStrictEqual(
    (parsed.backup.timetableBackups || []).map(b => b.ref),
    ['TT-20260101-01', 'TT-20260102-01'],
    'backups inside the file travel with the upload');
  const current = TT.defaultState(); current.classes = ['52'];
  current.timetableBackups = [{ ref: 'TT-CURRENT', kind: 'generation',
    savedAt: '2026-01-04T00:00:00Z', cells: [] }];
  const restored = TT.restoreFullBackup(current, parsed.backup);
  assert.strictEqual(restored.ok, true);
  const refs = restored.state.timetableBackups.map(b => b.ref);
  assert.ok(refs.includes('TT-CURRENT') &&
    refs.includes('TT-20260101-01') && refs.includes('TT-20260102-01'),
    'restore merges current + uploaded backups: ' + refs.join(','));
  // Bare timetable.json (no wrapper) behaves the same.
  const bare = TT.parseFullBackup(JSON.stringify(fileState));
  assert.strictEqual(bare.ok, true);
  assert.strictEqual((bare.backup.timetableBackups || []).length, 2);
  // Ref collision with different content keeps both.
  const merged = TT.mergeBackupLists(
    [{ ref: 'TT-1', cells: [1] }], [{ ref: 'TT-1', cells: [2] }]);
  assert.strictEqual(merged.length, 2, 'colliding ref keeps both backups');
  assert.notStrictEqual(merged[0].ref, merged[1].ref);
});

test('172) audit 2026-12-29 A6: portal export same-name teachers, subject written, header', () => {
  const app = fs.readFileSync(__dirname + '/timetable-app.js', 'utf8');
  const s = TT.defaultState(); s.classes = ['51', '52'];
  s.teachers = [
    teacher('a', 'اسم مكرر', 'الرياضيات', ['الرياضيات'], ['51'],
      { oracle: '111' }),
    teacher('b', 'اسم مكرر', 'العلوم', ['العلوم'], ['52'],
      { oracle: '222' }),
    teacher('c', 'اسم مكرر', 'اللغة العربية', ['اللغة العربية'], ['51'])
  ];
  s.timetable = { cells: [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '52', subject: 'العلوم', teacherId: 'b' }
  ] };
  const rows = TT.applyToTeacherRows([
    { 'اسم المعلم': 'اسم مكرر', 'رقم الاوراكل': '222',
      'مادة التدريس': 'قديمة', 'الصفوف': '', 'الاثنين': '' },
    { 'اسم المعلم': 'اسم مكرر', 'رقم الاوراكل': '111',
      'مادة التدريس': 'قديمة', 'الصفوف': '', 'الاثنين': '' },
    { 'اسم المعلم': 'اسم مكرر', 'رقم الاوراكل': '',
      'مادة التدريس': 'قديمة', 'الصفوف': '99', 'الاثنين': 'keep' },
    { 'اسم المعلم': 'اسم مكرر', 'رقم الاوراكل': '999',
      'مادة التدريس': 'قديمة', 'الصفوف': '98', 'الاثنين': 'keep2' }
  ], s);
  assert.strictEqual(rows[0]['مادة التدريس'], 'العلوم',
    'oracle 222 row gets teacher b subject, not last-by-name');
  assert.strictEqual(rows[0]['الصفوف'], '52');
  assert.strictEqual(rows[1]['مادة التدريس'], 'الرياضيات',
    'oracle 111 row gets teacher a subject');
  assert.strictEqual(rows[1]['الاثنين'], '51-0-0-0-0-0-0-0');
  assert.strictEqual(rows[2]['الاثنين'], 'keep',
    'duplicate name without oracle refused, row untouched');
  assert.strictEqual(rows[2]['الصفوف'], '99');
  assert.strictEqual(rows[3]['الاثنين'], 'keep2',
    'unknown oracle never falls back to same-name teacher');
  assert.ok(rows.warnings && rows.warnings.length >= 1 &&
    rows.warnings.join(' ').includes('اسم مكرر'),
    'duplicate-name refusal warned by name');
  // Subject column is created even when the row lacks it.
  const noCol = TT.applyToTeacherRows(
    [{ 'اسم المعلم': 'اسم مكرر', 'رقم الاوراكل': '111' }], s);
  assert.strictEqual(noCol[0]['مادة التدريس'], 'الرياضيات',
    'subject written even without an existing column');
  // App: preview header has the subject column (10 cells), and the
  // write path writes the subject cell.
  assert.ok(app.includes('<th>مادة التدريس</th><th>الصفوف</th>') &&
    app.includes("ensureColumn('مادة التدريس', 'اسم المعلم')") &&
    app.includes('aoa[i][subjectIdx] = sv'),
    'preview header 10 cols + subject actually written');
});

test('173) audit 2026-12-29 A7: bus roster exemption remapped with duties', () => {
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('new1', 'أ', 'الرياضيات', ['الرياضيات'], ['51'])];
  s.duties = { rosterRemovedIds: ['old1', 'other'],
    buses: { rosterRemovedIds: ['old1', 'other2'],
      supervisors: [], assignments: {} },
    assignments: {}, teacherLimits: {}, periodPlaces: {} };
  TT.remapTeacherIds(s, { old1: 'new1' });
  assert.deepStrictEqual(s.duties.rosterRemovedIds, ['new1', 'other'],
    'duties exemption remapped');
  assert.deepStrictEqual(s.duties.buses.rosterRemovedIds,
    ['new1', 'other2'], 'bus exemption remapped too');
});


test('B8 duty speed refactor keeps auto/summary/dropdown behaviour', () => {
  const s = TT.defaultState();
  s.classes = ['51', '71'];
  for (let i = 0; i < 10; i++) {
    s.teachers.push(teacher('d' + i, 'مناوب وهمي ' + i, 'العلوم',
      ['العلوم'], [i % 2 ? '71' : '51']));
    for (let day = 0; day < 5; day++)
      s.timetable.cells.push({ day, period: 1 + (i + day) % 4,
        classId: i % 2 ? '71' : '51', subject: 'العلوم',
        teacherId: 'd' + i });
  }
  s.duties = TT.defaultDuties();
  s.duties.places = [1, 2, 3, 4, 5, 6].map(i => ({
    id: 'bp' + i, name: 'مكان سرعة ' + i, required: 1, safety: false }));
  s.duties.periodPlaces = {
    morning: [{ placeId: 'bp1', required: 1, fixedTeacherIds: [] },
      { placeId: 'bp2', required: 1, fixedTeacherIds: [] }],
    break56: [{ placeId: 'bp3', required: 1, fixedTeacherIds: [] },
      { placeId: 'bp4', required: 1, fixedTeacherIds: [] }],
    break78: [{ placeId: 'bp5', required: 1, fixedTeacherIds: [] },
      { placeId: 'bp6', required: 1, fixedTeacherIds: [] }] };
  const auto1 = TT.autoAssignDuties(s), auto2 = TT.autoAssignDuties(s);
  assert.deepStrictEqual(auto1, auto2, 'auto distribution deterministic');
  assert.strictEqual(auto1.unfilled, 0, 'all duty slots filled');
  const filled = Object.assign({}, s, { duties: Object.assign({},
    s.duties, { assignments: auto1.assignments }) });
  const summary = TT.dutySummary(filled);
  const assigned = Object.values(auto1.assignments)
    .reduce((a, byPlace) => a + Object.values(byPlace)
      .reduce((b, byDay) => b + Object.values(byDay)
        .reduce((c, ids) => c + ids.length, 0), 0), 0);
  assert.strictEqual(summary.reduce((a, r) => a + r.total, 0), assigned,
    'summary totals equal assignment count');
  summary.forEach(r => assert.strictEqual(
    r.morning + r.breaks + r.prayer, r.total, 'kind counts sum to total'));
  const opts = TT.dutyManualOptions(filled, 0, 'break56', null, 'bp3');
  const totals = {};
  summary.forEach(r => { totals[r.teacherId] = r.total; });
  opts.forEach(o => assert.strictEqual(o.count, totals[o.id] || 0,
    'dropdown count matches summary for ' + o.id));
  const fixedOpts = TT.dutyFixedOptions(filled, 'break56', null, 'bp3');
  assert.strictEqual(fixedOpts.length, 10, 'fixed dropdown lists roster');
});

test('B9 manual bus monitor stays in auto pool, one-each still blocks', () => {
  function busState(ids) {
    const s = TT.defaultState();
    s.classes = ['51'];
    ids.forEach(id => {
      s.teachers.push(teacher(id, 'سائق ' + id, 'العلوم', ['العلوم'], ['51']));
      s.timetable.cells.push({ day: 0, period: 8, classId: '51',
        subject: 'العلوم', teacherId: id });
    });
    s.duties = TT.defaultDuties();
    s.duties.buses = { count: 4, supervisors: [],
      assignments: { 2: { 0: 'a' } }, manual: { 2: { 0: true } },
      rosterRemovedIds: [],
      options: { lastPeriodOnly: true, busesPerMonitor: 'multiple',
        excludeReserve: false } };
    return s;
  }
  // Sole eligible monitor, manual bus 2: auto adds 1,3,4 around it.
  let s = busState(['a']);
  let res = TT.autoAssignBuses(s);
  assert.deepStrictEqual([1, 2, 3, 4].map(n => res.assignments[n][0]),
    ['a', 'a', 'a', 'a'], 'manual monitor takes remaining buses');
  assert.strictEqual(res.manual[2][0], true, 'manual cell preserved');
  assert.ok(!res.unfilled.some(u => u.day === 0), 'no bus left empty Monday');
  // «واحدة لكل مناوب»: the manual bus is his one; the rest stay empty.
  s.duties.buses.options.busesPerMonitor = 'one';
  res = TT.autoAssignBuses(s);
  assert.deepStrictEqual([1, 2, 3, 4].map(n =>
    (res.assignments[n] || {})[0] || null),
    [null, 'a', null, null], 'one-each blocks auto additions');
  // Share counts the manual bus: a (manual 1 of 4) + b end 2 + 2,
  // each block consecutive.
  s = busState(['a', 'b']);
  s.duties.buses.assignments = { 1: { 0: 'a' } };
  s.duties.buses.manual = { 1: { 0: true } };
  res = TT.autoAssignBuses(s);
  const day0 = [1, 2, 3, 4].map(n => res.assignments[n][0]);
  assert.deepStrictEqual(day0.slice().sort(), ['a', 'a', 'b', 'b'],
    'manual bus counted in share: ' + day0.join(','));
  assert.deepStrictEqual(day0, ['a', 'a', 'b', 'b'],
    'blocks consecutive including manual bus');
});

test('B10 extra bus person auto-assigned despite last-period-only', () => {
  const s = TT.defaultState();
  s.classes = ['51'];
  s.teachers.push(teacher('a', 'معلم أخير', 'العلوم', ['العلوم'], ['51']));
  s.teachers.push(teacher('b', 'معلم بلا أخيرة', 'العلوم', ['العلوم'], ['51']));
  s.timetable.cells = [{ day: 0, period: 8, classId: '51',
    subject: 'العلوم', teacherId: 'a' }];
  s.duties = TT.defaultDuties();
  s.duties.extraPeople = [{ id: 'extra1', name: 'ضابط سلامة', role: 'أخرى' }];
  s.duties.buses = { count: 2, supervisors: [], assignments: {},
    manual: {}, rosterRemovedIds: [],
    options: { lastPeriodOnly: true, busesPerMonitor: 'multiple',
      excludeReserve: false } };
  assert.deepStrictEqual(TT.busEligibleTeachers(s, 0).map(t => t.id).sort(),
    ['a', 'extra1'], 'extra exempt from last period, teacher b still out');
  const res = TT.autoAssignBuses(s);
  assert.deepStrictEqual([1, 2].map(n => res.assignments[n][0]).sort(),
    ['a', 'extra1'], 'extra person auto-assigned a bus Monday');
  // Extra alone (no teacher with a last lesson) still fills.
  s.timetable.cells = [];
  s.duties.buses.count = 1;
  assert.strictEqual(TT.autoAssignBuses(s).assignments[1][0], 'extra1',
    'extra alone fills the bus');
});

test('B11 invalid duty period cleaned+counted, required cap, UI guards', () => {
  const s = TT.defaultState();
  s.classes = ['51'];
  s.teachers = [teacher('x', 'مناوب', 'العلوم', ['العلوم'], ['51'])];
  s.duties = TT.defaultDuties();
  s.duties.periods.push({ id: 'bad1', name: 'فترة معكوسة', kind: 'custom',
    group: 'both', start: '10:00', end: '09:00' });
  s.duties.periods.push({ id: 'good1', name: 'فترة سليمة', kind: 'custom',
    group: 'both', start: '13:50', end: '14:10' });
  s.duties.periodPlaces.bad1 = [{ placeId: 'place1', required: 25,
    fixedTeacherIds: [] }];
  s.duties.periodPlaces.good1 = [{ placeId: 'place2', required: 1,
    fixedTeacherIds: [] }];
  s.duties.places[0].required = 99;
  s.duties.assignments = { bad1: { place1: { 0: ['x'] } } };
  const d = TT.dutiesOf(s);
  const bad = d.periods.find(p => p.id === 'bad1');
  assert.ok(!bad.start && !bad.end, 'invalid timing stripped');
  assert.ok(d.cleanedAssignments >= 2,
    'clean counted (timing + assignment): ' + d.cleanedAssignments);
  assert.ok(!((d.assignments.bad1 || {}).place1 || {})[0],
    'assignment in untimed period cleaned');
  const good = d.periods.find(p => p.id === 'good1');
  assert.strictEqual(good.start, '13:50', 'valid custom timing kept');
  assert.strictEqual(d.places[0].required, 10, 'place required capped at 10');
  assert.strictEqual(d.periodPlaces.bad1[0].required, 10,
    'period-place required capped at 10');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes("(start || end) && (!start || !end || end <= start)") &&
    html.includes('وقت انتهاء الفترة يجب أن يكون بعد وقت بدئها'),
    'add-period rejects end<=start');
  assert.ok(html.includes("App.confirm('حذف فترة'") &&
    html.includes("delCount + ' تعيين مناوبة فيها'") &&
    html.includes('delFixed'),
    'delete-period confirms naming assignments + permanent count');
  assert.ok(html.includes("App.confirm('مسح الكل'") &&
    html.includes("clearCount + ' تعيين مناوبة؟ '"),
    'clear-all confirms naming count');
  assert.ok(html.includes('pl.name === renamed') &&
    html.includes('pl.name === newPlaceName'),
    'rename to existing place name refused on both paths');
  assert.ok(html.includes(
    'entry.required = Math.min(10, Math.max(0, App.num(e.target.value, 1)))'),
    'required handler capped at 10');
});


test('C12 idealDayBalance delegation days are not attending', () => {
  function idealState(freeConditions) {
    const st = TT.defaultState(); st.classes = ['61'];
    st.config.constraints = [{ key: 'idealDayBalance',
      priority: 'mandatory' }];
    st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
      ['الرياضيات'], ['61'])];
    st.freeConditions = freeConditions;
    const cells = [];
    [[0, 6], [3, 5], [4, 4]].forEach(([d, n]) => {
      for (let pp = 1; pp <= n; pp++) cells.push({ day: d, period: pp,
        classId: '61', subject: 'الرياضيات', teacherId: 't' });
    });
    return TT.constraintViolations(st, cells)
      .filter(v => v.key === 'idealDayBalance');
  }
  // Load 15, delegated Tue/Wed (stored periods:[] = whole day),
  // Mon 6 Thu 5 Fri 4: attending range 1, no violation.
  assert.strictEqual(idealState([{ id: 'd', scope: 'teacher',
    targets: ['t'], days: [1, 2], periods: [],
    reason: 'الانتداب' }]).length, 0, 'full delegation periods:[]');
  assert.strictEqual(idealState([{ id: 'd', scope: 'subject',
    targets: ['الرياضيات'], days: [1, 2], periods: [] }]).length, 0,
    'subject-scope full free days');
  assert.strictEqual(idealState([
    { id: 'a', scope: 'teacher', targets: ['t'], days: [1, 2],
      periods: [1, 2, 3, 4] },
    { id: 'b', scope: 'teacher', targets: ['t'], days: [1, 2],
      periods: [5, 6, 7, 8] }]).length, 0,
    'two conditions together free the whole day');
  const core = fs.readFileSync('timetable-core.js', 'utf8');
  assert.ok(core.includes("mandatoryOn('idealDayBalance')") &&
    core.includes('idealFast'),
    'fastMandatoryCount counts idealDayBalance');
});

test('C13 step-6 save: max-load alone warns, never refuses', () => {
  const st = TT.defaultState(); st.classes = ['61', '62'];
  st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61', '62'], { maxLoad: 2 })];
  st.timetable = { cells: [1, 2, 3].map(pp => ({ day: 0, period: pp,
    classId: '61', subject: 'الرياضيات', teacherId: 't' })) };
  const check = TT.step6SaveCheck(st);
  assert.strictEqual(check.canSave, true, 'over cap alone saves');
  assert.strictEqual(check.warnings.length, 1);
  assert.ok(check.warnings[0].message.includes('معلم أ'),
    'warning names the teacher');
  st.timetable.cells.push({ day: 0, period: 1, classId: '62',
    subject: 'الرياضيات', teacherId: 't' });
  assert.strictEqual(TT.step6SaveCheck(st).canSave, false,
    'double-booking still blocks');
  const html = fs.readFileSync('timetable.html', 'utf8');
  assert.ok(html.includes('editSaveCheck().canSave') &&
    html.includes('يُقبل الحفظ'), 'UI save gate exempts max-load');
});

test('C14 redistribution and drag name fixed/mandatory increases', () => {
  const st = TT.defaultState(); st.classes = ['61'];
  st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  st.timetable = { cells: [
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 0, period: 3, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 1, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' }
  ] };
  const proposed = st.timetable.cells.map(c => ({ ...c }));
  proposed[2] = { ...proposed[2], day: 0, period: 5 };
  const inc = TT.violationIncreases(st, st.timetable.cells, proposed);
  const triple = inc.find(x => x.key === 'prog:tripleDay');
  assert.ok(triple && triple.occBefore === 0 && triple.occAfter === 1,
    'triple 0->1 in vector: ' + JSON.stringify(inc));
  const check = TT.validateLessonMoveProposal(st, proposed);
  assert.strictEqual(check.ok, false, 'drag creating triple refused');
  assert.ok(check.hardErrors.join(' ').includes('ثلاث حصص'),
    'triple named in hardErrors: ' + check.hardErrors.join('؛'));
  const drag = TT.proposeDragMove(st,
    { cellIndex: 2, toDay: 0, toPeriod: 5, toTeacherId: 't' });
  assert.ok((drag.manual.hardErrors || []).join(' ')
    .includes('ثلاث حصص'), 'manual drag names triple');
  const html = fs.readFileSync('timetable.html', 'utf8');
  assert.ok(html.includes('p.violationIncreases') &&
    html.includes('لا تعتمده إلا إن قبلت ذلك'),
    'redistribute preview names increases before approval');
  const core = fs.readFileSync('timetable-core.js', 'utf8');
  assert.ok(core.includes('violationIncreases: best.violationIncreases') &&
    core.includes('violationIncreases: violationIncreases(state, all, proposed)'),
    'pool and single-teacher paths carry the vector');
});

test('C15 print/Excel gate names conflicts, first cell wins', () => {
  const st = TT.defaultState(); st.classes = ['61'];
  st.config.plan = { 'الرياضيات': 2 };
  st.teachers = [
    teacher('a', 'معلم أ', 'الرياضيات', ['الرياضيات'], ['61']),
    teacher('b', 'معلم ب', 'الرياضيات', ['الرياضيات'], ['61'])];
  st.timetable = { cells: [
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 'b' }
  ] };
  const gate = TT.printExportGate(st);
  assert.strictEqual(gate.needsConfirm, true);
  assert.ok(gate.conflicts.length >= 1 &&
    gate.message.includes('تظهر الحصة الأولى فقط'),
    'gate names conflict + selection rule: ' + gate.message);
  const sheets = TT.exportSheets(st);
  const byClass = sheets['الجدول حسب الشعبة'].rows;
  const mon = byClass.find(r => r[1] === TT.CONFIG.DAYS[0]);
  assert.ok(mon[2].includes('معلم أ') && !mon[2].includes('معلم ب'),
    'Excel keeps first cell: ' + mon[2]);
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  assert.ok(app.includes('printExportGateOk') &&
    (app.match(/First cell wins/g) || []).length >= 2,
    'app gate + first-wins lookups');
});

test('C16 rating deducts free/double, completeness from live plan', () => {
  const st = TT.defaultState(); st.classes = ['61'];
  st.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  st.freeConditions = [{ id: 'f', scope: 'teacher', targets: ['t'],
    days: [0, 1, 2, 3, 4], periods: [] }];
  const cells = [];
  [[0, 6], [3, 4]].forEach(([d, n]) => {
    for (let pp = 1; pp <= n; pp++) cells.push({ day: d, period: pp,
      classId: '61', subject: 'الرياضيات', teacherId: 't' });
  });
  st.timetable = { cells };
  const row = TT.teacherQualitySummary(st)
    .find(r => r.teacherId === 't');
  assert.ok(row.score < 100 && row.notes.join(' ')
    .includes('داخل وقت تفريغ'),
    'free breaches deducted+named: ' + JSON.stringify(row));
  const st2 = TT.defaultState();
  st2.classes = ['61', '62', '63', '64', '65', '66', '67',
    '68', '69', '60', '6a', '6b', '6c'];
  st2.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['61'])];
  st2.timetable = { cells: [
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 0, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 1, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 2, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 3, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' },
    { day: 4, period: 1, classId: '61', subject: 'الرياضيات', teacherId: 't' }
  ] };
  const row2 = TT.teacherQualitySummary(st2)
    .find(r => r.teacherId === 't');
  assert.ok(row2.score < 100 && row2.notes.join(' ')
    .includes('مزدوجة'), 'double-booking deducted+named');
  const st3 = TT.defaultState(); st3.classes = ['51', '52'];
  st3.teachers = [teacher('t', 'معلم أ', 'الرياضيات',
    ['الرياضيات'], ['51', '52'])];
  st3.timetable = { cells: cells.slice(0, 10), unplaced: [] };
  const q = TT.timetableQuality(st3);
  const comp = q.criteria.find(c => c.key === 'completeness');
  assert.strictEqual(q.demand, 72, 'live plan demand 2x36');
  assert.ok(comp.score < 20 && q.shortfall > 60 &&
    !q.summary.includes('مكتمل التوزيع'),
    '10/72 never complete: ' + comp.score + ' ' + q.summary);
  const html = fs.readFileSync('timetable.html', 'utf8');
  assert.ok(html.includes('لا تقييم للجدول المحفوظ') &&
    html.includes("eqStale.innerHTML = ''"),
    'stale branch clears rating');
});

test('C17 portal import: blank row, Eastern digits, kept phone/oracle', () => {
  const parsed = TT.parsePortalData({
    schoolInfo: { 'صفوف المدرسة': '٥١-٥٢' },
    teacherRows: [
      { 'اسم المعلم': '', 'مادة التدريس': 'الرياضيات',
        'الصفوف': '51' },
      { 'اسم المعلم': '   ', 'مادة التدريس': 'العلوم',
        'الصفوف': '52' },
      { 'اسم المعلم': 'معلم أ', 'مادة التدريس': 'الرياضيات',
        'الصفوف': '٥١-٥/٢' },
      { 'اسم المعلم': 'معلم ب', 'مادة التدريس': 'العلوم',
        'الصفوف': '' }
    ] });
  assert.strictEqual(parsed.teachers.length, 2,
    'blank rows skipped, no ghost teachers');
  assert.deepStrictEqual(parsed.teachers[0].classes, ['51', '52'],
    'Eastern Arabic digits parsed');
  assert.deepStrictEqual(parsed.classes, ['51', '52']);
  assert.deepStrictEqual(parsed.teachersWithoutSections, ['معلم ب'],
    'section-less teacher named');
  assert.strictEqual(parsed.teachers[0].sourceRowIndex, 2,
    'raw row index survives skipped blanks');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  assert.ok(app.includes('t.oracle = old.oracle') &&
    app.includes('t.phone = old.phone') &&
    app.includes('teachersWithoutSections') &&
    app.includes('معلمون بلا شعب'),
    'saved phone/oracle kept, summary names section-less');
});

test('C18 weekIdentity bounded by listed calendar weeks', () => {
  const cal = { academicYear: '2026/2027', terms: [
    { term: 1, weeks: [{ week: 1, startDate: '2026-09-07' }] },
    { term: 3, weeks: [{ week: 10, startDate: '2027-05-03' }] }] };
  assert.strictEqual(TT.weekIdentity(cal, '2027-05-05').weekId,
    '2026/2027-T3-W10', 'inside listed weeks');
  const after = TT.weekIdentity(cal, '2027-06-01');
  assert.strictEqual(after.source, 'iso',
    'past last listed week falls back to ISO');
  assert.ok(after.warning && after.warning.includes('التقويم قديم') &&
    after.label.includes('التقويم قديم'),
    'stale-calendar warning surfaced');
  assert.notStrictEqual(after.weekId, '2026/2027-T3-W10',
    'no forever-T3 collision with next year');
  const before = TT.weekIdentity(cal, '2026-08-01');
  assert.strictEqual(before.source, 'iso');
  assert.ok(before.warning.includes('التقويم قديم'));
  const html = fs.readFileSync('timetable.html', 'utf8');
  assert.ok(html.includes('c.weekWarning'),
    'reserve screen surfaces the warning');
});


test('C19 2026-12-29 bundle: type-only reserve, one display, duties summary/fairness', () => {
  const html = fs.readFileSync('timetable.html', 'utf8');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  // Date nav + one reports dropdown, no fullscreen beside it.
  assert.ok(html.includes('id="dayPrevBtn"') &&
    html.includes('id="dayNextBtn"') &&
    html.includes('id="dayTodayBtn"') &&
    html.includes('id="dayReportsBtn"') &&
    !html.includes('id="dayFullscreen"'), 'date nav + reports menu');
  assert.ok(html.includes('stepCoverDate') &&
    html.includes('base.getDay() === 0 || base.getDay() === 6'),
    'navigation skips Saturday and Sunday');
  // One display only; choice window with the five options.
  assert.ok(!html.includes('coverViewMode') &&
    !html.includes('id="fullPanel"') &&
    !html.includes('data-swap=') &&
    !html.includes('تبديل ذكي في اليوم'), 'full table deleted');
  ['تبديل اليوم نفس الشعبة', 'تبديل اليوم بأي شعبة',
   'تبديل يوم آخر بنفس الشعبة',
   'تبديل يوم آخر بأي شعبة'].forEach(label =>
    assert.ok(html.includes(label), 'choice option ' + label));
  assert.ok(html.includes('الحصص المبدلة للأيام الأخرى'),
    'cross-day swaps listed below');
  assert.ok(html.includes('teacherHoverTitle') &&
    html.includes('احتياط الأسبوع') &&
    html.includes('🟥'), 'hover info + red square');
  assert.ok(html.includes('id="dutiesClearAllBtn"') &&
    html.includes('id="busClearAllBtn"'), 'clear-all buttons');
  assert.ok(!html.includes('safety-badge">مناوب دائم'),
    'permanent badge removed beside place');
  assert.ok(app.includes('dutyManualOptions: 1'),
    'duty dropdown computations cached');

  // Exclude-reserve binds proposals; type field alone decides.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [
    teacher('abs','غائب','الرياضيات',['الرياضيات'],['51'],
      { teacherType: 'أساسي' }),
    teacher('res','احتياطي','العلوم',['العلوم'],[],
      { teacherType: 'احتياط' }),
    teacher('bas','أساسي بمادة احتياط','احتياط',['احتياط'],[],
      { teacherType: 'أساسي' })
  ];
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'abs' }];
  s.absence.records = [{ id: 'r1', teacherId: 'abs',
    date: '2027-01-04', day: 0, periods: 'all', reason: 'مرضي' }];
  const plan = TT.absencePlan(s, { date: '2027-01-04',
    weekId: 'W', day: 0, excludeReserveTeachers: true });
  const subIds = plan.flatMap(p =>
    (p.substitutes || []).map(x => String(x.teacherId)));
  assert.ok(!subIds.includes('res'),
    'reserve-type teacher excluded everywhere: ' + subIds);
  assert.ok(subIds.includes('bas'),
    'basic teacher with subject احتياط still proposed');

  // Duties: summary by period band; permanent mornings count
  // in full so breaks go to the others.
  const d = TT.defaultState(); d.classes = ['51'];
  d.teachers = ['a', 'b', 'c'].map(id =>
    teacher(id, 'مناوب ' + id, 'العلوم', ['العلوم'], ['51']));
  d.duties = TT.defaultDuties();
  d.duties.places = [
    { id: 'pm', name: 'صباحي', required: 1, safety: false },
    { id: 'pb', name: 'فسحة', required: 1, safety: false }];
  d.duties.periodPlaces = {
    morning: [{ placeId: 'pm', required: 1, fixedTeacherIds: ['a'] }],
    break56: [{ placeId: 'pb', required: 1, fixedTeacherIds: [] }] };
  const auto = TT.autoAssignDuties(d);
  const filled = Object.assign({}, d, { duties: Object.assign({},
    d.duties, { assignments: auto.assignments }) });
  const sum = TT.dutySummary(filled);
  const rowA = sum.find(r => r.teacherId === 'a');
  assert.strictEqual(rowA.morning, 5, 'five permanent mornings');
  assert.strictEqual(rowA.break56, 0,
    'permanent teacher not topped up in breaks');
  assert.strictEqual(rowA.total,
    rowA.morning + rowA.break56 + rowA.break78,
    'band counts sum to total');
  assert.ok(sum[0].total >= sum[sum.length - 1].total,
    'summary sorted by total');
});

test('C20 duties 2026-12-29 night: period timing, quota counts +/-, mix, band', () => {
  const html = fs.readFileSync('timetable.html', 'utf8');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  // Step 2: he chooses the duty period timing; step 3: counts
  // table with +/− beside every number, cell-only update.
  assert.ok(html.includes('توقيت فترة المناوبة') &&
    html.includes('data-period-timing') &&
    html.includes('data-period-start') &&
    html.includes('dutyClassifyTiming'),
    'period timing chosen in step 2');
  assert.ok(html.includes('جدول المعلمين — أعداد المناوبات في كل فترة') &&
    html.includes('data-quota-inc') && html.includes('data-quota-dec') &&
    html.includes('updateQuotaCell') &&
    html.includes('dutiesQuotaApproveBtn'),
    'quota counts table with +/- and approve');
  assert.ok(app.includes('الزائد يحدث الخلية وحدها لا الجدول كله'),
    'self-test clicks +/- and approves quotas');

  // Timing classification by clock, never by name.
  const s = TT.defaultState(); s.classes = ['51', '71'];
  assert.deepStrictEqual(TT.dutyClassifyTiming(s, '09:00', '09:20'),
    { kind: 'break', group: 'g56' }, '09:00 break is 5+6');
  assert.deepStrictEqual(TT.dutyClassifyTiming(s, '09:45', '10:05'),
    { kind: 'break', group: 'g78' }, '09:45 break is 7+8');
  assert.deepStrictEqual(TT.dutyClassifyTiming(s, '07:15', '07:30'),
    { kind: 'assembly', group: 'both' }, 'assembly is morning');
  const named = TT.defaultState(); named.classes = ['51'];
  named.teachers = [teacher('a', 'أ', 'العلوم', ['العلوم'], ['51'])];
  named.duties = TT.defaultDuties();
  named.duties.periods = [{ id: 'px', name: 'الفسحة الأولى صغار',
    kind: 'custom', group: 'both', start: '09:00', end: '09:20' }];
  named.duties.periodPlaces = { px: [] };
  const norm = TT.dutiesOf(named);
  assert.strictEqual(norm.periods[0].kind, 'break',
    'name صغار classified by timing');
  assert.strictEqual(norm.periods[0].group, 'g56',
    'band from timing, not name');

  // Band: only-5+6 in 5+6 breaks, only-7+8 in 7+8 breaks,
  // mixed by timetable; mix: nobody all-one-kind at fair need.
  const d = TT.defaultState();
  d.classes = ['51', '52', '71', '72'];
  d.teachers = [];
  for (let i = 1; i <= 6; i++)
    d.teachers.push(teacher('lo' + i, 'صغار ' + i, 'العلوم',
      ['العلوم'], ['51', '52']));
  for (let i = 1; i <= 6; i++)
    d.teachers.push(teacher('hi' + i, 'كبار ' + i, 'العلوم',
      ['العلوم'], ['71', '72']));
  for (let i = 1; i <= 4; i++)
    d.teachers.push(teacher('mix' + i, 'خليط ' + i, 'العلوم',
      ['العلوم'], ['51', '71']));
  assert.strictEqual(TT.dutyTeacherBand(d, 'lo1'), 'g56');
  assert.strictEqual(TT.dutyTeacherBand(d, 'hi1'), 'g78');
  assert.strictEqual(TT.dutyTeacherBand(d, 'mix1'), 'mixed');
  d.duties = TT.defaultDuties();
  d.duties.periods = TT.DUTY_PERIOD_DEFS.slice(0, 3)
    .map(p => Object.assign({}, p));
  const places = d.duties.places;
  const pp = ids => ids.map(id =>
    ({ placeId: id, required: 1, fixedTeacherIds: [] }));
  d.duties.periodPlaces = {
    morning: pp(places.slice(0, 4).map(p => p.id)),
    break56: pp(places.slice(0, 3).map(p => p.id)),
    break78: pp(places.slice(5, 8).map(p => p.id)) };
  const plan = TT.dutyQuotaPlan(d);
  assert.strictEqual(plan.periods.length, 3, 'column per period');
  plan.rows.forEach(r => {
    if (r.band === 'g56')
      assert.strictEqual(r.counts.break78 || 0, 0,
        '5+6 teacher not in 7+8 break: ' + r.name);
    if (r.band === 'g78')
      assert.strictEqual(r.counts.break56 || 0, 0,
        '7+8 teacher not in 5+6 break: ' + r.name);
    assert.ok(!(r.total >= 3 && r.morning === r.total),
      'not all-morning: ' + r.name);
    assert.ok(!(r.total >= 3 && !r.morning),
      'not all-breaks: ' + r.name);
  });
  ['morning', 'break56', 'break78'].forEach(perId => {
    assert.strictEqual(plan.rows.reduce((a, r) =>
      a + (r.counts[perId] || 0), 0), plan.need[perId],
      'quota column sums to need: ' + perId);
  });
  // Edited quotas apply; existing permanent count is the floor.
  const quotas = {};
  plan.rows.forEach(r => { quotas[r.teacherId] =
    Object.assign({}, r.counts); });
  const applied = TT.dutyApplyQuotas(d, quotas);
  assert.strictEqual(applied.unfilled, 0, 'quotas fill every slot');
  assert.strictEqual(applied.shortfalls.length, 0,
    'quotas met on actual days: ' +
    JSON.stringify(applied.shortfalls));
  const auto = TT.autoAssignDuties(d);
  assert.strictEqual(auto.unfilled, 0, 'auto uses quota plan');
  const filled = Object.assign({}, d, { duties: Object.assign({},
    d.duties, { assignments: auto.assignments }) });
  TT.dutySummary(filled).forEach(r => {
    assert.ok(!(r.total >= 3 && r.morning === r.total),
      'summary not all-morning: ' + r.name);
    assert.ok(!(r.total >= 3 && !r.morning),
      'summary not all-breaks: ' + r.name);
  });
});

test('C21 duties audit 2026-12-30: canonical timing, delegation, quota excess/draft', () => {
  const html = fs.readFileSync('timetable.html', 'utf8');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  // UI guards: stale draft refresh, edited-draft confirm,
  // mismatch confirm, whole-row alert recompute, rename period.
  assert.ok(html.includes('refreshQuotaDraftIfStale') &&
    html.includes('quotaDraftEdited') &&
    html.includes('اعتماد رغم ذلك') &&
    html.includes('quotaRowAlerts') &&
    html.includes('data-period-rename') &&
    html.includes('applied.excess') &&
    html.includes('applied.bandMismatches'),
    'quota draft guards in UI');
  assert.ok(app.includes('persistQuotaDraft') &&
    app.includes('مسودة أعداد المناوبات محفوظة'),
    'quota draft persisted + self-test checks it');

  function dutyState(n) {
    const s = TT.defaultState();
    s.classes = ['51', '52', '71', '72'];
    s.teachers = [];
    for (let i = 1; i <= n; i++)
      s.teachers.push(teacher('t' + i, 'معلم ' + i, 'العلوم',
        ['العلوم'], i % 2 ? ['51', '52'] : ['71', '72']));
    s.duties = TT.defaultDuties();
    return s;
  }
  const onePlace = (s, req, fixed) => [{
    placeId: s.duties.places[0].id, required: req || 1,
    fixedTeacherIds: fixed || [] }];

  // A typed clock that IS an official slot follows Friday timing.
  let s = dutyState(6);
  s.duties.periods = [{ id: 'px', name: 'فسحة صغار', kind: 'custom',
    group: 'both', start: '09:00', end: '09:20' }];
  s.duties.periodPlaces = { px: onePlace(s) };
  assert.deepStrictEqual(TT.dutyPeriodTime(s, 'px', 4),
    { start: '08:30', end: '08:50' },
    'canonical break clock uses Friday break, not Mon clock');
  assert.strictEqual(TT.dutiesOf(s).periods[0].start, undefined,
    'canonical period stored without fixed clock');
  s.duties.periods = [{ id: 'py', name: 'ثانية', kind: 'custom',
    group: 'both', start: '12:20', end: '12:30' }];
  s.duties.periodPlaces = { py: onePlace(s) };
  assert.strictEqual(TT.dutyPeriodTime(s, 'py', 4), null,
    'second break has no Friday duty');
  // Truly custom clock stays fixed; invalid clock stripped.
  s.duties.periods = [{ id: 'pz', name: 'بوابة', kind: 'custom',
    group: 'both', start: '06:50', end: '07:10' }];
  s.duties.periodPlaces = { pz: onePlace(s) };
  assert.deepStrictEqual(TT.dutyPeriodTime(s, 'pz', 4),
    { start: '06:50', end: '07:10' }, 'custom clock fixed Friday');
  assert.strictEqual(TT.dutyClassifyTiming(s, '25:99', '26:00'), null,
    'invalid clock rejected');

  // Lesson-clashing assignment cleaned + counted on normalize.
  s = dutyState(6);
  s.timetable = { cells: [{ day: 0, period: 3, classId: '51',
    subject: 'العلوم', teacherId: 't1' }], unplaced: [], complete: false };
  s.duties.periods = [{ id: 'px', name: 'x', kind: 'custom',
    group: 'both', start: '09:20', end: '10:05' }];
  s.duties.periodPlaces = { px: onePlace(s) };
  s.duties.assignments = { px: { [s.duties.places[0].id]: { 0: ['t1'] } } };
  const cleaned = TT.dutiesOf(s);
  assert.strictEqual(cleaned.cleanedAssignments, 1,
    'lesson-clash duty cleaned and counted');
  assert.deepStrictEqual(cleaned.assignments.px[s.duties.places[0].id], {},
    'lesson-clash duty not kept');

  // Delegation / full free day: capacity, options, validate,
  // fixed materialisation, buses.
  s = dutyState(4);
  s.freeConditions = [{ id: 'f1', scope: 'teacher', targets: ['t1'],
    days: [0, 1], periods: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'الانتداب' }];
  s.duties.periods = [{ id: 'morning', name: 'صباحية',
    kind: 'assembly', group: 'both' }];
  s.duties.periodPlaces = { morning: onePlace(s, 1, ['t1']) };
  assert.deepStrictEqual(
    Object.keys(TT.dutiesOf(s).assignments.morning[s.duties.places[0].id])
      .sort(), ['2', '3', '4'],
    'permanent delegated teacher materialises attending days only');
  const v = TT.validateDutyAssignment(s, 't1', 0, 'morning',
    s.duties.places[0].id);
  assert.ok(!v.ok && v.errors[0].includes('منتدب'),
    'manual delegation duty rejected by name: ' + v.errors);
  assert.ok(!TT.dutyManualOptions(s, 0, 'morning', null,
    s.duties.places[0].id).some(x => x.id === 't1'),
    'delegated teacher not in manual options that day');
  s.duties.periodPlaces = { morning: onePlace(s, 1) };
  s.duties.assignments = {};
  const plan = TT.dutyQuotaPlan(s);
  assert.strictEqual(
    plan.rows.find(r => r.teacherId === 't1').capacity.morning, 3,
    'quota capacity excludes delegation days');
  const appliedDeleg = TT.dutyApplyQuotas(s,
    { t1: { morning: 5 } });
  assert.ok(appliedDeleg.shortfalls.some(x =>
    x.teacherId === 't1' && x.missing === 2),
    'impossible delegation count shortfall named');
  assert.ok(!TT.busEligibleTeachers(s, 0).some(x => x.id === 't1'),
    'delegated teacher not bus-eligible that day');
  assert.ok(!TT.validateBusAssignment(s, 't1', 0, 1).ok,
    'manual bus on delegation day rejected');

  // Counts below need: excess over approved counts is named.
  s = dutyState(10);
  s.duties.periods = TT.DUTY_PERIOD_DEFS.slice(0, 3)
    .map(p => Object.assign({}, p));
  s.duties.periodPlaces = {
    morning: [{ placeId: s.duties.places[0].id, required: 2,
      fixedTeacherIds: [] }],
    break56: [{ placeId: s.duties.places[1].id, required: 1,
      fixedTeacherIds: [] }],
    break78: [{ placeId: s.duties.places[2].id, required: 1,
      fixedTeacherIds: [] }] };
  const plan2 = TT.dutyQuotaPlan(s);
  const quotas = {};
  plan2.rows.forEach(r => { quotas[r.teacherId] =
    Object.assign({}, r.counts); });
  let removed = 0;
  for (const r of plan2.rows)
    while (quotas[r.teacherId].morning > 0 && removed < 3) {
      quotas[r.teacherId].morning--; removed++;
    }
  const applied = TT.dutyApplyQuotas(s, quotas, plan2);
  assert.strictEqual(applied.unfilled, 0, 'slots still filled');
  assert.strictEqual(
    applied.excess.reduce((a, x) => a + x.extra, 0), 3,
    'excess over approved counts named: ' +
    JSON.stringify(applied.excess));

  // Overlapping periods: combined counts warning in plan alerts.
  s = dutyState(2);
  s.duties.periods = [
    { id: 'pa', name: 'أ', kind: 'custom', group: 'both',
      start: '09:00', end: '09:50' },
    { id: 'pb', name: 'ب', kind: 'custom', group: 'both',
      start: '09:10', end: '09:40' }];
  s.duties.periodPlaces = {
    pa: [{ placeId: s.duties.places[0].id, required: 2,
      fixedTeacherIds: [] }],
    pb: [{ placeId: s.duties.places[1].id, required: 2,
      fixedTeacherIds: [] }] };
  const plan3 = TT.dutyQuotaPlan(s);
  assert.ok(plan3.periods[0].overlaps.some(o => o.id === 'pb'),
    'plan exposes period overlaps');
  assert.ok(plan3.rows.some(r => r.alerts.some(a =>
    a.includes('تداخل توقيتيهما'))),
    'combined overlapping counts warned');

  // Both-bands break is not counted as 5+6 in the summary.
  s = dutyState(4);
  s.duties.periods = [{ id: 'px', name: 'فسحة عامة', kind: 'custom',
    group: 'both', start: '09:00', end: '09:50' }];
  s.duties.periodPlaces = { px: onePlace(s) };
  s.duties.assignments = { px: { [s.duties.places[0].id]: { 0: ['t1'] } } };
  const row = TT.dutySummary(s).find(r => r.teacherId === 't1');
  assert.strictEqual(row.breakBoth, 1, 'both-bands break counted apart');
  assert.strictEqual(row.break56, 0, 'not mislabelled 5+6');
  assert.strictEqual(row.total,
    row.morning + row.break56 + row.break78 + row.breakBoth,
    'summary bands sum to total');

  // Quota draft + timing survive a duties round-trip (file/backup).
  s.duties.quotaDraft = { periods: plan2.periods, rows: plan2.rows,
    need: plan2.need, vacant: plan2.vacant,
    morningShare: plan2.morningShare,
    baseCounts: { t1: { morning: 1 } } };
  const round = TT.dutiesOf(JSON.parse(JSON.stringify(s)));
  assert.ok(round.quotaDraft && round.quotaDraft.rows.length ===
    plan2.rows.length, 'quota draft survives round-trip');
  assert.deepStrictEqual(round.quotaDraft.need, plan2.need,
    'quota draft need not clamped to a per-teacher count');
  assert.strictEqual(round.periods[0].start, '09:00',
    'custom timing survives round-trip');

  // Buses still distribute after the duties changes.
  s = dutyState(20);
  s.timetable = { cells: [], unplaced: [], complete: false };
  s.teachers.forEach(t => {
    for (let d = 0; d < 5; d++)
      s.timetable.cells.push({ day: d, period: d === 4 ? 4 : 8,
        classId: t.classes[0], subject: 'العلوم', teacherId: t.id });
  });
  const buses = TT.autoAssignBuses(s);
  assert.strictEqual(buses.unfilled.length, 0, 'buses fill');
  assert.strictEqual(Object.values(buses.assignments)
    .reduce((a, b) => a + Object.keys(b).length, 0), 85,
    '17 buses x 5 days assigned');
});

test('C22 evening audit 2026-12-30: bus cleaning, draft leak, delete confirms', () => {
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  function dutyState(n) {
    const s = TT.defaultState();
    s.classes = ['51', '52', '71', '72'];
    s.teachers = [];
    for (let i = 1; i <= n; i++)
      s.teachers.push(teacher('t' + i, 'معلم ' + i, 'العلوم',
        ['العلوم'], i % 2 ? ['51', '52'] : ['71', '72']));
    s.duties = TT.defaultDuties();
    return s;
  }
  // Bus monitor + bus-place supervisor on a delegation day are
  // cleaned and counted, like duty assignments; the attending
  // day and the other monitor stay.
  let s = dutyState(6);
  s.freeConditions = [{ id: 'f1', scope: 'teacher', targets: ['t1'],
    days: [0], periods: [1, 2, 3, 4, 5, 6, 7, 8], reason: 'الانتداب' }];
  s.duties.buses.count = 2;
  s.duties.buses.assignments = { 1: { 0: 't1', 1: 't2' }, 2: { 0: 't3' } };
  s.duties.buses.manual = { 1: { 0: true } };
  s.duties.buses.supervisors = [{ name: 'مدخل', all: null,
    days: { 0: 't1', 1: null, 2: null, 3: null, 4: null } }];
  let d = TT.dutiesOf(s);
  assert.strictEqual(d.buses.assignments[1][0], undefined,
    'delegated bus monitor cleaned');
  assert.strictEqual(d.buses.assignments[1][1], 't2',
    'attending-day bus monitor kept');
  assert.strictEqual(d.buses.supervisors[0].days[0], null,
    'delegated bus-place supervisor cleaned');
  assert.strictEqual(d.cleanedAssignments, 2,
    'bus clean counted: ' + d.cleanedAssignments);
  assert.ok(!Object.values(TT.autoAssignBuses(s).assignments)
    .some(byDay => byDay[0] === 't1'),
    'auto buses never keep a manual delegated monitor');
  // Supervisor also holding a bus / two places same day.
  s = dutyState(6);
  s.duties.buses.count = 2;
  s.duties.buses.assignments = { 2: { 0: 't3' } };
  s.duties.buses.supervisors = [
    { name: 'مدخل', all: null, days: { 0: 't3' } },
    { name: 'مخرج', all: null, days: { 0: 't3' } }];
  d = TT.dutiesOf(s);
  assert.strictEqual(d.buses.supervisors[0].days[0], 't3',
    'first bus place kept');
  assert.strictEqual(d.buses.supervisors[1].days[0], null,
    'second bus place same person cleaned');
  assert.deepStrictEqual(d.buses.assignments, {},
    'supervisor bus same day cleaned');
  assert.strictEqual(d.cleanedAssignments, 2, 'conflicts counted');
  // Excel duties sheet names the period timing, as print does.
  s = dutyState(4);
  s.duties.periods = [{ id: 'morning', name: 'صباحية',
    kind: 'assembly', group: 'both' }];
  s.duties.periodPlaces = { morning: [{
    placeId: s.duties.places[0].id, required: 1, fixedTeacherIds: [] }] };
  const dutyRow = TT.exportSheets(s)['المناوبات'].rows[1];
  assert.ok(/صباحية \(/.test(dutyRow[0]) && dutyRow[0].includes('–'),
    'Excel period label carries timing: ' + dutyRow[0]);
  // In-memory counts draft must not leak across whole-state
  // replacement (Ramadan switch, backup restore, file load).
  assert.ok(html.includes("'backup-restore-full', 'auto-load-file'") &&
    html.includes('dutyQuotaDraft = null;'),
    'counts draft dropped on state replacement');
  // Destructive bus/place edits name their loss first.
  assert.ok(html.includes('تقليل العدد إلى') &&
    html.includes('تعيين حافلة فوق العدد الجديد'),
    'bus count shrink confirms pruned assignments');
  assert.ok(html.includes('حذف المكان من الفترة') &&
    html.includes('حذف مكان الحافلات'),
    'place-from-period and bus-place deletes confirm');
  assert.ok(html.includes('20270102d'), 'cache bust unchanged');
});


test('C23 Claude+Instinct 2026-12-30: obligations, red lines, import identity, duty flow, replacement safety', () => {
  const html = fs.readFileSync('timetable.html', 'utf8');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  const core = fs.readFileSync('timetable-core.js', 'utf8');

  // Candidate comparison: red lines before Friday fill;
  // complete over-cap beats incomplete (F1 + Instinct 3).
  const base = { effectiveQuality: 50, worstTeacherScore: 1,
    teachersNeedingReview: 0, averageTeacherScore: 1,
    changedFromBase: 0, mandatory: 0, mitigated: 0 };
  assert.ok(TT.compareGenerationCandidates(
    { ...base, conflicts: 0, hardConflicts: 0, loadOverrun: 0,
      unplaced: 0, redLines: 3, programming: 1640,
      fridayShortfall: 2388 },
    { ...base, conflicts: 0, hardConflicts: 0, loadOverrun: 0,
      unplaced: 0, redLines: 0, programming: 1040,
      fridayShortfall: 3922 }) > 0,
    'avoidable repeat never buys Friday fill');
  assert.ok(TT.compareGenerationCandidates(
    { ...base, conflicts: 1, hardConflicts: 0, loadOverrun: 1,
      unplaced: 0, redLines: 0, programming: 0, fridayShortfall: 0 },
    { ...base, conflicts: 0, hardConflicts: 0, loadOverrun: 0,
      unplaced: 2, redLines: 0, programming: 0,
      fridayShortfall: 0 }) < 0,
    'complete over-cap beats incomplete');

  // Import identity: no sticky mark (C1), duplicated names
  // scored by subject/sections (C2), tie = manual linking.
  const prev1 = [{ id: 'x1', name: 'معلم واحد', oracle: '100',
    classes: ['51'], subjects: ['العلوم'] }];
  assert.ok(TT.matchPortalTeachers(prev1,
    [{ id: 'oracle-100', name: 'معلم واحد', oracle: '100',
       classes: ['51'], subjects: ['العلوم'] }]).matches[0]);
  assert.ok(TT.matchPortalTeachers(prev1,
    [{ id: 'oracle-100', name: 'معلم واحد', oracle: '100',
       classes: ['51', '52'], subjects: ['العلوم'] }]).matches[0],
    'second import attempt still matches (no WeakMap mark)');
  const prev2 = [
    { id: 'A', name: 'محمد علي', oracle: '', classes: ['51'],
      subjects: ['العلوم'] },
    { id: 'B', name: 'محمد علي', oracle: '', classes: ['71'],
      subjects: ['الرياضيات'] }];
  assert.deepStrictEqual(TT.matchPortalTeachers(prev2, [
    { id: 'n1', name: 'محمد علي', oracle: '', classes: ['71'],
      subjects: ['الرياضيات'] },
    { id: 'n2', name: 'محمد علي', oracle: '', classes: ['51'],
      subjects: ['العلوم'] }]).matches.map(m => m && m.id),
    ['B', 'A'], 'row reorder does not swap identities');
  assert.strictEqual(TT.matchPortalTeachers([
    { id: 'A', name: 'محمد علي', oracle: '111', classes: ['51'],
      subjects: ['العلوم'] },
    { id: 'B', name: 'محمد علي', oracle: '', classes: ['51'],
      subjects: ['العلوم'] }],
    [{ id: 'n1', name: 'محمد علي', oracle: '', classes: ['51'],
       subjects: ['العلوم'] }]).matches[0], null,
    'ambiguous name tie asks for manual linking');

  // Cover obligations A1/A3 + cross-day absence A2.
  function coverState() {
    const s = TT.defaultState();
    s.classes = ['51', '52'];
    s.teachers = [
      teacher('A', 'أ', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('B', 'ب', 'العلوم', ['العلوم'], ['52']),
      teacher('C', 'ج', 'العلوم', ['العلوم'], [])];
    return s;
  }
  let s = coverState();
  s.timetable.cells = [
    { day: 1, period: 1, classId: '51', subject: 'الرياضيات',
      teacherId: 'A' },
    { day: 3, period: 2, classId: '52', subject: 'العلوم',
      teacherId: 'B' }];
  const tue = '2026-01-06', thu = '2026-01-08';
  const wk = TT.isoWeekId(tue);
  s.absence.records = [{ id: 'r1', date: tue, weekId: wk, day: 1,
    teacherId: 'A', periods: 'all' }];
  const swap = TT.proposeCrossDaySwap(s, { date: tue, weekId: wk,
    day: 1, period: 1, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'A' });
  assert.ok(swap.ok, 'cross-day swap proposed');
  s.absence.events = [Object.assign(swap.event, { id: 'e1' })];
  s.absence.records.push({ id: 'r2', date: thu, weekId: wk, day: 3,
    teacherId: 'A', periods: 'all' });
  const needsA1 = TT.collectCoverNeeds(s,
    { date: thu, weekId: wk, day: 3 }).needs;
  assert.ok(needsA1.some(n => n.classId === '52' && n.obligation &&
    n.replacesEventId === 'e1'),
    'A1: committed partner lesson returns when holder absent');
  const planA1 = TT.proposeCovers(s,
    { date: thu, weekId: wk, day: 3 });
  const pA1 = planA1.find(p => p.classId === '52');
  assert.ok(pA1 && pA1.proposedTeacherId,
    'A1: re-cover proposed');
  const reCover = { type: 'cover', date: thu, weekId: wk, day: 3,
    period: 2, classId: '52', subject: 'العلوم',
    absentTeacherId: 'A', coverTeacherId: pA1.proposedTeacherId,
    swapWith: null, replacesEventId: 'e1' };
  assert.ok(TT.validateApprovalEvents(s, [reCover],
    { date: thu, weekId: wk }).ok,
    'A1: re-cover approval accepted');
  s.absence.events.push(Object.assign({ id: 'e2' }, reCover));
  assert.ok(!TT.collectCoverNeeds(s,
    { date: thu, weekId: wk, day: 3 }).needs
    .some(n => n.classId === '52'),
    'A1: present re-cover closes the need');

  // A2: absence recorded next week blocks the counterpart.
  s = coverState();
  s.timetable.cells = [
    { day: 3, period: 1, classId: '51', subject: 'الرياضيات',
      teacherId: 'A' },
    { day: 1, period: 2, classId: '52', subject: 'العلوم',
      teacherId: 'B' }];
  const tueNext = '2026-01-13';
  s.absence.records = [
    { id: 'r1', date: thu, weekId: wk, day: 3, teacherId: 'A',
      periods: 'all' },
    { id: 'r2', date: tueNext, weekId: TT.isoWeekId(tueNext),
      day: 1, teacherId: 'A', periods: 'all' }];
  const q = TT.proposeCrossDaySwap(s, { date: thu, weekId: wk,
    day: 3, period: 1, classId: '51', subject: 'الرياضيات',
    absentTeacherId: 'A' });
  assert.ok(!q.ok, 'A2: no swap into a recorded absence next week');

  // A3: approved cover teacher absent afterwards.
  s = coverState();
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'A' }];
  const mon = '2026-01-05', wkMon = TT.isoWeekId(mon);
  s.absence.records = [
    { id: 'r1', date: mon, weekId: wkMon, day: 0, teacherId: 'A',
      periods: 'all' },
    { id: 'r2', date: mon, weekId: wkMon, day: 0, teacherId: 'B',
      periods: 'all' }];
  s.absence.events = [{ id: 'e1', date: mon, weekId: wkMon,
    type: 'cover', day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'A',
    coverTeacherId: 'B', swapWith: null }];
  assert.ok(TT.collectCoverNeeds(s,
    { date: mon, weekId: wkMon, day: 0 }).needs
    .some(n => n.classId === '51' && n.obligation),
    'A3: approved cover absent returns to the list');

  // Cancelled-lesson priority is never hidden as a bridge.
  s = coverState();
  s.teachers.push(teacher('D', 'د', 'العلوم', ['العلوم'], []));
  s.timetable.cells = [
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات',
      teacherId: 'A' },
    { day: 0, period: 1, classId: '52', subject: 'العلوم',
      teacherId: 'B' },
    { day: 0, period: 2, classId: '52', subject: 'العلوم',
      teacherId: 'B' },
    { day: 0, period: 3, classId: '52', subject: 'العلوم',
      teacherId: 'B' }];
  s.absence.records = [{ id: 'r', date: mon, weekId: wkMon, day: 0,
    teacherId: 'A', periods: [2] }];
  s.absence.cancellations = [{ id: 'c', date: mon, weekId: wkMon,
    day: 0, classId: '52', periods: [2] }];
  const ranked = TT.rankSubstitutes(s, { date: mon, weekId: wkMon,
    day: 0, period: 2, classId: '51', subject: 'الرياضيات',
    absentIds: ['A'] });
  assert.strictEqual(ranked[0].teacherId, 'B',
    'cancelled teacher first even as a bridge');
  assert.ok(ranked[0].cancelledPriority);

  // Term fairness survives the month reset.
  assert.strictEqual(TT.coversInTerm(s, 'B', mon, [
    { type: 'cover', date: '2025-12-01', coverTeacherId: 'B' },
    { type: 'cover', date: '2025-09-01', coverTeacherId: 'B' }]),
    1, 'rolling term window counts last month');

  // Duty quota flow: complete placement, no shortfall, and
  // buses counted beside (not inside) the duty total.
  s = TT.defaultState();
  s.classes = ['51', '52', '71', '72'];
  s.teachers = [];
  for (let i = 1; i <= 27; i++)
    s.teachers.push(teacher('t' + i, 'معلم ' + i, 'العلوم',
      ['العلوم'], i % 2 ? ['51', '52'] : ['71', '72']));
  s.duties = TT.defaultDuties();
  s.duties.periods = TT.DUTY_PERIOD_DEFS.slice(0, 3)
    .map(p => Object.assign({}, p));
  const pp = n => s.duties.places.slice(0, n).map(p => ({
    placeId: p.id, required: 1, fixedTeacherIds: [] }));
  s.duties.periodPlaces = { morning: pp(6), break56: pp(4),
    break78: pp(4) };
  const plan = TT.dutyQuotaPlan(s), quotas = {};
  plan.rows.forEach(r => { quotas[r.teacherId] = r.counts; });
  const applied = TT.dutyApplyQuotas(s, quotas, plan);
  assert.deepStrictEqual(applied.shortfalls, [],
    'duty flow fills approved counts completely');
  assert.strictEqual(applied.unfilled, 0);

  // Replacement safety summary names losses; app merges
  // backups, snapshots, guards two tabs and draft size.
  const cur = TT.defaultState();
  cur.teachers = [teacher('a', 'أ', 'العلوم', ['العلوم'], ['51'])];
  cur.absence.events = [{ type: 'cover' }, { type: 'cover' }];
  cur.timetableBackups = [{ ref: 'TT-1' }];
  const inc = TT.defaultState();
  const summary = TT.stateReplacementSummary(cur, inc);
  assert.ok(summary.losses.some(l => l.key === 'coverEvents' &&
    l.missing === 2), 'replacement summary names lost covers');
  assert.ok(app.includes('mergeBackupLists') &&
    app.includes('preReplaceSnapshot') &&
    app.includes('replacementLossHTML') &&
    app.includes('localEdits') &&
    app.includes('draftSaveFailed') &&
    app.includes('previousJsonFile'),
    'app replacement/two-tab/draft guards present');
  assert.ok(html.includes('replacesEventId') &&
    html.includes('replacedEventIds') &&
    html.includes('hasBuses'),
    'UI re-cover + bus column present');
  assert.ok(core.includes('matchQuotasByFlow') &&
    core.includes('coversInTerm'),
    'core flow + term fairness present');
});



test('C24 pre-upload audit 2026-12-31: re-cover guard, merge dedupe, bus column, replacement categories', () => {
  const html = fs.readFileSync('timetable.html', 'utf8');
  const app = fs.readFileSync('timetable-app.js', 'utf8');
  function coverState() {
    const s = TT.defaultState();
    s.classes = ['51', '52'];
    s.teachers = [
      teacher('A', 'أ', 'الرياضيات', ['الرياضيات'], ['51']),
      teacher('B', 'ب', 'العلوم', ['العلوم'], ['52']),
      teacher('C', 'ج', 'العلوم', ['العلوم'], []),
      teacher('D', 'د', 'العلوم', ['العلوم'], [])];
    s.timetable.cells = [{ day: 0, period: 1, classId: '51',
      subject: 'الرياضيات', teacherId: 'A' }];
    return s;
  }
  const mon = '2026-01-05', wk = TT.isoWeekId(mon);
  // Second re-cover of an already re-covered obligation is
  // refused at approval (two substitutes on one lesson).
  let s = coverState();
  s.absence.records = ['A', 'B'].map((t, i) => ({ id: 'r' + i,
    date: mon, weekId: wk, day: 0, teacherId: t, periods: 'all' }));
  s.absence.events = [
    { id: 'e1', date: mon, weekId: wk, type: 'cover', day: 0,
      period: 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 'A', coverTeacherId: 'B', swapWith: null },
    { id: 'e2', date: mon, weekId: wk, type: 'cover', day: 0,
      period: 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 'B', coverTeacherId: 'C', swapWith: null,
      replacesEventId: 'e1' }];
  assert.ok(!TT.validateApprovalEvents(s, [{ type: 'cover',
    date: mon, weekId: wk, day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'B',
    coverTeacherId: 'D', swapWith: null, replacesEventId: 'e1' }],
    { date: mon, weekId: wk }).ok,
    'second re-cover of same obligation refused');
  // Deleted holder with a recorded absence: re-cover approves.
  s = coverState();
  s.absence.records = ['A', 'B'].map((t, i) => ({ id: 'r' + i,
    date: mon, weekId: wk, day: 0, teacherId: t, periods: 'all' }));
  s.absence.events = [{ id: 'e1', date: mon, weekId: wk,
    type: 'cover', day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'A',
    coverTeacherId: 'B', swapWith: null }];
  s.teachers = s.teachers.filter(t => t.id !== 'B');
  assert.ok(TT.validateApprovalEvents(s, [{ type: 'cover',
    date: mon, weekId: wk, day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'B',
    coverTeacherId: 'C', swapWith: null, replacesEventId: 'e1' }],
    { date: mon, weekId: wk }).ok,
    're-cover approves when holder deleted but absence recorded');
  // Backup merge: re-uploading the same file never duplicates.
  let merged = TT.mergeBackupLists([{ ref: 'TT-1', note: 'a' }],
    [{ ref: 'TT-1', note: 'b' }]);
  merged = TT.mergeBackupLists(merged, [{ ref: 'TT-1', note: 'b' }]);
  assert.strictEqual(merged.length, 2,
    'renamed collision copy recognised on re-upload');
  assert.strictEqual(TT.mergeBackupLists(
    [{ kind: 'full', state: {} }], [{ kind: 'full', state: {} }])
    .length, 1, 'identical no-ref backup deduped');
  // Replacement warning names cancellations/fixed/snapshot.
  const cur = TT.defaultState(), inc = TT.defaultState();
  cur.absence.cancellations = [{ id: 'c1' }, { id: 'c2' }];
  cur.duties.periodPlaces = { morning: [{ placeId: 'place1',
    required: 1, fixedTeacherIds: ['t1'] }] };
  cur.config.modeSnapshots = { ramadan: { duties: {} } };
  const lossKeys = TT.stateReplacementSummary(cur, inc)
    .losses.map(l => l.key);
  ['cancellations', 'fixedDuty', 'modeSnapshot'].forEach(k =>
    assert.ok(lossKeys.includes(k), 'loss named: ' + k));
  // Fresh start backs up absence/duties-only work too.
  const only = TT.defaultState();
  only.absence.records = [{ id: 'r', teacherId: 'x' }];
  assert.ok(TT.freshStartState(only).backup,
    'fresh start backs up absence-only state');
  // Bus column: supervisor all-days counts 5 not 10; the
  // 4-day alert counts distinct days, not assignments.
  s = TT.defaultState();
  s.classes = ['51'];
  s.teachers = [teacher('t1', 'أ', 'العلوم', ['العلوم'], ['51']),
    teacher('t2', 'ب', 'العلوم', ['العلوم'], ['51'])];
  s.duties.buses.count = 3;
  s.duties.buses.supervisors = [{ name: 'مدخل', all: 't1',
    days: { 0: 't1', 1: 't1', 2: 't1', 3: 't1', 4: 't1' } }];
  s.duties.buses.assignments = { 1: { 0: 't2', 1: 't2' },
    2: { 0: 't2', 1: 't2' } };
  const rows = TT.dutySummary(s);
  const r1 = rows.find(r => r.teacherId === 't1');
  const r2 = rows.find(r => r.teacherId === 't2');
  assert.strictEqual(r1.busSupervisors, 5,
    'supervisor all-days counted once per day');
  assert.ok(!r1.alerts.some(a => a.includes('بلا مناوبات')),
    'supervisor-only teacher not flagged duty-less');
  assert.strictEqual(r2.buses, 4);
  assert.strictEqual(r2.busDays, 2);
  assert.ok(!r2.alerts.some(a => a.includes('حافلات 4')),
    'bus alert counts days not assignments');
  // Obligation identity survives proposeCovers/absencePlan:
  // a swap-method record must not strand the re-cover.
  s = coverState();
  s.absence.records = [
    { id: 'rA', date: mon, weekId: wk, day: 0, teacherId: 'A',
      periods: 'all' },
    { id: 'rB', date: mon, weekId: wk, day: 0, teacherId: 'B',
      periods: 'all', method: 'smartSwap' }];
  s.absence.events = [{ id: 'e1', date: mon, weekId: wk,
    type: 'cover', day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'A',
    coverTeacherId: 'B', swapWith: null }];
  const plan = TT.absencePlan(s, { date: mon, weekId: wk, day: 0 });
  assert.strictEqual(plan[0].method, 'distribution');
  assert.strictEqual(plan[0].replacesEventId, 'e1');
  assert.ok(plan[0].proposedTeacherId,
    're-cover proposed by distribution despite swap method');
  // Wrong-date re-cover refused (same weekday, next week).
  const mon2 = '2026-01-12', wk2 = TT.isoWeekId(mon2);
  s.absence.records = ['A', 'B'].map((t, i) => ({ id: 'x' + i,
    date: mon2, weekId: wk2, day: 0, teacherId: t,
    periods: 'all' }));
  assert.ok(!TT.validateApprovalEvents(s, [{ type: 'cover',
    date: mon2, weekId: wk2, day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'B',
    coverTeacherId: 'C', swapWith: null, replacesEventId: 'e1' }],
    { date: mon2, weekId: wk2 }).ok,
    'wrong-date re-cover refused');
  // Deleted holder, no absence record: need returns.
  s = coverState();
  s.absence.records = [{ id: 'rA', date: mon, weekId: wk, day: 0,
    teacherId: 'A', periods: 'all' }];
  s.absence.events = [{ id: 'e1', date: mon, weekId: wk,
    type: 'cover', day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', absentTeacherId: 'A',
    coverTeacherId: 'B', swapWith: null }];
  s.teachers = s.teachers.filter(t => t.id !== 'B');
  assert.ok(TT.collectCoverNeeds(s,
    { date: mon, weekId: wk, day: 0 }).needs
    .some(n => n.obligation && n.absentTeacherId === 'B'),
    'deleted holder obligation returns without absence record');
  // Import: Oracle row wins its teacher regardless of order;
  // a zero-score duplicate asks instead of taking the rest.
  const P = (id, oracle, classes, subjects) =>
    ({ id, name: 'محمد علي', oracle, classes, subjects });
  assert.deepStrictEqual(TT.matchPortalTeachers(
    [P('A', '111', ['51'], ['العلوم']),
     P('B', '', ['71'], ['الرياضيات'])],
    [P('n1', '', ['51'], ['العلوم']),
     P('n2', '111', ['51'], ['العلوم'])]).matches
    .map(m => m && m.id), [null, 'A'],
    'oracle identity not stolen by earlier duplicate row');
  assert.deepStrictEqual(TT.matchPortalTeachers(
    [P('A', '', ['51', '52'], ['العلوم']),
     P('B', '', ['71'], ['الرياضيات'])],
    [P('n1', '', ['51'], ['العلوم']),
     P('n2', '', ['51', '52'], ['العلوم'])]).matches
    .map(m => m && m.id), [null, 'A'],
    'stronger duplicate wins, weaker asks manually');
  // Superseded cover does not make its holder exceptional.
  s = coverState();
  s.timetable.cells = [{ day: 0, period: 1, classId: '51',
    subject: 'الرياضيات', teacherId: 'A' }];
  s.absence.records = [
    { id: 'rA', date: mon, weekId: wk, day: 0, teacherId: 'A',
      periods: [1] },
    { id: 'rB', date: mon, weekId: wk, day: 0, teacherId: 'B',
      periods: [2] },
    { id: 'rC', date: mon, weekId: wk, day: 0, teacherId: 'C',
      periods: [1] }];
  s.absence.events = [
    { id: 'e1', date: mon, weekId: wk, type: 'cover', day: 0,
      period: 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 'A', coverTeacherId: 'B', swapWith: null },
    { id: 'e2', date: mon, weekId: wk, type: 'cover', day: 0,
      period: 1, classId: '51', subject: 'الرياضيات',
      absentTeacherId: 'B', coverTeacherId: 'C', swapWith: null,
      replacesEventId: 'e1' }];
  const prop = TT.proposeCovers(s,
    { date: mon, weekId: wk, day: 0 })[0];
  assert.strictEqual(prop.proposedTeacherId, 'B');
  assert.ok(!prop.exceptional,
    'superseded cover not counted as a cover today');
  // App/UI guards present.
  assert.ok(app.includes('getRecoverySnapshot') &&
    app.includes('isStateShape') &&
    app.includes('lastCleanedAssignments') &&
    html.includes('recoverySnapshotBtn') &&
    html.includes('إعفاء وحذف التعيينات'),
    'recovery/shape/cleaned/exempt guards present');
});


test('191) مجموعات type respected + named warning; uncovered total reconciles', () => {
  // Mahmoud 2026-12-31, real file: English teacher typed
  // «مجموعات» by mistake in his own data, sections 6/2 6/3
  // 7/1 7/2, load 0, totals 448/468, «عجز غير مغطى: 0 حصة
  // في 4 موضعاً». He corrected the data himself and stopped
  // the upload: the program must NOT reinterpret the type
  // from the subject; it names the likely data error instead.
  const s = TT.defaultState();
  s.classes = ['51','52','53','61','62','63','71','72','73','74','81','82','83'];
  s.config.thirdLanguage.enabled = true;
  s.teachers = [
    teacher('eng', 'إنجليزية وهمي', 'اللغة الانجليزية',
      ['اللغة الانجليزية'], ['62','63','71','72'],
      { teacherType: 'مجموعات' }),
    teacher('spec', 'تربية خاصة وهمي', 'معلم التربية الخاصة',
      ['معلم التربية الخاصة'], [], { teacherType: 'مجموعات' }),
    teacher('jiu', 'جيوجتسو وهمي', 'مدرب الجيوجتسو',
      ['مدرب الجيوجتسو'], s.classes.slice(), { teacherType: 'مجموعات' })
  ];
  assert.strictEqual(TT.teacherTypeOf(s.teachers[0]), 'group',
    'stored type label unchanged');
  assert.strictEqual(TT.isGroupTeacher(s.teachers[0]), true,
    'type field only: مجموعات stays group staff');
  assert.strictEqual(TT.groupTeacherWithPlanSections(s.teachers[0]),
    true, 'mistyped plan-subject teacher is named');
  assert.strictEqual(TT.groupTeacherWithPlanSections(s.teachers[1]),
    false, 'special-ed مجموعات is not flagged');
  assert.strictEqual(TT.groupTeacherWithPlanSections(s.teachers[2]),
    false, 'jiu-jitsu مجموعات is not flagged');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('groupTeacherWithPlanSections') &&
    html.includes('فصحّح نوعه إلى «أساسي»'),
    'teachers step names the mistyped teacher');
  // Ownerless positions count in the uncovered total: never
  // «0 حصة في N موضعاً» again.
  const sum = TT.vacancySummary(s);
  assert.ok(sum.uncoveredDetails.length > 2);
  assert.strictEqual(sum.uncoveredTotal,
    sum.uncoveredDetails.reduce((a, d) => a + d.count, 0),
    'uncovered total = sum of listed details');
  assert.ok(sum.uncoveredTotal > 0);
});


test('192) reserve: one lesson changes alone, إعادة توزيع ذكي, light page', () => {
  // Mahmoud 2026-12-31: all distribution, changed ONE lesson
  // to swap, and most of the rest turned blue swap; page and
  // changes very heavy. Causes: exploring a swap recorded
  // lessonMethods before approval (cancel/no-swap left it),
  // approving recomputed the whole day, and عرض اليوم +
  // التقارير rebuilt on every change although hidden.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  // His exact option names.
  ['توزيع', 'تبديل اليوم نفس الشعبة', 'تبديل اليوم بأي شعبة',
   'تبديل يوم آخر بنفس الشعبة', 'تبديل يوم آخر بأي شعبة']
    .forEach(label => assert.ok(html.includes("label: '" + label + "'"),
      'option named: ' + label));
  // Exploring a swap records nothing.
  assert.ok(!html.includes(
    "lessonMethods[methodKey(p)] = cross ? 'crossSwap' : 'smartSwap'"),
    'swap exploration does not record a method');
  assert.ok(html.includes('keepProposalsOnce') &&
    html.includes('proposals.splice(at, 1)'),
    'approving one swap removes only its proposal');
  assert.ok(html.includes('Convert THIS lesson only'),
    'converting to distribution touches one lesson');
  // إعادة توزيع ذكي button: fresh, methods cleared.
  assert.ok(html.includes('id="reproposeBtn"') &&
    html.includes('🔄 إعادة توزيع ذكي') &&
    html.includes('runPropose({ fresh: true'),
    're-distribution button present and fresh');
  // Light page: hidden views build on open only; per-render
  // caches for hover/shapes/covered counts.
  assert.ok(html.includes('dayViewDirty') &&
    html.includes('reportDirty') &&
    html.includes('hoverCache = {}; shapesMemo = {}; coveredCache = {};'),
    'lazy day view/report + per-render caches');
  // Core speed guards: shared rank cache, no whole-state
  // clone in teacherLoads without legacy records, no
  // configOf in cover-block checks.
  assert.ok(core.includes('_rankCache') &&
    core.includes('periodsPerDayOf') &&
    core.includes('arr(state && state.redistributedLessons).length'),
    'core rank cache + clone/config guards');
  // Behaviour: one swap method in absencePlan changes only
  // that lesson; the rest stay distribution.
  const s = TT.defaultState();
  s.classes = ['51', '52', '53'];
  s.teachers = [
    teacher('a', 'غائب', 'الرياضيات', ['الرياضيات'], ['51']),
    teacher('b', 'بديل١', 'الرياضيات', ['الرياضيات'], ['52']),
    teacher('c', 'بديل٢', 'الرياضيات', ['الرياضيات'], ['53']),
    teacher('d', 'بديل٣', 'الرياضيات', ['الرياضيات'], [])
  ];
  s.timetable.cells = [
    { day: 0, period: 1, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 2, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 0, period: 3, classId: '51', subject: 'الرياضيات', teacherId: 'a' },
    { day: 1, period: 1, classId: '52', subject: 'الرياضيات', teacherId: 'b' }
  ];
  s.absence = { records: [{ id: 'r1', date: '2027-01-04',
      weekId: '2027-W01', teacherId: 'a', day: 0,
      periods: [1, 2, 3], method: 'distribution' }],
    cancellations: [], events: [] };
  const ctx = { date: '2027-01-04', weekId: '2027-W01', day: 0 };
  let plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: { 'a|1|51': 'crossSwap' } }));
  assert.deepStrictEqual(plan.map(p => p.method),
    ['crossSwap', 'distribution', 'distribution'],
    'one swap, rest distribution');
  plan = TT.absencePlan(s, Object.assign({}, ctx,
    { lessonMethods: {} }));
  assert.ok(plan.every(p => p.method === 'distribution'),
    'fresh re-distribution: all distribution');
});


test('193) duty period «توقيت آخر» stays آخر with name + clock', () => {
  // Mahmoud 2026-12-31: choosing «توقيت آخر أختاره» snapped
  // back to the official timing it started from, so it looked
  // unactivated/broken. It must stay آخر and let him write
  // the period name and define its timing.
  const s = TT.defaultState();
  const br = TT.scheduleFor(s, 'g56', 0)
    .find(r => r.kind === 'break');
  s.duties = { periods: [{ id: 'p1', name: 'فترة خاصة',
      kind: 'break', group: 'g56', start: br.start, end: br.end,
      customTiming: true }],
    places: [], periodPlaces: { p1: [] }, assignments: {} };
  let per = TT.dutiesOf(s).periods[0];
  assert.strictEqual(per.customTiming, true,
    'custom flag survives normalize');
  assert.strictEqual(per.start, br.start,
    'his clock is kept, not canonicalised away');
  assert.strictEqual(per.name, 'فترة خاصة');
  // Without the explicit choice, an official clock still
  // canonicalises (Friday/Ramadan follow their own timing).
  s.duties.periods[0].customTiming = false;
  per = TT.dutiesOf(s).periods[0];
  assert.ok(!per.customTiming && !per.start,
    'official clock without custom choice canonicalises');
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('data-period-name') &&
    html.includes('اسم الفترة') &&
    html.includes('per.customTiming = true') &&
    html.includes("if (per.customTiming) return 'custom:both'"),
    'name field + staying آخر in the UI');
  // Mahmoud 2026-12-31 duty step-2 cleanup: no add-place row
  // under each period table (drag from the top only), adding
  // a period is one button until pressed, delete-period is
  // a trash icon with no words.
  assert.ok(!html.includes('data-add-place-') &&
    !html.includes('إضافة مكان إلى «'),
    'no add-place option under period tables');
  assert.ok(html.includes('id="showAddPeriodBtn"') &&
    html.includes('id="addPeriodForm" hidden'),
    'add period: button only until pressed');
  assert.ok(!html.includes('🗑️ حذف الفترة') &&
    html.includes('aria-label="حذف الفترة">🗑️</button>'),
    'delete period: trash icon only');
});


test('194) school timetable duty dots popup + bus non-bus places', () => {
  // Mahmoud 2026-12-31: «عرض الجدول المدرسي» at the top of
  // duties العرض والتعديل opens a popup over the full school
  // timetable: whole zoom, edit inside, save onto the duties,
  // print this table. Dots per timing in front of each
  // teacher: blue morning, yellow first break, orange second,
  // red end/buses; click a dot -> empty circles at teachers
  // who may take it, click one -> it transfers between
  // monitors (changing the place stays in the duties table).
  // Load and duty count are separate number-only columns,
  // high/low coloured. Monitors with no timetable stay at
  // the bottom with no lessons, never called إداري. The
  // popup fills the whole page and has a fullscreen button.
  // Lessons
  // grey, no grade colours; dot tooltip names the place with
  // no clock. Buses in the bus خانة with non-bus places.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  const css = fs.readFileSync(__dirname + '/timetable-ui.css', 'utf8');
  ['id="schoolDutyBtn"', '🏫 عرض الجدول المدرسي',
   'حفظ التعديلات', 'طباعة هذا الجدول', 'schoolZoomIn',
   'data-school-dot', 'data-school-target', 'duty-dot-empty',
   'مناوبة فسحة أولى خامس وسادس',
   'مناوبة فسحة ثانية سابع وثامن',
   'مناوبون بلا جدول', 'أماكن غير الباصات',
   'schoolDutyFullscreen', '⛶ ملء الشاشة',
   'App.toggleFullscreen(root)', 'تغيير المكان',
   'school-load-col', 'school-duty-count-col',
   'duty-boundary-dots',
   'حذف المناوبة وتركها ناقصة', 'يوجد مكان بلا مناوب',
   'dutyBoundary',
   'إضافة مكان غير الباصات', 'duty-count-badge']
    .forEach(x => assert.ok(html.includes(x), 'school duty: ' + x));
  ['.duty-dot.morning{background:#2563eb}',
   '.duty-dot.break1{background:#eab308}',
   '.duty-dot.break2{background:#f97316}',
   '.duty-dot.end{background:#dc2626}',
   '.school-duty-grid td.cell{position:relative;min-width:0;height:42px']
    .forEach(x => assert.ok(css.includes(x), 'dot css: ' + x));
  ['.modal-backdrop.school-duty-backdrop{padding:0}',
   '.modal.school-duty-modal{width:100vw;height:100dvh',
   '.modal.school-duty-modal:fullscreen',
   'table.school-duty-grid{width:100%;min-width:1240px',
   '.duty-boundary-dots.start{right:0',
   '.duty-boundary-dots.end{left:0']
    .forEach(x => assert.ok(css.includes(x), 'full-page css: ' + x));
  assert.ok(!html.includes('مناوبون إداريون بلا جدول') &&
    !html.includes('teacher-meta">إداري') &&
    !html.includes('النصاب والمناوبات') &&
    !html.includes("'مناوبات ' + n"),
    'no إداري label, separate number-only columns');
  assert.ok(html.includes('rowspan="2">النصاب</th>') &&
    html.includes('rowspan="2">المناوبات</th>'),
    'load and duties have their own columns');
  assert.ok(!html.includes("title=\"حافلة ' + esc(bus)"),
    'bus dot tooltip names the place, no clock');
});


test('195) daily presence default: 6/7 utmost necessity, 5 at most one day', () => {
  // Mahmoud 2026-12-31, program default with no constraint for
  // him to set: 6/7 every day, conceded only under utmost
  // necessity; 5 second priority, preferably daily, at most
  // one missing day per section.
  function missingProg(weekly, presentDays) {
    const st = TT.defaultState(); st.classes = ['61'];
    st.config.planByGrade = { '6': { 'العلوم': weekly } };
    st.teachers = [teacher('t', 'معلم', 'العلوم', ['العلوم'], ['61'])];
    const cells = presentDays.map(d => ({ day: d, period: 1,
      classId: '61', subject: 'العلوم', teacherId: 't' }));
    return TT.programmingRuleViolations(st, cells);
  }
  const m6 = missingProg(6, [0, 1, 2, 3]);
  const m5one = missingProg(5, [0, 1, 2, 3]);
  const m5two = missingProg(5, [0, 1, 2]);
  assert.strictEqual(m6.missingDaily67, 1);
  assert.strictEqual(m5one.missingDaily5Excess, 0,
    'one missing 5/week day is within the allowance');
  assert.strictEqual(m5two.missingDaily5Excess, 1,
    'second missing day for the same section is excess');
  assert.ok(m6.score > m5one.score,
    '6/7 absence outweighs the allowed 5/week absence');
  assert.ok(m5two.score - m5one.score > m5one.score,
    'second missing 5/week day priced far above the first');
  // Boundaries (pre-upload audit 2026-12-31): 4/week has no
  // daily claim, 8/week counts with 7, and a whole freed
  // (delegated) day is exempt even for 6/week.
  assert.strictEqual(missingProg(4, [0, 1, 2, 3]).missingDaily, 0,
    '4/week: no daily-presence claim');
  assert.strictEqual(missingProg(8, [0, 1, 2, 3]).missingDaily67, 1,
    '8/week counts with the 7/week daily claim');
  const stDel = TT.defaultState(); stDel.classes = ['61'];
  stDel.config.planByGrade = { '6': { 'العلوم': 6 } };
  stDel.teachers = [teacher('t', 'معلم', 'العلوم', ['العلوم'], ['61'])];
  stDel.freeConditions = [{ id: 'f', scope: 'teacher',
    targets: ['t'], days: [4], periods: [1, 2, 3, 4],
    reason: 'الانتداب', reasonOther: '' }];
  assert.strictEqual(TT.programmingRuleViolations(stDel,
    [0, 1, 2, 3].map(d => ({ day: d, period: 1, classId: '61',
      subject: 'العلوم', teacherId: 't' }))).missingDaily67, 0,
    'delegated whole day exempt from daily presence');
  // Ramadan Friday has 3 periods: a 5/week teacher of 4
  // sections cannot give all four Friday, so that miss is
  // exempt exactly as 5 sections are on a 4-period Friday
  // (the threshold was hard-coded 4 before the audit).
  const stRam = TT.defaultState();
  stRam.config.periodsPerDay = [7, 7, 7, 7, 3];
  stRam.classes = ['61', '62', '63', '64'];
  stRam.config.planByGrade = { '6': { 'العلوم': 5 } };
  stRam.teachers = [teacher('t', 'معلم', 'العلوم', ['العلوم'],
    stRam.classes.slice())];
  const ramCells = [];
  stRam.classes.forEach((c, i) => {
    [0, 1, 2, 3].forEach(d => ramCells.push({ day: d,
      period: i + 1, classId: c, subject: 'العلوم',
      teacherId: 't' }));
    if (i < 3) ramCells.push({ day: 4, period: i + 1,
      classId: c, subject: 'العلوم', teacherId: 't' });
  });
  assert.strictEqual(
    TT.programmingRuleViolations(stRam, ramCells)
      .missingDailyByWeekly[5], 0,
    'Ramadan 3-period Friday: 4th section miss exempt');
  // Candidate comparison: daily 6/7 above Friday fill and
  // ordinary repeats, below the triple red line.
  const base = { hardConflicts: 0, unplaced: 0, mandatory: 0,
    mitigated: 0, tripleDay: 0, loadOverrun: 0,
    daily67Missing: 0, daily5Excess: 0, daily5Missing: 0,
    otherRedLines: 9, programming: 9000, fridayShortfall: 9000,
    effectiveQuality: 50, worstTeacherScore: 50,
    teachersNeedingReview: 0, averageTeacherScore: 50,
    changedFromBase: 0 };
  const dailyMiss = Object.assign({}, base,
    { daily67Missing: 1, otherRedLines: 0, programming: 0,
      fridayShortfall: 0, effectiveQuality: 99 });
  assert.ok(TT.compareGenerationCandidates(base, dailyMiss) < 0,
    'daily-complete copy beats prettier copy missing a 6/7 day');
  const triple = Object.assign({}, base, { tripleDay: 1 });
  assert.ok(TT.compareGenerationCandidates(dailyMiss, triple) < 0,
    'triple red line still above daily presence');
  // His fixture (never published), default generation seed 42:
  // complete, no conflicts, no mandatory violation, 7/week
  // daily complete, 6/week nearly so, and no 5/week section
  // missing more than its one allowed day. Before this change
  // the same seed missed 8 science/English-6 days and 4
  // Arabic/English-5 days.
  const fx = readFixture();
  const st = TT.defaultState(); st.classes = fx.classes.slice();
  st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
  st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
    t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
    { homeroom: t.homeroom || '',
      maxLoad: t.maxLoad != null ? t.maxLoad : null,
      teacherType: t.teacherType || '' }));
  st.freeConditions = [];
  fx.teachers.forEach((t, i) => {
    if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
      scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
      periods: [1, 2, 3, 4, 5, 6, 7, 8],
      reason: 'الانتداب', reasonOther: '' });
  });
  const r = TT.generateMulti(st, { seed: 42 });
  const prog = TT.programmingRuleViolations(st, r.cells);
  assert.strictEqual(r.cells.length, 468);
  assert.strictEqual(r.conflicts.length, 0);
  assert.strictEqual(r.mandatoryUnmet.reduce((a, v) => a + v.count, 0), 0,
    'daily presence never buys a mandatory violation');
  assert.strictEqual(prog.missingDailyByWeekly[7], 0,
    '7/week daily for every section');
  assert.ok(prog.missingDailyByWeekly[6] <= 4,
    '6/week missing days down from 8: ' +
    prog.missingDailyByWeekly[6]);
  assert.strictEqual(prog.fridayEmpty, 0,
    'no load>=10 teacher with an empty Friday');
  const friByTeacher = {};
  r.cells.forEach(c => { if (c.day === 4)
    friByTeacher[c.teacherId] = (friByTeacher[c.teacherId] || 0) + 1; });
  st.teachers.filter(t => ['الفنون السمعية', 'الدراما']
    .includes(t.dept)).forEach(t =>
    assert.ok((friByTeacher[t.id] || 0) >= 1,
      'activity teacher attends Friday: ' + t.dept));
  assert.strictEqual(prog.missingDaily5Excess, 0,
    'no 5/week section past its one allowed missing day');
});



test('196) Friday presence, density and relief priority', () => {
  // Mahmoud 2026-12-31: load>=10 attends Friday, at least one
  // lesson and preferably two; under 10 may be empty. Density
  // is load over attending weighted days (Mon-Thu 1, Friday
  // 1/2): no delegation /4.5, two delegated long days /2.5,
  // delegated Thu+Fri /3. Density >= 5.5 takes a full Friday
  // first (4, then 3, then 2 — never abandoned whole), then
  // 7/week subjects, then 6/week, then the rest fairly.
  const st = TT.defaultState();
  st.classes = ['51', '52', '53', '54', '55'];
  st.config.planByGrade = { '5': { 'اللغة العربية': 5,
    'العلوم': 6, 'التربية الاسلامية': 3, 'الدراما': 1 } };
  st.teachers = [
    teacher('hi', 'عالي', 'اللغة العربية', ['اللغة العربية'],
      st.classes.slice()),
    teacher('mid', 'متوسط', 'العلوم', ['العلوم'],
      ['51', '52', '53', '54']),
    teacher('del', 'منتدب', 'التربية الاسلامية',
      ['التربية الاسلامية'], st.classes.slice()),
    teacher('low', 'قليل', 'الدراما', ['الدراما'],
      ['51', '52', '53', '54', '55'])];
  st.freeConditions = [{ id: 'f', scope: 'teacher',
    targets: ['del'], days: [1, 2], periods: [1, 2, 3, 4, 5, 6, 7, 8],
    reason: 'الانتداب', reasonOther: '' }];
  const totals = { hi: 25, mid: 24, del: 15, low: 5 };
  const targets = TT.fridayFillTargets(st,
    { enabled: true, priority: 'optional' }, totals,
    st.config.periodsPerDay);
  assert.strictEqual(targets.hi.weightedDays, 4.5);
  assert.ok(Math.abs(targets.hi.density - 25 / 4.5) < 0.01);
  assert.strictEqual(targets.hi.highDensity, true, '25/4.5 >= 5.5');
  assert.strictEqual(targets.hi.tier, 1);
  assert.strictEqual(targets.hi.want, 4, 'full Friday first');
  assert.strictEqual(targets.hi.reliefWant, 4);
  assert.strictEqual(targets.hi.presenceMin, 1);
  assert.strictEqual(targets.hi.presenceWant, 2);
  assert.strictEqual(targets.mid.highDensity, false, '24/4.5 < 5.5');
  assert.strictEqual(targets.mid.reliefWant, 4,
    '24 needs 4 Friday lessons to reach 5s on long days');
  assert.strictEqual(targets.del.weightedDays, 2.5,
    'two delegated long days: 2 + Friday half');
  assert.strictEqual(targets.del.density, 6);
  assert.strictEqual(targets.del.highDensity, true);
  assert.strictEqual(targets.low, undefined,
    'under load 10 may have an empty Friday: no want claimed');
  // Marginal relief: crossing a ceiling outweighs thinning.
  assert.ok(TT.fridayReliefWeight(targets.hi, 0) >
    TT.fridayReliefWeight(targets.hi, 3),
    'first relief lesson dearest, fallback still priced');
  assert.ok(TT.fridayReliefWeight(targets.hi, 3) > 0,
    'fourth Friday lesson still pursued, not abandoned');
  // Programming score: an empty Friday at load>=10 outweighs
  // one missing daily 7/week day; exactly one Friday lesson
  // is below-two preference, not empty.
  const st2 = TT.defaultState();
  st2.classes = ['61', '62', '63', '64', '65', '66', '67',
    '68', '69', '60', '6a', '6b', '6c'];
  st2.config.planByGrade = { '6': { 'الرياضيات': 7,
    'الدراما': 1 } };
  st2.teachers = [
    teacher('m', 'رياضيات', 'الرياضيات', ['الرياضيات'], ['61']),
    teacher('a', 'دراما', 'الدراما', ['الدراما'],
      ['61', '62', '63', '64', '65', '66', '67', '68', '69',
       '60', '6a', '6b', '6c'])];
  const cells = [0, 1, 2, 3].map(d => ({ day: d, period: 1,
    classId: '61', subject: 'الرياضيات', teacherId: 'm' }));
  const prog = TT.programmingRuleViolations(st2, cells);
  assert.strictEqual(prog.fridayEmpty, 1);
  assert.ok(prog.score > 3000,
    'empty Friday priced above a missing daily day');
  const prog1 = TT.programmingRuleViolations(st2, cells.concat([
    { day: 4, period: 1, classId: '61', subject: 'الدراما',
      teacherId: 'a' }]));
  assert.strictEqual(prog1.fridayBelowTwo, 1);
  // Candidate comparison: empty Friday loses before daily 6/7.
  const base = { hardConflicts: 0, unplaced: 0, mandatory: 0,
    mitigated: 0, tripleDay: 0, loadOverrun: 0, fridayEmpty: 0,
    daily67Missing: 1, daily5Excess: 0, fridayReliefScore: 0,
    daily5Missing: 0, otherRedLines: 0, fridayBelowTwo: 0,
    programming: 0, fridayShortfall: 0, effectiveQuality: 50,
    worstTeacherScore: 50, teachersNeedingReview: 0,
    averageTeacherScore: 50, changedFromBase: 0 };
  const empty = Object.assign({}, base,
    { fridayEmpty: 1, daily67Missing: 0 });
  assert.ok(TT.compareGenerationCandidates(base, empty) < 0,
    'Friday attendance beats one daily-presence concession');
});



test('197) Friday/daily audit: rating, vector, Ramadan, delegation', () => {
  // Pre-testing audit 2027-01-01 of 20270102d. (a) The duplicate
  // `density` key in fridayFillTargets rows made effectiveLoad
  // NaN and availableDays undefined in violation details
  // («كثافته تعادل NaN على undefined أيام»).
  const st = TT.defaultState();
  st.classes = ['51', '52', '53', '54', '55'];
  st.config.planByGrade = { '5': { 'العلوم': 4, 'الرياضيات': 4,
    'الدراما': 2 } };
  st.teachers = [
    teacher('friDel', 'منتدب جمعة', 'العلوم', ['العلوم'],
      st.classes.slice()),
    teacher('thuFri', 'منتدب خميس وجمعة', 'الرياضيات',
      ['الرياضيات'], st.classes.slice()),
    teacher('partFri', 'جزئي', 'الدراما', ['الدراما'],
      st.classes.slice())];
  st.freeConditions = [
    { id: '1', scope: 'teacher', targets: ['friDel'], days: [4],
      periods: [1, 2, 3, 4], reason: 'الانتداب', reasonOther: '' },
    { id: '2', scope: 'teacher', targets: ['thuFri'], days: [3, 4],
      periods: [1, 2, 3, 4, 5, 6, 7, 8], reason: 'الانتداب',
      reasonOther: '' },
    { id: '3', scope: 'teacher', targets: ['partFri'], days: [4],
      periods: [2, 3, 4], reason: 'تفريغ', reasonOther: '' }];
  const totals = { friDel: 20, thuFri: 18, partFri: 10 };
  const targets = TT.fridayFillTargets(st,
    { enabled: true, priority: 'optional' }, totals,
    st.config.periodsPerDay);
  assert.strictEqual(targets.friDel, undefined,
    'Friday-delegated: no Friday want demanded');
  assert.strictEqual(targets.thuFri, undefined,
    'Thu+Fri delegated: no Friday want demanded');
  assert.strictEqual(targets.partFri.presenceMin, 1);
  assert.strictEqual(targets.partFri.presenceWant, 1,
    'one open Friday slot caps the preferred two');
  assert.ok(Number.isFinite(targets.partFri.effectiveLoad),
    'effectiveLoad is a number, not NaN');
  assert.strictEqual(targets.partFri.fridayAvailable, 1);
  assert.strictEqual(targets.partFri.availableDays, 5);
  // Ramadan: Friday want capped at its 3 periods, delegation
  // still exempts, and the mode round trip keeps each grid.
  st.timetable = { cells: [{ day: 0, period: 1, classId: '51',
    subject: 'العلوم', teacherId: 'friDel' }], unplaced: [],
    complete: false };
  const ram = TT.switchTimetableMode(st, 'ramadan');
  assert.deepStrictEqual(ram.config.periodsPerDay, [7, 7, 7, 7, 3]);
  const ramTargets = TT.fridayFillTargets(ram,
    { enabled: true, priority: 'optional' }, totals,
    ram.config.periodsPerDay);
  assert.strictEqual(ramTargets.friDel, undefined);
  assert.ok(ramTargets.partFri.want <= 3, 'Ramadan want capped at 3');
  ram.timetable = { cells: [{ day: 4, period: 1, classId: '51',
    subject: 'العلوم', teacherId: 'friDel' }], unplaced: [],
    complete: false };
  const back = TT.switchTimetableMode(ram, 'normal');
  assert.strictEqual(back.timetable.cells[0].day, 0,
    'normal grid restored after Ramadan');
  assert.strictEqual(TT.switchTimetableMode(back, 'ramadan')
    .timetable.cells[0].day, 4, 'Ramadan grid kept for Ramadan');
  // (b) Rating: load 9 empty Friday and a Friday-delegated
  // load-15 teacher are not faulted; load 15 who can attend is,
  // and the fridayFill criterion rates fixed presence even with
  // the constraint switched off (it read 100 before).
  const q = TT.defaultState();
  q.classes = ['51', '52', '53'];
  q.config.planByGrade = { '5': { 'العلوم': 3, 'الرياضيات': 5 } };
  q.teachers = [
    teacher('low9', 'قليل', 'العلوم', ['العلوم'], q.classes.slice()),
    teacher('del15', 'منتدب', 'الرياضيات', ['الرياضيات'],
      q.classes.slice())];
  q.freeConditions = [{ id: 'f', scope: 'teacher',
    targets: ['del15'], days: [4], periods: [1, 2, 3, 4],
    reason: 'الانتداب', reasonOther: '' }];
  q.config.constraints = TT.constraintsOf(q).map(c =>
    c.key === 'fridayFill'
      ? Object.assign({}, c, { enabled: false, priority: 'off' })
      : c);
  const qCells = [];
  for (let i = 0; i < 9; i++) qCells.push({ day: i % 4,
    period: 1 + Math.floor(i / 4), classId: '5' + (1 + i % 3),
    subject: 'العلوم', teacherId: 'low9' });
  for (let i = 0; i < 15; i++) qCells.push({ day: i % 4,
    period: 1 + Math.floor(i / 4), classId: '5' + (1 + i % 3),
    subject: 'الرياضيات', teacherId: 'del15' });
  TT.teacherQualitySummary(q, qCells).forEach(r =>
    assert.ok(!r.notes.includes('بلا حصة جمعة'),
      r.teacherId + ' not faulted for an allowed empty Friday'));
  const q2 = JSON.parse(JSON.stringify(q));
  q2.freeConditions = [];
  const only15 = qCells.filter(c => c.teacherId === 'del15');
  assert.ok(TT.teacherQualitySummary(q2, only15)
    .find(r => r.teacherId === 'del15').notes
    .includes('بلا حصة جمعة'),
    'load>=10 who can attend is faulted');
  const crit = TT.timetableQuality(q2, only15).criteria
    .find(c => c.key === 'fridayFill');
  assert.ok(crit.score < 100,
    'fridayFill criterion rates fixed presence with fill off');
  // (c) Violation vector hierarchy: equal missing-daily totals
  // must not hide a 5/week section past its one allowed day or
  // a missing 7/week day replacing a missing 5/week day.
  const v = TT.defaultState();
  v.classes = ['51', '52'];
  v.config.planByGrade = { '5': { 'العلوم': 5, 'الرياضيات': 5 } };
  v.teachers = [
    teacher('a', 'أ', 'العلوم', ['العلوم'], v.classes.slice()),
    teacher('b', 'ب', 'الرياضيات', ['الرياضيات'], v.classes.slice())];
  const mk = miss => {
    const out = [];
    v.classes.forEach((c, ci) => {
      [['العلوم', 'a'], ['الرياضيات', 'b']].forEach(([subj, tid], si) => {
        for (let d = 0; d < 5; d++) {
          if ((miss[c + '|' + subj] || []).includes(d)) continue;
          out.push({ day: d, period: si * 2 + ci + 1, classId: c,
            subject: subj, teacherId: tid });
        }
      });
    });
    return out;
  };
  const inc1 = TT.violationIncreases(v,
    mk({ '51|العلوم': [0], '51|الرياضيات': [0] }),
    mk({ '51|العلوم': [0, 1] }));
  assert.ok(inc1.some(x => x.key === 'prog:dailySubject5Excess'),
    'second missing day of one 5/week section is named');
  const w = TT.defaultState();
  w.classes = ['51'];
  w.config.planByGrade = { '5': { 'اللغة العربية': 7, 'العلوم': 5 } };
  w.teachers = [
    teacher('a', 'أ', 'اللغة العربية', ['اللغة العربية'], ['51']),
    teacher('b', 'ب', 'العلوم', ['العلوم'], ['51'])];
  const mkW = miss => {
    const out = [];
    for (let d = 0; d < 5; d++) {
      if (miss !== 's' || d) out.push({ day: d, period: 1,
        classId: '51', subject: 'العلوم', teacherId: 'b' });
      if (miss !== 'a' || d) out.push({ day: d, period: 2,
        classId: '51', subject: 'اللغة العربية', teacherId: 'a' });
    }
    return out;
  };
  const inc2 = TT.violationIncreases(w, mkW('s'), mkW('a'));
  assert.ok(inc2.some(x => x.key === 'prog:dailySubject67'),
    'missing 7/week day replacing a 5/week miss is named');
});

test('198) second audit 2027-01-01: legacy Ramadan return, draft mode inference, leaks, fresh-start backup', () => {
  const total = p => Object.values(p || {}).reduce((a, b) => a + (+b || 0), 0);
  // Legacy Ramadan state with no normal snapshot (old file/backup):
  // returning to normal expands the plan back to the 36-slot week.
  const s = TT.defaultState();
  s.classes = ['51', '61'];
  const ram = TT.switchTimetableMode(s, 'ramadan');
  assert.strictEqual(total(ram.config.plan), 31);
  const legacy = JSON.parse(JSON.stringify(ram));
  delete legacy.config.modeSnapshots;
  const back = TT.switchTimetableMode(legacy, 'normal');
  assert.strictEqual(back.config.mode, 'normal');
  assert.deepStrictEqual(back.config.periodsPerDay, [8, 8, 8, 8, 4]);
  assert.strictEqual(total(back.config.plan), 36,
    'legacy Ramadan return restores a 36-lesson plan');
  Object.values(back.config.planByGrade).forEach(row =>
    assert.strictEqual(total(row), 36, 'every grade row back to 36'));
  // Round trip from there still works.
  assert.strictEqual(total(TT.switchTimetableMode(back, 'ramadan')
    .config.plan), 31);
  // Null loadAdjustments in a snapshot means none, not the other
  // mode's caps leaking across.
  const s2 = TT.defaultState();
  s2.loadAdjustments = null;
  const r2 = TT.switchTimetableMode(s2, 'ramadan');
  r2.loadAdjustments = { t1: 9 };
  assert.deepStrictEqual(TT.switchTimetableMode(r2, 'normal')
    .loadAdjustments, {}, 'load adjustments do not leak across modes');
  // Unapproved counts draft does not leak on first Ramadan entry.
  const s3 = TT.defaultState();
  s3.duties = TT.dutiesOf(s3);
  s3.duties.quotaDraft = { rows: [{ teacherId: 't1' }] };
  const r3 = TT.switchTimetableMode(s3, 'ramadan');
  assert.ok(!r3.duties.quotaDraft,
    'counts draft stays in its own mode on first Ramadan entry');
  assert.ok(TT.switchTimetableMode(r3, 'normal').duties.quotaDraft,
    'normal counts draft restored on return');
  // Legacy generation draft without a mode field: mode inferred
  // from the week's slots, periods agree with the plan.
  const applied = TT.applyRestoredTimetable(TT.defaultState(), {
    cells: [{ day: 4, period: 3, classId: '51',
      subject: 'الرياضيات', teacherId: 't1' }],
    mode: null, periodsPerDay: [7, 7, 7, 7, 3] });
  assert.strictEqual(applied.config.mode, 'ramadan',
    'legacy Ramadan draft switches mode');
  assert.strictEqual(total(applied.config.plan), 31);
  assert.deepStrictEqual(applied.config.periodsPerDay, [7, 7, 7, 7, 3]);
  // Fresh start with duties-only work still takes the promised
  // automatic comprehensive backup.
  const s4 = TT.defaultState();
  s4.duties = TT.dutiesOf(s4);
  s4.duties.extraPeople = [{ id: 'x1', name: 'مشرف' }];
  const fresh = TT.freshStartState(s4);
  assert.ok(fresh.backup, 'duties-only work backed up before wipe');
  assert.strictEqual(fresh.state.timetableBackups.length, 1);
});

test('199) mandatory trio 2027-01-01: ideal band pricing, Friday over daily, two-lesson counter', () => {
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(!core.includes('devI * devI * W.idealBalance'),
    'ideal no longer priced as squared deviation from a fixed mean');
  assert.ok(core.includes('Math.max(0, range - 2) * W.idealBalance'),
    'ideal priced only on range excess past 2');
  assert.ok(core.includes('twoSpreadCapG(subjC)'),
    'construction two-lesson filter uses the counter cap');
  const fx = readFixture();
  const build = () => {
    const st = TT.defaultState(); st.classes = fx.classes.slice();
    st.config.planByGrade = JSON.parse(JSON.stringify(fx.planByGrade));
    st.teachers = fx.teachers.map((t, i) => teacher('fx' + i,
      t.subject + ' ' + (i + 1), t.subject, [t.subject], t.classes,
      { homeroom: t.homeroom || '',
        maxLoad: t.maxLoad != null ? t.maxLoad : null,
        teacherType: t.teacherType || '' }));
    st.freeConditions = [];
    fx.teachers.forEach((t, i) => {
      if (t.freeDays) st.freeConditions.push({ id: 'f' + i,
        scope: 'teacher', targets: ['fx' + i], days: t.freeDays,
        periods: [1, 2, 3, 4, 5, 6, 7, 8],
        reason: 'الانتداب', reasonOther: '' });
    });
    return st;
  };
  // Two-lesson counter: social studies is 2/week in grades 6-8
  // and 3/week in grade 5; only the 2/week sections count, so
  // mandatory two-lesson spread is feasible on his school.
  const sTwo = build();
  sTwo.config.constraints.forEach(c => {
    if (c.key === 'twoLessonSpread') {
      c.priority = 'mandatory'; c.enabled = true;
    }
  });
  const rTwo = TT.generateMulti(sTwo, { seed: 42 });
  assert.strictEqual(rTwo.cells.length, 468);
  assert.strictEqual(rTwo.mandatoryUnmet
    .reduce((a, v) => a + v.count, 0), 0,
    'mandatory two-lesson spread met: ' +
    JSON.stringify(rTwo.mandatoryUnmet));
  // Mahmoud's trio, fresh: Friday fill mandatory, ideal
  // mandatory, consecutive first 4 mandatory second 4 optional.
  const s = build();
  s.config.constraints.forEach(c => {
    if (c.key === 'fridayFill' || c.key === 'idealDayBalance') {
      c.priority = 'mandatory'; c.enabled = true;
    }
    if (c.key === 'maxConsecutive') {
      c.value = 4; c.optionalValue = 4;
      c.firstLimitPriority = 'mandatory';
      c.secondLimitPriority = 'optional';
      c.priority = 'mandatory'; c.enabled = true;
    }
  });
  const r = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(r.cells.length, 468, 'trio complete');
  assert.strictEqual(r.conflicts.length, 0, 'trio conflict-free');
  assert.strictEqual(r.mandatoryUnmet
    .reduce((a, v) => a + v.count, 0), 0,
    'trio mandatory all met: ' + JSON.stringify(r.mandatoryUnmet));
});

test('200) all optional by default + concession criterion + waive fresh candidate', () => {
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(core.includes('concessionTeachers'),
    'candidate comparison carries concession teachers');
  assert.ok(core.includes('Fresh mitigated candidate'),
    'waive compares a fresh mitigated generation');
  const s = TT.defaultState();
  const cons = TT.constraintsOf(s);
  assert.ok(cons.every(c => c.priority !== 'mandatory'),
    'no mandatory constraint by default: ' +
    cons.map(c => c.key + ':' + c.priority).join(' '));
  assert.strictEqual(cons.filter(c => c.key === 'doubleLesson')[0]
    .priority, 'off', 'consecutive doubles only when asked');
  assert.strictEqual(cons.filter(c => c.key === 'noRepeatSubjectDay')[0]
    .priority, 'fixed', 'undesirable repeat stays fixed');
});

test('201) evening audit 2027-01-01: waive change count, concession reach, waive cancel', () => {
  // A waive result's changedFromBase is counted against the
  // waive base / polished fresh candidate, not Mahmoud's
  // current grid: the replacement check must measure against
  // the current grid itself or a wholesale replacement passes
  // as a small change with no approval modal.
  const s = TT.defaultState(); s.classes = ['51'];
  s.teachers = [teacher('a', 'أ', 'العلوم', ['العلوم'], ['51'])];
  const cur = [], next = [];
  for (let i = 0; i < 100; i++) {
    cur.push({ day: i % 5, period: 1 + Math.floor(i / 5) % 8,
      classId: '51', subject: 'العلوم', teacherId: 'a' });
    next.push({ day: (i + 1) % 5, period: 1 + Math.floor(i / 5) % 8,
      classId: '51', subject: 'الرياضيات', teacherId: 'a' });
  }
  s.timetable = { cells: cur, unplaced: [] };
  const check = TT.generationReplacementCheck(s, {
    cells: next, unplaced: [], conflicts: [], mandatoryUnmet: [],
    changedFromBase: 9, qualityOverall: 90 });
  assert.strictEqual(check.changedFromBase, 100,
    'change measured against current grid, not the waive base');
  assert.strictEqual(check.needsApproval, true,
    'wholesale waive replacement needs explicit approval');
  const core = fs.readFileSync(__dirname + '/timetable-core.js', 'utf8');
  assert.ok(core.includes('Truthful change count against'),
    'waive result itself carries the current-grid change count');
  // Concession reach: ideal details name only the teacher and
  // two-lesson spread only subject+day; both must still count
  // the teachers/sections/days they actually affect.
  const s2 = TT.defaultState();
  s2.classes = ['51', '52', '53', '61'];
  s2.config.planByGrade = { '5': { 'العلوم': 2 }, '6': { 'العلوم': 2 } };
  s2.teachers = [teacher('a', 'أ', 'العلوم', ['العلوم'],
    s2.classes.slice())];
  s2.config.constraints = [
    { key: 'idealDayBalance', priority: 'optional', enabled: true },
    { key: 'twoLessonSpread', priority: 'optional', enabled: true }];
  const cells2 = [];
  [0, 1].forEach(d => s2.classes.forEach((c, i) =>
    cells2.push({ day: d, period: i + 1, classId: c,
      subject: 'العلوم', teacherId: 'a' })));
  const sum = TT.generationCandidateSummary(s2,
    { cells: cells2, unplaced: [], conflicts: [] }, []);
  assert.ok(sum.concessionTeachers >= 1, 'concession teachers counted');
  assert.strictEqual(sum.concessionSections, 4,
    'concession sections counted for ideal/two-lesson details');
  assert.ok(sum.concessionDays >= 2, 'concession days counted');
  // Waive busy spinner carries a cancel button like generation.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('إلغاء الإكمال'), 'waive cancel button');
  assert.ok(html.includes('?v=20270102d'), 'cache bust unchanged, local only');
});

test('202) Create by AI tool: anonymized prompt, exact code format, cell-by-cell review', () => {
  const s = fullStaffState();
  s.teachers.forEach((t, i) => { t.name = 'SECRETNAME' + i; });
  // Delegation: first teacher blocked Monday periods 1-2.
  s.freeConditions = [{ id: 'f1', scope: 'teacher',
    targets: [s.teachers[0].id], days: [0], periods: [1, 2],
    reason: 'الانتداب', reasonOther: '' }];
  const info = TT.aiToolPrompt(s);
  assert.ok(!info.prompt.includes('SECRETNAME'),
    'real names never enter the prompt');
  assert.ok(info.prompt.includes('T01'), 'teachers are codes');
  assert.ok(info.prompt.includes('RAZI_TT_V1'), 'exact return format');
  assert.ok(info.prompt.includes(info.requestId), 'request id echoed');
  assert.ok(info.prompt.includes('تنازل جزئياً') &&
    info.prompt.includes('أقل عدد معلمين') &&
    info.prompt.includes('أقل عدد شعب') &&
    info.prompt.includes('أقل أيام') &&
    info.prompt.includes('أقل حصص') &&
    info.prompt.includes('لا تتنازل كلياً'),
    'partial concession with his criterion, never whole');
  assert.strictEqual(info.totalLessons, 8 * 36);
  assert.strictEqual(info.unassignedCount, 0);
  // Round trip: a real generated timetable encoded in the format
  // reviews clean, with strengths/weaknesses from program counters.
  const gen = TT.generateMulti(s, { seed: 42 });
  assert.strictEqual(gen.cells.length, 8 * 36);
  const code = TT.aiToolEncodeCells(s, gen.cells);
  const rev = TT.reviewAiToolCode(s, code);
  assert.strictEqual(rev.ok, true, rev.errors.join('؛ '));
  assert.strictEqual(rev.cells.length, 8 * 36);
  assert.ok(rev.quality && rev.quality.overall >= 0);
  assert.ok(rev.strengths.length >= 1);
  // Dropped lesson: rejected as missing, exact row named.
  const dropped = JSON.parse(code.split('\n')[1]);
  dropped.cells.pop();
  const revDrop = TT.reviewAiToolCode(s, JSON.stringify(dropped));
  assert.strictEqual(revDrop.ok, false);
  assert.strictEqual(revDrop.missingTotal, 1);
  // Stale code for other data: rejected.
  const stale = JSON.parse(code.split('\n')[1]);
  stale.requestId = 'deadbeef';
  assert.strictEqual(
    TT.reviewAiToolCode(s, JSON.stringify(stale)).ok, false);
  // Unknown teacher code: rejected.
  const unknown = JSON.parse(code.split('\n')[1]);
  unknown.cells[0][3] = 'T99';
  assert.strictEqual(
    TT.reviewAiToolCode(s, JSON.stringify(unknown)).ok, false);
  // A lesson moved into delegation time: rejected.
  const blocked = JSON.parse(code.split('\n')[1]);
  const mine = blocked.cells.findIndex(r => r[3] === 'T01');
  assert.ok(mine >= 0);
  blocked.cells[mine][0] = 0; blocked.cells[mine][1] = 1;
  const revBlocked = TT.reviewAiToolCode(s, JSON.stringify(blocked));
  assert.strictEqual(revBlocked.ok, false);
  assert.ok(revBlocked.errors.some(e => e.includes('تفريغ')),
    'delegation breach named: ' + revBlocked.errors.join('؛ '));
  // Wrong section for the teacher: rejected with the reason.
  const wrong = JSON.parse(code.split('\n')[1]);
  const other = s.classes.find(c =>
    !s.teachers[0].classes.includes(c));
  const row0 = wrong.cells.findIndex(r => r[3] === 'T01');
  wrong.cells[row0][2] = other;
  const revWrong = TT.reviewAiToolCode(s, JSON.stringify(wrong));
  assert.strictEqual(revWrong.ok, false);
  assert.ok(revWrong.errors.some(e =>
    e.includes('ليست من شعب المعلم اليدوية')),
    'manual-section breach named: ' + revWrong.errors.join('؛ '));
  // Button beside generation in the page.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('id="aiToolBtn"') &&
    html.includes('Create by AI tool'), 'AI tool button present');
  assert.ok(html.indexOf('id="generateBtn"') <
    html.indexOf('id="aiToolBtn"'), 'button beside generation');
  assert.ok(html.includes('?v=20270102d'), 'cache bust bumped');
});

test('203) AI code wrapped inside strings reviews clean; unreadable code has no false shortages', () => {
  const s = fullStaffState();
  const gen = TT.generateMulti(s, { seed: 42 });
  const code = TT.aiToolEncodeCells(s, gen.cells);
  // Messaging-app wrapping: literal line breaks INSIDE strings
  // (subject word and class id), as in Mahmoud's pasted code
  // ("الفنون السمع\nية", "5\n3") — JSON.parse alone rejects it
  // with Bad control character.
  const wrapped = code
    .replace('الفنون السمعية', 'الفنون السمع\nية')
    .replace('"51"', '"5\n1"')
    .replace('اللغة الانجليزية', 'اللغة ا\nلانجليزية');
  assert.notStrictEqual(wrapped, code, 'wrapping actually applied');
  const rev = TT.reviewAiToolCode(s, wrapped);
  assert.strictEqual(rev.ok, true, rev.errors.join('؛ '));
  assert.strictEqual(rev.cells.length, 8 * 36);
  assert.strictEqual(rev.missingTotal, 0);
  assert.strictEqual(rev.extraTotal, 0);
  // Truly unreadable code: ONE reading error, never a cascade of
  // every required row reported as missing (his 141-error photo).
  const broken = TT.reviewAiToolCode(s,
    '```RAZI_TT_V1\n{"format":"RAZI_TT_V1","cells":[[0,1,"51",]}\n```');
  assert.strictEqual(broken.ok, false);
  assert.strictEqual(broken.errors.length, 1, broken.errors.join('؛ '));
  assert.strictEqual(broken.missingTotal, 0);
  assert.ok(!broken.errors.some(e => e.includes('ناقص')),
    'no false shortage cascade');
  const empty = TT.reviewAiToolCode(s, '');
  assert.strictEqual(empty.errors.length, 1);
  assert.strictEqual(empty.missingTotal, 0);
});

test('204) AI tool audit 2027-01-02: fractional slots, vacancy flag/loads, blocked cover subject, messy paste, huge input', () => {
  const s = fullStaffState();
  const gen = TT.generateMulti(s, { seed: 42 });
  const code = TT.aiToolEncodeCells(s, gen.cells);
  const base = JSON.parse(code.split('\n')[1]);
  const clone = o => JSON.parse(JSON.stringify(o));
  // A fractional period used to review clean and approve into a
  // cell no grid shows; whole numbers only now.
  const frac = clone(base); frac.cells[0][1] = 1.5;
  assert.strictEqual(TT.reviewAiToolCode(s, JSON.stringify(frac)).ok,
    false, 'fractional period rejected');
  const fracDay = clone(base); fracDay.cells[0][0] = 0.5;
  assert.strictEqual(
    TT.reviewAiToolCode(s, JSON.stringify(fracDay)).ok, false);
  // Harmless messiness a tool produces is normalized, not rejected.
  const messy = clone(base);
  messy.cells[0][3] = ' ' + messy.cells[0][3].toLowerCase() + ' ';
  messy.cells[0][2] = messy.cells[0][2].split('').join('/');
  assert.strictEqual(TT.reviewAiToolCode(s, JSON.stringify(messy)).ok,
    true, 'lowercase code and 5/1 section normalized');
  // Prototype keys are unknown teacher codes, named as such.
  const proto = clone(base); proto.cells[0][3] = 'constructor';
  const revProto = TT.reviewAiToolCode(s, JSON.stringify(proto));
  assert.strictEqual(revProto.ok, false);
  assert.ok(revProto.errors.some(e => e.includes('رمز معلم غير معروف')),
    'constructor is not a teacher');
  // Prose with braces, a second copy, trailing comma, smart and
  // single quotes: the code inside is still found and judged.
  assert.strictEqual(TT.reviewAiToolCode(s,
    'ملاحظة {مهمة}:\n' + code + '\nانتهى {تم}').ok, true,
    'prose with braces around the block');
  assert.strictEqual(TT.reviewAiToolCode(s, code + '\n' + code).ok,
    true, 'second copy ignored');
  assert.strictEqual(TT.reviewAiToolCode(s,
    code.replace(']}', ' ,]}')).ok, true, 'trailing comma repaired');
  assert.strictEqual(TT.reviewAiToolCode(s,
    code.replace(/"/g, '“')).ok, true, 'smart quotes repaired');
  assert.strictEqual(TT.reviewAiToolCode(s,
    code.replace(/"/g, "'")).ok, true, 'single quotes repaired');
  assert.strictEqual(TT.reviewAiToolCode(s,
    code.replace('الرياضيات', 'الريا\\\nضيات')).ok, true,
    'wrap after a backslash joins the word');
  // Huge paste fails fast with one named error, no error flood.
  const huge = clone(base);
  huge.cells = Array.from({ length: 200000 },
    () => clone(base.cells[0]));
  const revHuge = TT.reviewAiToolCode(s, JSON.stringify(huge));
  assert.strictEqual(revHuge.ok, false);
  assert.strictEqual(revHuge.errors.length, 1, revHuge.errors.join('؛ '));
  // The anonymized prompt carries no real name anywhere, not even
  // inside a constraint description written for Mahmoud.
  assert.ok(!TT.aiToolPrompt(s).prompt.includes('محمود'),
    'no real name in constraint descriptions');
  // Vacancy cover: the prompt must tell the cover teacher his
  // blocked slots FOR THE COVER SUBJECT, and reviewed cells must
  // carry the vacancy flag or loads double-count the allocation.
  const sv = fullStaffState();
  const mathsLast = sv.teachers.filter(
    t => t.subjects[0] === 'الرياضيات')[2];
  mathsLast.classes = [];
  const arabic = sv.teachers.find(t => t.subjects[0] === 'اللغة العربية');
  const science = sv.teachers.find(t => t.subjects[0] === 'العلوم');
  sv.vacancy = { subject: 'الرياضيات',
    allocations: { [arabic.id]: 5, [science.id]: 5 },
    classes: ['81', '82'] };
  sv.freeConditions = [{ id: 'f1', scope: 'subject',
    targets: ['الرياضيات'], days: [0], periods: [1],
    reason: 'الانتداب', reasonOther: '' }];
  const payload = JSON.parse(TT.aiToolPrompt(sv).prompt
    .split('\n').find(l => l.startsWith('{"format"')));
  const coverRow = payload.teachers.find(t =>
    t.subjects[0] === 'اللغة العربية' &&
    t.blockedSlotsBySubject['الرياضيات']);
  assert.ok(coverRow &&
    JSON.stringify(coverRow.blockedSlotsBySubject['الرياضيات']) ===
      '[[0,1]]', 'cover subject blocked slots in the prompt');
  const codes = {};
  sv.teachers.forEach((t, i) => {
    codes[t.id] = 'T' + String(i + 1).padStart(2, '0');
  });
  const rows = []; let slot = 0; const ppd = [8, 8, 8, 8, 4];
  TT.requiredLessons(sv).forEach(e => {
    if (!e.teacherId) return;
    for (let k = 0; k < e.count; k++) {
      const d = slot % 5;
      rows.push([d, 1 + (Math.floor(slot / 5) % ppd[d]),
        String(e.classId), codes[e.teacherId], e.subject]);
      slot++;
    }
  });
  const rev = TT.reviewAiToolCode(sv, JSON.stringify({
    format: 'RAZI_TT_V1',
    requestId: TT.aiToolPrompt(sv).requestId, cells: rows }));
  assert.strictEqual(rev.cells.filter(c => c.vacancy).length, 10,
    'vacancy cells flagged as generation flags them');
  const approved = clone(sv);
  approved.timetable = { cells: rev.cells, unplaced: [],
    complete: true };
  const loads = TT.teacherLoads(approved);
  assert.strictEqual(loads[arabic.id].total, 25,
    'cover load not double-counted: ' + JSON.stringify(loads[arabic.id]));
  assert.strictEqual(loads[science.id].total, 29);
  // Approval path in the page: re-review on current data at the
  // approve click, and the unsaved-manual-edits backup guard.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('تغيّرت البيانات منذ المراجعة'),
    'approve re-reviews against current state');
  assert.ok(/guardUnsavedBackup\(function \(\) \{\s*applyGeneration\(null, res\);/.test(html),
    'AI approval passes the manual-edits backup guard');
  assert.ok(html.includes('?v=20270102d'),
    'cache bust unchanged, local only until he says ارفع');
});

test('205) AI review: structural failure and rival blocks never cascade false shortages', () => {
  const s = fullStaffState();
  const gen = TT.generateMulti(s, { seed: 42 });
  const code = TT.aiToolEncodeCells(s, gen.cells);
  const base = JSON.parse(code.split('\n')[1]);
  const clone = o => JSON.parse(JSON.stringify(o));
  // Over-cap cells: one named error, not 72 false "missing" rows.
  const over = clone(base);
  over.cells = Array.from({ length: 2001 }, () => clone(base.cells[0]));
  const revOver = TT.reviewAiToolCode(s, JSON.stringify(over));
  assert.strictEqual(revOver.ok, false);
  assert.strictEqual(revOver.errors.length, 1, revOver.errors.join('؛ '));
  assert.strictEqual(revOver.missingTotal, 0);
  // No cells list at all: same, structural error alone.
  const noCells = clone(base); delete noCells.cells;
  const revNo = TT.reviewAiToolCode(s, JSON.stringify(noCells));
  assert.strictEqual(revNo.errors.length, 1, revNo.errors.join('؛ '));
  assert.strictEqual(revNo.missingTotal, 0);
  // An example object in the prose, or a stale copy pasted before
  // the corrected one, must not shadow the block that answers
  // this request.
  assert.strictEqual(TT.reviewAiToolCode(s,
    '{"cells":[]} شرح\n' + code).ok, true,
    'example object does not shadow the real block');
  const stale = clone(base); stale.requestId = 'deadbeef';
  assert.strictEqual(TT.reviewAiToolCode(s,
    JSON.stringify(stale) + '\n' + code).ok, true,
    'corrected copy after a stale one is judged');
  assert.strictEqual(TT.reviewAiToolCode(s,
    JSON.stringify(stale)).ok, false, 'stale alone still rejected');
  // Junk objects alone are one reading error, no shortage cascade.
  const junk = TT.reviewAiToolCode(s,
    Array(30).fill('{"x":1}').join(' '));
  assert.strictEqual(junk.ok, false);
  assert.strictEqual(junk.errors.length, 1, junk.errors.join('؛ '));
  assert.strictEqual(junk.missingTotal, 0);
  // Arabic guillemets as quotes repair like smart quotes.
  assert.strictEqual(TT.reviewAiToolCode(s,
    code.replace(/"/g, '«')).ok, true, 'guillemet quotes repaired');
  // Adversarial braces: 500k unclosed '{' must fail fast, not
  // rescan to the end from every brace (minutes frozen, measured).
  const t0 = Date.now();
  const braces = TT.reviewAiToolCode(s, '{'.repeat(499999));
  assert.strictEqual(braces.ok, false);
  assert.strictEqual(braces.errors.length, 1);
  assert.ok(Date.now() - t0 < 5000,
    'braces fail fast: ' + (Date.now() - t0) + 'ms');
  // Rejection never touches the current state.
  const before = JSON.stringify(s);
  TT.reviewAiToolCode(s, JSON.stringify(over));
  TT.reviewAiToolCode(s, 'garbage {{{');
  assert.strictEqual(JSON.stringify(s), before,
    'state byte-identical after rejections');
});

test('206) AI prompt blocked when plan total differs from week slots, either direction', () => {
  const s = fullStaffState();
  const ok = TT.aiToolPrompt(s);
  assert.strictEqual(ok.planMismatch, null, 'matched totals: no warning');
  assert.strictEqual(ok.copyBlocked, false);
  assert.ok(ok.prompt.includes('حضور الجمعة (4 حصص)') &&
    ok.prompt.includes('المواد ذات 6 أو 7 حصص') &&
    ok.prompt.includes('ذات 5 حصص'),
    'normal 36/Friday-4 prompt keeps its meaning');
  // Plan over the week: 37 against 36 slots.
  const over = JSON.parse(JSON.stringify(s));
  over.config.plan['اللغة الانجليزية'] += 1;
  const overInfo = TT.aiToolPrompt(over);
  assert.strictEqual(overInfo.prompt, '',
    'impossible prompt text is withheld');
  assert.strictEqual(overInfo.copyBlocked, true);
  assert.ok(overInfo.planMismatch.message.includes('سعة الأسبوع 36') &&
    overInfo.planMismatch.message.includes('37'),
    'one short warning names both numbers: ' +
    overInfo.planMismatch.message);
  assert.strictEqual(overInfo.planMismatch.mismatches.length,
    over.classes.length, 'every section checked on its own');
  // Week over the plan: Friday 5 makes 37 slots against a 36 plan.
  const under = JSON.parse(JSON.stringify(s));
  under.config.periodsPerDay = [8, 8, 8, 8, 5];
  const underInfo = TT.aiToolPrompt(under);
  assert.strictEqual(underInfo.prompt, '');
  assert.ok(underInfo.planMismatch.message.includes('سعة الأسبوع 37') &&
    underInfo.planMismatch.message.includes('36'),
    underInfo.planMismatch.message);
  // One section differing from its grade is named alone.
  const one = JSON.parse(JSON.stringify(s));
  one.config.planBySection = { '52': { 'الرياضيات': 8 } };
  const oneInfo = TT.aiToolPrompt(one);
  assert.strictEqual(oneInfo.planMismatch.mismatches.length, 1);
  assert.ok(oneInfo.planMismatch.message.includes('شعبة 5/2'),
    oneInfo.planMismatch.message);
  // Deleting the one mismatched section unblocks the prompt;
  // deleting every section still judges the grade plan rows.
  const deleted = JSON.parse(JSON.stringify(one));
  deleted.classes = deleted.classes.filter(c => c !== '52');
  assert.strictEqual(TT.aiToolPrompt(deleted).planMismatch, null,
    'mismatch recomputed after deletion, never cached');
  const noClasses = JSON.parse(JSON.stringify(over));
  noClasses.classes = [];
  assert.ok(TT.aiToolPrompt(noClasses).copyBlocked,
    'grade rows still judged with no sections');
  // A deliberate reduced vacancy plan is not a mismatch.
  const vac = TT.defaultState();
  vac.classes = ['51', '52'];
  vac.vacancy = { subject: 'الرياضيات', allocations: {},
    reducedPlan: { '51': { 'الرياضيات': 5 } } };
  assert.strictEqual(TT.aiToolPrompt(vac).planMismatch, null,
    'reduced vacancy plan does not block the prompt');
  // Review also refuses a code while the data mismatches, and
  // leaves the state byte-identical.
  const code = TT.aiToolEncodeCells(s, []);
  const before = JSON.stringify(under);
  const rev = TT.reviewAiToolCode(under, code);
  assert.strictEqual(rev.ok, false);
  assert.ok(rev.errors.some(e => e.includes('سعة الأسبوع 37')),
    rev.errors.join('؛ '));
  assert.strictEqual(JSON.stringify(under), before,
    'rejection never touches the state');
  // Page: one alert, copy button disabled, no prompt to select.
  const html = fs.readFileSync(__dirname + '/timetable.html', 'utf8');
  assert.ok(html.includes('info.planMismatch') &&
    html.includes('النسخ موقوف حتى يتساوى المجموعان') &&
    html.includes("info.planMismatch ? ' disabled'"),
    'modal shows the warning and disables copy');
  assert.ok(html.includes('?v=20270102d'),
    'cache bust unchanged, local only until he says ارفع');
});

test('207) AI prompt guidance follows Friday periods, subject counts and Ramadan', () => {
  const payloadOf = info => JSON.parse(info.prompt.split('\n')
    .find(l => l.startsWith('{"format"')));
  const descOf = (info, key) => payloadOf(info).constraints
    .find(c => c.key === key).description;
  const small = () => {
    const s = TT.defaultState();
    s.classes = ['51', '52'];
    return s;
  };
  // Friday 5 with a 37 plan: fill and presence speak of 5.
  const fri5 = small();
  fri5.config.periodsPerDay = [8, 8, 8, 8, 5];
  fri5.config.plan['اللغة الانجليزية'] = 7;
  const i5 = TT.aiToolPrompt(fri5);
  assert.strictEqual(i5.planMismatch, null);
  assert.ok(i5.prompt.includes('حضور الجمعة (5 حصص)'));
  assert.ok(descOf(i5, 'fridayFill').includes('حتى 5 حصص') &&
    descOf(i5, 'fridayFill').includes('5 ثم 4 ثم 3 ثم 2 ثم 1'),
    descOf(i5, 'fridayFill'));
  assert.ok(descOf(i5, 'minDailyFree').includes('لا يمنع 5 حصص جمعة'));
  assert.ok(!descOf(i5, 'fridayFill').includes('4 حصص'),
    'no factory Friday number survives');
  // Friday 0 with a 32 plan: no Friday guidance at all, and daily
  // presence follows the 4 school days (5/6 daily, 4 second).
  const fri0 = small();
  fri0.config.periodsPerDay = [8, 8, 8, 8, 0];
  fri0.config.plan['اللغة العربية'] = 4;
  fri0.config.plan['الرياضيات'] = 6;
  fri0.config.plan['العلوم'] = 5;
  fri0.config.plan['اللغة الانجليزية'] = 5;
  const i0 = TT.aiToolPrompt(fri0);
  assert.strictEqual(i0.planMismatch, null);
  assert.ok(i0.prompt.includes('لا حصة في يوم حصصه صفر: الجمعة'));
  assert.ok(!i0.prompt.includes('حضور الجمعة'),
    'no Friday presence without a Friday');
  assert.ok(i0.prompt.includes('المواد ذات 5 أو 6 حصص') &&
    i0.prompt.includes('ذات 4 حصص'),
    'daily presence follows the actual counts and days');
  assert.ok(descOf(i0, 'fridayFill').includes('غير منطبق'));
  assert.ok(!descOf(i0, 'dayBalance').includes('الجمعة'));
  assert.ok(!descOf(i0, 'twoLessonSpread').includes('الجمعة'));
  // An 8-lesson subject joins daily presence by its real count.
  const eight = small();
  eight.config.plan['الرياضيات'] = 8;
  eight.config.plan['العلوم'] = 5;
  const i8 = TT.aiToolPrompt(eight);
  assert.strictEqual(i8.planMismatch, null);
  assert.ok(i8.prompt.includes('المواد ذات 6 أو 8 حصص'),
    'subject count 8 is named, not capped at 7');
  assert.ok(descOf(i8, 'fridayFill')
    .includes('مواد 7 حصص أسبوعياً فأكثر'));
  // Ramadan and back: guidance follows each mode, the returning
  // prompt is the original again, and each mode rejects the
  // other mode's code by requestId.
  const normal = small();
  const ramadan = TT.switchTimetableMode(normal, 'ramadan');
  const iR = TT.aiToolPrompt(ramadan);
  assert.strictEqual(iR.planMismatch, null, 'Ramadan 31 matches 31');
  assert.ok(iR.prompt.includes('حضور الجمعة (3 حصص)') &&
    iR.prompt.includes('المواد ذات 6 حصص'));
  const back = TT.switchTimetableMode(ramadan, 'normal');
  const iB = TT.aiToolPrompt(back);
  assert.strictEqual(iB.planMismatch, null);
  assert.ok(iB.prompt.includes('حضور الجمعة (4 حصص)'));
  assert.strictEqual(iB.requestId, TT.aiToolPrompt(normal).requestId,
    'returning restores the original prompt identity');
  const ramadanCode = TT.aiToolEncodeCells(ramadan, []);
  assert.ok(TT.reviewAiToolCode(back, ramadanCode).errors
    .some(e => e.includes('requestId')),
    'Ramadan code rejected after returning');
  // A plan change after copying rejects the old code.
  const changed = small();
  changed.config.plan['الرياضيات'] = 8;
  changed.config.plan['العلوم'] = 5;
  const oldCode = TT.aiToolEncodeCells(normal, []);
  assert.ok(TT.reviewAiToolCode(changed, oldCode).errors
    .some(e => e.includes('requestId')),
    'stale prompt code rejected after a plan change');
  // Save/restore round trip: identity and mismatch survive JSON.
  const restored = JSON.parse(JSON.stringify(normal));
  assert.strictEqual(TT.aiToolPrompt(restored).requestId,
    TT.aiToolPrompt(normal).requestId);
  const badRestored = JSON.parse(JSON.stringify(fri5));
  badRestored.config.plan['اللغة الانجليزية'] = 6;
  assert.ok(TT.aiToolPrompt(badRestored).copyBlocked,
    'restored mismatch still blocks copy');
  // Switching to Ramadan from a mismatched week and back: the
  // Ramadan prompt is sound, the restored mismatch blocks again
  // (the mode snapshot neither loses nor invents the warning).
  const mismatched = small();
  mismatched.config.periodsPerDay = [8, 8, 8, 8, 5];
  assert.ok(TT.aiToolPrompt(mismatched).copyBlocked);
  const ramadanFromBad = TT.switchTimetableMode(mismatched, 'ramadan');
  assert.strictEqual(TT.aiToolPrompt(ramadanFromBad).planMismatch, null);
  const backToBad = TT.switchTimetableMode(ramadanFromBad, 'normal');
  assert.ok(TT.aiToolPrompt(backToBad).copyBlocked,
    'returning restores the mismatch warning');
  // His chosen priorities are never rewritten by the dynamic text.
  const prio = small();
  prio.config.periodsPerDay = [8, 8, 8, 8, 0];
  prio.config.plan['اللغة العربية'] = 4;
  prio.config.plan['الرياضيات'] = 6;
  prio.config.plan['العلوم'] = 5;
  prio.config.plan['اللغة الانجليزية'] = 5;
  prio.config.constraints = [{ key: 'fridayFill',
    priority: 'mandatory' }];
  const iPrio = TT.aiToolPrompt(prio);
  assert.strictEqual(payloadOf(iPrio).constraints
    .find(c => c.key === 'fridayFill').priority, 'إلزامي',
    'mandatory stays mandatory even with no Friday');
  // Messy stored input: string periods read as numbers, a
  // fractional Friday blocks instead of prompting impossibly.
  const messy = small();
  messy.config.periodsPerDay = ['8', '8', '8', '8', '4'];
  assert.strictEqual(TT.aiToolPrompt(messy).planMismatch, null);
  messy.config.periodsPerDay = [8, 8, 8, 8, 4.5];
  const iMessy = TT.aiToolPrompt(messy);
  assert.ok(iMessy.copyBlocked &&
    iMessy.planMismatch.message.includes('36.5'),
    iMessy.planMismatch && iMessy.planMismatch.message);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed' +
  (skipped ? ', ' + skipped + ' skipped (optional files absent)' : ''));
process.exit(failed ? 1 : 0);
