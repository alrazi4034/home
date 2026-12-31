/* ============================================================
   Al-Razi Timetable — shared UI/data layer (timetable-app.js)
   Used by timetable.html and reserve.html.
   Domain logic lives in timetable-core.js (global TT).
   This file: state load/save, draft autosave, timetable.json
   companion file (File System Access + IndexedDB handle),
   portal (datalink.js) import/export, Excel export, print,
   fullscreen, modal/toast, dummy data, shape adapters.
   ============================================================ */
(function () {
  'use strict';

  var DRAFT_KEY = 'raziTimetableDraft';
  // Program build, kept in step with the ?v= cache-bust and the
  // razi-build meta in timetable.html. Drafts are stamped with it so
  // an update can clean what an older build left behind instead of
  // Mahmoud clearing the cache by hand (2026-12-24).
  var APP_BUILD = '20261231b';
  // «جرّب بنقرة واحدة» (Mahmoud 2026-12-23): the page reloaded in a
  // hidden iframe with ?selftest=1 runs on school-sized dummy data
  // only. It must never read the real draft, never write localStorage
  // and never restore the linked file handle, so the real timetable
  // and saved draft are untouched whatever the simulated clicks do.
  var SELFTEST = false;
  try { SELFTEST = /[?&]selftest=1(?:&|$)/.test(window.location.search || ''); }
  catch (e) { SELFTEST = false; }
  var IDB_NAME = 'razi-timetable-link';
  var IDB_STORE = 'handles';
  var IDB_KEY = 'timetableJson';

  var DAY_DEFS = [
    { id: 'mon', name: 'الاثنين', en: 'Monday' },
    { id: 'tue', name: 'الثلاثاء', en: 'Tuesday' },
    { id: 'wed', name: 'الأربعاء', en: 'Wednesday' },
    { id: 'thu', name: 'الخميس', en: 'Thursday' },
    { id: 'fri', name: 'الجمعة', en: 'Friday' }
  ];
  // Canonical day in state/cells/events is an integer 0..4 (Mon..Fri),
  // matching timetable-core.js. DAY_DEFS[i].id is only a UI key.
  var DAY_ALIASES = {};
  DAY_DEFS.forEach(function (d, i) {
    DAY_ALIASES[d.id] = i; DAY_ALIASES[d.name] = i;
    DAY_ALIASES[d.en.toLowerCase()] = i; DAY_ALIASES[String(i)] = i;
  });
  // JS getDay(): 0=Sun..6=Sat -> school day index (null on weekend)
  var JSDAY_TO_INDEX = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4 };

  // Exact portal subject labels (بوابة الرازي). Zero-count subjects are
  // available/editable in settings without affecting the 36-lesson plan.
  var PORTAL_SUBJECTS = [
    'التربية الاسلامية', 'اللغة العربية', 'اللغة الانجليزية', 'اللغة الفرنسية',
    'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية',
    'الرياضيات', 'العلوم', 'الدراسات الاجتماعية', 'الذكاء الاصطناعي والتكنولوجيا',
    'التربية الرياضية', 'مدرب الجيوجتسو', 'الفنون السمعية', 'الدراما', 'الفنون البصرية', 'مصادر التعلم', 'معلم التربية الخاصة', 'ريادة'
  ];
  var THIRD_LANGUAGES = ['اللغة الفرنسية', 'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية'];
  var DEFAULT_THIRD_LANGUAGE = {
    enabled: false, language: 'اللغة الفرنسية', grades: [6, 7, 8],
    periods: { '5': 2, '6': 2, '7': 2, '8': 2 }
  };
  var DEFAULT_PLAN = {
    'التربية الاسلامية': 3, 'اللغة العربية': 5, 'الدراسات الاجتماعية': 3,
    'اللغة الانجليزية': 6, 'اللغة الفرنسية': 0, 'اللغة الصينية': 0,
    'اللغة الاسبانية': 0, 'اللغة اليابانية': 0, 'الرياضيات': 7, 'العلوم': 6,
    'الذكاء الاصطناعي والتكنولوجيا': 2, 'التربية الرياضية': 2,
    'الفنون السمعية': 2, 'الدراما': 0, 'الفنون البصرية': 0, 'مصادر التعلم': 0,
    'معلم التربية الخاصة': 0, 'مدرب الجيوجتسو': 0, 'ريادة': 0
  };
  var ROLES = ['معلم', 'معلم احتياط', 'معلم مصادر', 'مدرب الجيوجتسو', 'معلم التربية الخاصة', 'دور آخر'];
  function canonicalSubject(v) {
    var r = coreCall('canonicalSubject', [v]);
    return (!r.missing && !r.error && r.value) ? r.value : String(v == null ? '' : v).trim();
  }
  function subjectAbbreviation(v) {
    var r = coreCall('subjectAbbreviation', [v]);
    return (!r.missing && !r.error && r.value) ? r.value : canonicalSubject(v);
  }
  function subjectAbbreviations(list) {
    return canonicalSubjects(list).map(subjectAbbreviation);
  }
  function canonicalSubjects(list) {
    var seen = {}, out = [];
    splitList(list).forEach(function (x) {
      var c = canonicalSubject(x);
      if (c && !seen[c]) { seen[c] = 1; out.push(c); }
    });
    return out;
  }

  /* ---------------- small utilities ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function uid(prefix) { return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
  function num(v, dflt) { var n = Number(v); return isFinite(n) ? n : (dflt || 0); }
  function isObj(o) { return o && typeof o === 'object' && !Array.isArray(o); }
  function asArray(v) { if (Array.isArray(v)) return v; if (v == null) return []; return [v]; }
  function splitList(v) {
    if (Array.isArray(v)) return v.map(function (x) { return String(x).trim(); }).filter(Boolean);
    return String(v == null ? '' : v).split(/[,،;\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
  }
  function fmtTime(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      return d.toLocaleDateString('ar-EG-u-nu-latn') + ' ' + d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { return String(iso); }
  }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function dayIndexOfDate(iso) {
    if (!iso) return null;
    var p = String(iso).split('-'); if (p.length !== 3) return null;
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var v = JSDAY_TO_INDEX[d.getDay()];
    return v == null ? null : v;
  }
  function weekIdOfDate(iso) {
    // ISO-8601 week id, e.g. 2026-W51
    var p = String(iso || todayISO()).split('-');
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    var dayNum = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dayNum + 3);
    var firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    var fDay = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fDay + 3);
    var week = 1 + Math.round((d - firstThu) / (7 * 24 * 3600 * 1000));
    return d.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
  }

  /* Week identity (Mahmoud 2026-12-27): academic year + term +
     week number from بيانات المدرسة when the import found them,
     otherwise the ISO week as before. Never shown as a field. */
  function weekIdentityOfDate(iso) {
    var date = iso || todayISO();
    var r = coreCall('weekIdentity', [App.state, date]);
    if (!r.missing && !r.error && r.value && r.value.weekId)
      return r.value;
    var w = weekIdOfDate(date);
    return { weekId: w, label: 'الأسبوع ' + w, source: 'iso' };
  }

  /* ---------------- TT core access + adapters ----------------
     The core (timetable-core.js, global TT) owns all domain rules.
     Adapters below tolerate reasonable shape variants so the UI
     keeps working if the core returns e.g. a map instead of a list. */
  function core() { return (typeof window !== 'undefined' && window.TT) || null; }
  // Pure state computations are cached per state version: one edit bumps
  // the version once, and the many renderers that ask for loads / required
  // lessons / quality / staffing within that render share one computation
  // instead of recomputing it dozens of times.
  var stateVersion = 0;
  var pureCache = {};
  var PURE_STATE_CALLS = {
    teacherLoads: 1, requiredLessons: 1, timetableQuality: 1,
    staffingNeeds: 1, teacherRowsView: 1, planMatrix: 1,
    overloadedTeacherLessons: 1, vacancyRedistributionTargets: 1,
    vacancyPlanAdjustments: 1, vacancyPlanNotes: 1, redistributedChipsForTeacher: 1,
    // 2026-12-23 UI performance: readiness / wizard status /
    // violations / highlights were recomputed several times per
    // render (heads + track alone asked wizardStepStatus 12 times).
    // Cached per state version; object arguments are never cached
    // (see coreCall guard), so cells-argument calls stay live.
    timetableReadiness: 1, wizardStepStatus: 1,
    constraintViolations: 1, constraintHighlights: 1,
    generationStale: 1, timetableConflicts: 1,
    teacherQualitySummary: 1, sectionTotals: 1,
    formalCells: 1, freeLegend: 1, constraintsOf: 1,
    vacancySummary: 1, teacherLoadAudit: 1, teacherLoadTotals: 1,
    // Duty dropdowns (Mahmoud 2026-12-29): every focus rebuilt
    // the normalized duties, people lists and option order.
    dutiesOf: 1, dutyPeople: 1, busDutyPeople: 1,
    dutyExemptPeople: 1, dutySummary: 1, dutyManualOptions: 1,
    dutyFixedOptions: 1
  };
  function coreCall(name, args) {
    var TT = core();
    if (!TT || typeof TT[name] !== 'function') return { missing: true, value: null };
    args = args || [];
    var cacheKey = null;
    if (PURE_STATE_CALLS[name] && typeof App !== 'undefined' && App && args[0] === App.state &&
        args.slice(1).every(function (a) { return !a || typeof a !== 'object'; })) {
      cacheKey = name + '|' + stateVersion + '|' +
        JSON.stringify(args.slice(1));
      if (pureCache[cacheKey]) return pureCache[cacheKey];
    }
    try {
      var out = { missing: false, value: TT[name].apply(TT, args) };
      if (cacheKey) pureCache[cacheKey] = out;
      return out;
    } catch (e) { return { missing: false, error: e, value: null }; }
  }
  function bumpStateVersion() { stateVersion++; pureCache = {}; }
  function days() {
    var TT = core();
    var names = (TT && (TT.DAYS || (TT.CONFIG && TT.CONFIG.DAYS))) || null;
    return DAY_DEFS.map(function (d, i) {
      return { index: i, id: d.id, name: (names && names[i]) || d.name };
    });
  }
  // Any day representation -> integer 0..4 (or null).
  function dayKey(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return (v >= 0 && v <= 4) ? Math.floor(v) : null;
    var s = String(v).trim();
    if (DAY_ALIASES[s] != null) return DAY_ALIASES[s];
    var low = DAY_ALIASES[s.toLowerCase()];
    return low != null ? low : null;
  }
  function dayName(v) {
    var i = dayKey(v);
    return i == null ? String(v == null ? '' : v) : DAY_DEFS[i].name;
  }
  function classLabel(code) {
    var r = coreCall('classLabel', [code]);
    if (!r.missing && !r.error && r.value) return String(r.value);
    var s = String(code == null ? '' : code).trim();
    if (/^\d{2,}$/.test(s)) return s.slice(0, -1) + '/' + s.slice(-1); // 51 -> 5/1
    return s;
  }
  function classIdOf(c) {
    if (c == null) return '';
    if (isObj(c)) return String(c.id != null ? c.id : (c.code != null ? c.code : (c.classId != null ? c.classId : '')));
    return String(c);
  }
  // Canonical class in state is its code string, e.g. '51' (= 5/1).
  function normalizeClass(c) { return classIdOf(c); }
  function classInfo(c) {
    var id = classIdOf(c);
    return {
      id: id, code: id,
      grade: /^\d{2,}$/.test(id) ? Number(id.slice(0, -1)) : '',
      section: /^\d{2,}$/.test(id) ? Number(id.slice(-1)) : '',
      label: classLabel(id)
    };
  }
  var TEACHER_TYPES = [
    { value: 'basic', label: 'أساسي' },
    { value: 'delegated', label: 'معلم منتدب' },
    { value: 'group', label: 'مجموعات' },
    { value: 'reserve', label: 'احتياط' },
    { value: 'special', label: 'معلم تربية خاصة' },
    { value: 'resources', label: 'اختصاصي مصادر تعلم' },
    { value: 'jiujitsu', label: 'مدرب جيوجتسو' }
  ];
  function teacherTypeOf(t) {
    var r = coreCall('teacherTypeOf', [t]);
    if (!r.missing && !r.error && r.value) return r.value;
    var raw = String((t && (t.teacherType || t.type)) || '');
    return TEACHER_TYPES.some(function (x) { return x.value === raw; }) ? raw : 'basic';
  }
  function sortTeachersForDisplay(list) {
    var r = coreCall('sortTeachersForDisplay', [list]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : asArray(list).slice();
  }
  function normalizeTeacher(t) {
    t = isObj(t) ? t : { name: String(t) };
    var out = {
      id: String(t.id != null ? t.id : (t.oracle != null ? t.oracle : (t.name || uid('t')))),
      name: t.name || t.teacherName || '',
      displayName: String(t.displayName || '').trim(),
      dept: canonicalSubject(t.dept || t.department || ''),
      subjects: canonicalSubjects(t.subjects != null ? t.subjects : (t.subject || [])),
      subjectsOriginal: splitList(t.subjectsOriginal != null ? t.subjectsOriginal :
        (t.subjects != null ? t.subjects : (t.subject || []))),
      classes: splitList(t.classes != null ? t.classes : (t.classCodes || []))
        .map(function (c) {
          var m = String(c).trim().match(/^(\d+)\s*\/\s*(\d+)$/);
          return m ? String(Number(m[1]) * 10 + Number(m[2])) : String(c).trim();
        }),
      maxLoad: t.maxLoad != null && t.maxLoad !== '' ? num(t.maxLoad) : null,
      role: t.role || 'معلم',
      vacancyEligible: t.vacancyEligible === true,
      oracle: t.oracle || t.oracleNo || '',
      phone: t.phone || t.contact || '',
      homeroom: t.homeroom || t.classTeacherOf || '',
      formalLessons: asArray(t.formalLessons).map(normalizeFormal),
      manual: !!t.manual,
      sourceRowIndex: t.sourceRowIndex != null ? num(t.sourceRowIndex) : null,
      // Sections edited by hand in the program: a portal re-import
      // must not replace them without Mahmoud's explicit confirmation.
      classesManual: !!t.classesManual
    };
    out.teacherType = teacherTypeOf(Object.assign({}, t, out));
    return out;
  }
  function normalizeFormal(f) {
    f = isObj(f) ? f : {};
    return {
      day: dayKey(f.day) == null ? 0 : dayKey(f.day), period: num(f.period, 1),
      classId: String(f.classId != null ? f.classId : (f.classCode || '')),
      label: f.label || f.subject || 'حصة مجموعة'
    };
  }
  // Canonical cell: {day:0..4, period:1, classId:'51', teacherId, subject, formal?, vacancy?}
  function normalizeCell(c, keyHint) {
    if (!isObj(c)) return null;
    var day = dayKey(c.day != null ? c.day : c.dayId);
    var period = num(c.period != null ? c.period : c.slot, 0);
    var classId = c.classId != null ? c.classId : (c.classCode != null ? c.classCode : c['class']);
    if (keyHint && (day == null || !period || classId == null)) {
      var parts = String(keyHint).split(/[:|_-]/);
      parts.forEach(function (p) {
        if (day == null && dayKey(p) != null) day = dayKey(p);
        else if (!period && /^\d{1,2}$/.test(p) && Number(p) <= 12) period = Number(p);
        else if (classId == null && p) classId = p;
      });
    }
    if (day == null || !period) return null;
    return {
      day: day, period: period,
      classId: classId == null ? '' : String(classId),
      teacherId: c.teacherId != null ? String(c.teacherId) : (c.teacher != null ? String(c.teacher) : ''),
      subject: c.subject || c.label || '',
      formal: !!c.formal, vacancy: !!c.vacancy, room: c.room || '',
      status: c.status || null, // cover | swap | cancel (day view)
      note: c.note || c.reason || ''
    };
  }
  function normalizeCells(cells) {
    var out = [];
    if (Array.isArray(cells)) cells.forEach(function (c) { var n = normalizeCell(c); if (n) out.push(n); });
    else if (isObj(cells)) Object.keys(cells).forEach(function (k) {
      var v = cells[k];
      if (Array.isArray(v)) v.forEach(function (c) { var n = normalizeCell(c, k); if (n) out.push(n); });
      else { var n2 = normalizeCell(v, k); if (n2) out.push(n2); }
    });
    return out;
  }
  function thirdLanguage(state) {
    var r = coreCall('thirdLanguageOf', [state]);
    if (!r.missing && !r.error && r.value) return r.value;
    var t = state && state.config ? state.config.thirdLanguage : null;
    return Object.assign(clone(DEFAULT_THIRD_LANGUAGE), isObj(t) ? t : {});
  }
  function gradesPresent(state) {
    var r = coreCall('gradesPresent', [state]);
    if (!r.missing && !r.error && Array.isArray(r.value) && r.value.length) return r.value;
    var seen = {}, out = [];
    asArray(state && state.classes).forEach(function (c) {
      var info = classInfo(c);
      if (info.grade && !seen[info.grade]) { seen[info.grade] = 1; out.push(info.grade); }
    });
    return out.length ? out.sort(function (a, b) { return a - b; }) : [5, 6, 7, 8];
  }
  // Per-grade plan matrix: {grades, rows:[{subject,counts:{grade}}], totals,
  // slots, validation, thirdLanguage, suggestion}
  function planMatrix(state) {
    var grades = gradesPresent(state);
    var r = coreCall('planByGradeOf', [state]);
    var matrix = (!r.missing && !r.error && isObj(r.value)) ? r.value : null;
    if (!matrix) {
      matrix = {};
      grades.forEach(function (g) { matrix[g] = clone(DEFAULT_PLAN); });
    }
    var order = PORTAL_SUBJECTS.slice();
    grades.forEach(function (g) {
      Object.keys(matrix[g] || {}).forEach(function (name) {
        var c = canonicalSubject(name);
        if (c && order.indexOf(c) < 0) order.push(c);
      });
    });
    var third = thirdLanguage(state);
    if (third.enabled && order.indexOf(third.language) < 0) order.push(third.language);
    var rows = order.map(function (subject) {
      var counts = {};
      grades.forEach(function (g) { counts[g] = num((matrix[g] || {})[subject]); });
      var vr2 = coreCall('planRowVisible', [state, subject, counts]);
      var visible = (!vr2.missing && !vr2.error) ? !!vr2.value
        : Object.keys(counts).some(function (g) { return counts[g] > 0; });
      return { subject: subject, counts: counts, visible: visible };
    });
    var slots = periodsArray(state).reduce(function (a, b) { return a + b; }, 0);
    var totals = {};
    grades.forEach(function (g) {
      totals[g] = rows.reduce(function (a, row) { return a + num(row.counts[g]); }, 0);
    });
    var vr = coreCall('planValidation', [state]);
    var validation = (!vr.missing && !vr.error && vr.value) ? vr.value
      : { slots: slots, ok: grades.every(function (g) { return totals[g] === slots; }),
          rows: grades.map(function (g) {
            return { grade: g, total: totals[g], slots: slots, diff: totals[g] - slots, ok: totals[g] === slots };
          }) };
    var sr = coreCall('thirdLanguageSuggestion', [state]);
    return {
      grades: grades, rows: rows, totals: totals, slots: slots,
      validation: validation, thirdLanguage: third,
      hiddenSubjects: rows.filter(function (r) { return !r.visible; }).map(function (r) { return r.subject; }),
      suggestion: (!sr.missing && !sr.error) ? sr.value : null
    };
  }
  function writePlanMatrix(state, rows, grades) {
    grades = grades && grades.length ? grades : gradesPresent(state);
    // Previous matrix, to sync back only the cells actually edited.
    // Re-syncing every cell would rewrite activity/third settings from
    // the grade rows and silently erase per-section exceptions when an
    // unrelated subject (e.g. maths) was edited.
    var prevMatrix = {};
    grades.forEach(function (g) {
      prevMatrix[g] = (state.config && state.config.planByGrade &&
        state.config.planByGrade[g]) || {};
    });
    var matrix = {};
    grades.forEach(function (g) {
      matrix[g] = {};
      PORTAL_SUBJECTS.forEach(function (name) { matrix[g][name] = 0; });
      rows.forEach(function (row) {
        var c = canonicalSubject(row.subject);
        if (c) matrix[g][c] = Math.max(0, num(row.counts ? row.counts[g] : row.count));
      });
    });
    state.config.planByGrade = matrix;
    state.config.plan = clone(matrix[grades[0]]);
    // Single source: a plan edit writes back into activity/third settings,
    // but only for the subject/grade cell that actually changed.
    rows.forEach(function (row) {
      var c = canonicalSubject(row.subject);
      grades.forEach(function (g) {
        var cellValue = num(row.counts ? row.counts[g] : row.count);
        if (prevMatrix[g] && prevMatrix[g][c] != null &&
            num(prevMatrix[g][c]) === cellValue) return;
        var synced = coreCall('applyPlanCellEdit',
          [state, c, g, null, cellValue]);
        if (!synced.missing && !synced.error && synced.value) {
          state.config.activitySubjects = synced.value.config.activitySubjects;
          state.config.thirdLanguage = synced.value.config.thirdLanguage;
        }
      });
    });
  }
  // Legacy flat view (subject list for vacancy/free-condition pickers):
  // count = highest per-grade count for the subject.
  function planEntries(state) {
    return planMatrix(state).rows.map(function (row) {
      var counts = Object.keys(row.counts).map(function (g) { return num(row.counts[g]); });
      return { subject: row.subject, count: counts.length ? Math.max.apply(null, counts) : 0 };
    });
  }
  function writePlan(state, entries) {
    var grades = gradesPresent(state);
    writePlanMatrix(state, entries.map(function (e) {
      var counts = {};
      grades.forEach(function (g) { counts[g] = num(e.count); });
      return { subject: e.subject, counts: counts };
    }), grades);
  }
  function previewThirdLanguage(state, settings) {
    var r = coreCall('previewThirdLanguage', [state, settings]);
    return (!r.missing && !r.error) ? r.value : null;
  }
  function planFixSuggestion(state, grade) {
    var r = coreCall('planFixSuggestion', [state, grade]);
    return (!r.missing && !r.error) ? r.value : null;
  }
  function activitySubjects(state) {
    var r = coreCall('activitySubjectsOf', [state]);
    if (!r.missing && !r.error && r.value) return r.value;
    var c = state && state.config ? state.config.activitySubjects : null;
    return c && Array.isArray(c.subjects) ? c : { subjects: ['الفنون السمعية'], total: 2 };
  }
  function planSectionGroups(state) {
    var r = coreCall('planSectionGroups', [state]);
    return (!r.missing && !r.error && r.value) ? r.value : { slots: 36, grades: [] };
  }
  function previewActivitySubjects(state, settings) {
    var r = coreCall('previewActivitySubjects', [state, settings]);
    return (!r.missing && !r.error) ? r.value : null;
  }
  function gradeColor(gradeOrClass) {
    var r = coreCall('gradeColor', [gradeOrClass]);
    return (!r.missing && !r.error) ? r.value : null;
  }
  function gradeClass(classId) {
    var info = classInfo(classId);
    return info && info.grade ? ' grade-' + info.grade : '';
  }
  /* Free-condition display (تفريغ): reason + colour per cell. */
  function freeCellsForTeacher(teacherId, subject) {
    var t = (App.state.teachers || []).filter(function (x) { return String(x.id) === String(teacherId); })[0];
    if (!t) return {};
    var r = coreCall('freeCellsForTeacher', [App.state, t, subject || null]);
    return (!r.missing && !r.error && r.value) ? r.value : {};
  }
  function freeInfoAt(teacherId, day, period, subject) {
    return freeCellsForTeacher(teacherId, subject)[day + ':' + period] || null;
  }
  function freeLegendItems() {
    var r = coreCall('freeLegend', [App.state]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  }
  function freeLegendHTML() {
    var items = freeLegendItems();
    if (!items.length) return '';
    return '<div class="legend free-legend"><b>مفتاح التفريغ:</b>' + items.map(function (i) {
      return '<span><span class="sw" style="background:' + i.bg + ';border:2px solid ' + i.strong +
        '"></span>تفريغ: ' + esc(i.label) + '</span>';
    }).join('') + '<span>خلايا التفريغ تأخذ لون السبب بدل لون الصف.</span></div>';
  }
  function freeCellStyle(free) {
    return free && free.visible !== false && free.label
      ? ' style="background:' + free.bg + ';border-top:3px solid ' + free.strong +
        ';color:' + free.ink + '"' : '';
  }
  function normalizePhone(raw) {
    var r = coreCall('normalizePhone', [raw]);
    return (!r.missing && !r.error && r.value) ? r.value : '';
  }
  function coverWhatsApp(phone, opts) {
    var r = coreCall('coverWhatsAppLink', [phone, opts || {}]);
    var m = coreCall('coverWhatsAppMessage', [opts || {}]);
    return { link: (!r.missing && !r.error) ? r.value : '',
             message: (!m.missing && !m.error) ? m.value : '' };
  }
  // Local QR (qrcode-lib.js, MIT, Kazuhiko Arase) -> SVG string. No network.
  function qrSVG(text, size) {
    if (typeof qrcode !== 'function' || !text) return '';
    for (var type = 0; type <= 40; type++) {
      try {
        var qr = qrcode(type, 'M');
        qr.addData(text);
        qr.make();
        return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
      } catch (e) { /* try larger version */ }
    }
    return '';
  }
  function planForClass(state, classId) {
    var r = coreCall('planForClass', [state, classId]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : {};
  }
  // Canonical periodsPerDay is an array [8,8,8,8,4] (Mon..Fri).
  function periodsArray(state) {
    var ppd = state && state.config ? state.config.periodsPerDay : null;
    return DAY_DEFS.map(function (d, i) {
      var v = null;
      if (Array.isArray(ppd)) v = ppd[i];
      else if (isObj(ppd)) v = ppd[d.id] != null ? ppd[d.id] : (ppd[d.name] != null ? ppd[d.name] : ppd[i]);
      return v == null ? (i === 4 ? 4 : 8) : num(v);
    });
  }
  function writePeriods(state, arr) {
    state.config.periodsPerDay = DAY_DEFS.map(function (d, i) { return num(arr[i]); });
  }
  // Cover priority is fixed «الأعدل إجمالاً» (Mahmoud 2026-12-24):
  // no dropdown; legacy leastCovers/leastTotal migrate to fairest.
  function rankingMode(state) { return 'fairest'; }
  function writeRanking(state, mode) { state.config.ranking = 'fairest'; }
  function timingOf(state) {
    var r = coreCall('timingOf', [state]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : null;
  }
  function buildTiming(state) {
    var r = coreCall('buildTiming', [timingOf(state), periodsArray(state)]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : { settings: timingOf(state), days: [] };
  }
  function periodTimeLabel(state, day, period, groupOrClassId) {
    var r = coreCall('periodTimeLabel', [state, day, period, groupOrClassId]);
    return (!r.missing && !r.error && r.value) ? String(r.value) : '';
  }
  function shortTeacherName(name) {
    var r = coreCall('shortTeacherName', [name]);
    if (!r.missing && !r.error && r.value) return String(r.value);
    return String(name == null ? '' : name).trim().split(/\s+/).slice(0, 2).join(' ');
  }
  // Name as Mahmoud chose it to appear in the timetable (displayName),
  // else the automatic short name. Accepts an id or a teacher/row.
  function displayTeacherName(idOrTeacher) {
    var t = idOrTeacher && typeof idOrTeacher === 'object'
      ? idOrTeacher : App.teacherById(idOrTeacher);
    if (t && String(t.displayName || '').trim())
      return String(t.displayName).trim();
    return shortTeacherName(t ? t.name : String(idOrTeacher == null ? '' : idOrTeacher));
  }
  function mergeFreeRuns(cells) {
    var r = coreCall('mergeFreeRuns', [cells]);
    if (!r.missing && !r.error && Array.isArray(r.value)) return r.value;
    return (cells || []).map(function (_, i) { return { start: i, span: 1, free: null }; });
  }
  function dutyPeriodTime(periodId, day) {
    var r = coreCall('dutyPeriodTime', [App.state, periodId, day]);
    return (!r.missing && !r.error && r.value) ? r.value : null;
  }
  function teacherDuties(teacherId) {
    var r = coreCall('teacherDuties', [App.state, teacherId]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  }
  function dutiesOf(state) {
    var r = coreCall('dutiesOf', [state]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : { periods: [], places: [], assignments: {}, maxPerTeacher: null, teacherLimits: {} };
  }
  function dutyPlacesForPeriod(duties, periodId) {
    var r = coreCall('dutyPlacesForPeriod', [duties, periodId]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  }
  function dutyPeople(state) {
    var r = coreCall('dutyPeople', [state]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  }
  function dutyPersonName(id) {
    var r = coreCall('dutyPersonName', [App.state, id]);
    return (!r.missing && !r.error && r.value) ? r.value : teacherName(id);
  }
  // Name as it appears in print/Excel: a teacher's chosen displayName
  // wins; extra duty people (not teachers) keep their short name.
  function dutyDisplayName(id) {
    return App.teacherById(id) ? displayTeacherName(id)
      : shortTeacherName(dutyPersonName(id));
  }
  function autoAssignDuties(state) {
    var r = coreCall('autoAssignDuties', [state]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : null;
  }
  function normalizeLoads(raw) {
    // -> { teacherId: {base, vacancy, formal, total, maxLoad} }
    var out = {};
    function put(id, v) {
      if (!id || !isObj(v)) return;
      var base = num(v.base != null ? v.base : (v.teaching != null ? v.teaching : v.lessons));
      var vacancy = num(v.vacancy != null ? v.vacancy : v.vacancyLessons);
      var formal = num(v.formal != null ? v.formal : v.formalLessons);
      out[String(id)] = {
        base: base, vacancy: vacancy, formal: formal,
        adjustment: num(v.adjustment != null ? v.adjustment : v.adjust),
        total: v.total != null ? num(v.total) : base + vacancy,
        deficit: num(v.deficit), redistributedIn: num(v.redistributedIn),
        redistributedOut: num(v.redistributedOut),
        // Assignment load (plan + manual sections) must survive the
        // adapter: dropping it made the teachers table fall back to
        // the generated cells' total, so اجتماعيات kept showing the
        // stale cells' 28 after the assignment was already 29 and
        // refresh looked useless (Mahmoud 2026-12-24).
        assignmentTotal: v.assignmentTotal != null ? num(v.assignmentTotal) : null,
        requiredTotal: v.requiredTotal != null ? num(v.requiredTotal) : null,
        deficitDetails: Array.isArray(v.deficitDetails) ? v.deficitDetails : [],
        unplacedDeficit: num(v.unplacedDeficit),
        max: v.max != null ? num(v.max) : null,
        maxLoad: v.maxLoad != null ? num(v.maxLoad) : (v.max != null ? num(v.max) : null)
      };
    }
    if (Array.isArray(raw)) raw.forEach(function (r) { if (isObj(r)) put(r.teacherId != null ? r.teacherId : r.id, r); });
    else if (isObj(raw)) Object.keys(raw).forEach(function (k) {
      if (typeof raw[k] === 'number') out[k] = { base: raw[k], vacancy: 0, formal: 0, adjustment: 0, total: raw[k], maxLoad: null };
      else put(k, raw[k]);
    });
    return out;
  }
  function teacherLoads(state) {
    var r = coreCall('teacherLoads', [state]);
    if (!r.missing && !r.error && r.value) return normalizeLoads(r.value);
    // Fallback estimate from cells + vacancy allocations (display only)
    var out = {};
    state.teachers.forEach(function (t) {
      out[t.id] = { base: 0, vacancy: 0, formal: (t.formalLessons || []).length, adjustment: num((state.loadAdjustments || {})[t.id]), total: 0, maxLoad: t.maxLoad };
    });
    normalizeCells(state.timetable && state.timetable.cells).forEach(function (c) {
      if (out[c.teacherId] && !c.formal) out[c.teacherId].base++;
    });
    var alloc = (state.vacancy && state.vacancy.allocations) || {};
    Object.keys(alloc).forEach(function (id) { if (out[id]) out[id].vacancy = num(alloc[id]); });
    Object.keys(out).forEach(function (id) { out[id].total = out[id].base + out[id].vacancy + out[id].adjustment; });
    return out;
  }
  function errorList(raw) {
    if (!raw) return [];
    var list = raw.errors || raw.conflicts || raw.problems || raw.violations || raw;
    return asArray(list).map(function (e) {
      if (typeof e === 'string') return e;
      if (isObj(e)) return e.message || e.reason || e.text || JSON.stringify(e);
      return String(e);
    }).filter(Boolean);
  }
  function resultOk(raw) {
    if (!isObj(raw)) return raw !== false;
    if (raw.ok != null) return !!raw.ok;
    if (raw.valid != null) return !!raw.valid;
    if (raw.allowed != null) return !!raw.allowed;
    return errorList(raw).length === 0;
  }

  /* ---------------- state ---------------- */
  function fallbackState() {
    return {
      version: 1, updatedAt: new Date().toISOString(),
      config: {
        maxLoad: 25, targetLoad: 20, plan: clone(DEFAULT_PLAN), planByGrade: null,
        thirdLanguage: clone(DEFAULT_THIRD_LANGUAGE),
        periodsPerDay: [8, 8, 8, 8, 4],
        ranking: 'fairest'
      },
      classes: [], teachers: [], freeConditions: [],
      vacancy: { subject: '', total: 0, allocations: {}, reducedPlan: null },
      loadAdjustments: {},
      timetable: { cells: [], generatedAt: null, complete: false, unplaced: [] },
      absence: { records: [], cancellations: [], events: [] },
      timing: null, duties: null
    };
  }
  function ensureShape(s) {
    var base = fallbackState();
    if (!isObj(s)) return base;
    var mig = coreCall('migrateStateSubjects', [s]);
    if (!mig.missing && !mig.error && isObj(mig.value)) s = mig.value;
    var out = Object.assign(base, s);
    out.config = Object.assign(base.config, isObj(s.config) ? s.config : {});
    out.config.periodsPerDay = periodsArray(out);
    out.config.ranking = rankingMode(out);
    out.config.targetLoad = num(out.config.targetLoad) > 0 ? num(out.config.targetLoad) : 20;
    out.config.thirdLanguage = thirdLanguage(out);
    out.classes = asArray(s.classes).map(normalizeClass).filter(Boolean)
      .filter(function (c, i, a) { return a.indexOf(c) === i; });
    out.teachers = asArray(s.teachers).map(normalizeTeacher);
    out.freeConditions = asArray(s.freeConditions);
    out.vacancy = Object.assign(base.vacancy, isObj(s.vacancy) ? s.vacancy : {});
    if (!isObj(out.vacancy.allocations)) {
      var alloc = {};
      asArray(out.vacancy.allocations).forEach(function (a) {
        if (isObj(a)) alloc[String(a.teacherId != null ? a.teacherId : a.id)] = num(a.lessons != null ? a.lessons : a.count);
      });
      out.vacancy.allocations = alloc;
    }
    out.loadAdjustments = isObj(s.loadAdjustments) ? s.loadAdjustments : {};
    out.lessonAssignments = isObj(s.lessonAssignments) ? s.lessonAssignments : {};
    out.redistributedLessons = asArray(s.redistributedLessons);
    out.timetable = Object.assign(base.timetable, isObj(s.timetable) ? s.timetable : {});
    // Cells never generated by this program are the old portal
    // timetable an earlier import adopted. Mahmoud's import rule
    // (2026-12-24): that timetable is not assumed correct, so it is
    // dropped on load and cannot stay trapped in the draft/file
    // skewing loads after an update. Generated cells are untouched.
    var droppedForeign = coreCall('dropForeignImportedCells', [out]);
    if (!droppedForeign.missing && !droppedForeign.error &&
        droppedForeign.value > 0 && typeof App !== 'undefined' && App.meta)
      App.meta.droppedForeignCells =
        (App.meta.droppedForeignCells || 0) + droppedForeign.value;
    out.timetableBackups = asArray(s.timetableBackups);
    out.absence = Object.assign(base.absence, isObj(s.absence) ? s.absence : {});
    out.absence.records = asArray(out.absence.records);
    out.absence.cancellations = asArray(out.absence.cancellations);
    out.absence.events = asArray(out.absence.events);
    var tm = coreCall('normalizeTiming', [s.timing]);
    out.timing = (!tm.missing && !tm.error && isObj(tm.value)) ? tm.value : (isObj(s.timing) ? s.timing : null);
    var du = coreCall('normalizeDuties', [s.duties, out]);
    out.duties = (!du.missing && !du.error && isObj(du.value)) ? du.value : (isObj(s.duties) ? s.duties : null);
    /* Pre-upload audit 2026-12-31: the cleaned count was
       recomputed at display time on an already-cleaned state
       (always 0 after load/restore/mode switch, so the
       «نُظّف N» warning never showed), and the internal
       counter leaked into timetable.json. Capture it in meta
       for the duties warning, strip it from the state. */
    if (isObj(out.duties)) {
      if (typeof App !== 'undefined' && App.meta)
        App.meta.lastCleanedAssignments =
          num(out.duties.cleanedAssignments);
      delete out.duties.cleanedAssignments;
    }
    return out;
  }
  function defaultState() {
    var r = coreCall('defaultState', []);
    if (!r.missing && !r.error && isObj(r.value)) return ensureShape(r.value);
    return fallbackState();
  }

  var App = {
    state: null,
    meta: { draftSavedAt: null, draftBaseSavedAt: null, draftConflict: false, fileName: null, fileMeta: null, fileWrittenAt: null, linked: false,
      jsonPermission: null, jsonOverwritePending: false, portalLinked: false, portalFileName: null, portalNeedsGesture: false },
    listeners: [],
    portal: { workbook: null, teacherRows: null, headers: null, fileName: null },
    onChange: function (fn) { App.listeners.push(fn); },
    emit: function (label) {
      // Preserve focus across re-renders: rendering replaces the focused
      // field, which used to drop Tab navigation back to the page body.
      var active = document.activeElement, focusKey = null, selStart = null, selEnd = null;
      if (active && active !== document.body && /INPUT|SELECT|TEXTAREA/.test(active.tagName)) {
        var row = active.closest ? active.closest('[data-teacher-row]') : null;
        focusKey = {
          id: active.id || '',
          tf: active.dataset ? (active.dataset.tf || '') : '',
          row: row ? row.dataset.teacherRow : '',
          duty: active.dataset ? (active.dataset.dutyAssign || '') : '',
          name: active.getAttribute && active.getAttribute('name') || ''
        };
        try { selStart = active.selectionStart; selEnd = active.selectionEnd; } catch (e) { /* number inputs */ }
      }
      App.listeners.forEach(function (fn) { try { fn(App.state, label); } catch (e) { console.error(e); } });
      renderStatus();
      if (focusKey && (focusKey.id || focusKey.tf || focusKey.duty)) {
        var el = null;
        if (focusKey.id) el = document.getElementById(focusKey.id);
        if (!el && focusKey.tf && focusKey.row)
          el = document.querySelector('[data-teacher-row="' + focusKey.row + '"] [data-tf="' + focusKey.tf + '"]');
        if (!el && focusKey.duty)
          el = document.querySelector('[data-duty-assign="' + focusKey.duty + '"]');
        if (el && document.activeElement !== el) {
          try { el.focus({ preventScroll: true }); }
          catch (e) { el.focus(); }
          if (selStart != null && el.setSelectionRange) {
            try { el.setSelectionRange(selStart, selEnd); } catch (e) { /* ignore */ }
          }
        }
      }
    },
    // Mutate state, autosave draft (localStorage), notify pages.
    update: function (mutator, label) {
      App.meta.localEdits = true;
      // Invalidate the pure cache BEFORE mutating too: a pure read
      // inside the mutator (e.g. timetableQuality after generation
      // replaced the cells) must not serve the pre-edit value. The
      // end bump below clears mid-mutation entries before render.
      bumpStateVersion();
      if (typeof mutator === 'function') mutator(App.state);
      App.state.updatedAt = new Date().toISOString();
      bumpStateVersion();
      scheduleSaveDraft();
      App.emit(label || 'update');
    },
    replaceState: function (s, label) {
      /* Whole-state replacement from outside (Claude review
         2026-12-30 items 9/12, verified): uploading or loading
         a JSON silently dropped every backup that lived only
         in the draft. External replacements merge the backup
         lists and snapshot the outgoing state to IndexedDB
         first, so nothing is lost without a way back. */
      var external = ['auto-load-file', 'load-file', 'upload-json',
        'backup-upload-restore', 'backup-restore-full']
        .indexOf(label) >= 0;
      if (external && App.state && s) {
        var merged = coreCall('mergeBackupLists',
          [asArray(App.state.timetableBackups),
           asArray(s.timetableBackups)]);
        if (!merged.missing && !merged.error &&
            Array.isArray(merged.value))
          s.timetableBackups = merged.value;
        if (!SELFTEST) {
          var snapshot = { savedAt: new Date().toISOString(),
            label: label, state: clone(App.state) };
          idbGet('preReplaceSnapshot').then(function (prev) {
            if (prev) idbSet('preReplaceSnapshotPrev', prev)
              .catch(function () {});
            return idbSet('preReplaceSnapshot', snapshot);
          }).catch(function () {});
        }
      }
      App.state = ensureShape(s);
      /* Pre-upload audit 2026-12-31: clearing localEdits here
         left a just-confirmed upload/restore unprotected when
         its draft save was blocked by a newer tab — the next
         storage event adopted the other tab and the uploaded
         state vanished. saveDraft clears it on success. */
      App.meta.localEdits = true;
      App.state.updatedAt = new Date().toISOString();
      bumpStateVersion();
      scheduleSaveDraft();
      App.emit(label || 'replace');
    },
    teacherById: function (id) {
      return App.state.teachers.filter(function (t) { return String(t.id) === String(id); })[0] || null;
    },
    teacherName: function (id) {
      var t = App.teacherById(id);
      return t ? t.name : (id ? String(id) : '—');
    },
    cells: function () { return normalizeCells(App.state.timetable && App.state.timetable.cells); },
    setCells: function (cells, extra) {
      App.state.timetable.cells = normalizeCells(cells);
      if (extra) Object.assign(App.state.timetable, extra);
    }
  };

  /* Confirmation lines naming what a whole-state replacement
     would shrink (teachers, cover events, duties...), so a
     restore/upload never silently erases later records.
     Backups are merged and named as preserved. */
  function replacementLossHTML(incoming) {
    var r = coreCall('stateReplacementSummary',
      [App.state, incoming]);
    if (r.missing || r.error || !r.value) return '';
    var losses = asArray(r.value.losses).filter(function (l) {
      return l.key !== 'backups';
    });
    var html = '<p>النسخ الاحتياطية الحالية تبقى محفوظة وتُدمج مع نسخ الملف، ولقطة من الحالة الحالية تُحفظ في المتصفح قبل الاستبدال.</p>';
    if (losses.length)
      html += '<div class="alert warn">⚠️ سينقص الآتي: ' +
        losses.map(function (l) {
          return esc(l.label) + ' ' + l.from + ' ← ' + l.to;
        }).join('، ') + '.</div>';
    return html;
  }
  App.replacementLossHTML = replacementLossHTML;
  /* The pre-replacement snapshot and the previous file copy
     were written but had no way back in the UI, although the
     confirmation promises one (pre-upload audit 2026-12-31).
     Returns the newer of the two as {kind, savedAt, state}. */
  App.getRecoverySnapshot = function () {
    if (SELFTEST) return Promise.resolve(null);
    return Promise.all([
      idbGet('preReplaceSnapshot').catch(function () { return null; }),
      idbGet('previousJsonFile').catch(function () { return null; })
    ]).then(function (res) {
      var snap = res[0], prevFile = res[1], out = null;
      if (snap && snap.state && isObj(snap.state))
        out = { kind: 'snapshot', savedAt: snap.savedAt || null,
          label: snap.label || '', state: snap.state };
      if (prevFile && prevFile.text) {
        try {
          var parsed = JSON.parse(prevFile.text);
          var st = parsed && parsed.state ? parsed.state : parsed;
          if (st && isObj(st.config) && Array.isArray(st.teachers) &&
              (!out || String(prevFile.savedAt || '') >
                String(out.savedAt || '')))
            out = { kind: 'previous-file',
              savedAt: prevFile.savedAt || null,
              label: prevFile.name || '', state: st };
        } catch (e) { /* keep snapshot */ }
      }
      return out;
    });
  };

  /* ---------------- draft (localStorage, shared by both pages) ---------------- */
  function existingDraftSavedAt() {
    try {
      var raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      return o.savedAt || (o.meta && o.meta.savedAt) || null;
    } catch (e) { return null; }
  }
  // While a duties popup is open, unsaved popup edits must not
  // reach the draft (browser close would keep them): the draft
  // writes the held baseline state until save/close releases it.
  var draftHoldState = null;
  function holdDraftState(json) { draftHoldState = json || null; }
  function releaseDraftHold() { draftHoldState = null; }
  function saveDraft(force) {
    if (SELFTEST) return false;
    try {
      if (!force) {
        var existing = existingDraftSavedAt();
        var dec = coreCall('draftWriteDecision', [existing, App.meta.draftBaseSavedAt]);
        var blocked = (!dec.missing && !dec.error && dec.value && dec.value.ok === false) ||
          (existing && App.meta.draftBaseSavedAt && new Date(existing) > new Date(App.meta.draftBaseSavedAt));
        if (blocked) {
          App.meta.draftConflict = true;
          toast('تنبيه: حُفظت مسودة أحدث من تبويب آخر، فلم أكتب فوقها حتى لا يضيع عمله. أعد تحميل الصفحة لاعتماد أحدث مسودة.', 'err');
          return false;
        }
      }
      var payload = null, savedAt = null;
      var stateForDraft = App.state;
      if (draftHoldState) {
        try { stateForDraft = JSON.parse(draftHoldState); }
        catch (e) { stateForDraft = App.state; }
      }
      // Bundle A4: identical content must not rewrite the draft or
      // advance draftSavedAt (a no-change portal auto-merge did,
      // which then blocked auto-loading a newer timetable.json).
      if (!force) {
        try {
          var rawExisting = localStorage.getItem(DRAFT_KEY);
          var existingObj = rawExisting ? JSON.parse(rawExisting) : null;
          var sameR = existingObj && existingObj.state
            ? coreCall('draftContentUnchanged',
                [existingObj.state, stateForDraft]) : null;
          var sameContent = sameR && !sameR.missing && !sameR.error
            ? sameR.value === true
            : !!(existingObj && existingObj.state &&
                JSON.stringify(existingObj.state) ===
                  JSON.stringify(stateForDraft));
          if (sameContent &&
              (existingObj.fileName || null) === (App.meta.fileName || null) &&
              JSON.stringify(existingObj.fileMeta || null) ===
                JSON.stringify(App.meta.fileMeta || null)) {
            App.meta.draftSavedAt = existingObj.savedAt ||
              App.meta.draftSavedAt;
            App.meta.draftBaseSavedAt = App.meta.draftSavedAt;
            return true;
          }
        } catch (e) { /* fall through to a normal write */ }
      }
      var r = coreCall('makeDraft', [stateForDraft]);
      if (!r.missing && !r.error && isObj(r.value) && isObj(r.value.state)) {
        var draftObj = r.value;
        draftObj.build = APP_BUILD;
        draftObj.fileMeta = App.meta.fileMeta;
        draftObj.fileName = App.meta.fileName;
        savedAt = draftObj.savedAt || null;
        payload = JSON.stringify(draftObj);
      }
      if (!payload) {
        savedAt = new Date().toISOString();
        payload = JSON.stringify({
          kind: 'razi-timetable-draft', savedAt: savedAt, build: APP_BUILD,
          fileMeta: App.meta.fileMeta, fileName: App.meta.fileName, state: stateForDraft
        });
      }
      localStorage.setItem(DRAFT_KEY, payload);
      App.meta.draftSavedAt = savedAt || new Date().toISOString();
      App.meta.draftBaseSavedAt = App.meta.draftSavedAt;
      App.meta.draftConflict = false;
      App.meta.draftSaveFailed = false;
      App.meta.localEdits = false;
      /* Size guard (Claude 9 / Instinct 6): full backups live
         inside the state, so the draft grows toward the
         localStorage quota; warn before it fills, not after
         a save silently fails. */
      App.meta.draftBytes = payload.length;
      if (payload.length > 3500000 && !App.meta.draftSizeWarned) {
        App.meta.draftSizeWarned = true;
        toast('⚠️ حجم المسودة ' +
          (Math.round(payload.length / 104857.6) / 10) +
          ' ميغابايت ويقترب من حد المتصفح؛ احذف نسخاً شاملة قديمة أو نزّلها JSON.', 'warn');
      }
      return true;
    } catch (e) {
      App.meta.draftSaveFailed = true;
      renderStatus();
      toast('⚠️ تعذّر حفظ المسودة محلياً (' + e.message +
        ')؛ عملك الحالي غير محفوظ في المتصفح، احفظ في الملف أو نزّل JSON الآن.', 'err');
    }
  }
  // Draft writes are debounced: a burst of edits writes localStorage once,
  // and the pending write is flushed before the page goes away.
  var draftTimer = null, draftPending = false;
  /* While «جرّب بنقرة واحدة» runs in the parent page, draft
     writes are suspended (Mahmoud 2026-12-28): a legitimate
     pending autosave / portal merge landing mid-test rewrote
     the real draft and the untouched check read it as the test
     touching it. Pending writes flush after the check. */
  var draftSuspended = false;
  function scheduleSaveDraft() {
    if (SELFTEST) return;
    draftPending = true;
    if (draftSuspended) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(function () {
      draftTimer = null;
      if (draftPending) { draftPending = false; saveDraft(); renderStatus(); }
    }, 400);
  }
  function flushDraft(force) {
    if (draftSuspended && !force) return;
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
    if (draftPending) { draftPending = false; saveDraft(); }
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', function () {
      flushDraft(true);
    });
    /* Phone browsers may discard a hidden page without
       beforeunload; pagehide is the last reliable chance to
       flush a pending draft — including one suspended by a
       running self-test (audit 2026-12-29). */
    window.addEventListener('pagehide', function () {
      flushDraft(true);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushDraft();
    });
  }
  function loadDraft() {
    var raw = null;
    try { raw = localStorage.getItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    if (!raw) return null;
    var parsed = null, rawObj = null;
    try { rawObj = JSON.parse(raw); } catch (e) { /* handled below */ }
    var r = coreCall('parseDraft', [raw]);
    if (!r.missing && !r.error && r.value) parsed = r.value;
    if (!parsed) parsed = rawObj;
    if (parsed && rawObj) { // TT.parseDraft returns {savedAt,state}; keep our file meta
      if (parsed.fileMeta == null) parsed.fileMeta = rawObj.fileMeta || null;
      if (parsed.fileName == null) parsed.fileName = rawObj.fileName || null;
    }
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch (e) { return null; } }
    var state = parsed.state || parsed;
    if (!isObj(state) || (!state.config && !state.teachers && !state.classes)) return null;
    return {
      state: ensureShape(state),
      savedAt: parsed.savedAt || (parsed.meta && parsed.meta.savedAt) || null,
      fileMeta: parsed.fileMeta || (parsed.meta && parsed.meta.fileMeta) || null,
      fileName: parsed.fileName || (parsed.meta && parsed.meta.fileName) || null,
      build: (rawObj && rawObj.build) || parsed.build || null
    };
  }

  /* ---------------- toast + modal ---------------- */
  function toast(msg, kind) {
    // Mahmoud 2026-12-26: every alert one or two short lines —
    // long alerts scatter him. Cap centrally at a sentence
    // boundary so no caller can flood the screen.
    msg = String(msg == null ? '' : msg);
    if (msg.length > 200) {
      var cut = msg.lastIndexOf('؛', 200);
      if (cut < 80) cut = msg.lastIndexOf('.', 200);
      if (cut < 80) cut = 200;
      msg = msg.slice(0, cut + 1) + ' …';
    }
    var box = $('#toastBox');
    if (!box) { box = document.createElement('div'); box.id = 'toastBox'; document.body.appendChild(box); }
    var t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, kind === 'err' ? 7000 : 4200);
  }
  // modal({title, bodyHTML, wide, actions:[{label,kind,value}]}) -> Promise<value|null>
  // onOpen(rootEl, close) optional for wiring inputs inside the modal.
  function modal(opts) {
    return new Promise(function (resolve) {
      var back = document.createElement('div');
      back.className = 'modal-backdrop';
      var actions = (opts.actions && opts.actions.length) ? opts.actions : [{ label: 'إغلاق', value: 'close' }];
      back.innerHTML = '<div class="modal' + (opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' +
        '<h3>' + esc(opts.title || '') + '</h3><div class="modal-body">' + (opts.bodyHTML || '') + '</div>' +
        '<div class="modal-actions">' + actions.map(function (a, i) {
          return '<button type="button" class="btn ' + (a.kind || '') + '" data-act="' + i + '">' + esc(a.label) + '</button>';
        }).join('') + '</div></div>';
      document.body.appendChild(back);
      function close(v) { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); }
      function onKey(e) { if (e.key === 'Escape') close(null); }
      document.addEventListener('keydown', onKey);
      back.addEventListener('mousedown', function (e) { if (e.target === back) close(null); });
      $all('[data-act]', back).forEach(function (btn) {
        btn.addEventListener('click', function () { close(actions[Number(btn.getAttribute('data-act'))].value); });
      });
      var modalEl = $('.modal', back);
      function resetModalScroll() {
        if (modalEl) modalEl.scrollTop = 0;
        back.scrollTop = 0;
      }
      resetModalScroll();
      if (opts.onOpen) opts.onOpen(modalEl, close);
      resetModalScroll();
      var activeInside = document.activeElement &&
        document.activeElement !== document.body &&
        back.contains(document.activeElement);
      var first = $('.modal-actions .btn.primary', back) || $('.modal-actions .btn', back);
      if (first && !activeInside) {
        try { first.focus({ preventScroll: true }); }
        catch (e) { first.focus(); }
      }
      resetModalScroll();
    });
  }
  function confirmDialog(title, bodyHTML, okLabel) {
    return modal({
      title: title, bodyHTML: bodyHTML,
      actions: [
        { label: okLabel || 'تأكيد', kind: 'primary', value: true },
        { label: 'إلغاء', value: false }
      ]
    }).then(function (v) { return v === true; });
  }

  /* ---------------- IndexedDB handle store ---------------- */
  function idb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(IDB_STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbSet(key, val) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }
  function idbGet(key) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    });
  }
  function fsaSupported() {
    return typeof window.showOpenFilePicker === 'function' && typeof window.showSaveFilePicker === 'function';
  }
  var jsonHandle = null; // FileSystemFileHandle for timetable.json

  function fileMetaOf(file) {
    return file ? { name: file.name, size: file.size, lastModified: file.lastModified } : null;
  }
  function externallyChanged(oldMeta, newMeta) {
    if (!oldMeta || !newMeta) return false;
    var r = coreCall('externalChange', [{ fileLastModified: oldMeta.lastModified }, newMeta]);
    if (!r.missing && !r.error && typeof r.value === 'boolean' && r.value) return true;
    return oldMeta.lastModified !== newMeta.lastModified || oldMeta.size !== newMeta.size;
  }
  function permission(handle, write) {
    if (!handle || !handle.queryPermission) return Promise.resolve(true);
    var opts = { mode: write ? 'readwrite' : 'read' };
    return handle.queryPermission(opts).then(function (p) {
      if (p === 'granted') return true;
      if (handle.requestPermission) return handle.requestPermission(opts).then(function (p2) { return p2 === 'granted'; });
      return false;
    }).catch(function () { return false; });
  }
  function rememberHandle(handle, meta) {
    jsonHandle = handle;
    App.meta.linked = !!handle;
    App.meta.jsonPermission = handle ? 'granted' : null;
    App.meta.fileName = handle ? handle.name : App.meta.fileName;
    if (meta) App.meta.fileMeta = meta;
    if (handle) idbSet(IDB_KEY, { handle: handle, meta: App.meta.fileMeta }).catch(function () { /* non-fatal */ });
    renderStatus();
  }
  function restoreHandle() {
    return idbGet(IDB_KEY).then(function (rec) {
      if (rec && rec.handle) {
        jsonHandle = rec.handle;
        App.meta.linked = true;
        App.meta.fileName = rec.handle.name || App.meta.fileName;
        if (!App.meta.fileMeta && rec.meta) App.meta.fileMeta = rec.meta;
        // Permanent link, like the portal programs: check the stored
        // permission without prompting; a click on the indicator is
        // the gesture that asks Allow again when it has lapsed.
        var q = rec.handle.queryPermission
          ? rec.handle.queryPermission({ mode: 'readwrite' })
          : Promise.resolve('granted');
        return q.then(function (perm) {
          App.meta.jsonPermission = perm;
          renderStatus();
          if (perm === 'granted') return autoLoadJsonFile();
          return false;
        }).catch(function () { renderStatus(); return false; });
      }
      renderStatus();
      return false;
    }).catch(function () { /* no stored handle */ return false; });
  }

  /* A JSON file that is not a program state (a generation
     draft, a wrong/corrupt file) must never become an empty
     state wiping everything (pre-upload audit 2026-12-31). */
  function isStateShape(obj) {
    var st = obj && obj.state && isObj(obj.state) ? obj.state : obj;
    return !!(st && isObj(st.config) &&
      Array.isArray(st.teachers) && Array.isArray(st.classes));
  }
  App.isStateShape = isStateShape;

  // Auto-read timetable.json on entry when already permitted: load
  // it only when it is newer than the local draft, never overwrite
  // newer local work silently.
  function autoLoadJsonFile() {
    if (!jsonHandle) return Promise.resolve(false);
    return jsonHandle.getFile().then(function (file) {
      if (!file || !file.size) { renderStatus(); return false; }
      return file.text().then(function (text) {
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { return false; }
        if (!isStateShape(parsed)) {
          toast('ملف timetable.json المرتبط ليس ملف حالة صالحاً، فلم يُحمَّل ولم يتغير شيء.', 'err');
          renderStatus(); return false;
        }
        /* An edit made while the file was being read must not
           be replaced without a question, and the forced draft
           write must not overwrite a newer tab's draft
           (pre-upload audit 2026-12-31). */
        if (App.meta.localEdits || draftPending) {
          toast('وصل ملف أحدث لكن لديك تعديلات محلية لم تُحفظ بعد، فلم يُحمَّل تلقائياً حتى لا تضيع. احفظ أو حمّله يدوياً من مؤشر الملف.', 'warn');
          renderStatus(); return false;
        }
        var incoming = ensureShape(parsed.state || parsed);
        var fileAt = incoming.updatedAt ? new Date(incoming.updatedAt) : null;
        // Bundle A4: compare CONTENT times (file updatedAt vs the
        // draft state's updatedAt), never draftSavedAt — autosaves
        // advance that even when nothing changed.
        var draftAt = App.state && App.state.updatedAt
          ? new Date(App.state.updatedAt) : null;
        var newerR = coreCall('fileNewerThanDraft',
          [incoming.updatedAt, App.state && App.state.updatedAt]);
        var fileNewer = (!newerR.missing && !newerR.error &&
            typeof newerR.value === 'boolean')
          ? newerR.value
          : !!(fileAt && (!draftAt || fileAt > draftAt));
        App.meta.fileMeta = fileMetaOf(file);
        if (fileNewer) {
          App.replaceState(incoming, 'auto-load-file');
          App.state.updatedAt = incoming.updatedAt; // keep file time
          App.meta.jsonOverwritePending = false;
          saveDraft();
          toast('متصل بملف ' + file.name + ' وقرأته تلقائياً (أحدث من المسودة).');
          renderStatus();
          return true;
        }
        renderStatus();
        return false;
      });
    }).catch(function () { renderStatus(); return false; });
  }

  // Pressing the timetable.json indicator: no file yet -> choose
  // create or link existing; linked -> Allow again if needed, then
  // load / save / change file.
  function chooseJsonFile() {
    if (!fsaSupported()) {
      return modal({
        title: 'ربط timetable.json',
        bodyHTML: '<p>' + esc(FSA_UNSUPPORTED_MSG) + '</p>',
        actions: [
          { label: '⬇️ تنزيل JSON', value: 'download' },
          { label: '⬆️ رفع JSON', value: 'upload' },
          { label: 'إلغاء', value: null }
        ]
      }).then(function (choice) {
        if (choice === 'download') downloadJson();
        if (choice === 'upload') {
          var inp = document.createElement('input');
          inp.type = 'file'; inp.accept = '.json,application/json';
          inp.addEventListener('change', function () {
            if (inp.files[0]) uploadJson(inp.files[0]);
          });
          inp.click();
        }
        return false;
      });
    }
    return modal({
      title: '🔗 ربط timetable.json',
      bodyHTML: '<p>ملف بيانات الجدول قراءة وكتابة، بجانب ملف بيانات ' +
        'المدرسة في المجلد المُزامَن. أنشئ ملفاً جديداً أو اربط ' +
        'بملف موجود:</p>',
      actions: [
        { label: '🆕 إنشاء ملف جديد', kind: 'primary', value: 'create' },
        { label: '🔗 الربط بملف موجود', value: 'link' },
        { label: 'إلغاء', value: null }
      ]
    }).then(function (choice) {
      if (choice === 'create')
        return linkJsonFile(true).then(function (ok) {
          return ok ? saveToJsonFile() : false;
        });
      if (choice === 'link')
        return linkJsonFile(false).then(function (ok) {
          return ok ? loadFromJsonFile() : false;
        });
      return false;
    });
  }
  function clickJsonIndicator() {
    if (!jsonHandle) return chooseJsonFile();
    return permission(jsonHandle, true).then(function (granted) {
      App.meta.jsonPermission = granted ? 'granted' : 'denied';
      renderStatus();
      if (!granted) {
        toast('لم يُمنح إذن ملف timetable.json. اضغط العلامة مرة أخرى واضغط «السماح» (Allow).', 'warn');
        return false;
      }
      return modal({
        title: '🔗 متصل — ' + (App.meta.fileName || 'timetable.json'),
        bodyHTML: '<p>الملف مرتبط قراءة وكتابة. القراءة تلقائية عند ' +
          'الدخول إن كان الملف أحدث من المسودة، والكتابة بزر «حفظ ' +
          'في الملف».</p>',
        actions: [
          { label: '📂 تحميل من الملف الآن', value: 'load' },
          { label: '💾 حفظ في الملف الآن', kind: 'primary', value: 'save' },
          { label: 'تغيير الملف…', value: 'change' },
          { label: 'إغلاق', value: null }
        ]
      }).then(function (choice) {
        if (choice === 'load') return loadFromJsonFile();
        if (choice === 'save') return saveToJsonFile();
        if (choice === 'change') return chooseJsonFile();
        return false;
      });
    });
  }

  var FSA_UNSUPPORTED_MSG = 'هذا المتصفح لا يدعم ربط ملف محلي مباشرة (File System Access)؛ ' +
    'استخدم Chrome أو Edge للربط الدائم. المسودة محفوظة محلياً في المتصفح، ويمكنك تنزيل timetable.json ورفعه يدوياً بدلاً من الربط.';

  function linkJsonFile(create) {
    if (!fsaSupported()) { toast(FSA_UNSUPPORTED_MSG, 'warn'); return Promise.resolve(false); }
    var picker = create
      ? window.showSaveFilePicker({
          suggestedName: 'timetable.json',
          types: [{ description: 'ملف بيانات الجدول JSON', accept: { 'application/json': ['.json'] } }]
        })
      : window.showOpenFilePicker({
          multiple: false,
          types: [{ description: 'ملف بيانات الجدول JSON', accept: { 'application/json': ['.json'] } }]
        }).then(function (hs) { return hs[0]; });
    return picker.then(function (handle) {
      return handle.getFile().then(function (file) {
        // Bundle A3: «إنشاء ملف جديد» over an existing non-empty
        // file overwrites it on the save that follows; the program
        // itself must confirm that, naming the file.
        var decR = coreCall('jsonOverwriteDecision',
          [{ size: file ? file.size : 0 }]);
        var needsConfirm = (!decR.missing && !decR.error && decR.value)
          ? !!decR.value.needsConfirm : !!(file && file.size > 0);
        var ask = (create && needsConfirm)
          ? confirmDialog('⚠️ الكتابة فوق ملف موجود',
              '<div class="alert warn">الملف <b>' + esc(handle.name) +
              '</b> موجود وغير فارغ؛ إنشاء الملف الجديد سيكتب فوق ' +
              'محتواه الحالي بالكامل ويستبدله ببيانات البرنامج الحالية.</div>' +
              '<p>هل تؤكد الكتابة فوقه؟</p>',
              'نعم، اكتب فوق الملف')
          : Promise.resolve(true);
        return ask.then(function (ok) {
          if (!ok) {
            toast('أُلغي إنشاء الملف؛ لم يُكتب فوق ' + handle.name + '.', 'warn');
            return false;
          }
          rememberHandle(handle, fileMetaOf(file));
          // Linking an existing non-empty file whose content was
          // not loaded (load declined) must confirm before a later
          // save overwrites it (bundle A3, second path).
          App.meta.jsonOverwritePending = !create && needsConfirm;
          toast(create
            ? 'تم إنشاء ملف ' + handle.name + ' وربطه قراءة وكتابة.'
            : 'تم ربط ملف ' + handle.name + ' قراءة وكتابة.');
          return true;
        });
      });
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return false;
      toast('تعذّر ربط الملف: ' + (e && e.message), 'err');
      return false;
    });
  }

  function loadFromJsonFile() {
    if (!jsonHandle) {
      return linkJsonFile(false).then(function (ok) { return ok ? loadFromJsonFile() : false; });
    }
    return permission(jsonHandle, false).then(function (granted) {
      if (!granted) {
        toast('رُفض إذن قراءة ملف timetable.json. المسودة المحلية محفوظة ولم يتغيّر شيء. أعد الربط أو ارفع الملف يدوياً.', 'err');
        return false;
      }
      return jsonHandle.getFile();
    }).then(function (file) {
      if (!file) return false;
      return file.text().then(function (text) {
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { toast('ملف JSON غير صالح: ' + e.message, 'err'); return false; }
        if (!isStateShape(parsed)) {
          toast('هذا الملف ليس ملف حالة للبرنامج (لا إعدادات/معلمين/شعباً)، فلم يُحمَّل ولم يتغير شيء.', 'err');
          return false;
        }
        var incoming = ensureShape(parsed.state || parsed);
        var draftNewer = App.state && App.state.updatedAt &&
          incoming.updatedAt &&
          new Date(App.state.updatedAt) > new Date(incoming.updatedAt);
        var body = '<p>سيُستبدل محتوى المسودة الحالية بمحتوى ملف <b>' + esc(file.name) + '</b>' +
          (incoming.updatedAt ? ' (آخر تحديث فيه: ' + esc(fmtTime(incoming.updatedAt)) + ')' : '') + '.</p>' +
          (draftNewer ? '<div class="alert warn">تنبيه: مسودتك المحلية أحدث من الملف. التحميل سيستبدل تعديلات لم تُحفظ في الملف بعد.</div>' : '') +
          replacementLossHTML(incoming);
        return confirmDialog('تحميل من timetable.json', body, 'تحميل واستبدال المسودة').then(function (ok) {
          if (!ok) {
            // Declined load: a later save would overwrite this
            // file, so it needs its own explicit confirmation.
            if (file.size > 0) App.meta.jsonOverwritePending = true;
            return false;
          }
          App.meta.fileMeta = fileMetaOf(file);
          App.meta.fileWrittenAt = null;
          App.meta.jsonOverwritePending = false;
          App.replaceState(incoming, 'load-file');
          if (incoming.updatedAt)
            App.state.updatedAt = incoming.updatedAt; // keep file time
          idbSet(IDB_KEY, { handle: jsonHandle, meta: App.meta.fileMeta }).catch(function () {});
          toast('تم تحميل البيانات من ' + file.name + ' وحفظها كمسودة محلية.');
          return true;
        });
      });
    }).catch(function (e) {
      toast('تعذّرت قراءة الملف: ' + (e && e.message) + '. لم يتغيّر شيء.', 'err');
      return false;
    });
  }

  // Manual save ONLY: writes timetable.json when the user clicks save.
  function saveToJsonFile() {
    if (!fsaSupported()) { toast(FSA_UNSUPPORTED_MSG, 'warn'); return Promise.resolve(false); }
    if (!jsonHandle) return chooseJsonFile();
    return permission(jsonHandle, true).then(function (granted) {
      if (!granted) {
        toast('رُفض إذن الكتابة إلى timetable.json. لم يُحفظ شيء في الملف؛ المسودة المحلية ما تزال محفوظة. أعد منح الإذن أو نزّل JSON يدوياً.', 'err');
        return false;
      }
      return jsonHandle.getFile();
    }).then(function (file) {
      if (!file) return false;
      var currentMeta = fileMetaOf(file);
      var changed = externallyChanged(App.meta.fileMeta, currentMeta);
      var plan = coreCall('savePlan', [{ fsaSupported: fsaSupported(), permission: 'granted', fileChanged: changed }]);
      if (!plan.missing && !plan.error && typeof plan.value === 'string' &&
          plan.value !== 'write' && plan.value !== 'warn-external') {
        toast('أوقف النظام الحفظ (' + plan.value + '). المسودة المحلية محفوظة ولم يُكتب ملف.', 'warn');
        return false;
      }
      var pendingOverwrite = !!App.meta.jsonOverwritePending &&
        file.size > 0;
      /* A tab whose draft was blocked by a newer tab must not
         silently stamp a newer updatedAt over that tab's work
         (pre-upload audit 2026-12-31). */
      var conflictWarn = !!App.meta.draftConflict;
      var proceed = (changed || pendingOverwrite || conflictWarn)
        ? confirmDialog(conflictWarn && !changed && !pendingOverwrite
              ? '⚠️ مسودة أحدث في تبويب آخر'
              : changed ? 'تغيّر الملف خارج البرنامج'
              : '⚠️ الكتابة فوق ملف لم يُحمَّل',
            '<div class="alert warn">ملف <b>' + esc(file.name) + '</b> ' +
            (conflictWarn
              ? 'حُفظت مسودة أحدث من تبويب آخر ولم تُعتمد هنا، فقد يكون عمل ذلك التبويب أحدث من هذا. '
              : '') +
            (changed
              ? 'تغيّر منذ آخر مرة قرأه/كتبه البرنامج (ربما من جهاز آخر عبر المزامنة).'
              : pendingOverwrite
                ? 'موجود وغير فارغ ولم يُحمَّل محتواه في البرنامج.'
                : '') +
            ' الكتابة الآن ستستبدل محتواه الحالي بالكامل.</div>' +
            '<p>يُنصح بتحميل الملف أولاً ومراجعته. هل تريد الكتابة فوقه رغم ذلك؟</p>',
            'الكتابة فوق الملف')
        : Promise.resolve(true);
      return proceed.then(function (ok) {
        if (!ok) { toast('أُلغي الحفظ. لم يُكتب شيء إلى الملف.', 'warn'); return false; }
        // Bundle A4: stamp the content time being written, so the
        // file is recognisably newer than older drafts elsewhere.
        var stamped = clone(App.state);
        stamped.updatedAt = new Date().toISOString();
        var text = JSON.stringify(stamped, null, 2);
        /* Previous file content kept in IndexedDB before the
           overwrite (Instinct 9a): a failed or mistaken write
           still has the prior timetable.json to return to. */
        var snapshotPrev = (file && file.size > 0)
          ? file.text().then(function (prevText) {
              return idbSet('previousJsonFile', {
                savedAt: new Date().toISOString(),
                name: file.name, text: prevText });
            }).catch(function () {})
          : Promise.resolve();
        return snapshotPrev.then(function () {
          return jsonHandle.createWritable();
        }).then(function (w) {
          return w.write(text).then(function () { return w.close(); });
        }).then(function () { return jsonHandle.getFile(); }).then(function (after) {
          App.state.updatedAt = stamped.updatedAt;
          App.meta.jsonOverwritePending = false;
          App.meta.fileMeta = fileMetaOf(after);
          App.meta.fileWrittenAt = new Date().toISOString();
          idbSet(IDB_KEY, { handle: jsonHandle, meta: App.meta.fileMeta }).catch(function () {});
          saveDraft();
          renderStatus();
          toast('كُتب ملف ' + after.name + ' بنجاح. مزامنة Drive/OneDrive تتم خارج البرنامج ولم تُؤكَّد هنا.');
          return true;
        });
      });
    }).catch(function (e) {
      toast('فشلت الكتابة إلى timetable.json: ' + (e && e.message) + '. لم يُدَّعَ الحفظ؛ المسودة المحلية محفوظة.', 'err');
      return false;
    });
  }

  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function downloadJson() {
    downloadBlob(new Blob([JSON.stringify(App.state, null, 2)], { type: 'application/json' }), 'timetable.json');
    toast('تم تنزيل timetable.json. ضعه بجانب ملف بيانات المدرسة في المجلد المُزامَن يدوياً؛ هذا التنزيل وحده لا يعني أنه حُفظ في مكانه.');
  }
  function uploadJson(file) {
    return file.text().then(function (text) {
      var parsed = JSON.parse(text);
      if (!isStateShape(parsed)) {
        toast('هذا الملف ليس ملف حالة للبرنامج (لا إعدادات/معلمين/شعباً)، فلم يُرفع ولم يتغير شيء. نسخ التوليد تُستعاد من قائمة النسخ.', 'err');
        return false;
      }
      var incoming = ensureShape(parsed.state || parsed);
      return confirmDialog('رفع ملف JSON',
        '<p>سيُستبدل محتوى المسودة الحالية بمحتوى <b>' + esc(file.name) + '</b>.</p>' +
        replacementLossHTML(incoming), 'رفع واستبدال')
        .then(function (ok) {
          if (!ok) return false;
          App.replaceState(incoming, 'upload-json');
          if (incoming.updatedAt)
            App.state.updatedAt = incoming.updatedAt; // keep file time
          toast('تم رفع البيانات وحفظها كمسودة محلية. لم يُكتب أي ملف مرتبط.');
          return true;
        });
    }).catch(function (e) { toast('تعذّر قراءة ملف JSON: ' + e.message, 'err'); return false; });
  }

  /* ---------------- portal (datalink.js) import / export ----------------
     Portal: alrazi4034/home, datalink.js exposes window.RaziLink with
     tryAutoLink() / linkFile() / writeToLinkedFile(), linking
     بيانات المدرسة.xlsx. Return shapes are probed defensively. */
  var TEACHER_SHEET = 'المعلمين والجداول';
  var DAY_COLUMNS = ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

  function xlsxReady() {
    if (typeof window.XLSX === 'undefined') {
      toast('مكتبة Excel (XLSX) لم تُحمَّل بعد. تحقق من الاتصال بالإنترنت ثم أعد المحاولة.', 'err');
      return false;
    }
    return true;
  }
  function toArrayBuffer(v) {
    if (!v) return Promise.resolve(null);
    if (v instanceof ArrayBuffer) return Promise.resolve(v);
    if (typeof Blob !== 'undefined' && v instanceof Blob) return v.arrayBuffer();
    if (v.buffer instanceof ArrayBuffer) return Promise.resolve(v.buffer);
    if (typeof v.getFile === 'function') return v.getFile().then(function (f) { return f.arrayBuffer(); });
    if (v.handle) return toArrayBuffer(v.handle);
    if (v.file) return toArrayBuffer(v.file);
    if (v.data) return toArrayBuffer(v.data);
    return Promise.resolve(null);
  }
  function raziLink() { return (typeof window !== 'undefined' && window.RaziLink) || null; }

  function readPortalWorkbook(buffer, fileName, handle) {
    var wb = window.XLSX.read(new Uint8Array(buffer), { type: 'array' });
    var sheetName = wb.SheetNames.indexOf(TEACHER_SHEET) >= 0 ? TEACHER_SHEET
      : wb.SheetNames.filter(function (n) { return /معلم/.test(n); })[0];
    if (!sheetName) throw new Error('لم تُوجد ورقة «' + TEACHER_SHEET + '» في الملف');
    var ws = wb.Sheets[sheetName];
    var aoa = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    var headers = (aoa[0] || []).map(function (h) { return String(h).trim(); });
    var teacherRows = window.XLSX.utils.sheet_to_json(ws, { defval: '' });
    var schoolInfo = {};
    var infoSheet = wb.SheetNames.filter(function (n) { return /تقويم/.test(n); })[0];
    if (infoSheet) {
      var infoRows = window.XLSX.utils.sheet_to_json(wb.Sheets[infoSheet], { defval: '' });
      infoRows.forEach(function (row) {
        Object.keys(row).forEach(function (k) {
          if (schoolInfo[k] == null || schoolInfo[k] === '') schoolInfo[k] = row[k];
        });
      });
      // Also scan raw grid for a 'صفوف المدرسة' label cell + neighbouring value.
      var grid = window.XLSX.utils.sheet_to_json(wb.Sheets[infoSheet], { header: 1, defval: '' });
      // The whole calendar grid travels with the import so the
      // core can find academic year / term / week number wherever
      // the sheet keeps them (Mahmoud 2026-12-27).
      schoolInfo.calendarRows = grid;
      grid.forEach(function (row) {
        row.forEach(function (cell, ci) {
          if (String(cell).indexOf('صفوف المدرسة') >= 0 && schoolInfo['صفوف المدرسة'] == null) {
            var below = grid[grid.indexOf(row) + 1] ? grid[grid.indexOf(row) + 1][ci] : null;
            var neighbour = below != null && below !== '' ? below : (row[ci + 1] != null && row[ci + 1] !== '' ? row[ci + 1] : row[ci - 1]);
            if (neighbour != null) schoolInfo['صفوف المدرسة'] = neighbour;
          }
        });
      });
    }
    App.portal = { workbook: wb, sheetName: sheetName, teacherRows: teacherRows, headers: headers, aoa: aoa, fileName: fileName || 'بيانات المدرسة.xlsx', handle: handle || null };
    return { schoolInfo: schoolInfo, teacherRows: teacherRows,
      importDate: todayISO() };
  }

  function mergePortalData(data, replaceManualSections, pre, opts) {
    // Mahmoud's import rule (2026-12-24): only teacher data, subject,
    // sections and homeroom are imported. The stored portal timetable
    // is ignored entirely — loads come from the step-2 plan — so no
    // plan travels with the import and no cell is reconstructed.
    var r = coreCall('parsePortalData', [data]);
    if (r.missing) { toast('وحدة الجدول الأساسية (timetable-core.js) غير محمّلة؛ تعذّر تفسير بيانات البوابة.', 'err'); return false; }
    if (r.error) { toast('تعذّر تفسير بيانات البوابة: ' + r.error.message, 'err'); return false; }
    var parsed = r.value || {};
    var classes = asArray(parsed.classes).map(normalizeClass).filter(Boolean);
    var teachers = asArray(parsed.teachers).map(normalizeTeacher);
    if (!classes.length && !teachers.length) {
      toast('لم تُستخرج شعب أو معلمون من ملف البوابة. تحقق من ورقة «' + TEACHER_SHEET + '».', 'warn');
      return false;
    }
    // One-to-one identity match (Claude review 2, item 5): batch
    // matching with a reserved set, no name match across different
    // Oracle numbers, no duplicate ids. Unmatched on both sides
    // are offered for manual linking (a renamed teacher without
    // Oracle otherwise dropped silently); unmatched on one side
    // only are named in the import toast, never dropped quietly.
    if (!pre) {
      var prevList = (App.state && App.state.teachers) || [];
      var batch = teachers.length && prevList.length
        ? coreCall('matchPortalTeachers', [prevList, teachers]).value
        : null;
      pre = batch && batch.matches ? {
        matches: batch.matches,
        unmatchedImported: batch.unmatchedImported || [],
        unmatchedPrev: batch.unmatchedPrev || [],
        manualLinks: {}, linkAsked: false
      } : { matches: teachers.map(function () { return null; }),
        unmatchedImported: teachers.slice(), unmatchedPrev: [],
        manualLinks: {}, linkAsked: true };
    }
    var prevById = {};
    ((App.state && App.state.teachers) || []).forEach(function (t) {
      prevById[String(t.id)] = t;
    });
    function resolveOld(idx) {
      var linked = pre.manualLinks[idx];
      if (linked && prevById[String(linked)])
        return prevById[String(linked)];
      return pre.matches[idx] || null;
    }
    var droppedPrev = pre.unmatchedPrev.filter(function (t) {
      return t && !t.manual;
    });
    if (!pre.linkAsked && pre.unmatchedImported.length &&
        droppedPrev.length) {
      var linkChoices = {};
      var linkRows = pre.unmatchedImported.map(function (t) {
        var idx = teachers.indexOf(t);
        return '<div class="alert warn"><b>' + esc(t.name) + '</b>' +
          (t.oracle ? ' (أوراكل ' + esc(t.oracle) + ')' : '') +
          ' — ' + esc(asArray(t.subjects).join('، ')) +
          '، شعب ' + esc(asArray(t.classes).join('-') || '—') +
          '<br><label>هو نفسه: <select data-link-idx="' + idx + '">' +
          '<option value="">معلم جديد (لا ربط)</option>' +
          droppedPrev.map(function (old) {
            return '<option value="' + esc(old.id) + '">' +
              esc(old.name) + ' — ' +
              esc(asArray(old.subjects).join('، ')) + '</option>';
          }).join('') + '</select></label></div>';
      }).join('');
      return modal({
        title: '🔗 معلمون بلا مطابقة في الاستيراد',
        bodyHTML: '<p>هؤلاء في البوابة ولم يطابقوا معلماً محفوظاً ' +
          '(ربما عُدّل الاسم ولا رقم أوراكل). اربط كل واحد بمن كان ' +
          'عندك ليحتفظ بمعرّفه وحصصه ومناوباته، أو اتركه معلماً جديداً. ' +
          'السابقون غير المربوطين يخرجون من القائمة وتبقى سجلاتهم ' +
          'بمعرّفهم القديم:</p>' + linkRows,
        actions: [
          { label: 'اعتماد الربط والاستيراد', kind: 'primary', value: true },
          { label: 'استيراد دون ربط', value: 'skip' },
          { label: 'إلغاء الاستيراد', value: false }
        ],
        onOpen: function (root) {
          $all('[data-link-idx]', root).forEach(function (sel) {
            sel.addEventListener('change', function () {
              linkChoices[sel.getAttribute('data-link-idx')] = sel.value;
            });
          });
        }
      }).then(function (ok) {
        if (ok === false || ok == null) {
          toast('أُلغي الاستيراد؛ لم يتغير شيء.', 'warn');
          return false;
        }
        pre.linkAsked = true;
        if (ok === true) {
          var usedPrev = {}, dupLinks = [];
          Object.keys(linkChoices).forEach(function (idx) {
            var prevId = linkChoices[idx];
            if (!prevId) return;
            if (usedPrev[String(prevId)]) { dupLinks.push(idx); return; }
            usedPrev[String(prevId)] = 1;
            pre.manualLinks[idx] = prevId;
          });
          if (dupLinks.length)
            toast('رُبط المعلم السابق نفسه بأكثر من واحد؛ اعتُمد الربط ' +
              'الأول وبقي الباقون جدداً حتى لا يتشارك معلمان معرّفاً.', 'warn');
        }
        return mergePortalData(data, replaceManualSections, pre, opts);
      });
    }
    // Sections are a manual administration assignment. Ones edited by
    // hand in the program are never replaced by a re-import silently:
    // ask explicitly first; declining keeps the manual sections and
    // imports everything else.
    if (replaceManualSections == null && App.state && teachers.length) {
      var conflicts = teachers.filter(function (t, idx) {
        var old = resolveOld(idx);
        return old && old.classesManual &&
          asArray(old.classes).map(String).slice().sort().join('-') !==
            asArray(t.classes).map(String).slice().sort().join('-');
      });
      if (conflicts.length) {
        return confirmDialog('⚠️ شعب معدّلة يدوياً',
          '<p>شعب هؤلاء المعلمين عُدّلت يدوياً في البرنامج وتختلف عن البوابة:</p>' +
          '<div class="alert warn">' + conflicts.map(function (t) {
            var old = resolveOld(teachers.indexOf(t));
            return '<b>' + esc(t.name) + '</b>: يدوياً (' +
              asArray(old.classes).join('-') + ')، في البوابة (' +
              asArray(t.classes).join('-') + ')';
          }).join('<br>') + '</div>' +
          '<p>هل تستبدلها بشعب البوابة؟ إن لم توافق بقيت الشعب اليدوية كما هي واستُورد الباقي.</p>',
          'نعم، استبدل بشعب البوابة').then(function (ok) {
            return mergePortalData(data, !!ok, pre, opts);
          });
      }
    }
    // Bundle A2: a merge must never silently delete. Auto-merge
    // (quiet) keeps every saved section/teacher and the saved
    // calendar and warns; a manual import deletes only after an
    // explicit confirmation naming what would be removed.
    var calendarSheetMissing = !!(data && data.schoolInfo &&
      !data.schoolInfo.calendarRows);
    var linkedIdsEarly = {};
    Object.keys(pre.manualLinks).forEach(function (idx) {
      linkedIdsEarly[String(pre.manualLinks[idx])] = 1;
    });
    var delR = coreCall('portalMergeDeletions', [
      { classes: App.state ? App.state.classes : [],
        schoolCalendar: App.state ? App.state.schoolCalendar : null },
      { classes: classes, schoolCalendar: parsed.schoolCalendar || null },
      droppedPrev.filter(function (t) {
        return !linkedIdsEarly[String(t.id)];
      })]);
    var deletions = (!delR.missing && !delR.error && delR.value)
      ? delR.value
      : { removedClasses: [], removedTeachers: [],
          calendarAtRisk: false, needsConfirm: false };
    var autoMerge = !!(opts && (opts.auto || opts.quiet));
    var keepDeletions = autoMerge ||
      !!(opts && opts.deletionsAsked && !opts.deletionsConfirmed);
    if (!autoMerge && deletions.needsConfirm &&
        !(opts && opts.deletionsAsked)) {
      var delParts = [];
      if (deletions.removedClasses.length)
        delParts.push('شعب محفوظة غير موجودة في البوابة: <b>' +
          deletions.removedClasses.map(function (c) {
            return esc(classLabel(c));
          }).join('، ') + '</b>');
      if (deletions.removedTeachers.length)
        delParts.push('معلمون محفوظون غير موجودين في البوابة: <b>' +
          deletions.removedTeachers.map(function (t) {
            return esc(t.name);
          }).join('، ') + '</b>');
      if (deletions.calendarAtRisk)
        delParts.push('التقويم المدرسي المحفوظ' +
          (calendarSheetMissing
            ? ' (ورقة التقويم غائبة من الملف)' : ' (غير مقروء من الملف)'));
      return confirmDialog('⚠️ حذف عند الاستيراد من البوابة',
        '<p>الاستيراد سيحذف الآتي نهائياً من بيانات البرنامج:</p>' +
        '<div class="alert warn">' + delParts.join('<br>') + '</div>' +
        '<p>إن ألغيت بقيت كلها كما هي واستُورد باقي البيانات.</p>',
        'نعم، احذف المذكور واستورد').then(function (ok) {
          return mergePortalData(data, replaceManualSections, pre,
            Object.assign({}, opts, { deletionsAsked: true,
              deletionsConfirmed: !!ok }));
        });
    }
    var keptManual = [];
    App.update(function (s) {
      // Merge classes/teachers; preserve timetable.json settings, plan,
      // free conditions, vacancy and absence data already in the draft.
      if (classes.length) {
        if (keepDeletions && deletions.removedClasses.length) {
          var unionR = coreCall('unionClasses', [s.classes, classes]);
          s.classes = (!unionR.missing && !unionR.error &&
              Array.isArray(unionR.value)) ? unionR.value
            : s.classes.concat(classes.filter(function (c) {
                return s.classes.indexOf(c) < 0;
              }));
        } else s.classes = classes;
      }
      if (teachers.length) {
        var prevTeachers = s.teachers.slice();
        // Raw portal row by INDEX, not by name: two teachers with
        // the same name must not read each other's Oracle/phone.
        var rawRows = (App.portal && App.portal.teacherRows) || [];
        // Identity: one-to-one batch match computed above (Oracle
        // first, then normalized name, never across different
        // Oracle numbers, never two imports to one id). A matched
        // or manually linked teacher keeps his existing id, so
        // every record keyed by it stays his.
        var idMap = {};
        s.teachers = teachers.map(function (t, idx) {
          // Blank portal rows are skipped at parse, so the raw
          // row is found by its original index, not by position.
          var raw = rawRows[t.sourceRowIndex != null
            ? t.sourceRowIndex : idx] || {};
          if (!t.oracle) t.oracle = raw['رقم الاوراكل'] != null ? String(raw['رقم الاوراكل']) : '';
          if (!t.phone) t.phone = raw['رقم التواصل'] != null ? String(raw['رقم التواصل']) : '';
          if (!t.homeroom) t.homeroom = raw['رائد الصف'] != null ? String(raw['رائد الصف']) : '';
          var old = resolveOld(idx);
          if (old) t.id = old.id;
          if (old) { // keep local-only settings for the same teacher
            t.role = old.role || t.role;
            // «نوع المعلم» is stored in بيانات المدرسة: a value coming
            // from the portal wins; only an empty portal cell keeps the
            // type set in the program.
            if (!String(raw['نوع المعلم'] == null ? '' : raw['نوع المعلم']).trim())
              t.teacherType = old.teacherType || t.teacherType;
            // Missing/empty phone or Oracle column keeps the
            // saved value, like the type above (bundle C17).
            if (!String(t.oracle || '').trim() && old.oracle)
              t.oracle = old.oracle;
            if (!String(t.phone || '').trim() && old.phone)
              t.phone = old.phone;
            t.manual = !!old.manual;
            if (old.classesManual && !replaceManualSections) {
              // Manual sections win over the portal unless Mahmoud
              // explicitly confirmed replacing them above.
              t.classes = asArray(old.classes).map(String);
              t.classesManual = true;
              keptManual.push(t.name);
            }
            t.maxLoad = old.maxLoad != null ? old.maxLoad : t.maxLoad;
            if (old.displayName) t.displayName = old.displayName;
            t.vacancyEligible = old.vacancyEligible;
            if ((old.formalLessons || []).length) t.formalLessons = old.formalLessons;
          } else {
            // Portal rows carry no eligibility flag; default OFF until
            // Mahmoud enables it per teacher in the UI.
            t.vacancyEligible = false;
            if (!t.role) t.role = 'معلم';
          }
          return t;
        });
        // Teachers added manually (not in the portal) survive re-import.
        var importedIds = {}, importedNames = {};
        s.teachers.forEach(function (t) {
          importedIds[t.id] = 1;
          importedNames[coreCall('normalizeTeacherName',
            [t.name]).value || t.name] = 1;
        });
        prevTeachers.forEach(function (oldT) {
          if (oldT && oldT.manual && !importedIds[oldT.id]) {
            s.teachers.push(oldT);
            importedIds[oldT.id] = 1;
          }
        });
        // Bundle A2: teachers absent from the portal survive an
        // auto-merge (and a manual import whose deletion was not
        // confirmed) instead of vanishing silently.
        if (keepDeletions) {
          var keepIds = {};
          deletions.removedTeachers.forEach(function (t) {
            keepIds[String(t.id)] = 1;
          });
          prevTeachers.forEach(function (oldT) {
            if (oldT && keepIds[String(oldT.id)] &&
                !importedIds[oldT.id]) {
              s.teachers.push(oldT);
              importedIds[oldT.id] = 1;
            }
          });
        }
        // Final uniqueness guard: no two teachers may share an id,
        // whatever path produced them.
        var seenIds = {};
        s.teachers.forEach(function (t) {
          if (seenIds[String(t.id)]) {
            var fixed = coreCall('stableTeacherId',
              [t.oracle || '', t.name, seenIds]);
            if (!fixed.missing && !fixed.error && fixed.value)
              t.id = fixed.value;
            else t.id = String(t.id) + '-' +
              Object.keys(seenIds).length;
          }
          seenIds[String(t.id)] = 1;
        });
        if (Object.keys(idMap).length)
          coreCall('remapTeacherIds', [s, idMap]);
        // Portal sections are authoritative again for everyone else:
        // drop any pinned distribution snapshot. The red legacy
        // warning stays until the timetable is regenerated, then
        // disappears for good. سد الشاغر pins stay.
        asArray(s.planDistributionPinKeys).forEach(function (k) {
          if (s.lessonAssignments) delete s.lessonAssignments[k];
        });
        s.planDistributionPinKeys = [];
        s.planDistributionPending = false;
        coreCall('noteLegacySectionsCorrected', [s]);
      }
      // The portal timetable is never adopted, not even when we have
      // none: distributed lessons in it must not move or change a
      // load. Any foreign cells an older import left in this state
      // are dropped here too; a generated timetable stays untouched.
      coreCall('dropForeignImportedCells', [s]);
      // Week identity source: present in the file -> use it.
      // Absent (calendar sheet missing/incomplete) -> keep the
      // saved calendar and warn; clear it only when a manual
      // import explicitly confirmed that deletion (bundle A2).
      if (parsed.schoolCalendar)
        s.schoolCalendar = parsed.schoolCalendar;
      else if (!keepDeletions && opts && opts.deletionsConfirmed &&
          deletions.calendarAtRisk)
        s.schoolCalendar = null;
      if (s.meta) delete s.meta.dummy;
    }, 'portal-import');
    var mappings = asArray(parsed.subjectMappings).filter(function (m) {
      return m && m.input && m.subject && m.input !== m.subject;
    });
    var mappingNote = mappings.length
      ? ' كُيّفت أسماء مواد: ' + mappings.map(function (m) { return m.input + ' ← ' + m.subject; }).join('، ') + '.'
      : '';
    var sug = coreCall('thirdLanguageSuggestion', [App.state]);
    var sugNote = (!sug.missing && !sug.error && sug.value)
      ? ' تنبيه: ' + sug.value.message : '';
    var ignoredCells = parsed.ignoredTimetableCells || 0;
    var ignoredNote = ignoredCells
      ? ' تجاهلت ' + ignoredCells + ' حصة في جدول بيانات المدرسة؛ لا يُفترض أنه صحيح، والنصاب يُحسب من خطة المواد في الخطوة 2 لا من الجدول المستورد.'
      : '';
    var linkedPrevIds = {};
    Object.keys(pre.manualLinks).forEach(function (idx) {
      linkedPrevIds[String(pre.manualLinks[idx])] = 1;
    });
    var newNames = pre.unmatchedImported.filter(function (t) {
      return !pre.manualLinks[teachers.indexOf(t)];
    }).map(function (t) { return t.name; });
    var droppedNames = keepDeletions ? [] : droppedPrev.filter(function (t) {
      return !linkedPrevIds[String(t.id)];
    }).map(function (t) { return t.name; });
    var deletionNote = '';
    if (keepDeletions && deletions.needsConfirm) {
      var keptParts = [];
      if (deletions.removedClasses.length)
        keptParts.push('شعب ' + deletions.removedClasses.map(function (c) {
          return classLabel(c);
        }).join('، '));
      if (deletions.removedTeachers.length)
        keptParts.push('معلمون ' + deletions.removedTeachers.map(
          function (t) { return t.name; }).join('، '));
      if (deletions.calendarAtRisk)
        keptParts.push('التقويم المحفوظ');
      deletionNote = ' ⚠️ لم يُحذف شيء: أُبقيت ' +
        keptParts.join(' و') +
        ' لأنها غير موجودة في ملف البوابة' +
        (calendarSheetMissing ? ' وورقة التقويم غائبة منه' : '') +
        '؛ احذفها يدوياً إن كان ذلك مقصوداً.';
    } else if (calendarSheetMissing && !parsed.schoolCalendar) {
      deletionNote = ' ⚠️ ورقة التقويم غائبة من ملف البوابة؛ ' +
        'بقي التقويم المحفوظ كما هو.';
    }
    var unmatchedNote =
      (newNames.length
        ? ' معلمون جدد بلا مطابقة سابقة: ' + newNames.join('، ') + '.'
        : '') +
      (droppedNames.length
        ? ' ⚠️ سابقون لم يطابقوا وخرجوا من القائمة: ' +
          droppedNames.join('، ') +
          ' — سجلاتهم باقية بمعرّفهم؛ إن كانوا هم أنفسهم بأسماء ' +
          'معدّلة فأعد الاستيراد واربطهم يدوياً من نافذة الربط.'
        : '');
    var noSections = asArray(parsed.teachersWithoutSections);
    var noSectionsNote = noSections.length
      ? ' ⚠️ معلمون بلا شعب في «الصفوف» ولن يُسند إليهم شيء: ' +
        noSections.join('، ') + '.'
      : '';
    var calNote = parsed.schoolCalendar
      ? ' هوية الأسبوع من ملف بيانات المدرسة: العام ' +
        parsed.schoolCalendar.academicYear + '، ' +
        parsed.schoolCalendar.termLabel + '.'
      : '';
    if (opts && opts.quiet) {
      if (deletionNote)
        toast('متصل ببيانات المدرسة.' + deletionNote, 'warn');
      else
        toast('متصل ببيانات المدرسة' +
          (App.meta.portalFileName ? ' (' + App.meta.portalFileName + ')' : '') +
          ' — قراءة فقط، والبيانات مربوطة بالبوابة.');
      renderStatus();
      return true;
    }
    toast('استُوردت بيانات البوابة: ' + classes.length + ' شعبة و' + teachers.length + ' معلماً (بياناتهم وموادهم وشعبهم وريادتهم فقط). إعدادات الجدول الحالية محفوظة.' + calNote + ignoredNote + unmatchedNote +
      (keptManual.length
        ? ' بقيت الشعب اليدوية كما هي لـ: ' + keptManual.join('، ') + '.'
        : ' شعب كل معلم كما هي في البوابة.') + deletionNote +
      noSectionsNote + mappingNote + sugNote);
    return true;
  }


  // Permanent read-only link to بيانات المدرسة, like the other
  // portal programs: on entry, reuse the portal's stored handle
  // (datalink.js) with no prompt. If permission lapsed, the
  // indicator shows غير متصل and one click asks Allow again.
  // Auto-merge never replaces manual sections and never drops an
  // unmatched teacher silently: that case updates only the school
  // calendar and asks for a click to review linking.
  function autoMergePortalData(data) {
    var before = JSON.stringify([App.state.teachers, App.state.classes,
      App.state.schoolCalendar || null]);
    var beforeState = clone(App.state);
    var r = coreCall('parsePortalData', [data]);
    var parsed = (!r.missing && !r.error && r.value) || {};
    var teachers = asArray(parsed.teachers).map(normalizeTeacher);
    var prevList = (App.state && App.state.teachers) || [];
    var batch = teachers.length && prevList.length
      ? coreCall('matchPortalTeachers', [prevList, teachers]).value : null;
    var unmatchedPrev = batch ? asArray(batch.unmatchedPrev)
      .filter(function (t) { return t && !t.manual; }) : [];
    var result;
    if (batch && asArray(batch.unmatchedImported).length && unmatchedPrev.length) {
      App.update(function (st) {
        // Bundle A2: a missing calendar sheet never nulls the
        // saved calendar, even on this calendar-only path.
        if (parsed.schoolCalendar)
          st.schoolCalendar = parsed.schoolCalendar;
      }, 'portal-calendar-auto');
      toast('متصل ببيانات المدرسة، لكن معلمين بلا مطابقة يحتاجون ربطاً يدوياً: اضغط علامة الاتصال لمراجعتهم.' +
        (parsed.schoolCalendar ? ' حُدّث التقويم فقط.'
          : ' ورقة التقويم غائبة/ناقصة فبقي التقويم المحفوظ كما هو.'), 'warn');
      result = true;
    } else {
      var pre = batch && batch.matches ? {
        matches: batch.matches,
        unmatchedImported: batch.unmatchedImported || [],
        unmatchedPrev: batch.unmatchedPrev || [],
        manualLinks: {}, linkAsked: true
      } : null;
      result = mergePortalData(data, false, pre, { quiet: true });
    }
    var after = JSON.stringify([App.state.teachers, App.state.classes,
      App.state.schoolCalendar || null]);
    if (result === true && before === after) {
      App.state = beforeState;
      bumpStateVersion();
      renderStatus();
    }
    return result;
  }
  function autoLinkPortal() {
    if (SELFTEST || (App.state && App.state.meta && App.state.meta.dummy))
      return Promise.resolve(false);
    var RL = raziLink();
    if (!RL || typeof RL.tryAutoLink !== 'function' ||
        typeof window.XLSX === 'undefined') {
      renderStatus(); return Promise.resolve(false);
    }
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (!settled) { settled = true; resolve(v); } }
      function onData(buf, fileName, handle) {
        App.meta.portalLinked = true;
        App.meta.portalNeedsGesture = false;
        App.meta.portalFileName = fileName || 'بيانات المدرسة.xlsx';
        try { done(autoMergePortalData(readPortalWorkbook(buf, fileName, handle))); }
        catch (e) { renderStatus(); done(false); }
      }
      Promise.resolve(RL.tryAutoLink(onData)).then(function (status) {
        if (settled) return;
        if (status === 'linked') return;
        App.meta.portalLinked = false;
        App.meta.portalNeedsGesture = status !== 'unsupported';
        renderStatus();
        done(false);
      }).catch(function () {
        App.meta.portalLinked = false;
        App.meta.portalNeedsGesture = true;
        renderStatus();
        done(false);
      });
    });
  }
  function clickPortalIndicator() {
    if (App.meta.portalLinked) {
      return modal({
        title: '🔗 متصل — ' + (App.meta.portalFileName || 'بيانات المدرسة'),
        bodyHTML: '<p>ربط دائم قراءة فقط بملف بيانات المدرسة المرتبط ' +
          'بالبوابة؛ تُقرأ البيانات تلقائياً عند الدخول. الشعب ' +
          'المعدّلة يدوياً لا تُستبدل دون سؤالك.</p>',
        actions: [
          { label: '⬇️ تحديث من بيانات المدرسة الآن', kind: 'primary', value: 'refresh' },
          { label: 'إغلاق', value: null }
        ]
      }).then(function (choice) {
        return choice === 'refresh' ? importFromPortal(true) : false;
      });
    }
    return importFromPortal(true);
  }

  function importFromPortal(manual) {
    if (!xlsxReady()) return Promise.resolve(false);
    var RL = raziLink();
    if (!RL) {
      toast('ملف ربط البوابة (datalink.js) غير متاح بجانب هذه الصفحة. ضع الصفحات داخل مجلد البوابة، أو استخدم البيانات الوهمية للتجربة.', 'warn');
      return Promise.resolve(false);
    }
    // Portal datalink.js API (verified): tryAutoLink(onData) -> Promise<'linked'|'needs-gesture'|'none'|'unsupported'>,
    // linkFile(onData,onError), reconnect(onData,onError); onData(arrayBuffer, fileName, handle).
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (!settled) { settled = true; resolve(v); } }
      function onData(buf, fileName, handle) {
        App.meta.portalLinked = true;
        App.meta.portalNeedsGesture = false;
        App.meta.portalFileName = fileName || 'بيانات المدرسة.xlsx';
        renderStatus();
        try { done(mergePortalData(readPortalWorkbook(buf, fileName, handle))); }
        catch (e) { toast('فشل الاستيراد من البوابة: ' + (e && e.message), 'err'); done(false); }
      }
      function askLink() {
        confirmDialog('ربط ملف البوابة',
          '<p>لم يُعثر على ربط سابق صالح لملف <b>بيانات المدرسة.xlsx</b>. اختر الملف من المجلد المُزامَن لربطه واستيراد الشعب والمعلمين.</p>',
          'اختيار الملف').then(function (ok) {
            if (!ok) return done(false);
            RL.linkFile(onData, function (e) {
              if (e && e.name === 'AbortError') return done(false);
              toast('تعذّر ربط ملف البوابة: ' + (e && e.message), 'err'); done(false);
            });
          });
      }
      if (manual) {
        // Prefer reconnecting the stored handle (permission prompt only); fall back to picker.
        if (typeof RL.reconnect === 'function') {
          RL.reconnect(onData, function () { RL.linkFile(onData, function (e) {
            if (e && e.name === 'AbortError') return done(false);
            toast('تعذّر ربط ملف البوابة: ' + (e && e.message), 'err'); done(false);
          }); });
        } else RL.linkFile(onData, function () { done(false); });
        return;
      }
      Promise.resolve(RL.tryAutoLink(onData)).then(function (status) {
        if (settled) return;
        if (status === 'linked') return; // onData settles
        if (status === 'unsupported') {
          toast('المتصفح لا يدعم ربط الملفات (File System Access). استخدم Chrome/Edge، أو البيانات الوهمية للتجربة.', 'warn');
          return done(false);
        }
        askLink(); // 'needs-gesture' | 'none'
      }).catch(function () { if (!settled) askLink(); });
    });
  }

  // Preview data for export-to-portal: per-teacher day columns, old vs new.
  function portalExportPreview() {
    var r = coreCall('portalDayColumns', [App.state]);
    var cols = (!r.missing && !r.error && r.value) || null;
    var byId = {};
    if (Array.isArray(cols)) cols.forEach(function (row) {
      if (isObj(row)) byId[String(row.teacherId != null ? row.teacherId : (row.id != null ? row.id : row.name))] = row;
    });
    else if (isObj(cols)) Object.keys(cols).forEach(function (k) { byId[k] = cols[k]; });
    function newCol(teacher, dayId, dayNameAr) {
      var row = byId[teacher.id] || byId[teacher.name] || byId[teacher.oracle];
      if (!row) return null;
      var v = row[dayId] != null ? row[dayId] : (row[DAY_DEFS[dayId].id] != null ? row[DAY_DEFS[dayId].id] : row[dayNameAr]);
      if (Array.isArray(v)) return v.join('-');
      return v == null ? null : String(v);
    }
    var oldRows = App.portal.teacherRows || [];
    // Exact subject string the export will write (core canonicalises it),
    // so the preview shows that change too instead of writing it silently.
    var updR = coreCall('applyToTeacherRows', [clone(oldRows), App.state]);
    var updRows = (!updR.missing && !updR.error && Array.isArray(updR.value)) ? updR.value : [];
    var exportWarnings = (updRows && updRows.warnings) || [];
    // Oracle-first row lookup (bundle A6): a shared name must not
    // read the other teacher's row; ambiguous name = no row.
    function rowForTeacher(rows, t) {
      var ora = String(t.oracle || '').trim();
      if (ora) {
        var byOra = rows.filter(function (row) {
          return String(row['رقم الاوراكل'] || '').trim() === ora;
        });
        if (byOra.length) return byOra[0];
      }
      var byName = rows.filter(function (row) {
        if (String(row['اسم المعلم'] || '').trim() !== t.name) return false;
        var rowOra = String(row['رقم الاوراكل'] || '').trim();
        return !ora || !rowOra || rowOra === ora;
      });
      return byName.length === 1 ? byName[0] : {};
    }
    var previewRows = App.state.teachers.map(function (t) {
      var old = rowForTeacher(oldRows, t);
      var dayCells = DAY_DEFS.map(function (d) {
        return { day: d.name, old: String(old[d.name] == null ? '' : old[d.name]), next: newCol(t, DAY_DEFS.indexOf(d), d.name) };
      });
      var typeLabel = (TEACHER_TYPES.filter(function (x) {
        return x.value === teacherTypeOf(t); })[0] || {}).label || '';
      var upd = rowForTeacher(updRows, t);
      return { teacher: t,
        oldSubject: String(old['مادة التدريس'] == null ? '' : old['مادة التدريس']),
        newSubject: String(upd['مادة التدريس'] == null ? (old['مادة التدريس'] || '') : upd['مادة التدريس']),
        oldClasses: String(old['الصفوف'] == null ? '' : old['الصفوف']),
        newClasses: (t.classes || []).join('-'),
        oldType: String(old['نوع المعلم'] == null ? '' : old['نوع المعلم']),
        newType: typeLabel,
        oldHomeroom: String(old['رائد الصف'] == null ? '' : old['رائد الصف']),
        newHomeroom: String(t.homeroom || ''), days: dayCells };
    });
    previewRows.warnings = exportWarnings;
    return previewRows;
  }

  function exportToPortal() {
    if (!xlsxReady()) return Promise.resolve(false);
    if (!App.portal.workbook) {
      return confirmDialog('تصدير إلى البوابة',
        '<p>لم يُستورد ملف البوابة في هذه الجلسة بعد. استورد أولاً حتى تُكتب أعمدة الأيام في الملف نفسه مع الحفاظ على بقية الأوراق والصفوف.</p>',
        'استيراد الآن').then(function (ok) {
          return ok ? importFromPortal(false).then(function (done) { return done ? exportToPortal() : false; }) : false;
        });
    }
    var preview = portalExportPreview();
    var changed = preview.filter(function (p) {
      return p.days.some(function (d) { return d.next != null && d.next !== d.old; }) ||
        p.newClasses !== p.oldClasses || p.newType !== p.oldType ||
        p.newSubject !== p.oldSubject ||
        p.newHomeroom !== p.oldHomeroom;
    });
    var body = '<p>ستُكتب أعمدة الأيام (الاثنين–الجمعة) وتعديلات المعلمين (مادة التدريس، الصفوف، نوع المعلم، رائد الصف) في ورقة «' + esc(TEACHER_SHEET) +
      '»؛ بقية الأوراق والصفوف والأعمدة تبقى كما هي. راجع الفروق ثم اعتمد:</p>' +
      ((preview.warnings && preview.warnings.length)
        ? '<div class="alert warn">⚠️ ' +
          preview.warnings.map(esc).join('<br>') + '</div>'
        : '') +
      (changed.length
        ? '<div class="table-wrap"><table><thead><tr><th class="start">المعلم</th><th>مادة التدريس</th><th>الصفوف</th><th>نوع المعلم</th><th>رائد الصف</th>' +
          DAY_COLUMNS.map(function (d) { return '<th>' + d + '</th>'; }).join('') + '</tr></thead><tbody>' +
          changed.map(function (p) {
            return '<tr><td class="start">' + esc(p.teacher.name) + '</td><td>' +
              (p.newSubject !== p.oldSubject
                ? '<span class="diff-old">' + esc(p.oldSubject || '—') + '</span> ← <span class="diff-new">' + esc(p.newSubject || '—') + '</span>'
                : esc(p.newSubject || '—')) + '</td><td>' +
              (p.newClasses !== p.oldClasses
                ? '<span class="diff-old">' + esc(p.oldClasses || '—') + '</span> ← <span class="diff-new">' + esc(p.newClasses || '—') + '</span>'
                : esc(p.newClasses || '—')) + '</td><td>' +
              (p.newType !== p.oldType
                ? '<span class="diff-old">' + esc(p.oldType || '—') + '</span> ← <span class="diff-new">' + esc(p.newType || '—') + '</span>'
                : esc(p.newType || '—')) + '</td><td>' +
              (p.newHomeroom !== p.oldHomeroom
                ? '<span class="diff-old">' + esc(p.oldHomeroom || '—') + '</span> ← <span class="diff-new">' + esc(p.newHomeroom || '—') + '</span>'
                : esc(p.newHomeroom || '—')) + '</td>' +
              p.days.map(function (d) {
                return '<td>' + (d.next != null && d.next !== d.old
                  ? '<span class="diff-old">' + esc(d.old || '0') + '</span> ← <span class="diff-new">' + esc(d.next || '0') + '</span>'
                  : esc(d.old || '0')) + '</td>';
              }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>'
        : '<div class="alert info">لا فروق بين الجدول الحالي وتعديلات المعلمين وملف البوابة المستورد.</div>');
    return modal({
      title: 'معاينة التصدير إلى البوابة', bodyHTML: body, wide: true,
      actions: [
        { label: 'اعتماد وكتابة في ملف البوابة', kind: 'primary', value: 'write' },
        { label: 'تنزيل نسخة Excel محدّثة بدلاً من ذلك', value: 'download' },
        { label: 'إلغاء', value: null }
      ]
    }).then(function (choice) {
      if (!choice) return false;
      return writePortalWorkbook(choice === 'download');
    });
  }

  function writePortalWorkbook(forceDownload) {
    try {
      var wb = App.portal.workbook;
      // Clone: ensureColumn splices headers; mutating App.portal.headers
      // in place while the aoa snapshot stays old (download path) would
      // shift every column index on a second export in this session and
      // write type/classes over phone/day columns.
      var headers = clone(App.portal.headers) || [];
      var aoa = clone(App.portal.aoa);
      // Core computes updated teacher rows; we apply them cell-by-cell
      // onto the original sheet grid to preserve everything else.
      var r = coreCall('applyToTeacherRows', [clone(App.portal.teacherRows), App.state]);
      var updatedRows = (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : null;
      var preview = portalExportPreview();
      // Teacher-edit columns must exist in بيانات المدرسة itself: insert
      // any missing header (نوع المعلم after مادة التدريس, رائد الصف after
      // اسم المعلم, الصفوف before the day columns) into the sheet grid.
      function ensureColumn(name, afterName) {
        if (headers.indexOf(name) >= 0) return;
        var at = afterName ? headers.indexOf(afterName) : -1;
        var pos = at >= 0 ? at + 1 : headers.length;
        headers.splice(pos, 0, name);
        aoa.forEach(function (row, ri) {
          while (row.length < pos) row.push('');
          row.splice(pos, 0, ri === 0 ? name : '');
        });
      }
      ensureColumn('رائد الصف', 'اسم المعلم');
      ensureColumn('مادة التدريس', 'اسم المعلم');
      ensureColumn('نوع المعلم', 'مادة التدريس');
      if (headers.indexOf('الصفوف') < 0) {
        var firstDay = DAY_COLUMNS.map(function (d) { return headers.indexOf(d); })
          .filter(function (i) { return i >= 0; })[0];
        if (firstDay != null && firstDay > 0) ensureColumn('الصفوف', headers[firstDay - 1]);
        else ensureColumn('الصفوف', null);
      }
      var nameIdx = headers.indexOf('اسم المعلم');
      var oracleIdx = headers.indexOf('رقم الاوراكل');
      var classesIdx = headers.indexOf('الصفوف');
      var typeIdx = headers.indexOf('نوع المعلم');
      var homeroomIdx = headers.indexOf('رائد الصف');
      var subjectIdx = headers.indexOf('مادة التدريس');
      var dayIdx = DAY_COLUMNS.map(function (d) { return headers.indexOf(d); });
      for (var i = 1; i < aoa.length; i++) {
        var rowName = nameIdx >= 0 ? String(aoa[i][nameIdx] || '').trim() : '';
        var rowOracle = oracleIdx >= 0 ? String(aoa[i][oracleIdx] || '').trim() : '';
        // Oracle-first, unique-name only (bundle A6): same-name
        // rows must never receive each other's export values.
        function uniqueRow(list, nameOf, oracleOf) {
          if (rowOracle) {
            var byOra = list.filter(function (x) {
              return String(oracleOf(x) || '').trim() === rowOracle;
            });
            if (byOra.length) return byOra[0];
          }
          var sameName = list.filter(function (x) {
            return String(nameOf(x) || '').trim() === rowName;
          });
          if (rowOracle && sameName.length > 1) return null;
          var byName = sameName.filter(function (x) {
            var o = String(oracleOf(x) || '').trim();
            return !rowOracle || !o || o === rowOracle;
          });
          return byName.length === 1 ? byName[0] : null;
        }
        var upd = updatedRows && uniqueRow(updatedRows,
          function (u) { return u['اسم المعلم']; },
          function (u) { return u['رقم الاوراكل']; });
        var prev = uniqueRow(preview,
          function (pr) { return pr.teacher.name; },
          function (pr) { return pr.teacher.oracle; });
        if (!upd && !prev) continue;
        DAY_COLUMNS.forEach(function (d, di) {
          if (dayIdx[di] < 0) return;
          var v = upd && upd[d] != null ? upd[d] : (prev ? prev.days[di].next : null);
          if (v != null) aoa[i][dayIdx[di]] = Array.isArray(v) ? v.join('-') : v;
        });
        if (classesIdx >= 0) {
          var cv = upd && upd['الصفوف'] != null ? upd['الصفوف'] : (prev ? prev.newClasses : null);
          if (cv != null) aoa[i][classesIdx] = Array.isArray(cv) ? cv.join('-') : cv;
        }
        if (typeIdx >= 0) {
          var tv = upd && upd['نوع المعلم'] != null ? upd['نوع المعلم'] : (prev ? prev.newType : null);
          if (tv != null) aoa[i][typeIdx] = tv;
        }
        if (homeroomIdx >= 0) {
          var hv = upd && upd['رائد الصف'] != null ? upd['رائد الصف'] : (prev ? prev.newHomeroom : null);
          if (hv != null) aoa[i][homeroomIdx] = hv;
        }
        // Bundle A6: the subject change the preview showed is
        // actually written now.
        if (subjectIdx >= 0) {
          var sv = upd && upd['مادة التدريس'] != null ? upd['مادة التدريس'] : (prev ? prev.newSubject : null);
          if (sv != null) aoa[i][subjectIdx] = sv;
        }
      }
      if (updatedRows && updatedRows.warnings &&
          updatedRows.warnings.length)
        toast('⚠️ ' + updatedRows.warnings.join(' '), 'warn');
      wb.Sheets[App.portal.sheetName] = window.XLSX.utils.aoa_to_sheet(aoa);
      var out = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      var blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      var RL = raziLink();
      if (!forceDownload && RL && typeof RL.writeToLinkedFile === 'function' && App.portal.handle) {
        // Portal API: writeToLinkedFile(handle, arrayBuffer)
        var outBuf = out instanceof ArrayBuffer ? out : new Uint8Array(out).buffer;
        return Promise.resolve(RL.writeToLinkedFile(App.portal.handle, outBuf)).then(function () {
          App.portal.headers = headers;
          App.portal.aoa = aoa;
          App.portal.teacherRows = window.XLSX.utils.sheet_to_json(wb.Sheets[App.portal.sheetName], { defval: '' });
          toast('كُتب الجدول المعتمد في ملف البوابة المرتبط مع تعديلات المعلمين (الصفوف، نوع المعلم، رائد الصف). مزامنة المجلد تتم خارج البرنامج.');
          return true;
        }).catch(function (e) {
          toast('تعذّرت الكتابة إلى ملف البوابة المرتبط: ' + (e && e.message) + '. سأُنزّل نسخة محدّثة بدلاً من ذلك.', 'warn');
          downloadBlob(blob, 'بيانات المدرسة.xlsx');
          return true;
        });
      }
      downloadBlob(blob, 'بيانات المدرسة.xlsx');
      toast('تم تنزيل نسخة محدّثة من ملف بيانات المدرسة. استبدل بها الملف في المجلد المُزامَن يدوياً؛ لم تُكتب البوابة مباشرة.');
      return Promise.resolve(true);
    } catch (e) {
      toast('فشل التصدير إلى البوابة: ' + e.message, 'err');
      return Promise.resolve(false);
    }
  }

  /* ---------------- Excel export (TT sheets) ---------------- */
  function normalizeSheets(raw) {
    var out = [];
    function push(name, rows, meta) {
      if (!Array.isArray(rows)) return;
      out.push({
        name: String(name || 'ورقة').slice(0, 31),
        merges: (meta && meta.merges) || [], colWidths: (meta && meta.colWidths) || null,
        freeze: (meta && meta.freeze) || null, fit: (meta && meta.fit) || null,
        rows: rows.map(function (r) {
          if (Array.isArray(r)) return r;
          if (isObj(r)) return Object.keys(r).map(function (k) { return r[k]; });
          return [r];
        })
      });
    }
    if (Array.isArray(raw)) raw.forEach(function (s, i) {
      if (isObj(s)) push(s.name || s.title || ('ورقة ' + (i + 1)), s.rows || s.data || s.aoa);
    });
    else if (isObj(raw)) Object.keys(raw).forEach(function (k) {
      var v = raw[k];
      if (isObj(v) && Array.isArray(v.rows)) push(k, v.rows, v); else push(k, v);
    });
    return out.filter(function (s) { return s.rows.length; });
  }
  function exportSheetsToExcel(sheets, fileName) {
    if (!xlsxReady()) return false;
    var list = normalizeSheets(sheets);
    if (!list.length) { toast('لا بيانات لتصديرها إلى Excel بعد.', 'warn'); return false; }
    var wb = window.XLSX.utils.book_new();
    list.forEach(function (s) {
      var ws = window.XLSX.utils.aoa_to_sheet(s.rows);
      ws['!views'] = [{ RTL: true }];
      if (s.merges && s.merges.length) ws['!merges'] = s.merges;
      if (s.colWidths) ws['!cols'] = s.colWidths.map(function (w) { return { wch: w }; });
      if (s.freeze) ws['!freeze'] = s.freeze;
      if (s.fit) {
        ws.sheetProperties = ws.sheetProperties || {};
        ws.sheetProperties.pageSetUpPr = { fitToPage: true };
        ws.pageSetup = { orientation: s.fit.orientation || 'landscape',
          paperSize: s.fit.paper === 'A3' ? 8 : 9, fitToWidth: 1, fitToHeight: 1 };
      }
      window.XLSX.utils.book_append_sheet(wb, ws, s.name);
    });
    window.XLSX.writeFile(wb, fileName);
    toast('تم تصدير ' + fileName + ' إلى Excel.');
    return true;
  }
  // Pre-print/Excel gate (bundle C15), like the portal export:
  // conflicts/incompleteness named, explicit confirm to proceed.
  function printExportGateOk(actionLabel) {
    var g = coreCall('printExportGate', [App.state]);
    var gate = (!g.missing && !g.error && g.value) ? g.value : null;
    if (!gate || !gate.needsConfirm) return Promise.resolve(true);
    if (gate.empty) {
      toast('لا جدول مولّد بعد؛ ولّد الجدول أولاً.', 'warn');
      return Promise.resolve(false);
    }
    return confirmDialog('⚠️ تنبيه قبل ' + actionLabel,
      '<div class="alert warn">' + esc(gate.message) +
      '. هل تتابع رغم ذلك؟</div>',
      'متابعة رغم ذلك');
  }
  function exportTimetableExcel(confirmed) {
    if (!confirmed)
      return printExportGateOk('التصدير إلى Excel').then(function (ok) {
        return ok ? exportTimetableExcel(true) : false;
      });
    var r = coreCall('exportSheets', [App.state]);
    if (r.missing || r.error || !r.value) {
      toast('تعذّر تجهيز أوراق Excel من وحدة الجدول الأساسية' + (r.error ? ': ' + r.error.message : '') + '.', 'err');
      return false;
    }
    return exportSheetsToExcel(r.value, 'جدول-مدرسة-الرازي.xlsx');
  }
  function exportReserveExcel(range, fileName) {
    var r = coreCall('reserveSheets', [App.state, range]);
    if (r.missing || r.error || !r.value) {
      toast('تعذّر تجهيز أوراق الاحتياط من وحدة الجدول الأساسية' + (r.error ? ': ' + r.error.message : '') + '.', 'err');
      return false;
    }
    return exportSheetsToExcel(r.value, fileName || 'احتياط-مدرسة-الرازي.xlsx');
  }

  /* ---------------- print + fullscreen ---------------- */
  function printPage(size, panelEl) {
    var style = $('#printPageSize');
    if (!style) { style = document.createElement('style'); style.id = 'printPageSize'; document.head.appendChild(style); }
    style.textContent = '@page{size:' + (size === 'A3' ? 'A3' : 'A4') + ' landscape;margin:10mm}';
    $all('.tab-panel').forEach(function (p) { p.classList.remove('print-active'); });
    var target = panelEl || $('.tab-panel.active');
    if (target) {
      target.classList.add('print-active');
      var host = target.closest ? target.closest('.tab-panel') : null;
      if (host && host !== target) host.classList.add('print-active');
    }
    setTimeout(function () { window.print(); }, 60);
  }
  function toggleFullscreen(el) {
    var target = el || document.documentElement;
    if (document.fullscreenElement) document.exitFullscreen();
    else if (target.requestFullscreen) target.requestFullscreen().catch(function () { toast('تعذّر تفعيل ملء الشاشة.', 'warn'); });
  }

  /* ---------------- designed print (طباعة مصممة) ----------------
   * Standalone print document (own window + CSS), not a web-page print:
   * school timetable A3/A4 landscape, or one A4-landscape page per
   * section, or one per teacher. Header: logo, school, activation date. */
  function printCellLookup(cells, matchFn) {
    var map = {};
    // First cell wins, as in Excel/core (bundle C15).
    cells.forEach(function (c) {
      if (matchFn(c) && !map[c.day + ':' + c.period])
        map[c.day + ':' + c.period] = c;
    });
    return map;
  }
  function designedPrintHTML(kind, size, activationDate, headerOpts) {
    var s = App.state, periods = periodsArray(s);
    var cells = normalizeCells(s.timetable && s.timetable.cells);
    var dateLabel = activationDate || todayISO();
    // Mahmoud 2026-12-26: the activation date can be hidden, edited,
    // and carry an optional extra note beside it in the print header.
    var showDate = !headerOpts || headerOpts.showDate !== false;
    var headerNote = String((headerOpts && headerOpts.note) || '').trim();
    // Saved-timetable naming (Mahmoud 2026-12-27): name, optional
    // comment and the print label activation-date + number from
    // 01, from the step-6 save; headerOpts may override.
    var savedTt = s.timetable || {};
    var printName = String((headerOpts && headerOpts.name) ||
      savedTt.name || '').trim();
    var printRef = String((headerOpts && headerOpts.printRef) ||
      (savedTt.activationDate === dateLabel ? savedTt.printRef : '') ||
      '').trim();
    if (!printRef && showDate) {
      var pr = coreCall('printRefLabel', [dateLabel, 1]);
      printRef = (!pr.missing && !pr.error && pr.value) || '';
    }
    function head(title, subtitle) {
      var dateBox = (showDate || headerNote || printName)
        ? '<div class="p-date">' +
          (printName ? '<b>' + esc(printName) + '</b><br>' : '') +
          (showDate ? 'تاريخ التفعيل: <b>' + esc(dateLabel) + '</b>' +
            (printRef ? '<br>رقم الطباعة: <b>' + esc(printRef) + '</b>' : '')
            : '') +
          (headerNote ? '<div class="p-note">' + esc(headerNote) + '</div>' : '') +
          '</div>'
        : '';
      return '<div class="p-head"><img src="./school_logo.png" alt="" onerror="this.style.display=\'none\'">' +
        '<div class="p-titles"><div class="p-school">مدرسة الرازي</div>' +
        '<div class="p-title">' + esc(title) + '</div>' +
        (subtitle ? '<div class="p-sub">' + esc(subtitle) + '</div>' : '') + '</div>' +
        dateBox + '</div>';
    }
    function weekTable(map, cellText, freeMap, dutyRows, opts) {
      opts = opts || {};
      var maxP = Math.max.apply(null, periods);
      var headStyle = opts.headColor ? ' style="background:' + opts.headColor.strong +
        ';color:#fff"' : '';
      var h = '<table><thead><tr><th class="day"' + headStyle + '>اليوم</th>' +
        Array.from({ length: maxP }, function (_, i) {
          return '<th' + headStyle + '>' + (i + 1) + '</th>';
        }).join('') +
        '</tr></thead><tbody>';
      DAY_DEFS.forEach(function (d, di) {
        h += '<tr><th class="day">' + esc(d.name) + '</th>';
        var dayCells = [];
        for (var p = 1; p <= maxP; p++) {
          if (p > periods[di]) { dayCells.push({ empty: true, off: true }); continue; }
          var cell = map[di + ':' + p];
          var free = freeMap ? freeMap[di + ':' + p] : (cell ? freeInfoAt(cell.teacherId, di, p, cell.subject) : null);
          dayCells.push({ empty: !cell, cell: cell, free: free, period: p, day: di });
        }
        mergeFreeRuns(dayCells).forEach(function (run) {
          var c = dayCells[run.start];
          var de = (run.start + run.span - 1) === maxP - 1 ? ' day-end' : '';
          if (run.free && run.free.label) {
            h += '<td class="free-cell' + de + '" colspan="' + run.span + '"' + freeCellStyle(run.free) +
              '><b class="free-label">' + esc(run.free.label) + '</b></td>';
            return;
          }
          if (c.off) { h += '<td class="off' + de + '">—</td>'; return; }
          var gc = c.cell && !c.free && !opts.neutralCells ? gradeColor(c.cell.classId) : null;
          h += '<td class="' + de.trim() + '"' + (c.free ? freeCellStyle(c.free) :
            (opts.neutralCells ? ' style="background:#ffffff"' :
              (gc ? ' style="background:' + gc.bg + ';border-top:3px solid ' + gc.strong + '"' : ''))) + '>' +
            (c.cell ? cellText(c.cell) + (c.free ? '<span class="free-tag">' + esc(c.free.label) + '</span>' : '') : '') + '</td>';
        });
        h += '</tr>';
        if (dutyRows) {
          var todays = dutyRows.filter(function (x) { return x.day === di; });
          if (todays.length) h += '<tr class="duty-row"><th class="day">مناوبة</th><td colspan="' + maxP + '">' +
            todays.map(function (x) {
              return '📌 ' + esc(x.periodName) + ' — ' + esc(x.placeName) +
                (x.time ? ' (' + esc(x.time) + ')' : '');
            }).join(' &nbsp;•&nbsp; ') + '</td></tr>';
        }
      });
      return h + '</tbody></table>';
    }
    var pages = [];
    if (kind === 'school') {
      var rows = teacherRowsData();
      var head1 = '<tr><th class="start" rowspan="2">المعلم</th><th rowspan="2">النصاب</th>' + DAY_DEFS.map(function (d, di) {
        return '<th colspan="' + periods[di] + '" class="day-end">' + esc(d.name) + '</th>';
      }).join('') + '</tr>';
      var head2 = '<tr>' + DAY_DEFS.map(function (d, di) {
        var o = ''; for (var p = 1; p <= periods[di]; p++)
          o += '<th' + (p === periods[di] ? ' class="day-end"' : '') + '>' + p + '</th>';
        return o;
      }).join('') + '</tr>';
      var prevG = null;
      var body = rows.map(function (r) {
        var g = subjectAbbreviation(r.dept || (r.subjects || [])[0] || '');
        var gs = g !== prevG; prevG = g;
        var load = r.load || {};
        var tds = mergeFreeRuns(r.cells).map(function (run) {
          var c = r.cells[run.start];
          var last = r.cells[run.start + run.span - 1];
          var de = last.period === periods[last.day] ? ' day-end' : '';
          if (run.free && run.free.label) return '<td class="free-cell' + de + '" colspan="' + run.span + '"' +
            freeCellStyle(run.free) + ' title="تفريغ: ' + esc(run.free.label) + '">' +
            esc(run.free.label) + '</td>';
          if (c.empty) return '<td class="off' + de + '">—</td>';
          var gc = c.free ? null : gradeColor(c.classId);
          return '<td class="' + de.trim() + '"' + (c.free ? freeCellStyle(c.free) :
            (gc ? ' style="background:' + gc.bg + '"' : '')) + '>' +
            esc(c.label) + (c.free ? '<span class="free-tag">' + esc(c.free.short) + '</span>' : '') + '</td>';
        }).join('');
        return '<tr' + (gs ? ' class="group-start"' : '') +
          '><th class="start" title="' + esc(r.name) + '">' + esc(displayTeacherName(r)) + ' ' +
          '<span class="meta">' + esc(subjectAbbreviations(r.subjects || []).join('، ')) +
          '</span></th><td class="load-col"><b>' + num(load.total) +
          '</b></td>' + tds + '</tr>';
      }).join('');
      // Group teachers share the SAME page (Mahmoud 2026-12-22): their
      // rows follow the basic teachers, compressed to fit one page.
      var groupRows = groupTeacherRowsHTML();
      var totalRows = rows.length + groupRows.count + (groupRows.count ? 1 : 0);
      pages.push('<section class="page school-page">' + head('الجدول المدرسي الأسبوعي', 'صف لكل معلم — الخلية هي الشعبة') +
        '<table class="school" style="font-size:' + printFitFontPx(totalRows + 2, size === 'A3' ? 'A3' : 'A4') + 'px">' +
        '<colgroup><col class="p-teacher-col"><col class="p-load-col"></colgroup><thead>' + head1 + head2 + '</thead><tbody>' + body +
        groupRows.html + '</tbody></table>' +
        legendHTML() + '</section>');
    } else if (kind === 'classes') {
      s.classes.forEach(function (cid) {
        var map = printCellLookup(cells, function (c) { return String(c.classId) === String(cid) && !c.formal; });
        var gc = gradeColor(cid);
        pages.push('<section class="page">' +
          head('جدول شعبة ' + classLabel(cid), gc ? 'الصف ' + gc.grade : '') +
          weekTable(map, function (cell) {
            return '<b>' + esc(subjectAbbreviation(cell.subject)) + '</b><span>' +
              esc(displayTeacherName(cell.teacherId)) + '</span>';
          }, null, null, { neutralCells: true, headColor: gc }) +
          legendHTML(true) + '</section>');
      });
    } else { // teachers
      var loads = teacherLoads(s);
      sortTeachersForDisplay(s.teachers.filter(function (t) { return !App.isGroupTeacher(t); })).forEach(function (t) {
        var map = printCellLookup(cells, function (c) { return String(c.teacherId) === String(t.id) && !c.formal; });
        var load = loads[t.id] || {};
        pages.push('<section class="page">' +
          head('جدول المعلم: ' + displayTeacherName(t),
            subjectAbbreviations(t.subjects || []).join('، ') + ' • النصاب ' + num(load.total) +
            ((num(load.vacancy) + num(load.redistributedIn)) ? ' (منه سد شاغر ' + (num(load.vacancy) + num(load.redistributedIn)) + ')' : '')) +
          weekTable(map, function (cell) {
            return '<b>' + esc(classLabel(cell.classId)) + '</b><span>' +
              esc(subjectAbbreviation(cell.subject)) + '</span>';
          }, freeCellsForTeacher(t.id),
            kind === 'teachersDuties' ? teacherDuties(t.id) : null) + legendHTML() + '</section>');
      });
    }
    function groupTeacherRowsHTML() {
      var groups = [];
      var r = coreCall('groupTeachersView', [s]);
      if (!r.missing && !r.error && Array.isArray(r.value)) groups = r.value;
      if (!groups.length) return { html: '', count: 0 };
      var html = '<tr class="group-sep"><th class="start" colspan="' +
        (2 + periods.reduce(function (a, b) { return a + b; }, 0)) +
        '">معلمو المجموعة</th></tr>' + groups.map(function (g) {
        var bySlot = {};
        g.lessons.forEach(function (l) {
          var k = l.day + ':' + l.period;
          (bySlot[k] = bySlot[k] || []).push(l);
        });
        var tds = '';
        DAY_DEFS.forEach(function (d, di) {
          for (var pp = 1; pp <= periods[di]; pp++) {
            var ls = bySlot[di + ':' + pp] || [];
            var gc = ls.length ? gradeColor(ls[0].classId) : null;
            tds += '<td' + (pp === periods[di] ? ' class="day-end"' : '') +
              (gc ? ' style="background:' + gc.bg + '"' : ' class="off' +
                (pp === periods[di] ? ' day-end' : '') + '"') + '>' +
              (ls.length ? ls.map(function (l) { return esc(l.classLabel); }).join('، ') : '—') + '</td>';
          }
        });
        return '<tr><th class="start">' + esc(displayTeacherName(g)) + ' ' +
          '<span class="meta">' + esc(g.typeLabel) + ' • معلم مجموعة</span></th>' +
          '<td class="load-col"><b>' + g.lessons.length + '</b></td>' + tds + '</tr>';
      }).join('');
      return { html: html, count: groups.length };
    }
    function groupPages() {
      var groups = [];
      var r = coreCall('groupTeachersView', [s]);
      if (!r.missing && !r.error && Array.isArray(r.value)) groups = r.value;
      if (!groups.length) return [];
      var rows = groupTeacherRowsHTML();
      var head1 = '<tr><th class="start" rowspan="2">معلم المجموعة</th><th rowspan="2">الحصص</th>' +
        DAY_DEFS.map(function (d, di) {
          return '<th colspan="' + periods[di] + '" class="day-end">' + esc(d.name) + '</th>';
        }).join('') + '</tr>';
      var head2 = '<tr>' + DAY_DEFS.map(function (d, di) {
        var o = ''; for (var pp = 1; pp <= periods[di]; pp++)
          o += '<th' + (pp === periods[di] ? ' class="day-end"' : '') + '>' + pp + '</th>';
        return o;
      }).join('') + '</tr>';
      return ['<section class="page">' +
        head('جدول معلمي المجموعة الأسبوعي', 'حصص مجموعات يدوية مستقلة — خارج حصص الصفوف الـ36') +
        '<table class="school"><thead>' + head1 + head2 + '</thead><tbody>' + rows.html +
        '</tbody></table>' + legendHTML() + '</section>'];
    }
    function legendHTML(freeOnly) {
      var freeItems = freeLegendItems();
      return '<div class="legend">' + (freeOnly ? '' : [5, 6, 7, 8].map(function (g) {
        var c = gradeColor(g);
        return '<span><i style="background:' + c.bg + ';border:2px solid ' + c.strong + '"></i>الصف ' + g + ' (' + c.name + ')</span>';
      }).join('')) + (freeItems.length ? '<b>مفتاح التفريغ:</b>' + freeItems.map(function (i) {
        return '<span><i style="background:' + i.bg + ';border:2px solid ' + i.strong + '"></i>تفريغ: ' + esc(i.label) + '</span>';
      }).join('') : '') + '</div>';
    }
    if (kind === 'group') pages = groupPages();
    else if (kind !== 'classes' && kind !== 'school') pages = pages.concat(groupPages());
    var pageSize = (kind === 'school' && size === 'A3') ? 'A3' : 'A4';
    return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
      '<title>طباعة الجدول — مدرسة الرازي</title><style>' +
      '@page{size:' + pageSize + ' landscape;margin:8mm}' +
      '*{box-sizing:border-box}body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;margin:0;color:#1f2937}' +
      '.page{page-break-after:always;padding:0;height:' + (pageSize === 'A3' ? '281mm' : '190mm') + ';display:flex;flex-direction:column;overflow:hidden}.page:last-child{page-break-after:auto}' +
      'html,body{height:100%}.page table{flex:1;height:100%;table-layout:fixed}' +
      '.load-col{font-weight:800;background:#e6f4f1}.p-teacher-col{width:15%}.p-load-col{width:3.5%}' + '.duty-row td{text-align:right;background:#fff7ed;font-weight:700}' +
      '.p-head{display:flex;align-items:center;gap:14px;border-bottom:3px solid #0b5a54;padding-bottom:8px;margin-bottom:10px}' +
      '.p-head img{width:64px;height:64px;object-fit:contain}' +
      '.p-titles{flex:1}.p-school{font-size:15px;color:#0b5a54;font-weight:700}' +
      '.p-title{font-size:22px;font-weight:800}.p-sub{color:#64748b;font-size:13px}' +
      '.p-date{font-size:14px;border:1.5px solid #0b5a54;border-radius:8px;padding:6px 12px;text-align:center}' +
      '.p-note{font-size:12px;color:#475569;margin-top:2px}' +
      'table{border-collapse:collapse;width:100%;font-size:' + (kind === 'school' ? printFitFontPx(teacherRowsData().length + 2, pageSize) + 'px' : '13px') + '}' +
      'th,td{border:1px solid #94a3b8;padding:' + (kind === 'school' ? '1px 1px' : '7px 4px') + ';text-align:center;vertical-align:middle;line-height:1.08}' +
      '.school-page .p-head{padding-bottom:4px;margin-bottom:5px}.school-page .p-head img{width:40px;height:40px}' +
      '.school-page .p-title{font-size:18px}tr.group-sep th{background:#e6f4f1;color:#0b5a54;text-align:right}' +
      'thead th{background:#0f766e;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'th.start{text-align:right;white-space:nowrap}th.day{background:#e6f4f1;color:#0b5a54;white-space:nowrap}' +
      'td span{display:block;font-size:.82em;color:#475569}td.off{background:#f1f5f9;color:#94a3b8}' +
      '.day-end{border-inline-end:3.5px solid #0b5a54!important}' +
      'tr.group-start td,tr.group-start th{border-top:3.5px solid #0b5a54!important}' +
      '.meta{display:inline;font-size:.75em;color:#64748b;font-weight:400;margin-inline-start:.35em;white-space:nowrap}' +
      '.ptime{display:block;font-size:.72em;font-weight:400;opacity:.85;direction:ltr}' +
      '.legend{display:flex;gap:16px;margin-top:8px;font-size:12px}' +
      '.legend i{display:inline-block;width:14px;height:14px;border-radius:3px;vertical-align:-2px;margin-inline-end:5px}' +
      '.free-tag{display:block;font-size:.75em;font-weight:700}.free-label{font-size:.85em}' +
      '@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}' +
      '</style></head><body>' + pages.join('') +
      '<scr' + 'ipt>window.onload=function(){setTimeout(function(){window.print()},250)}<\/scr' + 'ipt>' +
      '</body></html>';
  }

  /*
   * Print the designed document inside this page (no popup window):
   * window.open() after the async modal is blocked by browsers, which is
   * why the print button appeared dead. The designed pages are injected
   * into #designedPrintRoot and @media print shows only that root.
   */
  function printDesignedInPage(kind, size, activationDate, headerOpts) {
    var html = designedPrintHTML(kind, size, activationDate, headerOpts);
    var bodyMatch = /<body>([\s\S]*)<\/body>/.exec(html);
    var styleMatch = /<style>([\s\S]*?)<\/style>/.exec(html);
    var root = document.getElementById('designedPrintRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'designedPrintRoot';
      document.body.appendChild(root);
    }
    var css = (styleMatch ? styleMatch[1] : '')
      .replace(/body\{/g, '#designedPrintRoot{')
      .replace(/@media print\{body\{/g, '@media print{#designedPrintRoot{');
    // Scope element selectors to the print root so screen UI is untouched.
    css = css.replace(/(^|\})([^{}@]+)\{/g, function (m, brace, sel) {
      if (/^\s*@/.test(sel)) return m;
      var scoped = sel.split(',').map(function (x) {
        x = x.trim();
        return x.indexOf('#designedPrintRoot') === 0 ? x : '#designedPrintRoot ' + x;
      }).join(',');
      return brace + scoped + '{';
    });
    var body = (bodyMatch ? bodyMatch[1] : html)
      .replace(/<script[\s\S]*?<\/script>/g, '');
    root.innerHTML = '<style>' + css + '</style>' + body;
    var pageStyle = document.getElementById('printPageSize');
    if (!pageStyle) {
      pageStyle = document.createElement('style'); pageStyle.id = 'printPageSize';
      document.head.appendChild(pageStyle);
    }
    pageStyle.textContent = '@page{size:' +
      ((kind === 'school' && size === 'A3') ? 'A3' : 'A4') + ' landscape;margin:8mm}';
    document.body.classList.add('print-designed');
    var cleanup = function () {
      document.body.classList.remove('print-designed');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    setTimeout(function () { window.print(); }, 80);
  }
  function printFitFontPx(rows, size) {
    var r = coreCall('printFitFontPx', [rows, size]);
    if (!r.missing && !r.error && typeof r.value === 'number') return r.value;
    var usable = size === 'A3' ? 980 : 600;
    return Math.max(4.5, Math.min(11, Math.floor((usable / Math.max(1, rows + 1)) * 0.52 * 10) / 10));
  }
  // Duties print: one table per period (places rows x days columns)
  // plus the bus-duty table, A4 PORTRAIT, blocks packed per page and
  // never split (Mahmoud 2026-12-22). «طباعة الكل في صفحة واحدة»
  // (2026-12-24) puts every table, buses and the general
  // instructions on ONE page with font/row height computed from
  // the row count (core dutiesPrintFit), so it is one page by
  // construction. The instructions box prints in both modes.
  function dutiesPrintHTML(opts) {
    opts = opts || {};
    var s = App.state, duties = dutiesOf(s);
    var notes = String(duties.printNotes || '').trim();
    var notesHTML = notes
      ? '<div class="duty-notes"><b>تعليمات عامة:</b> ' +
        esc(notes).replace(/\n+/g, '<br>') + '</div>'
      : '';
    function dayHead() {
      return DAY_DEFS.map(function (d) {
        return '<th>' + esc(d.name) + '</th>';
      }).join('');
    }
    var blocks = duties.periods.map(function (per) {
      var places = dutyPlacesForPeriod(duties, per.id);
      var rows = places.map(function (pl) {
        return '<tr><th class="start">' + esc(pl.name) + '</th>' +
          DAY_DEFS.map(function (d, di) {
            var ids = (((duties.assignments[per.id] || {})[pl.id] || {})[di]) || [];
            return '<td>' + esc(ids.map(function (id) {
              return dutyDisplayName(id);
            }).join('، ') || '—') + '</td>';
          }).join('') + '</tr>';
      }).join('');
      if (!places.length) rows = '<tr><td colspan="6" class="empty">لا أماكن محددة لهذه الفترة بعد</td></tr>';
      var estMm = 14 + (Math.max(1, places.length) + 1) * 8.5;
      var slotMon = dutyPeriodTime(per.id, 0);
      var slotFri = dutyPeriodTime(per.id, 4);
      var timeLabel = slotMon
        ? ' (' + slotMon.start + '–' + slotMon.end +
          (slotFri && (slotFri.start !== slotMon.start ||
              slotFri.end !== slotMon.end)
            ? '، الجمعة ' + slotFri.start + '–' + slotFri.end : '') +
          ')'
        : '';
      return { estMm: estMm, html: '<div class="duty-block">' +
        '<div class="duty-title">' + esc(per.name + timeLabel) + '</div>' +
        '<table><thead><tr><th class="start">المكان</th>' + dayHead() +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>' };
    });
    // Bus duties block: places beside the buses first, then buses.
    var busRes = coreCall('busDutyView', [s]);
    var busView = (!busRes.missing && !busRes.error && busRes.value)
      ? busRes.value : { count: 0, supervisors: [], rows: [] };
    var supRows = (busView.supervisors || []).filter(function (row) {
      return row.all || Object.keys(row.days || {}).some(function (day) {
        return row.days[day];
      });
    });
    var busRows = supRows.map(function (row, i) {
      return '<tr><th class="start">' +
        esc(row.name || 'المشرف العام') + '</th>' +
        DAY_DEFS.map(function (d, di) {
          var id = row.days[di];
          return '<td>' + esc(id
            ? dutyDisplayName(id) : '—') + '</td>';
        }).join('') + '</tr>';
    }).join('') + busView.rows.map(function (r) {
      return '<tr><th class="start">حافلة ' + r.bus + '</th>' +
        r.days.map(function (id) {
          return '<td>' + esc(id
            ? dutyDisplayName(id) : '—') + '</td>';
        }).join('') + '</tr>';
    }).join('');
    if (!busRows) busRows = '<tr><td colspan="6" class="empty">لا حافلات محددة بعد</td></tr>';
    blocks.push({ estMm: 14 + (supRows.length + busView.rows.length + 1) * 8.5,
      html: '<div class="duty-block">' +
        '<div class="duty-title">مناوبات الحافلات</div>' +
        '<table><thead><tr><th class="start">الحافلة</th>' + dayHead() +
        '</tr></thead><tbody>' + busRows + '</tbody></table></div>' });
    var head = '<div class="p-head"><img src="./school_logo.png" alt="" onerror="this.style.display=\'none\'">' +
      '<div><div style="color:#0b5a54;font-weight:700">مدرسة الرازي</div>' +
      '<div class="p-title">جدول المناوبات الأسبوعي</div></div></div>';
    var body, fitCss = '';
    if (opts.onePage) {
      var fitRes = coreCall('dutiesPrintFit', [s]);
      var fit = (!fitRes.missing && !fitRes.error && fitRes.value)
        ? fitRes.value : { fontPx: 9, rowMm: 4.5 };
      if (fit.fits === false && typeof toast === 'function')
        setTimeout(function () {
          toast('المناوبات لن تسع صفحة واحدة بخط مقروء؛ صُغّر الخط قدر الإمكان.', 'warn');
        }, 0);
      fitCss = '.one-page table{font-size:' + fit.fontPx + 'px}' +
        '.one-page .duty-notes{font-size:' +
        (fit.notesFontPx || fit.fontPx) + 'px;line-height:1.25}' +
        '.one-page th,.one-page td{height:' + fit.rowMm + 'mm;' +
        'padding:0 3px;line-height:1.05}' +
        '.one-page .duty-block{margin-bottom:6px}' +
        '.one-page .duty-title{font-size:12px;margin-bottom:2px}' +
        '.one-page .p-head{padding-bottom:3px;margin-bottom:5px}' +
        '.one-page .p-head img{width:30px;height:30px}' +
        '.one-page .p-title{font-size:15px}';
      body = '<section class="page one-page">' + head + notesHTML +
        blocks.map(function (b) { return b.html; }).join('') + '</section>';
    } else {
      // Pack blocks into A4 portrait pages (usable ~252mm after
      // header): a block that does not fit moves whole to the next.
      var notesMm = notes ? 10 + notes.split(/\n+/).length * 6 : 0;
      var pages = [], cur = [], curMm = 22 + notesMm;
      blocks.forEach(function (b) {
        if (cur.length && curMm + b.estMm > 252) {
          pages.push(cur); cur = []; curMm = 22;
        }
        cur.push(b.html); curMm += b.estMm;
      });
      if (cur.length || !pages.length) pages.push(cur);
      body = pages.map(function (pg, pi) {
        return '<section class="page">' + head +
          (pi === 0 ? notesHTML : '') + pg.join('') + '</section>';
      }).join('');
    }
    return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>' +
      '@page{size:A4 portrait;margin:8mm}' +
      'body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;margin:0;color:#1f2937}' +
      '.page{page-break-after:always}.page:last-child{page-break-after:auto}' +
      '.p-head{display:flex;align-items:center;gap:12px;border-bottom:3px solid #0b5a54;padding-bottom:6px;margin-bottom:10px}' +
      '.p-head img{width:44px;height:44px;object-fit:contain}.p-title{font-size:19px;font-weight:800}' +
      '.duty-notes{border:1.5px solid #0b5a54;background:#f0fdf9;border-radius:6px;padding:6px 10px;margin-bottom:10px;font-size:13px;line-height:1.5}' +
      '.duty-block{page-break-inside:avoid;break-inside:avoid;margin-bottom:14px}' +
      '.duty-title{font-size:15px;font-weight:800;color:#0b5a54;margin-bottom:4px}' +
      'table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:12px}' +
      'th,td{border:1px solid #94a3b8;padding:4px 3px;text-align:center;vertical-align:middle;line-height:1.2}' +
      'thead th{background:#0f766e;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'th.start{text-align:right;width:22%}.meta{display:block;font-size:.8em;color:#64748b;font-weight:400}' +
      'td.safety{background:#fef3c7;font-weight:700}td.empty{color:#94a3b8}' +
      fitCss +
      '@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}' +
      '</style></head><body>' + body + '</body></html>';
  }
  function printDuties(opts) {
    var html = dutiesPrintHTML(opts);
    var root = document.getElementById('designedPrintRoot');
    if (!root) { root = document.createElement('div'); root.id = 'designedPrintRoot'; document.body.appendChild(root); }
    var bodyMatch = /<body>([\s\S]*)<\/body>/.exec(html);
    var styleMatch = /<style>([\s\S]*?)<\/style>/.exec(html);
    var css = (styleMatch ? styleMatch[1] : '')
      .replace(/@page\{[^}]*\}/, '')
      .replace(/body\{/g, '#designedPrintRoot{')
      .replace(/@media print\{body\{/g, '@media print{#designedPrintRoot{');
    css = css.replace(/(^|\})([^{}@]+)\{/g, function (m, brace, sel) {
      if (/^\s*@/.test(sel)) return m;
      return brace + sel.split(',').map(function (x) {
        x = x.trim(); return x.indexOf('#designedPrintRoot') === 0 ? x : '#designedPrintRoot ' + x;
      }).join(',') + '{';
    });
    root.innerHTML = '<style>' + css + '</style>' + (bodyMatch ? bodyMatch[1] : '');
    var pageStyle = document.getElementById('printPageSize');
    if (!pageStyle) { pageStyle = document.createElement('style'); pageStyle.id = 'printPageSize'; document.head.appendChild(pageStyle); }
    pageStyle.textContent = '@page{size:A4 portrait;margin:8mm}';
    document.body.classList.add('print-designed');
    var cleanup = function () {
      document.body.classList.remove('print-designed');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    setTimeout(function () { window.print(); }, 80);
  }
  function openPrintDesigner(confirmed) {
    if (!normalizeCells(App.state.timetable && App.state.timetable.cells).length &&
        !App.groupTeachersView(App.state).length) {
      toast('لا جدول مولّد بعد؛ ولّد الجدول أولاً ثم اطبع.', 'warn'); return;
    }
    if (!confirmed) {
      printExportGateOk('الطباعة').then(function (ok) {
        if (ok) openPrintDesigner(true);
      });
      return;
    }
    // Last print-header choice is remembered on this device only.
    // Self-test frame: preferences neither read nor written.
    var saved = {};
    if (!SELFTEST) try { saved = JSON.parse(localStorage.getItem('razi-print-header') || '{}') || {}; }
    catch (e) { saved = {}; }
    var savedTt = App.state.timetable || {};
    var headerOpts = {
      showDate: saved.showDate !== false,
      note: String(saved.note != null && saved.note !== ''
        ? saved.note : (savedTt.comment || '')),
      name: String(savedTt.name || ''),
      printRef: String(savedTt.printRef || '')
    };
    var chosenDate = /^\d{4}-\d{2}-\d{2}$/.test(savedTt.activationDate || '')
      ? savedTt.activationDate
      : /^\d{4}-\d{2}-\d{2}$/.test(saved.date || '')
        ? saved.date : todayISO();
    var body = '<div class="field"><label>' +
      '<input type="checkbox" id="printShowDate"' +
      (headerOpts.showDate ? ' checked' : '') + '> إظهار تاريخ التفعيل</label></div>' +
      '<div class="field"><label for="printActivationDate">تاريخ التفعيل</label>' +
      '<input type="date" id="printActivationDate" value="' + chosenDate + '"' +
      (headerOpts.showDate ? '' : ' disabled') + '></div>' +
      '<div class="field"><label for="printHeaderNote">ملاحظة إضافية مع التاريخ (اختيارية)</label>' +
      '<input type="text" id="printHeaderNote" maxlength="120" value="' +
      esc(headerOpts.note) + '" placeholder="مثال: يعمل به من بداية الفصل الثاني"></div>' +
      (headerOpts.name
        ? '<div class="alert info">الجدول المحفوظ: <b>' +
          esc(headerOpts.name) + '</b>' +
          (headerOpts.printRef
            ? ' — رقم الطباعة <b>' + esc(headerOpts.printRef) + '</b>'
            : '') + '</div>'
        : '') +
      '<p class="muted">اختر نوع الطباعة. تُبنى صفحة طباعة مصممة مستقلة بشعار المدرسة، ' +
      'وليست طباعة لصفحة الويب. جداول الصفوف والمعلمين: صفحة A4 أفقية لكل صف/معلم.</p>';
    function saveHeader() {
      if (SELFTEST) return;
      try {
        localStorage.setItem('razi-print-header', JSON.stringify({
          showDate: headerOpts.showDate, date: chosenDate, note: headerOpts.note
        }));
      } catch (e) { /* ignore */ }
    }
    modal({
      title: '🖨️ طباعة الجداول', bodyHTML: body, wide: false,
      onOpen: function (root) {
        var inp = root.querySelector('#printActivationDate');
        var show = root.querySelector('#printShowDate');
        var note = root.querySelector('#printHeaderNote');
        if (inp) inp.addEventListener('change', function () {
          chosenDate = inp.value || todayISO(); saveHeader();
        });
        if (show) show.addEventListener('change', function () {
          headerOpts.showDate = !!show.checked;
          if (inp) inp.disabled = !headerOpts.showDate;
          saveHeader();
        });
        if (note) note.addEventListener('input', function () {
          headerOpts.note = note.value; saveHeader();
        });
      },
      actions: [
        { label: 'الجدول المدرسي A3 أفقي', kind: 'primary', value: 'school:A3' },
        { label: 'الجدول المدرسي A4 أفقي', value: 'school:A4' },
        { label: 'جداول الصفوف (صفحة لكل شعبة)', value: 'classes:A4' },
        { label: 'جداول المعلمين (صفحة لكل معلم)', value: 'teachers:A4' },
        { label: 'جداول المعلمين مع المناوبات', value: 'teachersDuties:A4' },
        { label: 'جدول معلمي المجموعة المستقل', value: 'group:A4' },
        { label: 'إلغاء', value: false }
      ]
    }).then(function (choice) {
      if (!choice) return;
      var parts = String(choice).split(':');
      printDesignedInPage(parts[0], parts[1], chosenDate, headerOpts);
    });
  }

  /* ---------------- shared header + status badges ---------------- */
  function renderStatus() {
    var box = $('#statusBadges');
    if (!box || !App.state) return;
    var dummy = App.state.meta && App.state.meta.dummy;
    var portalOk = !!App.meta.portalLinked;
    var jsonOk = !!App.meta.linked && App.meta.jsonPermission === 'granted';
    function chip(kind, ok, label, title) {
      return '<button type="button" class="badge link-chip ' +
        (ok ? 'ok' : 'err') + '" data-link="' + kind + '" title="' +
        esc(title) + '">🔗 ' + (ok ? 'متصل' : 'غير متصل') +
        ' — ' + esc(label) + ' <span class="link-dot ' +
        (ok ? 'on' : 'off') + '">●</span></button>';
    }
    box.innerHTML =
      '<span class="badge admin" title="هذه الصفحة مخصصة لإدارة المدرسة فقط">🔒 للإدارة فقط</span>' +
      (dummy ? '<span class="badge dummy">بيانات وهمية للتجربة فقط — ليست بيانات حقيقية</span>' : '') +
      chip('portal', portalOk,
        'بيانات المدرسة' + (portalOk && App.meta.portalFileName
          ? ' (' + App.meta.portalFileName + ')' : '') + ' — قراءة فقط',
        portalOk ? 'مرتبط ببيانات المدرسة قراءة فقط؛ اضغط للتحديث'
          : 'غير مرتبط ببيانات المدرسة؛ اضغط للربط أو السماح (Allow) مرة أخرى') +
      chip('json', jsonOk,
        'timetable.json' + (App.meta.fileName
          ? ' (' + App.meta.fileName + ')' : '') + ' — قراءة وكتابة' +
          (App.meta.fileWrittenAt
            ? '، كُتب ' + fmtTime(App.meta.fileWrittenAt) : ''),
        jsonOk ? 'مرتبط بملف timetable.json قراءة وكتابة؛ اضغط للتحميل أو الحفظ أو تغيير الملف'
          : (App.meta.linked
            ? 'ملف timetable.json معروف لكن إذنه منتهٍ؛ اضغط واضغط «السماح» (Allow) مرة أخرى'
            : 'لا ملف timetable.json مرتبط؛ اضغط لإنشاء ملف أو الربط بملف موجود')) +
      (App.meta.draftSaveFailed
        ? '<span class="badge err" title="امتلأت مساحة المتصفح أو تعذّر الحفظ؛ احفظ في الملف أو نزّل JSON">⚠️ المسودة لم تُحفظ محلياً</span>'
        : App.meta.draftConflict
          ? '<span class="badge warn" title="حُفظت مسودة أحدث من تبويب آخر ولم تُعتمد هنا حتى لا يضيع عمل هذا التبويب">⚠️ مسودة أحدث في تبويب آخر</span>'
          : '<span class="badge on-dark ok" title="تُحفظ المسودة تلقائياً في هذا المتصفح">💾 مسودة محفوظة محلياً' +
            (App.meta.draftSavedAt ? ' — ' + esc(fmtTime(App.meta.draftSavedAt)) : '') + '</span>');
  }

  function mountHeader(el, opts) {
    opts = opts || {};
    el.innerHTML =
      '<div class="header-row">' +
        '<a class="logo-wrap" href="./index.html" title="العودة إلى بوابة الرازي"><img src="./school_logo.png" alt="شعار مدرسة الرازي — العودة إلى البوابة" ' +
          'onerror="this.outerHTML=\'<span class=&quot;logo-fallback&quot;>شعار مدرسة الرازي</span>\'"></a>' +
        '<div class="header-titles"><h1>' + esc(opts.title || 'نظام الجدول المدرسي وحصص الاحتياط') + '</h1>' +
          '<div class="subtitle">مدرسة الرازي — ' + esc(opts.subtitle || '') + '</div></div>' +
        '<div class="header-actions">' +
          '<button type="button" class="btn small primary" id="hdrSaveJson" title="الكتابة إلى timetable.json — يحدث فقط عند الضغط على هذا الزر">💾 حفظ في الملف</button>' +
          '<button type="button" class="icon-btn" id="hdrFullscreen" title="عرض بملء الشاشة" aria-label="ملء الشاشة">⛶</button>' +
        '</div>' +
      '</div>' +
      '<div class="status-badges" id="statusBadges"></div>';
    $('#hdrSaveJson', el).addEventListener('click', function () { saveToJsonFile(); });
    $('#hdrFullscreen', el).addEventListener('click', function () { toggleFullscreen(); });
    var badges = $('#statusBadges', el);
    if (badges) badges.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-link]') : null;
      if (!btn) return;
      var kind = btn.getAttribute('data-link');
      if (kind === 'portal') clickPortalIndicator();
      else if (kind === 'json') clickJsonIndicator();
    });
    /* «جرّب بنقرة واحدة» is a plain text button at the bottom
       of the site, not in the header (Mahmoud 2026-12-28). */
    var selfTestBtn = document.getElementById('selfTestBtn');
    if (selfTestBtn && !selfTestBtn.dataset.bound) {
      selfTestBtn.dataset.bound = '1';
      selfTestBtn.addEventListener('click', function () {
        runSelfTest();
      });
    }
    renderStatus();
  }

  /* ---------------- dummy data (clearly labelled, no real data) ---------------- */
  function loadDummyData() {
    return confirmDialog('بيانات وهمية للتجربة',
      '<div class="alert warn">ستُستبدل المسودة الحالية ببيانات <b>وهمية</b> للتجربة والاختبار فقط (شعب ومعلمون بأسماء تجريبية). لا تستخدمها مع بيانات حقيقية، ولا تحفظها فوق ملف المدرسة الفعلي.</div>',
      'تعبئة البيانات الوهمية').then(function (ok) {
      if (!ok) return false;
      App.replaceState(dummyState(), 'dummy');
      toast('تمت تعبئة البيانات الوهمية. جرّب «توليد الجدول» ثم تاب الاحتياط.', 'warn');
      return true;
    });
  }
  function dummyState() {
    var s = defaultState();
    var classCodes = ['51', '52', '61', '62', '71', '81'];
    s.classes = classCodes.slice();
    var n = 0;
    function teacher(name, dept, subjects, classes, extra) {
      n++;
      return Object.assign({
        id: 'dummy-' + n, name: name + ' (وهمي)', dept: dept, subjects: subjects,
        classes: classes, maxLoad: null, role: 'معلم', vacancyEligible: false, formalLessons: []
      }, extra || {});
    }
    s.teachers = [
      teacher('معلم الإسلامية أ', 'التربية الاسلامية', ['التربية الاسلامية'], ['51', '52', '61', '62', '71', '81']),
      teacher('معلم العربية أ', 'اللغة العربية', ['اللغة العربية'], ['51', '52', '61']),
      teacher('معلم العربية ب', 'اللغة العربية', ['اللغة العربية'], ['62', '71', '81']),
      teacher('معلم الاجتماعيات أ', 'الدراسات الاجتماعية', ['الدراسات الاجتماعية'], ['51', '52', '61', '62', '71', '81']),
      teacher('معلم الإنجليزية أ', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['51', '52', '61']),
      teacher('معلم الإنجليزية ب', 'اللغة الانجليزية', ['اللغة الانجليزية'], ['62', '71', '81']),
      teacher('معلم الرياضيات أ', 'الرياضيات', ['الرياضيات'], ['51', '52', '61']),
      teacher('معلم الرياضيات ب', 'الرياضيات', ['الرياضيات'], ['62', '71', '81']),
      teacher('معلم العلوم أ', 'العلوم', ['العلوم'], ['51', '52', '61']),
      teacher('معلم العلوم ب', 'العلوم', ['العلوم'], ['62', '71', '81']),
      teacher('معلم التكنولوجيا أ', 'الذكاء الاصطناعي والتكنولوجيا', ['الذكاء الاصطناعي والتكنولوجيا'], classCodes.slice()),
      teacher('معلم الرياضية أ', 'التربية الرياضية', ['التربية الرياضية'], classCodes.slice()),
      teacher('معلم الفنون أ', 'الفنون السمعية', ['الفنون السمعية'], classCodes.slice()),
      teacher('معلم الفرنسية أ', 'اللغة الفرنسية', ['اللغة الفرنسية'], classCodes.slice()),
      teacher('معلم الدراما أ', 'الدراما', ['الدراما'], classCodes.slice()),
      teacher('معلم التربية الخاصة أ', 'معلم التربية الخاصة', ['معلم التربية الخاصة'], [], {
        role: 'معلم التربية الخاصة', teacherType: 'مجموعات',
        formalLessons: [{ day: 1, period: 3, classId: '52', label: 'معلم التربية الخاصة (مجموعة)' }]
      }),
      teacher('معلم الاحتياط أ', 'احتياط', [], [], { role: 'معلم', teacherType: 'احتياط', maxLoad: 25 }),
      teacher('معلم المصادر أ', 'مصادر', [], [], {
        role: 'معلم مصادر', teacherType: 'مجموعات',
        formalLessons: [
          { day: 0, period: 2, classId: '51', label: 'دعم مصادر (مجموعة)' },
          { day: 2, period: 3, classId: '61', label: 'دعم مصادر (مجموعة)' }
        ]
      }),
      teacher('مدرب الجيوجيتسو أ', 'رياضة', [], [], {
        role: 'مدرب الجيوجتسو', teacherType: 'مجموعات',
        subjects: ['مدرب الجيوجتسو'],
        formalLessons: [{ day: 3, period: 6, classId: '71', label: 'مدرب الجيوجتسو (مجموعة)' }]
      })
    ];
    s.freeConditions = [{
      id: uid('free'), scope: 'depts', targets: ['اللغة العربية', 'الدراسات الاجتماعية'],
      days: [2], periods: [4]
    , reason: 'اجتماع القسم', reasonOther: '' }];
    s.vacancy = { subject: '', total: 0, allocations: {}, reducedPlan: null };
    s.timetable = { cells: [], generatedAt: null, complete: false, unplaced: [] };
    s.absence = { records: [], cancellations: [], events: [] };
    s.meta = { dummy: true };
    return ensureShape(s);
  }

  /* ---------------- «جرّب بنقرة واحدة» self-test ----------------
     A small, unobtrusive status chip reloads this
     page in a hidden iframe (?selftest=1, dummy data only, draft
     read/write disabled above) and clicks through it like the
     operator: every tab, wizard next/prev through all six steps,
     generate, validate, highlight menu, duties auto-fill. After
     each click it reconciles what the screen shows (KPI counters,
     section totals, grid rows) against the underlying state, which
     is exactly the class unit tests missed: dead buttons, stale
     counters, grids that do not redraw. The real state, draft and
     timetable.json are never touched; the parent verifies the
     stored draft is byte-identical before and after. */
  function selfTestState() {
    var s = defaultState();
    // School-sized dummy data: 13 sections (5/1–5/3, 6/1–6/3,
    // 7/1–7/4, 8/1–8/3), 27 teachers, 468 weekly lessons.
    var classCodes = ['51', '52', '53', '61', '62', '63',
      '71', '72', '73', '74', '81', '82', '83'];
    s.classes = classCodes.slice();
    // [subject, teacher count] sized to the default 36-lesson plan;
    // sections are split contiguously as manual assignments.
    var staffing = [
      ['التربية الاسلامية', 2], ['اللغة العربية', 4],
      ['الدراسات الاجتماعية', 2], ['اللغة الانجليزية', 4],
      ['الرياضيات', 5], ['العلوم', 4],
      ['الذكاء الاصطناعي والتكنولوجيا', 2], ['التربية الرياضية', 2],
      ['الفنون السمعية', 2]
    ];
    var n = 0;
    s.teachers = [];
    staffing.forEach(function (pair) {
      var subject = pair[0], count = pair[1];
      for (var i = 0; i < count; i++) {
        n++;
        var mine = classCodes.filter(function (_, idx) {
          return Math.floor(idx * count / classCodes.length) === i;
        });
        s.teachers.push({
          id: 'selftest-' + n,
          name: 'معلم تجربة ' + n + ' (وهمي)',
          dept: subject, subjects: [subject], classes: mine,
          maxLoad: null,
          role: 'معلم', vacancyEligible: false, formalLessons: [],
          homeroom: n <= classCodes.length
            ? classLabel(classCodes[n - 1]) : ''
        });
      }
    });
    s.freeConditions = [];
    s.vacancy = { subject: '', total: 0, allocations: {}, reducedPlan: null };
    s.timetable = { cells: [], generatedAt: null, complete: false, unplaced: [] };
    s.absence = { records: [], cancellations: [], events: [] };
    s.meta = { dummy: true, selftest: true };
    return ensureShape(s);
  }

  var selfTestRunning = false;
  function runSelfTest() {
    if (SELFTEST) return Promise.resolve(false);
    /* A second press while one run is live used to start a
       parallel frame; the first finish then re-enabled draft
       writes while the second still ran (audit 2026-12-29). */
    if (selfTestRunning) {
      toast('التجربة جارية أصلاً؛ انتظر نتيجتها.', 'warn');
      return Promise.resolve(false);
    }
    selfTestRunning = true;
    flushDraft(true);
    var draftBefore = null;
    try { draftBefore = localStorage.getItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    draftSuspended = true;
    var checks = [];
    function check(name, ok, detail) {
      checks.push({ name: name, ok: !!ok, detail: detail || '' });
      return !!ok;
    }
    function wait(ms) {
      return new Promise(function (res) { setTimeout(res, ms); });
    }
    function waitFor(fn, timeoutMs) {
      var started = Date.now();
      return new Promise(function (resolve) {
        (function poll() {
          var v = false;
          try { v = fn(); } catch (e) { v = false; }
          if (v) return resolve(true);
          if (Date.now() - started > timeoutMs) return resolve(false);
          setTimeout(poll, 150);
        })();
      });
    }
    var frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:1280px;height:900px;' +
      'left:-10000px;top:0;visibility:hidden;border:0';
    frame.src = './timetable.html?selftest=1&v=' + APP_BUILD;
    document.body.appendChild(frame);
    toast('جارٍ التجربة بنقرة واحدة على بيانات وهمية… قد تستغرق ثوانٍ.', 'warn');

    var finished = false;
    function finish() {
      if (finished) return Promise.resolve(false);
      finished = true;
      var draftAfter = null;
      try { draftAfter = localStorage.getItem(DRAFT_KEY); } catch (e) { /* ignore */ }
      /* Compare parsed, ignoring volatile stamps only
         (savedAt, build, state.updatedAt): the draft itself
         must be identical. Parent draft writes were suspended
         for the whole run and the dummy frame cannot write the
         draft at all (SELFTEST), so any real difference here
         is a genuine touch, named by its top-level keys. */
      function draftSansSavedAt(raw) {
        if (!raw) return raw;
        try {
          var parsed = JSON.parse(raw);
          delete parsed.savedAt;
          delete parsed.build;
          if (parsed.state) delete parsed.state.updatedAt;
          return JSON.stringify(parsed);
        } catch (e) { return raw; }
      }
      var draftSame = draftSansSavedAt(draftBefore) ===
        draftSansSavedAt(draftAfter);
      var draftDiff = '';
      if (!draftSame) {
        try {
          var bObj = JSON.parse(draftBefore || '{}');
          var aObj = JSON.parse(draftAfter || '{}');
          var keys = {};
          Object.keys(bObj).concat(Object.keys(aObj))
            .forEach(function (k) { keys[k] = 1; });
          draftDiff = 'اختلف: ' + Object.keys(keys).filter(
            function (k) {
              return JSON.stringify(bObj[k]) !==
                JSON.stringify(aObj[k]);
            }).join('، ');
        } catch (e) { draftDiff = 'تعذّرت المقارنة'; }
      }
      check('المسودة الحقيقية لم تُمس', draftSame, draftDiff);
      draftSuspended = false;
      selfTestRunning = false;
      if (draftPending) scheduleSaveDraft();
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      var failed = checks.filter(function (c) { return !c.ok; });
      var body = '<div class="alert ' + (failed.length ? 'err' : 'ok') + '">' +
        (failed.length
          ? '❌ فشلت ' + failed.length + ' من ' + checks.length + ' فحوص: ' +
            esc(failed.map(function (c) { return c.name; }).join('، '))
          : '✅ ناجحة كلها: ' + checks.length + ' فحوص على بيانات وهمية ' +
            'بحجم المدرسة (13 شعبة، 27 معلماً)، دون لمس بياناتك.') +
        '</div><ul class="checklist">' + checks.map(function (c) {
          return '<li class="' + (c.ok ? 'ok' : 'bad') + '">' +
            (c.ok ? '✅ ' : '⚠️ ') + esc(c.name) +
            (c.detail ? ' — ' + esc(c.detail) : '') + '</li>';
        }).join('') + '</ul>' +
        '<p class="muted">محاكاة نقر آلية داخل نسخة مخفية من الصفحة؛ ' +
        'لا تُغني عن تجربتك على بياناتك الحقيقية.</p>';
      return modal({
        title: '🧪 جرّب بنقرة واحدة', bodyHTML: body, wide: true,
        actions: [{ label: 'إغلاق', kind: 'primary', value: true }]
      }).then(function () { return !failed.length; });
    }

    return waitFor(function () {
      var w = frame.contentWindow, d = frame.contentDocument;
      return w && d && w.RaziTTApp && w.RaziTTApp.state &&
        d.getElementById('generateBtn');
    }, 30000).then(async function (loaded) {
      if (!check('تحميل نسخة التجربة المخفية', loaded)) return finish();
      var w = frame.contentWindow, d = frame.contentDocument;
      var A = w.RaziTTApp;
      function q(sel) { return d.querySelector(sel); }
      function qa(sel) {
        return Array.prototype.slice.call(d.querySelectorAll(sel));
      }
      function click(el) { if (el) el.click(); return !!el; }
      /* Read the LAST modal and its own buttons: stacked
         modals made q('.modal') read a stale first dialog
         (20/85 failure, Mahmoud 2026-12-28). */
      function modalEl() {
        var ms = qa('.modal');
        return ms.length ? ms[ms.length - 1] : null;
      }
      function mActions() {
        var m = modalEl();
        return m ? Array.prototype.slice.call(
          m.querySelectorAll('.modal-actions .btn')) : [];
      }
      check('علامتا متصل/غير متصل تسمّيان المرتبط ولا قائمة ملفات',
        !!q('[data-link="portal"]') && !!q('[data-link="json"]') &&
        q('[data-link="portal"]').textContent.includes('بيانات المدرسة') &&
        q('[data-link="json"]').textContent.includes('timetable.json') &&
        !q('#hdr' + 'FilesMenu') && !q('#hdr' + 'Dummy'));
      check('زر جرّب بنقرة واحدة نصي أسفل الموقع لا في الترويسة',
        !!q('footer #selfTestBtn') &&
        q('footer #selfTestBtn').textContent.trim() ===
          'جرّب بنقرة واحدة' &&
        qa('header button').every(function (b) {
          return b.textContent.indexOf('جرّب بنقرة') < 0;
        }) &&
        !q('header #selfTestBtn'));
      check('لا نصوص شرحية في الصفحات',
        d.body.textContent.indexOf('هذا التبويب للعرض فقط') < 0 &&
        d.body.textContent.indexOf('ست خطوات مرتبة') < 0);
      check('بيانات وهمية بحجم المدرسة',
        A.state.classes.length === 13 && A.state.teachers.length === 27,
        A.state.classes.length + ' شعبة، ' + A.state.teachers.length + ' معلماً');

      // Every main tab opens, activates its panel and shows content.
      ['view', 'reserve', 'duties', 'timing', 'settings'].forEach(function (tab) {
        var btn = q('#mainTabs .tab-btn[data-tab="' + tab + '"]');
        var panel = q('#panel-' + tab);
        click(btn);
        check('تبويب «' + (btn ? btn.textContent.trim() : tab) + '» يفتح',
          btn && btn.classList.contains('active') && panel &&
          panel.classList.contains('active') &&
          panel.textContent.trim().length > 20);
      });

      // Wizard: next through all six steps, one body open at a time,
      // nav label and prev/next disabled states follow.
      var navOk = true, navDetail = '';
      for (var step = 1; step <= 6; step++) {
        var label = q('#wizardNavCurrent');
        var openBodies = qa('[data-wizard-body]').filter(function (b) {
          return !b.hidden;
        });
        if (!label || label.textContent.indexOf('الخطوة ' + step + ' ') < 0 ||
            openBodies.length !== 1 ||
            Number(openBodies[0].dataset.wizardBody) !== step) {
          navOk = false; navDetail = 'عند الخطوة ' + step; break;
        }
        if (step < 6) click(q('#wizardNextBtn'));
      }
      check('التنقل بالتالي عبر الخطوات الست', navOk, navDetail);
      check('الخطوات في الشريط العلوي فقط بلا مطويات',
        qa('[data-wizard-head]').length === 0 &&
        qa('[data-wizard-track]').length === 6);
      check('حاويات الخطوات المغلقة مخفية بلا خطوط أو تقسيمات',
        qa('.wizard-step').filter(function (b) {
          return !b.hidden;
        }).length === 1);
      check('زر التالي معطّل في الخطوة الأخيرة',
        q('#wizardNextBtn') && q('#wizardNextBtn').disabled);
      click(q('#wizardPrevBtn'));
      check('زر السابق يرجع خطوة',
        (q('#wizardNavCurrent') || {}).textContent &&
        q('#wizardNavCurrent').textContent.indexOf('الخطوة 5 ') >= 0);

      // Free-period box (Mahmoud 2026-12-25): no options until
      // «إضافة تفريغ», scope/reason then, departments only for
      // أقسام, manual reason only for أخرى, a chosen day defaults
      // to all periods, switching days animates, edit is a popup.
      click(q('[data-wizard-track="4"]'));
      check('لا خيارات تفريغ قبل ضغط إضافة تفريغ',
        q('#freeFormHost') && q('#freeFormHost').hidden &&
        !!q('#openFreeAddBtn'));
      var freeBefore = (A.state.freeConditions || []).length;
      click(q('#openFreeAddBtn'));
      check('إضافة تفريغ تفتح النطاق والسبب',
        (modalEl() ? modalEl().querySelector('h3') : null) &&
        (modalEl() ? modalEl().querySelector('h3') : null).textContent.indexOf('إضافة تفريغ') >= 0 &&
        !!q('.modal #freeScope') && !!q('.modal #freeReason'));
      check('النطاق الافتراضي معلم والأقسام لا تظهر قبل اختيارها',
        q('#freeScope').value === 'teacher' &&
        qa('.free-target-check').length === 0);
      var scopeSel = q('#freeScope');
      scopeSel.value = 'depts';
      scopeSel.dispatchEvent(new w.Event('change', { bubbles: true }));
      check('الأقسام قائمة اختيار متعدد عند اختيار أقسام',
        qa('.free-target-check').length > 0);
      scopeSel.value = 'teacher';
      scopeSel.dispatchEvent(new w.Event('change', { bubbles: true }));
      var deptsHiddenForTeacher = qa('.free-target-check').length === 0;
      scopeSel.value = 'depts';
      scopeSel.dispatchEvent(new w.Event('change', { bubbles: true }));
      check('الأقسام لا تظهر لغير نطاق الأقسام',
        deptsHiddenForTeacher && qa('.free-target-check').length > 0);
      var reasonSel = q('#freeReason');
      var otherShown = !q('#freeReasonOtherWrap').hidden;
      reasonSel.value = 'الانتداب';
      reasonSel.dispatchEvent(new w.Event('change', { bubbles: true }));
      var otherHidden = q('#freeReasonOtherWrap').hidden;
      reasonSel.value = 'أخرى';
      reasonSel.dispatchEvent(new w.Event('change', { bubbles: true }));
      check('مربع السبب اليدوي يظهر مع أخرى فقط',
        otherShown && otherHidden && !q('#freeReasonOtherWrap').hidden);
      click(q('[data-free-day="0"]'));
      var day0All = qa('.free-day-period[data-day="0"]').length > 0 &&
        qa('.free-day-period[data-day="0"]').every(function (c) {
          return c.checked;
        });
      click(q('[data-free-day="1"]'));
      var day1All = qa('.free-day-period[data-day="1"]').every(
        function (c) { return c.checked; });
      check('اختيار اليوم يحدد كل حصصه افتراضياً', day0All && day1All);
      check('الانتقال بين الأيام بحركة تلاشي وتباين',
        !!q('.free-day-panel-enter'));
      var firstDept = qa('.free-target-check')[0];
      if (firstDept) firstDept.checked = true;
      click(q('#addFreeBtn'));
      await wait(0); /* modal close restores the form in .then;
        a real user cannot click before that microtask */
      check('حفظ التفريغ يضيف الشرط ويغلق النافذة',
        (A.state.freeConditions || []).length > freeBefore &&
        !modalEl());
      click(q('[data-free-edit="0"]'));
      check('زر التعديل يفتح التعديل على شاشة منبثقة',
        (modalEl() ? modalEl().querySelector('h3') : null) &&
        (modalEl() ? modalEl().querySelector('h3') : null).textContent.indexOf('تعديل التفريغ') >= 0 &&
        !!q('.modal #freeScope'));
      click(mActions()[0]);
      await wait(0);
      /* Remove the trial free condition: a whole department
         free Mon+Tue makes generation impossible (39 needed,
         capacity 38) and blocked the whole cascade. */
      click(q('[data-free-del="0"]'));
      check('حذف التفريغ التجريبي قبل التوليد',
        (A.state.freeConditions || []).length === freeBefore);

      // Min daily free (Mahmoud 2026-12-25): count dropdown
      // 1/2/3 beside the words, his priority beside it; changing
      // both saves, then restore 1/إن أمكن for generation below.
      var mfRow = q('[data-constraint-row="minDailyFree"]');
      var mfVal = mfRow && mfRow.querySelector(
        'select[data-constraint-field="value"]');
      var mfPri = mfRow && mfRow.querySelector(
        'select[data-constraint-priority="minDailyFree"]');
      var idRow = q('[data-constraint-row="idealDayBalance"]');
      check('قيد توزيع مثالي عدا الجمعة بأولوية',
        !!idRow && !!idRow.querySelector(
          'select[data-constraint-priority="idealDayBalance"]'));
      check('قيد أقل فراغ يومي بمنسدلة عدد وأولوية',
        !!mfVal && !!mfPri &&
        mfVal.querySelectorAll('option').length === 3);
      if (mfVal) {
        mfVal.value = '2';
        mfVal.dispatchEvent(new w.Event('change', { bubbles: true }));
      }
      mfRow = q('[data-constraint-row="minDailyFree"]');
      mfPri = mfRow && mfRow.querySelector(
        'select[data-constraint-priority="minDailyFree"]');
      if (mfPri) {
        mfPri.value = 'mandatory';
        mfPri.dispatchEvent(new w.Event('change', { bubbles: true }));
      }
      var mfSaved = (A.state.config.constraints || []).filter(
        function (c) { return c.key === 'minDailyFree'; })[0];
      check('تغيير عدد الفراغ وأولويته يحفظ',
        mfSaved && mfSaved.value === 2 &&
        mfSaved.priority === 'mandatory');
      mfRow = q('[data-constraint-row="minDailyFree"]');
      mfVal = mfRow && mfRow.querySelector(
        'select[data-constraint-field="value"]');
      if (mfVal) {
        mfVal.value = '1';
        mfVal.dispatchEvent(new w.Event('change', { bubbles: true }));
      }
      mfRow = q('[data-constraint-row="minDailyFree"]');
      mfPri = mfRow && mfRow.querySelector(
        'select[data-constraint-priority="minDailyFree"]');
      if (mfPri) {
        mfPri.value = 'optional';
        mfPri.dispatchEvent(new w.Event('change', { bubbles: true }));
      }

      // Double-lesson subjects multi-select over ALL subjects
      // (Mahmoud 2026-12-26): maths + science + computer together,
      // no two-subject cap; then restore none chosen.
      var dblChecks = qa('[data-constraint-subject-check]');
      check('حصتان متتاليتان اختيار متعدد كل المواد',
        dblChecks.length >= 10);
      ['الرياضيات', 'العلوم', 'الذكاء الاصطناعي والتكنولوجيا']
        .forEach(function (subj) {
          var boxEl = qa('[data-constraint-subject-check]').filter(
            function (x) { return x.value === subj; })[0];
          if (boxEl && !boxEl.checked) {
            boxEl.checked = true;
            boxEl.dispatchEvent(new w.Event('change',
              { bubbles: true }));
          }
        });
      var dblSaved = (A.state.config.constraints || []).filter(
        function (c) { return c.key === 'doubleLesson'; })[0];
      check('اختيار ثلاث مواد للحصتين المتتاليتين يحفظ',
        dblSaved && (dblSaved.subjects || []).length === 3);
      qa('[data-constraint-subject-check]').forEach(function (x) {
        if (x.checked) {
          x.checked = false;
          x.dispatchEvent(new w.Event('change', { bubbles: true }));
        }
      });

      /* Save step 4 like the operator: unsaved steps opened
         «خطوات لم تُحفظ بعد» and generation never started. */
      click(q('[data-wizard-save="4"]'));
      await wait(0);

      // «تعديل الشعب للكل» -> «توزيع الشعب»: open, tap-move chips
      // onto one teacher until the live counter warns over-cap,
      // cancel (state unchanged), reopen, move out and back,
      // approve with اعتماد (last button).
      click(q('[data-wizard-track="3"]'));
      var classesBefore = JSON.stringify(A.state.teachers.map(
        function (t) { return t.classes; }));
      click(q('#sectionDistributionBtn'));
      var distTitle = (modalEl() ? modalEl().querySelector('h3') : null);
      check('نافذة توزيع الشعب تفتح',
        distTitle && distTitle.textContent.trim() === 'توزيع الشعب' &&
        qa('[data-dist-chip]').length > 0);
      var arabicChips = qa('[data-dist-chip]').filter(function (c) {
        return c.dataset.subject === 'اللغة العربية';
      });
      var arabicZones = qa('[data-dist-zone]').filter(function (z) {
        return z.dataset.subject === 'اللغة العربية' &&
          z.dataset.teacher;
      });
      /* Re-query before every click: each tap re-renders the
         modal body, detaching previously captured chips. */
      for (var chipI = 0; chipI < arabicChips.length; chipI++) {
        var zoneNow = qa('[data-dist-zone]').filter(function (z) {
          return z.dataset.subject === 'اللغة العربية' &&
            z.dataset.teacher;
        })[0];
        var chipNow = qa('[data-dist-chip]').filter(function (c) {
          return c.dataset.subject === 'اللغة العربية' &&
            c.closest('[data-dist-zone]') !== zoneNow;
        })[0];
        if (!chipNow) break;
        click(chipNow);
        zoneNow = qa('[data-dist-zone]').filter(function (z) {
          return z.dataset.subject === 'اللغة العربية' &&
            z.dataset.teacher;
        })[0];
        click(zoneNow);
      }
      var overCounter = qa('[data-dist-load]').some(function (el) {
        return el.className.indexOf('over') >= 0 &&
          el.textContent.indexOf('فوق الحد') >= 0;
      });
      check('عدّاد حي ينبه عند تجاوز الحد دون منع', overCounter);
      var distActions = mActions();
      click(distActions[0]); // إلغاء
      await wait(0);
      check('إلغاء توزيع الشعب يلغي كل التغييرات',
        JSON.stringify(A.state.teachers.map(function (t) {
          return t.classes;
        })) === classesBefore && !modalEl());
      click(q('#sectionDistributionBtn'));
      var oneChip = qa('[data-dist-chip]').filter(function (c) {
        return c.dataset.subject === 'اللغة العربية';
      })[0];
      var homeZone = oneChip.closest('[data-dist-zone]');
      var homeTeacher = homeZone.dataset.teacher;
      var unassignedZone = qa('[data-dist-zone]').filter(
        function (z) {
          return z.dataset.subject === 'اللغة العربية' &&
            !z.dataset.teacher;
        })[0];
      click(oneChip); click(unassignedZone);
      var movedChip = qa('[data-dist-chip]').filter(function (c) {
        return c.dataset.subject === 'اللغة العربية' &&
          c.dataset.class === oneChip.dataset.class;
      })[0];
      click(movedChip);
      click(qa('[data-dist-zone]').filter(function (z) {
        return z.dataset.subject === 'اللغة العربية' &&
          z.dataset.teacher === homeTeacher;
      })[0]);
      distActions = mActions();
      check('زر اعتماد آخر أزرار توزيع الشعب',
        distActions[distActions.length - 1].textContent.trim() ===
          'اعتماد');
      click(distActions[distActions.length - 1]);
      await wait(0);
      check('اعتماد توزيع الشعب يغلق دون كسر الشعب',
        !modalEl() && JSON.stringify(A.state.teachers.map(
          function (t) { return t.classes; })) === classesBefore);
      click(q('[data-wizard-track="5"]'));

      // Step-5 counters before generation match the dummy state.
      var kpis = qa('#genReadiness .kpi .num').map(function (e) {
        return Number(e.textContent);
      });
      check('عدّادات خطوة التوليد قبل التوليد',
        kpis[0] === 13 && kpis[1] === 27 && kpis[2] === A.cells().length,
        kpis.join('، '));

      // Generate for real (dummy data), then reconcile screen vs state.
      click(q('#generateBtn'));
      return waitFor(function () {
        // Mandatory-failure dialog (Mahmoud 2026-12-25): approve
        // it like the operator would, so generation can land.
        var mEl = modalEl();
        var mText = mEl ? mEl.textContent : '';
        var proceedBtn = mActions().filter(function (b) {
          return b.textContent.trim() === 'توليد رغم ذلك';
        })[0];
        if (proceedBtn && (mText.indexOf('خطوات لم تُحفظ') >= 0 ||
            mText.indexOf('قبل التوليد') >= 0))
          click(proceedBtn);
        var mandBtn = mActions().filter(function (b) {
          return b.textContent.trim() === 'تنازل وإكمال';
        })[0];
        if (mandBtn &&
            mText.indexOf('لم أتمكن من تنفيذ قيد إلزامي') >= 0) {
          check('نافذة القيد الإلزامي: تنازل وإكمال وأعد المحاولة',
            mActions().some(function (b) {
              return b.textContent.trim() === 'أعد المحاولة';
            }));
          click(mandBtn);
        }
        var busy = q('#busyIndicator');
        return A.cells().length > 0 && (!busy || busy.hidden);
      }, 90000).then(function (generated) {
        check('زر توليد الجدول يعمل', generated,
          A.cells().length + ' حصة مولّدة');
        var kpisAfter = qa('#genReadiness .kpi .num').map(function (e) {
          return Number(e.textContent);
        });
        check('عدّاد الحصص بعد التوليد ليس قديماً',
          kpisAfter[2] === A.cells().length,
          'المعروض ' + kpisAfter[2] + ' والحقيقي ' + A.cells().length);
        check('قائمة تحقق التوليد ظاهرة',
          qa('#wizardChecklist li').length >= 5);

        click(q('#validateBtn'));
        check('زر فحص التعارضات يعمل', !!q('#genResult') &&
          q('#genResult').textContent.trim().length > 0);

        // Step 6 grid redraws after generation: one row per teacher
        // and section totals summing to the generated cells.
        click(q('#wizardNextBtn'));
        check('إعادة توزيع المختار مطوية حتى الضغط',
          q('#redistBody') && q('#redistBody').hidden &&
          !!q('#redistToggleBtn'));
        click(q('#redistToggleBtn'));
        check('الضغط يظهر إعادة توزيع المختار',
          q('#redistBody') && !q('#redistBody').hidden);
        click(q('#redistToggleBtn'));
        check('مسودات جداول التوليد مطوية حتى الضغط',
          q('#draftsBody') && q('#draftsBody').hidden &&
          !!q('#draftsToggleBtn'));
        click(q('#draftsToggleBtn'));
        check('الضغط يظهر مسودات جداول التوليد',
          q('#draftsBody') && !q('#draftsBody').hidden);
        click(q('#draftsToggleBtn'));
        var editRows = qa('#editGrid tbody tr').length;
        function displayedTotalsSum() {
          return qa('#editGrid .edit-totals-table tbody td').reduce(
            function (sum, td) {
              var m = /(\d+)\/(\d+)/.exec(td.textContent || '');
              return sum + (m ? Number(m[1]) : 0);
            }, 0);
        }
        check('شبكة العرض والتعديل رُسمت بعد التوليد',
          editRows >= 27 && displayedTotalsSum() === A.cells().length,
          editRows + ' صفاً، مجموع الشعب المعروض ' + displayedTotalsSum());
        // A state edit must redraw the grid (stale-grid catch): drop
        // one cell through the app API and watch the totals follow.
        var before = A.cells().length;
        A.update(function (s) { s.timetable.cells = s.timetable.cells.slice(1); },
          'manual-edit');
        check('الشبكة تُرسم من جديد بعد تعديل',
          A.cells().length === before - 1 &&
          displayedTotalsSum() === before - 1,
          'مجموع الشعب المعروض ' + displayedTotalsSum());

        // Highlight menu lives in step 6 «العرض والتعديل» now
        // (Mahmoud 2026-12-25), not in عرض الجدول: toggle it here
        // while step 6 is open, then check the view tab has none.
        var hlBtn = q('[data-wizard-body="6"] #highlightMenuBtn');
        click(hlBtn);
        var hlOpen = hlBtn && hlBtn.getAttribute('aria-expanded') === 'true' &&
          !q('#highlightMenu').hidden && !!q('#highlightRedistBtn');
        click(hlBtn);
        check('قائمة تظليل الأخطاء في الخطوة 6 تفتح وتغلق', hlOpen &&
          hlBtn.getAttribute('aria-expanded') === 'false');
        // Bundle 2026-12-27 evening: quality in step 6, lesson
        // click move/swap window, save name/comment/date prompt.
        check('مؤشر تقييم الجدول في العرض والتعديل',
          q('#editQuality') &&
          q('#editQuality').textContent.trim().length > 0);
        click(qa('#editGrid [data-drag-cell]')[0]);
        return waitFor(function () {
          return modalEl() &&
            q('.modal').textContent.indexOf('تغيير مكانها') >= 0;
        }, 30000).then(function () {
        var lessonModal = (modalEl() || {}).textContent || '';
        check('الضغط على حصة يخيّر تغيير مكانها أو تبديلها',
          lessonModal.indexOf('تغيير مكانها') >= 0 &&
          lessonModal.indexOf('تبديلها') >= 0);
        var lessonActions = mActions();
        click(lessonActions[lessonActions.length - 1]);
        click(q('[data-wizard-save="6"]'));
        var saveModal = (modalEl() || {}).textContent || '';
        check('حفظ الخطوة 6 يسأل الاسم والتعليق وتاريخ التفعيل',
          saveModal.indexOf('حفظ الجدول') >= 0 &&
          !!q('#saveTtName') && !!q('#saveTtComment') &&
          !!q('#saveTtDate') &&
          (q('#saveTtPrintRef') || {}).textContent.indexOf('-01') >= 0);
        var saveActions = mActions();
        click(saveActions[saveActions.length - 1]);

        // View tab grid, with no highlight button/menu left there.
        click(q('#mainTabs .tab-btn[data-tab="view"]'));
        check('شبكة عرض الجدول رُسمت',
          qa('#panel-view tbody tr').length >= 27);
        check('لا زر تظليل في جدول العرض',
          !q('#panel-view #highlightMenuBtn') &&
          !q('#panel-view #highlightMenu'));
        check('لا مؤشر تقييم في تبويب عرض الجدول',
          !q('#viewQuality'));
        var vm = q('#viewMode');
        vm.value = 'class';
        vm.dispatchEvent(new w.Event('change', { bubbles: true }));
        check('أخضر 5/1 في الخلية والرؤوس لا خلايا الحصص',
          !!q('#panel-view th.grade-5') &&
          qa('#panel-view td.day-head').some(function (td) {
            return td.textContent.trim() === '5/1' &&
              td.className.indexOf('grade-5') >= 0;
          }) &&
          qa('#panel-view td.cell.grade-5').length === 0);
        vm.value = 'teacherRows';
        vm.dispatchEvent(new w.Event('change', { bubbles: true }));

        // Duties steps: periods start empty, so drag a place
        // chip from the top into the first period and set its
        // count before distributing (Mahmoud 2026-12-31: no
        // add-place row under the table, drag only).
        click(q('#mainTabs .tab-btn[data-tab="duties"]'));
        click(q('[data-duty-step="2"]'));
        if (!q('[data-period-place-required]')) {
          var chip = q('[data-place-chip]');
          var zone = q('[data-duty-drop-period]');
          if (chip && zone) {
            chip.dispatchEvent(new w.Event('dragstart',
              { bubbles: true }));
            zone.dispatchEvent(new w.Event('drop',
              { bubbles: true, cancelable: true }));
          }
        }
        var earlyReq = q('[data-period-place-required]');
        if (earlyReq) {
          earlyReq.value = '2';
          earlyReq.dispatchEvent(new w.Event('change',
            { bubbles: true }));
        }
        click(q('[data-duty-step="2"]'));
        check('إعادة تسمية فترة المناوبة متاحة دون حذفها',
          !!q('[data-period-rename]'));
        click(q('[data-duty-step="3"]'));
        click(q('#dutiesAutoBtn'));
        check('توزيع المتبقي أعداد في جدول المعلمين بزائد وناقص بجانب كل رقم',
          !!q('#dutyQuotaTable') &&
          qa('[data-quota-inc]').length > 0 &&
          qa('[data-quota-dec]').length ===
            qa('[data-quota-inc]').length &&
          !!q('#dutiesQuotaApproveBtn'));
        var quotaCountEl = q('[data-quota-count]');
        var quotaBefore = quotaCountEl
          ? Number(quotaCountEl.textContent) : 0;
        var quotaTableBefore = q('#dutyQuotaTable');
        click(q('[data-quota-inc]'));
        check('الزائد يحدث الخلية وحدها لا الجدول كله',
          q('#dutyQuotaTable') === quotaTableBefore &&
          Number(q('[data-quota-count]').textContent) ===
            quotaBefore + 1);
        click(q('[data-quota-dec]'));
        check('مسودة أعداد المناوبات محفوظة في البيانات لا في الصفحة فقط',
          !!(A.state.duties && A.state.duties.quotaDraft &&
            A.state.duties.quotaDraft.rows.length));
        click(q('#dutiesQuotaApproveBtn'));
        return wait(300).then(async function () {
          click(q('[data-duty-step="4"]'));
          var dutiesText = (q('#panel-duties') || { textContent: '' }).textContent;
          check('زر ملء المناوبات بالمعلمين يعمل',
            dutiesText.trim().length > 20 &&
            qa('#panel-duties table').length > 0 &&
            Object.keys((A.state.duties || {}).assignments || {})
              .length > 0);
          click(q('[data-duties-tab="buses"]'));
          click(q('[data-bus-step="3"]'));
          click(q('#busAutoBtn'));
          check('زر توزيع الحافلات يعمل دون كسر الصفحة',
            !!q('#busTable') &&
            q('#busTable').textContent.trim().length > 0);
          click(q('[data-duties-tab="main"]'));
          click(q('#mainTabs .tab-btn[data-tab="reserve"]'));
          // Bundle 2026-12-27 evening: week identity closed,
          // folded absence/cancelled/day view, register forms
          // reveal then hide, two cover modes (detailed/visual).
          var monday = new Date();
          monday.setDate(monday.getDate() +
            ((8 - monday.getDay()) % 7 || 7));
          var absDate = q('#dayDate');
          absDate.value = monday.toISOString().slice(0, 10);
          absDate.dispatchEvent(new w.Event('change',
            { bubbles: true }));
          check('معرف الأسبوع مغلق لا يظهر كفراغ',
            !q('#dayWeek') &&
            (q('#weekIdentityLabel') || {}).textContent.trim().length > 0);
          check('الغياب بعرض الصفحة وعرض اليوم مطوي ولا طريقة في جدول الغياب',
            q('#absBody').hidden && q('#dayViewBody').hidden &&
            !q('#cancelFoldBtn') && !!q('#openCancelBtn') &&
            !qa('input[name=absMethod]').length &&
            !qa('[data-abs-method]').length &&
            (q('#absSummary') || {}).textContent.indexOf('غائب') >= 0);
          click(q('#absFoldBtn'));
          click(q('#showAbsFormBtn'));
          var absFormShown = !q('#absFormWrap').hidden;
          click(q('#hideAbsFormBtn'));
          check('تسجيل الغياب يظهر الإدخالات ثم تختفي',
            absFormShown && q('#absFormWrap').hidden &&
            !q('#showAbsFormBtn').hidden);
          check('تبويب توزيع الاحتياط واليوم قبل التاريخ وزر ملغاة خفيف أعلى الغياب',
            (q('[data-tab="reserve"]') || {}).textContent
              .indexOf('توزيع الاحتياط') >= 0 &&
            (q('[data-tab="reserve"]') || {}).textContent
              .indexOf('والتقارير') < 0 &&
            !!q('.cancel-light-btn') && !q('#cancelSummary'));
          click(q('#openCancelBtn'));
          check('الحصص الملغاة زر يفتح نافذة أعلى الغياب ولا خيار 7-8',
            !!(modalEl() && modalEl().querySelector('#cancelBody')) &&
            !q('#cancel78Btn') &&
            (modalEl() || {}).textContent
              .indexOf('حصتا 7–8') < 0);
          var cancelClose = mActions();
          click(cancelClose[cancelClose.length - 1]);
          await wait(0);
          /* Register a real absence (teacher with Monday
             lessons, whole day) and cancel period 8 for all
             sections — Mahmoud's scenario: affected lessons
             struck when cancelled, counts reconcile, cancelled
             strip above absence with details. */
          var mondayTeacher = A.cells().filter(function (cell) {
            return cell.day === 0;
          })[0];
          click(q('#showAbsFormBtn'));
          if (mondayTeacher) q('#absTeacher').value =
            mondayTeacher.teacherId;
          click(q('#addAbsBtn'));
          click(q('#openCancelBtn'));
          var cancelAllBox = q('#cancelAll');
          if (cancelAllBox && !cancelAllBox.checked) {
            cancelAllBox.checked = true;
            cancelAllBox.dispatchEvent(new w.Event('change',
              { bubbles: true }));
          }
          var p8Box = qa('.cancel-period').filter(function (x) {
            return x.value === '8';
          })[0];
          if (p8Box) p8Box.checked = true;
          click(q('#addCancelBtn'));
          var cancelClose2 = mActions();
          click(cancelClose2[cancelClose2.length - 1]);
          await wait(0);
          var absStrip = (q('#absSummary') || {}).textContent || '';
          var stripNums = (absStrip.match(/\d+/g) || [])
            .map(Number);
          check('إلغاء الثامنة لكل الشعب: شريط بالتفاصيل وشطب وعدّادات متطابقة',
            q('#openCancelBtn').className.indexOf('cancel-strip') >= 0 &&
            q('#openCancelBtn').textContent.indexOf('الحصة 8') >= 0 &&
            q('#openCancelBtn').textContent.indexOf('كل الشعب') >= 0 &&
            absStrip.indexOf('حصص متأثرة') >= 0 &&
            absStrip.indexOf('المتبقي') >= 0 &&
            stripNums.length >= 4 &&
            stripNums[1] === stripNums[2] + stripNums[3],
            absStrip);
          check('لا جدول تحديد مؤهلين ولا عرض ملخص ولا طريقة عرض',
            !q('#eligibleBtn') && !q('#eligiblePanel') &&
            !qa('input[name=coverViewMode]').length &&
            !q('#fullPanel') && !q('#summaryPanel'));
          check('أسهم التاريخ واليوم وزر تقارير واحد بلا ملء شاشة بجانبه',
            !!q('#dayPrevBtn') && !!q('#dayNextBtn') &&
            !!q('#dayTodayBtn') && !!q('#dayReportsBtn') &&
            !q('#dayFullscreen'));
          var dateBeforeNav = q('#dayDate').value;
          click(q('#dayNextBtn'));
          var navDay = new Date(q('#dayDate').value + 'T12:00:00');
          check('سهم التالي يتخطى السبت والأحد',
            q('#dayDate').value > dateBeforeNav &&
            navDay.getDay() >= 1 && navDay.getDay() <= 5,
            q('#dayDate').value);
          click(q('#dayPrevBtn'));
          check('سهم السابق يعود لليوم الدراسي قبله',
            q('#dayDate').value === dateBeforeNav,
            q('#dayDate').value);
          click(q('#proposeBtn'));
          check('زر توزيع ذكي يعمل ويعرض نتيجة ولا زر إعادة تشكيل',
            q('#proposeBtn').textContent.indexOf('توزيع ذكي') >= 0 &&
            !q('#reshapeBtn') &&
            !q('#visualPanel').hidden &&
            (q('#visualPanel') || {}).textContent
              .indexOf('الحصة 1') >= 0);
          check('عرض واحد فقط: المختصر بلا تفصيلي ولا جدول كامل ولا طريقة عرض',
            !qa('input[name=coverViewMode]').length &&
            !q('#fullPanel') && !q('#proposalsPanel') &&
            qa('[data-bulk-method]').length === 0 &&
            qa('[data-method-cycle]').length === 0 &&
            !q('[data-swap]'));
          click(q('[data-visual-need]'));
          var choiceText = (modalEl() || {}).textContent || '';
          check('ضغط الحصة يفتح نافذة: توزيع وتبديل نفس الشعبة وشعب مختلفة وليوم آخر بنوعيه',
            choiceText.indexOf('توزيع') >= 0 &&
            choiceText.indexOf('تبديل اليوم نفس الشعبة') >= 0 &&
            choiceText.indexOf('تبديل اليوم بأي شعبة') >= 0 &&
            choiceText.indexOf('تبديل يوم آخر بنفس الشعبة') >= 0 &&
            choiceText.indexOf('تبديل يوم آخر بأي شعبة') >= 0,
            choiceText.slice(0, 120));
          var distAction = mActions().filter(function (b) {
            return b.textContent.trim() === 'توزيع';
          })[0];
          click(distAction);
          await wait(0); await wait(0);
          check('التوزيع يعرض الأسماء بأولوية الاستحقاق',
            qa('[data-dist-candidate]').length > 0);
          check('أيقونات الحصص من اليمين: مشغول رقمه وفارغ ❎ واحتياط مربع أحمر وزر الاستبعاد',
            !!q('#excludeReserveBtn') &&
            qa('.day-shapes').length > 0 &&
            /1️⃣|❎|🟥/.test(qa('.day-shapes')[0].textContent) &&
            !/🆓|🆗/.test(d.body.textContent));
          var distClose = mActions();
          click(distClose[distClose.length - 1]);
          await wait(0);
          click(q('#excludeReserveBtn'));
          check('استبعاد معلمي الاحتياط يفعّل ويعطّل',
            q('#excludeReserveBtn').getAttribute('aria-pressed') === 'true');
          click(q('#excludeReserveBtn'));
          check('لا أحداث معتمدة كجدول منفصل',
            !q('#eventsList') &&
            (q('#panel-reserve') || {}).textContent
              .indexOf('الأحداث المعتمدة لهذا الأسبوع') < 0);
          var repTab = qa('[data-reserve-tab]').filter(function (b) {
            return b.dataset.reserveTab === 'reports';
          })[0];
          click(repTab);
          check('تقرير الاحتياط بمنسدلة وتاريخين لا فراغات معرف أسبوع والمدة يميناً',
            !!q('#repPreset') && !!q('#repFromDate') &&
            !!q('#repToDate') && !q('#repFrom') &&
            (q('#reportPanel .kpi .lbl') || {}).textContent === 'المدة' &&
            (q('#reportPanel') || {}).textContent
              .indexOf('المحصلة') >= 0 &&
            (q('#reportPanel') || {}).textContent
              .indexOf('الناتج مع جدوله') >= 0);
          var dailyTab = qa('[data-reserve-tab]').filter(function (b) {
            return b.dataset.reserveTab === 'daily';
          })[0];
          click(dailyTab);
          check('العرض المختصر للغائب وحصصه فقط بأعمدة الحصص دون توقيت',
            !q('#visualPanel').hidden &&
            (q('#visualPanel') || {}).textContent
              .indexOf('الحصة 1') >= 0 &&
            qa('#visualPanel .ptime').length === 0);
          click(q('#mainTabs .tab-btn[data-tab="duties"]'));

          // Duties steps (Mahmoud 2026-12-27): roster cards with
          // exempt/restore, places without fixed, fixed in the
          // distribution step, separate bus steps/options.
          click(q('[data-duty-step="1"]'));
          check('خطوة المناوبين مربعات ومعفيون أسفل',
            qa('#dutiesRosterStep .duty-roster-card').length > 0 &&
            qa('[data-main-exempt]').length > 0 &&
            (q('#dutiesRosterStep') || {}).textContent
              .indexOf('المعفيون') >= 0);
          click(q('[data-main-exempt]'));
          check('إعفاء ينقل للمعفيين ويمكن إعادته',
            qa('[data-main-restore]').length > 0);
          click(q('[data-main-restore]'));
          click(q('[data-duty-step="2"]'));
          var freeze = q('.duty-places-freeze');
          var chips = qa('.duty-place-chip');
          var addChip = q('#addSchoolPlaceBtn');
          check('الأماكن مثبتة في الأعلى وبلا مناوب دائم في جدولها',
            !!freeze && chips.length > 1 &&
            addChip && chips[chips.length - 1] === addChip &&
            qa('#dutiesPlacesStep [data-period-place-fixed]').length === 0);
          check('لكل مكان زر حذف',
            qa('[data-place-delete]').length === chips.length - 1);
          check('لكل فترة توقيت مناوبة يختاره في خطوة 2',
            qa('[data-period-timing]').length > 0 &&
            qa('[data-period-start]').length ===
              qa('[data-period-timing]').length &&
            (q('#dutiesPlacesStep') || {}).textContent
              .indexOf('توقيت فترة المناوبة') >= 0);
          var reqInput = q('[data-period-place-required]');
          if (reqInput) {
            reqInput.value = '2';
            reqInput.dispatchEvent(new w.Event('change',
              { bubbles: true }));
          }
          click(q('[data-duty-step="3"]'));
          var fixedSelects = qa('#dutiesFixedStep [data-period-place-fixed]')
            .filter(function (sel) {
              return sel.dataset.periodPlaceFixed.indexOf(
                reqInput.dataset.periodPlaceRequired + ':') === 0;
            });
          check('الدائمون في خطوة التوزيع والعدد 2 يعطي منسدلتين',
            fixedSelects.length === 2 && !!q('#dutiesAutoBtn') &&
            !!q('#dutyTrackFill'));
          if (fixedSelects[0]) {
            fixedSelects[0].dispatchEvent(new w.Event('focusin',
              { bubbles: true }));
            check('منسدلة الدائم فيها كل المرشحين وكم مناوبة لديهم',
              fixedSelects[0].options.length > 2 &&
              /\[\d+\]/.test(fixedSelects[0].textContent));
          }
          /* Choose several permanent monitors from the list
             (Mahmoud 2026-12-28 evening): a zero/low limit must
             not reject the pick — his individual limit rises to
             cover the fixed days, with the warning shown. */
          var fixedPicks = [];
          for (var fk = 0; fk < 2; fk++) {
            var fsel = qa('#dutiesFixedStep ' +
              '[data-period-place-fixed]').filter(function (sel) {
              return sel.dataset.periodPlaceFixed.indexOf(
                reqInput.dataset.periodPlaceRequired + ':') === 0;
            })[fk];
            if (!fsel) break;
            fsel.dispatchEvent(new w.Event('focusin',
              { bubbles: true }));
            var fopt = Array.prototype.slice.call(fsel.options)
              .filter(function (o) {
                return o.value &&
                  fixedPicks.indexOf(o.value) < 0 &&
                  o.textContent.indexOf('عنده تعارض') < 0;
              })[0];
            if (!fopt) break;
            fsel.value = fopt.value;
            fixedPicks.push(fopt.value);
            fsel.dispatchEvent(new w.Event('change',
              { bubbles: true }));
          }
          var fixedEntry = null;
          Object.keys(A.state.duties.periodPlaces || {})
            .forEach(function (perId) {
              (A.state.duties.periodPlaces[perId] || [])
                .forEach(function (pl) {
                  if ((pl.fixedTeacherIds || []).length >= 2)
                    fixedEntry = pl;
                });
            });
          check('اختيار عدة مناوبين دائمين من القائمة يقبل بلا حد',
            fixedPicks.length === 2 && !!fixedEntry &&
            fixedPicks.every(function (id) {
              var lim = (A.state.duties.teacherLimits || {})[id];
              return fixedEntry.fixedTeacherIds
                  .map(String).indexOf(String(id)) >= 0 &&
                (!lim || lim.max == null);
            }) &&
            A.state.duties.maxPerTeacher == null,
            fixedPicks.join('، '));
          click(q('[data-duty-step="2"]'));
          click(q('#addSchoolPlaceBtn'));
          var placeNameInput = q('#newSchoolPlaceName');
          check('ضغط إضافة مكان جديد يطلب الاسم', !!placeNameInput);
          if (placeNameInput) placeNameInput.value = 'مكان تجربة';
          var addPlaceActions = mActions();
          click(addPlaceActions[addPlaceActions.length - 2]);
          click(q('[data-place-delete]'));
          check('زر حذف المكان يطلب تأكيداً',
            (modalEl() || {}).textContent.indexOf('حذف مكان') >= 0);
          var delActions = mActions();
          click(delActions[delActions.length - 1]);
          click(q('[data-duty-step="4"]'));
          check('ملخص المناوبات بفترات فقط وتنبيه ذكي واسع وزر مسح الكل',
            (q('#dutiesCounts') || {}).textContent.indexOf('صباحية') >= 0 &&
            (q('#dutiesCounts') || {}).textContent
              .indexOf('فسحة خامس وسادس') >= 0 &&
            (q('#dutiesCounts') || {}).textContent
              .indexOf('فسحة سابع وثامن') >= 0 &&
            (q('#dutiesCounts') || {}).textContent.indexOf('تنبيه ذكي') >= 0 &&
            qa('#dutiesCounts thead th').length === 6 &&
            !!q('#dutiesClearAllBtn') &&
            (q('#panel-duties') || {}).textContent
              .indexOf('مناوب دائم</span>') < 0);
          // Bus steps: separate roster, options, distribution.
          click(q('[data-duties-tab="buses"]'));
          click(q('[data-bus-step="1"]'));
          check('للحافلات قائمة مناوبين منفصلة بمربعات ومعفيين',
            qa('#busRosterStep .duty-roster-card').length > 0 &&
            qa('[data-bus-exempt]').length > 0);
          click(q('[data-bus-step="2"]'));
          check('خيارات الحافلات: حصة أخيرة واستبعاد احتياط وواحدة أو أكثر',
            !!q('#busLastPeriodOnly') && !!q('#busExcludeReserve') &&
            qa('input[name=busPerMonitor]').length === 2);
          var realPrompt = w.prompt;
          w.prompt = function () { return 'المدخل الرئيسي'; };
          click(q('#addBusSupervisorBtn'));
          w.prompt = realPrompt;
          var busPlaceInput = qa('[data-bus-place-name]').filter(
            function (inp) { return inp.value === 'المدخل الرئيسي'; })[0];
          check('إضافة مكان حافلات تطلب الاسم وتعيّن مناوبه',
            !!busPlaceInput);
          click(q('[data-bus-step="3"]'));
          check('توزيع الحافلات وعرضها في خطوتها وزر مسح الكل وملخصها',
            !!q('#busAutoBtn') && !!q('#busTable') &&
            !!q('#busClearAllBtn') &&
            (q('#busCounts') || {}).textContent.indexOf('تنبيه ذكي') >= 0);

          return wait(200).then(function () {
            check('المكان الجديد أُضيف بجانب آخر مكان',
              ((A.state.duties || {}).places || []).some(function (pl) {
                return pl.name === 'مكان تجربة';
              }));
          // Clean new start (last, it wipes the dummy state):
          // choose «بداية جدول جديد», confirm, empty teachers,
          // backup kept, then add a teacher manually.
          click(q('#mainTabs .tab-btn[data-tab="settings"]'));
          click(q('[data-wizard-track="1"]'));
          click(q('#generationModeFresh'));
          var freshActions = mActions();
          check('بداية جديدة تطلب تأكيداً قبل المسح',
            freshActions.length === 2 &&
            (modalEl() || {}).textContent.indexOf(
              'نسخة شاملة تلقائية') >= 0);
          click(freshActions[freshActions.length - 1]);
          return wait(300).then(function () {
            check('بداية نظيفة: المعلمون والشعب فارغة والنسخة محفوظة',
              A.state.teachers.length === 0 &&
              A.state.classes.length === 0 &&
              (A.state.timetableBackups || []).length >= 1,
              A.state.teachers.length + ' معلماً، ' +
              (A.state.timetableBackups || []).length + ' نسخة');
            click(q('[data-wizard-track="3"]'));
            click(q('#addTeacherBtn'));
            var nameInput = q('#addTeacherName');
            var subjInput = q('#addTeacherSubject');
            if (nameInput) nameInput.value = 'معلم بعد البداية';
            if (subjInput) subjInput.value = 'الرياضيات';
            var addActions = mActions();
            click(addActions[0]);
            return wait(200).then(function () {
              check('إضافة يدوية بعد البداية النظيفة تعمل',
                A.state.teachers.length === 1);
              return finish();
            });
          });
          });
        });
        });
      });
    }).catch(function (e) {
      check('اكتمال التجربة دون استثناء', false, e && e.message);
      return finish();
    });
  }

  /* ---------------- grid renderer (shared) ----------------
     rows: [{label, cellsByDayPeriod: {'mon:1': cellHtmlOrCell}}] OR
     use buildGrid({rowLabel, rowKeys, cells, cellHtml}) */

  /*
   * Teacher-row view: صف لكل معلم × عمود لكل حصة في الأيام الخمسة (36 عموداً
   * افتراضياً)، والخلية تحمل الشعبة (5/1). Day group headers span periods;
   * sticky day/period headers + sticky teacher column; A3 print friendly.
   * Data comes from TT.teacherRowsView (core) with a local fallback.
   */
  function teacherRowsData() {
    var r = coreCall('teacherRowsView', [App.state]);
    if (!r.missing && !r.error && Array.isArray(r.value)) return r.value;
    var periods = periodsArray(App.state), loads = teacherLoads(App.state);
    var cells = normalizeCells(App.state.timetable && App.state.timetable.cells);
    return App.state.teachers.filter(function (t) { return !App.isGroupTeacher(t); }).map(function (t) {
      var rowCells = [];
      DAY_DEFS.forEach(function (d, di) {
        for (var p = 1; p <= periods[di]; p++) {
          var cell = cells.filter(function (c) {
            return c.day === di && c.period === p && String(c.teacherId) === String(t.id) && !c.formal;
          })[0] || null;
          rowCells.push({
            day: di, dayName: d.name, period: p,
            classId: cell ? cell.classId : '', label: cell ? classLabel(cell.classId) : '',
            subject: cell ? canonicalSubject(cell.subject) : '',
            formal: false, formalLabel: '', vacancy: !!(cell && cell.vacancy), empty: !cell
          });
        }
      });
      return {
        teacherId: t.id, name: t.name, displayName: displayTeacherName(t),
        dept: canonicalSubject(t.dept || ''),
        subjects: canonicalSubjects(t.subjects), subject: canonicalSubjects(t.subjects).join('، '),
        subjectAbbreviations: subjectAbbreviations(t.subjects),
        role: t.role || '', load: loads[t.id] || { total: 0, base: 0, vacancy: 0, formal: 0 },
        cells: rowCells
      };
    });
  }
  function teacherRowsHTML(cellAttrsFn) {
    var periods = periodsArray(App.state);
    var rows = teacherRowsData();
    // Same layout as step 6 «العرض والتعديل» (Mahmoud 2026-12-22):
    // teacher column first (narrower), then a very small load column;
    // the subject sits beside the teacher's name in a smaller font.
    var head1 = '<tr><th class="start sticky-col edit-teacher-col" rowspan="2">المعلم</th><th class="sticky-col edit-load-col" rowspan="2">النصاب</th>' +
      DAY_DEFS.map(function (d, di) {
        return '<th class="day-group day-end" colspan="' + periods[di] + '">' + esc(d.name) + '</th>';
      }).join('') + '</tr>';
    var head2 = '<tr>' + DAY_DEFS.map(function (d, di) {
      var out = '';
      for (var p = 1; p <= periods[di]; p++) out += '<th class="period-head">' + p + '</th>';
      return out;
    }).join('') + '</tr>';
    var prevGroup = null;
    var body = rows.map(function (r) {
      var group = subjectAbbreviation(r.dept || (r.subjects || [])[0] || '');
      var groupStart = group !== prevGroup; prevGroup = group;
      var load = r.load || {};
      var abbr = (r.subjectAbbreviations && r.subjectAbbreviations.length)
        ? r.subjectAbbreviations.join('، ') : subjectAbbreviations(r.subjects || []).join('، ');
      var header = '<th class="start sticky-col edit-teacher-col teacher-head" title="' + esc(r.name + ' — ' + (r.subject || r.dept || r.role || '')) + '">' +
        esc(displayTeacherName(r)) + ' ' +
        '<span class="teacher-meta">' + esc(abbr || subjectAbbreviation(r.dept || '') || r.role || '') +
        ((num(load.vacancy) + num(load.redistributedIn)) ? ' • سد شاغر ' + (num(load.vacancy) + num(load.redistributedIn)) : '') +
        (num(load.formal) ? ' • مجموعة ' + num(load.formal) : '') +
        (r.manual ? ' • مضاف يدوياً' : '') + '</span></th>' +
        '<td class="sticky-col edit-load-col"><b>' + num(load.total) + '</b></td>';
      var tds = mergeFreeRuns(r.cells).map(function (run) {
        var c = r.cells[run.start];
        var last = r.cells[run.start + run.span - 1];
        var dayEnd = last.period === periods[last.day] ? ' day-end' : '';
        var emptyAttrs = cellAttrsFn
          ? (cellAttrsFn({ classId: '', day: c.day, period: c.period }, r) || '')
          : '';
        if (run.free && run.free.label) return '<td class="cell teacher-cell free-cell' + dayEnd + '" colspan="' + run.span + '"' +
          freeCellStyle(run.free) + (emptyAttrs ? ' ' + emptyAttrs : '') +
          ' title="تفريغ: ' + esc(run.free.label) + '">' +
          '<span class="free-label">' + esc(run.free.label) + '</span></td>';
        if (c.empty) return '<td class="cell empty-cell teacher-cell' + dayEnd + '"' +
          (emptyAttrs ? ' ' + emptyAttrs : '') + '>—</td>';
        var cls = 'cell teacher-cell' + (c.free ? ' free-cell' : gradeClass(c.classId)) + dayEnd +
          (c.formal ? ' formal' : '') + (c.vacancy ? ' vacancy' : '');
        var attrs = cellAttrsFn ? (cellAttrsFn(c, r) || '') : '';
        var title = esc((c.subject || '') + ' — شعبة ' + c.label + ' — ' + c.dayName + ' الحصة ' + c.period +
          (c.vacancy ? ' (سد شاغر)' : '') + (c.formal ? ' (مجموعة)' : ''));
        var extra = (c.vacancy ? '<span class="cell-tag">سد شاغر</span>' : '') +
          (c.formal ? '<span class="cell-tag">مجموعة</span>' : '') +
          (!c.formal && c.formalLabel ? '<span class="cell-tag">+ مجموعة ' + esc(c.formalLabel) + '</span>' : '');
        return '<td class="' + cls + '"' + (c.free ? freeCellStyle(c.free) : '') + (attrs ? ' ' + attrs : '') +
          ' title="' + title + (c.free ? ' — تفريغ: ' + esc(c.free.label) : '') + '">' +
          '<span class="section-label">' + esc(c.label) + '</span>' + extra +
          (c.free ? '<span class="cell-tag free-tag">' + esc(c.free.short) + '</span>' : '') + '</td>';
      }).join('');
      return '<tr data-teacher-row="' + esc(r.teacherId) + '"' +
        (groupStart ? ' class="subject-group-start"' : '') + '>' + header + tds + '</tr>';
    }).join('');
    return '<div class="table-wrap teacher-rows-wrap"><table class="tt-grid teacher-rows edit-teacher-rows">' +
      '<thead>' + head1 + head2 + '</thead><tbody>' + body + '</tbody></table></div>' + freeLegendHTML();
  }


  /* ---------------- staffing needs (احتياج المدرسة من المعلمين) ---------------- */
  function staffingNeedsData(targetLoad) {
    var r = coreCall('staffingNeeds', [App.state, targetLoad]);
    if (!r.missing && !r.error && r.value && Array.isArray(r.value.rows)) return r.value;
    return null;
  }
  function staffingNeedsHTML(opts) {
    opts = opts || {};
    var need = staffingNeedsData();
    if (!need) return '<div class="empty">تعذّر حساب احتياج المعلمين؛ وحدة الجدول الأساسية غير محمّلة.</div>';
    var t = need.totals;
    var thirdNote = (need.thirdLanguage && need.thirdLanguage.enabled)
      ? '<div class="alert info">اللغة الثالثة: <b>' + esc(need.thirdLanguage.language) +
        '</b> لصفوف ' + esc(need.thirdLanguage.grades.join('، ')) + '.</div>'
      : '';
    // Decision table (Mahmoud 2026-12-22): subject, weekly demand,
    // current, average lessons per teacher, required, status only.
    // Deficit/surplus and recommendation columns were removed as
    // repeats of the status; status alone: كافٍ green, عجز N, فائض N.
    var rows = need.rows.filter(function (r) {
      return !opts.shortagesOnly || r.deficit > 0 || r.uncoveredPeriods > 0;
    });
    var head = '<tr><th class="start">المادة</th><th>الطلب الأسبوعي</th>' +
      '<th>الحاليون</th><th>متوسط حصص كل معلم</th><th>المطلوب</th>' +
      '<th>الحالة</th></tr>';
    var body = rows.map(function (r) {
      var cls = r.uncoveredPeriods > 0 ? 'needs-decision' : r.deficit > 0 ? 'exceptional' : r.demand === 0 ? 'staffing-zero' : '';
      var badge = r.deficit > 0 || r.uncoveredPeriods > 0 ? 'err'
        : r.demand === 0 ? 'info' : r.surplus > 0 ? 'warn' : 'ok';
      var avg = r.averageLoad == null ? '—'
        : (Math.round(r.averageLoad * 10) / 10).toString();
      return '<tr' + (cls ? ' class="' + cls + '"' : '') + '>' +
        '<td class="start" title="' + esc(r.subject) + '"><b>' + esc(r.abbreviation) + '</b></td>' +
         '<td><b>' + r.demand + '</b></td><td>' +
        esc(r.currentReserveTeachers
          ? (r.currentTeachers - r.currentReserveTeachers) + ' + ' +
            r.currentReserveTeachers + ' احتياط'
          : r.currentTeachers) +
        (r.currentDelegatedNote
          ? '<br><small class="muted">(' + esc(r.currentDelegatedNote) + ')</small>' : '') +
        '</td>' +
        '<td><b>' + esc(avg) + '</b></td>' +
        '<td><b>' + r.requiredTeachers + '</b></td>' +
        '<td><span class="badge ' + badge + '">' + esc(r.status) + '</span></td></tr>';
    }).join('');
    if (!rows.length)
      body = '<tr><td colspan="6">✅ لا نواقص: كل المواد كافية عند الحد الأقصى للنصاب.</td></tr>';
    var totalCurrent = t.currentReserveTeachers
      ? t.currentBasicTeachers + ' + ' + t.currentReserveTeachers + ' احتياط'
      : t.currentTeachers;
    var total = '<tr class="total-row"><td class="start">الإجمالي</td>' +
      '<td>' + t.demand + '</td><td>' + esc(totalCurrent) + '</td><td>—</td>' +
      '<td>' + t.requiredTeachers + '</td>' +
      '<td>عجز ' + t.deficitTeachers + ' / فائض ' + t.surplusTeachers + '</td></tr>';
    return thirdNote +
      '<div class="table-wrap staffing-wrap"><table class="staffing-table">' +
      '<colgroup><col style="width:22%"><col style="width:16%"><col style="width:14%">' +
      '<col style="width:20%"><col style="width:12%">' +
      '<col style="width:16%"></colgroup><thead>' + head +
      '</thead><tbody>' + body + total + '</tbody></table></div>';
  }

  function gridHTML(opts) {
    var periods = periodsArray(App.state);
    var maxP = Math.max.apply(null, periods);
    // Grade colour (Mahmoud 2026-12-27, photo): in the section
    // label cell alone (5/1, no word «شعبة») and in the column
    // headers — never filling the lesson cells.
    var singleGrade = opts.rows.length === 1 && opts.rows[0].classId
      ? gradeClass(opts.rows[0].classId) : '';
    var head = '<tr><th class="start' + singleGrade + '">' +
      esc(opts.corner || '') + '</th><th class="' +
      singleGrade.trim() + '">اليوم</th>' +
      Array.from({ length: maxP }, function (_, i) {
        return '<th class="' + singleGrade.trim() + '">الحصة ' +
          (i + 1) + '</th>';
      }).join('') + '</tr>';
    // Rows are per entity; each entity spans all days as sub-rows,
    // with the day shown in the first column of each sub-row group
    // via opts.dayLabel when provided.
    var html = '<div class="table-wrap"><table class="tt-grid"><thead>' + head + '</thead><tbody>';
    opts.rows.forEach(function (row) {
      DAY_DEFS.forEach(function (d, di) {
        html += '<tr>';
        if (di === 0) html += '<td class="day-head' +
          (row.classId ? gradeClass(row.classId) : '') +
          '" rowspan="' + DAY_DEFS.length + '">' + esc(row.label) + '</td>';
        html += '<td class="day-head day-sep">' + esc(d.name) + '</td>';
        for (var p = 1; p <= maxP; p++) {
          if (p > periods[di]) { html += '<td class="cell empty-cell day-sep-row">—</td>'; continue; }
          var cell = row.lookup(di, p);
          html += opts.cellHTML(cell, { index: di, id: d.id, name: d.name }, p, row);
        }
        html += '</tr>';
      });
    });
    return html + '</tbody></table></div>';
  }
  function cellLookup(cells, matchFn) {
    var map = {};
    // First cell wins, as in Excel/core (bundle C15): print and
    // grids must not disagree on a conflicting slot.
    cells.forEach(function (c) {
      if (matchFn(c) && !map[c.day + ':' + c.period])
        map[c.day + ':' + c.period] = c;
    });
    return function (day, period) { return map[day + ':' + period] || null; };
  }
  function emptyFreeCellHTML(free, attrs) {
    var a = attrs ? ' ' + attrs : '';
    if (!free || free.visible === false || !free.label)
      return '<td class="cell empty-cell"' + a + '>فارغة</td>';
    return '<td class="cell free-cell"' + freeCellStyle(free) + a +
      ' title="تفريغ: ' + esc(free.label) + '">' +
      '<span class="free-label">' + esc(free.fullDay ? free.label : free.short) + '</span></td>';
  }
  function defaultCellHTML(cell, opts) {
    opts = opts || {};
    if (!cell) return emptyFreeCellHTML(opts.free);
    var free = opts.free || freeInfoAt(cell.teacherId, cell.day, cell.period, cell.subject);
    if (free && (free.visible === false || !free.label)) free = null;
    // Lesson cells stay neutral; the grade colour lives in the
    // section label and column headers (Mahmoud 2026-12-27).
    var cls = 'cell' + (free ? ' free-cell' : '') + (cell.formal ? ' formal' : '') + (cell.status ? ' ' + cell.status : '');
    var attrs = opts.attrs ? ' ' + opts.attrs : '';
    var who = opts.who != null ? opts.who : displayTeacherName(cell.teacherId);
    var extra = cell.status === 'cover' ? ' (احتياط)' : cell.status === 'swap' ? ' (تبديل)' : cell.status === 'cancel' ? ' (ملغاة)' : '';
    var fullSubject = canonicalSubject(cell.subject || 'حصة');
    return '<td class="' + cls + '"' + (free ? freeCellStyle(free) : '') + attrs +
      ' title="' + esc(fullSubject + (cell.note ? ' — ' + cell.note : '') + (free ? ' — تفريغ: ' + free.label : '')) + '">' +
      '<span class="subject">' + esc(subjectAbbreviation(fullSubject)) + extra + '</span>' +
      '<span class="who">' + esc(who) + (cell.formal ? ' • مجموعة' : '') + '</span>' +
      (free ? '<span class="cell-tag free-tag">' + esc(free.label) + '</span>' : '') + '</td>';
  }

  /* ---------------- init ---------------- */
  function init(opts) {
    opts = opts || {};
    var draft = SELFTEST ? null : loadDraft();
    if (SELFTEST) App.state = selfTestState();
    if (draft) {
      App.state = draft.state;
      App.meta.draftSavedAt = draft.savedAt;
      App.meta.draftBaseSavedAt = draft.savedAt;
      App.meta.fileMeta = draft.fileMeta;
      App.meta.fileName = draft.fileName;
    } else if (!SELFTEST) {
      App.state = defaultState();
    }
    if (!SELFTEST && draft && App.meta.droppedForeignCells > 0) {
      // Rewrite the draft now so the dropped foreign cells do not
      // stay retained in localStorage after the update.
      saveDraft();
      toast('نظّفت المسودة من ' + App.meta.droppedForeignCells +
        ' حصة من جدول بيانات المدرسة القديم كان مستورداً؛ جدول البوابة لا يُفترض صحيحاً، والنصاب يُحسب من خطة المواد في الخطوة 2. ولّد جدولاً جديداً عند الجاهزية.', 'warn');
      App.meta.droppedForeignCells = 0;
    }
    if (!SELFTEST && window.addEventListener) window.addEventListener('storage', function (e) {
      if (e.key !== DRAFT_KEY || !e.newValue) return;
      var d = loadDraft();
      if (!d || (App.meta.draftBaseSavedAt && d.savedAt &&
          new Date(d.savedAt) <= new Date(App.meta.draftBaseSavedAt))) return;
      /* Two tabs (Instinct review 2026-12-30 item 12,
         verified): a newer draft from another tab used to
         replace this tab's state wholesale, losing its
         unsaved work without a question. With local edits
         pending, keep this tab and warn; the draft write
         guard already refuses to overwrite the newer draft. */
      if (App.meta.localEdits || draftPending) {
        App.meta.draftConflict = true;
        renderStatus();
        toast('⚠️ حُفظت مسودة أحدث من تبويب آخر، ولم أعتمدها هنا حتى لا يضيع عمل هذا التبويب. أعد تحميل الصفحة لاعتمادها.', 'warn');
        return;
      }
      App.state = d.state;
      App.meta.draftSavedAt = d.savedAt;
      App.meta.draftBaseSavedAt = d.savedAt;
      App.meta.fileMeta = d.fileMeta; App.meta.fileName = d.fileName;
      // Without this, coreCall serves teacherLoads/chips from the pure
      // cache of the pre-import state: a vacancy move made in another
      // tab stays invisible here (no 🧩, stale load) though data has it.
      bumpStateVersion();
      App.emit('external-draft');
      toast('حُدّثت المسودة من تبويب آخر، فاعتمدت أحدث نسخة هنا حتى لا يضيع أي عمل.', 'warn');
    });
    if (opts.headerEl) mountHeader(opts.headerEl, opts);
    if (!SELFTEST) restoreHandle()
      .then(function () { return autoLinkPortal(); })
      .then(function () { renderStatus(); })
      .catch(function () { renderStatus(); });
    if (!core()) {
      toast('تنبيه: وحدة الجدول الأساسية (timetable-core.js) غير محمّلة؛ التوليد والترشيح والتصدير لن تعمل حتى توضع بجانب الصفحات.', 'warn');
    }
    renderStatus();
    return App.state;
  }

  /* ---------------- public surface ---------------- */
  App.$ = $; App.$all = $all; App.esc = esc; App.clone = clone; App.uid = uid;
  App.num = num; App.isObj = isObj; App.asArray = asArray; App.splitList = splitList;
  App.fmtTime = fmtTime; App.todayISO = todayISO; App.dayIndexOfDate = dayIndexOfDate;
  App.weekIdOfDate = weekIdOfDate;
  App.weekIdentityOfDate = weekIdentityOfDate; App.days = days; App.dayKey = dayKey; App.dayName = dayName;
  App.classLabel = classLabel; App.classIdOf = classIdOf;
  App.normalizeClass = normalizeClass; App.classInfo = classInfo; App.normalizeTeacher = normalizeTeacher;
  App.normalizeCells = normalizeCells; App.normalizeCell = normalizeCell;
  App.planEntries = planEntries; App.writePlan = writePlan;
  App.planMatrix = planMatrix; App.writePlanMatrix = writePlanMatrix;
  App.thirdLanguage = thirdLanguage; App.gradesPresent = gradesPresent;
  App.previewThirdLanguage = previewThirdLanguage;
  App.planFixSuggestion = planFixSuggestion; App.planForClass = planForClass;
  App.periodsArray = periodsArray; App.writePeriods = writePeriods;
  App.rankingMode = rankingMode; App.writeRanking = writeRanking;
  App.teacherLoads = teacherLoads; App.errorList = errorList; App.resultOk = resultOk;
  App.flushDraft = flushDraft; App.stateVersion = function () { return stateVersion; };
  /* Persist the unapproved duty-counts draft without emitting a
     re-render (audit 2026-12-30): +/- edits update one cell in
     the DOM; a full update would rebuild the counts table and
     lose his place. The draft rides in state.duties.quotaDraft,
     so localStorage, timetable.json and backups carry it. */
  App.persistQuotaDraft = function (draft) {
    if (!App.state) return;
    /* Counts-draft edits are local work too: without this a
       newer draft from another tab was adopted over them
       silently (pre-upload audit 2026-12-31). */
    App.meta.localEdits = true;
    App.state.duties = dutiesOf(App.state);
    App.state.duties.quotaDraft = draft ? clone(draft) : null;
    App.state.updatedAt = new Date().toISOString();
    bumpStateVersion();
    scheduleSaveDraft();
  };
  App.core = core; App.coreCall = coreCall;
  App.toast = toast; App.modal = modal; App.confirm = confirmDialog;
  App.init = init; App.renderStatus = renderStatus; App.mountHeader = mountHeader;
  App.importFromPortal = importFromPortal; App.exportToPortal = exportToPortal;
  App.portalExportPreview = portalExportPreview;
  App.exportTimetableExcel = exportTimetableExcel; App.exportReserveExcel = exportReserveExcel;
  App.exportSheetsToExcel = exportSheetsToExcel; App.normalizeSheets = normalizeSheets;
  App.printPage = printPage; App.toggleFullscreen = toggleFullscreen;
  App.openPrintDesigner = openPrintDesigner; App.designedPrintHTML = designedPrintHTML;
  App.printDesignedInPage = printDesignedInPage; App.printDuties = printDuties;
  App.dutiesPrintHTML = dutiesPrintHTML;
  App.timingOf = timingOf; App.buildTiming = buildTiming; App.periodTimeLabel = periodTimeLabel;
  App.dutiesOf = dutiesOf; App.autoAssignDuties = autoAssignDuties;
  App.holdDraftState = holdDraftState;
  App.releaseDraftHold = releaseDraftHold;
  App.dutyPlacesForPeriod = dutyPlacesForPeriod; App.dutyPeople = dutyPeople;
  App.dutyPersonName = dutyPersonName;
  App.shortTeacherName = shortTeacherName; App.displayTeacherName = displayTeacherName;
  App.mergeFreeRuns = mergeFreeRuns;
  App.dutyPeriodTime = dutyPeriodTime; App.teacherDuties = teacherDuties;
  App.activitySubjects = activitySubjects; App.previewActivitySubjects = previewActivitySubjects;
  App.previewOfficialPlan = function (state, activity, third) {
    var r = coreCall('previewOfficialPlan', [state, activity, third]);
    return (!r.missing && !r.error) ? r.value : null;
  };
  App.redistributeActivitySubjects = function (settings) {
    var r = coreCall('redistributeActivitySubjects', [settings]);
    return (!r.missing && !r.error && r.value) ? r.value : settings;
  };
  App.generationMode = function (state) {
    var r = coreCall('generationModeOf', [state || App.state]);
    return (!r.missing && !r.error && r.value) ? r.value
      : (state && state.config && state.config.generationMode === 'fresh'
        ? 'fresh' : 'update');
  };
  App.syncPlanFromActivityThird = function (state) {
    var r = coreCall('syncPlanFromActivityThird', [state]);
    return (!r.missing && !r.error && r.value) ? r.value : state;
  };
  App.applyPlanCellEdit = function (state, subject, grade, classes, value) {
    var r = coreCall('applyPlanCellEdit', [state, subject, grade, classes, value]);
    return (!r.missing && !r.error && r.value) ? r.value : state;
  };
  App.officialPlanProblems = function (activity, third) {
    var r = coreCall('officialPlanProblems', [activity, third]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  };
  App.defaultChosenSections = function (classes, current, periods, fallback) {
    var r = coreCall('defaultChosenSections', [classes, current, periods, fallback]);
    if (!r.missing && !r.error && r.value) return r.value;
    return Array.isArray(current)
      ? { sections: current.slice(), sectionPeriods: clone(periods || {}) }
      : { sections: asArray(classes).map(String), sectionPeriods: {} };
  };
  App.dedupeWarnings = function (warnings) {
    var r = coreCall('dedupeWarnings', [warnings]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value
      : asArray(warnings).filter(function (w, i, a) { return a.indexOf(w) === i; });
  };
  App.planCellSectionValues = function (state, subject, grade) {
    var r = coreCall('planCellSectionValues', [state, subject, grade]);
    return (!r.missing && !r.error && r.value) ? r.value
      : { values: [], byClass: {}, mixed: false };
  };
  App.officialPlanSectionDiff = function (before, after) {
    var r = coreCall('officialPlanSectionDiff', [before, after]);
    return (!r.missing && !r.error && r.value) ? r.value
      : { rows: [], hasDifferences: false, differingClasses: [] };
  };
  App.isGroupTeacher = function (t) {
    var r = coreCall('isGroupTeacher', [t]);
    return (!r.missing && !r.error) ? !!r.value : false;
  };
  App.groupTeachersView = function (state) {
    var r = coreCall('groupTeachersView', [state || App.state]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  };
  App.planSectionGroups = planSectionGroups;
  App.gradeColor = gradeColor; App.gradeClass = gradeClass;
  App.freeCellsForTeacher = freeCellsForTeacher; App.freeInfoAt = freeInfoAt;
  App.freeLegendHTML = freeLegendHTML; App.emptyFreeCellHTML = emptyFreeCellHTML;
  App.normalizePhone = normalizePhone; App.coverWhatsApp = coverWhatsApp; App.qrSVG = qrSVG;
  App.downloadBlob = downloadBlob;
  App.loadDummyData = loadDummyData; App.dummyState = dummyState; App.saveToJsonFile = saveToJsonFile;
  App.runSelfTest = runSelfTest; App.selfTestState = selfTestState;
  App.isSelfTest = function () { return SELFTEST; };
  App.linkJsonFile = linkJsonFile; App.loadFromJsonFile = loadFromJsonFile;
  App.teacherRowsData = teacherRowsData; App.teacherRowsHTML = teacherRowsHTML;
  App.mergeFreeRuns = mergeFreeRuns; App.freeCellStyle = freeCellStyle;
  App.staffingNeedsData = staffingNeedsData; App.staffingNeedsHTML = staffingNeedsHTML;
  App.vacancyPlanAdjustments = function (state) {
    var r = coreCall('vacancyPlanAdjustments', [state]);
    return (!r.missing && !r.error && isObj(r.value)) ? r.value : {};
  };
  App.vacancyPlanNotes = function (state) {
    var r = coreCall('vacancyPlanNotes', [state]);
    return (!r.missing && !r.error && Array.isArray(r.value)) ? r.value : [];
  };
  App.canonicalSubject = canonicalSubject; App.canonicalSubjects = canonicalSubjects;
  App.subjectAbbreviation = subjectAbbreviation; App.subjectAbbreviations = subjectAbbreviations;
  App.gridHTML = gridHTML; App.cellLookup = cellLookup; App.defaultCellHTML = defaultCellHTML;
  App.TEACHER_TYPES = TEACHER_TYPES; App.teacherTypeOf = teacherTypeOf;
  App.sortTeachersForDisplay = sortTeachersForDisplay;
  App.ROLES = ROLES; App.DEFAULT_PLAN = DEFAULT_PLAN; App.PORTAL_SUBJECTS = PORTAL_SUBJECTS; App.DAY_DEFS = DAY_DEFS;
  App.THIRD_LANGUAGES = THIRD_LANGUAGES; App.DEFAULT_THIRD_LANGUAGE = DEFAULT_THIRD_LANGUAGE;
  App.ensureShape = ensureShape; App.defaultState = defaultState;
  App.build = APP_BUILD;

  window.RaziTTApp = App;
})();
