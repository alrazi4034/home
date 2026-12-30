/*
 * timetable-core.js — Al-Razi School timetable & cover (احتياط) core engine.
 * Plain JS: works in the browser as global `TT` and in Node via module.exports.
 * No dependencies. All functions are pure w.r.t. the passed `state`
 * (they never mutate it; proposals/edits return new objects for approval).
 *
 * State shape (shared contract):
 * {version:1, updatedAt, config:{maxLoad,targetLoad,plan,planByGrade,thirdLanguage,
 *             periodsPerDay,ranking},  // plan = legacy/base row; planByGrade
 *             {grade:{subject:count}} is authoritative when present
 *  classes:['51',...] (51 = grade 5 / section 1),
 *  teachers:[{id,name,dept,subjects:[],classes:[],maxLoad:null|number,role:'',
 *             vacancyEligible:bool,formalLessons:[{day,period,classId,label}]}],
 *  freeConditions:[{id,scope:'dept'|'depts'|'teacher'|'subject',targets:[],days:[0-4],periods:[1-8],reason:'الانتداب'|'اجتماع القسم'|'اجتماع المنسقين'|'أخرى',reasonOther:''}], // named reason + written text show; blank أخرى shows nothing but still blocks
 *  vacancy:{subject:'',total:0,allocations:{teacherId:count},reducedPlan:null|{classId:count}},
 *  loadAdjustments:{teacherId:delta},
 *  timetable:{cells:[{day,period,classId,subject,teacherId}],generatedAt,complete,unplaced:[],seed,manuallyEdited},
 *  timetableBackups:[{ref:'TT-YYYYMMDD-01',kind:'generation'|'manual',name,note,savedAt,cells,unplaced,complete,generatedAt,seed,qualityOverall,mode,periodsPerDay}],
 *  absence:{records:[{id,date,weekId,teacherId,day,periods:'all'|[n]}],
 *           cancellations:[{id,date,weekId,day,classId,periods:[n]}],
 *           events:[{id,date,weekId,type:'cover'|'swap'|'cancel',day,period,classId,subject,
 *                    absentTeacherId,coverTeacherId,
 *                    swapWith:null|{teacherId,day,period,classId,subject}}]}}
 *
 * Semantics worth knowing:
 * - Formal (group/support) lessons are parallel indicators only: they never count
 *   toward the 36 class lessons, teacher teaching load, or cover generation, and
 *   they do NOT block their teacher from one cover at the same slot (a real lesson
 *   or an approved cover/swap at that slot does block a second one).
 * - Vacancy allocations first absorb otherwise-unassigned plan lessons of the
 *   vacancy subject; any remainder is added as extra vacancy lessons spread over
 *   the allocated teacher's classes (or vacancy.classes if provided).
 * - A swap event means: coverTeacherId (== swapWith.teacherId) teaches the absent
 *   teacher's lesson at (day,period,classId), and the absent teacher teaches
 *   swapWith's lesson at (swapWith.day,swapWith.period,swapWith.classId).
 *   It is shown on both days but counted once in reports.
 */
(function (root, factory) {
  var api = factory();
  // Worker source built from the core factory text itself, so the
  // generation worker runs identically from file:// and http:// —
  // importScripts(coreUrl) inside a Blob fails with NetworkError
  // when the page is opened directly from its folder (Claude
  // review 2, item 6, verified in Chrome).
  api.coreWorkerSource = function () {
    return 'var TT=(' + factory.toString() + ')();' +
      'onmessage=function(e){try{postMessage({ok:true,' +
      'result:e.data.action==="waive"?TT.waiveAndComplete(e.data.state,e.data.result,{seed:e.data.seed}):e.data.action==="diagnose"?TT.diagnoseCompletionBlocker(e.data.state,e.data.result,{seed:e.data.seed}):TT.generateMulti(e.data.state,Object.assign({seed:e.data.seed},e.data.opts||{}))});' +
      '}catch(err){postMessage({ok:false,error:String(err&&' +
      'err.message||err)});}};';
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TT = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* =====================================================================
   * CONFIG — EDITABLE DEFAULTS (عدّل القيم الافتراضية هنا)
   * These are only starting defaults (ministry plan / max load). The live
   * values live in state.config and can be changed from settings without
   * touching this file; edit here only to change the factory defaults.
   * ===================================================================== */
  var CONFIG = {
    DAYS: ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'],
    periodsPerDay: [8, 8, 8, 8, 4],           // Mon-Thu 8, Fri 4  => 36/week
    // Exact subject labels used by بوابة الرازي (screenshot, 2026-12-16).
    portalSubjects: [
      'التربية الاسلامية', 'اللغة العربية', 'اللغة الانجليزية', 'اللغة الفرنسية',
      'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية',
      'الرياضيات', 'العلوم', 'الدراسات الاجتماعية', 'الذكاء الاصطناعي والتكنولوجيا',
      'التربية الرياضية', 'مدرب الجيوجتسو', 'الفنون السمعية', 'الدراما', 'الفنون البصرية', 'مصادر التعلم', 'معلم التربية الخاصة', 'ريادة'
    ],
    // Optional third language (اللغة الثالثة): ministry plan 2026/2027 for
    // schools teaching one. Custom names are allowed in settings too.
    thirdLanguages: ['اللغة الفرنسية', 'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية'],
    defaultThirdLanguage: {
      enabled: false, language: 'اللغة الفرنسية', grades: [6, 7, 8],
      periods: { '5': 2, '6': 2, '7': 2, '8': 2 },
      // sections: null = whole chosen grades; array = only these sections
      // (advanced exception). sectionPeriods: {classId: n} per-section count.
      sections: null, sectionPeriods: {}
    },
    defaultPlan: {                            // weekly lessons per class (sum 36)
      'التربية الاسلامية': 3,
      'اللغة العربية': 5,
      'الدراسات الاجتماعية': 3,
      'اللغة الانجليزية': 6,
      'اللغة الفرنسية': 0,
      'اللغة الصينية': 0,
      'اللغة الاسبانية': 0,
      'اللغة اليابانية': 0,
      'الرياضيات': 7,
      'العلوم': 6,
      'الذكاء الاصطناعي والتكنولوجيا': 2,
      'التربية الرياضية': 2,
      'الفنون السمعية': 2,
      'الدراما': 0,
      'الفنون البصرية': 0,
      'مصادر التعلم': 0,
      'معلم التربية الخاصة': 0,
      'مدرب الجيوجتسو': 0
    },
    defaultMaxLoad: 25,                       // default weekly max teaching load
    defaultTargetLoad: 20,                    // fair/target load for staffing needs
    defaultRanking: 'fairest',                // الأعدل إجمالاً (Mahmoud 2026-12-24, no dropdown)
    // Optional activity subjects (مواد النشاط): school picks which are
    // taught and their total periods per section (default 2).
    defaultActivitySubjects: { enabled: true, subjects: ['الفنون السمعية'], total: 2, periods: { 'الفنون السمعية': 2 }, sections: {}, sectionPeriods: {} }
  };
  /* ======================= end of CONFIG ======================= */

  // ---------- small helpers ----------
  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function num(x, d) { var n = Number(x); return isFinite(n) ? n : (d || 0); }
  function key3(a, b, c) { return a + '|' + b + '|' + c; }
  function mulberry32(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function teachersOf(state) { return arr(state && state.teachers); }
  function teacherById(state, id) {
    var ts = teachersOf(state);
    for (var i = 0; i < ts.length; i++) if (String(ts[i].id) === String(id)) return ts[i];
    return null;
  }
  function teacherName(state, id) { var t = teacherById(state, id); return t ? t.name : String(id == null ? '' : id); }

  /* ---------- portal subject names + smart adaptation ---------- */
  var SUBJECT_ALIASES = {
    'التربية الاسلامية': ['تربية إسلامية','تربية اسلامية','إسلامية','اسلامية','دين','التربية الإسلامية','islamic','islamic education','religion'],
    'اللغة العربية': ['لغة عربية','العربية','عربي','اللغة العربيه','arabic','arabic language'],
    'اللغة الانجليزية': ['لغة إنجليزية','لغة انجليزية','إنجليزية','انجليزية','الإنجليزية','الانجليزية','english','english language'],
    'اللغة الفرنسية': ['لغة فرنسية','فرنسية','الفرنسية','فرنسي','french','french language','français','francais'],
    'اللغة الصينية': ['لغة صينية','صينية','الصينية','صيني','chinese','chinese language','mandarin'],
    'اللغة الاسبانية': ['لغة اسبانية','لغة إسبانية','اسبانية','إسبانية','الاسبانية','الإسبانية','اسباني','إسباني','spanish','spanish language','español','espanol'],
    'اللغة اليابانية': ['لغة يابانية','يابانية','اليابانية','ياباني','japanese','japanese language'],
    'الرياضيات': ['رياضيات','حساب','math','maths','mathematics'],
    'العلوم': ['علوم','science','sciences'],
    'الدراسات الاجتماعية': ['اجتماعيات','اجتماعيات/تربية أخلاقية','تربية أخلاقية','التربية الأخلاقية','دراسات اجتماعية','الاجتماعيات','social','social studies'],
    'الذكاء الاصطناعي والتكنولوجيا': ['ذكاء اصطناعي وتكنولوجيا','ذكاء اصطناعي','تكنولوجيا','حاسوب','حاسوب/تكنولوجيا','كمبيوتر','تقنية المعلومات','ai','artificial intelligence','technology','computer','ict'],
    'التربية الرياضية': ['تربية رياضية','رياضة','الرياضة','بدنية','التربية البدنية','pe','physical education','sport','sports'],
    'الفنون السمعية': ['فنون','الفنون','فنون سمعية','موسيقى','الموسيقى','art','arts','music'],
    'الدراما': ['دراما','مسرح','المسرح','drama','theatre','theater'],
    'معلم التربية الخاصة': ['تربية خاصة','التربية الخاصة','معلم تربية خاصة','احتياجات خاصة','special education','special needs','sen'],
    'الفنون البصرية': ['فنية','تربية فنية','التربية الفنية','رسم','فنون بصرية','art education','visual arts'],
    'مصادر التعلم': ['مصادر','اختصاصي مصادر التعلم','اختصاصي مصادر','معلم مصادر','مركز مصادر التعلم','learning resources'],
    'مدرب الجيوجتسو': ['جيوجتسو','جيوجيتسو','الجيوجتسو','الجيوجيتسو','مدرب جيوجيتسو','جوجيتسو','jiujitsu','jiu-jitsu','jujitsu']
  };
  function normalizeSubjectName(value) {
    return String(value == null ? '' : value).trim().toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/[\/_\\|()[\]{}:;,.،؛\-–—+]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function stripAl(normalized) {
    return normalized.split(' ').map(function (w) {
      return w.length > 3 && w.indexOf('ال') === 0 ? w.slice(2) : w;
    }).join(' ');
  }
  function levenshtein(a, b) {
    var prev = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  var SUBJECT_LOOKUP = {};
  CONFIG.portalSubjects.forEach(function (canonical) {
    [canonical].concat(SUBJECT_ALIASES[canonical] || []).forEach(function (alias) {
      var n = normalizeSubjectName(alias);
      SUBJECT_LOOKUP[n] = canonical;
      SUBJECT_LOOKUP[stripAl(n)] = canonical;
    });
  });
  /*
   * matchSubject(input) -> {input, subject, matched, method, score}
   * Exact/alias after Arabic normalization first, then nearest-name fuzzy
   * match. Unmatched labels are kept verbatim (never dropped).
   */
  var MATCH_SUBJECT_CACHE = {};
  function matchSubject(input) {
    var cacheKey = String(input == null ? '' : input);
    if (Object.prototype.hasOwnProperty.call(MATCH_SUBJECT_CACHE, cacheKey))
      return MATCH_SUBJECT_CACHE[cacheKey];
    var result = matchSubjectCompute(input);
    MATCH_SUBJECT_CACHE[cacheKey] = result;
    return result;
  }
  function matchSubjectCompute(input) {
    var original = String(input == null ? '' : input).trim();
    if (!original) return { input: original, subject: '', matched: false, method: 'empty', score: 0 };
    if (CONFIG.portalSubjects.indexOf(original) >= 0)
      return { input: original, subject: original, matched: true, method: 'exact', score: 1 };
    var n = normalizeSubjectName(original), stripped = stripAl(n);
    var hit = SUBJECT_LOOKUP[n] || SUBJECT_LOOKUP[stripped];
    if (hit) return { input: original, subject: hit, matched: true, method: 'alias', score: 1 };
    // Generic «لغة ثالثة» resolves to the chosen language at state level
    // (resolveSubject); here it is kept as its own canonical label.
    if (stripped === 'لغه ثالثه' || stripped === 'لغه ثالثة' || n === 'third language')
      return { input: original, subject: 'اللغة الثالثة', matched: true, method: 'generic-third', score: 1 };
    // Token containment: e.g. "معلم اللغة العربية للصف الخامس".
    var best = null, bestScore = 0;
    CONFIG.portalSubjects.forEach(function (canonical) {
      [canonical].concat(SUBJECT_ALIASES[canonical] || []).forEach(function (alias) {
        var a = stripAl(normalizeSubjectName(alias));
        if (!a) return;
        var score = 0;
        if (stripped === a) score = 1;
        else if ((' ' + stripped + ' ').indexOf(' ' + a + ' ') >= 0) score = 0.92;
        else {
          var dist = levenshtein(stripped, a);
          score = 1 - dist / Math.max(stripped.length, a.length, 1);
        }
        if (score > bestScore) { bestScore = score; best = canonical; }
      });
    });
    if (best && bestScore >= 0.72)
      return { input: original, subject: best, matched: true, method: 'fuzzy', score: Math.round(bestScore * 100) / 100 };
    return { input: original, subject: original, matched: false, method: 'unmatched', score: Math.round(bestScore * 100) / 100 };
  }
  function canonicalSubject(input) { return matchSubject(input).subject; }
  // Display-only abbreviations for tables/grids (full names stay canonical).
  var SUBJECT_ABBREVIATIONS = {
    'التربية الاسلامية': 'إسلامية',
    'اللغة العربية': 'عربية',
    'اللغة الانجليزية': 'إنجليزية',
    'اللغة الفرنسية': 'فرنسية',
    'اللغة الصينية': 'صينية',
    'اللغة الاسبانية': 'إسبانية',
    'اللغة اليابانية': 'يابانية',
    'اللغة الثالثة': 'لغة ثالثة',
    'الرياضيات': 'رياضيات',
    'العلوم': 'علوم',
    'الدراسات الاجتماعية': 'اجتماعية',
    'الذكاء الاصطناعي والتكنولوجيا': 'AIT',
    'التربية الرياضية': 'رياضية',
    'الفنون السمعية': 'فنون',
    'الدراما': 'دراما',
    'الفنون البصرية': 'بصرية',
    'مصادر التعلم': 'مصادر',
    'معلم التربية الخاصة': 'تربية خاصة',
    'مدرب الجيوجتسو': 'جيوجتسو',
    'ريادة': 'ريادة'
  };
  function subjectAbbreviation(input) {
    var canonical = canonicalSubject(input);
    return SUBJECT_ABBREVIATIONS[canonical] || canonical;
  }
  function canonicalSubjects(list) {
    var seen = {}, out = [];
    arr(list).forEach(function (x) {
      var c = canonicalSubject(x);
      if (c && !seen[c]) { seen[c] = 1; out.push(c); }
    });
    return out;
  }
  function teacherHasSubject(teacher, subject) {
    var target = canonicalSubject(subject);
    return arr(teacher && teacher.subjects).some(function (x) { return canonicalSubject(x) === target; });
  }

  /* ---------- display order, teacher types, manual teachers ---------- */
  // الأساسيات أولاً، ثم AIT والرياضية وتحتها الجيوجتسو، ثم الأنشطة
  // المتوفرة فعلياً، وأخيراً مصادر التعلم والتربية الخاصة.
  var SUBJECT_DISPLAY_ORDER = [
    'التربية الاسلامية', 'اللغة العربية', 'اللغة الانجليزية',
    'الدراسات الاجتماعية', 'الرياضيات', 'العلوم',
    'اللغة الفرنسية', 'اللغة الصينية', 'اللغة الاسبانية', 'اللغة اليابانية', 'اللغة الثالثة',
    'الذكاء الاصطناعي والتكنولوجيا', 'التربية الرياضية', 'مدرب الجيوجتسو',
    'الفنون السمعية', 'الدراما', 'الفنون البصرية',
    'مصادر التعلم', 'معلم التربية الخاصة', 'ريادة'
  ];
  var ACTIVITY_SUBJECTS = ['الفنون السمعية', 'الدراما', 'الفنون البصرية'];
  var SUPPORT_SUBJECTS = ['معلم التربية الخاصة', 'مصادر التعلم', 'مدرب الجيوجتسو'];
  var TEACHER_TYPES = [
    { value: 'basic', label: 'أساسي' },
    { value: 'delegated', label: 'معلم منتدب' },
    { value: 'group', label: 'مجموعات' },
    { value: 'reserve', label: 'احتياط' },
    { value: 'special', label: 'معلم تربية خاصة' },
    { value: 'resources', label: 'اختصاصي مصادر تعلم' },
    { value: 'jiujitsu', label: 'مدرب جيوجتسو' }
  ];
  var GROUP_TEACHER_TYPES = ['group', 'special', 'resources', 'jiujitsu'];
  function subjectDisplayRank(subject) {
    var i = SUBJECT_DISPLAY_ORDER.indexOf(canonicalSubject(subject));
    return i < 0 ? SUBJECT_DISPLAY_ORDER.length : i;
  }
  function sortSubjectsForDisplay(subjects) {
    return arr(subjects).slice().sort(function (a, b) {
      return subjectDisplayRank(a) - subjectDisplayRank(b) ||
        String(a).localeCompare(String(b));
    });
  }
  // Activity subjects with no teacher in the data are hidden from display
  // (the school is given only some of the activity teachers).
  function visibleSubjectsForDisplay(state, subjects) {
    var teachers = teachersOf(state);
    return sortSubjectsForDisplay(subjects).filter(function (subject) {
      var c = canonicalSubject(subject);
      if (ACTIVITY_SUBJECTS.indexOf(c) < 0) return true;
      return teachers.some(function (t) {
        return teacherHasSubject(t, c) || canonicalSubject(t.dept || '') === c;
      });
    });
  }
  function teacherTypeOf(teacher) {
    /* Type comes from the «نوع المعلم» field ONLY (Mahmoud
       2026-12-29): his file writes أساسي، معلم منتدب، مجموعات،
       احتياط. Never infer it from subject, dept or role — a
       subject named «احتياط» must not make a basic teacher a
       reserve teacher, nor the reverse. Internal values from
       older saves (basic/delegated/reserve/special/resources/
       jiujitsu) stay readable; legacy 'support' is مجموعات. */
    var raw = String((teacher && (teacher.teacherType || teacher.type)) || '')
      .trim().replace(/[ً-ٰٟ]/g, '')
      .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
    var aliases = {
      basic: 'basic', subject: 'basic', 'اساسي': 'basic',
      'معلم اساسي': 'basic', 'معلم ماده': 'basic',
      delegated: 'delegated', 'معلم منتدب': 'delegated',
      'منتدب': 'delegated', 'معلم منتدب جزئيا': 'delegated',
      group: 'group', support: 'group', 'مجموعات': 'group',
      'مجموعه': 'group', 'معلم مجموعات': 'group',
      reserve: 'reserve', 'احتياط': 'reserve',
      'معلم احتياط': 'reserve', 'معلم احتياطي': 'reserve',
      'احتياطي': 'reserve', 'احتياط عام': 'reserve',
      special: 'special', 'معلم تربيه خاصه': 'special',
      'تربيه خاصه': 'special',
      resources: 'resources', 'اختصاصي مصادر تعلم': 'resources',
      'مصادر تعلم': 'resources',
      jiujitsu: 'jiujitsu', 'مدرب جيوجتسو': 'jiujitsu',
      'مدرب جيوجيتسو': 'jiujitsu', 'جيوجتسو': 'jiujitsu'
    };
    return aliases[raw] || 'basic';
  }
  function isGroupTeacher(teacher) {
    return GROUP_TEACHER_TYPES.indexOf(teacherTypeOf(teacher)) >= 0;
  }
  /* رائد الصف: stored as the portal writes it ('5/1' or '51'); normalized
     to a class code for matching. Editing it in the teachers table keeps
     one homeroom teacher per section. */
  function normalizeHomeroomClass(value, classes) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    var m = raw.match(/^(\d+)\s*\/\s*(\d+)$/);
    var code = m ? String(Number(m[1]) * 10 + Number(m[2])) : '';
    if (!code) {
      var codes = parseClassCodes(raw);
      code = codes.length === 1 ? codes[0] : '';
    }
    if (!code) return '';
    var list = arr(classes).map(String);
    return !list.length || list.indexOf(code) >= 0 ? code : code;
  }
  function homeroomTeacherForClass(state, classId) {
    var classes = arr(state && state.classes);
    return teachersOf(state).filter(function (t) {
      return normalizeHomeroomClass(t.homeroom || t.classTeacherOf, classes) ===
        String(classId);
    })[0] || null;
  }
  function homeroomConstraintOf(state) {
    var c = constraintsOf(state).filter(function (x) {
      return x.key === 'homeroomLessons';
    })[0];
    return c && c.enabled ? c : null;
  }
  // «إن أمكن» homeroom is a preference only: no load reserve, no fixed
  // cell, no hard repair target. Only mandatory reserves/forces.
  function homeroomMandatoryOf(state) {
    var c = homeroomConstraintOf(state);
    return c && c.priority === 'mandatory' ? c : null;
  }
  function homeroomSlotValid(state, c) {
    if (!c) return false;
    var ppd = configOf(state).periodsPerDay;
    return c.day >= 0 && c.day < ppd.length &&
      c.period >= 1 && c.period <= num(ppd[c.day]);
  }
  // The homeroom teacher's first subject (مادته الأولى): the lesson at the
  // chosen slot is an ordinary lesson of that subject for his section,
  // counted inside the subject's plan quota — no separate «ريادة» lesson.
  function homeroomSubjectOf(teacher) {
    if (!teacher) return '';
    var subs = canonicalSubjects(teacher.subjects);
    return subs[0] || canonicalSubject(teacher.dept || '');
  }
  function setHomeroomTeacher(state, teacherId, classId) {
    var teacher = teacherById(state, teacherId);
    if (!teacher) return { ok: false, error: 'معلم غير معروف: ' + teacherId };
    var code = classId ? normalizeHomeroomClass(classId, state.classes) : '';
    if (classId && !code) return { ok: false, error: 'شعبة ريادة غير معروفة: ' + classId };
    teachersOf(state).forEach(function (t) {
      if (code && String(t.id) !== String(teacherId) &&
          normalizeHomeroomClass(t.homeroom || t.classTeacherOf, state.classes) === code) {
        t.homeroom = ''; t.classTeacherOf = '';
      }
    });
    teacher.homeroom = code ? classLabel(code) : '';
    return { ok: true, teacherId: teacher.id, classId: code, homeroom: teacher.homeroom };
  }
  function teacherTypeLabel(teacher) {
    var type = teacherTypeOf(teacher);
    for (var i = 0; i < TEACHER_TYPES.length; i++)
      if (TEACHER_TYPES[i].value === type) return TEACHER_TYPES[i].label;
    return 'معلم أساسي';
  }
  function teacherDisplayRank(teacher) {
    var subs = canonicalSubjects(teacher && teacher.subjects);
    if (!subs.length && teacher && teacher.dept) subs = [canonicalSubject(teacher.dept)];
    if (!subs.length) return SUBJECT_DISPLAY_ORDER.length + 1;
    return Math.min.apply(null, subs.map(subjectDisplayRank));
  }
  function sortTeachersForDisplay(teachers) {
    return arr(teachers).slice().sort(function (a, b) {
      return teacherDisplayRank(a) - teacherDisplayRank(b) ||
        String(a.name || '').localeCompare(String(b.name || '')) ||
        String(a.id).localeCompare(String(b.id));
    });
  }
  // Add a teacher who is not in the portal. Manual teachers are saved in
  // timetable.json and take part in generation/cover like any other.
  function addManualTeacher(state, input) {
    input = input || {};
    state.teachers = teachersOf(state);
    var n = state.teachers.length + 1, id;
    do { id = 'manual-' + (n++); } while (teacherById(state, id));
    var subjects = canonicalSubjects(input.subjects || (input.subject ? [input.subject] : []));
    var teacher = {
      id: id,
      name: String(input.name || 'معلم مضاف يدوياً').trim() || 'معلم مضاف يدوياً',
      dept: canonicalSubject(input.dept || subjects[0] || ''),
      subjects: subjects,
      classes: arr(input.classes).map(String),
      classesManual: true, // chosen by hand; re-import must not replace them silently
      maxLoad: input.maxLoad != null && input.maxLoad !== '' ? num(input.maxLoad) : null,
      role: input.role || 'معلم',
      teacherType: input.teacherType || input.type || '',
      manual: true,
      vacancyEligible: input.vacancyEligible === true,
      homeroom: input.homeroom ? classLabel(normalizeHomeroomClass(input.homeroom, state.classes)) : '',
      formalLessons: []
    };
    teacher.teacherType = teacherTypeOf(teacher);
    var homeCode = teacher.homeroom
      ? normalizeHomeroomClass(teacher.homeroom, state.classes) : '';
    if (homeCode) state.teachers.forEach(function (t) {
      if (normalizeHomeroomClass(t.homeroom || t.classTeacherOf,
          state.classes) === homeCode) {
        t.homeroom = ''; t.classTeacherOf = '';
      }
    });
    state.teachers.push(teacher);
    return teacher;
  }
  function canonicalPlan(plan, third) {
    var out = {};
    CONFIG.portalSubjects.forEach(function (s) { out[s] = 0; });
    function add(name, count) {
      var c = resolveSubject(name, third);
      if (c) out[c] = (out[c] || 0) + Math.max(0, num(count));
    }
    if (Array.isArray(plan)) {
      plan.forEach(function (e) {
        if (!e) return;
        var name = typeof e === 'object' ? (e.subject || e.name || '') : e;
        var count = typeof e === 'object' ? num(e.count != null ? e.count : e.lessons) : 0;
        add(name, count);
      });
    } else if (plan && typeof plan === 'object') {
      Object.keys(plan).forEach(function (name) { add(name, plan[name]); });
    }
    return out;
  }

  /* ---------- third language (اللغة الثالثة) + per-grade plan matrix ---------- */
  function normalizeThirdLanguage(raw) {
    var d = CONFIG.defaultThirdLanguage;
    var t = raw && typeof raw === 'object' ? raw : {};
    var languageRaw = String(t.language || d.language).trim() || d.language;
    var m = matchSubject(languageRaw);
    // Known languages canonicalize; a custom name is kept verbatim.
    var language = (m.matched && m.subject !== 'اللغة الثالثة') ? m.subject : languageRaw;
    var grades = arr(t.grades).map(function (g) { return Math.floor(num(g)); })
      .filter(function (g, i, a) { return g > 0 && a.indexOf(g) === i; }).sort(function (a, b) { return a - b; });
    if (!arr(t.grades).length && t.grades == null) grades = d.grades.slice();
    var periods = {};
    [5, 6, 7, 8].concat(grades).forEach(function (g) {
      var v = t.periods && typeof t.periods === 'object' ? t.periods[g] : null;
      periods[g] = v == null ? 2 : Math.max(0, Math.floor(num(v)));
    });
    var sections = Array.isArray(t.sections)
      ? t.sections.map(String).filter(function (x, i, a) { return x && a.indexOf(x) === i; }) : null;
    if (sections && !sections.length) sections = null; // empty = all chosen grades
    var sectionPeriods = {};
    if (t.sectionPeriods && typeof t.sectionPeriods === 'object')
      Object.keys(t.sectionPeriods).forEach(function (c) {
        sectionPeriods[String(c)] = Math.max(0, Math.floor(num(t.sectionPeriods[c])));
      });
    return { enabled: !!t.enabled, language: language, grades: grades, periods: periods,
      sections: sections, sectionPeriods: sectionPeriods };
  }
  // Does the third language apply to this section? Chosen-sections mode
  // (advanced exception) overrides the whole-grade choice.
  function thirdAppliesToClass(third, classId) {
    var t = normalizeThirdLanguage(third);
    if (!t.enabled) return false;
    if (Array.isArray(t.sections)) return t.sections.indexOf(String(classId)) >= 0;
    return t.grades.indexOf(gradeOfClass(classId)) >= 0;
  }
  function thirdPeriodsForClass(third, classId) {
    var t = normalizeThirdLanguage(third);
    if (!thirdAppliesToClass(t, classId)) return 0;
    if (t.sectionPeriods[String(classId)] != null) return t.sectionPeriods[String(classId)];
    var g = gradeOfClass(classId);
    return Math.max(0, Math.floor(num(t.periods[g], 2)));
  }
  function thirdLanguageOf(state) {
    return normalizeThirdLanguage(state && state.config ? state.config.thirdLanguage : null);
  }
  // Resolve a subject label in state context: generic «لغة ثالثة» becomes the
  // chosen language when enabled; everything else canonicalizes normally.
  function resolveSubject(input, third) {
    var c = canonicalSubject(input);
    if (c === 'اللغة الثالثة') {
      var t = third ? normalizeThirdLanguage(third) : null;
      return t && t.enabled ? t.language : c;
    }
    return c;
  }
  function isThirdLanguageSubject(subject, third) {
    var c = canonicalSubject(subject);
    if (CONFIG.thirdLanguages.indexOf(c) >= 0 || c === 'اللغة الثالثة') return true;
    var t = third ? normalizeThirdLanguage(third) : null;
    return !!t && c === t.language;
  }
  function gradeOfClass(classId) {
    var s = String(classId == null ? '' : classId).trim();
    var m = s.match(/^(\d+)\s*\/\s*\d+$/);
    if (m) return Number(m[1]);
    if (/^\d{2,}$/.test(s)) return Number(s.slice(0, -1));
    return null;
  }
  // A section may be stored as code '62' or label '6/2' (portal/manual
  // entry variants). Matching must treat them as the same section, or
  // that section's lessons silently drop out of the teacher's load.
  function classCodeOf(v) {
    var s = String(v == null ? '' : v).trim();
    var m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
    return m ? String(Number(m[1]) * 10 + Number(m[2])) : s;
  }
  function teacherHasClass(teacher, classId) {
    return arr(teacher && teacher.classes).some(function (c) {
      return classCodeOf(c) === classCodeOf(classId);
    });
  }
  function gradesPresent(state) {
    var seen = {}, out = [];
    arr(state && state.classes).forEach(function (c) {
      var g = gradeOfClass(c);
      if (g != null && !seen[g]) { seen[g] = 1; out.push(g); }
    });
    // Also honour grades already stored in the matrix / third-language card.
    var cfg = (state && state.config) || {};
    if (cfg.planByGrade && typeof cfg.planByGrade === 'object')
      Object.keys(cfg.planByGrade).forEach(function (g) {
        g = Math.floor(num(g));
        if (g > 0 && !seen[g]) { seen[g] = 1; out.push(g); }
      });
    out.sort(function (a, b) { return a - b; });
    return out.length ? out : [5, 6, 7, 8];
  }
  function sectionsByGrade(state) {
    var out = {};
    arr(state && state.classes).forEach(function (c) {
      var g = gradeOfClass(c);
      if (g != null) out[g] = (out[g] || 0) + 1;
    });
    return out;
  }
  /*
   * planByGradeOf(state) -> {'5':{subject:count},...} for grades present
   * (default 5-8). A stored matrix is authoritative; a legacy uniform
   * config.plan migrates by replicating it to every grade, losslessly.
   */
  function planByGradeOf(state) {
    var cfg = (state && state.config) || {};
    var third = thirdLanguageOf(state);
    var base = canonicalPlan(cfg.plan && Object.keys(cfg.plan).length ? cfg.plan : CONFIG.defaultPlan, third);
    var grades = gradesPresent(state);
    var stored = cfg.planByGrade && typeof cfg.planByGrade === 'object' ? cfg.planByGrade : null;
    var out = {};
    grades.forEach(function (g) {
      out[g] = stored && stored[g] && typeof stored[g] === 'object'
        ? canonicalPlan(stored[g], third) : clone(base);
    });
    return out;
  }
  function planForGrade(state, grade) {
    var matrix = planByGradeOf(state);
    return clone(matrix[grade] || canonicalPlan(CONFIG.defaultPlan, thirdLanguageOf(state)));
  }
  function weeklySlots(state) {
    return configOf(state).periodsPerDay.reduce(function (a, b) { return a + num(b); }, 0);
  }
  // Per-grade and per-section totals + plain-language validation against
  // weekly periods. A section whose total differs from the weekly slots
  // (e.g. an advanced exception English could not absorb) is flagged so
  // the UI can show the red warning even when its grade row totals 36.
  // Vacancy reduced-plan effects are excluded: they lower a total on
  // purpose and are not a plan error.
  function planValidation(state) {
    var matrix = planByGradeOf(state), slots = weeklySlots(state);
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    var rows = grades.map(function (g) {
      var total = Object.keys(matrix[g]).reduce(function (a, s) { return a + num(matrix[g][s]); }, 0);
      return { grade: g, total: total, slots: slots, diff: total - slots, ok: total === slots };
    });
    var clean = clone(state || {});
    clean.vacancy = null;
    var sections = arr(state && state.classes).map(String).map(function (c) {
      var plan = planForClass(clean, c);
      var total = Object.keys(plan).reduce(function (a, s) { return a + num(plan[s]); }, 0);
      return { classId: c, grade: gradeOfClass(c), total: total, slots: slots,
        diff: total - slots, ok: total === slots };
    });
    return { slots: slots, rows: rows, sections: sections,
      ok: rows.every(function (r) { return r.ok; }) &&
        sections.every(function (r) { return r.ok; }) };
  }
  /*
   * One-click fix suggestion for a grade whose total != weekly slots:
   * adjust English first (the subject the official plan flexes), then
   * Social, then the largest subject. Returns null when already correct.
   */
  function planFixSuggestion(state, grade) {
    var row = planForGrade(state, grade);
    var total = Object.keys(row).reduce(function (a, s) { return a + num(row[s]); }, 0);
    var diff = weeklySlots(state) - total; // >0 need more, <0 need fewer
    if (!diff) return null;
    var candidates = ['اللغة الانجليزية', 'الدراسات الاجتماعية', 'اللغة العربية', 'الرياضيات', 'العلوم'];
    for (var i = 0; i < candidates.length; i++) {
      var subj = candidates[i], cur = num(row[subj]);
      if (diff > 0) return { grade: grade, subject: subj, from: cur, to: cur + diff, diff: diff };
      if (cur + diff >= 0) return { grade: grade, subject: subj, from: cur, to: cur + diff, diff: diff };
    }
    return null;
  }
  /*
   * previewThirdLanguage(state, settings) -> {settings, state, diff, warnings}
   * Pure: builds the proposed state + a per-grade diff for confirmation.
   * Official distribution for grades where the third language applies:
   * Social 2, English 5, third language 2 (total stays 36). Grades where it
   * does not apply keep Social 3 / English 6 / no third language. Other
   * subjects and manual customizations are preserved; English absorbs the
   * arithmetic so each grade total is unchanged by the preset itself.
   * Nothing else in the state (teachers, timetable, vacancy) is touched.
   */
  function previewThirdLanguage(state, settings) {
    var next = clone(state || {});
    if (!next.config || typeof next.config !== 'object') next.config = {};
    var third = normalizeThirdLanguage(settings);
    var matrix = planByGradeOf(next);
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    // Make sure selected grades exist in the matrix even with no classes yet.
    third.grades.forEach(function (g) {
      if (!matrix[g]) { matrix[g] = planForGrade(next, g); grades.push(g); }
    });
    grades.sort(function (a, b) { return a - b; });
    var classesAll = arr(next.classes).map(String);
    var diff = [];
    grades.forEach(function (g) {
      var row = clone(matrix[g]);
      var inGrade = classesAll.filter(function (c) { return gradeOfClass(c) === g; });
      var applies = third.enabled && (Array.isArray(third.sections)
        ? inGrade.some(function (c) { return thirdAppliesToClass(third, c); })
        : third.grades.indexOf(g) >= 0);
      var langOld = 0;
      CONFIG.thirdLanguages.concat(['اللغة الثالثة', third.language]).forEach(function (name) {
        if (row[name] != null && name !== third.language) { langOld += num(row[name]); }
      });
      langOld += num(row[third.language]);
      var socialOld = num(row['الدراسات الاجتماعية']), englishOld = num(row['اللغة الانجليزية']);
      var socialNew = applies ? 2 : 3;
      var langNew = !applies ? 0 : (Array.isArray(third.sections) && inGrade.length
        ? Math.max.apply(null, inGrade.map(function (c) { return thirdPeriodsForClass(third, c); }).concat([0]))
        : Math.max(0, Math.floor(num(third.periods[g], 2))));
      var englishNew = englishOld + socialOld + langOld - socialNew - langNew;
      if (englishNew < 0) englishNew = 0;
      var before = clone(row);
      CONFIG.thirdLanguages.concat(['اللغة الثالثة']).forEach(function (name) { row[name] = 0; });
      row[third.language] = langNew;
      row['الدراسات الاجتماعية'] = socialNew;
      row['اللغة الانجليزية'] = englishNew;
      matrix[g] = row;
      var changes = [];
      Object.keys(row).forEach(function (name) {
        if (num(before[name]) !== num(row[name]))
          changes.push({ subject: name, abbreviation: subjectAbbreviation(name), from: num(before[name]), to: num(row[name]) });
      });
      var totalBefore = Object.keys(before).reduce(function (a, s) { return a + num(before[s]); }, 0);
      var totalAfter = Object.keys(row).reduce(function (a, s) { return a + num(row[s]); }, 0);
      diff.push({ grade: g, applies: applies, changes: changes, totalBefore: totalBefore, totalAfter: totalAfter });
    });
    next.config.thirdLanguage = third;
    next.config.planByGrade = matrix;
    next.config.plan = clone(matrix[grades[0]] || CONFIG.defaultPlan);
    var warnings = [];
    if (arr(next.timetable && next.timetable.cells).length)
      warnings.push('يوجد جدول مولّد حالياً؛ لن يُحذف، لكن يُنصح بإعادة توليده بعد تطبيق الخطة حتى يعكس التوزيع الجديد.');
    if (third.enabled && !third.grades.length && !Array.isArray(third.sections))
      warnings.push('لم تُختر أي صفوف للغة الثالثة؛ لن تُضاف حصصها لأي صف.');
    if (third.enabled && Array.isArray(third.sections) && !third.sections.length)
      warnings.push('وضع الشعب المختارة مفعّل للغة الثالثة دون اختيار أي شعبة؛ لن تُضاف حصصها لأي شعبة.');
    if (next.config.planBySection && Object.keys(next.config.planBySection).length) {
      warnings.push('توجد تفاصيل خطة خاصة بشعب معينة؛ ستُلغى عند تطبيق الخطة الرسمية لتعكس التوزيع الجديد.');
      delete next.config.planBySection;
    }
    return { settings: third, state: next, diff: diff, warnings: warnings };
  }
  // Hint (never auto-apply) when imported teachers include a third-language
  // teacher while the option is still off.
  function thirdLanguageSuggestion(state) {
    var third = thirdLanguageOf(state);
    if (third.enabled) return null;
    var found = {};
    teachersOf(state).forEach(function (t) {
      canonicalSubjects(arr(t.subjects).length ? t.subjects : [t.dept]).forEach(function (name) {
        if (isThirdLanguageSubject(name, third)) found[name] = (found[name] || 0) + 1;
      });
    });
    var names = Object.keys(found);
    if (!names.length) return null;
    var language = names.filter(function (n) { return n !== 'اللغة الثالثة'; })[0] || 'اللغة الفرنسية';
    return {
      language: language, teachers: found[names[0]],
      message: 'يوجد معلم ' + subjectAbbreviation(language) + ' بين المعلمين، لكن خيار اللغة الثالثة غير مفعّل. ' +
        'فعّله من بطاقة «اللغة الثالثة» في الإعدادات إن كانت المدرسة تدرّسها، حتى تدخل حصصها في الجدول واحتياج المعلمين.'
    };
  }
  /* ---------- activity subjects (مواد النشاط) ---------- */
  var ACTIVITY_LABELS = {
    'الفنون السمعية': 'الفنون السمعية',
    'الفنون البصرية': 'الفنون البصرية',
    'الدراما': 'الدراما'
  };
  function activityLabel(subject) {
    return ACTIVITY_LABELS[canonicalSubject(subject)] || canonicalSubject(subject);
  }
  function normalizeActivitySubjects(raw, state) {
    var d = CONFIG.defaultActivitySubjects;
    var t = raw && typeof raw === 'object' ? raw : null;
    var subjects;
    if (t && Array.isArray(t.subjects)) {
      subjects = canonicalSubjects(t.subjects).filter(function (x) {
        return ACTIVITY_SUBJECTS.indexOf(x) >= 0;
      });
    } else if (state) {
      // Backward compat: infer from the saved plan (activity rows > 0).
      var matrix = planByGradeOf(state), found = {};
      Object.keys(matrix).forEach(function (g) {
        ACTIVITY_SUBJECTS.forEach(function (x) { if (num(matrix[g][x]) > 0) found[x] = 1; });
      });
      subjects = ACTIVITY_SUBJECTS.filter(function (x) { return found[x]; });
      if (!subjects.length) subjects = d.subjects.slice();
    } else subjects = d.subjects.slice();
    var total = t && t.total != null ? Math.max(0, Math.floor(num(t.total, d.total))) : d.total;
    // periods: per-subject weekly count (each activity subject on its own).
    // Old saved settings only had one total: derive the even split from it.
    var periods = {};
    if (t && t.periods && typeof t.periods === 'object' && Object.keys(t.periods).length) {
      ACTIVITY_SUBJECTS.forEach(function (x) {
        var v = t.periods[x];
        periods[x] = v == null ? 0 : Math.max(0, Math.floor(num(v)));
      });
      total = subjects.reduce(function (a, x) { return a + periods[x]; }, 0);
    } else {
      periods = distributeActivityPeriods(total, subjects);
    }
    var enabled = t && t.enabled != null ? !!t.enabled : subjects.length > 0;
    // sections: {subject: [classId,...]} chosen sections; missing/null = all school.
    var sections = {};
    if (t && t.sections && typeof t.sections === 'object') {
      Object.keys(t.sections).forEach(function (name) {
        var c = canonicalSubject(name);
        if (ACTIVITY_SUBJECTS.indexOf(c) < 0) return;
        var list = t.sections[name];
        if (Array.isArray(list)) {
          var clean = list.map(String).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
          // An empty chosen list is the old desync bug (simple view said
          // «كل المدرسة» while advanced held []): treat it as all school.
          if (clean.length) sections[c] = clean;
        }
      });
    }
    var sectionPeriods = {};
    if (t && t.sectionPeriods && typeof t.sectionPeriods === 'object') {
      Object.keys(t.sectionPeriods).forEach(function (name) {
        var c = canonicalSubject(name);
        if (ACTIVITY_SUBJECTS.indexOf(c) < 0 || !t.sectionPeriods[name] ||
            typeof t.sectionPeriods[name] !== 'object') return;
        sectionPeriods[c] = {};
        Object.keys(t.sectionPeriods[name]).forEach(function (classId) {
          sectionPeriods[c][String(classId)] =
            Math.max(0, Math.floor(num(t.sectionPeriods[name][classId])));
        });
      });
    }
    return { enabled: enabled, subjects: subjects, total: total, periods: periods,
      sections: sections, sectionPeriods: sectionPeriods };
  }
  function activitySubjectsOf(state) {
    return normalizeActivitySubjects(state && state.config ? state.config.activitySubjects : null, state);
  }
  // Split total activity periods across chosen subjects as evenly as
  // possible: 2 across 2 subjects -> 1+1; 2 across 3 -> 1+1+0 (editable).
  function distributeActivityPeriods(total, subjects) {
    total = Math.max(0, Math.floor(num(total)));
    var list = canonicalSubjects(subjects).filter(function (x) {
      return ACTIVITY_SUBJECTS.indexOf(x) >= 0;
    });
    var out = {};
    ACTIVITY_SUBJECTS.forEach(function (x) { out[x] = 0; });
    if (!list.length) return out;
    var base = Math.floor(total / list.length), rem = total % list.length;
    list.forEach(function (x, i) { out[x] = base + (i < rem ? 1 : 0); });
    return out;
  }
  /*
   * previewActivitySubjects(state, settings) -> {settings,state,diff,warnings}
   * Pure. Sets activity rows in every grade to the even distribution of the
   * chosen total; English absorbs the arithmetic so each grade total (36)
   * is unchanged. Manual per-cell edits remain possible afterwards.
   */
  function previewActivitySubjects(state, settings) {
    var next = clone(state || {});
    if (!next.config || typeof next.config !== 'object') next.config = {};
    var act = normalizeActivitySubjects(settings, null);
    var dist = {};
    ACTIVITY_SUBJECTS.forEach(function (x) {
      dist[x] = act.enabled && act.subjects.indexOf(x) >= 0 ? Math.max(0, Math.floor(num(act.periods[x]))) : 0;
    });
    var matrix = planByGradeOf(next);
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    var classes = arr(next.classes).map(String);
    var diff = [];
    grades.forEach(function (g) {
      var row = clone(matrix[g]), before = clone(row);
      var oldAct = ACTIVITY_SUBJECTS.reduce(function (a, x) { return a + num(row[x]); }, 0);
      var newAct = 0;
      ACTIVITY_SUBJECTS.forEach(function (x) {
        // Grade row carries the distribution when the subject is taught to
        // all sections or to at least one section of this grade; excluded
        // sections are zeroed per-class in planForClass (English absorbs).
        var chosen = act.sections[x];
        var inGrade = !Array.isArray(chosen) || !classes.length ||
          chosen.some(function (c) { return gradeOfClass(c) === g; });
        row[x] = inGrade ? dist[x] : 0;
        newAct += row[x];
      });
      var englishNew = num(row['اللغة الانجليزية']) + oldAct - newAct;
      if (englishNew < 0) englishNew = 0;
      row['اللغة الانجليزية'] = englishNew;
      matrix[g] = row;
      var changes = [];
      Object.keys(row).forEach(function (name) {
        if (num(before[name]) !== num(row[name]))
          changes.push({ subject: name, abbreviation: subjectAbbreviation(name), from: num(before[name]), to: num(row[name]) });
      });
      diff.push({ grade: g, changes: changes,
        totalBefore: Object.keys(before).reduce(function (a, x) { return a + num(before[x]); }, 0),
        totalAfter: Object.keys(row).reduce(function (a, x) { return a + num(row[x]); }, 0) });
    });
    next.config.activitySubjects = act;
    next.config.planByGrade = matrix;
    next.config.plan = clone(matrix[grades[0]] || CONFIG.defaultPlan);
    var warnings = [];
    if (act.enabled && !act.subjects.length && act.total > 0)
      warnings.push('لم تُختر أي مادة نشاط؛ ستُصفَّر حصص الأنشطة وتُضاف إلى الإنجليزية للحفاظ على المجموع.');
    var slotsW = weeklySlots(next);
    if (act.enabled && act.total > slotsW)
      warnings.push('مجموع حصص مواد النشاط (' + act.total + ') يتجاوز حصص الأسبوع (' + slotsW + ')؛ راجع حصص كل مادة.');
    if (next.config.planBySection && Object.keys(next.config.planBySection).length) {
      warnings.push('توجد تفاصيل خطة خاصة بشعب معينة؛ ستُلغى عند تطبيق الخطة الرسمية لتعكس التوزيع الجديد.');
      delete next.config.planBySection;
    }
    if (arr(next.timetable && next.timetable.cells).length)
      warnings.push('يوجد جدول مولّد حالياً؛ يُنصح بإعادة توليده بعد تطبيق مواد النشاط.');
    return { settings: act, distribution: dist, state: next, diff: diff, warnings: warnings };
  }

  /*
   * redistributeActivitySubjects(settings) -> settings with the activity
   * total split as evenly as possible over the chosen subjects
   * (Mahmoud 2026-12-24): checking a second subject re-splits at once,
   * 2 periods over two subjects = 1+1, instead of leaving the first
   * subject at 2 and the newly checked one at 0 until edited by hand.
   */
  function redistributeActivitySubjects(settings) {
    var act = normalizeActivitySubjects(settings, null);
    var total = act.total > 0 ? act.total : 2;
    act.periods = distributeActivityPeriods(total, act.subjects);
    act.total = act.subjects.reduce(function (a, x) {
      return a + Math.max(0, Math.floor(num(act.periods[x])));
    }, 0);
    return act;
  }
  /*
   * previewOfficialPlan(state, activity, third) -> {state, diff,
   * warnings, distribution, activity, third}
   * «تطبيق الخطة الوزارية» (Mahmoud 2026-12-24) applies the ministry
   * plan 2026/2027 to EVERY subject exactly as in the official table,
   * not only social/English/third/activity, and keeps no manual drift
   * in the other subjects: a drifted English 6 beside French 2 becomes
   * English 5 (his phone showed 6 with and without the third language
   * because the old apply preserved the drift). Grades 5-8, general
   * track: without a third language Islamic 3, Arabic 5, social 3,
   * English 6, maths 7, science 6, AI 2, PE 2, arts 2 = 36; with one,
   * social 2, English 5, third language 2, the rest unchanged = 36.
   * Grade 5 stays exempt by default (third.grades [6,7,8]); checking
   * it matches the official table. The two arts periods are split
   * 1+1 over two of the three activity subjects. In Ramadan mode the
   * ministry row is then reduced to 31 by the Ramadan rule.
   */
  function previewOfficialPlan(state, activity, thirdSettings) {
    var next = clone(state || {});
    if (!next.config || typeof next.config !== 'object') next.config = {};
    var third = normalizeThirdLanguage(thirdSettings);
    if (third.enabled) {
      Object.keys(third.periods).forEach(function (g) { third.periods[g] = 2; });
      Object.keys(third.sectionPeriods).forEach(function (c) {
        third.sectionPeriods[c] = 2;
      });
    }
    var act = normalizeActivitySubjects(activity, null);
    if (act.enabled) {
      // Arts: two periods over two of the three activity subjects.
      if (act.subjects.length < 2) {
        ACTIVITY_SUBJECTS.forEach(function (x) {
          if (act.subjects.length < 2 && act.subjects.indexOf(x) < 0)
            act.subjects.push(x);
        });
      }
      act.periods = distributeActivityPeriods(2, act.subjects);
      act.total = 2;
      act.sections = {};
      act.sectionPeriods = {};
    }
    var dist = {};
    ACTIVITY_SUBJECTS.forEach(function (x) {
      dist[x] = act.enabled && act.subjects.indexOf(x) >= 0
        ? Math.max(0, Math.floor(num(act.periods[x]))) : 0;
    });
    var matrix = planByGradeOf(next);
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    third.grades.forEach(function (g) {
      if (!matrix[g]) { matrix[g] = planForGrade(next, g); grades.push(g); }
    });
    grades.sort(function (a, b) { return a - b; });
    var classesAll = arr(next.classes).map(String);
    var ramadan = next.config.mode === 'ramadan';
    var diff = [];
    grades.forEach(function (g) {
      var before = clone(matrix[g]);
      var inGrade = classesAll.filter(function (c) { return gradeOfClass(c) === g; });
      var applies = third.enabled && (Array.isArray(third.sections)
        ? inGrade.some(function (c) { return thirdAppliesToClass(third, c); })
        : third.grades.indexOf(g) >= 0);
      var row = canonicalPlan({}, third);
      row['التربية الاسلامية'] = 3;
      row['اللغة العربية'] = 5;
      row['الدراسات الاجتماعية'] = applies ? 2 : 3;
      row['اللغة الانجليزية'] = applies ? 5 : 6;
      row['الرياضيات'] = 7;
      row['العلوم'] = 6;
      row['الذكاء الاصطناعي والتكنولوجيا'] = 2;
      row['التربية الرياضية'] = 2;
      ACTIVITY_SUBJECTS.forEach(function (x) { row[x] = dist[x]; });
      if (!act.enabled) row['اللغة الانجليزية'] += 2;
      if (applies) row[third.language] = 2;
      if (ramadan) row = reducePlanForRamadan(row, applies);
      matrix[g] = row;
      var changes = [];
      var names = {};
      Object.keys(before).concat(Object.keys(row)).forEach(function (n) { names[n] = 1; });
      Object.keys(names).forEach(function (name) {
        if (num(before[name]) !== num(row[name]))
          changes.push({ subject: name, abbreviation: subjectAbbreviation(name),
            from: num(before[name]), to: num(row[name]) });
      });
      diff.push({ grade: g, applies: applies, changes: changes,
        totalBefore: Object.keys(before).reduce(function (a, x) { return a + num(before[x]); }, 0),
        totalAfter: Object.keys(row).reduce(function (a, x) { return a + num(row[x]); }, 0) });
    });
    next.config.thirdLanguage = third;
    next.config.activitySubjects = act;
    next.config.planByGrade = matrix;
    next.config.plan = clone(matrix[grades[0]] || CONFIG.defaultPlan);
    var warnings = [];
    if (arr(next.timetable && next.timetable.cells).length)
      warnings.push('يوجد جدول مولّد حالياً؛ لن يُحذف، لكن يُنصح بإعادة توليده بعد تطبيق الخطة الوزارية حتى يعكس التوزيع الجديد.');
    if (third.enabled && !third.grades.length && !Array.isArray(third.sections))
      warnings.push('لم تُختر أي صفوف للغة الثالثة؛ لن تُضاف حصصها لأي صف.');
    if (next.config.planBySection && Object.keys(next.config.planBySection).length) {
      warnings.push('توجد تفاصيل خطة خاصة بشعب معينة؛ ستُلغى عند تطبيق الخطة الوزارية لتعكس التوزيع الجديد.');
      delete next.config.planBySection;
    }
    return { state: next, diff: diff, warnings: warnings,
      distribution: dist, activity: act, third: third };
  }

  /*
   * Single source of truth between the weekly plan, activity subjects and
   * the third language. syncPlanFromActivityThird(state) rewrites the
   * activity/third rows of planByGrade from their settings (English absorbs
   * the difference so each grade total is preserved); the reverse helpers
   * below write a plan-cell edit back into the settings themselves, so
   * editing from either side shows in the other.
   */
  function syncPlanFromActivityThird(state) {
    var next = clone(state || {});
    if (!next.config || typeof next.config !== 'object') next.config = {};
    var act = activitySubjectsOf(next), third = thirdLanguageOf(next);
    var matrix = planByGradeOf(next);
    var classes = arr(next.classes).map(String);
    Object.keys(matrix).forEach(function (g) {
      var row = matrix[g];
      var oldManaged = ACTIVITY_SUBJECTS.reduce(function (a, x) { return a + num(row[x]); }, 0);
      var seenLang = {};
      CONFIG.thirdLanguages.concat(['اللغة الثالثة', third.language]).forEach(function (name) {
        if (seenLang[name]) return; seenLang[name] = 1;
        oldManaged += num(row[name]);
      });
      var newManaged = 0;
      ACTIVITY_SUBJECTS.forEach(function (x) {
        var chosen = act.sections[x];
        var inGrade = act.enabled && act.subjects.indexOf(x) >= 0 &&
          (!Array.isArray(chosen) || !classes.length ||
            chosen.some(function (c) { return gradeOfClass(c) === Number(g); }));
        var perSection = act.sectionPeriods && act.sectionPeriods[x] ? act.sectionPeriods[x] : {};
        var gradeClasses = classes.filter(function (c) { return gradeOfClass(c) === Number(g); });
        var vals = gradeClasses.filter(function (c) {
          return !Array.isArray(chosen) || chosen.indexOf(c) >= 0;
        }).map(function (c) {
          return perSection[c] != null ? perSection[c] : Math.max(0, Math.floor(num(act.periods[x])));
        });
        row[x] = inGrade ? (vals.length ? Math.max.apply(null, vals) : Math.max(0, Math.floor(num(act.periods[x])))) : 0;
        newManaged += row[x];
      });
      CONFIG.thirdLanguages.concat(['اللغة الثالثة']).forEach(function (name) { row[name] = 0; });
      var gradeClasses2 = classes.filter(function (c) { return gradeOfClass(c) === Number(g); });
      var langVal = 0;
      if (third.enabled) {
        langVal = gradeClasses2.length
          ? Math.max.apply(null, gradeClasses2.map(function (c) { return thirdPeriodsForClass(third, c); }).concat([0]))
          : (third.grades.indexOf(Number(g)) >= 0 ? Math.max(0, Math.floor(num(third.periods[g], 2))) : 0);
      }
      row[third.language] = langVal;
      newManaged += langVal;
      row['اللغة الانجليزية'] = Math.max(0, num(row['اللغة الانجليزية']) + oldManaged - newManaged);
      matrix[g] = row;
    });
    next.config.activitySubjects = act;
    next.config.thirdLanguage = third;
    next.config.planByGrade = matrix;
    var firstGrade = Object.keys(matrix).sort()[0];
    if (firstGrade) next.config.plan = clone(matrix[firstGrade]);
    return next;
  }
  // Write one plan-matrix cell edit back into activity/third settings.
  // classes: sections the edited column represents (advanced detail), or
  // null for a whole-grade edit. Returns a new state (input untouched).
  function applyPlanCellEdit(state, subject, grade, classes, value) {
    var next = clone(state || {});
    if (!next.config || typeof next.config !== 'object') next.config = {};
    var third = thirdLanguageOf(next);
    var subj = resolveSubject(subject, third);
    value = Math.max(0, Math.floor(num(value)));
    var matrix = planByGradeOf(next);
    var prevGradeValue = (grade != null && matrix[grade]) ? num(matrix[grade][subj]) : null;
    if (grade != null && matrix[grade]) matrix[grade][subj] = value;
    next.config.planByGrade = matrix;
    if (ACTIVITY_SUBJECTS.indexOf(subj) >= 0 &&
        !(prevGradeValue != null && prevGradeValue === value &&
          !(Array.isArray(classes) && classes.length))) {
      // An unchanged whole-grade cell re-synced because another subject
      // was edited must not touch activity settings: rewriting them from
      // the grade rows would silently erase per-section exceptions
      // (e.g. الفنون السمعية 5/2 = 1 while 5/1 = 3). Only the edited
      // subject/grade syncs; exceptions stand until changed explicitly.
      var act = activitySubjectsOf(next);
      act.enabled = true;
      if (act.subjects.indexOf(subj) < 0 && value > 0) act.subjects.push(subj);
      if (Array.isArray(classes) && classes.length) {
        if (!Array.isArray(act.sections[subj]))
          act.sections[subj] = arr(next.classes).map(String);
        if (!act.sectionPeriods[subj]) act.sectionPeriods[subj] = {};
        classes.forEach(function (c) {
          c = String(c);
          if (value > 0 && act.sections[subj].indexOf(c) < 0) act.sections[subj].push(c);
          if (value === 0) act.sections[subj] = act.sections[subj].filter(function (x) { return x !== c; });
          act.sectionPeriods[subj][c] = value;
        });
        if (!act.sections[subj].length) delete act.sections[subj];
      } else {
        act.periods[subj] = value;
        var gradeVals = Object.keys(matrix).map(function (g) { return num(matrix[g][subj]); });
        var differs = gradeVals.some(function (v) { return v !== value; });
        // Existing per-section exceptions stand unless changed explicitly:
        // a section whose count differed from the edited grade's old value
        // (or belongs to another grade) keeps its count; sections that
        // followed the old grade value follow the new one.
        var existingPeriods = (act.sectionPeriods && act.sectionPeriods[subj]) || {};
        function preservedCount(c) {
          if (existingPeriods[c] == null) return null;
          if (gradeOfClass(c) === Number(grade) &&
              num(existingPeriods[c]) === prevGradeValue) return null;
          return num(existingPeriods[c]);
        }
        if (differs && arr(next.classes).length) {
          // Grades disagree: represent it as chosen sections with a
          // per-section count taken from each grade row, preserving any
          // existing exception that differs from its grade row.
          act.sectionPeriods[subj] = {};
          arr(next.classes).map(String).forEach(function (c) {
            var kept = preservedCount(c);
            act.sectionPeriods[subj][c] = kept != null ? kept
              : num((matrix[gradeOfClass(c)] || {})[subj]);
          });
          act.sections[subj] = arr(next.classes).map(String).filter(function (c) {
            return num(act.sectionPeriods[subj][c]) > 0;
          });
          if (!act.sections[subj].length) delete act.sections[subj];
        } else if (act.sectionPeriods[subj]) {
          // Grades now agree on the general count: drop only entries that
          // merely followed it, keep differing exceptions.
          var keptPeriods = {};
          Object.keys(existingPeriods).forEach(function (c) {
            var kept = preservedCount(c);
            if (kept != null && kept !== value) keptPeriods[c] = kept;
          });
          if (Object.keys(keptPeriods).length) {
            act.sectionPeriods[subj] = keptPeriods;
            if (!Array.isArray(act.sections[subj]))
              act.sections[subj] = arr(next.classes).map(String).filter(function (c) {
                return keptPeriods[c] == null ? value > 0 : keptPeriods[c] > 0;
              });
          } else delete act.sectionPeriods[subj];
        }
      }
      act.total = act.subjects.reduce(function (a, x) { return a + Math.max(0, Math.floor(num(act.periods[x]))); }, 0);
      next.config.activitySubjects = act;
    } else if (isThirdLanguageSubject(subj, third) &&
        !(prevGradeValue != null && prevGradeValue === value &&
          !(Array.isArray(classes) && classes.length))) {
      // Same guard as activity: an unchanged whole-grade cell (including
      // a non-chosen third language at 0) re-synced because another
      // subject was edited must not rewrite third-language settings or
      // erase its per-section exceptions.
      var t = thirdLanguageOf(next);
      t.language = subj === 'اللغة الثالثة' ? t.language : subj;
      if (Array.isArray(classes) && classes.length) {
        t.enabled = true;
        if (!Array.isArray(t.sections)) t.sections = arr(next.classes).map(String);
        classes.forEach(function (c) {
          c = String(c);
          if (value > 0 && t.sections.indexOf(c) < 0) t.sections.push(c);
          if (value === 0) t.sections = t.sections.filter(function (x) { return x !== c; });
          t.sectionPeriods[c] = value;
        });
        if (!t.sections.length) t.sections = null;
      } else if (grade != null) {
        t.periods[grade] = value;
        if (value > 0) {
          t.enabled = true;
          if (t.grades.indexOf(Number(grade)) < 0) t.grades.push(Number(grade));
          t.grades.sort(function (a, b) { return a - b; });
        }
      }
      next.config.thirdLanguage = t;
    }
    return next;
  }
  // Official-plan validation shared by UI + tests: warn only when a subject
  // is genuinely enabled with no section chosen. A subject set for the
  // whole school (no chosen-sections list, or the old empty list) is fine.
  // Per-section plan totals vs weekly slots, named with the difference.
  // Applying/saving a plan whose section total != weekly slots (e.g. 38
  // in a 36 week, English absorber clipped at zero) is refused, never
  // silently accepted (Mahmoud 2026-12-23).
  function planTotalProblems(state) {
    if (!state) return [];
    var v = planValidation(state);
    var problems = v.sections.filter(function (r) { return !r.ok; })
      .map(function (r) {
        return 'شعبة ' + classLabel(r.classId) + ': مجموع الخطة ' + r.total +
          ' بدل ' + r.slots + ' (' + (r.diff > 0 ? r.diff + ' زائدة' : (-r.diff) + ' ناقصة') + ')';
      });
    if (!v.sections.length)
      problems = v.rows.filter(function (r) { return !r.ok; }).map(function (r) {
        return 'الصف ' + r.grade + ': مجموع الخطة ' + r.total + ' بدل ' + r.slots +
          ' (' + (r.diff > 0 ? r.diff + ' زائدة' : (-r.diff) + ' ناقصة') + ')';
      });
    return problems;
  }
  function officialPlanProblems(activity, third, proposedState) {
    var problems = [];
    var act = normalizeActivitySubjects(activity, null);
    if (act.enabled) act.subjects.forEach(function (x) {
      var raw = activity && activity.sections ? activity.sections[x] : null;
      if (Array.isArray(raw) && !raw.length && activity.sectionsMode === 'chosen')
        problems.push('اختر شعباً لمادة «' + x + '» أو اجعلها لكل المدرسة.');
    });
    var t = third ? normalizeThirdLanguage(third) : null;
    if (t && t.enabled && third.sectionsMode === 'chosen' &&
        Array.isArray(third.sections) && !third.sections.length)
      problems.push('اختر شعبة واحدة على الأقل للغة الثالثة أو اجعلها لكل المراحل المختارة.');
    if (t && t.enabled && !Array.isArray(t.sections) && !t.grades.length)
      problems.push('اختر صفاً واحداً على الأقل تُدرَّس فيه اللغة الثالثة.');
    if (proposedState) problems = problems.concat(planTotalProblems(proposedState));
    return problems;
  }
  /*
   * Switching from «كل المدرسة بالتساوي» to «شعب مختارة» starts from the
   * current whole-school state: every section is checked by default (with
   * the simple-view period count), and the user removes individual
   * sections. An existing chosen list is returned unchanged.
   * fallback: a period count, or a map keyed by classId then grade.
   */
  function defaultChosenSections(classes, currentSections, currentPeriods, fallback) {
    var list = arr(classes).map(String);
    if (Array.isArray(currentSections)) {
      return { sections: currentSections.map(String),
        sectionPeriods: clone(currentPeriods || {}) };
    }
    var periods = {};
    list.forEach(function (c) {
      var v = fallback;
      if (fallback && typeof fallback === 'object')
        v = fallback[c] != null ? fallback[c] : fallback[gradeOfClass(c)];
      periods[c] = Math.max(0, Math.floor(num(v)));
    });
    return { sections: list.slice(), sectionPeriods: periods };
  }
  // Warnings from chained previews (third language + activity) must not
  // repeat the same notice: exact duplicates and the generated-timetable
  // notice (worded slightly differently by each preview) appear once.
  function dedupeWarnings(warnings) {
    var seen = {}, out = [];
    arr(warnings).forEach(function (w) {
      var text = String(w == null ? '' : w).trim();
      if (!text) return;
      var key = text.indexOf('يوجد جدول مولّد حالياً') === 0
        ? 'generated-timetable' : text;
      if (seen[key]) return;
      seen[key] = 1;
      out.push(text);
    });
    return out;
  }
  // Subjects shown in the plan matrix: only the chosen third language,
  // and any subject whose cells are all zero is hidden (re-addable).
  function planRowVisible(state, subject, counts) {
    var third = thirdLanguageOf(state);
    if (isThirdLanguageSubject(subject, third)) {
      if (!third.enabled) return false;
      if (canonicalSubject(subject) !== canonicalSubject(third.language)) return false;
    }
    var vals = counts ? Object.keys(counts).map(function (g) { return num(counts[g]); }) : [];
    return vals.some(function (v) { return v > 0; });
  }

  /* ---------- grade colours (ألوان الصفوف) ---------- */
  /* Portal (index.html) GRADE_ACCENT/GRADE_ACCENT_SOFT shades, matched
   * 2026-12-22 at Mahmoud's request: richer than the old bright tints. */
  var GRADE_COLORS = {
    5: { grade: 5, name: 'أخضر', bg: '#C6E7D2', strong: '#2F6B4F', ink: '#1E4A35' },
    6: { grade: 6, name: 'أزرق', bg: '#C3DBF2', strong: '#3B6FA0', ink: '#24486B' },
    7: { grade: 7, name: 'أصفر', bg: '#FBF3D9', strong: '#C9A227', ink: '#7A5E00' },
    8: { grade: 8, name: 'أحمر', bg: '#F5E3E3', strong: '#A13A3A', ink: '#6E2424' }
  };
  function gradeColor(gradeOrClass) {
    var g = typeof gradeOrClass === 'number' ? gradeOrClass : gradeOfClass(gradeOrClass);
    return GRADE_COLORS[g] || null;
  }

  /* ---------- free-condition reason (سبب التفريغ) ---------- */
  /* Mahmoud 2026-12-24: the reasons are الانتداب / اجتماع القسم /
     اجتماع المنسقين / أخرى — not «أخرى» alone. A named reason shows
     on the timetable as written, with any extra written text after
     it; «أخرى» shows its written text, and «أخرى» left blank shows
     nothing while the condition still blocks generation and cover.
     Legacy forms migrate without losing the condition: the 2026-12-23
     single «سبب آخر» format kept the old reason as written text
     (reasonOther 'انتداب' / 'اجتماع قسم' / 'لجنة'), so a written text
     that is (or starts with) a named reason becomes that reason again;
     the deleted hidden-other (and empty/«بدون سبب») becomes blank
     «أخرى», so a formerly hidden note never suddenly appears. */
  var FREE_REASONS = [
    { key: 'delegation', label: 'الانتداب', short: 'الانتداب',
      bg: '#fee2e2', strong: '#dc2626', ink: '#7f1d1d', visible: true,
      aliases: ['الانتداب', 'انتداب', 'delegation'] },
    { key: 'deptMeeting', label: 'اجتماع القسم', short: 'اجتماع القسم',
      bg: '#dbeafe', strong: '#2563eb', ink: '#1e3a8a', visible: true,
      aliases: ['اجتماع القسم', 'اجتماع قسم', 'deptMeeting'] },
    { key: 'coordinatorsMeeting', label: 'اجتماع المنسقين',
      short: 'اجتماع المنسقين', bg: '#ede9fe', strong: '#7c3aed',
      ink: '#4c1d95', visible: true,
      aliases: ['اجتماع المنسقين', 'اجتماع منسقين', 'coordinatorsMeeting',
        'coordinatorMeeting'] },
    { key: 'other', label: 'أخرى', short: 'أخرى', bg: '#fce7f3',
      strong: '#db2777', ink: '#831843', visible: true,
      aliases: ['أخرى', 'اخرى', 'other', 'سبب آخر'] }
  ];
  function freeReasonByKey(key) {
    return FREE_REASONS.filter(function (r) { return r.key === key; })[0] ||
      FREE_REASONS[FREE_REASONS.length - 1];
  }
  // Split a named reason off the front of a text: 'انتداب' -> delegation
  // with no extra text, 'اجتماع قسم: لجنة' -> deptMeeting + 'لجنة'.
  function splitNamedFreeReason(text) {
    var t = String(text == null ? '' : text).trim();
    var named = FREE_REASONS.filter(function (r) { return r.key !== 'other'; });
    for (var i = 0; i < named.length; i++) {
      var aliases = named[i].aliases.slice().sort(function (a, b) {
        return b.length - a.length;
      });
      for (var j = 0; j < aliases.length; j++) {
        if (t === aliases[j]) return { key: named[i].key, text: '' };
        if (t.indexOf(aliases[j] + ':') === 0 ||
            t.indexOf(aliases[j] + '：') === 0)
          return { key: named[i].key,
            text: t.slice(aliases[j].length + 1).trim() };
      }
    }
    return null;
  }
  function parseFreeReason(cond) {
    var raw = cond && typeof cond === 'object'
      ? String(cond.reason == null ? '' : cond.reason).trim() : '';
    var other = cond && typeof cond === 'object'
      ? String(cond.reasonOther == null ? '' : cond.reasonOther).trim() : '';
    if (!raw || raw === 'بدون سبب' || raw === 'none' ||
        raw === 'أخرى لا يظهر على الجدول' || raw === 'otherHidden')
      return { key: 'other', text: '' };
    var namedRaw = splitNamedFreeReason(raw);
    if (namedRaw) {
      var extra = other;
      var namedExtra = splitNamedFreeReason(extra);
      if (namedExtra && namedExtra.key === namedRaw.key)
        extra = namedExtra.text;
      return { key: namedRaw.key,
        text: [namedRaw.text, extra].filter(Boolean).join(': ') };
    }
    var byAlias = FREE_REASONS.filter(function (r) {
      return r.aliases.indexOf(raw) >= 0;
    })[0];
    if (byAlias && byAlias.key !== 'other')
      return { key: byAlias.key, text: other };
    if (byAlias) { // أخرى / سبب آخر: written text may be a named reason
      var namedOther = splitNamedFreeReason(other);
      if (namedOther) return namedOther;
      return { key: 'other', text: other };
    }
    // Unknown legacy written reason: keep it as «أخرى» written text.
    return { key: 'other',
      text: other && other !== raw ? raw + ': ' + other : raw };
  }
  function migratedFreeReasonText(cond) {
    var p = parseFreeReason(cond), info = freeReasonByKey(p.key);
    return p.key === 'other' ? p.text
      : info.label + (p.text ? ': ' + p.text : '');
  }
  function freeReasonInfo(cond) {
    var p = parseFreeReason(cond), info = freeReasonByKey(p.key);
    var label = p.key === 'other' ? p.text
      : info.label + (p.text ? ': ' + p.text : '');
    var visible = !!label;
    return { key: info.key, label: label, short: label, visible: visible,
      displayLabel: label || info.label,
      reason: info.label, reasonOther: p.text,
      bg: visible ? info.bg : 'transparent',
      strong: visible ? info.strong : 'transparent',
      ink: visible ? info.ink : 'inherit', hasReason: visible };
  }
  function normalizeFreeReason(reason, otherText) {
    var p = parseFreeReason({ reason: reason, reasonOther: otherText });
    return { reason: freeReasonByKey(p.key).label, reasonOther: p.text };
  }

  /* ---------- WhatsApp cover notice (إعلام واتساب) ---------- */
  // Normalize a portal phone to international digits for wa.me.
  // UAE default: 05xxxxxxxx -> 9715xxxxxxxx; 00.. -> ..; +.. kept.
  function normalizePhone(raw, defaultCountry) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var intl = s.charAt(0) === '+';
    var digits = s.replace(/\D/g, '');
    if (!digits) return '';
    if (digits.indexOf('00') === 0) { digits = digits.slice(2); intl = true; }
    var cc = String(defaultCountry || '971').replace(/\D/g, '');
    if (!intl) {
      if (digits.charAt(0) === '0') digits = cc + digits.slice(1);
      else if (digits.length === 9 && digits.charAt(0) === '5') digits = cc + digits;
      else if (digits.indexOf(cc) !== 0 && digits.length <= 10) digits = cc + digits;
    }
    // UAE landlines (04...) have no WhatsApp: never build a wa.me
    // link for one (Mahmoud bundle 2026-12-26, low item).
    if (digits.indexOf('9714') === 0) return '';
    return digits.length >= 9 ? digits : '';
  }
  function coverWhatsAppMessage(opts) {
    opts = opts || {};
    var lines = ['السلام عليكم أستاذ/ة ' + (opts.teacherName || '') + '،',
      'نعلمكم بتكليفكم بحصة احتياط في مدرسة الرازي:'];
    if (opts.date || opts.dayName)
      lines.push('اليوم: ' + [opts.dayName, opts.date].filter(Boolean).join(' '));
    if (opts.period != null && opts.period !== '')
      lines.push('الحصة: ' + opts.period + (opts.time ? ' (' + opts.time + ')' : ''));
    if (opts.classLabel) lines.push('الصف/الشعبة: ' + opts.classLabel);
    if (opts.subject) lines.push('المادة: ' + opts.subject);
    if (opts.absentTeacherName) lines.push('بدلاً عن: ' + opts.absentTeacherName);
    lines.push('شكراً لتعاونكم.');
    return lines.join('\n');
  }
  function coverWhatsAppLink(phone, opts) {
    var digits = normalizePhone(phone, opts && opts.defaultCountry);
    if (!digits) return '';
    return 'https://wa.me/' + digits + '?text=' +
      encodeURIComponent(coverWhatsAppMessage(opts));
  }


  /* ---------- التوزيع الزمني (period timing): مجموعتان 5+6 و7+8 ---------- */
  function schedRow(kind, label, period, start, end) {
    return { kind: kind, label: label, period: period || 0, start: start, end: end };
  }
  function defaultGroupSchedule(group) {
    var rows = [schedRow('assembly', 'إذاعة صباحية', 0, '07:15', '07:30'),
      schedRow('lesson', 'الحصة 1', 1, '07:30', '08:15'),
      schedRow('lesson', 'الحصة 2', 2, '08:15', '09:00')];
    if (group === 'g78') {
      rows.push(schedRow('lesson', 'الحصة 3', 3, '09:00', '09:45'),
        schedRow('break', 'فسحة', 0, '09:45', '10:05'),
        schedRow('lesson', 'الحصة 4', 4, '10:05', '10:50'),
        schedRow('lesson', 'الحصة 5', 5, '10:50', '11:35'),
        schedRow('lesson', 'الحصة 6', 6, '11:35', '12:20'),
        schedRow('lesson', 'الحصة 7', 7, '12:20', '13:05'),
        schedRow('prayer', 'فسحة صلاة', 0, '13:05', '13:15'),
        schedRow('lesson', 'الحصة 8', 8, '13:15', '14:00'));
    } else {
      rows.push(schedRow('break', 'فسحة', 0, '09:00', '09:20'),
        schedRow('lesson', 'الحصة 3', 3, '09:20', '10:05'),
        schedRow('lesson', 'الحصة 4', 4, '10:05', '10:50'),
        schedRow('lesson', 'الحصة 5', 5, '10:50', '11:35'),
        schedRow('lesson', 'الحصة 6', 6, '11:35', '12:20'),
        schedRow('prayer', 'فسحة صلاة', 0, '12:20', '12:30'),
        schedRow('lesson', 'الحصة 7', 7, '12:30', '13:15'),
        schedRow('lesson', 'الحصة 8', 8, '13:15', '14:00'));
    }
    return rows;
  }
  // Friday timing from the school's pictures (per group).
  function defaultFridaySchedule(group) {
    var rows = [schedRow('assembly', 'إذاعة صباحية', 0, '07:00', '07:10'),
      schedRow('lesson', 'الحصة 1', 1, '07:10', '07:50'),
      schedRow('lesson', 'الحصة 2', 2, '07:50', '08:30')];
    if (group === 'g78') {
      rows.push(schedRow('lesson', 'الحصة 3', 3, '08:30', '09:10'),
        schedRow('break', 'فسحة', 0, '09:10', '09:30'),
        schedRow('lesson', 'الحصة 4', 4, '09:30', '10:15'));
    } else {
      rows.push(schedRow('break', 'فسحة', 0, '08:30', '08:50'),
        schedRow('lesson', 'الحصة 3', 3, '08:50', '09:30'),
        schedRow('lesson', 'الحصة 4', 4, '09:30', '10:15'));
    }
    return rows;
  }
  function defaultTiming() {
    return { groups: {
      g56: { label: 'الصفان 5+6', schedule: defaultGroupSchedule('g56'), friday: defaultFridaySchedule('g56') },
      g78: { label: 'الصفان 7+8', schedule: defaultGroupSchedule('g78'), friday: defaultFridaySchedule('g78') }
    } };
  }
  function parseTime(t, dflt) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(t == null ? '' : t).trim());
    if (!m) return dflt;
    var h = Math.min(23, Number(m[1])), mi = Math.min(59, Number(m[2]));
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }
  function timeToMin(t) { var p = parseTime(t, '07:30').split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  function minToTime(m) {
    m = ((Math.round(m) % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mi = m % 60;
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }
  function normalizeSchedule(raw, dflt) {
    if (!Array.isArray(raw) || !raw.length) return clone(dflt);
    var kinds = ['assembly', 'lesson', 'break', 'prayer'];
    return raw.map(function (r, i) {
      var d = dflt[i] || {};
      return { kind: kinds.indexOf(r && r.kind) >= 0 ? r.kind : (d.kind || 'lesson'),
        label: String((r && r.label) || d.label || ''),
        period: Math.max(0, Math.floor(num(r && r.period, d.period || 0))),
        start: parseTime(r && r.start, d.start || '07:30'),
        end: parseTime(r && r.end, d.end || '08:15') };
    });
  }
  function normalizeTiming(raw) {
    var d = defaultTiming(), t = (raw && typeof raw === 'object') ? raw : {};
    var g = (t.groups && typeof t.groups === 'object') ? t.groups : {};
    var out = { groups: {} };
    ['g56', 'g78'].forEach(function (key) {
      var src = (g[key] && typeof g[key] === 'object') ? g[key] : {};
      out.groups[key] = { label: d.groups[key].label,
        schedule: normalizeSchedule(src.schedule, d.groups[key].schedule),
        friday: normalizeSchedule(src.friday, d.groups[key].friday) };
    });
    return out;
  }
  function timingOf(state) { return normalizeTiming(state && state.timing); }
  /* Ramadan timing, boys' school guide 2024-2025: Mon–Thu 7 lessons x
     35 min, 9:00–13:45, two 10-min breaks; Friday 3 remote lessons
     9:00–11:15 entering generation. Weekly total 31. */
  function ramadanTiming() {
    var schedule = [
      schedRow('lesson', 'الحصة 1', 1, '09:00', '09:35'),
      schedRow('lesson', 'الحصة 2', 2, '09:40', '10:15'),
      schedRow('lesson', 'الحصة 3', 3, '10:20', '10:55'),
      schedRow('break', 'فسحة', 0, '10:55', '11:05'),
      schedRow('lesson', 'الحصة 4', 4, '11:05', '11:40'),
      schedRow('lesson', 'الحصة 5', 5, '11:45', '12:20'),
      schedRow('break', 'فسحة', 0, '12:20', '12:30'),
      schedRow('lesson', 'الحصة 6', 6, '12:30', '13:05'),
      schedRow('lesson', 'الحصة 7', 7, '13:10', '13:45')
    ];
    var friday = [
      schedRow('lesson', 'الحصة 1 عن بعد', 1, '09:00', '09:45'),
      schedRow('lesson', 'الحصة 2 عن بعد', 2, '09:45', '10:30'),
      schedRow('lesson', 'الحصة 3 عن بعد', 3, '10:30', '11:15')
    ];
    return { groups: {
      g56: { label: 'الصفان 5+6', schedule: clone(schedule), friday: clone(friday) },
      g78: { label: 'الصفان 7+8', schedule: clone(schedule), friday: clone(friday) }
    } };
  }
  function reducePlanForRamadan(plan, hasThird) {
    var out = clone(plan || {});
    function total() {
      return Object.keys(out).reduce(function (a, x) { return a + num(out[x]); }, 0);
    }
    function cut(subject) {
      if (total() <= 31 || num(out[subject]) <= 0) return;
      out[subject] = num(out[subject]) - 1;
    }
    // Proposal 2026-12-22: no third language -> Arabic/Social/English/
    // Math/Science -1 each; with third language -> Arabic/English/Math/
    // Science/activity -1 each. Islamic, AIT, PE and third language stay.
    if (hasThird) {
      cut('اللغة العربية'); cut('اللغة الانجليزية');
      cut('الرياضيات'); cut('العلوم');
      var act = ACTIVITY_SUBJECTS.slice().sort(function (a, b) {
        return num(out[b]) - num(out[a]);
      })[0];
      if (act) cut(act);
    } else {
      cut('اللغة العربية'); cut('الدراسات الاجتماعية');
      cut('اللغة الانجليزية'); cut('الرياضيات'); cut('العلوم');
    }
    var guard = 0;
    while (total() > 31 && guard++ < 40) {
      var cands = Object.keys(out).filter(function (x) {
        return num(out[x]) > 0 && ['التربية الاسلامية',
          'الذكاء الاصطناعي والتكنولوجيا', 'التربية الرياضية', 'ريادة']
          .indexOf(x) < 0 && CONFIG.thirdLanguages.indexOf(x) < 0;
      }).sort(function (a, b) { return num(out[b]) - num(out[a]); });
      if (!cands.length) break;
      out[cands[0]] = num(out[cands[0]]) - 1;
    }
    guard = 0;
    while (total() < 31 && guard++ < 40) {
      var addTo = ['اللغة الانجليزية', 'اللغة العربية', 'الرياضيات', 'العلوم'][guard % 4];
      out[addTo] = num(out[addTo]) + 1;
    }
    return out;
  }
  /* One mode switch for everything (Mahmoud 2026-12-24): the
     Ramadan button in step 1 switches plan (31), timing AND duties
     (periods, places, required counts, assignments) together.
     Each mode keeps its own snapshot, so returning to normal
     restores timing and duties as they were, and Ramadan edits
     stay saved for Ramadan. No button in every tab. */
  function modeSnapshotOf(state) {
    var cfg = (state && state.config) || {};
    return clone({
      periodsPerDay: cfg.periodsPerDay || CONFIG.periodsPerDay,
      plan: cfg.plan || null, planByGrade: cfg.planByGrade || null,
      planBySection: cfg.planBySection || null,
      activitySubjects: cfg.activitySubjects || null,
      thirdLanguage: cfg.thirdLanguage || null,
      timing: state && state.timing ? state.timing : null,
      duties: state && state.duties ? state.duties : null,
      // Claude review 2026-12-25 (item 7, verified): the timetable
      // itself is per-mode. Without it Ramadan generation overwrote
      // the normal 468-cell grid and returning lost 65 lessons.
      timetable: state && state.timetable ? state.timetable : null,
      loadAdjustments: state && state.loadAdjustments
        ? state.loadAdjustments : null
    });
  }
  function applyModeSnapshot(state, snap) {
    state.config = state.config || {};
    state.config.periodsPerDay = clone(snap.periodsPerDay);
    state.config.plan = clone(snap.plan);
    state.config.planByGrade = clone(snap.planByGrade);
    state.config.planBySection = clone(snap.planBySection);
    state.config.activitySubjects = clone(snap.activitySubjects);
    state.config.thirdLanguage = clone(snap.thirdLanguage);
    if (snap.timing) state.timing = clone(snap.timing);
    // Legacy snapshots saved before duties joined the switch have
    // no duties: keep the current duties as that mode's starting
    // point instead of wiping them; the next switch saves them.
    if (snap.duties) state.duties = clone(snap.duties);
    // A snapshot with a timetable restores that mode's grid exactly;
    // a legacy snapshot without one (or first Ramadan entry) starts
    // that mode empty instead of showing the other mode's grid on
    // this mode's week. The other mode's grid is safe in its own
    // snapshot, taken just before the switch.
    state.timetable = snap.timetable ? clone(snap.timetable)
      : { cells: [], unplaced: [], complete: false, generatedAt: null };
    if (snap.loadAdjustments)
      state.loadAdjustments = clone(snap.loadAdjustments);
  }
  /* switchTimetableMode(state, 'ramadan'|'normal') -> new state (pure).
     Each mode keeps its own plan/periods/timing/duties snapshot, so
     returning to normal restores the 36-lesson plan, timing and
     duties exactly, and Ramadan duties edits survive the round trip.
     First entry to Ramadan carries current duties over as the
     starting point for his Ramadan places/counts edits. */
  function switchTimetableMode(state, mode) {
    var next = clone(state || {});
    next.config = next.config || {};
    var target = mode === 'ramadan' ? 'ramadan' : 'normal';
    var current = next.config.mode === 'ramadan' ? 'ramadan' : 'normal';
    if (target === current) return next;
    var snaps = (next.config.modeSnapshots &&
      typeof next.config.modeSnapshots === 'object')
      ? next.config.modeSnapshots : {};
    snaps[current] = modeSnapshotOf(next);
    next.config.modeSnapshots = snaps;
    if (snaps[target]) {
      applyModeSnapshot(next, snaps[target]);
    } else if (target === 'ramadan') {
      var third = thirdLanguageOf(next);
      var matrix = planByGradeOf(next);
      Object.keys(matrix).forEach(function (g) {
        var hasThird = third.enabled && third.grades.indexOf(Number(g)) >= 0;
        matrix[g] = reducePlanForRamadan(matrix[g], hasThird);
      });
      next.config.planByGrade = matrix;
      var firstGrade = Object.keys(matrix).sort()[0];
      next.config.plan = clone(matrix[firstGrade] || CONFIG.defaultPlan);
      if (next.config.planBySection &&
          Object.keys(next.config.planBySection).length) {
        var bySection = {};
        Object.keys(next.config.planBySection).forEach(function (cid) {
          var base = planForClass(state, cid);
          Object.keys(next.config.planBySection[cid]).forEach(function (subj) {
            base[resolveSubject(subj, third)] =
              Math.max(0, Math.floor(num(next.config.planBySection[cid][subj])));
          });
          bySection[cid] = reducePlanForRamadan(base,
            thirdAppliesToClass(third, cid));
        });
        next.config.planBySection = bySection;
      }
      // Activity overlay must agree with the reduced plan: sections
      // with a third language lose one activity lesson (proposal).
      var act = activitySubjectsOf(next);
      if (act.enabled && third.enabled && act.subjects.length) {
        var cutSubject = act.subjects.slice().sort(function (a, b) {
          return num(act.periods[b]) - num(act.periods[a]);
        })[0];
        var allClasses = arr(next.classes).map(String);
        var chosen = act.sections[cutSubject];
        act.sectionPeriods[cutSubject] = act.sectionPeriods[cutSubject] || {};
        allClasses.forEach(function (cid) {
          if (!thirdAppliesToClass(third, cid)) return;
          if (Array.isArray(chosen) && chosen.indexOf(cid) < 0) return;
          var cur = act.sectionPeriods[cutSubject][cid] != null
            ? act.sectionPeriods[cutSubject][cid]
            : Math.max(0, Math.floor(num(act.periods[cutSubject])));
          act.sectionPeriods[cutSubject][cid] = Math.max(0, cur - 1);
        });
        if (!Array.isArray(act.sections[cutSubject]))
          act.sections[cutSubject] = allClasses.filter(function (cid) {
            return act.sectionPeriods[cutSubject][cid] == null ||
              act.sectionPeriods[cutSubject][cid] > 0 ||
              !thirdAppliesToClass(third, cid);
          });
        next.config.activitySubjects = act;
      }
      next.config.periodsPerDay = [7, 7, 7, 7, 3];
      next.timing = ramadanTiming();
      next.timetable = { cells: [], unplaced: [], complete: false,
        generatedAt: null };
    } else {
      next.config.periodsPerDay = CONFIG.periodsPerDay.slice();
      next.timing = defaultTiming();
      next.timetable = { cells: [], unplaced: [], complete: false,
        generatedAt: null };
    }
    next.config.mode = target;
    return next;
  }
  /* applyRestoredTimetable(state, restored) -> new state (pure).
     Audit 2026-12-29 (bundle A1): restoring a generation draft from
     the other mode used to place the restored grid into the current
     state FIRST and only then switch mode, so the switch snapshot
     stored the restored grid as the current mode's own grid and
     copied back only config/timing — duties and load adjustments of
     both modes were corrupted/lost. Here the mode switch runs on
     the untouched current state (snapshotting its grid, duties and
     load adjustments under its own mode, and bringing the target
     mode's duties/load adjustments back), and only then is the
     restored grid placed. Same-mode restore keeps duties as they are. */
  function applyRestoredTimetable(state, restored) {
    var next = clone(state || {});
    var tt = clone(restored || {});
    if (tt.mode && (!next.config || next.config.mode !== tt.mode))
      next = switchTimetableMode(next, tt.mode);
    next.config = next.config || {};
    next.timetable = tt;
    if (tt.periodsPerDay)
      next.config.periodsPerDay = tt.periodsPerDay.slice();
    syncRedistributedCellMoved(next);
    // Explicit restore = accept this timetable on the CURRENT
    // inputs: recompute the fingerprint so the edit grid is not
    // hidden as stale. The backup's own stored fingerprint is
    // untouched (it lives on the backup, not on this clone).
    try { next.timetable.generationFingerprint = generationFingerprint(next); }
    catch (e) { next.timetable.generationFingerprint = null; }
    return next;
  }
  function timingGroupForGrade(grade) { return Number(grade) >= 7 ? 'g78' : 'g56'; }
  function timingGroupForClass(classId) { return timingGroupForGrade(gradeOfClass(classId)); }
  function scheduleFor(state, group, day) {
    var t = timingOf(state);
    var g = t.groups[group === 'g78' ? 'g78' : 'g56'];
    return Number(day) === 4 ? g.friday : g.schedule;
  }
  // buildTiming(timing) -> {settings, groups:{g56:{schedule,friday},g78:{...}}}
  function buildTiming(timing) {
    var t = normalizeTiming(timing);
    return { settings: t, groups: t.groups };
  }
  // periodTime(state, day, period, groupOrClassId?) — group from class id
  // when given; defaults to g56 only when no class context exists.
  function periodTime(state, day, period, groupOrClassId) {
    var group = groupOrClassId === 'g78' || groupOrClassId === 'g56'
      ? groupOrClassId : (groupOrClassId != null && groupOrClassId !== ''
        ? timingGroupForClass(groupOrClassId) : 'g56');
    var row = scheduleFor(state, group, day).filter(function (r) {
      return r.kind === 'lesson' && r.period === Number(period);
    })[0];
    return row ? { day: Number(day), period: Number(period), group: group,
      start: row.start, end: row.end } : null;
  }
  function periodTimeLabel(state, day, period, groupOrClassId) {
    var r = periodTime(state, day, period, groupOrClassId);
    return r ? r.start + '–' + r.end : '';
  }
  function subjectAbbreviations(subjects) {
    return arr(subjects).map(subjectAbbreviation);
  }
  function shortTeacherName(name) {
    return String(name == null ? '' : name).trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' ');
  }
  /* Mahmoud 2026-12-26: he controls how a teacher's name appears in
     the timetable. displayName (set in the teacher edit popup) wins;
     empty falls back to the automatic two-word short name. The full
     name itself is never changed by this. */
  function teacherDisplayName(state, idOrTeacher) {
    var t = idOrTeacher && typeof idOrTeacher === 'object'
      ? idOrTeacher : teacherById(state, idOrTeacher);
    if (!t) return shortTeacherName(String(idOrTeacher == null ? '' : idOrTeacher));
    var dn = String(t.displayName || '').trim();
    return dn || shortTeacherName(t.name);
  }
  /* Merge consecutive empty free cells (same reason) into one run.
   * Never across a day boundary: Mon period 8 and Tue period 1 are
   * not one run (each day renders/prints/merges on its own).
   * Returns [{start,span,free}] indexes into cells; non-free cells
   * are single runs with free:null. */
  function mergeFreeRuns(cells) {
    var runs = [], i = 0;
    cells = arr(cells);
    while (i < cells.length) {
      var c = cells[i];
      if (c && c.empty && c.free && c.free.visible !== false && c.free.label) {
        var j = i + 1;
        while (j < cells.length && cells[j].empty && cells[j].free && cells[j].free.visible !== false && cells[j].free.label &&
          cells[j].free.reasonKey === c.free.reasonKey &&
          cells[j].free.label === c.free.label &&
          (cells[j].day == null || cells[j - 1].day == null ||
            (cells[j].day === cells[j - 1].day &&
             (cells[j].period == null || cells[j - 1].period == null ||
              cells[j].period === cells[j - 1].period + 1)))) j++;
        runs.push({ start: i, span: j - i, free: c.free });
        i = j;
      } else { runs.push({ start: i, span: 1, free: null }); i++; }
    }
    return runs;
  }

  /* ---------- المناوبات (duties): فترات × أماكن ----------
   * Rebuilt 2026-12-22 (Mahmoud): places are defined PER PERIOD (name +
   * required count + fixed person or chosen later), periods can be added
   * or deleted, and the roster is teachers plus extra people (safety
   * officers / administrators) each with a limit and an exempt tick.
   * Legacy data (global places, no periodPlaces) migrates by replicating
   * its places into every period, preserving assignments exactly. */
  var DUTY_PERIOD_DEFS = [
    { id: 'morning', name: 'الفترة الصباحية', kind: 'assembly', group: 'both' },
    { id: 'break56', name: 'الفسحة الأولى خامس وسادس', kind: 'break', group: 'g56' },
    { id: 'break78', name: 'الفسحة الأولى سابع وثامن', kind: 'break', group: 'g78' },
    { id: 'prayer56', name: 'الفسحة الثانية خامس وسادس', kind: 'prayer', group: 'g56' },
    { id: 'prayer78', name: 'الفسحة الثانية سابع وثامن', kind: 'prayer', group: 'g78' }
  ];
  var DUTY_PERIODS = DUTY_PERIOD_DEFS.slice(0, 3);
  // Mahmoud 2026-12-24: the school places he registers first, then
  // drags each into only the periods that need it. Periods start empty.
  var DUTY_PLACE_CATALOG = ['الحافلات', 'مدخل السادس والخامس',
    'مدخل السابع والثامن', 'السيارات الخاصة', 'الساحة', 'ممر المسرح',
    'ممر الخامس', 'ممر السادس', 'ممر السابع', 'ممر الثامن', 'المقصف'];
  var DEFAULT_DUTY_PLACES = DUTY_PLACE_CATALOG.slice();
  /* Bus duties (Mahmoud 2026-12-24): he sets the bus count first
   * (17 at his school), supervisors are one or more general
   * supervisors each with a «كل الأيام» box plus five day boxes, and
   * bus monitors are chosen manually from the duty roster first;
   * the auto option then distributes the rest among roster teachers
   * who teach the last period that day. manual marks the cells he
   * set himself, which auto distribution never overwrites. */
  function defaultBuses() {
    return { count: 17, supervisors: [], assignments: {}, manual: {},
      rosterRemovedIds: [], // separate bus roster (Mahmoud 2026-12-27)
      options: { lastPeriodOnly: true, busesPerMonitor: 'multiple',
        excludeReserve: false } };
  }
  function normalizeBuses(raw, removedIds, knownIds) {
    var out = defaultBuses(), r = (raw && typeof raw === 'object') ? raw : {};
    var removed = {};
    arr(removedIds).forEach(function (id) { removed[String(id)] = 1; });
    function personId(v) {
      if (v == null || v === '' || removed[String(v)]) return null;
      if (knownIds && !knownIds[String(v)]) return null;
      return String(v);
    }
    if (r.count != null && r.count !== '')
      out.count = Math.max(0, Math.min(200, Math.floor(num(r.count, 17))));
    out.rosterRemovedIds = Object.keys(removed);
    var bo = (r.options && typeof r.options === 'object') ? r.options : {};
    out.options = {
      lastPeriodOnly: bo.lastPeriodOnly !== false,
      busesPerMonitor: bo.busesPerMonitor === 'one' ? 'one' : 'multiple',
      excludeReserve: !!bo.excludeReserve };
    out.supervisors = arr(r.supervisors).map(function (row) {
      row = (row && typeof row === 'object') ? row : {};
      var days = {};
      for (var day = 0; day < CONFIG.DAYS.length; day++)
        days[day] = personId(row.days && row.days[day]);
      // «كل الأيام» alone must reach every day (it used to be
      // ignored by busSupervisorsOnDay, which reads days only).
      var allId = personId(row.all);
      if (allId) for (var d2 = 0; d2 < CONFIG.DAYS.length; d2++)
        if (!days[d2]) days[d2] = allId;
      // Mahmoud 2026-12-25: each row is a PLACE beside the buses
      // (entrance/exit...) with its own supervisor(s) he assigns;
      // legacy rows keep the «المشرف العام» name.
      return { name: String(row.name || '').trim() || 'المشرف العام',
        all: allId, days: days };
    });
    // Empty place rows are kept: «إضافة مكان» opens a blank
    // row for him to fill; print and Excel skip blank rows.
    var assignments = {}, manual = {};
    if (r.assignments && typeof r.assignments === 'object') {
      Object.keys(r.assignments).forEach(function (busKey) {
        var bus = Math.floor(num(busKey));
        if (bus < 1 || bus > out.count) return;
        var byDay = r.assignments[busKey];
        if (!byDay || typeof byDay !== 'object') return;
        Object.keys(byDay).forEach(function (dayKey) {
          var day = Math.floor(num(dayKey));
          if (day < 0 || day >= CONFIG.DAYS.length) return;
          var id = personId(byDay[dayKey]);
          if (!id) return;
          assignments[bus] = assignments[bus] || {};
          assignments[bus][day] = id;
          if (r.manual && r.manual[busKey] && r.manual[busKey][dayKey]) {
            manual[bus] = manual[bus] || {};
            manual[bus][day] = true;
          }
        });
      });
    }
    out.assignments = assignments;
    out.manual = manual;
    return out;
  }
  function defaultDuties() {
    var periodPlaces = {};
    DUTY_PERIODS.forEach(function (per) { periodPlaces[per.id] = []; });
    return {
      periods: clone(DUTY_PERIODS),
      places: DEFAULT_DUTY_PLACES.map(function (name, i) {
        return { id: 'place' + (i + 1), name: name, required: 1, safety: false };
      }),
      periodPlaces: periodPlaces, // {periodId:[{placeId,required,fixedTeacherIds}]}
      extraPeople: [], // [{id,name,role}] — all roster auto-fills
      rosterRemovedIds: [], // deleted from «المناوبون» = exempt (Mahmoud)
      assignments: {}, // {periodId:{placeId:{day:[personId,...]}}}
      // Mahmoud 2026-12-24: general instructions printed with the
      // duties, and the separate bus-duty table. Both live inside
      // duties, so the Ramadan snapshot and the comprehensive
      // backup carry them with no extra plumbing.
      printNotes: '',
      catalogVersion: 1, // catalog already offered; deletions stick
      removedPlaceNames: [],
      buses: defaultBuses(),
      maxPerTeacher: null, // abolished 2026-12-28: no duty limit
      teacherLimits: {}, // legacy {personId:{exempt:bool}} only
      fairByLoad: true
    };
  }
  function normalizeDuties(raw, stateOpt) {
    var d = defaultDuties(), r = (raw && typeof raw === 'object') ? raw : {};
    var legacyNames = { break56: 'فسحة 5+6', break78: 'فسحة 7+8',
      prayer56: 'فسحة صلاة 5+6', prayer78: 'فسحة صلاة 7+8' };
    var cleanedPeriodTimes = 0;
    var periods = Array.isArray(r.periods) && r.periods.length ? r.periods.map(function (p, i) {
      var base = DUTY_PERIOD_DEFS.filter(function (x) { return x.id === (p && p.id); })[0] || {};
      var name = String((p && p.name) || base.name || ('فترة ' + (i + 1)));
      if (base.id && name === legacyNames[base.id]) name = base.name;
      var out = { id: String((p && p.id) || base.id || ('period' + (i + 1))),
        name: name,
        kind: String((p && p.kind) || base.kind || 'break'),
        group: ['g56', 'g78', 'both'].indexOf(p && p.group) >= 0 ? p.group : (base.group || 'both') };
      if (p && (p.start || p.end)) {
        // Invalid custom timing (end <= start / malformed) used to
        // disable every conflict check for the period: strip it and
        // count the clean; a custom period then has no timing, so
        // its assignments are cleaned below like any untimed day.
        var timeOk = dutyClockOk(p.start) && dutyClockOk(p.end) &&
          timeToMin(p.end) > timeToMin(p.start);
        if (timeOk) {
          /* Mahmoud 2026-12-29 night: a duty period is known by
             its TIMING, never by its name («الفسحة الأولى صغار»
             tells the program nothing). When he sets start/end
             in step 2, kind+band are derived from the clock
             against the school timing, so conflicts, band
             eligibility and mixing follow the timing.
             Audit 2026-12-30: a clock time that IS exactly an
             official slot (assembly / a band's break / second
             break) must not stay a fixed Mon-Fri clock: Friday
             (and Ramadan) follow their own timing for that
             slot, so the period becomes canonical kind+group
             with no start/end. A truly custom clock stays
             fixed every day, as he typed it. */
          var canon = stateOpt
            ? dutyCanonicalTiming(stateOpt, p.start, p.end) : null;
          if (canon) {
            out.kind = canon.kind; out.group = canon.group;
          } else {
            out.start = String(p.start); out.end = String(p.end);
            if (stateOpt) {
              var cls = dutyClassifyTiming(stateOpt, out.start, out.end);
              if (cls) { out.kind = cls.kind; out.group = cls.group; }
            }
          }
        }
        else cleanedPeriodTimes++;
      }
      return out;
    }) : d.periods;
    var originalPlaces = Array.isArray(r.places) && r.places.length ? r.places.map(function (p, i) {
      return { id: String((p && p.id) || ('place' + (i + 1))),
        name: String((p && p.name) || ('مكان ' + (i + 1))),
        required: Math.min(10, Math.max(0, Math.floor(num(p && p.required, 1)))),
        safety: false }; // safety tick deleted (Mahmoud 2026-12-24)
    }) : null;
    var places = originalPlaces ? originalPlaces.slice() : d.places;
    var removedPlaceNames = arr(r.removedPlaceNames).map(String)
      .filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    // Catalog merge ONLY for a legacy file (no catalogVersion flag
    // yet): a place he deleted or renamed in a current file must
    // never be resurrected by normalize (2026-12-26 bundle). The
    // removed-names registry is honoured even in a legacy file.
    if (originalPlaces && r.catalogVersion == null) {
      var knownPlaceNames = {}, knownPlaceIds = {};
      places.forEach(function (pl) {
        knownPlaceNames[pl.name] = 1; knownPlaceIds[pl.id] = 1;
      });
      DUTY_PLACE_CATALOG.forEach(function (name, i) {
        if (knownPlaceNames[name] ||
            removedPlaceNames.indexOf(name) >= 0) return;
        var id = 'place-default-' + (i + 1);
        while (knownPlaceIds[id]) id += '-x';
        knownPlaceIds[id] = 1;
        places.push({ id: id, name: name, required: 1, safety: false });
      });
    }
    var placeIds = {};
    places.forEach(function (pl) { placeIds[pl.id] = pl; });
    var periodPlaces = {};
    var hasPeriodPlaces = r.periodPlaces && typeof r.periodPlaces === 'object';
    periods.forEach(function (per) {
      var list = hasPeriodPlaces ? arr(r.periodPlaces[per.id]) : null;
      if (!list) {
        // Legacy global places: they applied to every period.
        list = (originalPlaces || []).map(function (pl) {
          return { placeId: pl.id, required: pl.required, fixedTeacherIds: [] };
        });
      }
      var seen = {};
      periodPlaces[per.id] = list.filter(function (e) {
        return e && placeIds[String(e.placeId)] && !seen[String(e.placeId)] &&
          (seen[String(e.placeId)] = 1);
      }).map(function (e) {
        // Fixed supervisors: one dropdown per required slot
        // (Mahmoud 2026-12-25); legacy single fixedTeacherId
        // migrates to a one-item list.
        var fixedIds = arr(e.fixedTeacherIds).concat(
          e.fixedTeacherId ? [e.fixedTeacherId] : [])
          .map(String).filter(function (id, i, all) {
            return id && all.indexOf(id) === i;
          });
        var req = Math.min(10, Math.max(0, Math.floor(num(e.required,
          placeIds[String(e.placeId)].required))));
        return { placeId: String(e.placeId), required: req,
          fixedTeacherIds: fixedIds.slice(0, req),
          fixedTeacherId: fixedIds[0] || null };
      });
    });
    var extraPeople = arr(r.extraPeople).filter(function (x) {
      return x && x.id && String(x.name || '').trim();
    }).map(function (x) {
      return { id: String(x.id), name: String(x.name).trim(),
        role: String(x.role || 'أخرى') };
    });
    var limits = {};
    if (r.teacherLimits && typeof r.teacherLimits === 'object') {
      Object.keys(r.teacherLimits).forEach(function (id) {
        var l = r.teacherLimits[id] || {};
        // Limit abolished (Mahmoud 2026-12-28 evening): any old
        // max in the file is dropped; only legacy exempt stays.
        if (l.exempt) limits[id] = { max: null, exempt: true };
      });
    }
    // Exemption is deletion from the roster (Mahmoud 2026-12-24):
    // legacy exempt ticks become roster removals, same effect.
    var rosterRemovedIds = [];
    arr(r.rosterRemovedIds).forEach(function (id) {
      if (id != null && id !== '' &&
          rosterRemovedIds.map(String).indexOf(String(id)) < 0)
        rosterRemovedIds.push(id);
    });
    Object.keys(limits).forEach(function (id) {
      if (limits[id].exempt &&
          rosterRemovedIds.map(String).indexOf(String(id)) < 0)
        rosterRemovedIds.push(id);
    });
    var assignments = {}, cleanedAssignments = cleanedPeriodTimes;
    if (r.assignments && typeof r.assignments === 'object') {
      periods.forEach(function (per) {
        var byPlace = r.assignments[per.id];
        if (!byPlace || typeof byPlace !== 'object') return;
        assignments[per.id] = {};
        var configured = {};
        periodPlaces[per.id].forEach(function (e) {
          configured[e.placeId] = e;
        });
        if (!hasPeriodPlaces) {
          // Legacy global places: an assignment for a listed place
          // is configured even though periodPlaces did not exist.
          places.forEach(function (pl) {
            if (!configured[pl.id])
              configured[pl.id] = {
                placeId: pl.id, required: 99, fixedTeacherIds: [] };
          });
        }
        Object.keys(byPlace).forEach(function (placeId) {
          var byDay = byPlace[placeId];
          if (!byDay || typeof byDay !== 'object') return;
          if (!configured[placeId]) {
            // Assignment in a place not configured for this period.
            Object.keys(byDay).forEach(function (day) {
              cleanedAssignments += arr(byDay[day]).filter(Boolean).length;
            });
            return;
          }
          assignments[per.id][placeId] = {};
          Object.keys(byDay).forEach(function (day) {
            var dayNum = Number(day);
            var seenIds = {}, ids = arr(byDay[day]).filter(function (x) {
              if (x == null || x === '' || seenIds[String(x)]) return false;
              seenIds[String(x)] = 1; return true;
            });
            if (!isFinite(dayNum) || dayNum < 0 ||
                dayNum >= CONFIG.DAYS.length ||
                Math.floor(dayNum) !== dayNum) {
              cleanedAssignments += ids.length; return;
            }
            if (ids.length) assignments[per.id][placeId][day] = ids;
          });
        });
      });
    }
    var maxPerTeacher = null; // no duty limit any more
    // With state known, clean what cannot be a real assignment:
    // roster-removed / ghost people, a day whose period has no
    // timing, more people than required, and one person in two
    // time-overlapping duties. Legitimate assignments are kept
    // exactly; the cleaned count is named on the result.
    var knownPeople = null;
    if (stateOpt) {
      knownPeople = {};
      teachersOf(stateOpt).forEach(function (t) {
        knownPeople[String(t.id)] = 1;
      });
      extraPeople.forEach(function (x) { knownPeople[String(x.id)] = 1; });
      rosterRemovedIds.forEach(function (id) {
        delete knownPeople[String(id)];
      });
      Object.keys(limits).forEach(function (id) {
        if (limits[id].exempt) delete knownPeople[String(id)];
      });
      // Ghost / removed fixed supervisors leave the fixed list too.
      periods.forEach(function (per) {
        periodPlaces[per.id].forEach(function (e) {
          var before = e.fixedTeacherIds.length;
          e.fixedTeacherIds = e.fixedTeacherIds.filter(function (id) {
            return !!knownPeople[String(id)];
          });
          cleanedAssignments += before - e.fixedTeacherIds.length;
          e.fixedTeacherId = e.fixedTeacherIds[0] || null;
        });
      });
      var keptSlots = {}; // day|person -> [{start,end}]
      var normLessonIdx = dutyLessonTimes(stateOpt);
      periods.forEach(function (per) {
        periodPlaces[per.id].forEach(function (e) {
          var byDay = (assignments[per.id] || {})[e.placeId] || {};
          Object.keys(byDay).forEach(function (day) {
            var slot = dutyPeriodTimeOf(periods, stateOpt, per.id,
              Number(day));
            var ids = arr(byDay[day]);
            if (!slot) {
              cleanedAssignments += ids.length;
              delete byDay[day]; return;
            }
            var kept = [];
            ids.forEach(function (id) {
              if (!knownPeople[String(id)]) {
                cleanedAssignments++; return;
              }
              if (kept.length >= e.required) {
                cleanedAssignments++; return;
              }
              var k = day + '|' + id;
              var clash = arr(keptSlots[k]).some(function (other) {
                return intervalsOverlap(slot, other);
              });
              // Audit 2026-12-30: an assignment that now clashes
              // with a lesson (timing changed / timetable
              // regenerated), or falls on a delegation / full
              // free day, is not a real assignment either; clean
              // and count it like the ghost/overlap cases, never
              // keep it silently in the printed duties.
              if (!clash && dutyConflictOf({ periods: periods },
                  stateOpt, id, Number(day), per.id,
                  normLessonIdx, slot)) clash = true;
              if (clash) { cleanedAssignments++; return; }
              kept.push(id);
              (keptSlots[k] = keptSlots[k] || []).push(slot);
            });
            if (kept.length) byDay[day] = kept;
            else delete byDay[day];
          });
        });
      });
    }
    // Fixed person (ثابت دائم): same person, same period, same
    // place, every day. Materialised ONLY when state is known
    // (2026-12-26 bundle, HIGH): without state the old code
    // invented a 00:00 slot and materialised the fixed person on
    // every day, bypassing lesson clashes, Friday timing and the
    // general limit. Guards: timing exists that day, no
    // time-overlapping duty elsewhere that day (any period, so
    // Ramadan break56/break78 sharing one slot cannot double),
    // no clashing lesson, individual-or-general limit, and never
    // more people in the cell than required.
    var fixedLessonIdx = stateOpt ? dutyLessonTimes(stateOpt) : null;
    function fixedLessonClash(fid, slot, day, periodId) {
      if (!stateOpt || !slot) return false;
      return dutyConflictOf({ periods: periods }, stateOpt, fid,
        Number(day), periodId, fixedLessonIdx, slot);
    }
    function countAssignmentsOf(fid) {
      var n = 0;
      Object.keys(assignments).forEach(function (pp) {
        Object.keys(assignments[pp]).forEach(function (pl) {
          Object.keys(assignments[pp][pl]).forEach(function (dd) {
            if (arr(assignments[pp][pl][dd]).map(String)
                .indexOf(String(fid)) >= 0) n++;
          });
        });
      });
      return n;
    }
    if (stateOpt) periods.forEach(function (per) {
      periodPlaces[per.id].forEach(function (e) {
       arr(e.fixedTeacherIds).forEach(function (fid) {
        if (!fid || !knownPeople[String(fid)] || e.required <= 0) return;
        assignments[per.id] = assignments[per.id] || {};
        assignments[per.id][e.placeId] =
          assignments[per.id][e.placeId] || {};
        for (var day = 0; day < CONFIG.DAYS.length; day++) {
          var slot = dutyPeriodTimeOf(periods, stateOpt, per.id, day);
          if (!slot) continue;
          var cur = arr(assignments[per.id][e.placeId][day]).slice();
          if (cur.map(String).indexOf(String(fid)) >= 0) continue;
          if (cur.length >= e.required) continue;
          var overlapping = periods.some(function (otherPer) {
            var otherSlot = dutyPeriodTimeOf(periods, stateOpt,
              otherPer.id, day);
            if (!otherSlot || !intervalsOverlap(slot, otherSlot))
              return false;
            return periodPlaces[otherPer.id].some(function (other) {
              if (otherPer.id === per.id &&
                  other.placeId === e.placeId) return false;
              return arr(((assignments[otherPer.id] || {})[other.placeId] || {})[day])
                .map(String).indexOf(String(fid)) >= 0;
            });
          });
          if (overlapping) continue;
          if (fixedLessonClash(fid, slot, day, per.id)) continue;
          cur.push(fid);
          assignments[per.id][e.placeId][day] = cur;
        }
       });
      });
    });
    var busesNorm = normalizeBuses(r.buses,
        // Separate bus roster: a legacy file (no bus list yet) seeds
        // it from the main exemptions so nothing silently returns;
        // once saved, the two lists move independently.
        (r.buses && Array.isArray(r.buses.rosterRemovedIds))
          ? r.buses.rosterRemovedIds : rosterRemovedIds,
        stateOpt ? (function () {
          var bk = {};
          teachersOf(stateOpt).forEach(function (t) { bk[String(t.id)] = 1; });
          extraPeople.forEach(function (x) { bk[String(x.id)] = 1; });
          var br = (r.buses && Array.isArray(r.buses.rosterRemovedIds))
            ? r.buses.rosterRemovedIds : rosterRemovedIds;
          arr(br).forEach(function (id) { delete bk[String(id)]; });
          return bk;
        })() : null);
    /* Bus posts that stopped being real (evening audit
       2026-12-30): duty assignments were cleaned when a
       teacher became delegated / full-free that day, but bus
       monitors and bus-place supervisors stayed in the table
       and the print as if present, and auto distribution kept
       a manual bus for a delegated teacher. Clean and count
       them like duty assignments: blocked that day, one
       person on two bus places the same day (first place
       kept), and a place supervisor also holding a bus that
       day (the place post is kept, as auto distribution
       already excludes supervisors from the bus pool). */
    if (stateOpt) {
      var busBlocked = function (id, day) {
        return !!dutyBlockedInfo(stateOpt, id, day,
          periodTime(stateOpt, day,
            lastPeriodOfDay(stateOpt, day), 'g78'));
      };
      var supByDay = {};
      busesNorm.supervisors.forEach(function (row) {
        for (var sday = 0; sday < CONFIG.DAYS.length; sday++) {
          var sid = row.days[sday];
          if (!sid) continue;
          if (busBlocked(sid, sday) ||
              (supByDay[sday] && supByDay[sday][String(sid)])) {
            row.days[sday] = null;
            cleanedAssignments++;
          } else {
            supByDay[sday] = supByDay[sday] || {};
            supByDay[sday][String(sid)] = 1;
          }
        }
        var firstSup = row.days[0], sameSup = true;
        for (var sd2 = 1; sd2 < CONFIG.DAYS.length; sd2++)
          if (String(row.days[sd2] || '') !== String(firstSup || ''))
            sameSup = false;
        row.all = sameSup ? firstSup : null;
      });
      Object.keys(busesNorm.assignments).forEach(function (bus) {
        Object.keys(busesNorm.assignments[bus]).forEach(function (day) {
          var bid = busesNorm.assignments[bus][day];
          if (busBlocked(bid, Number(day)) ||
              (supByDay[day] && supByDay[day][String(bid)])) {
            delete busesNorm.assignments[bus][day];
            if (busesNorm.manual[bus])
              delete busesNorm.manual[bus][day];
            cleanedAssignments++;
          }
        });
        if (!Object.keys(busesNorm.assignments[bus]).length)
          delete busesNorm.assignments[bus];
        if (busesNorm.manual[bus] &&
            !Object.keys(busesNorm.manual[bus]).length)
          delete busesNorm.manual[bus];
      });
    }
    return { periods: periods, places: places, periodPlaces: periodPlaces,
      extraPeople: extraPeople, rosterRemovedIds: rosterRemovedIds,
      assignments: assignments, cleanedAssignments: cleanedAssignments,
      catalogVersion: 1, removedPlaceNames: removedPlaceNames,
      printNotes: typeof r.printNotes === 'string' ? r.printNotes : '',
      buses: busesNorm,
      maxPerTeacher: maxPerTeacher,
      teacherLimits: limits,
      // Counts table awaiting his approval (audit 2026-12-30):
      // his +/- edits used to live only in page memory and were
      // lost on reload. It rides inside duties, so the local
      // draft, timetable.json, the comprehensive backup and the
      // per-mode snapshot all carry it; the UI revalidates it
      // against the current data before approval.
      quotaDraft: normalizeQuotaDraft(r.quotaDraft),
      fairByLoad: r.fairByLoad !== false };
  }
  function dutiesOf(state) { return normalizeDuties(state && state.duties, state); }
  // Places configured for one period, merged with their definitions.
  function dutyPlacesForPeriod(duties, periodId) {
    var byId = {};
    duties.places.forEach(function (pl) { byId[pl.id] = pl; });
    return arr(duties.periodPlaces && duties.periodPlaces[periodId])
      .filter(function (e) { return byId[e.placeId]; })
      .map(function (e) {
        var pl = byId[e.placeId];
        return { id: pl.id, name: pl.name, safety: !!pl.safety,
          required: e.required,
          fixedTeacherIds: arr(e.fixedTeacherIds).slice(),
          fixedTeacherId: arr(e.fixedTeacherIds)[0] || null };
      });
  }
  function dutyPeople(state, scope) {
    return dutyPeopleOf(dutiesOf(state), state, scope);
  }
  function dutyPeopleOf(duties, state, scope) {
    var removed = {};
    arr(scope === 'bus' ? duties.buses.rosterRemovedIds
      : duties.rosterRemovedIds).forEach(function (id) {
        removed[String(id)] = 1;
      });
    return teachersOf(state).filter(function (t) {
      return !removed[String(t.id)];
    }).map(function (t) {
      return { id: t.id, name: t.name, role: teacherTypeLabel(t), extra: false };
    }).concat(duties.extraPeople.filter(function (x) {
      return !removed[String(x.id)];
    }).map(function (x) {
      return { id: x.id, name: x.name, role: x.role, extra: true };
    }));
  }
  function busDutyPeople(state) { return dutyPeople(state, 'bus'); }
  // Exempt area under each roster: teachers/extra people removed
  // from that list, restorable (Mahmoud 2026-12-27).
  function dutyExemptPeople(state, scope) {
    var duties = dutiesOf(state), removed = {};
    arr(scope === 'bus' ? duties.buses.rosterRemovedIds
      : duties.rosterRemovedIds).forEach(function (id) {
        removed[String(id)] = 1;
      });
    return teachersOf(state).filter(function (t) {
      return removed[String(t.id)];
    }).map(function (t) {
      return { id: t.id, name: t.name, role: teacherTypeLabel(t),
        extra: false };
    }).concat(duties.extraPeople.filter(function (x) {
      return removed[String(x.id)];
    }).map(function (x) {
      return { id: x.id, name: x.name, role: x.role, extra: true };
    }));
  }
  /*
   * dutySuggestedLimits(state) -> {need, rosterCount, byId}
   * Suggested individual limit from the actual need (required places
   * x days each period exists) shared by lesson DENSITY, not raw
   * load (Mahmoud 2026-12-24): because of free/delegation days a
   * 15-lesson teacher attending three days is denser than a
   * 20-lesson teacher over five, so density (the Friday effective
   * load) decides who is pressed and who covers the shortages.
   * Everyone on the roster is in auto-fill (Mahmoud 2026-12-25);
   * exemption is deletion from the roster. Never below duties
   * already assigned.
   */
  function dutySuggestedLimits(state) {
    /* Limit abolished (Mahmoud 2026-12-28 evening): kept only
       as a need/roster report; byId is null for everyone and
       nothing applies a limit anywhere. Fairness in
       autoAssignDuties is by counts/density score, not a cap. */
    var duties = dutiesOf(state), need = 0;
    duties.periods.forEach(function (per) {
      var days = 0;
      for (var day = 0; day < CONFIG.DAYS.length; day++)
        if (dutyPeriodTime(state, per.id, day)) days++;
      dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
        need += Math.max(0, pl.required) * days;
      });
    });
    var byId = {}, people = dutyPeopleOf(duties, state);
    people.forEach(function (tc) { byId[tc.id] = null; });
    return { need: need, rosterCount: people.length,
      eligibleCount: people.length, byId: byId };
  }
  function dutyPersonName(state, id) {
    var extra = dutiesOf(state).extraPeople.filter(function (x) {
      return String(x.id) === String(id);
    })[0];
    return extra ? extra.name : teacherName(state, id);
  }
  // Name as it appears in print/Excel: a teacher's chosen displayName
  // wins; extra duty people (not teachers) keep their short name.
  function dutyDisplayName(state, id) {
    return teacherById(state, id) ? teacherDisplayName(state, id)
      : shortTeacherName(dutyPersonName(state, id));
  }
  function dutyClockOk(t) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(t == null ? '' : t));
    return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
  }
  /* dutyCanonicalTiming(state, start, end) -> {kind, group} | null
   * The clock interval is EXACTLY an official non-lesson slot of
   * the Mon-Thu timing (assembly, one band's break, second
   * break): the period is that slot, so Friday/Ramadan use their
   * own timing for it instead of the typed Mon-Thu clock. */
  function dutyCanonicalTiming(state, start, end) {
    if (!state || !dutyClockOk(start) || !dutyClockOk(end)) return null;
    var found = null;
    ['g56', 'g78'].forEach(function (g) {
      scheduleFor(state, g, 0).forEach(function (row) {
        if (found || row.kind === 'lesson') return;
        if (row.start === parseTime(start) && row.end === parseTime(end))
          found = { kind: row.kind,
            group: row.kind === 'assembly' ? 'both' : g };
      });
    });
    // Both bands share the slot (Ramadan breaks): group 'both',
    // which resolves to that same slot in this mode.
    if (found && found.kind !== 'assembly') {
      var other = found.group === 'g56' ? 'g78' : 'g56';
      var shared = scheduleFor(state, other, 0).some(function (row) {
        return row.kind === found.kind &&
          row.start === parseTime(start) && row.end === parseTime(end);
      });
      if (shared) found.group = 'both';
    }
    return found;
  }
  /* Sanitise a stored counts-table draft: shape only, numbers
   * clamped; the UI revalidates rows/need/existing against the
   * current data before it can be approved. */
  function normalizeQuotaDraft(raw) {
    if (!raw || typeof raw !== 'object' ||
        !Array.isArray(raw.periods) || !Array.isArray(raw.rows))
      return null;
    function countMap(m, cap) {
      var out = {};
      if (m && typeof m === 'object')
        Object.keys(m).forEach(function (k) {
          out[String(k)] = Math.max(0, Math.min(cap || 10,
            Math.floor(num(m[k]))));
        });
      return out;
    }
    return {
      periods: raw.periods.filter(function (per) {
        return per && per.id;
      }).map(function (per) {
        return { id: String(per.id), name: String(per.name || per.id),
          kind: String(per.kind || 'break'),
          group: String(per.group || 'both'),
          time: String(per.time || ''),
          overlaps: arr(per.overlaps).filter(function (o) {
            return o && o.id;
          }).map(function (o) {
            return { id: String(o.id),
              days: Math.max(0, Math.min(5, Math.floor(num(o.days)))) };
          }) };
      }),
      rows: raw.rows.filter(function (r) {
        return r && r.teacherId != null;
      }).map(function (r) {
        return { teacherId: r.teacherId, name: String(r.name || ''),
          extra: !!r.extra, band: r.band || null,
          counts: countMap(r.counts), existing: countMap(r.existing),
          capacity: countMap(r.capacity),
          total: Math.max(0, Math.floor(num(r.total))),
          morning: Math.max(0, Math.floor(num(r.morning))),
          breaks: Math.max(0, Math.floor(num(r.breaks))),
          alerts: arr(r.alerts).map(String) };
      }),
      need: countMap(raw.need, 500),
      vacant: countMap(raw.vacant, 500),
      morningShare: num(raw.morningShare),
      baseCounts: (function () {
        var out = {};
        if (raw.baseCounts && typeof raw.baseCounts === 'object')
          Object.keys(raw.baseCounts).forEach(function (id) {
            out[String(id)] = countMap(raw.baseCounts[id]);
          });
        return out;
      })()
    };
  }
  /* dutyBlockedInfo(state, teacherId, day, slot) ->
   * {key:'delegation'|'fullDay'} | null. Audit 2026-12-30:
   * duties never read free conditions, so a teacher delegated
   * to another school that day (or on a full free day) was
   * counted, proposed and placed on morning/break duty as if
   * present. Same rule as cover: delegation is an explicit
   * blocker (partial delegation blocks a duty overlapping the
   * delegated lessons' clock time), and a full-day free
   * condition of any reason blocks every duty that day. */
  function dutyFreeHit(state, teacher, cond) {
    var mine = canonicalSubjects(arr(teacher.subjects).length
      ? teacher.subjects : []).concat(
        teacher.dept ? [canonicalSubject(teacher.dept)] : []);
    if (cond.scope === 'teacher')
      return arr(cond.targets).map(String)
        .indexOf(String(teacher.id)) >= 0;
    if (cond.scope === 'subject' || cond.scope === 'dept' ||
        cond.scope === 'depts')
      return canonicalSubjects(cond.targets).some(function (x) {
        return mine.indexOf(x) >= 0;
      });
    return false;
  }
  function dutyBlockedIntervals(state, teacher, day) {
    // [{start,end}] delegated-lesson clock intervals, or 'full'.
    var ppd = configOf(state).periodsPerDay;
    var dayPeriods = num(ppd[day]), out = [];
    var conds = arr(state && state.freeConditions);
    for (var i = 0; i < conds.length; i++) {
      var c = conds[i];
      if (!dutyFreeHit(state, teacher, c)) continue;
      var days = arr(c.days).map(Number);
      if (days.length && days.indexOf(Number(day)) < 0) continue;
      var periods = arr(c.periods).map(Number);
      var full = dayPeriods > 0 && (!periods.length ||
        (function () {
          for (var q = 1; q <= dayPeriods; q++)
            if (periods.indexOf(q) < 0) return false;
          return true;
        })());
      if (full)
        return parseFreeReason(c).key === 'delegation'
          ? 'delegation' : 'fullDay';
      if (parseFreeReason(c).key !== 'delegation') continue;
      periods.forEach(function (per) {
        ['g56', 'g78'].forEach(function (g) {
          var lt = periodTime(state, day, per, g);
          if (lt) out.push({ start: lt.start, end: lt.end });
        });
      });
    }
    return out;
  }
  function dutyBlockedInfo(state, teacherId, day, slot) {
    var t = teacherById(state, teacherId);
    if (!t) return null;
    var blocked = dutyBlockedIntervals(state, t, Number(day));
    if (blocked === 'delegation' || blocked === 'fullDay')
      return { key: blocked };
    if (slot && blocked.some(function (iv) {
          return intervalsOverlap(slot, iv);
        }))
      return { key: 'delegation' };
    return null;
  }
  // Timing of one duty period on one day from a periods list.
  // No state = timing unknown = null, never an invented slot.
  // Ramadan note: assembly has no Ramadan row and both break
  // periods resolve to the first Ramadan break, so overlap
  // checks (not invented period definitions) stop double duty
  // there; defining Ramadan duty periods is Mahmoud's decision.
  function dutyPeriodTimeOf(periods, state, periodId, day) {
    var per = arr(periods).filter(function (p) {
      return p.id === periodId;
    })[0];
    if (!per) return null;
    if (per.start && per.end) return { start: per.start, end: per.end };
    if (!state) return null;
    var groups = per.group === 'both' ? ['g56', 'g78'] : [per.group];
    var starts = [], ends = [];
    groups.forEach(function (g) {
      var row = scheduleFor(state, g, day).filter(function (r) {
        return r.kind === per.kind;
      })[0];
      if (row) { starts.push(timeToMin(row.start)); ends.push(timeToMin(row.end)); }
    });
    if (!starts.length) return null;
    return { start: minToTime(Math.min.apply(null, starts)),
      end: minToTime(Math.max.apply(null, ends)) };
  }
  function dutyPeriodTime(state, periodId, day) {
    var duties = dutiesOf(state);
    return dutyPeriodTimeOf(duties.periods, state, periodId, day);
  }
  /* dutyClassifyTiming(state, start, end) -> {kind, group} | null
   * Which school slot a clock interval is, by overlap with the
   * timing rows of both bands (Mon–Thu schedule): assembly ->
   * morning/both, the 5+6 break -> break/g56, the 7+8 break ->
   * break/g78, second breaks likewise. An interval overlapping
   * both bands' breaks is break/both. Before the first lesson it
   * is morning. Anything else keeps kind 'custom' (conflicts are
   * still by clock) with group 'both'. */
  function dutyClassifyTiming(state, start, end) {
    if (!dutyClockOk(start) || !dutyClockOk(end) ||
        timeToMin(end) <= timeToMin(start)) return null;
    var slot = { start: start, end: end };
    var hits = [];
    ['g56', 'g78'].forEach(function (g) {
      scheduleFor(state, g, 0).forEach(function (row) {
        if (row.kind === 'lesson') return;
        var ov = Math.min(timeToMin(end), timeToMin(row.end)) -
          Math.max(timeToMin(start), timeToMin(row.start));
        if (ov > 0) hits.push({ kind: row.kind, group: g, ov: ov });
      });
    });
    if (!hits.length) {
      var firstLesson = scheduleFor(state, 'g56', 0).filter(function (r) {
        return r.kind === 'lesson';
      })[0];
      if (firstLesson && timeToMin(end) <= timeToMin(firstLesson.start))
        return { kind: 'assembly', group: 'both' };
      return { kind: 'custom', group: 'both' };
    }
    hits.sort(function (a, b) { return b.ov - a.ov; });
    var top = hits[0];
    if (top.kind === 'assembly') return { kind: 'assembly', group: 'both' };
    var sameKindGroups = hits.filter(function (h) {
      return h.kind === top.kind;
    }).map(function (h) { return h.group; });
    var group = sameKindGroups.indexOf('g56') >= 0 &&
      sameKindGroups.indexOf('g78') >= 0 ? 'both' : top.group;
    return { kind: top.kind, group: group };
  }
  /* Which grade band a teacher belongs to for break duty
   * (Mahmoud 2026-12-29 night): teaches only 5+6 -> 'g56' (his
   * breaks are the 5+6 breaks), only 7+8 -> 'g78', both ->
   * 'mixed' (proposed by his timetable, where no lesson clashes),
   * no sections -> null (extra people, reserve: no band). */
  function dutyTeacherBand(state, teacherOrId) {
    var t = teacherOrId && typeof teacherOrId === 'object'
      ? teacherOrId : teacherById(state, teacherOrId);
    if (!t) return null;
    var grades = arr(t.classes).map(function (c) {
      return gradeOfClass(c);
    }).filter(function (g) { return g >= 5 && g <= 8; });
    if (!grades.length)
      grades = cellsOf(state).filter(function (c) {
        return !c.formal && String(c.teacherId) === String(t.id);
      }).map(function (c) { return gradeOfClass(c.classId); })
        .filter(function (g) { return g >= 5 && g <= 8; });
    if (!grades.length) return null;
    var lo = grades.some(function (g) { return g <= 6; });
    var hi = grades.some(function (g) { return g >= 7; });
    return lo && hi ? 'mixed' : (lo ? 'g56' : 'g78');
  }
  /* Mahmoud 2026-12-26: a teacher with a lesson immediately
   * before AND after a break duty is excluded from that break
   * duty as far as possible. Adjacency is by CLOCK time (lesson
   * end == duty start, lesson start == duty end), never period
   * numbers, so the two grade bands' offset breaks and Friday
   * are handled by the same rule. */
  function dutySandwiched(state, teacherId, day, periodId) {
    return dutySandwichedOf(dutiesOf(state), state, teacherId, day,
      periodId);
  }
  // Lesson clock times indexed once per top-level duty call:
  // conflict/sandwich checks then never rescan every cell (and
  // never re-normalize duties) per candidate.
  function dutyLessonTimes(state) {
    var idx = {}, timeCache = {};
    cellsOf(state).forEach(function (c) {
      if (c.formal) return;
      // periodTime re-normalizes timing per call; cache by band/day/period.
      var grp = c.classId === 'g78' || c.classId === 'g56' ? c.classId
        : (c.classId != null && c.classId !== ''
          ? timingGroupForClass(c.classId) : 'g56');
      var tk = grp + '|' + c.day + '|' + c.period;
      if (!(tk in timeCache))
        timeCache[tk] = periodTime(state, c.day, c.period, c.classId);
      var lt = timeCache[tk];
      if (!lt) return;
      var k = String(c.teacherId) + '|' + Number(c.day);
      (idx[k] = idx[k] || []).push(lt);
    });
    // Delegation / full-free-day blocks, indexed once with the
    // lesson times so conflict checks stay O(1) per candidate.
    if (arr(state && state.freeConditions).length) {
      var blocked = {};
      teachersOf(state).forEach(function (t) {
        for (var day = 0; day < CONFIG.DAYS.length; day++) {
          var b = dutyBlockedIntervals(state, t, day);
          if (b === 'delegation' || b === 'fullDay' || b.length)
            blocked[String(t.id) + '|' + day] = b;
        }
      });
      idx.__dutyBlocked = blocked;
    }
    return idx;
  }
  function dutySandwichedOf(duties, state, teacherId, day, periodId,
      lessonIdx, slotOpt) {
    var per = duties.periods.filter(function (p) {
      return p.id === periodId;
    })[0];
    if (!per || (per.kind !== 'break' && per.kind !== 'prayer'))
      return false;
    var slot = slotOpt !== undefined ? slotOpt
      : dutyPeriodTimeOf(duties.periods, state, periodId, Number(day));
    if (!slot) return false;
    var before = false, after = false;
    var times = lessonIdx
      ? arr(lessonIdx[String(teacherId) + '|' + Number(day)])
      : cellsOf(state).filter(function (c) {
          return !c.formal && String(c.teacherId) === String(teacherId) &&
            Number(c.day) === Number(day);
        }).map(function (c) {
          return periodTime(state, day, c.period, c.classId);
        }).filter(Boolean);
    times.forEach(function (lt) {
      if (lt.end === slot.start) before = true;
      if (lt.start === slot.end) after = true;
    });
    return before && after;
  }
  // One person, two places at overlapping times that day?
  // exceptCell {periodId, placeId} skips the cell being edited.
  // Period slots + places per period, computed once and passed
  // through overlap checks instead of rebuilt per candidate.
  function dutyOverlapCtx(duties, state) {
    var ctx = { slots: {}, places: {} };
    duties.periods.forEach(function (per) {
      ctx.places[per.id] = dutyPlacesForPeriod(duties, per.id);
      for (var day = 0; day < CONFIG.DAYS.length; day++)
        ctx.slots[per.id + '|' + day] =
          dutyPeriodTimeOf(duties.periods, state, per.id, day);
    });
    return ctx;
  }
  function dutyOverlapAssignment(duties, state, teacherId, day,
      periodId, exceptCell, assignmentsOpt, ctxOpt) {
    var slot = ctxOpt ? ctxOpt.slots[periodId + '|' + Number(day)]
      : dutyPeriodTimeOf(duties.periods, state, periodId, Number(day));
    if (!slot) return null;
    var assignments = assignmentsOpt || duties.assignments;
    var found = null;
    duties.periods.forEach(function (per) {
      if (found) return;
      var otherSlot = ctxOpt ? ctxOpt.slots[per.id + '|' + Number(day)]
        : dutyPeriodTimeOf(duties.periods, state, per.id, Number(day));
      if (!otherSlot || !intervalsOverlap(slot, otherSlot)) return;
      (ctxOpt ? ctxOpt.places[per.id]
        : dutyPlacesForPeriod(duties, per.id)).forEach(function (pl) {
        if (found) return;
        if (exceptCell && exceptCell.periodId === per.id &&
            String(exceptCell.placeId) === String(pl.id)) return;
        var ids = arr(((assignments[per.id] || {})[pl.id] || {})[day]);
        if (ids.map(String).indexOf(String(teacherId)) >= 0)
          found = { periodId: per.id, periodName: per.name,
            placeId: pl.id, placeName: pl.name };
      });
    });
    return found;
  }
  function intervalsOverlap(a, b) {
    return timeToMin(a.start) < timeToMin(b.end) && timeToMin(b.start) < timeToMin(a.end);
  }
  function dutyConflict(state, teacherId, day, periodId) {
    return dutyConflictOf(dutiesOf(state), state, teacherId, day,
      periodId);
  }
  function dutyConflictOf(duties, state, teacherId, day, periodId,
      lessonIdx, slotOpt) {
    var slot = slotOpt !== undefined ? slotOpt
      : dutyPeriodTimeOf(duties.periods, state, periodId, Number(day));
    if (!slot) return false;
    if (lessonIdx) {
      var blocked = lessonIdx.__dutyBlocked &&
        lessonIdx.__dutyBlocked[String(teacherId) + '|' + Number(day)];
      if (blocked === 'delegation' || blocked === 'fullDay')
        return true;
      if (arr(blocked).some(function (iv) {
            return intervalsOverlap(slot, iv);
          })) return true;
      return arr(lessonIdx[String(teacherId) + '|' + Number(day)])
        .some(function (lt) { return intervalsOverlap(slot, lt); });
    }
    if (dutyBlockedInfo(state, teacherId, Number(day), slot))
      return true;
    return cellsOf(state).some(function (c) {
      if (c.formal || String(c.teacherId) !== String(teacherId) || Number(c.day) !== Number(day)) return false;
      var lt = periodTime(state, day, c.period, c.classId);
      return lt && intervalsOverlap(slot, lt);
    });
  }
  // Morning/break/prayer counts straight from the assignments:
  // the dropdown order and auto-fill used to run a full
  // dutySummary (teacherLoads per teacher) just for these.
  function dutyKindCounts(duties) {
    var kinds = {};
    Object.keys(duties.assignments).forEach(function (perId) {
      var kind = dutyKindOfPeriod(duties, perId);
      Object.keys(duties.assignments[perId]).forEach(function (plId) {
        Object.keys(duties.assignments[perId][plId]).forEach(function (day) {
          arr(duties.assignments[perId][plId][day]).forEach(function (id) {
            var r = kinds[id] = kinds[id] ||
              { morning: 0, breaks: 0, prayer: 0 };
            if (kind === 'morning') r.morning++;
            else if (kind === 'prayer') r.prayer++;
            else r.breaks++;
          });
        });
      });
    });
    return kinds;
  }
  /* dutyDensityLoad(state, teacherOrId, loads?) -> effective load:
   * the same density as Friday fill (teacherFridayDensity): raw load
   * scaled to a full week over the slots left after free/delegation
   * conditions, so duties are shared by how pressed a teacher's
   * attending days are, not by his raw نصاب. Extra people (no
   * timetable) count as 0 here; callers give them their own weight. */
  function dutyDensityLoad(state, teacherOrId, loadsOpt) {
    var t = teacherOrId && typeof teacherOrId === 'object'
      ? teacherOrId : teacherById(state, teacherOrId);
    if (!t) return 0;
    var loads = loadsOpt || teacherLoads(state);
    var entry = loads[t.id] || {};
    var load = num(entry.assignmentTotal != null
      ? entry.assignmentTotal : entry.total);
    return teacherFridayDensity(state, t, load).effectiveLoad;
  }
  /* Change options (Mahmoud 2026-12-27): anyone with a conflict
   * (clashing lesson, overlapping duty, limit already reached) is
   * NOT in the list at all; the rest are ordered by priority —
   * not sandwiched first, then fewest duties, then kind balance
   * (morning vs breaks), then lesson density. The person already
   * in the cell stays listed so his assignment remains visible. */
  function dutyOptionOrder(state, duties, kind) {
    var counts = dutyCounts(duties), kinds = dutyKindCounts(duties);
    var loads = teacherLoads(state), densityCache = {};
    function densityOf(tc) {
      if (tc.extra) return 0;
      if (densityCache[tc.id] == null)
        densityCache[tc.id] = dutyDensityLoad(state, tc.id, loads);
      return densityCache[tc.id];
    }
    return function (a, b) {
      if (!!a.current !== !!b.current) return a.current ? -1 : 1;
      if (!!a.sandwiched !== !!b.sandwiched)
        return a.sandwiched ? 1 : -1;
      var ca = counts[a.id] || 0, cb = counts[b.id] || 0;
      if (ca !== cb) return ca - cb;
      function imbalance(tc) {
        var r = kinds[tc.id] || { morning: 0, breaks: 0, prayer: 0 };
        return kind === 'morning' ? r.morning - r.breaks - r.prayer
          : (r.breaks + r.prayer) - r.morning;
      }
      var ia = imbalance(a), ib = imbalance(b);
      if (ia !== ib) return ia - ib;
      if (!!a.extra !== !!b.extra) return a.extra ? 1 : -1;
      var da = densityOf(a), db = densityOf(b);
      if (da !== db) return da - db;
      return String(a.name).localeCompare(String(b.name));
    };
  }
  function dutyManualOptions(state, day, periodId, currentId, placeId) {
    var duties = dutiesOf(state), counts = dutyCounts(duties);
    var kind = dutyKindOfPeriod(duties, periodId);
    var lessonIdx = dutyLessonTimes(state), ctx = dutyOverlapCtx(duties, state);
    var slot = ctx.slots[periodId + '|' + Number(day)];
    return dutyPeopleOf(duties, state).filter(function (tc) {
      if (String(tc.id) === String(currentId == null ? '' : currentId))
        return true;
      if (dutyConflictOf(duties, state, tc.id, Number(day), periodId,
          lessonIdx, slot)) return false;
      if (dutyOverlapAssignment(duties, state, tc.id, Number(day),
          periodId, placeId ? { periodId: periodId, placeId: placeId }
            : null, null, ctx)) return false;
      return true;
    }).map(function (tc) {
      var out = Object.assign({}, tc);
      out.sandwiched = dutySandwichedOf(duties, state, tc.id,
        Number(day), periodId, lessonIdx, slot);
      out.count = counts[tc.id] || 0;
      out.limit = null;
      out.current = String(tc.id) ===
        String(currentId == null ? '' : currentId);
      return out;
    }).sort(dutyOptionOrder(state, duties, kind));
  }
  /* Same rule for the fixed-duty (المناوب الدائم) picker in the
   * distribution step: conflict on any day, overlapping duty, or a
   * limit too small for the fixed days keeps him out of the list. */
  function dutyFixedOptions(state, periodId, currentId, placeId) {
    /* Mahmoud 2026-12-27: the fixed-duty dropdown shows EVERY
       roster candidate with his name and how many duties he has —
       never only the two who pass every filter. Conflict / limit
       problems ride along as a warning note; choosing him still
       goes through validateFixedDutyAssignment. Ordered by the
       same priority as change options. */
    var duties = dutiesOf(state), counts = dutyCounts(duties);
    var kind = dutyKindOfPeriod(duties, periodId);
    var lessonIdx = dutyLessonTimes(state), ctx = dutyOverlapCtx(duties, state);
    var validDays = 0;
    for (var d0 = 0; d0 < CONFIG.DAYS.length; d0++)
      if (ctx.slots[periodId + '|' + d0]) validDays++;
    return dutyPeopleOf(duties, state).map(function (tc) {
      var out = Object.assign({}, tc);
      var notes = [];
      var limit = null; // no duty limit (2026-12-28 evening)
      out.sandwiched = false;
      var conflict = false;
      for (var day = 0; day < CONFIG.DAYS.length; day++) {
        var slot = ctx.slots[periodId + '|' + day];
        if (!slot) continue;
        if (dutySandwichedOf(duties, state, tc.id, day, periodId,
            lessonIdx, slot))
          out.sandwiched = true;
        if (dutyConflictOf(duties, state, tc.id, day, periodId,
              lessonIdx, slot) ||
            dutyOverlapAssignment(duties, state, tc.id, day, periodId,
              placeId ? { periodId: periodId, placeId: placeId } : null,
              null, ctx))
          conflict = true;
      }
      if (conflict) notes.push('عنده تعارض');
      out.note = notes.length ? '⚠️ ' + notes.join('، ') : '';
      out.count = counts[tc.id] || 0;
      out.limit = limit;
      out.current = String(tc.id) ===
        String(currentId == null ? '' : currentId);
      return out;
    }).sort(dutyOptionOrder(state, duties, kind));
  }
  /* ---------- مناوبات الحافلات (bus duties) ----------
   * Mahmoud 2026-12-24, after discussion: eligible monitors are
   * everyone in the duty roster (females are excluded from all
   * duties already, so no gender flag); the auto option distributes
   * the buses he did not set manually, and the general supervisor,
   * among roster teachers teaching the LAST period that day —
   * period 8 Mon-Thu, period 4 Friday (periodsPerDay, so Ramadan
   * 7/3 follows automatically). A teacher taking more than one bus
   * takes consecutive buses (7 and 8), block sizes follow how many
   * are eligible against how many buses remain, and stability wins:
   * a teacher with last-period lessons on three days keeps the same
   * buses on those days as far as possible. */
  function lastPeriodOfDay(state, day) {
    return num(configOf(state).periodsPerDay[day]);
  }
  function busEligibleTeachers(state, day, dutiesOpt) {
    var duties = dutiesOpt || dutiesOf(state),
      opts = duties.buses.options || {};
    var last = lastPeriodOfDay(state, day), has = {};
    cellsOf(state).forEach(function (c) {
      if (!c.formal && Number(c.day) === Number(day) &&
          Number(c.period) === last) has[String(c.teacherId)] = 1;
    });
    var byId = null;
    if (opts.excludeReserve) {
      byId = {};
      teachersOf(state).forEach(function (t) { byId[String(t.id)] = t; });
    }
    return dutyPeopleOf(duties, state, 'bus').filter(function (tc) {
      // Delegated away / full free day: not at school for buses
      // either (audit 2026-12-30), even with last-period off.
      if (!tc.extra) {
        var bt = teacherById(state, tc.id);
        var bb = bt && dutyBlockedIntervals(state, bt, Number(day));
        if (bb === 'delegation' || bb === 'fullDay') return false;
        var lastSlot = periodTime(state, day, last, 'g78') ||
          periodTime(state, day, last, 'g56');
        if (lastSlot && arr(bb).some(function (iv) {
              return intervalsOverlap(lastSlot, iv);
            })) return false;
      }
      // Extra people have no lessons at all: the last-period
      // condition must not bar them from auto bus duty.
      if (opts.lastPeriodOnly !== false && !tc.extra &&
          !has[String(tc.id)])
        return false;
      if (opts.excludeReserve && !tc.extra) {
        var t = byId[String(tc.id)];
        if (t && teacherTypeOf(t) === 'reserve') return false;
      }
      return true;
    });
  }
  function busSupervisorsOnDay(duties, day) {
    return arr(duties.buses.supervisors).map(function (row) {
      return row.days[day] || null;
    }).filter(Boolean);
  }
  function busDutyView(state) {
    var duties = dutiesOf(state), buses = duties.buses;
    var rows = [];
    for (var bus = 1; bus <= buses.count; bus++) {
      var days = [], manualDays = [];
      for (var day = 0; day < CONFIG.DAYS.length; day++) {
        days.push((buses.assignments[bus] || {})[day] || null);
        manualDays.push(!!((buses.manual[bus] || {})[day]));
      }
      rows.push({ bus: bus, days: days, manualDays: manualDays });
    }
    return { count: buses.count, supervisors: buses.supervisors,
      rows: rows, printNotes: duties.printNotes };
  }
  function autoAssignBuses(state) {
    var duties = dutiesOf(state), buses = duties.buses;
    var assignments = {}, manual = {};
    // Manual cells are his: kept exactly, and their buses are out
    // of the auto pool that day. Previous auto cells are recomputed.
    Object.keys(buses.assignments).forEach(function (bus) {
      Object.keys(buses.assignments[bus]).forEach(function (day) {
        if (buses.manual[bus] && buses.manual[bus][day]) {
          assignments[bus] = assignments[bus] || {};
          assignments[bus][day] = buses.assignments[bus][day];
          manual[bus] = manual[bus] || {};
          manual[bus][day] = true;
        }
      });
    });
    // Established buses per teacher from his manual cells (most
    // frequent set), then updated day by day from auto results, so
    // the same teacher keeps the same buses across his days.
    var established = {}, busDays = {};
    var manualSets = {};
    Object.keys(assignments).forEach(function (bus) {
      Object.keys(assignments[bus]).forEach(function (day) {
        var id = assignments[bus][day];
        manualSets[id] = manualSets[id] || {};
        manualSets[id][day] = (manualSets[id][day] || []).concat(Number(bus));
        busDays[id] = busDays[id] || {};
        busDays[id][day] = 1;
      });
    });
    Object.keys(manualSets).forEach(function (id) {
      var best = null, bestScore = -1;
      Object.keys(manualSets[id]).forEach(function (day) {
        var set = manualSets[id][day].slice().sort(function (a, b) {
          return a - b;
        });
        var score = Object.keys(manualSets[id]).filter(function (d2) {
          return manualSets[id][d2].join(',') === set.join(',');
        }).length;
        if (score > bestScore) { bestScore = score; best = set; }
      });
      established[id] = best || [];
    });
    var unfilled = [], eligibleByDay = [];
    var rosterOrder = {};
    dutyPeopleOf(duties, state, 'bus').forEach(function (tc, i) {
      rosterOrder[String(tc.id)] = i;
    });
    var oneEach = !!(buses.options &&
      buses.options.busesPerMonitor === 'one');
    for (var day = 0; day < CONFIG.DAYS.length; day++) {
      var supervisors = {};
      busSupervisorsOnDay(duties, day).forEach(function (id) {
        supervisors[String(id)] = 1;
      });
      var manualToday = {}, manualBusesToday = {}, taken = {};
      Object.keys(assignments).forEach(function (bus) {
        if (assignments[bus][day]) {
          taken[bus] = 1;
          manualToday[String(assignments[bus][day])] = 1;
          (manualBusesToday[String(assignments[bus][day])] =
            manualBusesToday[String(assignments[bus][day])] || [])
            .push(Number(bus));
        }
      });
      var remaining = [];
      for (var b = 1; b <= buses.count; b++)
        if (!taken[b]) remaining.push(b);
      // A manual bus does not remove its monitor from the auto
      // pool when «أكثر من حافلة» is allowed: his manual buses
      // count in his share/consecutive block below and auto may
      // add to them. «واحدة لكل مناوب» still blocks him.
      var eligible = busEligibleTeachers(state, day, duties)
        .filter(function (tc) {
          return !supervisors[String(tc.id)] &&
            !(oneEach && manualToday[String(tc.id)]);
        });
      eligibleByDay.push(eligible.length);
      if (!remaining.length) continue;
      if (!eligible.length) {
        remaining.forEach(function (bus) {
          unfilled.push({ day: day, bus: bus });
        });
        continue;
      }
      // Order: teachers with established buses first, by their first
      // bus, so segments land where they were; then the rest by
      // fewest bus days so far (fairness), then roster order.
      eligible.sort(function (x, y) {
        var ex = established[x.id], ey = established[y.id];
        if (!!ex !== !!ey) return ex ? -1 : 1;
        if (ex && ey && ex[0] !== ey[0]) return ex[0] - ey[0];
        var dx = Object.keys(busDays[x.id] || {}).length;
        var dy = Object.keys(busDays[y.id] || {}).length;
        if (dx !== dy) return dx - dy;
        return rosterOrder[String(x.id)] - rosterOrder[String(y.id)];
      });
      var R = remaining.length, E = eligible.length;
      // Fair share counts manual buses of eligible monitors:
      // avg is a TOTAL (manual + auto) share, cap likewise.
      var manualOfEligible = eligible.reduce(function (a, tc) {
        return a + arr(manualBusesToday[String(tc.id)]).length;
      }, 0);
      var avg = (R + manualOfEligible) / E, cap = oneEach
        ? 1 : Math.max(1, Math.ceil(avg));
      // Partition the remaining buses into consecutive segments, one
      // per teacher (skipping allowed), by dynamic programming.
      // Cost: uncovered bus >> instability > imbalance > unfairness.
      var memo = {};
      function solve(i, j) {
        if (i >= R) return { cost: (E - j) * avg * avg * 10, picks: [] };
        if (j >= E) return { cost: (R - i) * 1000, picks: [] };
        var key = i + ':' + j;
        if (memo[key]) return memo[key];
        var tc = eligible[j];
        var skip = solve(i, j + 1);
        // Skipping is a zero-size segment in the balance cost, so
        // 16 buses over 10 eligible teachers gives six teachers two
        // buses and four teachers one, never eight teachers two
        // buses with two teachers idle.
        var best = { cost: skip.cost + avg * avg * 10, picks: skip.picks };
        // Skip-a-bus transition: leaving one bus uncovered can let
        // a later consecutive segment be covered (manual cells
        // fragment the remaining buses); without it the DP left
        // coverable buses empty. Uncovered costs 1000, far above
        // balance/stability terms, so it is used only to cover more.
        var skipBus = solve(i + 1, j);
        if (1000 + skipBus.cost < best.cost)
          best = { cost: 1000 + skipBus.cost, picks: skipBus.picks };
        var est = established[tc.id] || [];
        var fair = Object.keys(busDays[tc.id] || {}).length * 1.5;
        var mine = arr(manualBusesToday[String(tc.id)]).slice()
          .sort(function (a, b) { return a - b; });
        var addCap = oneEach ? 1 : Math.max(0, cap - mine.length);
        for (var size = 1; size <= addCap && i + size <= R; size++) {
          var seg = remaining.slice(i, i + size);
          // Consecutive bus numbers only (7 and 8, never 6 and 8);
          // a gap inside the segment is allowed only where his own
          // manual buses fill it, so manual + auto stay one block.
          var gapMine = mine.filter(function (bus) {
            return bus > seg[0] && bus < seg[size - 1];
          }).length;
          if (seg[size - 1] - seg[0] !== size - 1 + gapMine) break;
          var unstable = seg.filter(function (bus) {
            return est.indexOf(bus) < 0;
          }).length;
          var exact = est.length === size && unstable === 0;
          // Auto segment detached from his manual block breaks
          // consecutiveness: penalise, never forbid (filling a
          // bus outranks it when he is the only monitor left).
          var detached = mine.length && !gapMine &&
            seg[size - 1] !== mine[0] - 1 &&
            seg[0] !== mine[mine.length - 1] + 1;
          var cost = Math.pow(size + mine.length - avg, 2) * 10 +
            unstable * (est.length ? 3 : 0) + fair - (exact ? 5 : 0) +
            (detached ? 4 : 0);
          var rest = solve(i + size, j + 1);
          if (cost + rest.cost < best.cost)
            best = { cost: cost + rest.cost,
              picks: [{ id: tc.id, buses: seg }].concat(rest.picks) };
        }
        memo[key] = best;
        return best;
      }
      var result = solve(0, 0), covered = {};
      result.picks.forEach(function (pick) {
        pick.buses.forEach(function (bus) {
          assignments[bus] = assignments[bus] || {};
          assignments[bus][day] = pick.id;
          covered[bus] = 1;
        });
        established[pick.id] = arr(manualBusesToday[String(pick.id)])
          .concat(pick.buses).filter(function (bus, i, all) {
            return all.indexOf(bus) === i;
          }).sort(function (a, b) { return a - b; });
        busDays[pick.id] = busDays[pick.id] || {};
        busDays[pick.id][day] = 1;
      });
      remaining.forEach(function (bus) {
        if (!covered[bus]) unfilled.push({ day: day, bus: bus });
      });
    }
    return { assignments: assignments, manual: manual,
      unfilled: unfilled, eligibleByDay: eligibleByDay };
  }
  /* Manual bus checks (2026-12-26 bundle): a place supervisor
   * does not also take a bus that day, and one person does not
   * supervise two bus places the same day. Duty limits/summary
   * over buses are Mahmoud's decision, not changed here. */
  function validateBusAssignment(state, teacherId, day, bus) {
    var errors = [], duties = dutiesOf(state);
    if (teacherId == null || teacherId === '')
      return { ok: true, errors: [] };
    if (!busDutyPeople(state).some(function (tc) {
          return String(tc.id) === String(teacherId); }))
      errors.push(dutyPersonName(state, teacherId) +
        ' ليس في قائمة مناوبي الحافلات فلا يُعيَّن');
    if (busSupervisorsOnDay(duties, Number(day)).map(String)
        .indexOf(String(teacherId)) >= 0)
      errors.push(dutyPersonName(state, teacherId) +
        ' مناوب مكان بجانب الحافلات هذا اليوم، فلا يأخذ حافلة أيضاً');
    var busBlocked = dutyBlockedInfo(state, teacherId, Number(day),
      periodTime(state, Number(day),
        lastPeriodOfDay(state, Number(day)), 'g78'));
    if (busBlocked)
      errors.push(dutyPersonName(state, teacherId) +
        (busBlocked.key === 'delegation'
          ? ' منتدب هذا اليوم فلا مناوبة حافلات فيه'
          : ' في يوم تفريغ كامل فلا مناوبة حافلات فيه'));
    return { ok: !errors.length, errors: errors };
  }
  function validateBusSupervisor(state, teacherId, day, rowIndex) {
    var errors = [], duties = dutiesOf(state);
    if (teacherId == null || teacherId === '')
      return { ok: true, errors: [] };
    if (!busDutyPeople(state).some(function (tc) {
          return String(tc.id) === String(teacherId); }))
      errors.push(dutyPersonName(state, teacherId) +
        ' ليس في قائمة مناوبي الحافلات فلا يُعيَّن');
    var days = day === 'all' || day == null
      ? [0, 1, 2, 3, 4] : [Number(day)];
    days.forEach(function (d) {
      var otherPlace = duties.buses.supervisors.some(function (row, ri) {
        return ri !== Number(rowIndex) &&
          String(row.days[d] || '') === String(teacherId);
      });
      if (otherPlace && !errors.length)
        errors.push(dutyPersonName(state, teacherId) +
          ' مناوب مكان آخر بجانب الحافلات يوم ' + CONFIG.DAYS[d]);
      var supBlocked = dutyBlockedInfo(state, teacherId, d,
        periodTime(state, d, lastPeriodOfDay(state, d), 'g78'));
      if (supBlocked && !errors.length)
        errors.push(dutyPersonName(state, teacherId) +
          (supBlocked.key === 'delegation'
            ? ' منتدب يوم ' + CONFIG.DAYS[d] + ' فلا مناوبة مكان فيه'
            : ' في يوم تفريغ كامل ' + CONFIG.DAYS[d] +
              ' فلا مناوبة مكان فيه'));
      var onBus = Object.keys(duties.buses.assignments).some(function (b) {
        return String((duties.buses.assignments[b] || {})[d] || '') ===
          String(teacherId);
      });
      if (onBus && !errors.length)
        errors.push(dutyPersonName(state, teacherId) +
          ' على حافلة يوم ' + CONFIG.DAYS[d] +
          '، فلا يكون مناوب مكان أيضاً');
    });
    return { ok: !errors.length, errors: errors };
  }
  /* One-page duties print fit (Mahmoud 2026-12-24): every period
   * table plus the bus table and the general instructions on one
   * A4 portrait page, font and row height computed from the row
   * count so the page count is one by construction. */
  function dutiesPrintFit(state) {
    var duties = dutiesOf(state);
    var rows = 0, blocks = 0;
    duties.periods.forEach(function (per) {
      var places = dutyPlacesForPeriod(duties, per.id);
      rows += Math.max(1, places.length) + 1; // header row
      blocks++;
    });
    var supRows = Math.max(1, duties.buses.supervisors.filter(function (row) {
      return row.all || Object.keys(row.days).some(function (day) {
        return row.days[day];
      });
    }).length);
    rows += duties.buses.count + supRows + 1; // bus header row
    blocks++;
    // Wrapped lines estimated by characters, not only explicit
    // newlines: one long instruction line wraps on paper.
    var notesLines = 0;
    if (duties.printNotes.trim())
      duties.printNotes.trim().split(/\n+/).forEach(function (line) {
        notesLines += Math.max(1, Math.ceil(line.length / 95));
      });
    var usableMm = 252 - 20 - (notesLines ? 8 + notesLines * 4.2 : 0) -
      blocks * 7;
    // No floors: a floor silently overflowed to a second page.
    // fits=false warns «لن تسع» instead of pretending one page.
    var rowMm = usableMm / Math.max(1, rows);
    var fontPx = Math.min(12, rowMm * 2.1);
    var fits = rowMm >= 2.6 && fontPx >= 5;
    return { rows: rows, blocks: blocks, notesLines: notesLines,
      rowMm: Math.round(rowMm * 10) / 10,
      fontPx: Math.round(fontPx * 10) / 10,
      notesFontPx: Math.round(fontPx * 0.85 * 10) / 10,
      fits: fits, pages: fits ? 1 : 2 };
  }
  function dutyCounts(duties) {
    var counts = {};
    Object.keys(duties.assignments).forEach(function (per) {
      Object.keys(duties.assignments[per]).forEach(function (pl) {
        Object.keys(duties.assignments[per][pl]).forEach(function (day) {
          arr(duties.assignments[per][pl][day]).forEach(function (id) {
            counts[id] = (counts[id] || 0) + 1;
          });
        });
      });
    });
    return counts;
  }
  function dutyKindOfPeriod(duties, periodId) {
    var per = duties.periods.filter(function (x) { return x.id === periodId; })[0];
    if (!per) return 'break';
    return per.kind === 'assembly' ? 'morning' : (per.kind === 'prayer' ? 'prayer' : 'break');
  }
  function dutySummary(state) {
    /* Summary per teacher, NO limit: sorted by total duties
       descending, counts by period band (morning, break
       5+6, break 7+8), and a smart alert per teacher
       (Mahmoud 2026-12-29; place columns removed). */
    var duties = dutiesOf(state), byId = {};
    var people = dutyPeopleOf(duties, state), loads = teacherLoads(state);
    people.forEach(function (t) {
      var lim = duties.teacherLimits[t.id] || {};
      var ld = loads[t.id] || {};
      byId[t.id] = { teacherId: t.id, name: t.name, role: t.role, extra: !!t.extra,
        load: t.extra ? null : num(ld.assignmentTotal != null
          ? ld.assignmentTotal : ld.total),
        morning: 0, breaks: 0, prayer: 0, break56: 0, break78: 0,
        breakBoth: 0,
        total: 0, exempt: !!lim.exempt,
        limit: null, places: {}, alerts: [] };
    });
    var periodById = {};
    duties.periods.forEach(function (per) { periodById[per.id] = per; });
    Object.keys(duties.assignments).forEach(function (perId) {
      var kind = dutyKindOfPeriod(duties, perId);
      var grp = periodById[perId] ? periodById[perId].group : null;
      Object.keys(duties.assignments[perId]).forEach(function (plId) {
        Object.keys(duties.assignments[perId][plId]).forEach(function (day) {
          arr(duties.assignments[perId][plId][day]).forEach(function (id) {
            var row = byId[id]; if (!row) return;
            if (kind === 'morning') row.morning++;
            else {
              if (kind === 'prayer') row.prayer++;
              else row.breaks++;
              // Summary by period band only (Mahmoud
              // 2026-12-29): فسحة خامس وسادس / سابع وثامن.
              // A both-bands/custom break is neither band's:
              // it used to be counted as 5+6 (audit 2026-12-30).
              if (grp === 'g78') row.break78++;
              else if (grp === 'g56') row.break56++;
              else row.breakBoth++;
            }
            row.total++;
            row.places[plId] = (row.places[plId] || 0) + 1;
          });
        });
      });
    });
    var lessonIdx = dutyLessonTimes(state), ctx = dutyOverlapCtx(duties, state);
    var sandwichCache = {};
    duties.periods.forEach(function (per) {
      ctx.places[per.id].forEach(function (pl) {
        var byDay = ((duties.assignments[per.id] || {})[pl.id]) || {};
        Object.keys(byDay).forEach(function (day) {
          arr(byDay[day]).forEach(function (id) {
            var row = byId[id]; if (!row) return;
            var ck = per.id + '|' + day + '|' + id;
            if (sandwichCache[ck] == null)
              sandwichCache[ck] = dutySandwichedOf(duties, state, id,
                Number(day), per.id, lessonIdx,
                ctx.slots[per.id + '|' + Number(day)]);
            if (sandwichCache[ck])
              row.alerts.push('⚠️ ' + CONFIG.DAYS[Number(day)] + ' «' +
                pl.name + '»: حصة قبلها وبعدها');
          });
        });
      });
    });
    var rows = people.map(function (t) { return byId[t.id]; });
    var avg = rows.length
      ? rows.reduce(function (a, r) { return a + r.total; }, 0) /
        rows.length : 0;
    var placeName = {};
    duties.places.forEach(function (pl) { placeName[pl.id] = pl.name; });
    rows.forEach(function (row) {
      if (!row.total) row.alerts.push('⚠️ بلا مناوبات');
      else if (row.total >= avg + 2)
        row.alerts.push('⚠️ أعلى من المتوسط (' +
          (Math.round(avg * 10) / 10) + ') بـ' +
          Math.round(row.total - avg));
      if (row.total >= 3 && row.morning === row.total)
        row.alerts.push('⚠️ كل مناوباته صباحية');
      if (row.total >= 3 && !row.morning)
        row.alerts.push('⚠️ كل مناوباته فسحات');
      Object.keys(row.places).forEach(function (plId) {
        if (row.places[plId] >= 4 && row.total > row.places[plId])
          row.alerts.push('⚠️ ' + row.places[plId] +
            ' من مناوباته في «' + (placeName[plId] || plId) + '»');
      });
      if (!row.alerts.length) row.alerts.push('✅ متوازن');
    });
    return rows.sort(function (a, b) {
      return (b.total - a.total) ||
        String(a.name).localeCompare(String(b.name)) ||
        String(a.teacherId).localeCompare(String(b.teacherId));
    });
  }
  function dutyPlaceBand(place, period) {
    var name = String((place && place.name) || '');
    if (/5\s*\+\s*6|صف\s*5|صف\s*6|^[56]\s*\//.test(name)) return 'g56';
    if (/7\s*\+\s*8|صف\s*7|صف\s*8|^[78]\s*\//.test(name)) return 'g78';
    return period && period.group !== 'both' ? period.group : null;
  }
  // Limit abolished (Mahmoud 2026-12-28 evening): no general
  // or individual duty limit at all. Deleted from the roster
  // (or a legacy exempt tick) still means no duties.
  function teacherDutyLimit(duties, teacherId) {
    var l = duties.teacherLimits[teacherId] || {};
    if (l.exempt || arr(duties.rosterRemovedIds).map(String)
        .indexOf(String(teacherId)) >= 0) return 0;
    return null;
  }
  function dutyLimitAllows(duties, teacherId, currentCount) {
    return teacherDutyLimit(duties, teacherId) !== 0;
  }
  function teacherDuties(state, teacherId) {
    var duties = dutiesOf(state), out = [];
    duties.periods.forEach(function (per) {
      dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
        var byDay = ((duties.assignments[per.id] || {})[pl.id]) || {};
        Object.keys(byDay).forEach(function (day) {
          if (arr(byDay[day]).map(String).indexOf(String(teacherId)) >= 0) {
            var t = dutyPeriodTime(state, per.id, Number(day));
            out.push({ periodId: per.id, periodName: per.name, placeId: pl.id,
              placeName: pl.name, day: Number(day), dayName: CONFIG.DAYS[Number(day)],
              time: t ? t.start + '–' + t.end : '' });
          }
        });
      });
    });
    return out.sort(function (a, b) { return a.day - b.day || a.time.localeCompare(b.time); });
  }
  /* dutyQuotaPlan(state) -> counts-first distribution proposal
   * (Mahmoud 2026-12-29 night): after he picks the permanent
   * monitors, «توزيع المتبقي» distributes the rest AS COUNTS in
   * a teachers table below — every teacher and how many duties
   * he has in EACH added period — which he reviews, edits and
   * approves. Counts include what already exists (permanent /
   * manual), so the table is his whole share per period.
   *
   * Why teachers ended up all-morning or all-breaks (his
   * question that night, reproduced on his fixture): fairness
   * was by TOTAL count alone (120 a duty) while the morning/
   * break mix penalty was only 15 a duty, and slots filled
   * narrowest-first — breaks before the wide-open morning — so
   * one group collected the breaks, reached its total, and the
   * morning went to the rest; a permanent monitor's five duties
   * of one kind likewise filled his total. Here periods are
   * allocated interleaved and the mix deviation from the
   * school-wide morning share is priced near the total itself.
   * Band rule: only-5+6 teachers take 5+6 breaks, only-7+8 the
   * 7+8 breaks; mixed teachers follow their timetable (lesson
   * conflicts / capacity), as he asked. */
  function dutyQuotaPlan(state) {
    var duties = dutiesOf(state);
    var lessonIdx = dutyLessonTimes(state),
      ctx = dutyOverlapCtx(duties, state);
    var loads = teacherLoads(state);
    var people = teachersOf(state).filter(function (t) {
      return teacherDutyLimit(duties, t.id) !== 0;
    }).map(function (t) {
      return { id: t.id, name: t.name, classes: arr(t.classes),
        extra: false };
    }).concat(duties.extraPeople.filter(function (x) {
      return teacherDutyLimit(duties, x.id) !== 0;
    }).map(function (x) {
      return { id: x.id, name: x.name, classes: [], extra: true };
    }));
    var periods = duties.periods.filter(function (per) {
      return dutyPlacesForPeriod(duties, per.id).some(function (pl) {
        return pl.required > 0;
      });
    });
    var existing = {}, capacity = {}, softCapacity = {},
      bandOf = {}, densityOf = {};
    people.forEach(function (t) {
      existing[t.id] = {}; capacity[t.id] = {}; softCapacity[t.id] = {};
      bandOf[t.id] = t.extra ? null : dutyTeacherBand(state, t);
      densityOf[t.id] = t.extra ? 0 : dutyDensityLoad(state, t, loads);
      periods.forEach(function (per) {
        existing[t.id][per.id] = 0;
      });
    });
    periods.forEach(function (per) {
      dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
        var byDay = ((duties.assignments[per.id] || {})[pl.id]) || {};
        Object.keys(byDay).forEach(function (day) {
          arr(byDay[day]).forEach(function (id) {
            if (existing[id]) existing[id][per.id]++;
          });
        });
      });
    });
    // Days each teacher could still serve in each period: slot
    // exists, no clashing lesson, no overlapping duty already
    // that day. Soft capacity also drops sandwiched break days.
    var placesByPeriod = {};
    periods.forEach(function (per) {
      placesByPeriod[per.id] = dutyPlacesForPeriod(duties, per.id);
    });
    people.forEach(function (t) {
      periods.forEach(function (per) {
        var add = 0, softAdd = 0;
        for (var day = 0; day < CONFIG.DAYS.length; day++) {
          var slot = ctx.slots[per.id + '|' + day];
          if (!slot) continue;
          var alreadyHere = placesByPeriod[per.id]
            .some(function (pl) {
              return arr(((duties.assignments[per.id] || {})[pl.id] ||
                {})[day]).map(String).indexOf(String(t.id)) >= 0;
            });
          if (alreadyHere) continue;
          if (dutyConflictOf(duties, state, t.id, day, per.id,
              lessonIdx, slot)) continue;
          if (dutyOverlapAssignment(duties, state, t.id, day,
              per.id, { periodId: per.id, placeId: '__quota__' },
              null, ctx)) continue;
          add++;
          if (!dutySandwichedOf(duties, state, t.id, day, per.id,
              lessonIdx, slot)) softAdd++;
        }
        capacity[t.id][per.id] = existing[t.id][per.id] + add;
        softCapacity[t.id][per.id] = existing[t.id][per.id] + softAdd;
      });
    });
    var need = {}, vacant = {};
    periods.forEach(function (per) {
      var total = 0, filled = 0;
      for (var day = 0; day < CONFIG.DAYS.length; day++) {
        if (!ctx.slots[per.id + '|' + day]) continue;
        dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
          total += Math.max(0, pl.required);
          filled += Math.min(pl.required,
            arr(((duties.assignments[per.id] || {})[pl.id] || {})[day])
              .length);
        });
      }
      need[per.id] = total;
      vacant[per.id] = Math.max(0, total - filled);
    });
    var counts = {}, totals = {}, kinds = {};
    people.forEach(function (t) {
      counts[t.id] = Object.assign({}, existing[t.id]);
      totals[t.id] = 0;
      kinds[t.id] = { morning: 0, breaks: 0 };
      periods.forEach(function (per) {
        totals[t.id] += counts[t.id][per.id];
        if (dutyKindOfPeriod(duties, per.id) === 'morning')
          kinds[t.id].morning += counts[t.id][per.id];
        else kinds[t.id].breaks += counts[t.id][per.id];
      });
    });
    var totalNeed = periods.reduce(function (a, per) {
      return a + need[per.id];
    }, 0);
    var morningNeed = periods.reduce(function (a, per) {
      return a + (dutyKindOfPeriod(duties, per.id) === 'morning'
        ? need[per.id] : 0);
    }, 0);
    var morningShare = totalNeed ? morningNeed / totalNeed : 0;
    var remaining = Object.assign({}, vacant);
    function bandMismatch(t, per) {
      var band = bandOf[t.id];
      if (!band || band === 'mixed') return false;
      if (per.group !== 'g56' && per.group !== 'g78') return false;
      return band !== per.group;
    }
    var guard = 0;
    while (periods.some(function (per) { return remaining[per.id] > 0; }) &&
        people.length && guard++ < 10000) {
      // Interleave periods: the period furthest from filled goes
      // next, never all breaks first then all morning.
      var per = periods.filter(function (p) {
        return remaining[p.id] > 0;
      }).sort(function (a, b) {
        return (remaining[b.id] / Math.max(1, need[b.id])) -
          (remaining[a.id] / Math.max(1, need[a.id]));
      })[0];
      var kind = dutyKindOfPeriod(duties, per.id);
      var best = null, bestScore = null;
      people.forEach(function (t) {
        var totalAfter = totals[t.id] + 1;
        var morningAfter = kinds[t.id].morning +
          (kind === 'morning' ? 1 : 0);
        var mixDev = Math.abs(morningAfter -
          morningShare * totalAfter);
        var score = totals[t.id] * 100 + mixDev * 70 +
          counts[t.id][per.id] * 20 +
          (duties.fairByLoad ? densityOf[t.id] * 1.5
            : densityOf[t.id] * 0.05);
        if (bandMismatch(t, per)) score += 10000;
        if (counts[t.id][per.id] + 1 > capacity[t.id][per.id])
          score += 10000;
        else if (counts[t.id][per.id] + 1 >
            softCapacity[t.id][per.id]) score += 800;
        if (bestScore == null || score < bestScore ||
            (score === bestScore &&
             String(t.name).localeCompare(String(best.name)) < 0)) {
          best = t; bestScore = score;
        }
      });
      counts[best.id][per.id]++;
      totals[best.id]++;
      if (kind === 'morning') kinds[best.id].morning++;
      else kinds[best.id].breaks++;
      remaining[per.id]--;
    }
    var rows = people.map(function (t) {
      var alerts = [];
      if (totals[t.id] >= 3 && kinds[t.id].morning === totals[t.id])
        alerts.push('⚠️ كل مناوباته صباحية');
      if (totals[t.id] >= 3 && !kinds[t.id].morning)
        alerts.push('⚠️ كل مناوباته فسحات');
      periods.forEach(function (per) {
        if (bandMismatch(t, per) &&
            counts[t.id][per.id] > existing[t.id][per.id])
          alerts.push('⚠️ أُسندت له «' + per.name +
            '» وهي ليست من صفوفه لعدم وجود بديل');
        if (counts[t.id][per.id] > capacity[t.id][per.id])
          alerts.push('⚠️ عدد «' + per.name +
            '» أكبر مما تسمح به حصصه');
      });
      // Two periods overlapping in clock time share their days:
      // counts in both together cannot exceed the week (audit
      // 2026-12-30; each column alone looked feasible).
      periods.forEach(function (per, i) {
        periods.slice(i + 1).forEach(function (other) {
          var overlapDays = 0;
          for (var day = 0; day < CONFIG.DAYS.length; day++) {
            var a = ctx.slots[per.id + '|' + day];
            var b = ctx.slots[other.id + '|' + day];
            if (a && b && intervalsOverlap(a, b)) overlapDays++;
          }
          if (overlapDays && counts[t.id][per.id] +
              counts[t.id][other.id] > 10 - overlapDays)
            alerts.push('⚠️ أعداد «' + per.name + '» و«' +
              other.name + '» معاً أكبر مما تسمح به أيام الأسبوع' +
              ' لتداخل توقيتيهما');
        });
      });
      return { teacherId: t.id, name: t.name, extra: !!t.extra,
        band: bandOf[t.id], counts: counts[t.id],
        existing: existing[t.id], capacity: capacity[t.id],
        total: totals[t.id],
        morning: kinds[t.id].morning, breaks: kinds[t.id].breaks,
        alerts: alerts };
    }).sort(function (a, b) {
      return (b.total - a.total) ||
        String(a.name).localeCompare(String(b.name));
    });
    return { periods: periods.map(function (per) {
        var slot = ctx.slots[per.id + '|0'] ||
          ctx.slots[per.id + '|1'] || null;
        return { id: per.id, name: per.name, kind: per.kind,
          group: per.group,
          time: slot ? slot.start + '–' + slot.end : '',
          overlaps: periods.filter(function (other) {
            return other.id !== per.id;
          }).map(function (other) {
            var days = 0;
            for (var day = 0; day < CONFIG.DAYS.length; day++) {
              var a = ctx.slots[per.id + '|' + day];
              var b = ctx.slots[other.id + '|' + day];
              if (a && b && intervalsOverlap(a, b)) days++;
            }
            return { id: other.id, days: days };
          }).filter(function (o) { return o.days > 0; }) };
      }),
      rows: rows, need: need, vacant: vacant,
      morningShare: morningShare };
  }
  /* dutyApplyQuotas(state, quotas) -> {assignments, unfilled,
   * shortfalls} — fill the vacant slots so each teacher reaches
   * his approved count in each period as far as his timetable
   * allows. Existing (permanent/manual) assignments are never
   * touched; a count below what already exists is clamped to
   * existing. Where a quota cannot be met on the actual days
   * (clash / overlap / band), the slot goes to the best other
   * teacher and the shortfall is named, never silent. */
  function dutyApplyQuotas(state, quotas, planOpt) {
    var duties = dutiesOf(state);
    var assignments = clone(duties.assignments);
    var lessonIdx = dutyLessonTimes(state),
      ctx = dutyOverlapCtx(duties, state);
    var loads = teacherLoads(state);
    var plan = planOpt && Array.isArray(planOpt.rows)
      ? planOpt : dutyQuotaPlan(state);
    var existingOf = {}, bandOf = {}, capacityOf = {};
    plan.rows.forEach(function (r) {
      existingOf[r.teacherId] = r.existing;
      bandOf[r.teacherId] = r.band;
      capacityOf[r.teacherId] = r.capacity || {};
    });
    var want = {}; // teacherId -> periodId -> still to place
    Object.keys(quotas || {}).forEach(function (id) {
      want[id] = {};
      Object.keys(quotas[id] || {}).forEach(function (perId) {
        var ex = (existingOf[id] || {})[perId] || 0;
        want[id][perId] = Math.max(0,
          Math.floor(num(quotas[id][perId])) - ex);
      });
    });
    var people = teachersOf(state).filter(function (t) {
      return teacherDutyLimit(duties, t.id) !== 0;
    }).map(function (t) {
      return { id: t.id, name: t.name, classes: arr(t.classes),
        extra: false };
    }).concat(duties.extraPeople.filter(function (x) {
      return teacherDutyLimit(duties, x.id) !== 0;
    }).map(function (x) {
      return { id: x.id, name: x.name, classes: [], extra: true };
    }));
    var counts = dutyCounts(duties);
    var densityById = {};
    people.forEach(function (t) {
      densityById[t.id] = t.extra ? 0
        : dutyDensityLoad(state, t, loads);
    });
    // Narrowest vacant slots first, as autoAssignDuties.
    var slotsList = [];
    for (var day0 = 0; day0 < CONFIG.DAYS.length; day0++) {
      duties.periods.forEach(function (per, perIdx) {
        var slot0 = ctx.slots[per.id + '|' + day0];
        if (!slot0) return;
        ctx.places[per.id].forEach(function (pl) {
          if (!pl.required) return;
          var cur0 = arr(((assignments[per.id] || {})[pl.id] || {})[day0]);
          if (cur0.length >= pl.required) return;
          var cur0Set = {};
          cur0.forEach(function (id) { cur0Set[String(id)] = 1; });
          var pool0 = people.filter(function (t) {
            return !cur0Set[String(t.id)] &&
              !dutyConflictOf(duties, state, t.id, day0, per.id,
                lessonIdx, slot0) &&
              !dutyOverlapAssignment(duties, state, t.id, day0,
                per.id, { periodId: per.id, placeId: pl.id },
                assignments, ctx);
          }).length;
          slotsList.push({ day: day0, per: per, perIdx: perIdx,
            pl: pl, missing: pl.required - cur0.length, pool: pool0 });
        });
      });
    }
    // Narrowest slots first: a quota holder who can only serve
    // on one day must not lose that day to a teacher who can
    // serve any day (aggregate counts alone do not match days).
    slotsList.sort(function (a, b) {
      return (a.pool - b.pool) || (a.day - b.day) ||
        (a.perIdx - b.perIdx) ||
        String(a.pl.name).localeCompare(String(b.pl.name));
    });
    var unfilled = 0, sandwichedRemaining = 0;
    var bandMismatches = [], sandwichCache = {};
    function sandwichedCached(id, day, perId, slot) {
      var k = id + '|' + day + '|' + perId;
      if (sandwichCache[k] == null)
        sandwichCache[k] = dutySandwichedOf(duties, state, id,
          day, perId, lessonIdx, slot);
      return sandwichCache[k];
    }
    function notePlacement(id, per) {
      var band = bandOf[id];
      if (band && band !== 'mixed' &&
          (per.group === 'g56' || per.group === 'g78') &&
          band !== per.group &&
          !bandMismatches.some(function (x) {
            return String(x.teacherId) === String(id) &&
              x.periodId === per.id;
          }))
        bandMismatches.push({ teacherId: id,
          name: dutyPersonName(state, id), periodId: per.id,
          periodName: per.name });
    }
    /* Quota matching first: bipartite matching (augmenting
       paths) between vacant units and quota holders who are
       not sandwiched that day, so aggregate counts actually
       land on servable days — greedy day order left quota
       holders whose only free days filled first. Then any
       remaining slot goes to the best teacher left. */
    var units = [];
    slotsList.forEach(function (slotInfo) {
      for (var u = 0; u < slotInfo.missing; u++) units.push(slotInfo);
    });
    var unitTeacher = units.map(function () { return null; });
    var teacherUnits = {}; // id -> [unitIndex]
    function unitEligible(unit, t) {
      var per = unit.per, day = unit.day;
      var slot = ctx.slots[per.id + '|' + day];
      if (((want[t.id] || {})[per.id] || 0) <= 0) return false;
      var band = bandOf[t.id];
      if (band && band !== 'mixed' &&
          (per.group === 'g56' || per.group === 'g78') &&
          band !== per.group) return false;
      var cur = arr(((assignments[per.id] || {})[unit.pl.id] || {})[day]);
      if (cur.map(String).indexOf(String(t.id)) >= 0) return false;
      if (dutyConflictOf(duties, state, t.id, day, per.id,
          lessonIdx, slot)) return false;
      if (dutyOverlapAssignment(duties, state, t.id, day, per.id,
          { periodId: per.id, placeId: unit.pl.id },
          assignments, ctx)) return false;
      if (dutySandwichedOf(duties, state, t.id, day, per.id,
          lessonIdx, slot)) return false;
      return true;
    }
    function teacherFreeFor(unit, t, ignoreUnit) {
      return arr(teacherUnits[t.id]).every(function (ui) {
        if (ui === ignoreUnit) return true;
        var other = units[ui];
        if (other.day !== unit.day) return true;
        if (other.per.id === unit.per.id) return false;
        var a = ctx.slots[unit.per.id + '|' + unit.day];
        var b = ctx.slots[other.per.id + '|' + other.day];
        return !(a && b && intervalsOverlap(a, b));
      });
    }
    var unitCands = units.map(function (unit) {
      // Eligibility is static during matching; recomputing and
      // re-sorting it on every augmenting step was the slow part
      // on a full roster (audit 2026-12-30).
      return people.filter(function (t) {
        return unitEligible(unit, t);
      }).sort(function (a, b) {
        var ca = Math.min(10, (capacityOf[a.id] || {})[unit.per.id] || 10);
        var cb = Math.min(10, (capacityOf[b.id] || {})[unit.per.id] || 10);
        return (ca - cb) || ((counts[a.id] || 0) - (counts[b.id] || 0)) ||
          String(a.name).localeCompare(String(b.name));
      });
    });
    function tryMatch(ui, seen) {
      var unit = units[ui];
      var cands = unitCands[ui];
      for (var i = 0; i < cands.length; i++) {
        var t = cands[i];
        if (seen[t.id]) continue;
        seen[t.id] = 1;
        var mine = arr(teacherUnits[t.id]).filter(function (x) {
          return units[x].per.id === unit.per.id;
        });
        var quotaCap = (want[t.id] || {})[unit.per.id] || 0;
        if (mine.length < quotaCap && teacherFreeFor(unit, t, ui)) {
          unitTeacher[ui] = t.id;
          (teacherUnits[t.id] = teacherUnits[t.id] || []).push(ui);
          return true;
        }
        // Augment: move one of his units in this period to
        // another teacher, freeing his quota/day for this one.
        for (var j = 0; j < mine.length; j++) {
          var otherUi = mine[j];
          if (otherUi === ui) continue;
          teacherUnits[t.id] = teacherUnits[t.id].filter(function (x) {
            return x !== otherUi;
          });
          unitTeacher[otherUi] = null;
          if (teacherFreeFor(unit, t, ui) && tryMatch(otherUi, seen)) {
            unitTeacher[ui] = t.id;
            (teacherUnits[t.id] = teacherUnits[t.id] || []).push(ui);
            return true;
          }
          unitTeacher[otherUi] = t.id;
          (teacherUnits[t.id] = teacherUnits[t.id] || []).push(otherUi);
        }
      }
      return false;
    }
    units.forEach(function (unit, ui) { tryMatch(ui, {}); });
    units.forEach(function (unit, ui) {
      var id = unitTeacher[ui];
      if (!id) return;
      var per = unit.per, pl = unit.pl, day = unit.day;
      assignments[per.id] = assignments[per.id] || {};
      assignments[per.id][pl.id] = assignments[per.id][pl.id] || {};
      var cur = arr(assignments[per.id][pl.id][day]).slice();
      if (cur.map(String).indexOf(String(id)) < 0 &&
          cur.length < pl.required) {
        cur.push(id);
        assignments[per.id][pl.id][day] = cur;
        counts[id] = (counts[id] || 0) + 1;
        notePlacement(id, per);
        if (want[id] && want[id][per.id] > 0) want[id][per.id]--;
      }
    });
    [2].forEach(function (pass) {
    slotsList.forEach(function (slotInfo) {
      var day = slotInfo.day, per = slotInfo.per, pl = slotInfo.pl;
      assignments[per.id] = assignments[per.id] || {};
      assignments[per.id][pl.id] = assignments[per.id][pl.id] || {};
      var cur = arr(assignments[per.id][pl.id][day]).slice();
      while (cur.length < pl.required) {
        var slot = ctx.slots[per.id + '|' + day];
        var curSet = {};
        cur.forEach(function (id) { curSet[String(id)] = 1; });
        var pool = people.filter(function (t) {
          return !curSet[String(t.id)] &&
            !dutyConflictOf(duties, state, t.id, day, per.id,
              lessonIdx, slot) &&
            !dutyOverlapAssignment(duties, state, t.id, day, per.id,
              { periodId: per.id, placeId: pl.id }, assignments, ctx);
        });
        if (pass === 1) {
          pool = pool.filter(function (t) {
            return ((want[t.id] || {})[per.id] || 0) > 0 &&
              !dutySandwichedOf(duties, state, t.id, day, per.id,
                lessonIdx, slot);
          });
          if (!pool.length) break;
        }
        if (!pool.length) { unfilled += pl.required - cur.length; break; }
        var placeBand = dutyPlaceBand(pl, per);
        function scoreOf(t) {
          var grades = arr(t.classes).map(function (c) {
            return gradeOfClass(c);
          });
          var teachesPlaceBand = !placeBand || grades.some(function (g) {
            return placeBand === 'g56'
              ? (g === 5 || g === 6) : (g === 7 || g === 8);
          });
          var band = bandOf[t.id];
          var periodBandMismatch = band && band !== 'mixed' &&
            (per.group === 'g56' || per.group === 'g78') &&
            band !== per.group;
          var quotaLeft = (want[t.id] || {})[per.id] || 0;
          // Urgency: quota holders with few servable days in
          // this period go first, before their days fill up.
          var urgency = quotaLeft > 0
            ? Math.min(10, (capacityOf[t.id] || {})[per.id] || 10) * 20
            : 0;
          return (quotaLeft > 0 ? urgency : 5000) +
            (periodBandMismatch ? 10000 : 0) +
            (teachesPlaceBand ? 0 : (grades.length ? 1000 : 100)) +
            /* Sandwich outranks the quota itself: a quota
               holder sandwiched today serves another day, and
               today's slot goes to someone else (shortfall
               named if his count then cannot be met). */
            (sandwichedCached(t.id, day, per.id, slot) ? 6000 : 0) +
            (counts[t.id] || 0) * 10 + densityById[t.id] * 1.5;
        }
        var scores = {};
        pool.forEach(function (t) { scores[t.id] = scoreOf(t); });
        pool.sort(function (a, b) {
          return (scores[a.id] - scores[b.id]) ||
            String(a.name).localeCompare(String(b.name)) ||
            String(a.id).localeCompare(String(b.id));
        });
        var chosen = pool[0];
        if (sandwichedCached(chosen.id, day, per.id, slot))
          sandwichedRemaining++;
        notePlacement(chosen.id, per);
        cur.push(chosen.id);
        counts[chosen.id] = (counts[chosen.id] || 0) + 1;
        if (want[chosen.id] && want[chosen.id][per.id] > 0)
          want[chosen.id][per.id]--;
      }
      if (cur.length) assignments[per.id][pl.id][day] = cur;
    });
    });
    /* Audit 2026-12-30: approving counts summing BELOW the
       need used to fill the rest with other teachers silently
       (over their approved counts, shortfalls empty). Name
       every excess over the approved count, like shortfalls. */
    var excess = [];
    (function () {
      var placed = {};
      Object.keys(assignments).forEach(function (perId) {
        Object.keys(assignments[perId]).forEach(function (plId) {
          Object.keys(assignments[perId][plId]).forEach(function (day) {
            arr(assignments[perId][plId][day]).forEach(function (id) {
              placed[id] = placed[id] || {};
              placed[id][perId] = (placed[id][perId] || 0) + 1;
            });
          });
        });
      });
      var approved = {};
      Object.keys(quotas || {}).forEach(function (id) {
        approved[id] = {};
        Object.keys(quotas[id] || {}).forEach(function (perId) {
          var ex = (existingOf[id] || {})[perId] || 0;
          approved[id][perId] = Math.max(ex,
            Math.floor(num(quotas[id][perId])));
        });
      });
      Object.keys(placed).forEach(function (id) {
        Object.keys(placed[id]).forEach(function (perId) {
          var ex2 = (existingOf[id] || {})[perId] || 0;
          var cap = approved[id] && approved[id][perId] != null
            ? approved[id][perId] : ex2;
          if (placed[id][perId] > cap) {
            var per = duties.periods.filter(function (x) {
              return x.id === perId;
            })[0];
            excess.push({ teacherId: id,
              name: dutyPersonName(state, id), periodId: perId,
              periodName: per ? per.name : perId,
              extra: placed[id][perId] - cap });
          }
        });
      });
    })();
    var shortfalls = [];
    Object.keys(want).forEach(function (id) {
      Object.keys(want[id]).forEach(function (perId) {
        if (want[id][perId] > 0) {
          var per = duties.periods.filter(function (p) {
            return p.id === perId;
          })[0];
          shortfalls.push({ teacherId: id,
            name: dutyPersonName(state, id), periodId: perId,
            periodName: per ? per.name : perId,
            missing: want[id][perId] });
        }
      });
    });
    return { assignments: assignments, counts: counts,
      unfilled: unfilled, sandwichedRemaining: sandwichedRemaining,
      shortfalls: shortfalls, excess: excess,
      bandMismatches: bandMismatches };
  }
  /*
   * autoAssignDuties(state) -> {assignments, counts, unfilled}
   * Fills only vacant required slots of places configured for each
   * period; fixed people and manual assignments are never touched.
   * Hard rules: exempt excluded, no lesson conflict
   * by grade-band timing, not twice in the same period/day.
   * Everyone on the roster joins auto-fill; deletion exempts.
   */
  function autoAssignDuties(state) {
    /* Counts first, then places (Mahmoud 2026-12-29 night):
       the quota plan interleaves periods and prices the
       morning/break mix, so nobody collects one kind only
       while an alternative exists; applying the quotas then
       fills the actual vacant slots by day/place. The old
       slot-by-slot greedy (narrowest first, mix penalty 15
       against total fairness 120) is what segregated teachers
       into all-morning / all-breaks. */
    var plan = dutyQuotaPlan(state);
    var quotas = {};
    plan.rows.forEach(function (r) { quotas[r.teacherId] = r.counts; });
    var res = dutyApplyQuotas(state, quotas, plan);
    return { assignments: res.assignments, counts: res.counts,
      unfilled: res.unfilled,
      sandwichedRemaining: res.sandwichedRemaining,
      shortfalls: res.shortfalls, excess: res.excess,
      bandMismatches: res.bandMismatches, quotaPlan: plan };
  }

  /* ---------- absence reasons (سبب الغياب) ---------- */
  var ABSENCE_REASONS = ['مرضي', 'إذن', 'حضور تدريب', 'مسابقة', 'رحلة', 'أخرى'];
  function normalizeAbsenceReason(reason, otherText) {
    var r = String(reason == null ? '' : reason).trim();
    if (ABSENCE_REASONS.indexOf(r) < 0) r = r ? 'أخرى' : '';
    if (r === 'أخرى') {
      var other = String(otherText == null ? '' : otherText).trim();
      return other ? 'أخرى: ' + other : 'أخرى';
    }
    return r;
  }

  /*
   * migrateStateSubjects(state) -> cloned state with every subject label
   * adapted to portal naming (plan, teachers, cells, vacancy, free
   * conditions, absence events). Original teacher labels are preserved in
   * teacher.subjectsOriginal. Unmatched subjects stay as their own subject.
   */
  function migrateStateSubjects(state) {
    var s = clone(state || {});
    if (!s.config || typeof s.config !== 'object') s.config = {};
    // Third language defaults OFF for old states: never change a saved
    // plan silently. Legacy uniform plan migrates to a per-grade matrix.
    s.config.thirdLanguage = normalizeThirdLanguage(s.config.thirdLanguage);
    var third = s.config.thirdLanguage;
    s.config.plan = canonicalPlan(s.config.plan && Object.keys(s.config.plan).length ? s.config.plan : CONFIG.defaultPlan, third);
    s.config.planByGrade = planByGradeOf(s);
    s.config.activitySubjects = activitySubjectsOf(s);
    if (s.config.planBySection && typeof s.config.planBySection === 'object') {
      var migratedSections = {};
      Object.keys(s.config.planBySection).forEach(function (classId) {
        var row = s.config.planBySection[classId];
        if (!row || typeof row !== 'object') return;
        migratedSections[classId] = {};
        Object.keys(row).forEach(function (name) {
          migratedSections[classId][resolveSubject(name, third)] =
            Math.max(0, Math.floor(num(row[name])));
        });
      });
      s.config.planBySection = migratedSections;
    }
    // Deleted features must not round-trip forever in the saved file:
    // drop legacy sharedRooms and rewrite constraints normalized
    // (deleted keys gone, params canonical), slim like the UI save.
    delete s.config.sharedRooms;
    if (Array.isArray(s.config.constraints)) {
      s.config.constraints = normalizeConstraints(s.config.constraints)
        .map(function (c, i) {
          var out = { key: c.key, enabled: c.priority !== 'off',
            priority: c.priority, order: i };
          ['value', 'optionalValue', 'firstLimitPriority',
           'secondLimitPriority', 'day', 'period', 'subjects']
            .forEach(function (f) {
              if (c[f] != null) out[f] = c[f];
            });
          return out;
        });
    }
    if (!Array.isArray(s.timetableBackups)) s.timetableBackups = [];
    s.timing = normalizeTiming(s.timing);
    s.duties = normalizeDuties(s.duties, s);
    // «مؤهل لسد الشاغر» used to default ON for everyone; Mahmoud wants it
    // OFF unless he enables it. Old all-on data cannot be told apart from
    // explicit choices, so migrate once to OFF and flag it.
    var vacancyMigrated = !!(s.config && s.config.vacancyEligibleV2);
    if (!vacancyMigrated) {
      arr(s.teachers).forEach(function (t) { t.vacancyEligible = false; });
      s.config.vacancyEligibleV2 = true;
    }
    arr(s.teachers).forEach(function (t) {
      t.teacherType = teacherTypeOf(t);
      if (t.vacancyEligible == null) t.vacancyEligible = false;
      var originals = arr(t.subjectsOriginal).length ? arr(t.subjectsOriginal) : arr(t.subjects);
      if (originals.length) t.subjectsOriginal = originals.slice();
      t.subjects = canonicalSubjects(t.subjects).map(function (x) { return resolveSubject(x, third); }).filter(function (x, i, a) { return a.indexOf(x) === i; });
      if (t.dept) t.dept = resolveSubject(t.dept, third);
      arr(t.formalLessons).forEach(function (f) {
        if (f && f.label && matchSubject(f.label).matched) f.label = canonicalSubject(f.label);
      });
    });
    if (s.timetable) {
      arr(s.timetable.cells).forEach(function (c) { if (c && c.subject) c.subject = resolveSubject(c.subject, third); });
      arr(s.timetable.unplaced).forEach(function (u) { if (u && u.subject) u.subject = resolveSubject(u.subject, third); });
    }
    if (s.vacancy) {
      if (s.vacancy.subject) s.vacancy.subject = resolveSubject(s.vacancy.subject, third);
      var rp = s.vacancy.reducedPlan;
      if (rp && typeof rp === 'object') Object.keys(rp).forEach(function (classId) {
        if (rp[classId] && typeof rp[classId] === 'object') {
          var migrated = {};
          Object.keys(rp[classId]).forEach(function (name) { migrated[resolveSubject(name, third)] = rp[classId][name]; });
          rp[classId] = migrated;
        }
      });
    }
    arr(s.freeConditions).forEach(function (c) {
      if (!c) return;
      var nr = normalizeFreeReason(c.reason, c.reasonOther);
      c.reason = nr.reason; c.reasonOther = nr.reasonOther;
      if (c.scope === 'dept' || c.scope === 'depts' || c.scope === 'subject')
        c.targets = canonicalSubjects(c.targets).map(function (x) { return resolveSubject(x, third); });
    });
    if (s.absence) arr(s.absence.events).forEach(function (ev) {
      if (!ev) return;
      if (ev.subject) ev.subject = resolveSubject(ev.subject, third);
      if (ev.swapWith && ev.swapWith.subject) ev.swapWith.subject = resolveSubject(ev.swapWith.subject, third);
      arr(ev.chain).forEach(function (step) {
        if (!step) return;
        if (step.fromSubject) step.fromSubject = resolveSubject(step.fromSubject, third);
        if (step.toSubject) step.toSubject = resolveSubject(step.toSubject, third);
      });
    });
    // Manual sections are binding (2026-12-22): the old «التوزيع وفق
    // خطة المواد» balanced sections between teachers and pinned that
    // distribution over the portal sections. Clear those legacy pins
    // once so generation/loads derive from each teacher's own sections
    // again; سد الشاغر pins (keys removed from the list when a lesson
    // moved) are preserved. The teachers' section lists themselves may
    // already have been overwritten by that distribution — only a
    // portal re-import or a manual edit can restore them, so flag it
    // for a visible warning instead of pretending otherwise.
    if (!s.config.manualSectionsV1) {
      var legacyKeys = arr(s.planDistributionPinKeys);
      if (legacyKeys.length && s.lessonAssignments) {
        legacyKeys.forEach(function (k) { delete s.lessonAssignments[k]; });
        s.legacyPlanDistributionCleared = true;
      }
      s.planDistributionPinKeys = [];
      s.planDistributionPending = false;
      s.config.manualSectionsV1 = true;
    }
    // Legacy سد الشاغر records (missing / stale ids) heal from the pins.
    migrateRedistributedLessons(s);
    return s;
  }
  // Red legacy-distribution warning lifecycle (Mahmoud 2026-12-22):
  // it shows until sections are restored by portal re-import OR
  // corrected by hand, AND the timetable is regenerated; then it
  // disappears for good and never returns.
  function noteLegacySectionsCorrected(state) {
    if (state && state.legacyPlanDistributionCleared)
      state.legacySectionsCorrected = true;
    return state;
  }
  function settleLegacyWarningAfterGeneration(state) {
    if (state && state.legacyPlanDistributionCleared &&
        state.legacySectionsCorrected) {
      delete state.legacyPlanDistributionCleared;
      delete state.legacySectionsCorrected;
      return true;
    }
    return false;
  }
  function configOf(state) {
    var c = (state && state.config) || {};
    var third = thirdLanguageOf(state);
    return {
      maxLoad: c.maxLoad != null ? num(c.maxLoad, CONFIG.defaultMaxLoad) : CONFIG.defaultMaxLoad,
      plan: canonicalPlan(c.plan && Object.keys(c.plan).length ? c.plan : CONFIG.defaultPlan, third),
      planByGrade: planByGradeOf(state),
      thirdLanguage: third,
      activitySubjects: activitySubjectsOf(state),
      planBySection: (c.planBySection && typeof c.planBySection === 'object') ? c.planBySection : {},
      periodsPerDay: arr(c.periodsPerDay).length ? c.periodsPerDay : CONFIG.periodsPerDay,
      ranking: 'fairest', // legacy leastCovers/leastTotal migrate to الأعدل إجمالاً
      targetLoad: c.targetLoad != null && num(c.targetLoad) > 0 ? num(c.targetLoad) : CONFIG.defaultTargetLoad,
      constraints: normalizeConstraints(c.constraints),
      mode: c.mode === 'ramadan' ? 'ramadan' : 'normal',
      generationMode: c.generationMode === 'fresh' ? 'fresh' : 'update'
    };
  }
  function effectiveMax(state, teacher) {
    // Read the general cap directly: configOf() rebuilds the whole plan /
    // activity / third-language config and this is asked per teacher per
    // lesson during load computations.
    var cfg = (state && state.config) || {};
    var base = teacher && teacher.maxLoad != null ? num(teacher.maxLoad)
      : (cfg.maxLoad != null ? num(cfg.maxLoad, CONFIG.defaultMaxLoad) : CONFIG.defaultMaxLoad);
    var adj = state && state.loadAdjustments ? num(state.loadAdjustments[teacher && teacher.id]) : 0;
    return base + adj;
  }
  function cellsOf(state) { return arr(state && state.timetable && state.timetable.cells); }
  // «بداية جدول جديد أو تحديث الحالي» (Mahmoud 2026-12-24): chosen at
  // the start of the settings; generation obeys it. Old files without
  // the choice keep the least-harm update behaviour.
  function generationModeOf(state) {
    return state && state.config && state.config.generationMode === 'fresh'
      ? 'fresh' : 'update';
  }
  /* freshStartState(state, opts) — Mahmoud 2026-12-25: «بداية
     جدول جديد» is a clean start, not merely generating from
     scratch over the same data. Teachers table empty, no
     classes, timetable, duties, cover, free conditions or
     settings carried over (factory defaults: ministerial plan,
     constraints, timing); he then imports from بوابة الرازي
     الذكية or adds teachers manually. «تعديل الحالي» keeps
     everything and adjusts it. Safety: a comprehensive backup
     of the wiped state is taken first and kept (with earlier
     backups) in the new state's backup list, so the wipe is
     reversible from قائمة النسخ الشاملة; the UI confirms before
     calling this and the linked timetable.json is not written
     until «حفظ في الملف». */
  function freshStartState(state, opts) {
    opts = opts || {};
    var backup = null;
    var hasWork = state && (arr(state.teachers).length ||
      arr(state.classes).length ||
      arr(state.timetable && state.timetable.cells).length);
    if (hasWork) {
      var made = createTimetableBackup(state, { kind: 'full',
        now: opts.now,
        note: 'نسخة تلقائية قبل بداية جدول جديد — للتراجع من قائمة النسخ الشاملة.' });
      if (made && made.ok) backup = made.backup;
    }
    var next = defaultState();
    next.timetableBackups = arr(state && state.timetableBackups)
      .slice();
    if (backup) next.timetableBackups.push(backup);
    next.config.generationMode = 'update';
    return { state: next, backup: backup };
  }
  /* ---- توزيع الشعب (manual section distribution, Mahmoud
     2026-12-25) ---- His own collective manual edit, never an
     automatic balancing: per subject, its teachers and every
     section that actually studies it (plan > 0 for that
     section, so French shows grades 6-8 only and activities
     only their chosen sections). Assignment is per
     subject+section; applying rebuilds each teacher's section
     list as the union across his subjects, so a two-subject
     teacher keeps a section for the subject that did not move. */
  function sectionDistributionModel(state) {
    var classes = arr(state && state.classes).map(String);
    var plans = {};
    classes.forEach(function (cid) { plans[cid] = planForClass(state, cid); });
    var subjectOrder = [];
    classes.forEach(function (cid) {
      Object.keys(plans[cid]).forEach(function (subj) {
        var canon = canonicalSubject(subj);
        if (num(plans[cid][subj]) > 0 &&
            subjectOrder.indexOf(canon) < 0) subjectOrder.push(canon);
      });
    });
    var teachers = teachersOf(state).filter(function (t) {
      return !isGroupTeacher(t);
    });
    var assignment = {};
    var subjects = subjectOrder.map(function (subject) {
      var eligible = classes.filter(function (cid) {
        return Object.keys(plans[cid]).some(function (subj) {
          return canonicalSubject(subj) === subject &&
            num(plans[cid][subj]) > 0;
        });
      }).map(function (cid) {
        var periods = 0;
        Object.keys(plans[cid]).forEach(function (subj) {
          if (canonicalSubject(subj) === subject)
            periods += num(plans[cid][subj]);
        });
        return { classId: cid, label: classLabel(cid),
          periods: periods, teacherId: null };
      });
      var subjectTeachers = teachers.filter(function (t) {
        return canonicalSubjects(t.subjects).indexOf(subject) >= 0;
      });
      assignment[subject] = {};
      eligible.forEach(function (entry) {
        var owner = subjectTeachers.filter(function (t) {
          return arr(t.classes).map(String)
            .indexOf(entry.classId) >= 0;
        })[0] || null;
        entry.teacherId = owner ? owner.id : null;
        assignment[subject][entry.classId] = entry.teacherId;
      });
      return { subject: subject, classes: eligible,
        teachers: subjectTeachers.map(function (t) {
          return { id: t.id, name: t.name,
            maxLoad: effectiveMax(state, t) };
        }) };
    }).filter(function (row) { return row.classes.length; });
    return { subjects: subjects, assignment: assignment,
      loads: sectionDistributionLoads(state, assignment) };
  }
  /* Live load counter for a draft assignment: deserved load
     (plan x manual sections, deficit included) against each
     teacher's cap. Over-cap is a warning only — Mahmoud may
     continue and approve anyway. */
  function sectionDistributionLoads(state, assignment) {
    var probe = clone(state || {});
    applySectionAssignment(probe, assignment);
    probe.timetable = { cells: [], unplaced: [], complete: false };
    probe.planDistributionPending = false;
    probe.vacancyCoverResetPending = false;
    var loads = teacherLoads(probe);
    var out = {};
    teachersOf(probe).forEach(function (t) {
      var l = loads[t.id] || {};
      var total = num(l.assignmentTotal != null
        ? l.assignmentTotal : l.total) + num(l.deficit);
      var max = effectiveMax(probe, t);
      out[t.id] = { total: total, max: max, over: total > max,
        excess: Math.max(0, total - max) };
    });
    return out;
  }
  function applySectionAssignment(state, assignment) {
    var byTeacher = {};
    Object.keys(assignment || {}).forEach(function (subject) {
      var row = assignment[subject] || {};
      Object.keys(row).forEach(function (cid) {
        var tid = row[cid];
        if (tid == null) return;
        (byTeacher[String(tid)] = byTeacher[String(tid)] || {})
          [String(cid)] = 1;
      });
    });
    var subjectSet = {};
    Object.keys(assignment || {}).forEach(function (subject) {
      subjectSet[canonicalSubject(subject)] = 1;
    });
    teachersOf(state).forEach(function (t) {
      var teachesModelled = canonicalSubjects(t.subjects)
        .some(function (subj) { return subjectSet[subj]; });
      if (!teachesModelled) return;
      // Sections for subjects outside the model (plan zero
      // everywhere) are kept as they were.
      var kept = arr(t.classes).map(String).filter(function (cid) {
        var plan = planForClass(state, cid);
        return !Object.keys(plan).some(function (subj) {
          return subjectSet[canonicalSubject(subj)] &&
            num(plan[subj]) > 0;
        });
      });
      var mine = Object.keys(byTeacher[String(t.id)] || {});
      t.classes = kept.concat(mine.filter(function (cid) {
        return kept.indexOf(cid) < 0;
      })).sort();
    });
    return state;
  }
  /* applySectionDistribution(state, assignment) — approve step:
     writes the draft into teacher section lists (manual,
     binding), clears stale distribution pins for moved
     subject+sections, and reports changes + over-cap teachers.
     Cancel in the UI simply never calls this. */
  function applySectionDistribution(state, assignment) {
    var before = {};
    teachersOf(state).forEach(function (t) {
      before[String(t.id)] = arr(t.classes).map(String)
        .slice().sort().join('-');
    });
    var modelBefore = sectionDistributionModel(state).assignment;
    applySectionAssignment(state, assignment);
    var changedTeachers = [];
    teachersOf(state).forEach(function (t) {
      var after = arr(t.classes).map(String).slice().sort().join('-');
      if (after !== before[String(t.id)]) {
        t.classesManual = true;
        changedTeachers.push(t.id);
      }
    });
    var pins = lessonAssignmentsOf(state);
    var moved = 0;
    Object.keys(assignment || {}).forEach(function (subject) {
      var row = assignment[subject] || {};
      Object.keys(row).forEach(function (cid) {
        var was = modelBefore[subject] &&
          modelBefore[subject][cid];
        if (String(was || '') !== String(row[cid] || '')) {
          moved++;
          delete pins[cid + '|' + canonicalSubject(subject)];
        }
      });
    });
    state.lessonAssignments = pins;
    var loads = sectionDistributionLoads(state, assignment);
    var over = teachersOf(state).filter(function (t) {
      return loads[t.id] && loads[t.id].over;
    }).map(function (t) {
      return { teacherId: t.id, name: t.name,
        total: loads[t.id].total, max: loads[t.id].max,
        excess: loads[t.id].excess };
    });
    return { moved: moved, changedTeachers: changedTeachers,
      over: over, loads: loads };
  }
  function absenceOf(state) {
    var a = (state && state.absence) || {};
    return { records: arr(a.records), cancellations: arr(a.cancellations), events: arr(a.events) };
  }

  // ---------- basics ----------
  function defaultState() {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      config: {
        maxLoad: CONFIG.defaultMaxLoad,
        targetLoad: CONFIG.defaultTargetLoad,
        plan: clone(CONFIG.defaultPlan),
        planByGrade: null, // derived from plan until edited/applied in settings
        thirdLanguage: clone(CONFIG.defaultThirdLanguage),
        activitySubjects: clone(CONFIG.defaultActivitySubjects),
        periodsPerDay: CONFIG.periodsPerDay.slice(),
        ranking: CONFIG.defaultRanking,
        constraints: normalizeConstraints(null),
        mode: 'normal', modeSnapshots: {}, generationMode: 'update'
      },
      classes: [],
      teachers: [],
      freeConditions: [],
      vacancy: { subject: '', total: 0, allocations: {}, reducedPlan: null },
      loadAdjustments: {},
      timetable: { cells: [], generatedAt: null, complete: false, unplaced: [], seed: null, manuallyEdited: false },
      timetableBackups: [],
      schoolCalendar: null,
      absence: { records: [], cancellations: [], events: [] },
      timing: defaultTiming(),
      duties: defaultDuties()
    };
  }
  // Next section code for a grade: one past the highest existing section,
  // never reusing a deleted middle number (codes stay stable).
  function nextSectionCode(classes, grade) {
    var max = 0;
    arr(classes).forEach(function (c) {
      if (gradeOfClass(c) !== Number(grade)) return;
      var m = String(c).match(/(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]) % 10 || Number(m[1]));
      var label = String(c).match(/^\d+\s*\/\s*(\d+)$/);
      if (label) max = Math.max(max, Number(label[1]));
    });
    return String(Number(grade) * 10 + max + 1);
  }
  function classLabel(code) {
    var s = String(code == null ? '' : code).trim();
    if (/^\d+\/\d+$/.test(s)) return s;
    if (/^\d{2,}$/.test(s)) return s.slice(0, -1) + '/' + s.slice(-1); // '51' -> '5/1'
    return s;
  }
  function slots(state) {
    var ppd = configOf(state).periodsPerDay, out = [];
    for (var d = 0; d < CONFIG.DAYS.length; d++)
      for (var p = 1; p <= (ppd[d] || 0); p++) out.push({ day: d, period: p });
    return out;
  }
  /*
   * Net vacancy-cover moves (سد الشواغر بالسحب والإفلات), opposite moves
   * cancelled: dragging a lesson over and back is zero, not two moves.
   * Each record is {fromTeacherId,toTeacherId,classId,subject,toSubject,
   * count,cellMovedCount}; subject is the lesson's subject before the
   * move and toSubject the subject it becomes with the taker (a اجتماعيات
   * lesson taken by a دراما teacher becomes a دراما lesson for that
   * section). Legacy records without toSubject are inferred from the
   * teachers' subjects so old cross-subject moves reflect too.
   */
  function netRedistributedMoves(state) {
    var third = thirdLanguageOf(state);
    var net = {}, order = [];
    arr(state && state.redistributedLessons).forEach(function (r) {
      var n = Math.max(0, Math.floor(num(r && r.count)));
      if (!n || !r.fromTeacherId || !r.toTeacherId) return;
      if (String(r.fromTeacherId) === String(r.toTeacherId)) return;
      var from = teacherById(state, r.fromTeacherId);
      var to = teacherById(state, r.toTeacherId);
      var subject = resolveSubject(r.subject || '', third);
      var toSubject = r.toSubject ? resolveSubject(r.toSubject, third) : null;
      if (!toSubject) {
        var fromSubs = from ? arr(from.subjects).map(function (x) { return resolveSubject(x, third); }) : [];
        var toSubs = to ? arr(to.subjects).map(function (x) { return resolveSubject(x, third); }) : [];
        if (fromSubs.length && fromSubs.indexOf(subject) < 0 && toSubs.indexOf(subject) >= 0) {
          toSubject = subject; subject = fromSubs[0];
        } else if (toSubs.length && toSubs.indexOf(subject) < 0) {
          toSubject = toSubs[0];
        } else toSubject = subject;
      }
      var moved = r.cellMovedCount != null
        ? Math.max(0, Math.min(n, Math.floor(num(r.cellMovedCount)))) : n;
      var a = String(r.fromTeacherId), b = String(r.toTeacherId);
      var lo = a < b ? a : b, hi = a < b ? b : a;
      var sign = a === lo ? 1 : -1;
      var nSubject = sign > 0 ? subject : toSubject;
      var nToSubject = sign > 0 ? toSubject : subject;
      var k = [lo, hi, String(r.classId || ''), nSubject, nToSubject].join('|');
      if (!net[k]) {
        net[k] = { lo: lo, hi: hi, classId: String(r.classId || ''),
          subject: nSubject, toSubject: nToSubject, signed: 0, signedMoved: 0 };
        order.push(k);
      }
      net[k].signed += sign * n;
      net[k].signedMoved += sign * moved;
    });
    var out = [];
    order.forEach(function (k) {
      var m = net[k];
      if (!m.signed) return;
      var flip = m.signed < 0;
      var count = Math.abs(m.signed);
      out.push({
        fromTeacherId: flip ? m.hi : m.lo,
        toTeacherId: flip ? m.lo : m.hi,
        classId: m.classId,
        subject: flip ? m.toSubject : m.subject,
        toSubject: flip ? m.subject : m.toSubject,
        count: count,
        cellMovedCount: Math.max(0, Math.min(count, flip ? -m.signedMoved : m.signedMoved))
      });
    });
    return out;
  }
  /*
   * migrateRedistributedLessons(state) — heal legacy سد الشاغر records
   * on load. Old versions pinned the distribution in lessonAssignments
   * but wrote no redistributedLessons record (or a record whose owner /
   * taker id no longer exists after portal re-import, or with legacy
   * field names / a '5/1' class label). The pins still drive loads, so
   * the taker showed the lessons (e.g. 3 اجتماعيات at the music
   * teacher) with no 🧩 mark and no ↩️ return, and planDistribution
   * counted the full demand back to the owner (29 in the message vs
   * 26 in the table). Migration normalizes every record it can and
   * reconstructs missing ones from the pins, without losing any move:
   * a cross-subject pin (teacher pinned in a subject he does not teach)
   * or a split same-subject pin is redistribution evidence, because
   * plan distribution pins whole sections to one teacher only.
   * Idempotent: recorded counts are subtracted before reconstructing.
   */
  function migrateRedistributedLessons(state) {
    if (!state || typeof state !== 'object') return state;
    var teachers = teachersOf(state);
    if (!teachers.length) return state;
    var third = thirdLanguageOf(state);
    function subsOf(t) {
      return arr(t && t.subjects).map(function (x) { return resolveSubject(x, third); });
    }
    function findTeacher(id, name) {
      var t = id != null && id !== '' ? teacherById(state, id) : null;
      if (t) return t;
      var wanted = String(name || '').trim();
      if (!wanted) return null;
      for (var i = 0; i < teachers.length; i++)
        if (String(teachers[i].name || '').trim() === wanted) return teachers[i];
      return null;
    }
    function classCode(v) {
      var s = String(v == null ? '' : v).trim();
      var m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
      return m ? m[1] + m[2] : s;
    }
    var pins = lessonAssignmentsOf(state);
    function pinDist(classId, subject) {
      var d = pins[lessonAssignmentKey(classId, subject)];
      return (d && typeof d === 'object' && !Array.isArray(d)) ? d : null;
    }
    // Original owner of a subject lesson in a section: a teacher of the
    // subject, preferring an explicit zero in the pin (moved away), then
    // one whose sections include this section.
    function inferOwner(subject, classId, taker, dist) {
      var best = null, bestScore = -1;
      teachers.forEach(function (t) {
        if (isGroupTeacher(t) || (taker && String(t.id) === String(taker.id))) return;
        if (subsOf(t).indexOf(subject) < 0) return;
        var score = 0;
        if (dist && dist[t.id] != null && Math.floor(num(dist[t.id])) <= 0) score += 4;
        var cls = arr(t.classes).map(String);
        if (cls.indexOf(String(classId)) >= 0) score += 2;
        else if (!cls.length) score += 1;
        if (score > bestScore ||
            (score === bestScore && best && String(t.id) < String(best.id))) {
          best = t; bestScore = score;
        }
      });
      return best;
    }
    function inferTaker(subject, classId, owner) {
      var dist = pinDist(classId, subject);
      if (!dist) return null;
      var best = null, bestCount = 0;
      Object.keys(dist).forEach(function (tid) {
        var t = teacherById(state, tid);
        var n = Math.floor(num(dist[tid]));
        if (!t || n <= 0 || (owner && String(t.id) === String(owner.id))) return;
        if (subsOf(t).indexOf(subject) >= 0) return;
        if (n > bestCount) { best = t; bestCount = n; }
      });
      return best;
    }
    function inferToSubject(subject, from, to) {
      var fromSubs = subsOf(from), toSubs = subsOf(to);
      if (fromSubs.length && fromSubs.indexOf(subject) < 0 &&
          toSubs.indexOf(subject) >= 0) return subject;
      if (toSubs.length && toSubs.indexOf(subject) < 0) return toSubs[0];
      return subject;
    }
    var records = [];
    arr(state.redistributedLessons).forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      var count = Math.max(0, Math.floor(num(
        r.count != null ? r.count : (r.lessons != null ? r.lessons : r.n))));
      if (!count) return;
      var classId = classCode(r.classId != null ? r.classId :
        (r.class != null ? r.class : r.section));
      var subject = resolveSubject(r.subject || r.fromSubject || '', third);
      var from = findTeacher(
        r.fromTeacherId != null ? r.fromTeacherId :
          (r.fromId != null ? r.fromId :
            (r.originalTeacherId != null ? r.originalTeacherId :
              (r.sourceTeacherId != null ? r.sourceTeacherId : r.from))),
        r.fromName || r.fromTeacherName || r.originalTeacherName);
      var to = findTeacher(
        r.toTeacherId != null ? r.toTeacherId :
          (r.toId != null ? r.toId :
            (r.targetTeacherId != null ? r.targetTeacherId :
              (r.teacherId != null ? r.teacherId : r.to))),
        r.toName || r.toTeacherName);
      if (!from && subject && classId)
        from = inferOwner(subject, classId, to, pinDist(classId, subject));
      if (!to && subject && classId)
        to = inferTaker(subject, classId, from);
      if (!from || !to || String(from.id) === String(to.id) || !classId) {
        records.push(r); // unrepairable: keep, never lose a recorded move
        return;
      }
      if (!subject) subject = subsOf(from)[0] || subsOf(to)[0] || '';
      var toSubject = r.toSubject ? resolveSubject(r.toSubject, third)
        : inferToSubject(subject, from, to);
      records.push({ fromTeacherId: from.id, toTeacherId: to.id,
        classId: classId, subject: subject, toSubject: toSubject,
        count: count,
        cellMovedCount: r.cellMovedCount != null
          ? Math.max(0, Math.min(count, Math.floor(num(r.cellMovedCount))))
          : count });
    });
    state.redistributedLessons = records;
    // «إلغاء كل سد الشواغر» deliberately cancelled every cover
    // move while the old generated cells (cross-subject lessons at the
    // taker) still await regeneration: they are stale evidence and
    // must not resurrect the cancelled records. Explicit new moves
    // still record themselves; generation clears the flag.
    if (state.vacancyCoverResetPending) return state;
    // Reconstruct moves the pins prove but no record carries.
    var clean = clone(state); clean.redistributedLessons = [];
    function recordedNet(fromId, toId, classId, subject, toSubject) {
      var n = 0;
      netRedistributedMoves(state).forEach(function (m) {
        if (String(m.fromTeacherId) === String(fromId) &&
            String(m.toTeacherId) === String(toId) &&
            m.classId === String(classId) && m.subject === subject &&
            m.toSubject === toSubject) n += m.count;
      });
      return n;
    }
    function cellMovedFor(toId, classId, subject, toSubject, missing) {
      var cells = cellsOf(state);
      if (!cells.length) return missing;
      var n = 0;
      cells.forEach(function (c) {
        if (String(c.teacherId) === String(toId) && !c.formal &&
            String(c.classId) === String(classId) &&
            (resolveSubject(c.subject, third) === subject ||
             resolveSubject(c.subject, third) === toSubject)) n++;
      });
      return Math.min(missing, n);
    }
    Object.keys(pins).sort().forEach(function (key) {
      var cut = key.indexOf('|');
      if (cut < 0) return;
      var classId = classCode(key.slice(0, cut));
      var subject = resolveSubject(key.slice(cut + 1), third);
      var dist = pins[key];
      if (!dist || typeof dist !== 'object' || Array.isArray(dist)) return;
      var planCount = Math.max(0, Math.floor(num(planForClass(clean, classId)[subject])));
      var positives = Object.keys(dist).filter(function (tid) {
        return Math.floor(num(dist[tid])) > 0 && teacherById(state, tid);
      });
      positives.forEach(function (tid) {
        var taker = teacherById(state, tid);
        var n = Math.floor(num(dist[tid]));
        var crossSubject = subsOf(taker).indexOf(subject) < 0;
        var owner = null;
        if (crossSubject) {
          owner = inferOwner(subject, classId, taker, dist);
        } else if (positives.length > 1 && n < planCount &&
            arr(taker.classes).map(String).indexOf(classId) < 0) {
          // Split same-subject pin: the section's own subject teacher
          // kept part and this teacher (section not among his) took rest.
          owner = inferOwner(subject, classId, taker, dist);
          if (owner && arr(owner.classes).map(String).indexOf(classId) < 0 &&
              arr(owner.classes).length) owner = null;
        }
        if (!owner || String(owner.id) === String(taker.id)) return;
        var toSubject = crossSubject
          ? (subsOf(taker)[0] || subject) : subject;
        var missing = n - recordedNet(owner.id, taker.id, classId, subject, toSubject);
        if (missing <= 0) return;
        records.push({ fromTeacherId: owner.id, toTeacherId: taker.id,
          classId: classId, subject: subject, toSubject: toSubject,
          count: missing,
          cellMovedCount: cellMovedFor(taker.id, classId, subject, toSubject, missing) });
      });
    });
    // Generated cells alone are NOT evidence of vacancy cover
    // (Mahmoud 2026-12-24): a cross-subject cell can come from a
    // portal import, a manual edit or a generation error, and
    // inferring a cover record from it silently turned ordinary
    // lessons into سد شاغر, rewrote the effective plan (+1 to the
    // taker's subject) and changed loads/deficit without his
    // intervention. Only explicit records and pins prove a move;
    // a cross-subject cell is reported as a timetable problem,
    // never converted into cover behind his back.
    return state;
  }
  // Plan overlay from vacancy cover: {classId:{subject:delta}}. The stored
  // official plan is never rewritten; this layer sits on top of it, so
  // returning a lesson restores the original cell exactly.
  function vacancyPlanAdjustments(state) {
    var out = {};
    netRedistributedMoves(state).forEach(function (m) {
      if (!m.classId || m.subject === m.toSubject) return;
      if (!out[m.classId]) out[m.classId] = {};
      out[m.classId][m.subject] = (out[m.classId][m.subject] || 0) - m.count;
      out[m.classId][m.toSubject] = (out[m.classId][m.toSubject] || 0) + m.count;
    });
    Object.keys(out).forEach(function (c) {
      Object.keys(out[c]).forEach(function (x) { if (!out[c][x]) delete out[c][x]; });
      if (!Object.keys(out[c]).length) delete out[c];
    });
    return out;
  }
  function vacancyPlanNotes(state) {
    var adj = vacancyPlanAdjustments(state);
    var clean = clone(state || {});
    clean.redistributedLessons = [];
    var notes = [];
    Object.keys(adj).sort().forEach(function (classId) {
      var original = planForClass(clean, classId);
      Object.keys(adj[classId]).sort().forEach(function (subject) {
        var delta = adj[classId][subject];
        notes.push({ classId: classId, subject: subject, delta: delta,
          original: Math.max(0, num(original[subject])),
          effective: Math.max(0, num(original[subject]) + delta) });
      });
    });
    return notes;
  }
  // Chips a teacher took as vacancy cover, expanded one per lesson, so the
  // redistribution dialog can show them at the taker (and drag them back).
  // Trace a cover lesson back through intermediaries to its original
  // owner: A -> B -> C means C's chip still belongs to A. Returns
  // {originalTeacherId, originalSubject, chain:[net moves holder-first]}
  // or null when the teacher holds no such cover lesson.
  function redistributedOrigin(state, teacherId, classId, subject) {
    var moves = netRedistributedMoves(state);
    var chain = [], holder = String(teacherId), held = subject, seen = {};
    while (true) {
      var m = null;
      for (var i = 0; i < moves.length; i++) {
        if (String(moves[i].toTeacherId) === holder &&
            String(moves[i].classId) === String(classId) &&
            moves[i].toSubject === held && moves[i].count > 0) { m = moves[i]; break; }
      }
      if (!m) break;
      var key = holder + '|' + held;
      if (seen[key]) break; // cycle guard: stop at the last sane owner
      seen[key] = 1;
      chain.push(m);
      holder = String(m.fromTeacherId);
      held = m.subject;
    }
    if (!chain.length) return null;
    return { originalTeacherId: holder, originalSubject: held, chain: chain };
  }
  function redistributedChipsForTeacher(state, teacherId) {
    // Net held chips only: a lesson this teacher took and then passed
    // onward (A -> B -> C) is no longer held by the intermediary B, so
    // his «أخذ N سد شاغر» count and «إعادة الكل» never touch it.
    var chips = [];
    var moves = netRedistributedMoves(state);
    moves.forEach(function (m) {
      if (String(m.toTeacherId) !== String(teacherId)) return;
      var origin = redistributedOrigin(state, teacherId, m.classId, m.toSubject);
      for (var i = 0; i < m.count; i++)
        chips.push({ classId: m.classId, subject: m.toSubject,
          fromSubject: m.subject, fromTeacherId: m.fromTeacherId,
          originalTeacherId: origin ? origin.originalTeacherId : m.fromTeacherId,
          originalSubject: origin ? origin.originalSubject : m.subject,
          vacancyCover: true });
    });
    moves.forEach(function (m) {
      if (String(m.fromTeacherId) !== String(teacherId)) return;
      var remove = m.count;
      for (var i = chips.length - 1; i >= 0 && remove > 0; i--) {
        if (chips[i].classId === m.classId && chips[i].subject === m.subject) {
          chips.splice(i, 1); remove--;
        }
      }
    });
    return chips;
  }
  function planForClass(state, classId) {
    var grade = gradeOfClass(classId);
    var plan = grade != null ? planForGrade(state, grade) : clone(configOf(state).plan);
    var third = thirdLanguageOf(state);
    if (third.enabled) {
      var desired = thirdPeriodsForClass(third, classId);
      var current = num(plan[third.language]);
      if (desired !== current) {
        // A section the third language does not apply to, inside a
        // grade row built for applying sections, returns to the
        // no-third-language ministry row (social 3, English 6), and
        // vice versa; English absorbs the arithmetic either way.
        var socialTarget = desired > 0 ? 2 : 3;
        plan['اللغة الانجليزية'] = Math.max(0, num(plan['اللغة الانجليزية']) +
          current - desired + num(plan['الدراسات الاجتماعية']) - socialTarget);
        plan['الدراسات الاجتماعية'] = socialTarget;
        plan[third.language] = desired;
      }
    }
    var act = activitySubjectsOf(state);
    ACTIVITY_SUBJECTS.forEach(function (x) {
      var chosen = act.sections[x];
      var perSection = act.sectionPeriods && act.sectionPeriods[x] ? act.sectionPeriods[x] : {};
      var excluded = Array.isArray(chosen) && chosen.indexOf(String(classId)) < 0;
      var desired = (!act.enabled || act.subjects.indexOf(x) < 0 || excluded) ? 0
        : (perSection[String(classId)] != null ? perSection[String(classId)]
          : Math.max(0, Math.floor(num(act.periods[x]))));
      if ((excluded || perSection[String(classId)] != null) && desired !== num(plan[x])) {
        plan['اللغة الانجليزية'] = Math.max(0, num(plan['اللغة الانجليزية']) + num(plan[x]) - desired);
        plan[x] = desired;
      }
    });
    var bySection = state && state.config ? state.config.planBySection : null;
    if (bySection && bySection[classId] && typeof bySection[classId] === 'object')
      Object.keys(bySection[classId]).forEach(function (name) {
        plan[resolveSubject(name, thirdLanguageOf(state))] =
          Math.max(0, Math.floor(num(bySection[classId][name])));
      });
    var v = (state && state.vacancy) || {};
    var rp = v.reducedPlan;
    if (rp && rp[classId] != null) {
      if (typeof rp[classId] === 'object') {
        Object.keys(rp[classId]).forEach(function (s) { plan[resolveSubject(s, thirdLanguageOf(state))] = Math.max(0, num(rp[classId][s])); });
      } else if (v.subject) {
        plan[resolveSubject(v.subject, thirdLanguageOf(state))] = Math.max(0, num(rp[classId]));
      }
    }
    // Vacancy-cover overlay (سد الشواغر): a lesson moved from اجتماعيات to
    // a دراما teacher makes this section's effective plan دراما +1 /
    // اجتماعيات -1 (total stays 36). The stored official plan underneath
    // is untouched; returning the lesson removes the delta exactly.
    var adj = vacancyPlanAdjustments(state)[String(classId)];
    if (adj) Object.keys(adj).forEach(function (subject) {
      plan[subject] = Math.max(0, num(plan[subject]) + adj[subject]);
    });
    return plan;
  }

  /*
   * planSectionGroups(state) -> {slots, grades:[{grade, groups:
   * [{classes:[..], plan:{subject:count}, total, ok}]}]}
   * Sections of a grade with identical plans share one column; a grade
   * splits into several columns only when its sections actually differ
   * (activity / third-language exceptions or per-section plan details).
   */
  function planSectionGroups(state) {
    var slots = weeklySlots(state);
    var byGrade = {};
    arr(state && state.classes).map(String).forEach(function (c) {
      var g = gradeOfClass(c);
      if (g == null) return;
      (byGrade[g] = byGrade[g] || []).push(c);
    });
    var grades = Object.keys(byGrade).map(Number).sort(function (a, b) { return a - b; })
      .map(function (g) {
        var groups = [], seen = {};
        byGrade[g].slice().sort().forEach(function (c) {
          var plan = planForClass(state, c);
          var sig = Object.keys(plan).sort().map(function (x) { return x + '=' + num(plan[x]); }).join('|');
          if (!seen[sig]) {
            var total = Object.keys(plan).reduce(function (a, x) { return a + num(plan[x]); }, 0);
            seen[sig] = { classes: [], plan: plan, total: total, ok: total === slots };
            groups.push(seen[sig]);
          }
          seen[sig].classes.push(c);
        });
        return { grade: g, groups: groups };
      });
    return { slots: slots, grades: grades };
  }

  /*
   * planCellSectionValues(state, subject, grade) -> {values, byClass, mixed}
   * The distinct weekly counts this subject actually has in the grade's
   * sections. mixed=true means sections differ (e.g. French 1 in 5/1+5/2
   * but 2 in 5/3), so the simple grade plan must not show one misleading
   * number for the cell. Vacancy reduced-plan effects are excluded.
   */
  function planCellSectionValues(state, subject, grade) {
    var clean = clone(state || {});
    clean.vacancy = null;
    var subj = resolveSubject(subject, thirdLanguageOf(clean));
    var byClass = {}, values = [];
    arr(clean.classes).map(String)
      .filter(function (c) { return gradeOfClass(c) === Number(grade); })
      .sort()
      .forEach(function (c) {
        var v = num(planForClass(clean, c)[subj]);
        byClass[c] = v;
        if (values.indexOf(v) < 0) values.push(v);
      });
    values.sort(function (a, b) { return a - b; });
    return { values: values, byClass: byClass, mixed: values.length > 1 };
  }
  /*
   * officialPlanSectionDiff(before, after) -> {rows, hasDifferences,
   * differingClasses}. Per-section changes between the current plan and a
   * proposed official plan, so the confirmation preview can list detailed
   * sections (not only grades) whenever sections of a grade differ from
   * each other in the proposed plan. Vacancy effects are excluded.
   */
  function officialPlanSectionDiff(before, after) {
    function cleanState(s) { var c = clone(s || {}); c.vacancy = null; return c; }
    var b = cleanState(before), a = cleanState(after);
    var classes = arr(a.classes).length ? arr(a.classes).map(String)
      : arr(b.classes).map(String);
    classes = classes.slice().sort();
    var afterPlans = {}, signatures = {};
    classes.forEach(function (c) {
      afterPlans[c] = planForClass(a, c);
      signatures[c] = Object.keys(afterPlans[c]).sort()
        .map(function (x) { return x + '=' + num(afterPlans[c][x]); }).join('|');
    });
    var differing = {};
    classes.forEach(function (c) {
      var siblings = classes.filter(function (x) {
        return gradeOfClass(x) === gradeOfClass(c);
      });
      if (siblings.some(function (x) { return signatures[x] !== signatures[c]; }))
        differing[c] = 1;
    });
    var rows = classes.map(function (c) {
      var beforePlan = planForClass(b, c), afterPlan = afterPlans[c];
      var names = {};
      Object.keys(beforePlan).concat(Object.keys(afterPlan))
        .forEach(function (x) { names[x] = 1; });
      var changes = Object.keys(names).sort().filter(function (x) {
        return num(beforePlan[x]) !== num(afterPlan[x]);
      }).map(function (x) {
        return { subject: x, abbreviation: subjectAbbreviation(x),
          from: num(beforePlan[x]), to: num(afterPlan[x]) };
      });
      return { classId: c, grade: gradeOfClass(c), changes: changes,
        totalBefore: Object.keys(beforePlan)
          .reduce(function (s, x) { return s + num(beforePlan[x]); }, 0),
        totalAfter: Object.keys(afterPlan)
          .reduce(function (s, x) { return s + num(afterPlan[x]); }, 0),
        differsFromSiblings: !!differing[c] };
    });
    var differingClasses = classes.filter(function (c) { return differing[c]; });
    return { rows: rows, hasDifferences: differingClasses.length > 0,
      differingClasses: differingClasses };
  }

  // ---------- free (تفريغ) conditions ----------
  // Empty days/periods arrays mean "all days" / "all periods".
  function freeConditionHitsTeacher(state, cond, teacher, subject) {
    var t = teacher && typeof teacher === 'object' ? teacher : teacherById(state, teacher);
    var targets = (cond.scope === 'teacher' ? arr(cond.targets).map(String) : canonicalSubjects(cond.targets));
    if (cond.scope === 'dept' || cond.scope === 'depts')
      return !!t && targets.indexOf(canonicalSubject(t.dept)) >= 0;
    if (cond.scope === 'teacher') return !!t && targets.indexOf(String(t.id)) >= 0;
    if (cond.scope === 'subject') {
      if (subject) return targets.indexOf(canonicalSubject(subject)) >= 0;
      if (!t) return false;
      var mine = canonicalSubjects(arr(t.subjects).length ? t.subjects : [t.dept]);
      return targets.some(function (x) { return mine.indexOf(x) >= 0; });
    }
    return false;
  }
  function matchingFreeCondition(state, teacher, subject, day, period) {
    var conds = arr(state && state.freeConditions);
    for (var i = 0; i < conds.length; i++) {
      var c = conds[i];
      if (!freeConditionHitsTeacher(state, c, teacher, subject)) continue;
      var days = arr(c.days), periods = arr(c.periods);
      if (days.length && days.indexOf(day) < 0) continue;
      if (periods.length && periods.indexOf(period) < 0) continue;
      return c;
    }
    return null;
  }
  function isFreeBlocked(state, teacher, subject, day, period) {
    return !!matchingFreeCondition(state, teacher, subject, day, period);
  }
  /*
   * freeCellsForTeacher(state, teacher, subject?) -> {'day:period': info}
   * info: {reasonKey,label,short,bg,strong,ink,fullDay,scope}
   * fullDay = condition covers every period of that day (empty periods list
   * or all periods selected). Dept/subject conditions resolve to every
   * teacher of that dept/subject.
   */
  function freeCellsForTeacher(state, teacher, subject) {
    var out = {}, periods = configOf(state).periodsPerDay;
    arr(state && state.freeConditions).forEach(function (c) {
      if (!freeConditionHitsTeacher(state, c, teacher, subject)) return;
      var info = freeReasonInfo(c);
      if (!info.visible) return; // hidden reason: block applies, display does not
      var days = arr(c.days).length ? arr(c.days) : CONFIG.DAYS.map(function (_, i) { return i; });
      days.forEach(function (d) {
        var all = [];
        for (var p = 1; p <= (periods[d] || 0); p++) all.push(p);
        var ps = arr(c.periods).length ? arr(c.periods).filter(function (p) { return all.indexOf(p) >= 0; }) : all;
        var fullDay = ps.length >= all.length && all.length > 0;
        ps.forEach(function (p) {
          var k = d + ':' + p;
          if (!out[k]) out[k] = { reasonKey: info.key, label: info.label, short: info.short,
            visible: true, bg: info.bg, strong: info.strong, ink: info.ink, fullDay: fullDay, scope: c.scope };
        });
      });
    });
    return out;
  }
  /*
   * freeConditionEditDays(state, cond) -> {dayIndex: [period,...]}
   * How a stored condition loads into the day/period editor. Legacy
   * conditions may list periods beyond a short day (Friday has 4):
   * periods are intersected with each day's real periods, and a day
   * left with none is dropped — so opening a legacy condition that
   * includes Friday + periods 5-8 and saving it unchanged can never
   * silently turn Friday into a full-day free condition. An empty
   * stored periods list still means the whole day, Friday included.
   */
  function freeConditionEditDays(state, cond) {
    var ppd = configOf(state).periodsPerDay;
    var days = arr(cond && cond.days).length ? arr(cond.days)
      : CONFIG.DAYS.map(function (_, i) { return i; });
    var periods = arr(cond && cond.periods).map(Number);
    var out = {};
    days.forEach(function (day) {
      var max = ppd[day] || 0;
      var all = [];
      for (var p = 1; p <= max; p++) all.push(p);
      var chosen = periods.length
        ? periods.filter(function (x) { return all.indexOf(x) >= 0; })
        : all;
      if (chosen.length) out[day] = chosen.slice().sort(function (a, b) { return a - b; });
    });
    return out;
  }
  // True only when chosen covers every real period of the day (a mere
  // length match, e.g. [1,2,3,5] on 4-period Friday, is NOT full-day).
  function freeDayIsFull(state, day, chosen) {
    var max = configOf(state).periodsPerDay[day] || 0;
    if (!max || !arr(chosen).length) return false;
    for (var p = 1; p <= max; p++)
      if (chosen.indexOf(p) < 0) return false;
    return true;
  }
  function freeLegend(state) {
    var seen = {}, out = [];
    arr(state && state.freeConditions).forEach(function (c) {
      var info = freeReasonInfo(c);
      if (info.visible && !seen[info.label]) { seen[info.label] = 1; out.push(info); }
    });
    return out;
  }

  // ---------- required lessons & loads ----------
  /*
   * requiredLessons(state) -> array of {classId,subject,teacherId,count,vacancy?}
   * Unassigned class/subject combos are included with teacherId:null,
   * unassigned:true and a reason, and also listed on result.unassigned.
   * A teacher teaches ONLY the sections manually assigned to him
   * (t.classes, from the portal / administration agreement): a teacher
   * with no sections teaches nothing, and the program never balances
   * or reassigns sections between teachers (Mahmoud, 2026-12-22).
   * When several teachers are manually assigned the same class+subject
   * the count is split between them (lowest current load first), never
   * exceeding a teacher's effective max; any overflow becomes
   * unassigned with a max-load reason.
   */
  function lessonAssignmentsOf(state) {
    var raw = (state && state.lessonAssignments) || {};
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  }
  function lessonAssignmentKey(classId, subject) {
    return String(classId) + '|' + String(subject);
  }
  function requiredLessons(state, opts) {
    var classes = arr(state && state.classes).map(String);
    var teachers = teachersOf(state);
    var third = thirdLanguageOf(state);
    // Precompute per-teacher lookup data once instead of resolving subjects
    // and rebuilding config for every class/subject/teacher combination.
    var meta = teachers.map(function (t) {
      var subs = {};
      arr(t.subjects).forEach(function (x) { subs[resolveSubject(x, third)] = 1; });
      var cls = arr(t.classes).map(String), clsSet = {};
      cls.forEach(function (c) { clsSet[c] = 1; clsSet[classCodeOf(c)] = 1; });
      return { t: t, subs: subs, cls: cls, clsSet: clsSet,
        group: isGroupTeacher(t), max: effectiveMax(state, t) };
    });
    var metaById = {};
    meta.forEach(function (m) { metaById[String(m.t.id)] = m; });
    var explicit = lessonAssignmentsOf(state);
    var homeCons = homeroomMandatoryOf(state);
    if (homeCons && !homeroomSlotValid(state, homeCons)) homeCons = null;
    var combos = [];
    classes.forEach(function (classId) {
      var plan = planForClass(state, classId);
      Object.keys(plan).forEach(function (subject) {
        var count = Math.max(0, Math.floor(num(plan[subject])));
        if (!count) return;
        if (SUPPORT_SUBJECTS.indexOf(subject) >= 0) return; // group lessons: manual only, outside the 36
        var matching = meta.filter(function (m) {
          return !m.group && m.subs[subject] && m.clsSet[classId];
        }).map(function (m) { return m.t; });
        // Homeroom slot: one lesson of the homeroom teacher's first
        // subject for his own section is his, inside that subject's
        // quota (manual sections otherwise untouched).
        var homeTeacher = homeCons
          ? homeroomTeacherForClass(state, classId) : null;
        var homeReserve = homeTeacher && !isGroupTeacher(homeTeacher) &&
          homeroomSubjectOf(homeTeacher) === canonicalSubject(subject)
          ? homeTeacher : null;
        combos.push({ classId: classId, subject: subject, count: count,
          matching: matching, homeroomTeacher: homeReserve });
      });
    });
    // Most constrained combos first so max-load caps are respected sensibly.
    combos.sort(function (a, b) {
      return a.matching.length - b.matching.length ||
        String(a.classId).localeCompare(String(b.classId)) ||
        String(a.subject).localeCompare(String(b.subject));
    });
    var load = {}; teachers.forEach(function (t) { load[t.id] = 0; });
    function seededTie(t, combo) { return String(t.id); }
    var entries = [], entryKey = {};
    function addEntry(classId, subject, teacherId, count, extra) {
      if (count <= 0) return null;
      var k = key3(classId, subject, teacherId) + '|' + (extra && extra.vacancy ? 'v' : 'b');
      if (entryKey[k]) { entryKey[k].count += count; return entryKey[k]; }
      var e = { classId: classId, subject: subject, teacherId: teacherId, count: count };
      if (extra) Object.keys(extra).forEach(function (f) { e[f] = extra[f]; });
      entryKey[k] = e; entries.push(e); return e;
    }
    var unassigned = [];
    function addUnassigned(classId, subject, count, reason) {
      if (count <= 0) return;
      var e = addEntry(classId, subject, null, count, { unassigned: true, reason: reason });
      if (unassigned.indexOf(e) < 0) unassigned.push(e);
    }
    combos.forEach(function (combo) {
      var left = combo.count;
      // Explicit per-section assignments (drag-and-drop redistribution)
      // are honoured first, exactly as pinned, even above a cap that was
      // lowered later — the overload must stay visible, not silently move.
      var pinned = explicit[lessonAssignmentKey(combo.classId, combo.subject)];
      var pinnedZero = {};
      if (pinned && typeof pinned === 'object') {
        Object.keys(pinned).forEach(function (tid) {
          if (Math.floor(num(pinned[tid])) <= 0) pinnedZero[String(tid)] = 1;
        });
        Object.keys(pinned).sort().forEach(function (tid) {
          var m = metaById[String(tid)];
          var want = Math.max(0, Math.floor(num(pinned[tid])));
          if (!m || m.group || !want || left <= 0) return;
          var take = Math.min(want, left);
          addEntry(combo.classId, combo.subject, m.t.id, take);
          load[m.t.id] += take; left -= take;
        });
        if (left <= 0) return;
      }
      // Reserve the homeroom lesson for the homeroom teacher (unless an
      // explicit pin already gave him one, or pinned him to zero).
      if (combo.homeroomTeacher && left > 0 &&
          !pinnedZero[String(combo.homeroomTeacher.id)] &&
          !entries.some(function (e) {
            return e.classId === combo.classId && e.subject === combo.subject &&
              String(e.teacherId) === String(combo.homeroomTeacher.id);
          })) {
        addEntry(combo.classId, combo.subject, combo.homeroomTeacher.id, 1);
        load[combo.homeroomTeacher.id]++;
        left--;
        if (left <= 0) return;
      }
      if (!combo.matching.length) {
        addUnassigned(combo.classId, combo.subject, left,
          'لا يوجد معلم مسند لهذه المادة في هذه الشعبة');
        return;
      }
      while (left > 0) {
        var best = null;
        combo.matching.forEach(function (t) {
          if (pinnedZero[String(t.id)]) return; // explicitly moved away: never refill
          // Completion first (Mahmoud 2026-12-26): cap never clips
          // a manual-section lesson; over-cap is named, not missing.
          if (!best || load[t.id] < load[best.id] ||
              (load[t.id] === load[best.id] &&
               seededTie(t, combo) < seededTie(best, combo))) best = t;
        });
        if (!best) break;
        addEntry(combo.classId, combo.subject, best.id, 1);
        load[best.id]++; left--;
      }
      if (left > 0)
        addUnassigned(combo.classId, combo.subject, left, 'لا معلم متاح لهذه الشعبة');
    });

    // Vacancy (سد الشاغر): allocations absorb unassigned lessons of the
    // vacancy subject first; remainder is extra lessons on the teacher's classes.
    var v = clone((state && state.vacancy) || {});
    if (v.subject) v.subject = resolveSubject(v.subject, thirdLanguageOf(state));
    var allocations = v.allocations || {};
    var allocIds = Object.keys(allocations).filter(function (id) { return num(allocations[id]) > 0; });
    if (v.subject && allocIds.length) {
      allocIds.sort();
      allocIds.forEach(function (tid) {
        var teacher = teacherById(state, tid);
        var want = Math.floor(num(allocations[tid]));
        var teacherClasses = teacher && arr(teacher.classes).length
          ? arr(teacher.classes).map(String)
          : arr(v.classes).length ? arr(v.classes).map(String) : classes.slice();
        // 1) absorb unassigned pool, preferring the teacher's own classes
        var pool = unassigned.filter(function (e) { return e.subject === v.subject && e.count > 0; })
          .sort(function (a, b) {
            var pa = teacherClasses.indexOf(String(a.classId)) >= 0 ? 0 : 1;
            var pb = teacherClasses.indexOf(String(b.classId)) >= 0 ? 0 : 1;
            return pa - pb || String(a.classId).localeCompare(String(b.classId));
          });
        for (var i = 0; i < pool.length && want > 0; i++) {
          var take = Math.min(want, pool[i].count);
          pool[i].count -= take; want -= take;
          addEntry(pool[i].classId, v.subject, tid, take, { vacancy: true });
          if (teacher) load[tid] = (load[tid] || 0) + take;
        }
        // 2) remainder: extra vacancy lessons spread over the teacher's classes
        var idx = 0;
        while (want > 0 && teacherClasses.length) {
          addEntry(teacherClasses[idx % teacherClasses.length], v.subject, tid, 1, { vacancy: true });
          if (teacher) load[tid] = (load[tid] || 0) + 1;
          want--; idx++;
        }
        if (want > 0)
          addUnassigned(teacherClasses[0] || '', v.subject, want, 'لا توجد شعب لإسناد حصص سد الشاغر إليها');
      });
      // drop emptied unassigned entries
      entries = entries.filter(function (e) { return e.count > 0; });
      unassigned = unassigned.filter(function (e) { return e.count > 0; });
    }
    entries.sort(function (a, b) {
      return String(a.classId).localeCompare(String(b.classId)) ||
        String(a.subject).localeCompare(String(b.subject)) ||
        String(a.teacherId).localeCompare(String(b.teacherId));
    });
    entries.unassigned = unassigned;
    return entries;
  }

  function formalCells(state) {
    var out = [];
    teachersOf(state).forEach(function (t) {
      arr(t.formalLessons).forEach(function (f) {
        out.push({
          day: f.day, period: f.period, classId: f.classId,
          subject: canonicalSubject(f.label || t.role || 'حصة مجموعة'), label: f.label || t.role || 'حصة مجموعة',
          teacherId: t.id, formal: true
        });
      });
    });
    return out;
  }

  /*
   * teacherLoads(state) -> {teacherId:{base,vacancy,formal,total,max}}
   * base/vacancy come from the timetable cells when a timetable exists
   * (so manual edits are reflected; vacancy cells are flagged vacancy:true),
   * otherwise from requiredLessons. Formal lessons are reported separately
   * and never counted in total.
   */
  function teacherLoads(state) {
    // Pure read: heal legacy cover records on a clone so the
    // «(N سد شاغر)» counter agrees with the chips dialog even when
    // the live state was never migrated (overloadedTeacherLessons
    // no longer mutates live state to achieve this).
    state = migrateRedistributedLessons(clone(state || {}));
    var cells = cellsOf(state);
    var alloc = ((state && state.vacancy) || {}).allocations || {};
    var out = {};
    teachersOf(state).forEach(function (t) {
      out[t.id] = { base: 0, vacancy: 0, formal: arr(t.formalLessons).length,
        total: 0, max: effectiveMax(state, t), _vacCells: 0,
        deficit: 0, redistributedIn: 0, redistributedOut: 0 };
    });
    var netMoves = netRedistributedMoves(state);
    netMoves.forEach(function (r) {
      if (out[r.fromTeacherId]) out[r.fromTeacherId].redistributedOut += r.count;
    });
    Object.keys(out).forEach(function (id) {
      out[id].redistributedIn = redistributedChipsForTeacher(state, id).length;
    });
    // An approved plan distribution awaiting regeneration: the old
    // cells still name the old teachers, so loads read the pinned
    // distribution (requiredLessons) until generation catches up.
    var useCells = cells.length && !(state && state.planDistributionPending) &&
      !(state && state.vacancyCoverResetPending);
    // Deficit is an ASSIGNMENT fact (manual sections + plan), never a
    // generation outcome: a failed/incomplete generation must not
    // suddenly turn a complete teacher step incomplete or invent
    // «عجز غير مغطى» beside a teacher whose manual assignment is full.
    var assignmentReq = requiredLessons(state);
    var assignmentTotals = {};
    assignmentReq.forEach(function (e) {
      if (e.teacherId != null)
        assignmentTotals[e.teacherId] =
          (assignmentTotals[e.teacherId] || 0) + e.count;
    });
    Object.keys(out).forEach(function (id) {
      out[id].requiredTotal = assignmentTotals[id] || 0;
      out[id].assignmentTotal = out[id].requiredTotal;
    });
    if (useCells) {
      // A generated timetable exists: loads come from its cells in one
      // pass. requiredLessons() is not needed and must not be recomputed.
      cells.forEach(function (c) {
        var o = out[c.teacherId];
        if (!o || c.formal) return;
        if (c.vacancy) o._vacCells++; else o.base++;
      });
      Object.keys(out).forEach(function (id) {
        out[id].vacancy = out[id]._vacCells > 0
          ? out[id]._vacCells : Math.floor(num(alloc[id]));
      });
      // Accepted vacancy moves whose generated cell could not move yet
      // (no free slot for the taker) still count in loads immediately:
      // the distribution is pinned and regeneration will place them.
      netMoves.forEach(function (r) {
        var unreflected = r.count - r.cellMovedCount;
        if (unreflected <= 0) return;
        if (out[r.fromTeacherId]) out[r.fromTeacherId].base -= unreflected;
        if (out[r.toTeacherId]) out[r.toTeacherId].base += unreflected;
      });
    } else {
    var req = assignmentReq;
      req.forEach(function (e) {
        var o = out[e.teacherId];
        if (!o) return;
        if (e.vacancy) o.vacancy += e.count; else o.base += e.count;
      });
      Object.keys(out).forEach(function (id) {
        if (!out[id].vacancy) out[id].vacancy = Math.floor(num(alloc[id]));
      });
    }
    Object.keys(out).forEach(function (id) {
      out[id].total = out[id].base + out[id].vacancy;
      delete out[id]._vacCells;
    });
    // «عجز غير مغطى»: lessons no teacher could take (unassigned before
    // generation, unplaced after it), attributed to the matching teacher
    // of that class+subject — the owner of the vacancy — so the teachers
    // table can show «(5 عجز غير مغطى)» beside his load and it shrinks
    // as lessons are redistributed to eligible teachers.
    var shortfall = assignmentReq.unassigned || [];
    // Generated-but-unplaced lessons are reported separately; they do
    // not change the teacher's assignment deficit/status.
    var generatedShortfall = useCells
      ? arr(state && state.timetable && state.timetable.unplaced) : [];
    generatedShortfall.forEach(function (e) {
      var n = Math.max(0, Math.floor(num(e && e.count, 1)));
      if (!e || !n) return;
      var targetId = e.teacherId && out[e.teacherId] ? e.teacherId : null;
      if (!targetId && e.subject) {
        var subject0 = resolveSubject(e.subject, thirdLanguageOf(state));
        var candidates0 = teachersOf(state).filter(function (t) {
          return !isGroupTeacher(t) &&
            arr(t.subjects).some(function (x) {
              return resolveSubject(x, thirdLanguageOf(state)) === subject0;
            }) &&
            teacherHasClass(t, e.classId);
        }).sort(function (a, b) {
          return ((out[b.id].requiredTotal || 0) - out[b.id].max) -
            ((out[a.id].requiredTotal || 0) - out[a.id].max) ||
            String(a.id).localeCompare(String(b.id));
        });
        if (candidates0.length) targetId = candidates0[0].id;
      }
      if (targetId)
        out[targetId].unplacedDeficit =
          (out[targetId].unplacedDeficit || 0) + n;
    });
    var third = thirdLanguageOf(state);
    shortfall.forEach(function (e) {
      var n = Math.max(0, Math.floor(num(e && e.count, 1)));
      if (!n || !e.subject) return;
      if (e.teacherId && out[e.teacherId]) {
        out[e.teacherId].deficit += n;
        (out[e.teacherId].deficitDetails =
          out[e.teacherId].deficitDetails || []).push({
            classId: e.classId, subject: e.subject, count: n,
            reason: e.reason || 'حصص بلا إسناد' });
        return;
      }
      var subject = resolveSubject(e.subject, third);
      var candidates = teachersOf(state).filter(function (t) {
        return !isGroupTeacher(t) &&
          arr(t.subjects).some(function (x) { return resolveSubject(x, third) === subject; }) &&
          teacherHasClass(t, e.classId);
      });
      if (!candidates.length) return;
      candidates.sort(function (a, b) {
        var ea = ((out[a.id].requiredTotal || 0) - out[a.id].max),
          eb = ((out[b.id].requiredTotal || 0) - out[b.id].max);
        return eb - ea || String(a.id).localeCompare(String(b.id));
      });
      out[candidates[0].id].deficit += n;
      (out[candidates[0].id].deficitDetails =
        out[candidates[0].id].deficitDetails || []).push({
          classId: e.classId, subject: subject, count: n,
          reason: e.reason || 'لا يوجد معلم مسند لهذه المادة في هذه الشعبة' });
    });
    return out;
  }

  /* ---------- vacancy redistribution by drag & drop ----------
   * An overloaded teacher's lessons are shown as one chip per lesson
   * occurrence (5/1 twice = two chips). Dragging one chip onto a teacher
   * who is «مؤهل لسد الشاغر» moves exactly that one lesson: the whole
   * class+subject distribution is pinned in state.lessonAssignments so
   * regeneration keeps it, and one generated cell is reassigned too when
   * a timetable exists, so loads update immediately. */
  function overloadedTeacherLessons(state, teacherId) {
    // Pure read (cached by the app): heal legacy cover records on a
    // clone, never mutate the live state from a read.
    state = migrateRedistributedLessons(clone(state || {}));
    var loads = teacherLoads(state);
    var load = loads[teacherId] || { base: 0, vacancy: 0, formal: 0, total: 0, max: 0 };
    var chips = [];
    var cells = cellsOf(state);
    // Same source as teacherLoads: while an approved distribution (or
    // a vacancy-cover reset) awaits regeneration, the old cells still
    // name the old teachers — reading chips from them lost lessons
    // (محمود أمين: load 23 from the pins, only 20 chips from stale
    // cells). Chips then come from the pinned required lessons.
    var useCells = cells.length && !state.planDistributionPending &&
      !state.vacancyCoverResetPending;
    if (useCells) {
      cells.forEach(function (c) {
        if (String(c.teacherId) !== String(teacherId) || c.formal || c.vacancy) return;
        chips.push({ classId: String(c.classId), subject: c.subject });
      });
    } else {
      requiredLessons(state).forEach(function (e) {
        if (String(e.teacherId) !== String(teacherId) || e.vacancy) return;
        for (var i = 0; i < e.count; i++)
          chips.push({ classId: String(e.classId), subject: e.subject });
      });
    }
    if (useCells) {
      // Moves accepted without a movable generated cell: the chip leaves
      // the source teacher here even though the old cell still shows him
      // until regeneration.
      netRedistributedMoves(state).forEach(function (m) {
        if (String(m.fromTeacherId) !== String(teacherId)) return;
        var remove = m.count - m.cellMovedCount;
        for (var i = chips.length - 1; i >= 0 && remove > 0; i--) {
          if (chips[i].classId === m.classId && chips[i].subject === m.subject) {
            chips.splice(i, 1); remove--;
          }
        }
      });
    }
    // Mark (or add) the lessons this teacher took as vacancy cover, so
    // the dialog shows how many he took and which of them are سد شاغر.
    redistributedChipsForTeacher(state, teacherId).forEach(function (cover) {
      var found = null;
      if (cover.fromSubject && cover.fromSubject !== cover.subject) {
        // Legacy generated cell still carries the original subject
        // (اجتماعية 5/2 at البشير): mark that very chip, keep its
        // displayed subject, and carry the held subject for ↩️/drag.
        chips.forEach(function (chip) {
          if (!found && !chip.vacancyCover && chip.classId === cover.classId &&
              chip.subject === cover.fromSubject) found = chip;
        });
        if (found) {
          found.displaySubject = found.subject;
          found.subject = cover.subject;
        }
      }
      if (!found) chips.forEach(function (chip) {
        if (!found && !chip.vacancyCover && chip.classId === cover.classId &&
            chip.subject === cover.subject) found = chip;
      });
      if (found) {
        found.vacancyCover = true;
        found.fromSubject = cover.fromSubject;
        found.fromTeacherId = cover.fromTeacherId;
        found.originalTeacherId = cover.originalTeacherId;
        found.originalSubject = cover.originalSubject;
      } else chips.push(cover);
    });
    chips.sort(function (a, b) {
      return String(a.classId).localeCompare(String(b.classId), undefined, { numeric: true }) ||
        String(a.subject).localeCompare(String(b.subject));
    });
    return { teacherId: teacherId, load: load, overloaded: load.total > load.max,
      excess: Math.max(0, load.total - load.max), chips: chips };
  }
  function vacancyRedistributionTargets(state, fromTeacherId, subject) {
    var third = thirdLanguageOf(state);
    var wanted = subject ? resolveSubject(subject, third) : null;
    var loads = teacherLoads(state);
    // سد الشاغر is a temporary cover: the taker need not teach the lesson's
    // subject (اجتماعيات -> دراما is accepted). Same-subject teachers are
    // merely listed first. Guards stay: eligible only, never a group
    // teacher, never above his max load.
    return teachersOf(state).filter(function (t) {
      return String(t.id) !== String(fromTeacherId) && t.vacancyEligible === true;
    }).map(function (t) {
      var load = loads[t.id] || { total: 0, max: effectiveMax(state, t) };
      var reason = '';
      if (isGroupTeacher(t)) reason = 'معلم مجموعة: حصصه يدوية مستقلة';
      else if (load.total + 1 > load.max)
        reason = 'سيتجاوز أعلى نصابه (' + load.total + '/' + load.max + ')';
      return { teacherId: t.id, name: t.name, subjects: arr(t.subjects).slice(),
        sameSubject: !wanted || arr(t.subjects).some(function (x) {
          return resolveSubject(x, third) === wanted;
        }),
        total: load.total, max: load.max, ok: !reason, reason: reason,
        _rank: teacherDisplayRank(t) };
    }).sort(function (a, b) {
      // Stable places (Mahmoud): eligible teachers never swap places
      // when a lesson moves — music stays first, drama second, as first
      // shown. Order is by subject display rank, then name/id only;
      // never by load, eligibility-to-take, or same-subject, all of
      // which change during redistribution and shuffled the rows.
      return a._rank - b._rank ||
        String(a.name).localeCompare(String(b.name)) ||
        String(a.teacherId).localeCompare(String(b.teacherId));
    }).map(function (x) { delete x._rank; return x; });
  }
  function redistributeLesson(state, move) {
    move = move || {};
    // A cover move whose cell actually moves needs no regeneration:
    // if the timetable was fresh before the move, refresh the stored
    // fingerprint after it so the bookkeeping (pins/records) does
    // not false-stale the grid. An already-stale timetable is never
    // blessed by a move.
    var ttBefore = (state && state.timetable) || {};
    var wasFresh = !!(ttBefore.generationFingerprint &&
      String(ttBefore.generationFingerprint).indexOf('gf2') === 0 &&
      cellsOf(state).length &&
      ttBefore.generationFingerprint === generationFingerprint(state));
    var from = teacherById(state, move.fromTeacherId);
    var to = teacherById(state, move.toTeacherId);
    var classId = String(move.classId || '');
    var subject = resolveSubject(move.subject || '', thirdLanguageOf(state));
    function fail(msg) { return { ok: false, errors: [msg] }; }
    if (!from) return fail('المعلم المصدر غير معروف.');
    if (!to) return fail('المعلم الهدف غير معروف.');
    if (String(from.id) === String(to.id)) return fail('لا يمكن نقل الحصة إلى المعلم نفسه.');
    // Dragging a cover lesson straight back to its original owner
    // through an intermediary (A -> B -> C, drag C -> A) is an undo:
    // unwind the chain hop by hop instead of recording a 3-cycle.
    var originBack = redistributedOrigin(state, from.id, classId, subject);
    if (originBack && originBack.chain.length > 1 &&
        String(originBack.originalTeacherId) === String(to.id) &&
        typeof returnRedistributedLesson === 'function') {
      var back = returnRedistributedLesson(state, {
        fromTeacherId: from.id, classId: classId, subject: subject });
      if (back.ok) back.isReturn = true;
      return back;
    }
    // The lesson becomes the taker's subject (اجتماعيات taken by a دراما
    // teacher is a دراما lesson for that section), unless he teaches the
    // lesson's own subject, in which case it stays that subject.
    var third = thirdLanguageOf(state);
    var toSubs = arr(to.subjects).map(function (x) { return resolveSubject(x, third); });
    var toSubject = move.toSubject ? resolveSubject(move.toSubject, third)
      : (toSubs.indexOf(subject) >= 0 || !toSubs.length ? subject : toSubs[0]);
    // Dragging a cover lesson back to its original teacher is an undo,
    // not a new vacancy assignment: eligibility/max guards do not apply.
    var isReturn = netRedistributedMoves(state).some(function (m) {
      return String(m.fromTeacherId) === String(to.id) &&
        String(m.toTeacherId) === String(from.id) &&
        m.classId === classId && m.subject === toSubject &&
        m.toSubject === subject && m.count > 0;
    });
    if (!isReturn && to.vacancyEligible !== true)
      return fail(to.name + ' غير مؤهل لسد الشاغر؛ فعّل «مؤهل لسد الشاغر» له أولاً.');
    if (isGroupTeacher(to))
      return fail(to.name + ' معلم مجموعة وحصصه يدوية مستقلة، لا تُسند إليه حصص صف.');
    // No subject-match check: vacancy cover is temporary and may cross
    // subjects (e.g. a اجتماعيات lesson taken by a دراما teacher).
    var loads = teacherLoads(state);
    var toLoad = loads[to.id] || { total: 0, max: effectiveMax(state, to) };
    if (!isReturn && toLoad.total + 1 > toLoad.max)
      return fail('النقل سيجعل نصاب ' + to.name + ' ' + (toLoad.total + 1) +
        ' متجاوزاً أعلى نصابه ' + toLoad.max + '.');
    // Current distributions of this class+subject (and of the taker's
    // subject when it differs), to pin them whole for regeneration.
    var dist = {}, targetDist = {}, fromCount = 0;
    requiredLessons(state).forEach(function (e) {
      if (e.vacancy || String(e.classId) !== classId || !e.teacherId) return;
      if (e.subject === subject) {
        dist[e.teacherId] = (dist[e.teacherId] || 0) + e.count;
        if (String(e.teacherId) === String(from.id)) fromCount += e.count;
      }
      if (toSubject !== subject && e.subject === toSubject)
        targetDist[e.teacherId] = (targetDist[e.teacherId] || 0) + e.count;
    });
    if (!fromCount)
      return fail(from.name + ' لا يدرّس ' + subject + ' لشعبة ' + classLabel(classId) + '.');
    // Setup phase: generation is the last step, so a move is accepted
    // whenever the taker is eligible and within his max — never refused
    // for lack of a free slot in the current generated timetable. If a
    // generated cell can move into a free slot it does; otherwise the
    // pinned distribution carries the move and regeneration places it.
    var cells = cellsOf(state), cellToMove = null;
    if (cells.length) {
      var busy = {};
      cells.forEach(function (c) {
        if (String(c.teacherId) === String(to.id) && !c.formal)
          busy[c.day + ':' + c.period] = 1;
      });
      // A return prefers the legacy cell still carrying the original
      // subject (اجتماعية at البشير), so the evidence itself moves
      // back and load migration never resurrects the returned move.
      var cellSubjects = isReturn && toSubject !== subject
        ? [toSubject, subject] : [subject];
      for (var si2 = 0; si2 < cellSubjects.length && !cellToMove; si2++)
      for (var i = 0; i < cells.length; i++) {
        var c = cells[i];
        if (String(c.teacherId) !== String(from.id) || c.formal || c.vacancy) continue;
        if (String(c.classId) !== classId || resolveSubject(c.subject, third) !== cellSubjects[si2]) continue;
        if (busy[c.day + ':' + c.period]) continue;
        if (isFreeBlocked(state, to, toSubject, c.day, c.period)) continue;
        cellToMove = c; break;
      }
    }
    dist[from.id] -= 1;
    if (dist[from.id] < 0) dist[from.id] = 0; // explicit zero: never refill
    state.lessonAssignments = lessonAssignmentsOf(state);
    // This pin is now a vacancy-cover pin, not a plan-distribution pin:
    // a later plan distribution must preserve it, never rewrite it.
    if (Array.isArray(state.planDistributionPinKeys)) {
      var vacKeys = [lessonAssignmentKey(classId, subject),
        lessonAssignmentKey(classId, toSubject)];
      state.planDistributionPinKeys = state.planDistributionPinKeys
        .filter(function (k) { return vacKeys.indexOf(k) < 0; });
    }
    if (toSubject === subject) {
      dist[to.id] = (dist[to.id] || 0) + 1;
      state.lessonAssignments[lessonAssignmentKey(classId, subject)] = dist;
    } else {
      state.lessonAssignments[lessonAssignmentKey(classId, subject)] = dist;
      targetDist[to.id] = (targetDist[to.id] || 0) + 1;
      state.lessonAssignments[lessonAssignmentKey(classId, toSubject)] = targetDist;
    }
    if (cellToMove) { cellToMove.teacherId = to.id; cellToMove.subject = toSubject; }
    // Track who took vacancy lessons from whom, so the teachers table can
    // show «(N سد شاغر)» for the taker consistently after every move.
    state.redistributedLessons = arr(state.redistributedLessons);
    var rec = null;
    state.redistributedLessons.forEach(function (r) {
      if (String(r.fromTeacherId) === String(from.id) &&
          String(r.toTeacherId) === String(to.id) &&
          String(r.classId) === classId && r.subject === subject &&
          resolveSubject(r.toSubject || subject, third) === toSubject) rec = r;
    });
    if (rec) {
      rec.toSubject = toSubject;
      if (rec.cellMovedCount == null)
        rec.cellMovedCount = Math.max(0, Math.floor(num(rec.count)));
      rec.count = Math.max(0, Math.floor(num(rec.count))) + 1;
      rec.cellMovedCount += cellToMove ? 1 : 0;
    } else state.redistributedLessons.push({ fromTeacherId: from.id,
      toTeacherId: to.id, classId: classId, subject: subject,
      toSubject: toSubject, count: 1, cellMovedCount: cellToMove ? 1 : 0 });
    var needsRegeneration = cells.length > 0 && !cellToMove;
    if (wasFresh && !needsRegeneration && state.timetable)
      state.timetable.generationFingerprint =
        generationFingerprint(state);
    return { ok: true, errors: [], classId: classId, subject: subject,
      toSubject: toSubject, fromTeacherId: from.id, toTeacherId: to.id,
      movedCell: !!cellToMove,
      needsRegeneration: needsRegeneration };
  }

  /*
   * returnRedistributedLesson(state, {fromTeacherId, classId, subject})
   * «إعادة لمعلمها الأساسي»: one cover lesson held by fromTeacherId goes
   * straight back to its original owner, even through an intermediary
   * (A -> B -> C returns C -> A), and even if the owner is not eligible
   * for vacancy cover or is over his max — it is an undo, not a new
   * assignment. Implemented as reverse hops so pins, plan overlay and
   * generated cells unwind exactly.
   */
  function returnRedistributedLesson(state, move) {
    migrateRedistributedLessons(state);
    move = move || {};
    var holder = teacherById(state, move.fromTeacherId);
    var classId = String(move.classId || '');
    var subject = resolveSubject(move.subject || '', thirdLanguageOf(state));
    if (!holder) return { ok: false, errors: ['المعلم الحائز غير معروف.'] };
    var origin = redistributedOrigin(state, holder.id, classId, subject);
    if (!origin)
      return { ok: false, errors: [holder.name + ' لا يحمل حصة سد شاغر ' +
        subject + ' لشعبة ' + classLabel(classId) + '.'] };
    var hops = [];
    for (var i = 0; i < origin.chain.length; i++) {
      var m = origin.chain[i];
      var r = redistributeLesson(state, {
        fromTeacherId: m.toTeacherId, toTeacherId: m.fromTeacherId,
        classId: classId, subject: m.toSubject, toSubject: m.subject
      });
      if (!r.ok) return { ok: false, errors: r.errors, hops: hops };
      hops.push(r);
    }
    return { ok: true, errors: [], hops: hops,
      fromTeacherId: holder.id, toTeacherId: origin.originalTeacherId,
      classId: classId, subject: subject,
      originalSubject: origin.originalSubject,
      needsRegeneration: hops.some(function (h) { return h.needsRegeneration; }) };
  }
  /*
   * returnAllRedistributedLessons(state, teacherId)
   * «إعادة الكل لمعلميهم الأساسيين»: every cover lesson this teacher
   * took goes back to its own original owner in one action.
   */
  function returnAllRedistributedLessons(state, teacherId) {
    var chips = redistributedChipsForTeacher(state, teacherId);
    var returned = 0, errors = [], needsRegeneration = false;
    chips.forEach(function (chip) {
      var r = returnRedistributedLesson(state, {
        fromTeacherId: teacherId, classId: chip.classId, subject: chip.subject
      });
      if (r.ok) { returned++; if (r.needsRegeneration) needsRegeneration = true; }
      else errors = errors.concat(r.errors || []);
    });
    return { ok: errors.length === 0, returned: returned,
      total: chips.length, errors: errors,
      needsRegeneration: needsRegeneration };
  }


  /*
   * planDistribution(state) -> proposal, no mutation.
   * The MANUAL distribution exactly as assigned: each section's lessons
   * of a subject go to the teacher(s) manually assigned that section
   * (t.classes from the portal / administration agreement). The
   * program never balances, moves or invents sections (Mahmoud,
   * 2026-12-22: «تحديد الشعب لكل معلم يدوي بالاتفاق مع الإدارة»).
   * A section+subject with no manually assigned teacher is reported
   * in unassigned, never given to someone else. Teachers over their
   * max on their manual sections are reported in overMax. Group
   * teachers are excluded (manual lessons outside the 36).
   */
  function planDistribution(state) {
    // Heal legacy cover records on a clone first: demand must reflect
    // lessons already moved as سد شاغر, or the counts disagree with
    // the teachers table.
    state = migrateRedistributedLessons(clone(state || {}));
    var classes = arr(state && state.classes).map(String).slice().sort();
    var third = thirdLanguageOf(state);
    var teachers = teachersOf(state).filter(function (t) { return !isGroupTeacher(t); });
    var load = {}, assignments = [], unassigned = [];
    teachers.forEach(function (t) { load[t.id] = 0; });
    classes.forEach(function (classId) {
      var plan = planForClass(state, classId);
      Object.keys(plan).forEach(function (subject) {
        var count = Math.max(0, Math.floor(num(plan[subject])));
        if (!count || SUPPORT_SUBJECTS.indexOf(subject) >= 0) return;
        var pool = teachers.filter(function (t) {
          return arr(t.subjects).some(function (x) {
              return resolveSubject(x, third) === subject;
            }) && teacherHasClass(t, classId);
        });
        var homeTeacher = (homeroomMandatoryOf(state) &&
            homeroomSlotValid(state, homeroomMandatoryOf(state)))
          ? homeroomTeacherForClass(state, classId) : null;
        if (homeTeacher && !isGroupTeacher(homeTeacher) &&
            homeroomSubjectOf(homeTeacher) === canonicalSubject(subject) &&
            load[homeTeacher.id] < effectiveMax(state, homeTeacher) &&
            count > 0) {
          assignments.push({ classId: classId, subject: subject,
            teacherId: homeTeacher.id, count: 1 });
          load[homeTeacher.id]++;
          count--;
          if (!count) return;
        }
        if (!pool.length) {
          unassigned.push({ classId: classId, subject: subject, count: count });
          return;
        }
        // Normally one manually assigned teacher takes the whole
        // section; a manual overlap splits between those teachers only.
        var left = count;
        while (left > 0) {
          var best = pool[0];
          pool.forEach(function (t) {
            if (load[t.id] < load[best.id] ||
                (load[t.id] === load[best.id] && String(t.id) < String(best.id)))
              best = t;
          });
          var mine = assignments.filter(function (a) {
            return a.classId === classId && a.subject === subject &&
              String(a.teacherId) === String(best.id);
          })[0];
          if (!mine) {
            mine = { classId: classId, subject: subject,
              teacherId: best.id, count: 0 };
            assignments.push(mine);
          }
          mine.count++; load[best.id]++; left--;
        }
      });
    });
    var overMax = teachers.filter(function (t) {
      return load[t.id] > effectiveMax(state, t);
    }).map(function (t) {
      return { teacherId: t.id, name: t.name, total: load[t.id],
        max: effectiveMax(state, t) };
    }).sort(function (a, b) { return (b.total - b.max) - (a.total - a.max); });
    var classesByTeacher = {};
    teachers.forEach(function (t) {
      classesByTeacher[t.id] = arr(t.classes).map(String).slice().sort();
    });
    return { assignments: assignments, classesByTeacher: classesByTeacher,
      loads: load, overMax: overMax, unassigned: unassigned };
  }
  /*
   * applyPlanDistribution(state, proposal) -> proposal applied.
   * Pins the MANUAL distribution (each class+subject to its manually
   * assigned teacher) so loads/generation honour it exactly, including
   * above a max. It NEVER changes any teacher's sections: t.classes
   * is the administration's manual assignment, read-only here. Pins
   * are a snapshot of that assignment — a manual section edit or a
   * portal re-import clears them (see timetable.html / timetable-app.js).
   * Existing pins of combos the distribution does not touch — and every
   * redistributedLessons record (سد الشاغر) — are preserved exactly.
   */
  function applyPlanDistribution(state, proposal) {
    migrateRedistributedLessons(state);
    var p = proposal || planDistribution(state);
    var third = thirdLanguageOf(state);
    var distributedSubjects = {};
    p.assignments.forEach(function (a) { distributedSubjects[a.subject] = 1; });
    // Sections are manual and binding: never rewritten here.
    state.lessonAssignments = lessonAssignmentsOf(state);
    // Pins this distribution itself created may be rewritten by pressing
    // the button again; any other pin (a vacancy-cover move) is preserved.
    var ownPins = {};
    arr(state.planDistributionPinKeys).forEach(function (k) { ownPins[k] = 1; });
    var grouped = {};
    p.assignments.forEach(function (a) {
      var key = lessonAssignmentKey(a.classId, a.subject);
      (grouped[key] = grouped[key] || []).push(a);
    });
    Object.keys(grouped).forEach(function (key) {
      if (state.lessonAssignments[key] && !ownPins[key]) return; // vacancy pin
      ownPins[key] = 1;
      var dist = {};
      teachersOf(state).forEach(function (t) {
        if (isGroupTeacher(t)) return;
        if (arr(t.subjects).some(function (x) {
          return resolveSubject(x, third) === grouped[key][0].subject;
        })) dist[t.id] = 0;
      });
      // A section+subject split between two teachers (overlap or the
      // homeroom reserve) arrives as two assignments: accumulate, or
      // the second overwrote the first and a lesson vanished.
      grouped[key].forEach(function (a) {
        dist[a.teacherId] = (dist[a.teacherId] || 0) + a.count;
      });
      state.lessonAssignments[key] = dist;
    });
    state.planDistributionPinKeys = Object.keys(ownPins).sort();
    // Approved distribution must show in the teachers table at once,
    // even when an older generated timetable still carries the old
    // teachers in its cells: loads read the pins until regeneration
    // (syncRedistributedCellMoved clears this after generation).
    state.planDistributionPending = cellsOf(state).length > 0;
    return p;
  }
  /*
   * planDistributionWithoutVacancyCover(state) -> proposal, no mutation.
   * «إلغاء كل سد الشواغر»: the manual distribution as if no cover
   * lesson had ever been moved — demand from the official plan (no
   * vacancy overlay), sections exactly as manually assigned.
   * cancelledVacancyLessons counts the cover lessons applying it
   * would return to their original teachers.
   */
  function planDistributionWithoutVacancyCover(state) {
    var healed = migrateRedistributedLessons(clone(state || {}));
    var cancelled = netRedistributedMoves(healed).reduce(function (x, m) {
      return x + m.count;
    }, 0) + planOverrideMoves(healed).reduce(function (x, m) {
      return x + m.count;
    }, 0);
    var clean = clone(healed);
    if (clean.config) delete clean.config.planBySection;
    clean.redistributedLessons = [];
    clean.lessonAssignments = {};
    clean.planDistributionPinKeys = [];
    if (clean.vacancy) {
      clean.vacancy.allocations = {};
      delete clean.vacancy.reducedPlan;
    }
    var p = planDistribution(clean);
    p.cancelledVacancyLessons = cancelled;
    return p;
  }
  /*
   * applyRedistributionWithoutVacancyCover(state, proposal)
   * Cancels every سد شاغر move at once: records and their pins are
   * wiped, legacy vacancy allocations/reduced plan cleared, so plan
   * cells return to the official original and its notices disappear.
   * Teachers' manual sections are never touched.
   * vacancyCoverResetPending stops the stale generated cells from
   * resurrecting the cancelled moves on load until regeneration.
   */
  function applyRedistributionWithoutVacancyCover(state, proposal) {
    migrateRedistributedLessons(state);
    var cancelled = netRedistributedMoves(state).reduce(function (x, m) {
      return x + m.count;
    }, 0) + planOverrideMoves(state).reduce(function (x, m) {
      return x + m.count;
    }, 0);
    if (state.config) delete state.config.planBySection;
    var p = (proposal && arr(proposal.assignments).length)
      ? proposal : planDistributionWithoutVacancyCover(state);
    state.redistributedLessons = [];
    state.lessonAssignments = {};
    state.planDistributionPinKeys = [];
    if (state.vacancy) {
      state.vacancy.allocations = {};
      delete state.vacancy.reducedPlan;
    }
    state.vacancyCoverResetPending = cellsOf(state).length > 0;
    applyPlanDistribution(state, p);
    return { proposal: p, cancelledVacancyLessons: cancelled,
      overMax: p.overMax, unassigned: p.unassigned };
  }


  /*
   * teacherLoadTotals(state) -> {assigned, expected, slotsPerClass,
   * classCount, unassigned, diff, ok}
   * Mahmoud 2026-12-24: one line in the teachers step proving the
   * loads add up — sum of assignment loads against weekly slots x
   * sections (36 x 13 = 468) — so extra/missing lessons are visible
   * at a glance. Group formal lessons are outside the 36, excluded.
   */
  function teacherLoadTotals(state) {
    var loads = teacherLoads(state), assigned = 0;
    teachersOf(state).forEach(function (t) {
      if (isGroupTeacher(t)) return;
      var l = loads[t.id] || {};
      assigned += l.assignmentTotal != null ? l.assignmentTotal : (l.total || 0);
    });
    var classCount = arr(state && state.classes).length;
    var slotsPerClass = weeklySlots(state);
    var expected = slotsPerClass * classCount;
    var unassigned = (requiredLessons(state).unassigned || [])
      .reduce(function (a, e) { return a + Math.max(0, num(e.count)); }, 0);
    return { assigned: assigned, expected: expected,
      slotsPerClass: slotsPerClass, classCount: classCount,
      unassigned: unassigned, diff: assigned - expected,
      ok: assigned === expected };
  }

  /*
   * planTeacherLoadsRefresh(state) -> proposal, no mutation.
   * «تحديث الأنصبة» at the head of the teachers table (Mahmoud
   * 2026-12-24): recompute every load from the weekly subject plan
   * and the MANUAL sections from scratch — stale pins and recorded
   * سد شاغر moves that no longer match the plan/sections above are
   * what kept اجتماعيات at 28 instead of 29. The proposal names
   * every load that will change and every cover move that will be
   * cancelled BEFORE anything is applied, so no silent change can
   * surprise him. Manual sections are never touched.
   */
  function planTeacherLoadsRefresh(state) {
    var before = teacherLoads(state);
    var afterState = clone(state || {});
    // The stale layer that kept اجتماعيات at 28 (Mahmoud 2026-12-24):
    // a per-section plan override (planBySection, e.g. one section
    // اجتماعيات 1 / إنجليزية 6 instead of the grade plan 2 / 5) sits
    // UNDER the weekly grade plan in planForClass, so recomputing
    // loads from plan + sections faithfully reproduced 28 and the
    // preview said «nothing will change». Refresh means the weekly
    // grade plan, so overrides that differ from it are named here
    // and removed on apply — never silently.
    var sectionOverrides = [];
    var bySection = (afterState.config && afterState.config.planBySection) || {};
    if (afterState.config) delete afterState.config.planBySection;
    Object.keys(bySection).sort().forEach(function (classId) {
      var row = bySection[classId] || {};
      var gradePlan = planForClass(afterState, classId);
      Object.keys(row).sort().forEach(function (subject) {
        var subj = resolveSubject(subject, thirdLanguageOf(state));
        var from = Math.max(0, Math.floor(num(row[subject])));
        var to = Math.max(0, Math.floor(num(gradePlan[subj])));
        if (from !== to) sectionOverrides.push({ classId: classId,
          subject: subj, from: from, to: to });
      });
    });
    var applied = applyRedistributionWithoutVacancyCover(afterState,
      planDistributionWithoutVacancyCover(afterState));
    var after = teacherLoads(afterState);
    var changes = [];
    teachersOf(state).forEach(function (t) {
      var b = before[t.id] || {}, a = after[t.id] || {};
      var from = b.assignmentTotal != null ? b.assignmentTotal : (b.total || 0);
      var to = a.assignmentTotal != null ? a.assignmentTotal : (a.total || 0);
      if (from !== to || (b.deficit || 0) !== (a.deficit || 0))
        changes.push({ teacherId: t.id, name: t.name,
          subject: arr(t.subjects)[0] || t.dept || '',
          from: from, to: to, max: a.max != null ? a.max : b.max,
          deficitFrom: b.deficit || 0, deficitTo: a.deficit || 0 });
    });
    var summary = vacancySummary(state);
    var audit = summary.audit || teacherLoadAudit(state);
    return {
      audit: audit,
      auditMismatches: audit.mismatches,
      changes: changes,
      cancelledMoves: summary.moves,
      cancelledVacancyLessons: applied.cancelledVacancyLessons,
      stalePinCount: Object.keys(lessonAssignmentsOf(state)).length,
      overMax: applied.overMax || [],
      unassigned: applied.unassigned || [],
      proposal: applied.proposal,
      sectionOverrides: sectionOverrides,
      totalsBefore: teacherLoadTotals(state),
      totalsAfter: teacherLoadTotals(afterState),
      hasChanges: changes.length > 0 || summary.moves.length > 0 ||
        sectionOverrides.length > 0 || audit.fixable
    };
  }
  /*
   * applyTeacherLoadsRefresh(state, refreshProposal) — apply the
   * previewed refresh: loads re-derive from plan + manual sections,
   * recorded cover moves/pins cleared, sections untouched. The
   * generated timetable then needs regeneration to reflect it.
   */
  function applyTeacherLoadsRefresh(state, refreshProposal) {
    // Remove the per-section overrides the preview named (see above);
    // without this the refresh reproduced the stale 28 exactly.
    if (state && state.config) delete state.config.planBySection;
    var p = refreshProposal && refreshProposal.proposal
      ? refreshProposal.proposal
      : planDistributionWithoutVacancyCover(state);
    var res = applyRedistributionWithoutVacancyCover(state, p);
    return { cancelledVacancyLessons: res.cancelledVacancyLessons,
      overMax: res.overMax, unassigned: res.unassigned,
      loads: teacherLoads(state) };
  }

  /*
   * remapTeacherIds(state, idMap) — portal re-import regenerates teacher
   * ids from Excel row order ('t'+(idx+1)), and a manually added teacher
   * matched by name is replaced by the portal row. Without remapping,
   * every record keyed by the old id (سد الشاغر moves, pinned
   * distributions, cells, duties...) points at a stranger or nobody:
   * the taker's cover lessons lose their 🧩 mark and look officially
   * his, while the plan overlay (id-free) keeps them in the plan.
   * idMap: {oldId: newId}. Mutates and returns state.
   */
  function remapTeacherIds(state, idMap, _seen) {
    if (!state || !idMap || !Object.keys(idMap).length) return state;
    _seen = _seen || (typeof WeakSet !== 'undefined' ? new WeakSet() : null);
    if (_seen) {
      if (_seen.has(state)) return state;
      _seen.add(state);
    }
    function mapId(id) {
      return id != null && idMap[String(id)] != null ? idMap[String(id)] : id;
    }
    function remapKeys(obj) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
      var out = {};
      Object.keys(obj).forEach(function (k) {
        var nk = String(mapId(k));
        out[nk] = (out[nk] != null && typeof out[nk] === 'number' &&
          typeof obj[k] === 'number') ? out[nk] + obj[k] : obj[k];
      });
      return out;
    }
    function remapCells(cells) {
      arr(cells).forEach(function (c) {
        if (c) c.teacherId = mapId(c.teacherId);
      });
    }
    function remapTimetable(tt) {
      if (!tt) return;
      remapCells(tt.cells);
      arr(tt.unplaced).forEach(function (u) {
        if (u && u.teacherId != null) u.teacherId = mapId(u.teacherId);
      });
    }
    function remapDuties(duties) {
      if (!duties || typeof duties !== 'object') return;
      var asg = duties.assignments || {};
      Object.keys(asg).forEach(function (per) {
        Object.keys(asg[per] || {}).forEach(function (place) {
          Object.keys(asg[per][place] || {}).forEach(function (day) {
            asg[per][place][day] = arr(asg[per][place][day]).map(mapId);
          });
        });
      });
      duties.teacherLimits = remapKeys(duties.teacherLimits || {});
      Object.keys(duties.periodPlaces || {}).forEach(function (per) {
        arr(duties.periodPlaces[per]).forEach(function (e) {
          if (e && e.fixedTeacherId) e.fixedTeacherId = mapId(e.fixedTeacherId);
          if (e && Array.isArray(e.fixedTeacherIds))
            e.fixedTeacherIds = e.fixedTeacherIds.map(mapId);
        });
      });
      var busData = duties.buses || {};
      arr(busData.supervisors).forEach(function (row) {
        if (!row) return;
        if (row.all) row.all = mapId(row.all);
        Object.keys(row.days || {}).forEach(function (day) {
          if (row.days[day]) row.days[day] = mapId(row.days[day]);
        });
      });
      Object.keys(busData.assignments || {}).forEach(function (bus) {
        Object.keys(busData.assignments[bus] || {}).forEach(function (day) {
          busData.assignments[bus][day] =
            mapId(busData.assignments[bus][day]);
        });
      });
      duties.rosterRemovedIds = arr(duties.rosterRemovedIds).map(mapId);
      // Audit 2026-12-29 (bundle A7): the bus roster exemption list
      // is keyed by teacher id too; leaving it unremapped exempted
      // a stranger / nobody after a portal re-import.
      if (busData && typeof busData === 'object')
        busData.rosterRemovedIds = arr(busData.rosterRemovedIds).map(mapId);
      // Unapproved counts draft is keyed by teacher id too
      // (audit 2026-12-30).
      if (duties.quotaDraft && typeof duties.quotaDraft === 'object') {
        arr(duties.quotaDraft.rows).forEach(function (row) {
          if (row && row.teacherId != null)
            row.teacherId = mapId(row.teacherId);
        });
        if (duties.quotaDraft.baseCounts)
          duties.quotaDraft.baseCounts =
            remapKeys(duties.quotaDraft.baseCounts);
      }
    }
    arr(state.redistributedLessons).forEach(function (r) {
      if (!r) return;
      r.fromTeacherId = mapId(r.fromTeacherId);
      r.toTeacherId = mapId(r.toTeacherId);
    });
    var pins = lessonAssignmentsOf(state);
    Object.keys(pins).forEach(function (k) { pins[k] = remapKeys(pins[k]); });
    state.lessonAssignments = pins;
    remapTimetable(state.timetable);
    arr(state.timetableBackups).forEach(function (b) {
      if (!b) return;
      remapTimetable(b.timetable);
      remapCells(b.cells);
      arr(b.unplaced).forEach(function (u) {
        if (u && u.teacherId != null) u.teacherId = mapId(u.teacherId);
      });
      // Comprehensive backups carry a whole state (with its own
      // mode snapshots): remap it too, teachers included, so a
      // restore never resurrects the old id.
      if (b.state && typeof b.state === 'object') {
        arr(b.state.teachers).forEach(function (t) {
          if (t) t.id = mapId(t.id);
        });
        remapTeacherIds(b.state, idMap, _seen);
      }
    });
    if (state.vacancy) state.vacancy.allocations =
      remapKeys(state.vacancy.allocations || {});
    state.loadAdjustments = remapKeys(state.loadAdjustments || {});
    arr(state.freeConditions).forEach(function (c) {
      if (c && c.scope === 'teacher')
        c.targets = arr(c.targets).map(mapId);
    });
    remapDuties(state.duties);
    // Mode snapshots (Claude review 2, item 9, verified): the
    // saved Ramadan/normal grid, duties and load adjustments kept
    // the old id after a remap, so switching mode resurrected
    // lessons owned by nobody.
    var snaps = state.config && state.config.modeSnapshots;
    if (snaps && typeof snaps === 'object')
      Object.keys(snaps).forEach(function (mode) {
        var snap = snaps[mode];
        if (!snap || typeof snap !== 'object') return;
        remapTimetable(snap.timetable);
        remapDuties(snap.duties);
        if (snap.loadAdjustments)
          snap.loadAdjustments = remapKeys(snap.loadAdjustments);
      });
    var abs = state.absence || {};
    arr(abs.records).forEach(function (r) {
      if (r) r.teacherId = mapId(r.teacherId);
    });
    arr(abs.events).forEach(function (ev) {
      if (!ev) return;
      ev.absentTeacherId = mapId(ev.absentTeacherId);
      ev.coverTeacherId = mapId(ev.coverTeacherId);
      if (ev.swapWith) ev.swapWith.teacherId = mapId(ev.swapWith.teacherId);
      arr(ev.chain).forEach(function (step) {
        if (!step) return;
        step.fromTeacherId = mapId(step.fromTeacherId);
        step.toTeacherId = mapId(step.toTeacherId);
        step.teacherId = mapId(step.teacherId);
      });
    });
    return state;
  }
  /*
   * After (re)generation or backup restore the generated cells already
   * reflect every vacancy move, so cellMovedCount must equal count;
   * otherwise teacherLoads adds the «unreflected» lessons a second time
   * on top of the cells and the taker's load inflates.
   */
  function syncRedistributedCellMoved(state) {
    arr(state && state.redistributedLessons).forEach(function (r) {
      if (r) r.cellMovedCount = Math.max(0, Math.floor(num(r.count)));
    });
    if (state) {
      state.planDistributionPending = false;
      state.vacancyCoverResetPending = false;
    }
    return state;
  }

  /*
   * planOverrideMoves(state) — lessons shifted by a per-section plan
   * override (planBySection) away from the weekly grade plan, paired
   * per section: اجتماعيات 1 instead of 2 with إنجليزية 6 instead of
   * 5 in 6/2 is one اجتماعيات lesson sitting with the English teacher
   * of that section. This layer was invisible: vacancySummary read
   * only redistributedLessons records, so the summary said «no cover»
   * and refresh reproduced 28 (Mahmoud 2026-12-24). Naming owner and
   * taker here makes both the summary and refresh tell the truth.
   */
  function planOverrideMoves(state) {
    var bySection = (state && state.config && state.config.planBySection) || {};
    if (!Object.keys(bySection).length) return [];
    var clean = clone(state || {});
    if (clean.config) delete clean.config.planBySection;
    clean.redistributedLessons = [];
    if (clean.vacancy) { clean.vacancy.allocations = {}; delete clean.vacancy.reducedPlan; }
    var third = thirdLanguageOf(state);
    function teacherFor(subject, classId) {
      var pool = teachersOf(state).filter(function (t) {
        return !isGroupTeacher(t) &&
          arr(t.subjects).some(function (x) {
            return resolveSubject(x, third) === subject;
          }) && teacherHasClass(t, classId);
      }).sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
      return pool[0] || null;
    }
    var moves = [];
    Object.keys(bySection).sort().forEach(function (classId) {
      var row = bySection[classId] || {};
      var gradePlan = planForClass(clean, classId);
      var deficits = [], surpluses = [];
      Object.keys(row).sort().forEach(function (name) {
        var subj = resolveSubject(name, third);
        var from = Math.max(0, Math.floor(num(row[name])));
        var to = Math.max(0, Math.floor(num(gradePlan[subj])));
        if (from < to) deficits.push({ subject: subj, count: to - from });
        else if (from > to) surpluses.push({ subject: subj, count: from - to });
      });
      deficits.forEach(function (d) {
        while (d.count > 0 && surpluses.length) {
          var u = surpluses[0], n = Math.min(d.count, u.count);
          var owner = teacherFor(d.subject, classId);
          var taker = teacherFor(u.subject, classId);
          moves.push({ fromTeacherId: owner ? owner.id : null,
            fromName: owner ? owner.name : 'معلم ' + d.subject,
            toTeacherId: taker ? taker.id : null,
            toName: taker ? taker.name : 'معلم ' + u.subject,
            classId: classId, subject: d.subject, toSubject: u.subject,
            count: n, legacy: false, planOverride: true });
          d.count -= n; u.count -= n;
          if (!u.count) surpluses.shift();
        }
      });
    });
    return moves;
  }

  /*
   * teacherLoadAudit(state) — explain every teacher's load section by
   * section from the weekly plan + his manual sections, and name every
   * place reality differs (Mahmoud 2026-12-24: اجتماعيات 28 while the
   * plan says 29, summary green, return button disabled). Three layers
   * are compared, because each has hidden a lesson before:
   *   expected   plan + manual sections only (no pins, no cover
   *              records, no per-section plan override, no reduced
   *              plan, no legacy allocations, no homeroom reserve);
   *   assignment requiredLessons as stored (pins/records/overrides);
   *   cells      the saved generated timetable's cells (stale cells
   *              kept showing 28 after the assignment was already 29,
   *              and the UI adapter dropped assignmentTotal, so the
   *              teachers table read the cells).
   * natural=true only when all three agree for every teacher/section/
   * subject and nothing is unassigned. fixable=true when the return /
   * refresh buttons can actually restore the natural distribution
   * (a homeroom reserve, a max cap, or a missing manual section is
   * named but not silently "fixed" by those buttons).
   */
  function teacherLoadAudit(state) {
    var healed = migrateRedistributedLessons(clone(state || {}));
    var third = thirdLanguageOf(healed);
    var clean = clone(healed);
    if (clean.config) {
      delete clean.config.planBySection;
      clean.config.constraints = arr(clean.config.constraints).map(function (c) {
        return c && c.key === 'homeroomLessons'
          ? Object.assign({}, c, { priority: 'optional', enabled: false }) : c;
      });
    }
    clean.redistributedLessons = [];
    clean.lessonAssignments = {};
    clean.planDistributionPinKeys = [];
    if (clean.vacancy) {
      clean.vacancy.allocations = {};
      delete clean.vacancy.reducedPlan;
    }
    function keyOf(classId, subject, teacherId) {
      return String(classId) + '|' + subject + '|' +
        (teacherId == null ? '__unassigned__' : String(teacherId));
    }
    function addTo(map, classId, subject, teacherId, count) {
      var k = keyOf(classId, subject, teacherId);
      if (!map[k]) map[k] = { classId: String(classId), subject: subject,
        teacherId: teacherId == null ? null : teacherId, count: 0 };
      map[k].count += count;
    }
    var expectedDist = planDistribution(clean);
    var expected = {}, assignment = {}, cellsMap = {};
    expectedDist.assignments.forEach(function (a) {
      addTo(expected, a.classId, a.subject, a.teacherId, a.count);
    });
    arr(expectedDist.unassigned).forEach(function (u) {
      addTo(expected, u.classId, u.subject, null, u.count);
    });
    var assignmentReq = requiredLessons(healed);
    assignmentReq.forEach(function (e) {
      addTo(assignment, e.classId, e.subject, e.teacherId, e.count);
    });
    var cells = cellsOf(healed).filter(function (c) { return c && !c.formal; });
    cells.forEach(function (c) {
      addTo(cellsMap, c.classId, resolveSubject(c.subject, third),
        c.teacherId, 1);
    });
    var pins = lessonAssignmentsOf(healed);
    var bySection = (healed.config && healed.config.planBySection) || {};
    var vac = healed.vacancy || {};
    var reduced = vac.reducedPlan || {};
    var homeCons = homeroomMandatoryOf(healed);
    function causeFor(m) {
      var classId = m.classId, subject = m.subject, tid = m.teacherId;
      var record = arr(healed.redistributedLessons).some(function (r) {
        return r && String(r.classId) === String(classId) &&
          (resolveSubject(r.subject, third) === subject ||
           resolveSubject(r.toSubject || r.subject, third) === subject) &&
          (String(r.fromTeacherId) === String(tid) ||
           String(r.toTeacherId) === String(tid));
      });
      if (record) return { cause: 'سد شاغر مسجل منقول من معلم لآخر', fixable: true };
      if (pins[lessonAssignmentKey(classId, subject)])
        return { cause: 'تثبيت توزيع محفوظ لهذه الشعبة والمادة بلا سجل سد شاغر ظاهر', fixable: true };
      var row = bySection[classId] || {};
      var override = Object.keys(row).some(function (name) {
        return resolveSubject(name, third) === subject &&
          Math.floor(num(row[name])) !==
            Math.floor(num(planForClass(clean, classId)[subject]));
      });
      if (override) return { cause: 'خطة هذه الشعبة مخالفة لخطة الصف', fixable: true };
      var red = reduced[classId];
      if (red != null && (typeof red !== 'object' ||
          Object.keys(red).some(function (name) {
            return resolveSubject(name, third) === subject;
          })))
        return { cause: 'خطة مخفضة قديمة محفوظة لهذه الشعبة', fixable: true };
      if (tid != null && vac.allocations && num(vac.allocations[tid]) > 0 &&
          resolveSubject(vac.subject || '', third) === subject)
        return { cause: 'توزيع شاغر قديم محفوظ', fixable: true };
      if (homeCons && homeroomSlotValid(healed, homeCons)) {
        var home = homeroomTeacherForClass(healed, classId);
        if (home && homeroomSubjectOf(home) === canonicalSubject(subject))
          return { cause: 'حصة ريادة محجوزة لرائد صف هذه الشعبة (' +
            home.name + ') من مادته الأولى', fixable: false };
      }
      if (tid == null) {
        var maxed = arr(assignmentReq.unassigned).some(function (u) {
          return String(u.classId) === String(classId) &&
            u.subject === subject && /الحد الأقصى/.test(u.reason || '');
        });
        if (maxed) return { cause: 'بلغ معلمو المادة المسندون لهذه الشعبة أعلى نصابهم', fixable: false };
        var labelForm = teachersOf(healed).some(function (t) {
          return arr(t.subjects).some(function (x) {
            return resolveSubject(x, third) === subject;
          }) && arr(t.classes).map(String).indexOf(classLabel(classId)) >= 0 &&
            arr(t.classes).map(String).indexOf(String(classId)) < 0;
        });
        if (labelForm) return { cause: 'الشعبة مكتوبة بصيغة ' +
          classLabel(classId) + ' لا برمزها ' + classId +
          ' في شعب معلم المادة', fixable: false };
        return { cause: 'لا معلم مسنداً لهذه المادة في هذه الشعبة: الشعبة ليست في شعب معلم المادة أو اسم مادته لا يطابق الخطة', fixable: false };
      }
      var teacher = teacherById(healed, tid);
      if (teacher && m.actual < m.expected &&
          effectiveMax(healed, teacher) <= m.actualTotal)
        return { cause: 'بلغ المعلم أعلى نصابه (' + effectiveMax(healed, teacher) + ')', fixable: false };
      return { cause: 'إسناد محفوظ يخالف خطة المواد وشعب المعلم اليدوية', fixable: true };
    }
    var totals = { expected: {}, assignment: {}, cells: {} };
    [['expected', expected], ['assignment', assignment], ['cells', cellsMap]]
      .forEach(function (pair) {
        Object.keys(pair[1]).forEach(function (k) {
          var e = pair[1][k];
          if (e.teacherId != null)
            totals[pair[0]][e.teacherId] =
              (totals[pair[0]][e.teacherId] || 0) + e.count;
        });
      });
    var mismatches = [];
    var keys = {};
    Object.keys(expected).concat(Object.keys(assignment))
      .forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).sort().forEach(function (k) {
      var e = expected[k], a = assignment[k];
      var exp = e ? e.count : 0, act = a ? a.count : 0;
      if (exp === act) return;
      var base = e || a;
      var m = { kind: 'assignment', classId: base.classId,
        classLabel: classLabel(base.classId), subject: base.subject,
        teacherId: base.teacherId,
        teacherName: base.teacherId == null ? 'بلا معلم مسند'
          : teacherName(healed, base.teacherId),
        expected: exp, actual: act, diff: act - exp,
        actualTotal: base.teacherId == null ? 0
          : (totals.assignment[base.teacherId] || 0) };
      var c = causeFor(m);
      m.cause = c.cause; m.fixable = c.fixable;
      mismatches.push(m);
    });
    if (cells.length) {
      var pending = !!(healed.vacancyCoverResetPending ||
        healed.planDistributionPending);
      var cellKeys = {};
      Object.keys(assignment).concat(Object.keys(cellsMap))
        .forEach(function (k) { cellKeys[k] = 1; });
      Object.keys(cellKeys).sort().forEach(function (k) {
        var a = assignment[k], c = cellsMap[k];
        var exp = a ? a.count : 0, act = c ? c.count : 0;
        if (exp === act) return;
        var base = a || c;
        mismatches.push({ kind: 'cells', classId: base.classId,
          classLabel: classLabel(base.classId), subject: base.subject,
          teacherId: base.teacherId,
          teacherName: base.teacherId == null ? 'بلا معلم مسند'
            : teacherName(healed, base.teacherId),
          expected: exp, actual: act, diff: act - exp,
          cause: pending
            ? 'أُرجع الإسناد إلى الطبيعي وبقي الجدول المولّد القديم يحتاج إعادة توليد'
            : 'خلايا الجدول المولّد المحفوظ لا تطابق الإسناد الحالي (قيمة قديمة في الجدول)',
          fixable: !pending });
      });
    }
    var perTeacher = teachersOf(healed).filter(function (t) {
      return !isGroupTeacher(t);
    }).map(function (t) {
      var rowKeys = {};
      [expected, assignment, cellsMap].forEach(function (map) {
        Object.keys(map).forEach(function (k) {
          if (String(map[k].teacherId) === String(t.id)) rowKeys[k] = 1;
        });
      });
      var rows = Object.keys(rowKeys).sort().map(function (k) {
        var base = expected[k] || assignment[k] || cellsMap[k];
        return { classId: base.classId, classLabel: classLabel(base.classId),
          subject: base.subject,
          expected: expected[k] ? expected[k].count : 0,
          assignment: assignment[k] ? assignment[k].count : 0,
          cells: cells.length ? (cellsMap[k] ? cellsMap[k].count : 0) : null };
      });
      return { teacherId: t.id, name: t.name,
        subject: arr(t.subjects)[0] || t.dept || '',
        expectedTotal: totals.expected[t.id] || 0,
        assignmentTotal: totals.assignment[t.id] || 0,
        cellsTotal: cells.length ? (totals.cells[t.id] || 0) : null,
        max: effectiveMax(healed, t), rows: rows };
    });
    return { mismatches: mismatches, perTeacher: perTeacher,
      natural: mismatches.length === 0,
      fixable: mismatches.some(function (m) { return m.fixable; }),
      fixableLessons: mismatches.filter(function (m) { return m.fixable; })
        .reduce(function (sum, m) { return sum + Math.abs(m.diff); }, 0),
      cellsPresent: cells.length > 0,
      expectedUnassigned: arr(expectedDist.unassigned),
      assignmentUnassigned: arr(assignmentReq.unassigned).map(function (u) {
        return { classId: u.classId, subject: u.subject,
          count: u.count, reason: u.reason || '' };
      }) };
  }

  /*
   * vacancySummary(state) — the view-only summary in the staffing report.
   * moves: what was redistributed from teacher to teacher as vacancy
   * cover, NET of opposite moves (drag a lesson over and back = zero,
   * not two movements), plus the legacy ownerless-vacancy allocations
   * entered earlier (state.vacancy) so nothing entered disappears.
   * uncoveredTeachers: each teacher's remaining uncovered deficit.
   * vacancy: the ownerless vacancy entry itself (subject/total/
   * allocated/uncovered/reducedPlan), now edited below the teachers
   * table and only displayed here.
   */
  function vacancySummary(state) {
    var loads = teacherLoads(state);
    var third = thirdLanguageOf(state);
    var moves = netRedistributedMoves(state).map(function (m) {
      return { fromTeacherId: m.fromTeacherId,
        fromName: teacherName(state, m.fromTeacherId),
        toTeacherId: m.toTeacherId, toName: teacherName(state, m.toTeacherId),
        classId: m.classId, subject: m.subject, toSubject: m.toSubject,
        count: m.count, legacy: false };
    });
    var v = (state && state.vacancy) || {};
    var vSubject = v.subject ? resolveSubject(v.subject, third) : '';
    var allocations = v.allocations || {};
    var allocated = 0;
    Object.keys(allocations).sort().forEach(function (tid) {
      var n = Math.max(0, Math.floor(num(allocations[tid])));
      if (!n) return;
      allocated += n;
      moves.push({ fromTeacherId: null, fromName: 'شاغر بلا صاحب',
        toTeacherId: tid, toName: teacherName(state, tid),
        classId: '', subject: vSubject, count: n, legacy: true });
    });
    planOverrideMoves(state).forEach(function (m) { moves.push(m); });
    var vTotal = Math.max(0, Math.floor(num(v.total)));
    var uncoveredTeachers = teachersOf(state).filter(function (t) {
      return loads[t.id] && loads[t.id].deficit > 0;
    }).map(function (t) {
      var l = loads[t.id];
      return { teacherId: t.id, name: t.name, deficit: l.deficit,
        total: l.total, requiredTotal: l.requiredTotal || 0, max: l.max,
        details: arr(l.deficitDetails) };
    }).sort(function (a, b) {
      return b.deficit - a.deficit || String(a.name).localeCompare(String(b.name));
    });
    var uncoveredDetails = [];
    uncoveredTeachers.forEach(function (t) {
      arr(t.details).forEach(function (d) {
        uncoveredDetails.push({ teacherId: t.teacherId, name: t.name,
          classId: d.classId, classLabel: classLabel(d.classId),
          subject: d.subject, count: d.count, reason: d.reason });
      });
    });
    requiredLessons(state).unassigned.forEach(function (e) {
      var subject = resolveSubject(e.subject, third);
      var hasCandidate = teachersOf(state).some(function (t) {
        return !isGroupTeacher(t) &&
          arr(t.subjects).some(function (x) {
            return resolveSubject(x, third) === subject;
          }) &&
          teacherHasClass(t, e.classId);
      });
      if (!hasCandidate) uncoveredDetails.push({
        teacherId: null, name: 'لا معلم مسند', classId: e.classId,
        classLabel: classLabel(e.classId), subject: subject,
        count: e.count, reason: e.reason ||
          'لا يوجد معلم مسند لهذه المادة في هذه الشعبة' });
    });
    // One line per teacher pair, all sections moved between them grouped
    // (Mahmoud: no repeating «من محمود إلى بشير» once per section).
    var groupedMoves = [], groupIndex = {};
    moves.forEach(function (m) {
      var key = String(m.fromTeacherId) + '|' + String(m.toTeacherId) + '|' + (m.legacy ? 'L' : '');
      if (!groupIndex[key]) {
        groupIndex[key] = { fromTeacherId: m.fromTeacherId, fromName: m.fromName,
          toTeacherId: m.toTeacherId, toName: m.toName, legacy: !!m.legacy,
          items: [], totalCount: 0 };
        groupedMoves.push(groupIndex[key]);
      }
      groupIndex[key].items.push({ classId: m.classId, subject: m.subject,
        toSubject: m.toSubject || m.subject, count: m.count,
        planOverride: !!m.planOverride });
      groupIndex[key].totalCount += m.count;
    });
    groupedMoves.forEach(function (g) {
      g.items.sort(function (a, b) {
        return String(a.classId).localeCompare(String(b.classId), undefined, { numeric: true }) ||
          String(a.subject).localeCompare(String(b.subject));
      });
    });
    var audit = teacherLoadAudit(state);
    return {
      audit: audit,
      natural: audit.natural && !moves.length &&
        !uncoveredTeachers.length && !uncoveredDetails.length &&
        Math.max(0, vTotal - allocated) === 0,
      moves: moves,
      groupedMoves: groupedMoves,
      movedTotal: moves.reduce(function (a, m) { return a + m.count; }, 0),
      uncoveredTeachers: uncoveredTeachers,
      uncoveredDetails: uncoveredDetails,
      uncoveredTotal: uncoveredTeachers.reduce(function (a, t) { return a + t.deficit; }, 0),
      vacancy: { subject: vSubject, total: vTotal, allocated: allocated,
        uncovered: Math.max(0, vTotal - allocated),
        overAllocated: Math.max(0, allocated - vTotal),
        reducedPlan: (v.reducedPlan && Object.keys(v.reducedPlan).length)
          ? clone(v.reducedPlan) : null }
    };
  }

  // ---------- validation & manual edits ----------
  function validateCells(state, cells) {
    var conflicts = [];
    var ppd = configOf(state).periodsPerDay;
    var classSet = {}; arr(state && state.classes).forEach(function (c) { classSet[String(c)] = 1; });
    var byTeacherSlot = {}, byClassSlot = {}, loadCount = {};
    arr(cells).forEach(function (c, i) {
      if (c.formal) return; // group lessons are manual: no conflict checks at all
      var teacher = teacherById(state, c.teacherId);
      if (!teacher) conflicts.push({ type: 'unknown-teacher', index: i, cell: c, message: 'معلم غير معروف: ' + c.teacherId });
      if (Object.keys(classSet).length && !classSet[String(c.classId)])
        conflicts.push({ type: 'unknown-class', index: i, cell: c, message: 'شعبة غير معروفة: ' + c.classId });
      if (c.day < 0 || c.day > 4 || c.period < 1 || c.period > (ppd[c.day] || 0))
        conflicts.push({ type: 'invalid-slot', index: i, cell: c, message: 'توقيت خارج الجدول: يوم ' + c.day + ' حصة ' + c.period });
      if (!c.formal && teacher && isFreeBlocked(state, teacher, c.subject, c.day, c.period))
        conflicts.push({ type: 'free-condition', index: i, cell: c, message: 'يخالف شرط تفريغ: ' + teacher.name + ' يوم ' + CONFIG.DAYS[c.day] + ' حصة ' + c.period });
      var tk = key3(c.teacherId, c.day, c.period);
      if (byTeacherSlot[tk] != null)
        conflicts.push({ type: 'teacher-double', index: i, otherIndex: byTeacherSlot[tk], cell: c, message: 'المعلم مسند في حصتين في التوقيت نفسه: ' + teacherName(state, c.teacherId) });
      else byTeacherSlot[tk] = i;
      if (!c.formal) {
        var ck = key3(c.classId, c.day, c.period);
        if (byClassSlot[ck] != null)
          conflicts.push({ type: 'class-double', index: i, otherIndex: byClassSlot[ck], cell: c, message: 'الشعبة ' + classLabel(c.classId) + ' لديها حصتان في التوقيت نفسه' });
        else byClassSlot[ck] = i;
        loadCount[c.teacherId] = (loadCount[c.teacherId] || 0) + 1;
      }
      // formal vs class lesson for the same class is allowed (parallel group);
      // formal cells are exempt from the class-double check above only.
    });
    Object.keys(loadCount).forEach(function (tid) {
      var t = teacherById(state, tid);
      if (t && loadCount[tid] > effectiveMax(state, t))
        conflicts.push({ type: 'max-load', teacherId: tid, message: 'تجاوز ' + t.name + ' الحد الأقصى للنصاب (' + loadCount[tid] + '/' + effectiveMax(state, t) + ')' });
    });
    return conflicts;
  }

  /*
   * Manual sections are binding (Mahmoud 2026-12-22): a hand edit in
   * «العرض والتعديل» must never give a section's lesson to a teacher
   * whose manual sections (t.classes, agreed with administration) do
   * not include that section — e.g. 5/1 must not go to a teacher who
   * does not teach 5/1. Only a NEW teacher+section pairing created by
   * the edit is judged: moving a lesson in time, or swapping times,
   * keeps the pairing and stays allowed even for a pre-existing
   * vacancy-cover lesson. Vacancy drag-and-drop in the teachers step
   * (redistributeLesson) is a separate, deliberate temporary transfer
   * and is not touched by this rule.
   */
  function teacherOwnsClass(state, teacherId, classId) {
    var t = teacherById(state, teacherId);
    return !!t && teacherHasClass(t, classId);
  }
  function sectionAssignmentErrors(state, original, proposed) {
    // Multiset pairing, not index pairing: deleting one extra duplicate
    // cell (auto-fix) shifts every later index and must not make the
    // whole timetable look newly assigned. Only a teacher+section
    // pairing beyond its original count is judged as new.
    var errors = [], seen = {}, origCount = {};
    arr(original).forEach(function (c) {
      if (!c || c.formal) return;
      var k = String(c.teacherId) + '|' + String(c.classId);
      origCount[k] = (origCount[k] || 0) + 1;
    });
    arr(proposed).forEach(function (c) {
      if (!c || c.formal) return;
      var k = String(c.teacherId) + '|' + String(c.classId);
      if (origCount[k] > 0) { origCount[k]--; return; }
      if (teacherOwnsClass(state, c.teacherId, c.classId)) return;
      var msg = 'لا تُعطى شعبة ' + classLabel(c.classId) + ' لـ' +
        teacherName(state, c.teacherId) +
        ' لأنها ليست من شعبه اليدوية الملزمة؛ لم يتغير شيء.';
      if (!seen[msg]) { seen[msg] = 1; errors.push(msg); }
    });
    return errors;
  }
  /* subjectAssignmentErrors — same multiset idea for subjects: only a
     teacher+section+subject pairing BEYOND its original count is a
     new assignment. Moving an existing سد شاغر lesson in time keeps
     the pairing count, so it stays legal; handing a lesson to a
     teacher who does not teach its subject raises the count and is
     judged. */
  function subjectAssignmentErrors(state, original, proposed) {
    var errors = [], seen = {}, origCount = {};
    arr(original).forEach(function (c) {
      if (!c || c.formal) return;
      var k = String(c.teacherId) + '|' + String(c.classId) + '|' +
        canonicalSubject(c.subject);
      origCount[k] = (origCount[k] || 0) + 1;
    });
    arr(proposed).forEach(function (c) {
      if (!c || c.formal) return;
      var k = String(c.teacherId) + '|' + String(c.classId) + '|' +
        canonicalSubject(c.subject);
      if (origCount[k] > 0) { origCount[k]--; return; }
      var t = teacherById(state, c.teacherId);
      if (!t || teacherHasSubject(t, c.subject)) return;
      var msg = 'لا تُسند حصة ' + c.subject + ' شعبة ' +
        classLabel(c.classId) + ' إلى ' + t.name +
        ' لأنها ليست من مواده';
      if (!seen[msg]) { seen[msg] = 1; errors.push(msg); }
    });
    return errors;
  }
  /*
   * Undo stack for hand edits in «العرض والتعديل» (Mahmoud
   * 2026-12-22): a snapshot of the cells before each applied edit,
   * «تراجع» restores the last one. Pure helpers so the semantics are
   * testable; the page keeps the stack and clears it on save/cancel
   * of step 6, generation, and backup restore.
   */
  function pushEditUndo(stack, cells, limit) {
    var out = arr(stack).slice();
    out.push(clone(arr(cells)));
    var max = num(limit) > 0 ? num(limit) : 50;
    while (out.length > max) out.shift();
    return out;
  }
  function popEditUndo(stack) {
    var out = arr(stack).slice();
    return { stack: out, cells: out.length ? out.pop() : null };
  }

  /*
   * previewEdit(state, edit) — edit is one of:
   *  {type:'move', cellIndex, toDay, toPeriod}
   *  {type:'swap', aIndex, bIndex}          (exchange the two lessons' times)
   *  {type:'changeTeacher', cellIndex, teacherId}
   * Returns {ok, errors:[], cells, proposedCells}. On rejection `cells` is the
   * untouched original; only apply `cells` when ok is true.
   */
  function previewEdit(state, edit) {
    var original = clone(cellsOf(state));
    var proposed = clone(original);
    var errors = [];
    function badIndex(i) { return i == null || i < 0 || i >= proposed.length; }
    if (!edit || !edit.type) errors.push('نوع تعديل غير معروف');
    else if (edit.type === 'move') {
      if (badIndex(edit.cellIndex)) errors.push('حصة غير موجودة');
      else {
        proposed[edit.cellIndex].day = edit.toDay;
        proposed[edit.cellIndex].period = edit.toPeriod;
        // Whole-school edit grid: dropping on another section's empty
        // slot moves the lesson to that section too.
        if (edit.toClassId) proposed[edit.cellIndex].classId = String(edit.toClassId);
      }
    } else if (edit.type === 'swap') {
      if (badIndex(edit.aIndex) || badIndex(edit.bIndex)) errors.push('حصة غير موجودة');
      else {
        var a = proposed[edit.aIndex], b = proposed[edit.bIndex];
        var d = a.day, p = a.period; a.day = b.day; a.period = b.period; b.day = d; b.period = p;
      }
    } else if (edit.type === 'changeTeacher') {
      if (badIndex(edit.cellIndex)) errors.push('حصة غير موجودة');
      else if (!teacherById(state, edit.teacherId)) errors.push('معلم غير معروف: ' + edit.teacherId);
      else proposed[edit.cellIndex].teacherId = edit.teacherId;
    } else errors.push('نوع تعديل غير معروف: ' + edit.type);
    if (!errors.length)
      errors = sectionAssignmentErrors(state, original, proposed);
    if (!errors.length) {
      // Formal lessons (from teachers) join validation for teacher double-booking,
      // but stay exempt against class lessons of the same class.
      var conflicts = validateCells(state, proposed.concat(formalCells(state)));
      errors = conflicts.map(function (c) { return c.message; });
    }
    var ok = errors.length === 0;
    return { ok: ok, errors: errors, cells: ok ? proposed : original, proposedCells: proposed };
  }


  /*
   * timetableConflicts(state, cells?) — every wrong conflict in the
   * current timetable (teacher in two lessons at once, section with
   * two lessons at once, free-condition breach, over max load...),
   * for the banner at the top of «العرض والتعديل».
   */
  function timetableConflicts(state, cells) {
    return validateCells(state, arr(cells || cellsOf(state)).concat(formalCells(state)));
  }
  /* step6SaveCheck(state, cells?) — completion outranks the load
     cap (Mahmoud 2026-12-26): exceeding max load alone never
     refuses the step-6 save; it stays a named warning. Every
     other conflict (double-booking, free-condition breach...)
     still blocks. */
  function step6SaveCheck(state, cells) {
    var conflicts = timetableConflicts(state, cells);
    var blocking = conflicts.filter(function (c) {
      return c.type !== 'max-load';
    });
    var warnings = conflicts.filter(function (c) {
      return c.type === 'max-load';
    });
    return { canSave: !blocking.length, blocking: blocking,
      warnings: warnings, conflicts: conflicts };
  }

  /*
   * editLoadDeltas(baselineCells, currentCells) — Mahmoud 2026-12-22:
   * while hand-editing step 6, each teacher's load column must move
   * with the edits and say what changed. Pure multiset diff of the
   * non-formal cells against the baseline taken before this editing
   * session (reset on save / cancel / generation / restore):
   * {teacherId:{baseline,current,delta,added:[cell],removed:[cell]}}
   * added/removed carry classId+subject+day+period per lesson, so the
   * hover popup can name the sections gained or lost. A pure slot
   * move for the same teacher nets to delta 0 with one added + one
   * removed entry at the two slots.
   */
  function editLoadDeltas(baselineCells, currentCells) {
    function keyOf(c) {
      return [c.teacherId, c.classId, c.subject, c.day, c.period].join('|');
    }
    function tally(cells) {
      var map = {}, totals = {};
      arr(cells).forEach(function (c) {
        if (!c || c.formal || c.teacherId == null) return;
        var entry = {
          teacherId: String(c.teacherId), classId: String(c.classId),
          subject: c.subject || '', day: Number(c.day), period: Number(c.period)
        };
        var k = keyOf(entry);
        if (!map[k]) map[k] = { entry: entry, count: 0 };
        map[k].count++;
        totals[entry.teacherId] = (totals[entry.teacherId] || 0) + 1;
      });
      return { map: map, totals: totals };
    }
    var before = tally(baselineCells), after = tally(currentCells);
    var out = {};
    function slot(id) {
      if (!out[id]) out[id] = {
        teacherId: id, baseline: before.totals[id] || 0,
        current: after.totals[id] || 0, delta: 0, added: [], removed: []
      };
      return out[id];
    }
    Object.keys(before.totals).forEach(slot);
    Object.keys(after.totals).forEach(slot);
    var keys = {};
    Object.keys(before.map).forEach(function (k) { keys[k] = 1; });
    Object.keys(after.map).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).sort().forEach(function (k) {
      var b = before.map[k], a = after.map[k];
      var diff = (a ? a.count : 0) - (b ? b.count : 0);
      var entry = (a || b).entry;
      for (var i = 0; i < Math.abs(diff); i++)
        slot(entry.teacherId)[diff > 0 ? 'added' : 'removed'].push(entry);
    });
    Object.keys(out).forEach(function (id) {
      out[id].delta = out[id].current - out[id].baseline;
    });
    return out;
  }

  /*
   * directEditCells(state, edit) — direct drag-and-drop editing on the
   * timetable itself. Unlike previewEdit (which refuses conflicts),
   * the edit is applied and the resulting conflicts are reported, so
   * Mahmoud can rearrange freely, see wrong conflicts at the top, and
   * be warned before saving while any remain. Edits:
   *  {type:'move', cellIndex, toDay, toPeriod}
   *  {type:'swap', aIndex, bIndex}
   *  {type:'changeTeacher', cellIndex, teacherId}
   *  {type:'addLesson', classId, day, period, teacherId, subject?}
   *    (dropping a teacher onto an empty slot adds his lesson there)
   * Returns {ok, errors, cells, conflicts}; state is not mutated.
   * One hard refusal inside the free rearrangement: giving a section
   * to a teacher whose manual sections do not include it (above).
   */
  function directEditCells(state, edit) {
    var original = clone(cellsOf(state));
    var proposed = clone(original);
    var errors = [];
    function badIndex(i) { return i == null || i < 0 || i >= proposed.length; }
    if (!edit || !edit.type) errors.push('نوع تعديل غير معروف');
    else if (edit.type === 'move') {
      if (badIndex(edit.cellIndex)) errors.push('حصة غير موجودة');
      else {
        proposed[edit.cellIndex].day = edit.toDay;
        proposed[edit.cellIndex].period = edit.toPeriod;
        if (edit.toClassId) proposed[edit.cellIndex].classId = String(edit.toClassId);
        if (edit.toTeacherId) {
          if (!teacherById(state, edit.toTeacherId))
            errors.push('معلم غير معروف: ' + edit.toTeacherId);
          else proposed[edit.cellIndex].teacherId = edit.toTeacherId;
        }
      }
    } else if (edit.type === 'swapTeachers') {
      if (badIndex(edit.aIndex) || badIndex(edit.bIndex)) errors.push('حصة غير موجودة');
      else {
        var ta = proposed[edit.aIndex].teacherId;
        proposed[edit.aIndex].teacherId = proposed[edit.bIndex].teacherId;
        proposed[edit.bIndex].teacherId = ta;
      }
    } else if (edit.type === 'swap') {
      if (badIndex(edit.aIndex) || badIndex(edit.bIndex)) errors.push('حصة غير موجودة');
      else {
        var a = proposed[edit.aIndex], b = proposed[edit.bIndex];
        var d = a.day, p = a.period; a.day = b.day; a.period = b.period; b.day = d; b.period = p;
      }
    } else if (edit.type === 'changeTeacher') {
      if (badIndex(edit.cellIndex)) errors.push('حصة غير موجودة');
      else if (!teacherById(state, edit.teacherId)) errors.push('معلم غير معروف: ' + edit.teacherId);
      else proposed[edit.cellIndex].teacherId = edit.teacherId;
    } else if (edit.type === 'addLesson') {
      var t = teacherById(state, edit.teacherId);
      if (!t) errors.push('معلم غير معروف: ' + edit.teacherId);
      else if (!edit.classId) errors.push('شعبة غير معروفة');
      else proposed.push({
        day: edit.day, period: edit.period, classId: String(edit.classId),
        subject: resolveSubject(edit.subject || arr(t.subjects)[0] || t.dept || '',
          thirdLanguageOf(state)),
        teacherId: t.id
      });
    } else errors.push('نوع تعديل غير معروف: ' + edit.type);
    if (!errors.length)
      errors = sectionAssignmentErrors(state, original, proposed);
    var ok = errors.length === 0;
    return { ok: ok, errors: errors, cells: ok ? proposed : original,
      conflicts: ok ? timetableConflicts(state, proposed) : timetableConflicts(state) };
  }

  /*
   * generationMetrics(state, cells) — fairness diagnostics for a generated
   * timetable: longest consecutive run per teacher/day, Friday (short day)
   * load spread, zero-load short days, full days without a break.
   */
  /*
   * dayLoadTargets(total, ppd, fridayWant) — a teacher's fair load per
   * day: days share the weekly total in proportion to their length.
   * Friday (the short day) targets fridayWant when the fridayFill
   * constraint asks for 2/3/4 Friday lessons for this load; without it
   * Friday targets half a normal day clamped to 1–2. The remainder
   * spreads over the other days, so a fuller Friday relaxes them.
   */
  function dayLoadTargets(total, ppd, fridayWant, availableDays) {
    var days = arr(ppd).map(function (x) { return num(x); });
    var totalSlots = days.reduce(function (a, b) { return a + b; }, 0) || 36;
    var positive = days.filter(function (x) { return x > 0; });
    var shortDay = positive.length ? days.indexOf(Math.min.apply(null, positive)) : -1;
    var avail = availableDays && availableDays.length
      ? days.map(function (x, i) {
          return availableDays.indexOf(i) >= 0 ? x : 0;
        }) : days;
    var availSlots = avail.reduce(function (a, b) { return a + b; }, 0) ||
      totalSlots;
    var targets = avail.map(function (x) { return total * x / availSlots; });
    if (shortDay >= 0 && total > 0 && avail[shortDay] > 0 &&
        days[shortDay] < Math.max.apply(null, days)) {
      var fri = fridayWant != null
        ? Math.max(0, Math.min(days[shortDay], num(fridayWant)))
        : Math.min(2, Math.max(1, targets[shortDay]));
      var rest = Math.max(0, total - fri);
      var restSlots = availSlots - avail[shortDay];
      targets = avail.map(function (x, i) {
        return i === shortDay ? fri : (restSlots > 0 ? rest * x / restSlots : 0);
      });
    }
    return targets;
  }
  /* teacherAvailableDays / teacherDayTargets — ONE day-balance
     target definition for the violation counter, the annealer,
     the greedy builder, repair and quality (Claude review 2,
     item 7, verified): a fully freed/delegated day is excluded
     everywhere, so a delegated teacher is never charged a
     dayBalance violation for a day he does not attend, and the
     optimiser and the counter judge the same targets. A day is
     available when at least one slot is open for at least one of
     the teacher's subjects. */
  function teacherAvailableDays(state, teacher, ppd, subjectsOpt) {
    var subjects = arr(subjectsOpt).length
      ? arr(subjectsOpt).map(canonicalSubject)
      : canonicalSubjects(teacher && teacher.subjects);
    if (!subjects.length && teacher && teacher.dept)
      subjects = [canonicalSubject(teacher.dept)];
    if (!subjects.length) subjects = [null];
    var days = [];
    arr(ppd).forEach(function (count, day) {
      for (var period = 1; period <= num(count); period++) {
        var open = subjects.some(function (subject) {
          return !isFreeBlocked(state, teacher, subject, day, period);
        });
        if (open) { days.push(day); break; }
      }
    });
    return days;
  }
  function teacherDayTargets(state, teacher, total, ppd, fridayWant,
      subjectsOpt) {
    return dayLoadTargets(total, ppd, fridayWant,
      teacherAvailableDays(state, teacher, ppd, subjectsOpt));
  }
  function shortDayOf(ppd) {
    var days = arr(ppd).map(function (x) { return num(x); });
    var positive = days.filter(function (x) { return x > 0; });
    if (!positive.length) return -1;
    var min = Math.min.apply(null, positive);
    // Friday is the last shortest day (Ramadan Friday may equal others).
    for (var i = days.length - 1; i >= 0; i--) if (days[i] === min) return i;
    return -1;
  }
  /* teacherFridayDensity(state, teacher, totalLoad, ppd?, subjects?)
     Mahmoud 2026-12-24: Friday eligibility is load AND density on the
     days the teacher actually attends. A teacher freed/delegated two
     full days with 15 lessons over the remaining three days (Friday
     included, a half day) is denser than 20 spread over five days, so
     15 must not be judged by the raw load alone. Density is measured
     on available lesson slots (free conditions removed): the load is
     scaled to a full week, effectiveLoad = load x weekSlots /
     availableSlots. Example: 15 lessons, Tue+Wed free, available
     Mon 8 + Thu 8 + Fri 4 = 20 of 36 slots, effectiveLoad = 27, so
     so among the staff he ranks with the highest density although
     his raw load is only 15.
     A slot counts available when at least one of his subjects may be
     taught there. Friday slots he is freed from cap the want, and a
     fully freed Friday means no Friday want at all. */
  function teacherFridayDensity(state, teacher, totalLoad, ppdOpt, subjectsOpt) {
    var ppd = arr(ppdOpt).length ? ppdOpt : configOf(state).periodsPerDay;
    var totalSlots = ppd.reduce(function (a, b) { return a + num(b); }, 0);
    var t = teacher && typeof teacher === 'object' ? teacher
      : teacherById(state, teacher);
    var subjects = arr(subjectsOpt).length ? canonicalSubjects(subjectsOpt)
      : (t ? canonicalSubjects(arr(t.subjects).length ? t.subjects
          : [t.dept]) : []);
    var shortDay = shortDayOf(ppd);
    var availableSlots = 0, availableDays = 0, fridayAvailable = 0;
    ppd.forEach(function (count, day) {
      var dayAvail = 0;
      for (var period = 1; period <= num(count); period++) {
        var open = !t || !subjects.length
          ? !(t && isFreeBlocked(state, t, null, day, period))
          : subjects.some(function (subject) {
              return !isFreeBlocked(state, t, subject, day, period);
            });
        if (open) dayAvail++;
      }
      availableSlots += dayAvail;
      if (dayAvail > 0) availableDays++;
      if (day === shortDay) fridayAvailable = dayAvail;
    });
    var load = num(totalLoad);
    var effectiveLoad = availableSlots > 0 && totalSlots > 0
      ? load * totalSlots / availableSlots : load;
    return { load: load, effectiveLoad: effectiveLoad,
      availableSlots: availableSlots, totalSlots: totalSlots,
      availableDays: availableDays, fridayAvailable: fridayAvailable };
  }
  var fridayYardCache = new WeakMap();
  /* fridayFillTargets(state, constraint, totals, ppd?, subjectsByTeacher?)
     -> {teacherId: {want, priority, category, categoryLabel, tier,
     subjectWeekly, longDayDensity, fullFreeLongDays,
     attendingLongDays, rank, population, load, effectiveLoad,
     availableSlots, totalSlots, availableDays, fridayAvailable}}
     Mahmoud 2026-12-27 (replacing the relative-thirds rule whose
     wants summed to 69 against Friday capacity 52, so mandatory
     Friday fill failed 13 places by construction): Friday fill is
     a PRIORITY ORDER, not an exact 4 for everyone.
       First priority (want 4): load 26 or more; or a teacher with
       full free/delegation days whose load over his attending long
       days averages more than 5.5 lessons a long day (15 lessons
       attending Mon+Thu+Fri: 15/2 long days = 7.5, so 4 Friday
       lessons relieve his long days; 8 over two long days = 4,
       no such priority).
       Second priority: teachers of a 7/week subject (want 3),
       then a 6/week subject (want 2), then everyone else
       (want 1) — fairness, and no empty Friday except necessity.
     `want` is the floor the priority asks for, never a cap: if 4
     proves impossible the search still tries 3 then 2 (the
     marginal price of each Friday lesson falls by tier and by
     lesson number, fridayShortfallWeight), and exceeding the want
     is never penalised, so daily-subject presence can still take
     a Friday slot. Want is capped by load, available Friday
     slots, and the section-subject pairs he teaches (a maths
     teacher of two sections cannot take 3 Friday lessons without
     repeating a section). Teachers with no load, group teachers,
     and teachers freed all Friday get no Friday want. */
  function fridayFillTargets(state, c, totals, ppdOpt, subjectsByTeacher) {
    var out = {};
    if (!c || !c.enabled || c.priority === 'off') return out;
    var ppd = arr(ppdOpt).length ? ppdOpt : configOf(state).periodsPerDay;
    var shortDay = shortDayOf(ppd);
    // Highest weekly plan count among each teacher's subjects and
    // his section-subject pairs, from the required lessons (the
    // manual sections), never from placed cells.
    // Cached by a cheap signature: fridayFillTargets is called
    // inside search loops and requiredLessons is not free.
    var yardSig = teachersOf(state).map(function (t) {
      return t.id + ':' + arr(t.classes).join(',') + ':' +
        arr(t.subjects).join(',');
    }).join(';') + '|' + JSON.stringify(
      (state.config && (state.config.planBySection ||
        state.config.planByGrade || state.config.plan)) || {}) +
      '|' + arr(state.vacancyMoves).length;
    var yard = fridayYardCache.get(state);
    if (!yard || yard.sig !== yardSig) {
      yard = { sig: yardSig, subjectWeekly: {}, pairs: {} };
      requiredLessons(state).forEach(function (e) {
        if (!e.teacherId) return;
        var tid = String(e.teacherId);
        yard.subjectWeekly[tid] = Math.max(
          yard.subjectWeekly[tid] || 0, num(e.count));
        yard.pairs[tid] = (yard.pairs[tid] || 0) + 1;
      });
      fridayYardCache.set(state, yard);
    }
    var subjectWeekly = yard.subjectWeekly, pairs = yard.pairs;
    var rows = [];
    teachersOf(state).forEach(function (t) {
      var load = num(totals && totals[t.id]);
      if (!(load > 0) || isGroupTeacher(t)) return;
      var subjects = subjectsByTeacher && subjectsByTeacher[t.id]
        ? Object.keys(subjectsByTeacher[t.id]) : null;
      var d = teacherFridayDensity(state, t, load, ppd, subjects);
      if (d.fridayAvailable <= 0) return;
      // Full free/delegation long days and attending long days.
      var subjList = subjects && subjects.length
        ? canonicalSubjects(subjects)
        : canonicalSubjects(arr(t.subjects).length ? t.subjects
            : [t.dept]);
      var fullFreeLong = 0, attendingLong = 0;
      ppd.forEach(function (count, day) {
        if (!num(count) || day === shortDay) return;
        var open = 0;
        for (var p = 1; p <= num(count); p++)
          if (subjList.some(function (subject) {
            return !isFreeBlocked(state, t, subject, day, p);
          })) open++;
        if (open > 0) attendingLong++; else fullFreeLong++;
      });
      var longDensity = attendingLong > 0
        ? load / attendingLong : 0;
      var weekly = subjectWeekly[String(t.id)] || 0;
      var tier, category, label, want;
      if (load >= 26 ||
          (fullFreeLong > 0 && longDensity > 5.5)) {
        tier = 1; category = 'first';
        label = 'أولوية أولى لملء الجمعة'; want = 4;
      } else if (weekly >= 7) {
        tier = 2; category = 'subject7';
        label = 'مادة 7 حصص أسبوعياً'; want = 3;
      } else if (weekly === 6) {
        tier = 3; category = 'subject6';
        label = 'مادة 6 حصص أسبوعياً'; want = 2;
      } else {
        tier = 4; category = 'rest';
        label = 'بقية المعلمين'; want = 1;
      }
      want = Math.min(want, load, d.fridayAvailable,
        num(ppd[shortDay]),
        pairs[String(t.id)] > 0 ? pairs[String(t.id)] : want);
      if (want <= 0) return;
      rows.push({ teacher: t, load: load, density: d, tier: tier,
        category: category, categoryLabel: label, want: want,
        subjectWeekly: weekly, longDayDensity:
          Math.round(longDensity * 100) / 100,
        fullFreeLongDays: fullFreeLong,
        attendingLongDays: attendingLong });
    });
    rows.sort(function (a, b) {
      return a.tier - b.tier || b.load - a.load ||
        b.density.effectiveLoad - a.density.effectiveLoad ||
        String(a.teacher.name).localeCompare(String(b.teacher.name)) ||
        String(a.teacher.id).localeCompare(String(b.teacher.id));
    });
    rows.forEach(function (r, i) {
      out[r.teacher.id] = { want: r.want,
        priority: c.priority || 'optional',
        category: r.category, categoryLabel: r.categoryLabel,
        tier: r.tier, subjectWeekly: r.subjectWeekly,
        longDayDensity: r.longDayDensity,
        fullFreeLongDays: r.fullFreeLongDays,
        attendingLongDays: r.attendingLongDays,
        rank: i + 1, population: rows.length, load: r.load,
        effectiveLoad: Math.round(r.density.effectiveLoad * 10) / 10,
        availableSlots: r.density.availableSlots,
        totalSlots: r.density.totalSlots,
        availableDays: r.density.availableDays,
        fridayAvailable: r.density.fridayAvailable };
    });
    return out;
  }
  /* fridayShortfallWeight(target, atCount?) — marginal price of
     the Friday lesson that takes a teacher from atCount to
     atCount+1 Friday lessons (Mahmoud 2026-12-27): first priority
     dearest at every level, then 7/week, then 6/week, then the
     rest, and each next lesson cheaper than the one before, so
     failing 4 still tries 3 then 2 and nobody is ignored whole.
     Scaled a little by load so fairness inside a tier favours the
     heavier teacher. Without atCount, the price of the last
     lesson below his want. */
  function fridayShortfallWeight(target, atCount) {
    if (!target) return 0;
    var table = { first: [220, 180, 140, 100],
      subject7: [150, 110, 70, 25],
      subject6: [130, 85, 35, 12],
      rest: [110, 55, 20, 6],
      // Legacy categories in saved details, priced as before.
      high: [220, 180, 140, 100], mid: [130, 85, 35, 12],
      low: [110, 55, 20, 6] };
    var row = table[target.category] || table.rest;
    var at = atCount != null ? num(atCount)
      : Math.max(0, num(target.want, 1) - 1);
    at = Math.max(0, Math.min(row.length - 1, at));
    var load = num(target.load) || num(target.effectiveLoad);
    var factor = 0.6 + Math.min(load, 30) / 20;
    return Math.round(row[at] * factor * 10) / 10;
  }
  // Sum of marginal prices from `from` Friday lessons up to `to`.
  function fridayMarginalSum(target, from, to) {
    var sum = 0;
    for (var n = Math.max(0, num(from)); n < num(to); n++)
      sum += fridayShortfallWeight(target, n);
    return sum;
  }
  function fridayShortfallScore(state, cells) {
    var cons = constraintsOf(state).filter(function (c) {
      return c.key === 'fridayFill';
    })[0];
    if (!cons || !cons.enabled || cons.priority === 'off') return 0;
    var ppd = configOf(state).periodsPerDay;
    var shortDay = shortDayOf(ppd);
    if (shortDay < 0) return 0;
    var targets = fridayFillTargets(state, cons,
      requiredTotalsMap(state), ppd);
    var fri = {};
    arr(cells).forEach(function (c) {
      if (!c.formal && c.day === shortDay)
        fri[String(c.teacherId)] = (fri[String(c.teacherId)] || 0) + 1;
    });
    var score = 0;
    Object.keys(targets).forEach(function (tid) {
      var w = targets[tid];
      var want = Math.min(w.want, num(ppd[shortDay]));
      var have = fri[tid] || 0;
      // Below the want: full marginal price. Above it: a third,
      // so extra Friday lessons still go to the higher priority
      // and heavier load first (fairness), never a penalty for
      // exceeding the want.
      if (have < want)
        score += fridayMarginalSum(w, have, want) +
          fridayMarginalSum(w, want, num(ppd[shortDay])) * 0.3;
      else
        score += fridayMarginalSum(w, have,
          num(ppd[shortDay])) * 0.3;
    });
    return Math.round(score * 10) / 10;
  }


  /* fridayFillRepair(state, cells, opts) — deterministic Friday
     repair after annealing (Mahmoud 2026-12-25): Friday fill for
     the highest density comes BEFORE stacking 6, 7 or 8 lessons
     into an ordinary day, except necessity with no alternative.
     Weights alone were too stochastic (rank 1 ended on 2–3 Friday
     lessons, rank 3 on 1–3 across seeds), so this phase swaps a
     below-want teacher's weekday lesson with a
     lower-Friday-priority teacher's Friday lesson for the same section,
     accepting only swaps that create no conflict, no mandatory
     worsening, and with programming-rule worsening (repeats, missing
     daily subjects) at most a quarter of the Friday gain.
     Stacking relief is the point: the moved lesson leaves a
     6–8-lesson ordinary day for Friday. */
  function fridayFillRepair(state, cellsIn, opts) {
    opts = opts || {};
    var cons = constraintsOf(state).filter(function (c) {
      return c.key === 'fridayFill';
    })[0];
    if (!cons || !cons.enabled || cons.priority === 'off')
      return cellsIn;
    var ppd = configOf(state).periodsPerDay;
    var shortDay = shortDayOf(ppd);
    if (shortDay < 0) return cellsIn;
    var cells = arr(cellsIn).map(function (c) {
      return Object.assign({}, c);
    });
    var targets = fridayFillTargets(state, cons,
      requiredTotalsMap(state), ppd);
    if (!Object.keys(targets).length) return cells;
    var changedPenalty = num(opts.changedPenalty);
    var maxSwaps = opts.maxSwaps != null ? num(opts.maxSwaps) : 30;
    function mandatoryCount(list) {
      return constraintViolations(state, list, { details: false })
        .filter(function (v) { return v.priority === 'mandatory'; })
        .reduce(function (a, v) { return a + v.count; }, 0);
    }
    var baseProg = programmingRuleViolations(state, cells).score;
    var baseFri = fridayShortfallScore(state, cells);
    var baseMand = mandatoryCount(cells);
    var baseConf = validateCells(state, cells).length;
    for (var swapN = 0; swapN < maxSwaps; swapN++) {
      var friCount = {}, teacherSlot = {}, csDay = {};
      cells.forEach(function (c) {
        if (c.formal) return;
        teacherSlot[String(c.teacherId) + '|' + c.day + '|' +
          c.period] = 1;
        var k = String(c.classId) + '|' +
          canonicalSubject(c.subject) + '|' + c.day;
        csDay[k] = (csDay[k] || 0) + 1;
        if (c.day === shortDay)
          friCount[String(c.teacherId)] =
            (friCount[String(c.teacherId)] || 0) + 1;
      });
      var best = null;
      cells.forEach(function (a, ai) {
        if (a.formal || a.day === shortDay || a.homeroom) return;
        var ta = targets[String(a.teacherId)];
        if (!ta) return;
        var wantA = Math.min(ta.want, num(ppd[shortDay]));
        if ((friCount[String(a.teacherId)] || 0) >= wantA) return;
        cells.forEach(function (b, bi) {
          if (b.formal || b.day !== shortDay || b.homeroom) return;
          if (String(b.classId) !== String(a.classId)) return;
          if (String(b.teacherId) === String(a.teacherId)) return;
          var tb = targets[String(b.teacherId)];
          // Partner yields only to a higher Friday priority:
          // the marginal gain below must be positive.
          // Never empty a load>=10 teacher's Friday (fixed rule 4).
          if ((friCount[String(b.teacherId)] || 0) <= 1 &&
              tb && num(tb.load) >= 10) return;
          // No new same-section subject repeat on either day.
          if (csDay[String(a.classId) + '|' +
              canonicalSubject(a.subject) + '|' + shortDay]) return;
          if (csDay[String(b.classId) + '|' +
              canonicalSubject(b.subject) + '|' + a.day]) return;
          // Teacher-slot conflicts after the swap.
          if (teacherSlot[String(a.teacherId) + '|' + shortDay +
              '|' + b.period]) return;
          if (teacherSlot[String(b.teacherId) + '|' + a.day +
              '|' + a.period]) return;
          var tA = teacherById(state, a.teacherId);
          var tB = teacherById(state, b.teacherId);
          if (tA && isFreeBlocked(state, tA, a.subject,
              shortDay, b.period)) return;
          if (tB && isFreeBlocked(state, tB, b.subject,
              a.day, a.period)) return;
          var gain = fridayShortfallWeight(ta,
              friCount[String(a.teacherId)] || 0) -
            (tb ? fridayShortfallWeight(tb,
              Math.max(0, (friCount[String(b.teacherId)] || 0) - 1)) *
              ((friCount[String(b.teacherId)] || 0) <=
                Math.min(tb.want, num(ppd[shortDay])) ? 1 : 0.3)
              : 0);
          if (gain <= changedPenalty) return;
          if (!best || gain > best.gain)
            best = { ai: ai, bi: bi, gain: gain };
        });
      });
      if (!best) break;
      // Evaluate the best few by gain with full scores: try the
      // single best first, and only fall through on rejection by
      // re-scanning with that pair excluded via a marker.
      var tried = {};
      var accepted = false;
      for (var attemptN = 0; attemptN < 24 && best; attemptN++) {
        var a2 = cells[best.ai], b2 = cells[best.bi];
        var ad = a2.day, ap = a2.period;
        a2.day = b2.day; a2.period = b2.period;
        b2.day = ad; b2.period = ap;
        var prog = programmingRuleViolations(state, cells).score;
        var fri = fridayShortfallScore(state, cells);
        var mand = mandatoryCount(cells);
        var conf = validateCells(state, cells).length;
        var net = (baseFri - fri) - Math.max(0, prog - baseProg) -
          changedPenalty;
        if (conf <= baseConf && mand <= baseMand &&
            net > 0) {
          baseProg = prog; baseFri = fri; baseMand = mand;
          baseConf = conf; accepted = true; break;
        }
        // Revert and exclude this pair, then rescan for next best.
        var ad2 = a2.day, ap2 = a2.period;
        a2.day = b2.day; a2.period = b2.period;
        b2.day = ad2; b2.period = ap2;
        tried[best.ai + '|' + best.bi] = 1;
        best = null;
        cells.forEach(function (a, ai) {
          if (a.formal || a.day === shortDay || a.homeroom) return;
          var ta = targets[String(a.teacherId)];
          if (!ta) return;
          var wantA = Math.min(ta.want, num(ppd[shortDay]));
          if ((friCount[String(a.teacherId)] || 0) >= wantA) return;
          cells.forEach(function (b, bi) {
            if (tried[ai + '|' + bi]) return;
            if (b.formal || b.day !== shortDay || b.homeroom) return;
            if (String(b.classId) !== String(a.classId)) return;
            if (String(b.teacherId) === String(a.teacherId)) return;
            var tb = targets[String(b.teacherId)];
            // Partner yields only to a higher Friday priority.
            if ((friCount[String(b.teacherId)] || 0) <= 1 &&
                tb && num(tb.load) >= 10) return;
            if (csDay[String(a.classId) + '|' +
                canonicalSubject(a.subject) + '|' + shortDay]) return;
            if (csDay[String(b.classId) + '|' +
                canonicalSubject(b.subject) + '|' + a.day]) return;
            if (teacherSlot[String(a.teacherId) + '|' + shortDay +
                '|' + b.period]) return;
            if (teacherSlot[String(b.teacherId) + '|' + a.day +
                '|' + a.period]) return;
            var tA = teacherById(state, a.teacherId);
            var tB = teacherById(state, b.teacherId);
            if (tA && isFreeBlocked(state, tA, a.subject,
                shortDay, b.period)) return;
            if (tB && isFreeBlocked(state, tB, b.subject,
                a.day, a.period)) return;
            var gain = fridayShortfallWeight(ta,
                friCount[String(a.teacherId)] || 0) -
              (tb ? fridayShortfallWeight(tb,
                Math.max(0,
                  (friCount[String(b.teacherId)] || 0) - 1)) *
                ((friCount[String(b.teacherId)] || 0) <=
                  Math.min(tb.want, num(ppd[shortDay])) ? 1 : 0.3)
                : 0);
            if (gain <= changedPenalty) return;
            if (!best || gain > best.gain)
              best = { ai: ai, bi: bi, gain: gain };
          });
        });
      }
      if (!accepted) break;
    }
    return cells;
  }


  /* dailySubjectRepair(state, cells, opts) — deterministic
     graduated daily presence (Mahmoud 2026-12-26): weights alone
     left the 7/week subject absent Friday for several sections
     while lower-count subjects held Friday slots. This phase
     swaps a doubled weekday lesson of a missing 7/6/5 subject
     (strongest weekly count first, whatever the subject's name)
     with a same-section lesson of a lower weekly count on the
     missing day, accepting only swaps that improve the
     programming score with no new conflict and no mandatory
     worsening. Other subjects keep Friday whenever the swap
     does not pay. */
  function dailySubjectRepair(state, cellsIn, opts) {
    opts = opts || {};
    var cells = arr(cellsIn).map(function (c) {
      return Object.assign({}, c);
    });
    if (!cells.length) return cells;
    var planWeekly = planWeeklyMap(state);
    var changedPenalty = num(opts.changedPenalty);
    var maxSwaps = opts.maxSwaps != null ? num(opts.maxSwaps) : 40;
    function mandatoryCount(list) {
      return constraintViolations(state, list, { details: false })
        .filter(function (v) { return v.priority === 'mandatory'; })
        .reduce(function (a, v) { return a + v.count; }, 0);
    }
    // Friday shortfall counts in the acceptance score: this
    // phase runs after fridayFillRepair and used to steal a
    // first-priority teacher's Friday lesson for a 5/week
    // subject's daily presence (prog gain 60, Friday cost
    // unpriced), undoing the Friday fill (audit 2026-12-27).
    // At scale 1 a tier-1 Friday lesson (~190-418) outweighs
    // daily-5 (60) and daily-6 (110) but not daily-7 (420).
    function dailyScore(list) {
      return programmingRuleViolations(state, list).score +
        fridayShortfallScore(state, list);
    }
    var baseScore = dailyScore(cells);
    var baseMand = mandatoryCount(cells);
    var baseConf = validateCells(state, cells).length;
    for (var swapN = 0; swapN < maxSwaps; swapN++) {
      var prog = programmingRuleViolations(state, cells);
      var missing = prog.missingDailyDetails.slice().sort(function (a, b) {
        return b.weekly - a.weekly;
      });
      if (!missing.length) break;
      var csDay = {}, teacherSlot = {};
      cells.forEach(function (c) {
        if (c.formal) return;
        var k = String(c.classId) + '|' +
          canonicalSubject(c.subject) + '|' + c.day;
        csDay[k] = (csDay[k] || 0) + 1;
        teacherSlot[String(c.teacherId) + '|' + c.day + '|' +
          c.period] = 1;
      });
      var best = null;
      missing.forEach(function (m) {
        cells.forEach(function (a, ai) {
          if (a.formal || a.homeroom) return;
          if (String(a.classId) !== String(m.classId) ||
              canonicalSubject(a.subject) !==
                canonicalSubject(m.subject) ||
              a.day === m.day) return;
          // Removing a must not open a new missing day.
          if ((csDay[String(a.classId) + '|' +
              canonicalSubject(a.subject) + '|' + a.day] || 0) < 2)
            return;
          cells.forEach(function (b, bi) {
            if (b.formal || b.homeroom || b.day !== m.day) return;
            if (String(b.classId) !== String(a.classId)) return;
            if (String(b.teacherId) === String(a.teacherId)) return;
            var bWeekly = planWeekly[String(b.classId) + '|' +
              canonicalSubject(b.subject)] || 0;
            // Only a lower weekly count yields its day.
            if (bWeekly >= m.weekly) return;
            if (teacherSlot[String(a.teacherId) + '|' + b.day +
                '|' + b.period]) return;
            if (teacherSlot[String(b.teacherId) + '|' + a.day +
                '|' + a.period]) return;
            var tA = teacherById(state, a.teacherId);
            var tB = teacherById(state, b.teacherId);
            if (tA && isFreeBlocked(state, tA, a.subject,
                b.day, b.period)) return;
            if (tB && isFreeBlocked(state, tB, b.subject,
                a.day, a.period)) return;
            var ad = a.day, ap = a.period;
            a.day = b.day; a.period = b.period;
            b.day = ad; b.period = ap;
            var score = dailyScore(cells);
            var mand = null, conf = null;
            if (score < baseScore - changedPenalty &&
                (!best || score < best.score)) {
              mand = mandatoryCount(cells);
              conf = validateCells(state, cells).length;
            }
            var bd = a.day, bp = a.period;
            a.day = b.day; a.period = b.period;
            b.day = bd; b.period = bp;
            if (mand == null || conf > baseConf || mand > baseMand)
              return;
            best = { ai: ai, bi: bi, score: score,
              mand: mand, conf: conf };
          });
        });
      });
      if (!best) break;
      var x = cells[best.ai], y = cells[best.bi];
      var xd = x.day, xp = x.period;
      x.day = y.day; x.period = y.period;
      y.day = xd; y.period = xp;
      baseScore = best.score; baseMand = best.mand;
      baseConf = best.conf;
    }
    return cells;
  }

  /* fridayFillWant(constraint, totalLoad, ctx?) — one teacher's
     Friday want by the 2026-12-27 priority order. ctx is either
     {target} from fridayFillTargets, or {state, teacher, totals,
     ppd, subjectsByTeacher} to classify first (subject weekly
     count and full free days need the state), so without ctx
     there is no want. */
  function fridayFillWant(c, totalLoad, ctx) {
    if (!c || !c.enabled || c.priority === 'off') return null;
    if (ctx && ctx.target) return ctx.target;
    if (ctx && ctx.state && ctx.totals && ctx.teacher) {
      var targets = fridayFillTargets(ctx.state, c, ctx.totals, ctx.ppd,
        ctx.subjectsByTeacher);
      var tid = ctx.teacher && typeof ctx.teacher === 'object'
        ? ctx.teacher.id : ctx.teacher;
      return targets[tid] || null;
    }
    return null;
  }
  // Friday target for day-balance/generation: the relative-density
  // want when classified, else the proportional 1–2.
  function fridayTargetFor(consByKey, totalLoad, ppd, ctx) {
    var w = fridayFillWant(consByKey && consByKey.fridayFill, totalLoad,
      ctx);
    if (w) return Math.min(w.want, num(ppd[shortDayOf(ppd)]));
    return null;
  }

  function generationMetrics(state, cells) {
    var ppd = configOf(state).periodsPerDay;
    var totalSlots = ppd.reduce(function (a, b) { return a + num(b); }, 0) || 36;
    var td = {}, tp = {}, totals = {};
    arr(cells).forEach(function (c) {
      if (c.formal) return;
      var k = c.teacherId + '|' + c.day;
      td[k] = (td[k] || 0) + 1;
      (tp[k] = tp[k] || []).push(c.period);
      totals[c.teacherId] = (totals[c.teacherId] || 0) + 1;
    });
    var maxRun = 0, longRuns = 0, noBreakDays = 0;
    Object.keys(tp).forEach(function (k) {
      var ps = tp[k].slice().sort(function (a, b) { return a - b; });
      var run = 1;
      for (var i = 1; i < ps.length; i++) {
        run = ps[i] === ps[i - 1] + 1 ? run + 1 : 1;
        if (run > maxRun) maxRun = run;
        if (run >= 4) longRuns++;
      }
      if (ps.length > maxRun) maxRun = Math.max(maxRun, Math.min(ps.length, 1));
      var day = Number(k.split('|')[1]);
      if (num(ppd[day]) >= 6 && ps.length >= num(ppd[day])) noBreakDays++;
    });
    var shortDay = ppd.indexOf(Math.min.apply(null, ppd.filter(function (x) { return num(x) > 0; })));
    var shortLoads = teachersOf(state).filter(function (t) { return totals[t.id] > 0; })
      .map(function (t) { return td[t.id + '|' + shortDay] || 0; });
    var active = teachersOf(state).filter(function (t) { return totals[t.id] > 0; });
    var dev = 0, dayDev = 0, dayCount = 0;
    active.forEach(function (t) {
      var targets = teacherDayTargets(state, t, totals[t.id], ppd, null);
      dev += Math.abs((td[t.id + '|' + shortDay] || 0) - targets[shortDay]);
      ppd.forEach(function (x, day) {
        if (!num(x)) return;
        dayDev += Math.abs((td[t.id + '|' + day] || 0) - targets[day]);
        dayCount++;
      });
    });
    var shortCells = arr(cells).filter(function (c) { return !c.formal && c.day === shortDay; }).length;
    var zeros = shortLoads.filter(function (x) { return x === 0; }).length;
    return {
      maxRun: maxRun, longRuns: longRuns, noBreakDays: noBreakDays,
      shortDay: shortDay, shortDayLoads: shortLoads,
      shortDayMax: shortLoads.length ? Math.max.apply(null, shortLoads) : 0,
      shortDayZeros: zeros,
      // Zeros beyond what Friday's lesson count makes unavoidable.
      shortDayExcessZeros: Math.max(0, zeros - Math.max(0, active.length - shortCells)),
      shortDayOver2: shortLoads.filter(function (x) { return x > 2; }).length,
      shortDayOnes: shortLoads.filter(function (x) { return x === 1; }).length,
      shortDayTwos: shortLoads.filter(function (x) { return x === 2; }).length,
      shortDayDeviation: Math.round(dev * 100) / 100,
      dayDeviation: Math.round(dayDev * 100) / 100,
      avgDayDeviation: dayCount ? Math.round(dayDev / dayCount * 100) / 100 : 0
    };
  }



  /* ---------- القيود (قيود التوليد): إلزامي / إن أمكن ----------
     Mahmoud picks which constraints are on, each one's priority
     (mandatory / optional) and their order. Mandatory is
     a hard filter during generation (or reported unmet); optional constraints weigh into placement penalty + attempt score by rank.
     Stored in config.constraints — optional, old files get defaults. */
  var CONSTRAINT_DEFS = [
    { key: 'maxConsecutive', label: 'حد الحصص المتتالية للمعلم',
      desc: 'حدّان لأطول سلسلة متتالية: الحد الأول (3 أو 4 أو 5) والحد الثاني (2 أو 3 أو 4 أو 5)، ولكل حد أولويته المستقلة إلزامي أو إن أمكن أو عدم تطبيق، بلا أولوية عامة. أنت من يقرر أولوية كل حد.',
      priority: 'mandatory', value: 4, firstLimitPriority: 'mandatory',
      optionalValue: 3, secondLimitPriority: 'optional' },
    { key: 'fridayFill', label: 'أولوية تعبئة الجمعة للأعلى كثافة',
      desc: 'تعبئة الجمعة أولويات لا أربع حصص إلزاماً للجميع (محمود 2026-12-27): الأولوية الأولى أربع حصص لمن نصابه 26 فأعلى، ولمن عنده تفريغ أو انتداب أيام كاملة وزادت كثافة حصصه في أيامه الطويلة التي يداومها عن متوسط 5.5 حصة في اليوم الطويل، مثل 15 حصة يداوم الاثنين والخميس والجمعة فكثافته 15 ÷ 2 = 7.5 فيأخذ أربع جمعة تريّح يوميه الطويلين. والأولوية الثانية لمعلمي مادة سبع حصص أسبوعياً ثلاث حصص، ثم مادة ست حصص حصتان، ثم بقية المعلمين حصة، عدلاً ولا جمعة فارغة إلا للضرورة. وإن تعذرت الأربع حاول البرنامج الثلاث ثم الحصتين، ولا يتجاهل المعلم كلياً عند الفشل، وتجاوز المطلوب لا يعاقب عليه حتى تبقى حصة المادة اليومية ممكنة. من كان مفرغاً يوم الجمعة كله لا تطلب له حصص جمعة. أولوية واحدة للقيد كله تحددها أنت: إلزامي أو إن أمكن أو عدم تطبيق.',
      priority: 'optional' },
    { key: 'minDailyFree', label: 'أقل عدد فراغ في اليوم للمعلم',
      desc: 'في كل يوم عدا الجمعة لا تقل حصص الفراغ للمعلم، أي حصص اليوم التي لا يدرّس فيها، عن العدد الذي تختاره: حصة أو حصتين أو ثلاث. الجمعة مستثناة من هذا القيد أصلاً بأي عدد وأي أولوية، فلا يمنع أربع حصص جمعة للأعلى كثافة. أنت من يقرر العدد والأولوية إلزامي أو إن أمكن أو عدم تطبيق.',
      priority: 'optional', value: 1 },
    { key: 'idealDayBalance', label: 'توزيع مثالي على أيام المعلم عدا الجمعة',
      desc: 'فارق حصة أو حصتين بين أعلى يوم وأقل يوم للمعلم من الاثنين إلى الخميس مقبول، والجمعة لا تدخل الحساب أصلاً (محمود 2026-12-27). المخالفة تبدأ من فارق ثلاث حصص فأكثر، وتقليل الفارق أفضل دائماً ويكافأ في التوليد والتقييم حتى داخل المقبول، ففارق حصة خير من فارق حصتين. أيام الانتداب أو التفريغ الكامل لا تدخل الحساب. أنت من يقرر الأولوية إلزامي أو إن أمكن أو عدم تطبيق، وعدم التكديس يبقى أولوية برمجية ثابتة فوقه.',
      priority: 'optional' },
    { key: 'homeroomLessons', label: 'حصة الريادة لرائد الصف في توقيت محدد',
      desc: 'في اليوم والحصة المحددين كل شعبة عند رائد فصلها بمادة الرائد الأولى، والحصة جزء من نصاب تلك المادة للشعبة في الخطة لا مادة منفصلة ولا اقتطاع من مادة أخرى. شعبة بلا رائد أو مادة الرائد ليست في خطتها تُبلَّغ مخالفة صريحة.',
      priority: 'off', day: 0, period: 1 },
    // Mahmoud 2026-12-25: distribution of a section's lessons over
    // the days is settled («قضية مفروغ منها») — a fixed programming
    // priority, never listed among the constraints and never his to
    // set mandatory/optional/off. Same for no stacking a teacher's
    // days. `fixed` entries are filtered out of the constraints UI;
    // saved priorities for them in old files are ignored.
    { key: 'noRepeatSubjectDay', label: 'لا تكرار للمادة للشعبة في اليوم بحسب نصابها',
      desc: 'أولوية برمجية ثابتة لا قيداً يختار أولويته: خمس حصص فأقل لا تتكرر للشعبة في يوم واحد إلا لضرورة كالجمعة أربع حصص والمعلم يعلّم أكثر من أربع شعب أو مفرّغ أياماً معينة. واليومية متدرجة بحسب نصاب المادة في الخطة لا بقوة واحدة: سبع حصص أسبوعياً أولوية كبرى تدرّس كل يوم، ثم ست حصص، ثم خمس حصص إن أمكن، حتى تبقى في الجمعة حصص لبقية المواد أيضاً. وحصتا المادة في يوم متفرقتان بطبيعتهما ما لم تختر المادة في قيد الحصتين المتتاليتين.',
      priority: 'fixed', fixed: true },
    { key: 'dayBalance', label: 'توزيع متناسق على الأيام',
      desc: 'أولوية برمجية ثابتة لا قيداً يختار أولويته: لا تكديس، فلا يوم للمعلم بحصتين وآخر بسبع؛ حصصه موزعة بتناسق على أيام دوامه، ولا جمعة فارغة كلها لمن نصابه عشر حصص فأكثر.',
      priority: 'fixed', fixed: true },
    { key: 'subjectSpread', label: 'انتشار حصص المادة على أيام الأسبوع',
      desc: 'حصص المادة للشعبة منتشرة على الأيام لا مكدسة في يوم أو يومين.',
      priority: 'optional' },
    { key: 'sportLate', label: 'حصص الرياضة بعيدة عن آخر اليوم',
      desc: 'التربية الرياضية لا تقع في آخر حصة أو آخر حصتين من اليوم بحسب الاختيار، خصوصاً في الصيف.',
      priority: 'optional', value: 2 },
    { key: 'doubleLesson', label: 'حصتان متتاليتان للمادة نفسها للشعبة',
      desc: 'الافتراضي البرمجي: حصتا المادة نفسها للشعبة في يوم واحد متفرقتان غير متتاليتين. المواد التي تختارها هنا اختياراً متعدداً من كل المواد، مثل الكمبيوتر أو الرياضيات أو العلوم، توضع حصتاها في اليوم متتاليتين، بأولوية تقررها إلزامي أو إن أمكن أو عدم تطبيق. إن لم تُختر مادة فالتفريق هو الأصل لكل المواد.',
      priority: 'off', subjects: [] },
    { key: 'twoLessonSpread', label: 'تباعد أيام مواد الحصتين بين الشعب',
      desc: 'مادة حصتيها أسبوعياً لا تتركز شعبها في الأيام نفسها؛ شعبة الاثنين والثلاثاء وأخرى الأربعاء والخميس أو الجمعة، حتى لا يختل تركيز خطة الدروس.',
      priority: 'optional' },
    { key: 'subjectTimeFairness', label: 'عدالة أوقات المادة بين الشعب',
      desc: 'لا تكون حصتا مادة شعبة في آخر حصتين دائماً فتتأخر في المنهاج لقلة التركيز؛ أوقات المادة موزعة بعدالة بين الشعب.',
      priority: 'optional' }
  ];
  var CONSTRAINT_DEF_BY_KEY = {};
  CONSTRAINT_DEFS.forEach(function (d) { CONSTRAINT_DEF_BY_KEY[d.key] = d; });
  var CONSTRAINT_PRIORITIES = [
    { value: 'mandatory', label: 'إلزامي' },
    { value: 'optional', label: 'إن أمكن' },
    { value: 'off', label: 'عدم تطبيق' }
  ];
  function validPriority(v, fallback) {
    return v === 'mandatory' || v === 'optional' || v === 'off' ? v : fallback;
  }
  /* normalizeConstraints(raw) — deleted constraint keys and legacy
     sharedRooms in old files are ignored. Order is always: mandatory
     first, then optional (each in its saved relative order, arrows),
     then off last; `order` reflects that fixed grouping. */
  function normalizeConstraints(raw) {
    var list = Array.isArray(raw) ? raw : [];
    var byKey = {};
    list.forEach(function (c) { if (c && c.key) byKey[c.key] = c; });
    var ordered = [];
    list.forEach(function (c) {
      var def = CONSTRAINT_DEF_BY_KEY[c && c.key];
      if (def && ordered.indexOf(def) < 0) ordered.push(def);
    });
    CONSTRAINT_DEFS.forEach(function (d) { if (ordered.indexOf(d) < 0) ordered.push(d); });
    var out = ordered.map(function (def) {
      var c = byKey[def.key] || {};
      // Mahmoud chooses per constraint: إلزامي / إن أمكن / عدم تطبيق.
      // Legacy enabled:false and important/preferred migrate safely.
      var pri = def.fixed ? 'fixed'
        : c.enabled === false || c.priority === 'off' ? 'off'
        : c.priority === 'mandatory' ? 'mandatory'
        : ['optional', 'important', 'preferred'].indexOf(c.priority) >= 0
          ? 'optional' : def.priority;
      var o = { key: def.key, label: def.label, desc: def.desc,
        enabled: pri !== 'off', priority: pri, order: 0,
        fixed: !!def.fixed };
      // Internal only (waive-and-complete clone, never saved): a
      // mandatory constraint that failed is demoted to a strong
      // mitigated weight, never ignored whole (Mahmoud
      // 2026-12-27: failing to avoid a run of 4 must not waive
      // the limit entirely; same for every constraint).
      if (c._mitigated) o._mitigated = true;
      if (c._firstMitigated) o._firstMitigated = true;
      if (c._secondMitigated) o._secondMitigated = true;
      if (def.key === 'maxConsecutive') {
        // Two limits, EACH with its own priority (Mahmoud
        // 2026-12-24: no general priority, he decides each limit).
        // value/firstLimitPriority = الحد الأول, optionalValue/
        // secondLimitPriority = الحد الثاني. Legacy files carry no
        // per-limit priorities: their meaning was first limit
        // mandatory, second إن أمكن, overall off disabling both —
        // migrate exactly that, never silently change a saved file.
        var v = [3, 4, 5].indexOf(num(c.value)) >= 0 ? num(c.value) : def.value;
        var ov = [2, 3, 4, 5].indexOf(num(c.optionalValue)) >= 0
          ? num(c.optionalValue) : null;
        if (ov == null && c.value != null) {
          if (pri === 'optional') { ov = v; v = Math.max(v, 4); }
          else ov = v;
        }
        o.value = v;
        o.optionalValue = ov == null ? def.optionalValue : ov;
        var hasPerLimit = c.firstLimitPriority != null ||
          c.secondLimitPriority != null;
        if (hasPerLimit) {
          // Per-limit choices rule, even over a stale overall
          // priority saved beside them (re-enabling one limit from
          // both-off must work).
          o.firstLimitPriority = validPriority(c.firstLimitPriority,
            def.firstLimitPriority);
          o.secondLimitPriority = validPriority(c.secondLimitPriority,
            def.secondLimitPriority);
        } else if (pri === 'off') {
          o.firstLimitPriority = 'off';
          o.secondLimitPriority = 'off';
        } else {
          o.firstLimitPriority = 'mandatory';
          o.secondLimitPriority = 'optional';
        }
        // Derived only, for ordering/grouping; never shown as a
        // general priority Mahmoud must set.
        o.priority = (o.firstLimitPriority === 'mandatory' ||
            o.secondLimitPriority === 'mandatory') ? 'mandatory'
          : (o.firstLimitPriority === 'optional' ||
            o.secondLimitPriority === 'optional') ? 'optional' : 'off';
        o.enabled = o.priority !== 'off';
      } else if (def.key === 'fridayFill') {
        // Relative density classification, one priority for the whole
        // constraint (Mahmoud 2026-12-24). Legacy files carry three
        // load thresholds with per-tier priorities: the thresholds
        // are dropped, and the strongest saved tier priority becomes
        // the single priority when no general priority was saved.
        if (c.priority == null && c.enabled !== false) {
          var legacy = [c.friday4Priority, c.friday3Priority,
            c.friday2Priority];
          if (legacy.indexOf('mandatory') >= 0) o.priority = 'mandatory';
          else if (legacy.indexOf('optional') >= 0) o.priority = 'optional';
          else if (legacy.indexOf('off') >= 0) o.priority = 'off';
          o.enabled = o.priority !== 'off';
        }
      } else if (def.key === 'homeroomLessons') {
        // Legacy value (1/2 lessons) is ignored: one fixed slot now.
        o.day = Math.max(0, Math.min(4, Math.floor(num(c.day, def.day))));
        o.period = Math.max(1, Math.min(8, Math.floor(num(c.period, def.period))));
      } else if (def.key === 'sportLate') {
        o.value = num(c.value) === 1 ? 1 : 2;
      } else if (def.key === 'minDailyFree') {
        o.value = [1, 2, 3].indexOf(num(c.value)) >= 0
          ? num(c.value) : def.value;
      } else if (def.key === 'doubleLesson') {
        var seen = {};
        // Multi-select over ALL subjects (Mahmoud 2026-12-26):
        // maths + science + computer + ... , no two-subject cap.
        o.subjects = canonicalSubjects(arr(c.subjects)).filter(function (x) {
          if (seen[x]) return false; seen[x] = 1; return true;
        });
      }
      return o;
    });
    var rank = { fixed: 0, mandatory: 1, optional: 2, off: 3 };
    out = out.map(function (o, i) { return { o: o, i: i }; })
      .sort(function (a, b) {
        return rank[a.o.priority] - rank[b.o.priority] || a.i - b.i;
      }).map(function (x) { return x.o; });
    out.forEach(function (o, i) { o.order = i; });
    return out;
  }
  function constraintsOf(state) {
    return normalizeConstraints(state && state.config && state.config.constraints);
  }
  /* Active consecutive limits of a normalized maxConsecutive
     constraint: [{limit, priority, label}] — each limit stands on
     its own priority; off limits do not exist for violations. */
  function maxConsecutiveLimits(c) {
    if (!c) return [];
    return [
      { limit: num(c.value, 4), priority: c.firstLimitPriority,
        label: 'الحد الأول', mitigated: !!c._firstMitigated },
      { limit: num(c.optionalValue, 3), priority: c.secondLimitPriority,
        label: 'الحد الثاني', mitigated: !!c._secondMitigated }
    ].filter(function (x) {
      return x.priority === 'mandatory' || x.priority === 'optional';
    });
  }
  /* maxConsecutiveBands(c, run) -> [{priority, count, limit}]
     Excess of a run over the active limits, banded without double
     counting: the segment above a limit carries the strongest
     priority among the limits it crosses (mandatory beats إن أمكن).
     First 4 mandatory + second 3 optional, run 8: mandatory 4,
     optional 1. First 4 optional + second 3 mandatory, run 8:
     mandatory 5 only. */
  function maxConsecutiveBands(c, run) {
    var limits = maxConsecutiveLimits(c).slice()
      .sort(function (a, b) { return a.limit - b.limit; });
    var bands = [], strongest = null, mitigated = false;
    limits.forEach(function (x, i) {
      if (x.priority === 'mandatory') strongest = 'mandatory';
      else if (!strongest) strongest = 'optional';
      if (x.mitigated) mitigated = true;
      var upper = i + 1 < limits.length ? limits[i + 1].limit : run;
      var count = Math.min(run, upper) - x.limit;
      if (count > 0) {
        var last = bands[bands.length - 1];
        if (last && last.priority === strongest &&
            !!last.mitigated === mitigated) last.count += count;
        else bands.push({ priority: strongest, count: count,
          limit: x.limit, mitigated: mitigated });
      }
    });
    return bands;
  }
  function mandatoryRunLimit(c) {
    var mand = maxConsecutiveLimits(c)
      .filter(function (x) { return x.priority === 'mandatory'; })
      .map(function (x) { return x.limit; });
    return mand.length ? Math.min.apply(null, mand) : null;
  }
  /* constraintProblems(state) -> [Arabic strings]
     Only malformed constraint SETTINGS belong here. A current
     timetable violating a newly chosen constraint is not a save
     error and must never make step 4 «يحتاج مراجعة» without naming
     a setting Mahmoud can fix (2026-12-24). */
  function constraintProblems(state) {
    var problems = [];
    var raw = arr(state && state.config && state.config.constraints);
    var byKey = {};
    raw.forEach(function (c) { if (c && c.key) byKey[c.key] = c; });
    var cons = constraintsOf(state);
    cons.forEach(function (c) {
      var r = byKey[c.key] || {};
      if (c.key === 'maxConsecutive' && c.enabled) {
        if ([3, 4, 5].indexOf(num(r.value, c.value)) < 0)
          problems.push('قيد حد الحصص المتتالية للمعلم: الحد الأول يجب أن يكون 3 أو 4 أو 5 حصص.');
        if ([2, 3, 4, 5].indexOf(num(r.optionalValue, c.optionalValue)) < 0)
          problems.push('قيد حد الحصص المتتالية للمعلم: الحد الثاني يجب أن يكون 2 أو 3 أو 4 أو 5 حصص.');
        [['firstLimitPriority', 'الحد الأول'],
         ['secondLimitPriority', 'الحد الثاني']].forEach(function (f) {
          if (r[f[0]] != null &&
              ['mandatory', 'optional', 'off'].indexOf(r[f[0]]) < 0)
            problems.push('قيد حد الحصص المتتالية للمعلم: أولوية ' + f[1] +
              ' يجب أن تكون إلزامي أو إن أمكن أو عدم تطبيق.');
        });
      } else if (c.key === 'homeroomLessons' && c.enabled) {
        var ppd = configOf(state).periodsPerDay;
        if (c.day < 0 || c.day > 4 || c.period < 1 ||
            c.period > num(ppd[c.day]))
          problems.push('قيد حصة الريادة: التوقيت المحدد (' +
            (CONFIG.DAYS[c.day] || 'يوم غير صالح') + ' الحصة ' + c.period +
            ') خارج حصص ذلك اليوم؛ اختر توقيتاً موجوداً في الأسبوع.');
      } else if (c.key === 'doubleLesson' && c.enabled) {
        if (!arr(c.subjects).length)
          problems.push('قيد الحصتين المتتاليتين مفعّل دون اختيار مادة؛ اختر المواد التي تريد حصتيها متتاليتين، أو اجعله «عدم تطبيق» فيبقى التفريق أصلاً لكل المواد.');
      } else if (c.key === 'sportLate' && c.enabled) {
        if ([1, 2].indexOf(num(r.value, c.value)) < 0)
          problems.push('قيد الرياضة: اختر آخر حصة أو آخر حصتين.');
      } else if (c.key === 'minDailyFree' && c.enabled) {
        if ([1, 2, 3].indexOf(num(r.value, c.value)) < 0)
          problems.push('قيد أقل فراغ يومي: اختر حصة أو حصتين أو ثلاثاً.');
      }
    });
    return problems;
  }
  function constraintWeight(c) {
    // Two-band maxConsecutive limits: the mandatory band is a hard
    // filter / flat penalty
    // elsewhere; this weight steers only the إن أمكن band, so a
    // mandatory first limit must not inflate it (that made the
    // solver sacrifice completeness to avoid run 4).
    var base;
    if (c.key === 'maxConsecutive')
      base = maxConsecutiveLimits(c).some(function (x) {
        return x.mitigated;
      }) ? 2500 : maxConsecutiveLimits(c).some(function (x) {
        return x.priority === 'optional';
      }) ? 40 : 10000;
    else if (c.priority === 'fixed')
      // Fixed programming priorities (Mahmoud 2026-12-25): no-repeat
      // weighs like a mandatory rule in the greedy penalty, day
      // balance strongly but below it; neither is his to switch off.
      base = c.key === 'noRepeatSubjectDay' ? 10000 : 400;
    else base = c.priority === 'mandatory' ? 10000
      : c._mitigated ? 2500 : 40;
    return base * Math.max(0.25, 1 - (c.order || 0) * 0.05); // earlier weighs more
  }
  function hasAdjacentPair(periods) {
    var ps = arr(periods).slice().sort(function (a, b) { return a - b; });
    for (var i = 1; i < ps.length; i++)
      if (ps[i] === ps[i - 1] + 1) return true;
    return false;
  }
  /* repeatExcess(periods, weekly, doubleExempt) — no-repeat excess for
     one class+subject+day. Weekly <=5: one per day, except the ONE
     chosen double-lesson pair per week (doubleExempt day) may sit
     adjacent without violating no-repeat — otherwise a double lesson
     is impossible under mandatory no-repeat. Weekly 6-7: two in a
     day allowed, separated by nature (Mahmoud 2026-12-26) unless
     the subject is chosen for consecutive doubles; adjacency of a
     non-chosen subject is priced/counted separately, not here. */
  function repeatExcess(periods, weekly, doubleExempt) {
    var ps = arr(periods).slice().sort(function (a, b) { return a - b; });
    if (weekly <= 5)
      return Math.max(0, ps.length -
        (doubleExempt && hasAdjacentPair(ps) ? 2 : 1));
    // Mahmoud 2026-12-26 (maths 7/4 Thursday periods 1,3,4): a
    // triple same section+subject in one day is not one excess
    // unit, it is the strongest repeat error — price it double so
    // lightening that day wins over lesser gains.
    if (ps.length > 2) return (ps.length - 2) * 2;
    return 0;
  }
  // Effective weekly plan per class+subject (canonical keys), the
  // yardstick violations must use — placed cells alone misjudge a
  // partly-placed timetable (plan-6 subject with only its double
  // placed looked like a repeat; unplaced Friday lessons vanished).
  function planWeeklyMap(state) {
    var map = {};
    arr(state && state.classes).map(String).forEach(function (cid) {
      var plan = planForClass(state, cid);
      Object.keys(plan).forEach(function (subject) {
        var n = Math.max(0, Math.floor(num(plan[subject])));
        if (n > 0) map[cid + '|' + canonicalSubject(subject)] = n;
      });
    });
    return map;
  }
  function requiredTotalsMap(state) {
    var totals = {};
    requiredLessons(state).forEach(function (e) {
      if (e.teacherId != null)
        totals[String(e.teacherId)] =
          (totals[String(e.teacherId)] || 0) + num(e.count);
    });
    return totals;
  }
  /* doubleExemptDays(csdPeriods, weeklyOf, doubleSubjects) -> {tk: day}
     The first day holding an adjacent pair of a chosen double subject
     (weekly 2-5) is exempt from no-repeat; a second double day is not. */
  function doubleExemptDays(csdPeriods, weeklyOf, doubleSubjects) {
    var out = {};
    if (!arr(doubleSubjects).length) return out;
    Object.keys(csdPeriods).sort().forEach(function (k) {
      var parts = k.split('|');
      var day = Number(parts[parts.length - 1]);
      var tk = parts.slice(0, -1).join('|');
      var subject = parts.slice(1, -1).join('|');
      if (out[tk] != null) return;
      if (doubleSubjects.indexOf(canonicalSubject(subject)) < 0) return;
      var weekly = weeklyOf(parts[0], subject, tk);
      if (weekly < 2 || weekly > 5) return;
      if (hasAdjacentPair(csdPeriods[k])) out[tk] = day;
    });
    return out;
  }
  /* constraintViolations(state, cells) ->
     [{key,label,priority,priorityLabel,count,details:[...]}] for enabled
     constraints only. maxConsecutive and fridayFill may yield two
     entries (mandatory band + optional band). details name the
     teachers/classes involved so messages can name them. */
  function constraintViolations(state, cellsOpt, opts) {
    var wantDetails = !opts || opts.details !== false;
    // opts.cache (redistributeErrors search): yardsticks that only
    // depend on state + the teacher/class/subject multiset, which
    // time swaps never change. Recomputing them per candidate made
    // error redistribution take ~48s on a 468-lesson timetable.
    var cache = (opts && opts.cache) || null;
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) { return !c.formal; });
    var ppd = arr(state && state.config && state.config.periodsPerDay).length
      ? state.config.periodsPerDay : CONFIG.periodsPerDay;
    var cons = cache && cache.cons ? cache.cons
      : constraintsOf(state).filter(function (c) { return c.enabled; });
    if (cache) cache.cons = cons;
    var byKey = cache && cache.byKey ? cache.byKey : {};
    if (!cache || !cache.byKey)
      cons.forEach(function (c) { byKey[c.key] = c; });
    if (cache) cache.byKey = byKey;
    var teacherNames = cache && cache.teacherNames
      ? cache.teacherNames : {};
    if (!cache || !cache.teacherNames)
      teachersOf(state).forEach(function (t) { teacherNames[String(t.id)] = t.name; });
    if (cache) cache.teacherNames = teacherNames;
    var entries = {}, entryList = [];
    function add(key, n, detail, priority) {
      var c = byKey[key];
      if (!c || !(n > 0)) return;
      var pri = priority || c.priority;
      var ek = key + '|' + pri;
      if (!entries[ek]) {
        entries[ek] = { key: key, label: c.label, priority: pri,
          priorityLabel: pri === 'fixed' ? 'أولوية برمجية ثابتة'
            : (CONSTRAINT_PRIORITIES.filter(function (x) {
            return x.value === pri;
          })[0] || {}).label || pri, count: 0, occurrences: 0,
          details: [], detailsTruncated: false, _order: c.order };
        entryList.push(entries[ek]);
      }
      // count = missing/excess units; occurrences = مواضع (one
      // teacher-day / teacher / section per add). They differ
      // whenever one موضع misses by more than one (audit
      // 2026-12-25: «أخفق 47 مرة» was 47 units over 31 موضعاً).
      entries[ek].count += n;
      entries[ek].occurrences++;
      if (detail && wantDetails) {
        if (entries[ek].details.length < 1000) entries[ek].details.push(detail);
        else entries[ek].detailsTruncated = true;
      }
    }
    var tp = {}, td = {}, totals = {}, csd = {}, csTotal = {}, classSlot = {};
    var csCells = {}, subjectDay = {};
    cells.forEach(function (c) {
      var k = c.teacherId + '|' + c.day;
      (tp[k] = tp[k] || []).push(c.period);
      td[k] = (td[k] || 0) + 1;
      totals[c.teacherId] = (totals[c.teacherId] || 0) + 1;
      var ck = c.classId + '|' + c.subject + '|' + c.day;
      (csd[ck] = csd[ck] || []).push(c.period);
      var tk = c.classId + '|' + c.subject;
      csTotal[tk] = (csTotal[tk] || 0) + 1;
      (csCells[tk] = csCells[tk] || []).push(c);
      var canon = canonicalSubject(c.subject);
      var sdk = canon + '|' + c.day;
      subjectDay[sdk] = (subjectDay[sdk] || 0) + 1;
      classSlot[c.classId + '|' + c.day + '|' + c.period] = canon;
    });
    // maxConsecutive: each limit on its own priority; bands carry
    // the strongest priority crossed. Details name teacher, run, day.
    if (byKey.maxConsecutive) {
      var mc = byKey.maxConsecutive;
      Object.keys(tp).forEach(function (k) {
        var parts = k.split('|'), tid = parts.slice(0, -1).join('|');
        var day = Number(parts[parts.length - 1]);
        var ps = tp[k].slice().sort(function (a, b) { return a - b; });
        var run = 1;
        for (var i = 1; i <= ps.length; i++) {
          if (i < ps.length && ps[i] === ps[i - 1] + 1) { run++; continue; }
          maxConsecutiveBands(mc, run).forEach(function (band) {
            add('maxConsecutive', band.count,
              { teacherId: tid, name: teacherNames[String(tid)] || String(tid),
                day: day, dayName: CONFIG.DAYS[day], run: run,
                limit: band.limit, optionalLimit: mc.optionalValue,
                firstLimit: mc.value, secondLimit: mc.optionalValue },
              band.priority);
          });
          run = 1;
        }
      });
    }
    var shortDay = shortDayOf(ppd);
    // Weekly yardsticks come from the plan / required lessons, not
    // from however many cells happen to be placed so far.
    var planWeekly = cache && cache.planWeekly ? cache.planWeekly
      : planWeeklyMap(state);
    if (cache) cache.planWeekly = planWeekly;
    function weeklyOf(classId, subject, tk) {
      var planned = planWeekly[String(classId) + '|' +
        canonicalSubject(subject)];
      return planned > 0 ? planned : (csTotal[tk] || 0);
    }
    var reqTotals = cache && cache.reqTotals ? cache.reqTotals
      : (byKey.dayBalance || byKey.fridayFill)
        ? requiredTotalsMap(state) : {};
    if (cache) cache.reqTotals = reqTotals;
    var loadTids = {};
    Object.keys(totals).forEach(function (tid) { loadTids[tid] = 1; });
    Object.keys(reqTotals).forEach(function (tid) { loadTids[tid] = 1; });
    var loadByTid = {};
    Object.keys(loadTids).forEach(function (tid) {
      loadByTid[tid] = reqTotals[String(tid)] > 0
        ? reqTotals[String(tid)] : (totals[tid] || 0);
    });
    var fridayTargetsV = cache && cache.fridayTargetsV
      ? cache.fridayTargetsV
      : byKey.fridayFill
        ? fridayFillTargets(state, byKey.fridayFill, loadByTid, ppd) : {};
    if (cache) cache.fridayTargetsV = fridayTargetsV;
    var teacherObjById = cache && cache.teacherObjById
      ? cache.teacherObjById : {};
    var subjectsByTidV = cache && cache.subjectsByTidV
      ? cache.subjectsByTidV : {};
    if (!cache || !cache.teacherObjById) {
      teachersOf(state).forEach(function (t) {
        teacherObjById[String(t.id)] = t;
      });
      cells.forEach(function (c) {
        (subjectsByTidV[String(c.teacherId)] =
          subjectsByTidV[String(c.teacherId)] || {})
          [canonicalSubject(c.subject)] = 1;
      });
      if (cache) {
        cache.teacherObjById = teacherObjById;
        cache.subjectsByTidV = subjectsByTidV;
      }
    }
    Object.keys(loadTids).forEach(function (tid) {
      var name = teacherNames[String(tid)] || String(tid);
      var totalLoad = loadByTid[tid];
      if (byKey.dayBalance && cells.length) {
        var targets = cache && cache.dayTargets &&
            cache.dayTargets[tid] ? cache.dayTargets[tid]
          : teacherDayTargets(state,
            teacherObjById[String(tid)] || { id: tid }, totalLoad, ppd,
            fridayTargetFor(byKey, totalLoad, ppd,
              { target: fridayTargetsV[tid] }),
            Object.keys(subjectsByTidV[String(tid)] || {}));
        if (cache) {
          cache.dayTargets = cache.dayTargets || {};
          cache.dayTargets[tid] = targets;
        }
        ppd.forEach(function (x, day) {
          if (!num(x)) return;
          var load = td[tid + '|' + day] || 0;
          var dev = Math.abs(load - targets[day]);
          if (dev > 1) add('dayBalance', Math.ceil(dev - 1),
            { teacherId: tid, name: name, day: day, dayName: CONFIG.DAYS[day],
              load: load, target: Math.round(targets[day] * 10) / 10 });
        });
      }
      if (byKey.fridayFill && cells.length && shortDay >= 0) {
        var w = fridayTargetsV[tid];
        if (w) {
          var want = Math.min(w.want, num(ppd[shortDay]));
          var fri = td[tid + '|' + shortDay] || 0;
          if (fri < want) add('fridayFill', want - fri,
            { teacherId: tid, name: name, load: totalLoad, friday: fri,
              want: want, missing: want - fri,
              category: w.category, categoryLabel: w.categoryLabel,
              tier: w.tier, subjectWeekly: w.subjectWeekly,
              longDayDensity: w.longDayDensity,
              rank: w.rank, population: w.population,
              effectiveLoad: w.effectiveLoad,
              availableSlots: w.availableSlots, totalSlots: w.totalSlots,
              availableDays: w.availableDays },
            w.priority);
        }
      }
    });
    if (byKey.idealDayBalance && cells.length) {
      // Ideal distribution over the teacher's Mon-Thu attending
      // days, Friday ignored entirely (Mahmoud 2026-12-27): a
      // range of 1 or 2 between his fullest and lightest long
      // day is acceptable; the violation starts at range 3,
      // counted in excess units per teacher. Reducing the range
      // is still rewarded in generation scoring (variance term),
      // so range 1 beats range 2 inside the acceptable band.
      Object.keys(loadTids).forEach(function (tid) {
        if (!(loadByTid[tid] > 0)) return;
        var tObj2 = teacherObjById[String(tid)];
        if (tObj2 && isGroupTeacher(tObj2)) return;
        // Attending Mon-Thu days exactly as dayBalance counts
        // them (teacherAvailableDays): a full delegation is
        // stored periods:[] (= whole day), and section/subject
        // scope or several conditions together can also free a
        // whole day — the old teacher-scope/full-periods check
        // counted those days as attending with load 0 and
        // invented mandatory violations (audit bundle C12).
        // Cached per search cache so anneal checkpoints stay fast.
        var idealDaysCache = cache
          ? (cache.idealDays = cache.idealDays || {}) : null;
        var days2 = idealDaysCache && idealDaysCache[tid]
          ? idealDaysCache[tid]
          : teacherAvailableDays(state,
              tObj2 || { id: tid }, ppd,
              Object.keys(subjectsByTidV[String(tid)] || {}))
            .filter(function (d) { return d !== shortDay; });
        if (idealDaysCache) idealDaysCache[tid] = days2;
        if (days2.length < 2) return;
        var loads2 = days2.map(function (d) {
          return td[tid + '|' + d] || 0;
        });
        var range2 = Math.max.apply(null, loads2) -
          Math.min.apply(null, loads2);
        if (range2 > 2) add('idealDayBalance', range2 - 2,
          { teacherId: tid,
            name: teacherNames[String(tid)] || String(tid),
            range: range2,
            dayLoads: days2.map(function (d, i) {
              return { day: d, dayName: CONFIG.DAYS[d],
                load: loads2[i] };
            }) });
      });
    }
    if (byKey.minDailyFree && cells.length) {
      var wantFree = num(byKey.minDailyFree.value, 1);
      Object.keys(loadTids).forEach(function (tid) {
        if (!(loadByTid[tid] > 0)) return;
        var tObj = teacherObjById[String(tid)];
        if (tObj && isGroupTeacher(tObj)) return;
        ppd.forEach(function (count, day) {
          // Friday is exempt from min daily free at any count or
          // priority (Mahmoud 2026-12-26): it must never block
          // 4 Friday lessons for the highest density.
          if (!num(count) || day === shortDay) return;
          var loadD = td[tid + '|' + day] || 0;
          var freeD = num(count) - loadD;
          if (freeD < wantFree) add('minDailyFree', wantFree - freeD,
            { teacherId: tid,
              name: teacherNames[String(tid)] || String(tid),
              day: day, dayName: CONFIG.DAYS[day], load: loadD,
              free: freeD, wantFree: wantFree,
              missingFree: wantFree - freeD });
        });
      });
    }
    var doubleSubjects = byKey.doubleLesson
      ? arr(byKey.doubleLesson.subjects) : [];
    var exemptDays = doubleExemptDays(csd, weeklyOf, doubleSubjects);
    Object.keys(csd).forEach(function (k) {
      var ps = csd[k].slice().sort(function (a, b) { return a - b; });
      var parts = k.split('|');
      var day = Number(parts[parts.length - 1]);
      var tk = parts.slice(0, -1).join('|');
      var classId = parts[0], subject = parts.slice(1, -1).join('|');
      var weekly = weeklyOf(classId, subject, tk);
      var detail = { classId: classId, classLabel: classLabel(classId),
        subject: subject, day: day, dayName: CONFIG.DAYS[day],
        count: ps.length, weekly: weekly };
      var exempt = exemptDays[tk] === day;
      var excess = repeatExcess(ps, weekly, exempt);
      if (excess > 0) add('noRepeatSubjectDay', excess, detail);
      var cap = Math.max(1, Math.ceil(weekly / 5)) + (exempt ? 1 : 0);
      if (ps.length > cap) add('subjectSpread', ps.length - cap, detail);
    });
    var csKeys = {};
    Object.keys(csCells).forEach(function (tk) { csKeys[tk] = 1; });
    Object.keys(planWeekly).forEach(function (tk) { csKeys[tk] = 1; });
    Object.keys(csKeys).forEach(function (tk) {
      var list = csCells[tk] || [];
      var tkParts = tk.split('|');
      var weekly = weeklyOf(tkParts[0], tkParts.slice(1).join('|'), tk);
      var parts = tk.split('|');
      var classId = parts[0], subject = parts.slice(1).join('|');
      if (weekly >= 2 && doubleSubjects.length &&
          doubleSubjects.indexOf(canonicalSubject(subject)) >= 0) {
        var hasDouble = list.some(function (a) {
          return list.some(function (b) {
            return a.day === b.day && b.period === a.period + 1;
          });
        });
        if (!hasDouble) add('doubleLesson', 1,
          { classId: classId, classLabel: classLabel(classId),
            subject: subject, weekly: weekly });
      }
      if (weekly >= 2) {
        var late = list.filter(function (c) {
          return num(ppd[c.day]) >= 6 && c.period >= num(ppd[c.day]) - 1;
        }).length;
        if (late >= 2 && late >= Math.min(weekly, 2))
          add('subjectTimeFairness', late - 1,
            { classId: classId, classLabel: classLabel(classId),
              subject: subject, late: late, weekly: weekly });
      }
    });
    var twoLessonSubjects = cache && cache.twoLessonSubjects
      ? cache.twoLessonSubjects : {};
    if (!cache || !cache.twoLessonSubjects) {
      Object.keys(planWeekly).forEach(function (tk) {
        if (planWeekly[tk] === 2) {
          var subj = tk.split('|').slice(1).join('|');
          twoLessonSubjects[subj] = (twoLessonSubjects[subj] || 0) + 1;
        }
      });
      Object.keys(csTotal).forEach(function (tk) {
        var parts2 = tk.split('|');
        var subj2 = canonicalSubject(parts2.slice(1).join('|'));
        if (csTotal[tk] === 2 && !planWeekly[parts2[0] + '|' + subj2])
          twoLessonSubjects[subj2] = (twoLessonSubjects[subj2] || 0) + 1;
      });
      if (cache) cache.twoLessonSubjects = twoLessonSubjects;
    }
    Object.keys(twoLessonSubjects).forEach(function (subj) {
      var sections = twoLessonSubjects[subj];
      if (sections < 2) return;
      var expected = sections * 2 / 5;
      for (var day = 0; day < 5; day++) {
        var n = subjectDay[subj + '|' + day] || 0;
        if (n > Math.ceil(expected) + 1)
          add('twoLessonSpread', n - Math.ceil(expected) - 1,
            { subject: subj, day: day, dayName: CONFIG.DAYS[day], count: n });
      }
    });
    cells.forEach(function (c) {
      var subj = canonicalSubject(c.subject);
      // Long days only: «last two periods» on 4-period Friday
      // banned half of Friday for PE, though Friday ends mid-
      // morning (Friday audit, Mahmoud 2026-12-26).
      if (subj === 'التربية الرياضية' && byKey.sportLate &&
          num(ppd[c.day]) >= 6 &&
          c.period > num(ppd[c.day]) - num(byKey.sportLate.value, 2))
        add('sportLate', 1,
          { teacherId: c.teacherId,
            name: teacherNames[String(c.teacherId)] || String(c.teacherId),
            classId: String(c.classId), classLabel: classLabel(c.classId),
            day: c.day, dayName: CONFIG.DAYS[c.day], period: c.period });
    });
    if (byKey.homeroomLessons) {
      var home = byKey.homeroomLessons;
      arr(state && state.classes).map(String).forEach(function (cid) {
        var base = { classId: cid, classLabel: classLabel(cid),
          day: home.day, dayName: CONFIG.DAYS[home.day], period: home.period };
        if (home.period > num(ppd[home.day])) {
          add('homeroomLessons', 1, Object.assign({}, base,
            { reason: 'التوقيت المحدد خارج حصص اليوم' }));
          return;
        }
        var teacher = homeroomTeacherForClass(state, cid);
        if (!teacher) {
          add('homeroomLessons', 1, Object.assign({}, base,
            { reason: 'لا رائد صف لهذه الشعبة' }));
          return;
        }
        if (isGroupTeacher(teacher)) {
          // Group-teacher lessons are manual, outside the grid: this
          // can never be fixed by generation, so report it as an
          // invalid assignment (optional), not unfixable mandatory.
          add('homeroomLessons', 1, Object.assign({}, base,
            { teacherId: teacher.id, name: teacher.name,
              subject: homeroomSubjectOf(teacher),
              reason: 'رائد الصف معلم مجموعة وحصصه يدوية خارج الجدول' }),
            'optional');
          return;
        }
        var subject = homeroomSubjectOf(teacher);
        var plan = planForClass(state, cid);
        var inPlan = Object.keys(plan).some(function (x) {
          return canonicalSubject(x) === subject && num(plan[x]) > 0;
        });
        if (!subject || !inPlan) {
          add('homeroomLessons', 1, Object.assign({}, base,
            { teacherId: teacher.id, name: teacher.name, subject: subject,
              reason: 'مادة الرائد الأولى ليست في خطة الشعبة' }));
          return;
        }
        var cell = cells.filter(function (c) {
          return String(c.classId) === cid && c.day === home.day &&
            c.period === home.period;
        })[0];
        if (!cell || String(cell.teacherId) !== String(teacher.id) ||
            canonicalSubject(cell.subject) !== subject)
          add('homeroomLessons', 1, Object.assign({}, base,
            { teacherId: teacher.id, name: teacher.name, subject: subject,
              actualTeacherId: cell ? cell.teacherId : null,
              actualName: cell
                ? (teacherNames[String(cell.teacherId)] || String(cell.teacherId)) : null,
              actualSubject: cell ? cell.subject : null,
              reason: cell ? 'الشعبة ليست عند رائدها بمادته في التوقيت المحدد'
                : 'لا حصة للشعبة في توقيت الريادة المحدد' }));
      });
    }
    var priRank = { fixed: 0, mandatory: 1, optional: 2 };
    return entryList.sort(function (a, b) {
      return a._order - b._order || priRank[a.priority] - priRank[b.priority];
    }).map(function (e) { delete e._order; return e; });
  }

  /* programmingRuleViolations(state, cells?) — Mahmoud 2026-12-25:
     the four settled distribution rules, measured as fixed
     programming priorities, never as constraints he sets:
       1. a subject of 5 weekly lessons or fewer never repeats for a
          section in one day, except necessity: Friday has fewer
          periods than the sections its teacher teaches (4 periods,
          more than 4 sections), or the teacher is freed whole days;
       2. daily presence is graduated by the subject's weekly plan
          count, never one strength for all core subjects (Mahmoud
          2026-12-26, his generated PDF: maths absent Friday for 6
          of 13 sections while lower subjects took Friday slots):
          7/week strongest (maths), then 6/week, then 5/week if
          possible, so Friday still has room for the other
          subjects. A day its teacher is freed whole is exempt;
       3. no stacking: a teacher's attending days are not 2 lessons
          one day and 7 another (range over attending days);
       4. no teacher's Friday is wholly empty unless his load is
          under 10 (a wholly freed Friday is exempt).
     `score` is the single comparison number candidate selection and
     polish acceptance use; necessity repeats weigh far less than
     avoidable ones, so the minimum necessary repeats never make a
     timetable «incomplete». */
  function programmingRuleViolations(state, cellsOpt, opts) {
    // opts.cache (redistributeErrors search): yardsticks that only
    // depend on state, never on the candidate cells — recomputing
    // them per candidate would double the search time on a phone.
    // opts.details === false skips detail objects during the search.
    var cache = (opts && opts.cache) || null;
    var wantDetails = !opts || opts.details !== false;
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) {
      return !c.formal;
    });
    var ppd = configOf(state).periodsPerDay;
    var shortDay = shortDayOf(ppd);
    var planWeekly = cache && cache.progPlanWeekly
      ? cache.progPlanWeekly : planWeeklyMap(state);
    if (cache) cache.progPlanWeekly = planWeekly;
    var csDay = {}, csTotal = {}, csTeacher = {}, td = {}, totals = {};
    var csdPeriods = {};
    cells.forEach(function (c) {
      var tk = String(c.classId) + '|' + canonicalSubject(c.subject);
      csDay[tk + '|' + c.day] = (csDay[tk + '|' + c.day] || 0) + 1;
      (csdPeriods[tk + '|' + c.day] =
        csdPeriods[tk + '|' + c.day] || []).push(c.period);
      csTotal[tk] = (csTotal[tk] || 0) + 1;
      if (c.teacherId != null) csTeacher[tk] = String(c.teacherId);
      td[String(c.teacherId) + '|' + c.day] =
        (td[String(c.teacherId) + '|' + c.day] || 0) + 1;
      totals[String(c.teacherId)] = (totals[String(c.teacherId)] || 0) + 1;
    });
    // Teacher+subject section counts and required totals: the
    // necessity yardsticks come from the assignment, not the cells.
    var yard = cache && cache.progYard;
    if (!yard) {
      yard = { sectionsOf: {}, lessonsOf: {}, reqTotals: {},
        subjectsOf: {}, teacherMap: {}, freed: {}, forced: {},
        availDays: {}, consByKey: null };
      requiredLessons(state).forEach(function (e) {
        if (!e.teacherId) return;
        var subj = canonicalSubject(e.subject);
        var k = String(e.teacherId) + '|' + subj;
        if (num(e.count) <= 5) {
          yard.sectionsOf[k] = (yard.sectionsOf[k] || 0) + 1;
          yard.lessonsOf[k] = (yard.lessonsOf[k] || 0) + num(e.count);
        }
        yard.reqTotals[String(e.teacherId)] =
          (yard.reqTotals[String(e.teacherId)] || 0) + num(e.count);
        (yard.subjectsOf[String(e.teacherId)] =
          yard.subjectsOf[String(e.teacherId)] || {})[subj] = 1;
      });
      teachersOf(state).forEach(function (t) {
        yard.teacherMap[String(t.id)] = t;
      });
      if (cache) cache.progYard = yard;
    }
    var sectionsOf = yard.sectionsOf, lessonsOf = yard.lessonsOf,
      reqTotals = yard.reqTotals, subjectsOf = yard.subjectsOf,
      teacherMap = yard.teacherMap;
    function freedWholeDay(tid, subject, day) {
      var fk = String(tid) + '|' + subject + '|' + day;
      if (yard.freed[fk] != null) return yard.freed[fk];
      var t = teacherMap[String(tid)], out = false;
      if (t && num(ppd[day]) > 0) {
        out = true;
        for (var p = 1; p <= num(ppd[day]); p++)
          if (!isFreeBlocked(state, t, subject, day, p)) {
            out = false; break;
          }
      }
      yard.freed[fk] = out;
      return out;
    }
    function forcedRepeats(tid, subject) {
      // Necessity only when the teacher's lessons in this subject
      // exceed the no-repeat capacity: each day at most one lesson
      // per section and at most the available (not freed) slots.
      // 5 sections x 5 lessons = 25 over capacity 5+5+5+5+4 = 24
      // (Friday 4 periods), or freed whole days shrink capacity.
      // 13 sections / 29 lessons has capacity 36: no necessity.
      if (tid == null) return 0;
      var k = String(tid) + '|' + subject;
      if (yard.forced[k] != null) return yard.forced[k];
      var secs = sectionsOf[k] || 0, lessons = lessonsOf[k] || 0;
      if (!lessons) { yard.forced[k] = 0; return 0; }
      var t = teacherMap[String(tid)], capacity = 0;
      for (var d = 0; d < 5; d++) {
        var avail = num(ppd[d]);
        if (t) {
          avail = 0;
          for (var per = 1; per <= num(ppd[d]); per++)
            if (!isFreeBlocked(state, t, subject, d, per)) avail++;
        }
        capacity += Math.min(secs, avail);
      }
      yard.forced[k] = Math.max(0, lessons - capacity);
      return yard.forced[k];
    }
    if (!yard.consByKey) {
      yard.consByKey = {};
      constraintsOf(state).forEach(function (c) {
        yard.consByKey[c.key] = c;
      });
    }
    var consByKey = yard.consByKey;
    var dbl = consByKey.doubleLesson;
    var exemptDays = doubleExemptDays(csdPeriods, function (cid, subj, tk) {
      return planWeekly[tk] || csTotal[tk] || 0;
    }, dbl && dbl.enabled ? arr(dbl.subjects) : []);
    var repeatExcessN = 0, repeatNecessity = 0, missingDaily = 0;
    var lowRepeatExcess = 0;
    var missingDailyByWeekly = { 5: 0, 6: 0, 7: 0 };
    // Strongest errors only, for the highlight menu (Mahmoud
    // 2026-12-25): avoidable repeats, missing daily subjects,
    // stacking range >= 4, empty Friday at load >= 10. Necessity
    // repeats and mild imbalance never appear there.
    var repeatEvents = [], repeatDetails = [], missingDailyDetails = [],
      stackingDetails = [], fridayEmptyDetails = [];
    // Mahmoud 2026-12-26 notes on his generated PDF: a subject
    // twice for one section on Friday (4 periods only) wastes a
    // core slot, a triple in one day must lighten, and no teacher
    // gets 7 lessons Mon-Thu unless his Friday is full (4).
    var fridayRepeat = 0, fridayRepeatDetails = [],
      tripleDay = 0, tripleDetails = [];
    // Default separation (Mahmoud 2026-12-26): two lessons of one
    // subject for one section in one day sit separated, not
    // consecutive, unless the subject is chosen in the
    // double-lesson constraint. Adjacent pairs of non-chosen
    // subjects are the error, strongest list included.
    var adjacentRepeat = 0, adjacentRepeatDetails = [];
    var dblSubjects = dbl && dbl.enabled
      ? arr(dbl.subjects).map(canonicalSubject) : [];
    var keys = {};
    Object.keys(planWeekly).forEach(function (k) { keys[k] = 1; });
    Object.keys(csTotal).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (tk) {
      var subject = tk.split('|').slice(1).join('|');
      var weekly = planWeekly[tk] > 0 ? planWeekly[tk] : (csTotal[tk] || 0);
      var tid = csTeacher[tk];
      for (var d = 0; d < 5; d++) {
        if (!(num(ppd[d]) > 0)) continue;
        var n = csDay[tk + '|' + d] || 0;
        if (n >= 3) {
          tripleDay += n - 2;
          (wantDetails ? tripleDetails : []).push({ classId: tk.split('|')[0],
            classLabel: classLabel(tk.split('|')[0]),
            subject: subject, teacherId: tid, day: d,
            dayName: CONFIG.DAYS[d], count: n, weekly: weekly,
            periods: (csdPeriods[tk + '|' + d] || []).slice() });
        }
        if (d === shortDay && n > 1 && exemptDays[tk] !== d) {
          fridayRepeat += n - 1;
          (wantDetails ? fridayRepeatDetails : []).push({ classId: tk.split('|')[0],
            classLabel: classLabel(tk.split('|')[0]),
            subject: subject, teacherId: tid, day: d,
            dayName: CONFIG.DAYS[d], count: n, weekly: weekly,
            periods: (csdPeriods[tk + '|' + d] || []).slice() });
        }
        if (n > 1 && dblSubjects.indexOf(subject) < 0) {
          var psAdj = (csdPeriods[tk + '|' + d] || []).slice()
            .sort(function (a, b) { return a - b; });
          var adjPairs = 0;
          for (var ap = 1; ap < psAdj.length; ap++)
            if (psAdj[ap] === psAdj[ap - 1] + 1) adjPairs++;
          if (adjPairs > 0) {
            adjacentRepeat += adjPairs;
            (wantDetails ? adjacentRepeatDetails : []).push({ classId: tk.split('|')[0],
              classLabel: classLabel(tk.split('|')[0]),
              subject: subject, teacherId: tid, day: d,
              dayName: CONFIG.DAYS[d], count: n, weekly: weekly,
              periods: psAdj });
          }
        }
        // Highlight error thresholds (Mahmoud 2026-12-27): the
        // repeat error shows for a 5/week subject repeated twice
        // or more in a day, and a 6 or 7/week subject three times
        // or more. A lighter subject repeated still costs in the
        // generation score (fixed no-repeat rule) but is not
        // dressed as this error.
        if (weekly < 5 && n > 1) {
          lowRepeatExcess += repeatExcess(
            csdPeriods[tk + '|' + d] || [], weekly,
            exemptDays[tk] === d);
        }
        if (weekly === 5 && n > 1) {
          var excess = repeatExcess(csdPeriods[tk + '|' + d] || [],
            weekly, exemptDays[tk] === d);
          if (excess > 0)
            repeatEvents.push({ classId: tk.split('|')[0],
              classLabel: classLabel(tk.split('|')[0]),
              subject: subject, teacherId: tid, day: d,
              dayName: CONFIG.DAYS[d], count: n, weekly: weekly,
              excess: excess });
        }
        // Mahmoud 2026-12-26: core subjects are daily as a
        // graduated priority by weekly count (7 strongest, then
        // 6, then 5 if possible), not forced daily at one
        // strength. The one
        // impossibility: a teacher of more than 4 sections cannot
        // give the fifth section Friday (4 periods), so a Friday
        // miss for weekly-5 is exempt then; Mon-Thu never is.
        if (weekly === 5 && n === 0 && !freedWholeDay(tid, subject, d) &&
            !(d === shortDay &&
              (sectionsOf[String(tid) + '|' + subject] || 0) > 4)) {
          missingDaily++; missingDailyByWeekly[5]++;
          (wantDetails ? missingDailyDetails : []).push({ classId: tk.split('|')[0],
            classLabel: classLabel(tk.split('|')[0]),
            subject: subject, teacherId: tid, day: d,
            dayName: CONFIG.DAYS[d], weekly: weekly });
        }
        if (weekly >= 6) {
          if (n === 0 && !freedWholeDay(tid, subject, d)) {
            missingDaily++; missingDailyByWeekly[Math.min(weekly, 7)]++;
            (wantDetails ? missingDailyDetails : []).push({ classId: tk.split('|')[0],
              classLabel: classLabel(tk.split('|')[0]),
              subject: subject, teacherId: tid, day: d,
              dayName: CONFIG.DAYS[d], weekly: weekly });
          }
          var ex2 = repeatExcess(csdPeriods[tk + '|' + d] || [],
            weekly, false);
          if (ex2 > 0) {
            repeatExcessN += ex2;
            (wantDetails ? repeatDetails : []).push({ classId: tk.split('|')[0],
              classLabel: classLabel(tk.split('|')[0]),
              subject: subject, teacherId: tid, day: d,
              dayName: CONFIG.DAYS[d], count: n, weekly: weekly,
              excess: ex2 });
          }
        }
      }
    });
    // Only the forced count per teacher+subject is necessity;
    // repeats beyond it are avoidable and shown in the highlight.
    var forcedLeft = {};
    repeatEvents.forEach(function (e) {
      var fk = String(e.teacherId) + '|' + e.subject;
      if (forcedLeft[fk] == null)
        forcedLeft[fk] = forcedRepeats(e.teacherId, e.subject);
      var nec = Math.min(e.excess, forcedLeft[fk]);
      forcedLeft[fk] -= nec;
      repeatNecessity += nec;
      if (e.excess > nec) {
        repeatExcessN += e.excess - nec;
        (wantDetails ? repeatDetails : []).push(e);
      }
    });
    var stackingTeachers = 0, stackingExcess = 0, maxDayRange = 0;
    var fridayEmpty = 0;
    var heavyDayBeforeFriday = 0, heavyDayDetails = [];
    teachersOf(state).forEach(function (t) {
      if (isGroupTeacher(t)) return;
      var load = reqTotals[String(t.id)] > 0
        ? reqTotals[String(t.id)] : (totals[String(t.id)] || 0);
      if (!load) return;
      var subjects = Object.keys(subjectsOf[String(t.id)] || {});
      var days = yard.availDays[String(t.id)] ||
        (yard.availDays[String(t.id)] = teacherAvailableDays(state, t,
          ppd, subjects.length ? subjects : null));
      // Stacking range over Mon-Thu attending days only: Friday
      // is a 4-period day, naturally lighter, and counting it
      // here read every full Friday as a light day beside a
      // 7-lesson weekday (Friday audit, Mahmoud 2026-12-26).
      var stackDays = days.filter(function (d) {
        return d !== shortDay;
      });
      if (stackDays.length > 1) {
        var loads = stackDays.map(function (d) {
          return td[String(t.id) + '|' + d] || 0;
        });
        var range = Math.max.apply(null, loads) -
          Math.min.apply(null, loads);
        if (range > maxDayRange) maxDayRange = range;
        if (range >= 4) {
          stackingTeachers++;
          (wantDetails ? stackingDetails : []).push({ teacherId: String(t.id),
            name: t.name, load: load, range: range,
            dayLoads: stackDays.map(function (d, i) {
              return { day: d, dayName: CONFIG.DAYS[d],
                load: loads[i] };
            }) });
        }
        stackingExcess += Math.max(0, range - 3);
      }
      if (load >= 10 && shortDay >= 0 &&
          days.indexOf(shortDay) >= 0 &&
          !(td[String(t.id) + '|' + shortDay] > 0)) {
        fridayEmpty++;
        (wantDetails ? fridayEmptyDetails : []).push({ teacherId: String(t.id),
          name: t.name, load: load, day: shortDay,
          dayName: CONFIG.DAYS[shortDay] });
      }
      // Mahmoud 2026-12-26: 7 lessons Mon-Thu only once Friday is
      // full (4). A freed Friday therefore caps Mon-Thu at 6.
      if (shortDay >= 0 && num(ppd[shortDay]) === 4 &&
          (td[String(t.id) + '|' + shortDay] || 0) < 4) {
        for (var hd = 0; hd < 5; hd++) {
          if (hd === shortDay || !(num(ppd[hd]) >= 8)) continue;
          var hLoad = td[String(t.id) + '|' + hd] || 0;
          if (hLoad >= 7) {
            heavyDayBeforeFriday += hLoad - 6;
            (wantDetails ? heavyDayDetails : []).push({ teacherId: String(t.id),
              name: t.name, load: load, day: hd,
              dayName: CONFIG.DAYS[hd], dayLoad: hLoad,
              friday: td[String(t.id) + '|' + shortDay] || 0 });
          }
        }
      }
    });
    // Graduated daily weights: one missing 7/week day outweighs
    // two missing 6/week days, which outweigh three missing
    // 5/week days, so Friday is yielded to other subjects before
    // maths loses its day (Mahmoud 2026-12-26).
    var score = repeatExcessN * 230 + lowRepeatExcess * 230 +
      repeatNecessity * 20 +
      missingDailyByWeekly[7] * 420 + missingDailyByWeekly[6] * 110 +
      missingDailyByWeekly[5] * 60 +
      stackingExcess * 30 + fridayEmpty * 80 +
      fridayRepeat * 150 + tripleDay * 1000 +
      heavyDayBeforeFriday * 120 + adjacentRepeat * 230;
    return { repeatExcess: repeatExcessN,
      lowRepeatExcess: lowRepeatExcess,
      repeatNecessity: repeatNecessity,
      repeatTotal: repeatExcessN + repeatNecessity,
      missingDaily: missingDaily,
      missingDailyByWeekly: missingDailyByWeekly,
      stackingTeachers: stackingTeachers,
      stackingExcess: stackingExcess, maxDayRange: maxDayRange,
      fridayEmpty: fridayEmpty, score: score,
      fridayRepeat: fridayRepeat,
      fridayRepeatDetails: fridayRepeatDetails,
      tripleDay: tripleDay, tripleDetails: tripleDetails,
      heavyDayBeforeFriday: heavyDayBeforeFriday,
      heavyDayDetails: heavyDayDetails,
      adjacentRepeat: adjacentRepeat,
      adjacentRepeatDetails: adjacentRepeatDetails,
      repeatDetails: repeatDetails,
      missingDailyDetails: missingDailyDetails,
      stackingDetails: stackingDetails,
      fridayEmptyDetails: fridayEmptyDetails };
  }

  /* ---------- generation fingerprint (Mahmoud 2026-12-23) ----------
     Any edit in the steps before generation means «a new timetable
     will be generated»: the current timetable must not be judged
     against the new plan/constraints as an invalid error. At
     generation the UI stores timetable.generationFingerprint — a
     hash of every generation input (classes, plan, constraints,
     teachers with their manual sections, free conditions, vacancy
     cover). When the current fingerprint differs, the timetable is
     stale: calm notice «يحتاج توليد جديد ليتناسب مع الشروط والقيود
     الجديدة», step 6 hides the edit grid (the saved timetable is
     NOT deleted), the review tab keeps showing it with the notice.
     Old files without a fingerprint are never stale (no hiding).
     Teacher names / ranking / target load are not generation
     inputs, so renaming a teacher never stales the timetable. */
  var STALE_NOTICE = 'يحتاج توليد جديد ليتناسب مع الشروط والقيود الجديدة';
  function stableStringify(v) {
    if (v == null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v))
      return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(v[k]);
    }).join(',') + '}';
  }
  function generationFingerprint(state) {
    // Normalized generation inputs ONLY: edits generation never reads
    // (vacancyEligible, formalLessons, role basic-vs-delegated, free
    // reason text/id, off-constraint params, cellMovedCount) must not
    // stale the timetable, and equivalent spellings (null maxLoad vs
    // the config max, "3" vs 3, empty days vs all days) must hash
    // alike. Real inputs (effective per-class plan, enabled
    // constraints + params + relative order, manual sections,
    // subjects, homeroom, free scope, classes, mode/periods,
    // effective max, pins, net cover moves, vacancy) still stale.
    var cfg = configOf(state);
    var third = thirdLanguageOf(state);
    function dedupSort(list) {
      var seen = {}, out = [];
      list.forEach(function (x) {
        if (!seen[x]) { seen[x] = 1; out.push(x); }
      });
      return out.sort();
    }
    function numList(list, fallback) {
      var vals = arr(list).map(function (x) { return Math.floor(num(x)); });
      if (!vals.length) vals = fallback.slice();
      return dedupSort(vals).sort(function (a, b) { return a - b; });
    }
    var classes = dedupSort(arr(state && state.classes).map(String));
    var weekly = planWeeklyMap(state);
    var effectivePlan = classes.map(function (cid) {
      var row = {};
      Object.keys(weekly).forEach(function (k) {
        var parts = k.split('|');
        if (parts[0] === cid) row[parts.slice(1).join('|')] = weekly[k];
      });
      return [cid, row];
    });
    var enabledCons = cfg.constraints.filter(function (c) {
      return c.enabled;
    });
    var vacancy = null;
    var rawVacancy = (state && state.vacancy) || {};
    if (rawVacancy.subject) {
      var allocations = {};
      Object.keys(rawVacancy.allocations || {}).forEach(function (tid) {
        var n = Math.floor(num(rawVacancy.allocations[tid]));
        if (n > 0) allocations[String(tid)] = n;
      });
      if (Object.keys(allocations).length) vacancy = {
        subject: resolveSubject(rawVacancy.subject, third),
        allocations: allocations,
        classes: dedupSort(arr(rawVacancy.classes).map(String)) };
    }
    var pins = {};
    var rawPins = lessonAssignmentsOf(state);
    Object.keys(rawPins).forEach(function (k) {
      var dist = rawPins[k];
      if (!dist || typeof dist !== 'object') return;
      var parts = k.split('|');
      var key = parts[0] + '|' +
        resolveSubject(parts.slice(1).join('|'), third);
      var out = {};
      Object.keys(dist).forEach(function (tid) {
        out[String(tid)] = Math.max(0, Math.floor(num(dist[tid])));
      });
      if (Object.keys(out).length) pins[key] = out;
    });
    var inputs = {
      classes: classes,
      mode: cfg.mode,
      periodsPerDay: arr(cfg.periodsPerDay).map(function (x) {
        return num(x);
      }),
      effectivePlan: effectivePlan,
      constraints: enabledCons.map(function (c, i) {
        var o = { key: c.key, priority: c.priority, order: i };
        ['value', 'optionalValue', 'firstLimitPriority',
         'secondLimitPriority', 'day', 'period',
         'day', 'period']
          .forEach(function (f) {
            if (c[f] != null) o[f] = c[f];
          });
        if (c.subjects != null)
          o.subjects = arr(c.subjects).slice().sort();
        return o;
      }),
      teachers: teachersOf(state).map(function (t) {
        var seenSubj = {}, subjects = [];
        arr(t.subjects).forEach(function (x) {
          var r = resolveSubject(x, third);
          if (r && !seenSubj[r]) { seenSubj[r] = 1; subjects.push(r); }
        });
        return { id: String(t.id),
          subjects: subjects,
          dept: resolveSubject(t.dept || '', third),
          classes: dedupSort(arr(t.classes).map(String)),
          maxLoad: effectiveMax(state, t),
          group: isGroupTeacher(t),
          homeroom: normalizeHomeroomClass(t.homeroom || t.classTeacherOf,
            arr(state && state.classes)) };
      }).sort(function (a, b) { return a.id < b.id ? -1 : 1; }),
      freeConditions: arr(state && state.freeConditions).map(function (c) {
        c = c || {};
        var scope = (c.scope === 'dept' || c.scope === 'depts')
          ? 'dept' : (c.scope || '');
        var targets = scope === 'teacher'
          ? dedupSort(arr(c.targets).map(String))
          : dedupSort(arr(c.targets).map(function (x) {
              return resolveSubject(x, third);
            }));
        return { scope: scope, targets: targets,
          days: numList(c.days, [0, 1, 2, 3, 4]),
          periods: numList(c.periods,
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) };
      }).sort(function (a, b) {
        var sa = stableStringify(a), sb = stableStringify(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      }),
      vacancy: vacancy,
      lessonAssignments: pins,
      redistributedLessons: netRedistributedMoves(state).map(
        function (m) {
          return { from: String(m.fromTeacherId),
            to: String(m.toTeacherId), classId: String(m.classId),
            subject: m.subject, toSubject: m.toSubject,
            count: m.count };
        }).sort(function (a, b) {
          var sa = stableStringify(a), sb = stableStringify(b);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        })
    };
    var text = stableStringify(inputs);
    // cyrb53: small stable hash, enough to detect input changes.
    // gf2 = normalized inputs; older gf hashes are treated as absent
    // so existing timetables do not false-stale once on upgrade.
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
      Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
      Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'gf2' + (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16) +
      '-' + text.length;
  }
  /* generationStale(state) -> {stale, hasFingerprint, notice}
     stale only when a fingerprint was stored at generation and the
     inputs have since changed; no fingerprint (old file, portal
     import, restored old backup) = never stale, nothing hidden. */
  function generationStale(state) {
    var tt = (state && state.timetable) || {};
    var stored = tt.generationFingerprint || null;
    if (stored && String(stored).indexOf('gf2') !== 0) stored = null;
    var stale = !!(stored && cellsOf(state).length &&
      stored !== generationFingerprint(state));
    return { stale: stale, hasFingerprint: !!stored,
      notice: stale ? STALE_NOTICE : '' };
  }

  /* formatViolationDetail(detail) — one clear Arabic line naming the
     teacher/class, longest run, Friday count etc. from the details
     constraintViolations already returns (Mahmoud 2026-12-23: a
     mandatory message must name the teachers and the longest run,
     in a panel, not a toast alone). */
  function formatViolationDetail(d) {
    if (!d) return '';
    var parts = [];
    if (d.name) parts.push(d.name);
    if (d.classLabel) parts.push('شعبة ' + d.classLabel);
    if (d.subject) parts.push(d.subject);
    if (d.dayName) parts.push(d.dayName);
    if (d.period != null) parts.push('الحصة ' + d.period);
    if (d.run != null)
      parts.push('أطول سلسلة ' + d.run + ' حصص متتالية' +
        (d.limit != null ? ' (الحد المحدد ' + d.limit + ')' : ''));
    if (d.wantFree != null)
      parts.push('فراغه ' + d.free + ' والمطلوب ' + d.wantFree +
        ' على الأقل (حصصه ذلك اليوم ' + d.load + ')');
    if (d.want != null)
      parts.push('جمعة ' + d.friday + ' من ' + d.want +
        ' (نصابه ' + d.load +
        (d.categoryLabel
          ? '، ' + d.categoryLabel + '، كثافته تعادل ' +
            d.effectiveLoad + ' على ' + d.availableDays + ' أيام دوام'
          : '') + ')');
    if (d.count != null && d.weekly != null)
      parts.push(d.count + ' حصص في اليوم من نصاب أسبوعي ' + d.weekly);
    if (d.late != null)
      parts.push(d.late + ' حصص في آخر اليوم من ' + d.weekly);
    if (d.load != null && d.target != null && d.want == null)
      parts.push('حصص اليوم ' + d.load + ' والهدف المتناسق ' + d.target);
    if (d.range != null)
      parts.push('فرق حصص أيامه ' + d.range);
    if (d.nextSubject) parts.push('تليها ' + d.nextSubject);
    if (d.actualName) parts.push('عند ' + d.actualName +
      (d.actualSubject ? ' بمادة ' + d.actualSubject : ''));
    if (d.reason) parts.push(d.reason);
    return parts.join(' — ');
  }

  /* violationWhoShort(details) — Mahmoud 2026-12-26: short alerts,
     but name EVERY teacher who failed with his days, never
     an unnamed rest. Grouped by name: «فلان (الاثنين، الخميس)». */
  function violationWhoShort(details) {
    var order = [], byName = {};
    arr(details).forEach(function (d) {
      var who = d.name || (d.classLabel ? 'شعبة ' + d.classLabel : '');
      if (!who) return;
      if (!byName[who]) { byName[who] = []; order.push(who); }
      if (d.dayName && byName[who].indexOf(d.dayName) < 0)
        byName[who].push(d.dayName);
    });
    // Up to 10 named with days; above 10 the count only
    // (Mahmoud 2026-12-26).
    if (order.length > 10) return order.length + ' معلماً/شعبة';
    return order.map(function (who) {
      return who + (byName[who].length
        ? ' (' + byName[who].join('، ') + ')' : '');
    }).join('، ');
  }

  /* mandatoryFailureReport(state, result) — Mahmoud 2026-12-25:
     when a mandatory constraint could not be executed, say so
     plainly per constraint: how many times it failed, on whom,
     and why, then let him approve or retry. Reason is the proven
     impossibility cause when counting proves it, else the honest
     «not proven impossible in this attempt». */
  function mandatoryFailureReport(state, result) {
    var impossible = {};
    arr(result && result.impossibleConstraints).forEach(function (x) {
      impossible[x.key] = x;
    });
    // Joint Friday-fill + min-daily-free impossibility (proven
    // bound on the two together, see mandatoryImpossibility):
    // named on both constraints, never dressed as either one
    // alone, and drag order does not repeal the bound.
    var joint = impossible['fridayFill+minDailyFree'];
    // Mandatory Friday fill chasing an impossible target can
    // inflate avoidable same-day repeats (audit 2026-12-25:
    // 6 -> 31); name the current avoidable count beside it.
    // Necessity repeats are never counted here.
    var prog = result && arr(result.cells).length
      ? programmingRuleViolations(state, result.cells) : null;
    return arr(result && result.mandatoryUnmet).map(function (v) {
      var who = arr(v.details).map(formatViolationDetail)
        .filter(Boolean);
      var proven = impossible[v.key];
      var jointHere = joint && (v.key === 'fridayFill' ||
        v.key === 'minDailyFree') ? joint : null;
      var reason = proven
        ? 'مستحيل التنفيذ بالبيانات الحالية: ' +
          (proven.cause || proven.message || '') +
          '؛ غيّره إلى «إن أمكن» أو عدّل البيانات ثم أعد المحاولة'
        : jointHere
          ? 'هذا القيد وحده ليس مستحيلاً مبرهناً، لكنه مع القيد ' +
            'الآخر مستحيل معاً (أدناه)؛ غيّر أحدهما إلى «إن أمكن» ' +
            'أو عدّل البيانات'
          : 'تعذّر تنفيذه في هذه المحاولة بالبيانات والقيود ' +
            'الحالية، وليس مستحيلاً مبرهناً؛ إعادة المحاولة قد ' +
            'تنجح، أو غيّره إلى «إن أمكن» أو عدّل البيانات/' +
            'القيود المتعارضة معه';
      if (jointHere)
        reason += '؛ تعارض مشترك مبرهن: ' +
          (jointHere.cause || jointHere.message || '') +
          '، وترتيب السحب بين القيدين لا يلغي هذا الحد';
      if (v.key === 'fridayFill' && prog &&
          prog.repeatExcess + (prog.lowRepeatExcess || 0) > 0)
        reason += '؛ تنبيه: تكرار المادة للشعبة في اليوم (غير ' +
          'الضروري) في هذه النسخة ' +
          (prog.repeatExcess + (prog.lowRepeatExcess || 0)) +
          '، والضروري ' + prog.repeatNecessity + ' لا يُحسب';
      // Mahmoud 2026-12-26: the error in one or two short lines —
      // «القيد الإلزامي كذا أخفق في موضعين: كذا وكذا» — long
      // alerts scatter him and make the timetable look broken.
      // Full reason stays in `reason` for the record; the UI
      // shows `short` + `reasonShort` only.
      var occ = v.occurrences != null ? num(v.occurrences)
        : who.length;
      var occWord = occ === 1 ? 'موضع واحد'
        : occ === 2 ? 'موضعين' : occ + ' مواضع';
      var shortWho = violationWhoShort(v.details);
      var short = 'القيد الإلزامي «' + v.label + '» أخفق في ' +
        occWord + (shortWho ? ': ' + shortWho : '') + '.';
      var reasonShort = proven || jointHere
        ? 'مستحيل بالبيانات الحالية؛ غيّره إلى «إن أمكن» أو عدّل البيانات.'
        : 'تعذّر في هذه المحاولة؛ أعد المحاولة أو غيّره إلى «إن أمكن».';
      return { key: v.key, label: v.label, count: num(v.count),
        short: short, reasonShort: reasonShort,
        // occurrences = مواضع الإخفاق, count = مجموع وحدات النقص.
        occurrences: v.occurrences != null ? num(v.occurrences)
          : who.length,
        detailsTruncated: !!v.detailsTruncated,
        proven: !!proven, jointProven: !!jointHere,
        who: who, reason: reason };
    });
  }

  /* constraintHighlights(state, cells?) — Mahmoud 2026-12-23: a
     hidden menu on the review timetable toggles highlighting of
     constraint errors on the grid itself, per type, with a counter
     per type, without changing the timetable. Groups:
       maxConsecutive  long consecutive chains (run cells)
       dayBalance      teachers with inconsistent timetables (row)
       repeatSubjectDay two lessons of one subject for a section in
                        one day, except subjects over 5/week
       + every other enabled constraint from constraintViolations
         details (fridayFill, sportLate, homeroomLessons, ...)
     Each group: {key,label,priority,count,details,cellKeys,
     classKeys,teacherIds}; cellKeys 'teacherId|day|period',
     classKeys 'classId|day|period', teacherIds = rows to shade. */
  function constraintHighlights(state, cellsOpt) {
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) {
      return !c.formal;
    });
    var ppd = configOf(state).periodsPerDay;
    var cons = constraintsOf(state);
    var byKey = {}; cons.forEach(function (c) { byKey[c.key] = c; });
    var teacherNames = {};
    teachersOf(state).forEach(function (t) {
      teacherNames[String(t.id)] = t.name;
    });
    var groups = [];
    var HIGHLIGHT_NOTES = {
      maxConsecutive: 'حصص متتالية للمعلم تجاوزت الحد الذي حددته.',
      repeatSubjectDay: 'مادة 5 أسبوعياً تكررت مرتين فأكثر للشعبة في يوم، أو مادة 6 أو 7 تكررت 3 مرات فأكثر.',
      dailySubject: 'مادة 7 ثم 6 ثم 5 أسبوعياً بلا حصة للشعبة في هذا اليوم.',
      dayBalance: 'فرق حصص أيام المعلم الطويلة 4 فأكثر: تكديس.',
      fridayEmpty: 'جمعة فارغة لمعلم نصابه 10 فأكثر.',
      fridayRepeat: 'المادة نفسها مرتين للشعبة يوم الجمعة.',
      tripleDay: 'ثلاث حصص من المادة نفسها للشعبة في يوم واحد.',
      heavyDayBeforeFriday: '7 حصص في يوم طويل قبل جمعة غير ممتلئة.',
      adjacentRepeat: 'حصتا المادة للشعبة متتاليتان ولم تخترها للحصتين المتتاليتين.',
      fridayFill: 'حصص الجمعة أقل من أولويته: الأولى 4، ثم مادة 7 ثلاث، ثم مادة 6 حصتان، ثم بقية المعلمين حصة.',
      idealDayBalance: 'فارق أعلى وأقل يوم طويل تجاوز حصتين؛ فارق 1 أو 2 مقبول وتقليله أفضل.',
      minDailyFree: 'فراغ المعلم في اليوم الطويل أقل مما حددته، والجمعة مستثناة.',
      subjectSpread: 'حصص المادة للشعبة مكدسة في يوم فوق حد انتشارها.',
      doubleLesson: 'مادة اخترتها للحصتين المتتاليتين بلا حصتين متتاليتين للشعبة.',
      twoLessonSpread: 'شعب مادة الحصتين متركزة في الأيام نفسها.',
      subjectTimeFairness: 'حصص المادة للشعبة متركزة في آخر اليوم.',
      homeroomLessons: 'حصة الريادة ليست عند رائد الشعبة في التوقيت المحدد.',
      sportLate: 'حصة رياضة في آخر اليوم خلاف اختيارك.'
    };
    function newGroup(key, label, priority) {
      var g = { key: key, label: label, priority: priority || 'optional',
        count: 0, details: [], cellKeys: [], classKeys: [],
        teacherIds: [], _cell: {}, _class: {}, _teacher: {},
        note: HIGHLIGHT_NOTES[String(key).split('|')[0]] || '' };
      groups.push(g); return g;
    }
    function addCell(g, teacherId, day, period) {
      var k = teacherId + '|' + day + '|' + period;
      if (!g._cell[k]) { g._cell[k] = 1; g.cellKeys.push(k); }
    }
    function addClass(g, classId, day, period) {
      var k = classId + '|' + day + '|' + period;
      if (!g._class[k]) { g._class[k] = 1; g.classKeys.push(k); }
    }
    function addTeacher(g, teacherId) {
      if (!g._teacher[String(teacherId)]) {
        g._teacher[String(teacherId)] = 1;
        g.teacherIds.push(String(teacherId));
      }
    }
    // Long consecutive chains, split by the band actually crossed
    // (mirroring violations, each limit on its own priority).
    // A priority no active limit carries gets no group; both limits
    // off = no group at all.
    var mc = byKey.maxConsecutive;
    var gRunByPri = {};
    if (mc && mc.enabled) {
      var mcPris = {};
      maxConsecutiveLimits(mc).forEach(function (x) { mcPris[x.priority] = 1; });
      if (mcPris.mandatory) {
        gRunByPri.mandatory = newGroup('maxConsecutive',
          'حد الحصص المتتالية للمعلم (إلزامي)', 'mandatory');
        gRunByPri.mandatory.constraintKey = 'maxConsecutive';
      }
      if (mcPris.optional) {
        gRunByPri.optional = newGroup('maxConsecutive|optional',
          'حد الحصص المتتالية للمعلم (إن أمكن)', 'optional');
        gRunByPri.optional.constraintKey = 'maxConsecutive';
      }
    }
    var tp = {};
    cells.forEach(function (c) {
      var k = c.teacherId + '|' + c.day;
      (tp[k] = tp[k] || []).push(c.period);
    });
    if (mc && mc.enabled) Object.keys(tp).forEach(function (k) {
      var parts = k.split('|'), tid = parts.slice(0, -1).join('|');
      var day = Number(parts[parts.length - 1]);
      var ps = tp[k].slice().sort(function (a, b) { return a - b; });
      var start = ps[0], run = 1;
      for (var i = 1; i <= ps.length; i++) {
        if (i < ps.length && ps[i] === ps[i - 1] + 1) { run++; continue; }
        maxConsecutiveBands(mc, run).forEach(function (band) {
          var g = gRunByPri[band.priority];
          if (!g) return;
          g.count += band.count;
          g.details.push({ teacherId: tid,
            name: teacherNames[String(tid)] || String(tid),
            day: day, dayName: CONFIG.DAYS[day], run: run,
            limit: band.limit, optionalLimit: mc.optionalValue,
            firstLimit: mc.value, secondLimit: mc.optionalValue,
            startPeriod: start });
          for (var p = start; p < start + run; p++)
            addCell(g, tid, day, p);
        });
        start = ps[i]; run = 1;
      }
    });
    // Fixed programming priorities stay in the highlight menu so
    // Mahmoud can verify them (2026-12-25), strongest errors only:
    // avoidable repeats (necessity repeats never shown), a 6/7
    // subject missing a day, stacking with day range >= 4, and an
    // empty Friday at load >= 10. Groups stay listed at count 0.
    var prog = programmingRuleViolations(state, cells);
    function fixedGroup(key, label, constraintKey, details, count) {
      var g = newGroup(key, label, 'fixed');
      g.constraintKey = constraintKey;
      g.details = details;
      g.count = count;
      return g;
    }
    var gRepeat = fixedGroup('repeatSubjectDay',
      'تكرار مادة للشعبة في يوم (غير ضروري)', 'noRepeatSubjectDay',
      prog.repeatDetails, prog.repeatExcess);
    prog.repeatDetails.forEach(function (d) {
      cells.forEach(function (c) {
        if (String(c.classId) === String(d.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
            c.day === d.day) {
          addCell(gRepeat, c.teacherId, c.day, c.period);
          addClass(gRepeat, c.classId, c.day, c.period);
        }
      });
    });
    var gDaily = fixedGroup('dailySubject',
      'مادة بلا حصة في يوم (7 أولاً ثم 6 ثم 5)', 'noRepeatSubjectDay',
      prog.missingDailyDetails, prog.missingDaily);
    prog.missingDailyDetails.forEach(function (d) {
      if (d.teacherId != null) addTeacher(gDaily, d.teacherId);
      cells.forEach(function (c) {
        if (String(c.classId) === String(d.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(d.subject))
          addCell(gDaily, c.teacherId, c.day, c.period);
      });
    });
    var gStack = fixedGroup('dayBalance',
      'تكديس أيام معلم (فرق 4 فأكثر)', 'dayBalance',
      prog.stackingDetails, prog.stackingTeachers);
    prog.stackingDetails.forEach(function (d) {
      addTeacher(gStack, d.teacherId);
      var loads = d.dayLoads.map(function (x) { return x.load; });
      var maxLoad = Math.max.apply(null, loads);
      d.dayLoads.forEach(function (x) {
        if (x.load !== maxLoad) return;
        cells.forEach(function (c) {
          if (String(c.teacherId) === String(d.teacherId) &&
              c.day === x.day) addCell(gStack, c.teacherId, c.day, c.period);
        });
      });
    });
    var gFriEmpty = fixedGroup('fridayEmpty',
      'جمعة فارغة لنصاب 10 فأكثر', 'dayBalance',
      prog.fridayEmptyDetails, prog.fridayEmpty);
    prog.fridayEmptyDetails.forEach(function (d) {
      addTeacher(gFriEmpty, d.teacherId);
      for (var fp2 = 1; fp2 <= num(ppd[d.day]); fp2++)
        addCell(gFriEmpty, d.teacherId, d.day, fp2);
    });
    var gFriRep = fixedGroup('fridayRepeat',
      'مادة مرتين للشعبة يوم الجمعة', 'noRepeatSubjectDay',
      prog.fridayRepeatDetails, prog.fridayRepeat);
    prog.fridayRepeatDetails.forEach(function (d) {
      cells.forEach(function (c) {
        if (String(c.classId) === String(d.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
            c.day === d.day) {
          addCell(gFriRep, c.teacherId, c.day, c.period);
          addClass(gFriRep, c.classId, c.day, c.period);
        }
      });
    });
    var gTriple = fixedGroup('tripleDay',
      'ثلاث حصص مادة للشعبة في يوم', 'noRepeatSubjectDay',
      prog.tripleDetails, prog.tripleDay);
    prog.tripleDetails.forEach(function (d) {
      cells.forEach(function (c) {
        if (String(c.classId) === String(d.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
            c.day === d.day) {
          addCell(gTriple, c.teacherId, c.day, c.period);
          addClass(gTriple, c.classId, c.day, c.period);
        }
      });
    });
    var gHeavy = fixedGroup('heavyDayBeforeFriday',
      '7 حصص قبل جمعة غير ممتلئة', 'dayBalance',
      prog.heavyDayDetails, prog.heavyDayBeforeFriday);
    prog.heavyDayDetails.forEach(function (d) {
      addTeacher(gHeavy, d.teacherId);
      cells.forEach(function (c) {
        if (String(c.teacherId) === String(d.teacherId) &&
            c.day === d.day) addCell(gHeavy, c.teacherId, c.day, c.period);
      });
    });
    var gAdj = fixedGroup('adjacentRepeat',
      'حصتان متتاليتان مادة للشعبة في يوم', 'noRepeatSubjectDay',
      prog.adjacentRepeatDetails, prog.adjacentRepeat);
    prog.adjacentRepeatDetails.forEach(function (d) {
      cells.forEach(function (c) {
        if (String(c.classId) === String(d.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
            c.day === d.day) {
          addCell(gAdj, c.teacherId, c.day, c.period);
          addClass(gAdj, c.classId, c.day, c.period);
        }
      });
    });
    // Every enabled constraint's violations, mapped to grid cells.
    var shortDay = shortDayOf(ppd);
    constraintViolations(state, cells).forEach(function (v) {
      if (v.key === 'maxConsecutive' || v.priority === 'fixed')
        return; // covered by the computed groups above
      var label = v.label;
      var g = newGroup(v.key + '|' + v.priority, label, v.priority);
      g.constraintKey = v.key;
      g.count = v.count;
      g.details = v.details || [];
      g.details.forEach(function (d) {
        if (v.key === 'minDailyFree' && d.teacherId != null &&
            d.day != null) {
          addTeacher(g, d.teacherId);
          cells.forEach(function (c) {
            if (String(c.teacherId) === String(d.teacherId) &&
                c.day === d.day) addCell(g, c.teacherId, c.day, c.period);
          });
        } else if (v.key === 'fridayFill' && d.teacherId != null) {
          // The missing lessons are the empty Friday slots: shade the
          // teacher's row and those empty cells, never the Friday
          // lessons he already has.
          addTeacher(g, d.teacherId);
          var busyFri = {};
          cells.forEach(function (c) {
            if (String(c.teacherId) === String(d.teacherId) &&
                c.day === shortDay) busyFri[c.period] = 1;
          });
          for (var fp = 1; fp <= num(ppd[shortDay]); fp++)
            if (!busyFri[fp]) addCell(g, d.teacherId, shortDay, fp);
        } else if (v.key === 'doubleLesson' && d.classId != null) {
          cells.forEach(function (c) {
            if (String(c.classId) === String(d.classId) &&
                canonicalSubject(c.subject) === canonicalSubject(d.subject)) {
              addCell(g, c.teacherId, c.day, c.period);
              addClass(g, c.classId, c.day, c.period);
            }
          });
        } else if (v.key === 'subjectTimeFairness' && d.classId != null) {
          cells.forEach(function (c) {
            if (String(c.classId) === String(d.classId) &&
                canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
                num(ppd[c.day]) >= 6 && c.period >= num(ppd[c.day]) - 1) {
              addCell(g, c.teacherId, c.day, c.period);
              addClass(g, c.classId, c.day, c.period);
            }
          });
        } else if (v.key === 'twoLessonSpread' && d.subject) {
          cells.forEach(function (c) {
            if (canonicalSubject(c.subject) === canonicalSubject(d.subject) &&
                c.day === d.day) {
              addCell(g, c.teacherId, c.day, c.period);
              addClass(g, c.classId, c.day, c.period);
            }
          });
        } else if (v.key === 'subjectSpread' && d.classId != null) {
          cells.forEach(function (c) {
            if (String(c.classId) === String(d.classId) &&
                c.subject === d.subject && c.day === d.day) {
              addCell(g, c.teacherId, c.day, c.period);
              addClass(g, c.classId, c.day, c.period);
            }
          });
        } else if (v.key === 'idealDayBalance' && d.teacherId != null) {
          // Detail carries dayLoads, no day/period: without this
          // branch the group shaded nothing and error
          // redistribution selecting it alone had no focus cells
          // and failed instantly without searching (audit
          // 2026-12-27, same class as empty-Friday). Shade the
          // teacher's heaviest Mon–Thu days, like stacking.
          addTeacher(g, d.teacherId);
          var maxIdeal = Math.max.apply(null,
            arr(d.dayLoads).map(function (x) { return x.load; }));
          arr(d.dayLoads).forEach(function (x) {
            if (x.load !== maxIdeal) return;
            cells.forEach(function (c) {
              if (String(c.teacherId) === String(d.teacherId) &&
                  c.day === x.day) addCell(g, c.teacherId, c.day, c.period);
            });
          });
        } else {
          if (d.teacherId != null) addTeacher(g, d.teacherId);
          if (d.teacherId != null && d.day != null && d.period != null)
            addCell(g, d.teacherId, d.day, d.period);
          if (d.classId != null && d.day != null && d.period != null) {
            addClass(g, d.classId, d.day, d.period);
            if (v.key === 'homeroomLessons' && d.teacherId != null)
              addCell(g, d.teacherId, d.day, d.period);
            cells.forEach(function (c) {
              if (String(c.classId) === String(d.classId) &&
                  c.day === d.day && c.period === d.period)
                addCell(g, c.teacherId, c.day, c.period);
            });
          }
        }
      });
    });
    groups.forEach(function (g) {
      delete g._cell; delete g._class; delete g._teacher;
    });
    return groups.filter(function (g) {
      // Fixed-rule groups stay listed at 0 so he can verify them.
      return g.count > 0 || g.priority === 'fixed' ||
        (g.key !== 'maxConsecutive' &&
        g.key !== 'maxConsecutive|optional');
    });
  }

  /* wizardStepStatus(state, step) -> {complete, issues[]}
     «✅ مكتمل» is automatic when a step has no defect/conflict/warning;
     saving is never required merely to earn the label (Mahmoud). */
  function wizardStepStatus(state, step) {
    var staleInfo = generationStale(state);
    var issues = [], cfg = configOf(state), classes = arr(state && state.classes);
    var teachers = teachersOf(state), cells = cellsOf(state);
    var unplaced = arr(state && state.timetable && state.timetable.unplaced)
      .reduce(function (a, u) { return a + num(u.count, 1); }, 0);
    if (step === 1) {
      if (!classes.length) issues.push('لا شعب معرفة');
      if (!(cfg.maxLoad > 0)) issues.push('النصاب الأعلى غير صالح');
      if (!cfg.periodsPerDay.length || cfg.periodsPerDay.some(function (x) { return num(x) < 0; }) ||
          !cfg.periodsPerDay.some(function (x) { return num(x) > 0; }))
        issues.push('حصص الأيام غير صالحة');
    } else if (step === 2) {
      issues = issues.concat(officialPlanProblems(
        state && state.config && state.config.activitySubjects,
        state && state.config && state.config.thirdLanguage));
      if (!planValidation(state).ok) issues.push('مجموع خطة شعبة لا يساوي حصص الأسبوع');
    } else if (step === 3) {
      if (!teachers.length) issues.push('لا معلمون');
      var loads = teacherLoads(state);
      var overIssues = [], deficitIssues = [], deficitTotal = 0;
      teachers.forEach(function (t) {
        var l = loads[t.id] || {};
        // Assignment status only: generated cells/unplaced lessons
        // never flip this step or invent a deficit (2026-12-24).
        if ((l.requiredTotal || 0) > l.max)
          overIssues.push(t.name + ' فوق نصابه في الإسناد اليدوي (' +
            l.requiredTotal + ' من ' + l.max + ')');
        if (l.deficit > 0) {
          deficitTotal += l.deficit;
          var detail = arr(l.deficitDetails).map(function (d) {
            return 'شعبة ' + classLabel(d.classId) + ' ' + d.subject +
              ' ×' + d.count + ' — ' + d.reason;
          }).join('؛ ');
          deficitIssues.push(t.name + ' عنده عجز إسناد غير مغطى ×' + l.deficit +
            (detail ? ': ' + detail : ''));
        }
      });
      if (overIssues.length > ALERT_DETAIL_LIMIT)
        issues.push(alertSummaryLine('معلمون فوق نصابهم في الإسناد اليدوي',
          overIssues.length + ' معلماً', overIssues.length,
          'ارفع حد النصاب أو عدّل الشعب'));
      else issues = issues.concat(overIssues);
      if (deficitIssues.length > ALERT_DETAIL_LIMIT)
        issues.push(alertSummaryLine('عجز إسناد غير مغطى',
          deficitTotal + ' حصة', deficitIssues.length,
          'أسندها أو فعّل سد الشواغر'));
      else issues = issues.concat(deficitIssues);
    } else if (step === 4) {
      // Saving constraints is judged only by whether the settings
      // themselves are coherent. The existing timetable is expected
      // to mismatch new constraints until Mahmoud generates again;
      // that mismatch is a calm regeneration notice on steps 5-6,
      // never an unnamed «يحتاج مراجعة» blocking step 4.
      issues = issues.concat(constraintProblems(state));
    } else if (step === 5 || step === 6) {
      if (staleInfo.stale) {
        // Stale inputs: only a generation that was itself incomplete
        // (unplaced lessons) still counts; plan/constraint mismatch
        // is the calm «needs a new generation» notice, not an error.
        if (unplaced && cells.length)
          issues.push(unplaced + ' حصة بلا توزيع');
      } else {
        // Live readiness against the current plan/constraints, not
        // the stored complete flag (old files without a fingerprint
        // keep this behaviour exactly).
        issues = issues.concat(timetableReadiness(state).issues);
        if (unplaced && cells.length &&
            !issues.some(function (x) { return x.indexOf('بلا توزيع') >= 0; }))
          issues.push(unplaced + ' حصة بلا توزيع');
      }
    }
    return { complete: issues.length === 0, issues: issues,
      needsRegeneration: staleInfo.stale, notice: staleInfo.notice };
  }

  /* sectionTotals(state, cells?) — THE one count behind the edit-grid
     strip, readiness and checklist (Mahmoud 2026-12-23: 5/1 showed
     37/36 in the strip while step 5 said complete). Non-formal cells
     only, expected = weekly slots, duplicate slots named. */
  function sectionTotals(state, cellsOpt) {
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) { return !c.formal; });
    var expected = weeklySlots(state);
    var totals = {}, slotCount = {};
    cells.forEach(function (c) {
      var cid = String(c.classId);
      totals[cid] = (totals[cid] || 0) + 1;
      var k = cid + '|' + c.day + '|' + c.period;
      slotCount[k] = (slotCount[k] || 0) + 1;
    });
    return arr(state && state.classes).map(String).sort().map(function (cid) {
      var dupSlots = Object.keys(slotCount).filter(function (k) {
        return k.split('|')[0] === cid && slotCount[k] > 1;
      }).map(function (k) {
        var p = k.split('|');
        return { day: Number(p[1]), period: Number(p[2]), count: slotCount[k] };
      });
      var total = totals[cid] || 0;
      var ppd = configOf(state).periodsPerDay, emptySlots = [];
      ppd.forEach(function (count, day) {
        for (var p = 1; p <= num(count); p++)
          if (!slotCount[cid + '|' + day + '|' + p])
            emptySlots.push({ day: day, period: p });
      });
      return { classId: cid, label: classLabel(cid), total: total,
        expected: expected, diff: total - expected,
        duplicateSlots: dupSlots, emptySlots: emptySlots,
        ok: total === expected && !dupSlots.length };
    });
  }

  /* Mahmoud 2026-12-24: a large error alert must not list every
     lesson. One or two items keep their detail; more than two
     collapse to ONE line: count + type + the constraint/thing that
     caused it, so he changes the cause instead of reading lessons. */
  var ALERT_DETAIL_LIMIT = 2;
  function alertSummaryLine(typeLabel, total, entries, cause) {
    // Mahmoud 2026-12-26: one short line; the cause is named once
    // and briefly, never repeated per item.
    return typeLabel + ': ' + total + ' في ' + entries + ' مواضع' +
      (cause ? ' — ' + cause : '');
  }
  var CONFLICT_TYPE_LABELS = {
    'unknown-teacher': 'معلم غير معروف', 'unknown-class': 'شعبة غير معروفة',
    'invalid-slot': 'توقيت خارج الجدول', 'free-condition': 'مخالفة شرط تفريغ',
    'teacher-double': 'معلم في حصتين بالتوقيت نفسه',
    'class-double': 'شعبة بحصتين بالتوقيت نفسه',
    'max-load': 'تجاوز الحد الأقصى للنصاب'
  };
  function conflictCause(conflicts) {
    var by = {};
    arr(conflicts).forEach(function (c) {
      var k = CONFLICT_TYPE_LABELS[c.type] || c.type || 'تعارض';
      by[k] = (by[k] || 0) + 1;
    });
    return Object.keys(by).map(function (k) {
      return k + ' ×' + by[k];
    }).join('، ');
  }

  /*
   * timetableReadiness(state) -> live recomputation, never the stored
   * tt.complete flag (Mahmoud 2026-12-23). Compares the cells against
   * the CURRENT plan per section/subject, mandatory constraint
   * violations (incl. mandatory ريادة with no homeroom teacher, which
   * planForClass never requests), conflicts and plan totals. Any plan /
   * constraint / homeroom change after generation therefore flips the
   * banner, steps 5-6 and the export gate to «يحتاج إعادة توليد»
   * instead of leaving a stale «جدول مكتمل».
   */
  function timetableReadiness(state) {
    var cells = cellsOf(state).filter(function (c) { return !c.formal; });
    var counts = {};
    cells.forEach(function (c) {
      var k = String(c.classId) + '|' + canonicalSubject(c.subject);
      counts[k] = (counts[k] || 0) + 1;
    });
    var missing = [], extra = [];
    arr(state && state.classes).map(String).forEach(function (cid) {
      var plan = planForClass(state, cid), names = {};
      Object.keys(plan).forEach(function (x) { names[canonicalSubject(x)] = 1; });
      Object.keys(counts).forEach(function (k) {
        if (k.split('|')[0] === cid) names[k.split('|').slice(1).join('|')] = 1;
      });
      Object.keys(names).forEach(function (subj) {
        var want = 0;
        Object.keys(plan).forEach(function (x) {
          if (canonicalSubject(x) === subj) want += num(plan[x]);
        });
        var have = counts[cid + '|' + subj] || 0;
        if (have < want) missing.push({ classId: cid, subject: subj, count: want - have });
        else if (have > want) extra.push({ classId: cid, subject: subj, count: have - want });
      });
    });
    var mandatory = cells.length
      ? constraintViolations(state, cells).filter(function (v) {
          return v.priority === 'mandatory';
        }) : constraintViolations(state, []).filter(function (v) {
          return v.priority === 'mandatory' && v.key === 'homeroomLessons';
        });
    var conflicts = cells.length ? timetableConflicts(state, cells) : [];
    var totals = sectionTotals(state, cells);
    var planProblems = planTotalProblems(state);
    var missingCount = missing.reduce(function (a, x) { return a + x.count; }, 0);
    var extraCount = extra.reduce(function (a, x) { return a + x.count; }, 0);
    var issues = [];
    if (!cells.length) issues.push('لم يُولّد الجدول بعد');
    var planCause = '';
    if (missing.length > ALERT_DETAIL_LIMIT)
      issues.push(alertSummaryLine('ناقص عن الخطة',
        missingCount + ' حصة', missing.length, planCause));
    else missing.forEach(function (x) {
      issues.push('ناقص عن الخطة: شعبة ' + classLabel(x.classId) +
        ' ' + x.subject + ' ×' + x.count);
    });
    if (extra.length > ALERT_DETAIL_LIMIT)
      issues.push(alertSummaryLine('زائد عن الخطة',
        extraCount + ' حصة', extra.length, planCause));
    else extra.forEach(function (x) {
      issues.push('زائد عن الخطة: شعبة ' + classLabel(x.classId) +
        ' ' + x.subject + ' ×' + x.count);
    });
    var provenImpossible = {};
    mandatoryImpossibility(state).forEach(function (p) {
      provenImpossible[p.key] = p;
    });
    var jointImpossible = provenImpossible['fridayFill+minDailyFree'];
    mandatory.forEach(function (v) {
      var details = arr(v.details).map(formatViolationDetail)
        .filter(Boolean);
      var proven = provenImpossible[v.key];
      var jointHere = jointImpossible && (v.key === 'fridayFill' ||
        v.key === 'minDailyFree') ? jointImpossible : null;
      var places = v.occurrences != null ? v.occurrences
        : details.length;
      issues.push('قيد إلزامي غير منفذ: ' + v.label + ' ×' + v.count +
        ' في ' + places + ' مواضع' +
        (proven || jointHere ? ' (مستحيل بالبيانات الحالية)' : ''));
    });
    if (conflicts.length > ALERT_DETAIL_LIMIT)
      issues.push('تعارضات: ' + conflicts.length +
        ' (' + conflictCause(conflicts) + ')');
    else if (conflicts.length) issues.push('تعارضات: ' +
      conflicts.map(function (c) { return c.message; }).join('؛ '));
    var badTotals = cells.length ? totals.filter(function (t) { return !t.ok; }) : [];
    if (badTotals.length > ALERT_DETAIL_LIMIT)
      issues.push('مجاميع شعب غير سليمة: ' + badTotals.length + ' شعبة');
    else badTotals.forEach(function (t) {
      if (t.duplicateSlots.length)
        issues.push('شعبة ' + t.label + ' مجموعها ' + t.total + ' من ' + t.expected +
          ' لكن لديها حصتين في التوقيت نفسه: ' + t.duplicateSlots.map(function (d) {
            return CONFIG.DAYS[d.day] + ' الحصة ' + d.period;
          }).join('، ') + (t.emptySlots.length
            ? '، وخانة فارغة: ' + t.emptySlots.map(function (d) {
                return CONFIG.DAYS[d.day] + ' الحصة ' + d.period;
              }).join('، ') : ''));
      else
        issues.push('شعبة ' + t.label + ' مجموعها ' + t.total + ' من ' + t.expected);
    });
    if (planProblems.length > ALERT_DETAIL_LIMIT)
      issues.push('مجموع خطة لا يساوي حصص الأسبوع: ' +
        planProblems.length + ' شعبة');
    else planProblems.forEach(function (x) { issues.push(x); });
    var complete = cells.length > 0 && !missingCount && !extraCount &&
      !mandatory.length && !conflicts.length && !planProblems.length &&
      totals.every(function (t) { return t.ok; });
    // Three states Mahmoud asked to tell apart (2026-12-26):
    // missing lessons / all lessons with mandatory unmet / complete.
    // Over-cap alone is named with the unmet constraints, not as a
    // broken timetable: his 463 was cap clipping (29 and 26 over a
    // 25 cap = 5 lessons), not a generation failure.
    var expectedTotal = totals.reduce(function (a, t) {
      return a + num(t.expected); }, 0);
    var hardConflicts = conflicts.filter(function (c) {
      return c.type !== 'max-load'; });
    var overCap = conflicts.filter(function (c) {
      return c.type === 'max-load'; });
    var stateKind = !cells.length ? 'none'
      : complete ? 'complete'
      : (missingCount || extraCount || hardConflicts.length ||
         planProblems.length) ? 'missing' : 'mandatory';
    var headline = stateKind === 'none' ? 'لا جدول مولّد بعد'
      : stateKind === 'complete'
        ? 'مكتمل: ' + cells.length + ' من ' + expectedTotal + ' حصة'
      : stateKind === 'missing'
        ? 'ناقص حصص عن الخطة: ' + cells.length + ' من ' +
          expectedTotal + ' حصة' +
          (missingCount ? ' (ناقص ' + missingCount + ')' : '') +
          (extraCount ? ' (زائد ' + extraCount + ')' : '') +
          (hardConflicts.length
            ? '، تعارضات ' + hardConflicts.length : '')
        : 'كامل الحصص: ' + cells.length + ' من ' + expectedTotal +
          ' حصة، مع قيود إلزامية غير منفذة: ' +
          mandatory.map(function (v) {
            return v.label + ' ×' + v.count; }).join('، ') +
          (overCap.length
            ? (mandatory.length ? '، ' : '') +
              'تجاوز حد النصاب ×' + overCap.length : '');
    var staleInfo = generationStale(state);
    return { complete: complete, readyForExport: complete,
      needsRegeneration: cells.length > 0 && !complete,
      staleInputs: staleInfo.stale, staleNotice: staleInfo.notice,
      cells: cells.length, missing: missing, extra: extra,
      missingCount: missingCount, extraCount: extraCount,
      mandatoryViolations: mandatory,
      // Only PROVEN impossibility (pigeonhole bound) is named
      // impossible; an unmet mandatory constraint the solver merely
      // failed is reported as unmet, never dressed as impossible.
      impossibleConstraints: (staleInfo.hasFingerprint && !staleInfo.stale
        ? mandatoryImpossibility(state).filter(function (p) {
            return mandatory.some(function (v) {
              return v.key === p.key ||
                (p.key === 'fridayFill+minDailyFree' &&
                 (v.key === 'fridayFill' || v.key === 'minDailyFree'));
            });
          }) : []),
      conflicts: conflicts, stateKind: stateKind,
      headline: headline, expectedTotal: expectedTotal,
      sectionTotals: totals,
      planProblems: planProblems, issues: issues };
  }

  /* printExportGate(state) — print/Excel must never silently
     drop one of two conflicting cells or pass an incomplete
     timetable off as final (bundle C15): like the portal export
     gate, conflicts/incompleteness/staleness are named and need
     an explicit confirm. Selection rule everywhere is first
     cell wins (print, Excel, grids agree). Message is 1-2 lines. */
  function printExportGate(state) {
    var cells = cellsOf(state).filter(function (c) { return !c.formal; });
    if (!cells.length)
      return { needsConfirm: true, empty: true, conflicts: [],
        complete: false, message: 'لا جدول مولّد بعد.' };
    var ready = timetableReadiness(state);
    var conflicts = ready.conflicts || [];
    var stale = generationStale(state);
    var parts = [];
    if (conflicts.length)
      parts.push('تعارضات ' + conflicts.length + ': ' +
        conflicts.slice(0, 2).map(function (c) {
          return c.message;
        }).join('؛ ') +
        (conflicts.length > 2 ? '…' : '') +
        ' — عند التعارض تظهر الحصة الأولى فقط');
    if (!ready.complete)
      parts.push(ready.headline);
    if (stale.stale) parts.push(stale.notice);
    return { needsConfirm: parts.length > 0, empty: false,
      conflicts: conflicts, complete: ready.complete,
      stale: stale.stale, headline: ready.headline,
      message: parts.join('. ') };
  }

  /* ---------- مؤشرات جودة الجدول (timetable quality) ---------- */
  function qualityBand(score) { return score >= 85 ? 'good' : score >= 65 ? 'mid' : 'bad'; }
  /* teacherQualitySummary(state, cells?) -> [{teacherId,name,subject,load,
     maxLoad,score,band,evaluation,notes[],friday,maxRun,gaps,homeroom}]
     Smart concise evaluation per teacher: load vs cap, day balance,
     consecutive runs, waiting gaps, Friday shape. Worst first. */
  function teacherQualitySummary(state, cellsOpt) {
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) { return !c.formal; });
    var ppd = configOf(state).periodsPerDay;
    var shortDay = ppd.indexOf(Math.min.apply(null,
      ppd.filter(function (x) { return num(x) > 0; })));
    var byTeacher = {};
    cells.forEach(function (c) {
      (byTeacher[c.teacherId] = byTeacher[c.teacherId] || []).push(c);
    });
    var totalsQ = {};
    Object.keys(byTeacher).forEach(function (tid) {
      totalsQ[tid] = byTeacher[tid].length;
    });
    var fridayTargetsQ = fridayFillTargets(state,
      constraintsOf(state).filter(function (c) {
        return c.key === 'fridayFill'; })[0], totalsQ, ppd);
    var rows = teachersOf(state).filter(function (t) {
      return !isGroupTeacher(t);
    }).map(function (t) {
      var mine = byTeacher[t.id] || [];
      var load = mine.length, max = effectiveMax(state, t);
      var td = {}, tp = {};
      mine.forEach(function (c) {
        td[c.day] = (td[c.day] || 0) + 1;
        (tp[c.day] = tp[c.day] || []).push(c.period);
      });
      var friWantInfo0 = fridayTargetsQ[t.id];
      var friWant0 = friWantInfo0
        ? Math.min(friWantInfo0.want, num(ppd[shortDay])) : null;
      var targets = teacherDayTargets(state, t, load, ppd, friWant0);
      var dev = 0, maxRun = 0, gaps = 0, noBreak = 0;
      ppd.forEach(function (x, day) {
        if (!num(x)) return;
        dev += Math.abs((td[day] || 0) - targets[day]);
        var ps = (tp[day] || []).slice().sort(function (a, b) { return a - b; });
        var run = 0;
        ps.forEach(function (per, i) {
          run = i && per === ps[i - 1] + 1 ? run + 1 : 1;
          if (run > maxRun) maxRun = run;
        });
        if (ps.length >= 2) gaps += (ps[ps.length - 1] - ps[0] + 1) - ps.length;
        if (num(x) >= 6 && ps.length >= num(x)) noBreak++;
      });
      var friday = shortDay >= 0 ? (td[shortDay] || 0) : 0;
      var notes = [], score = 100;
      // Free-condition breaches and double-booking must never
      // rate 100 (bundle C16): deduct and name them first.
      var freeViolT = mine.filter(function (c) {
        return isFreeBlocked(state, t, c.subject, c.day, c.period);
      }).length;
      if (freeViolT) {
        score -= Math.min(40, freeViolT * 8);
        notes.push(freeViolT + ' حصة داخل وقت تفريغ');
      }
      var slotSeenT = {}, doubleT = 0;
      mine.forEach(function (c) {
        var k = c.day + '|' + c.period;
        if (slotSeenT[k]) doubleT++; else slotSeenT[k] = 1;
      });
      if (doubleT) {
        score -= Math.min(45, doubleT * 15);
        notes.push(doubleT + ' حصة مزدوجة في التوقيت نفسه');
      }
      if (!load) { score = 0; notes.push('لا حصص في الجدول'); }
      if (load > max) { score -= 35; notes.push('فوق النصاب ' + load + ' من ' + max); }
      else if (max && load >= max - 1 && load > 0) notes.push('قريب من الحد الأقصى');
      if (maxRun >= 4) { score -= (maxRun - 3) * 12; notes.push('سلسلة ' + maxRun + ' حصص متتالية'); }
      if (noBreak) { score -= noBreak * 10; notes.push(noBreak + ' يوم بلا بريك'); }
      if (dev > 4) { score -= Math.min(20, (dev - 4) * 3); notes.push('أيام غير متوازنة'); }
      if (gaps >= 6) { score -= Math.min(15, gaps); notes.push('فجوات انتظار ' + gaps); }
      var friWantInfo = friWantInfo0;
      var friWant = friWant0;
      if (friWant != null && friday < friWant) {
        score -= (friWant - friday) * 8;
        notes.push('جمعة ' + friday + ' من ' + friWant + ' (' +
          friWantInfo.categoryLabel + ')');
      } else if (load >= 8 && friday === 0) { score -= 8; notes.push('بلا حصة جمعة'); }
      if (friWant == null && friday > 2) {
        score -= (friday - 2) * 10; notes.push('جمعة مثقلة: ' + friday + ' حصص');
      }
      score = Math.max(0, Math.min(100, Math.round(score)));
      if (!notes.length) notes.push('توزيع متوازن ومريح');
      return { teacherId: t.id, name: t.name,
        subject: canonicalSubjects(t.subjects)[0] || canonicalSubject(t.dept || ''),
        homeroom: normalizeHomeroomClass(t.homeroom || t.classTeacherOf,
          arr(state && state.classes)),
        load: load, maxLoad: max, score: score, band: qualityBand(score),
        evaluation: score >= 85 ? 'ممتاز' : score >= 65 ? 'جيد' : 'يحتاج مراجعة',
        notes: notes.slice(0, 4), friday: friday, maxRun: maxRun, gaps: gaps,
        dayDeviation: Math.round(dev * 10) / 10 };
    });
    rows.sort(function (a, b) {
      return a.score - b.score || String(a.name).localeCompare(String(b.name));
    });
    return rows;
  }
  function timetableQuality(state, cellsOpt) {
    var cells = arr(cellsOpt || cellsOf(state)).filter(function (c) { return !c.formal; });
    var ppd = configOf(state).periodsPerDay;
    var totalSlots = ppd.reduce(function (a, b) { return a + num(b); }, 0) || 36;
    var unplaced = arr(state && state.timetable && state.timetable.unplaced)
      .reduce(function (a, u) { return a + num(u.count); }, 0);
    // Completeness against the LIVE plan (bundle C16), not
    // cells+unplaced: 10 placed of a 72-lesson plan with an
    // empty unplaced list used to rate 100 «مكتمل».
    var planWeeklyQ = planWeeklyMap(state);
    var demand = Object.keys(planWeeklyQ).reduce(function (a, k) {
      return a + num(planWeeklyQ[k]);
    }, 0);
    var csCountQ = {};
    cells.forEach(function (c) {
      var k = String(c.classId) + '|' + canonicalSubject(c.subject);
      csCountQ[k] = (csCountQ[k] || 0) + 1;
    });
    var matchedQ = Object.keys(planWeeklyQ).reduce(function (a, k) {
      return a + Math.min(num(planWeeklyQ[k]), csCountQ[k] || 0);
    }, 0);
    var shortfall = Math.max(0, demand - matchedQ);
    if (!demand) { demand = cells.length + unplaced; matchedQ = cells.length; shortfall = unplaced; }
    var criteria = [];
    function add(key, label, weight, score, value, explain) {
      score = Math.max(0, Math.min(100, Math.round(score)));
      criteria.push({ key: key, label: label, weight: weight, score: score,
        band: qualityBand(score), value: value, explain: explain });
    }
    // 1) completeness
    add('completeness', 'اكتمال التوزيع', 25,
      demand ? 100 * matchedQ / demand : 0,
      shortfall + ' حصة ناقصة عن الخطة من ' + demand +
        (unplaced ? '، و' + unplaced + ' بلا توزيع' : ''),
      'الاكتمال محسوب من خطة المواد الحالية، لا من الحصص الموضوعة وحدها.');
    // teacher/day structure
    var td = {}, tp = {}, totals = {}, subjectTeachers = {};
    cells.forEach(function (c) {
      var k = c.teacherId + '|' + c.day;
      td[k] = (td[k] || 0) + 1;
      (tp[k] = tp[k] || []).push(c.period);
      totals[c.teacherId] = (totals[c.teacherId] || 0) + 1;
    });
    teachersOf(state).forEach(function (t) {
      var subj = canonicalSubjects(t.subjects)[0] || canonicalSubject(t.dept || '');
      if (!subj || !(totals[t.id] > 0)) return;
      (subjectTeachers[subj] = subjectTeachers[subj] || []).push(totals[t.id]);
    });
    // 2) load fairness within subject
    var spreads = [];
    Object.keys(subjectTeachers).forEach(function (subj) {
      var loads = subjectTeachers[subj];
      if (loads.length > 1) spreads.push(Math.max.apply(null, loads) - Math.min.apply(null, loads));
    });
    var avgSpread = spreads.length ? spreads.reduce(function (a, b) { return a + b; }, 0) / spreads.length : 0;
    add('fairness', 'عدالة الحمل بين معلمي المادة', 15, 100 - avgSpread * 12,
      'متوسط فرق النصاب داخل المادة: ' + (Math.round(avgSpread * 10) / 10) + ' حصة',
      'فرق أصغر بين معلمي المادة الواحدة يعني توزيعاً أعدل.');
    // 3) day balance incl Friday
    var m = generationMetrics(state, cells);
    var activeTeachers = Object.keys(totals).length || 1;
    var friScore = 100 - m.avgDayDeviation * 28 - m.shortDayExcessZeros * 6 - m.shortDayOver2 * 9;
    add('dayBalance', 'توازن الأيام والجمعة', 15, friScore,
      'الجمعة: ' + m.shortDayOnes + ' بحصة، ' + m.shortDayTwos + ' بحصتين، ' +
        m.shortDayZeros + ' بلا حصة، أقصى ' + m.shortDayMax +
        '؛ متوسط انحراف اليوم ' + m.avgDayDeviation + ' حصة عن الهدف',
      'هدف كل يوم يقارب متوسط حصص المعلم اليومي، وهدف الجمعة بحسب تصنيف الكثافة النسبي بين المعلمين.');
    // 4) consecutive runs / no break
    var teacherDays = Object.keys(tp).length || 1;
    add('runs', 'السلاسل المتتالية والبريك', 15,
      100 - Math.max(0, m.maxRun - 3) * 18 - m.noBreakDays / teacherDays * 100,
      'أطول سلسلة: ' + m.maxRun + ' حصص، أيام بلا بريك: ' + m.noBreakDays,
      'سلاسل أقصر وبريك يومي للمعلم أفضل.');
    // 5) subject spread per class/day
    var classDaySubject = {}, repeats = 0, subjectSlots = 0;
    cells.forEach(function (c) {
      var k = c.classId + '|' + c.day + '|' + c.subject;
      classDaySubject[k] = (classDaySubject[k] || 0) + 1;
    });
    Object.keys(classDaySubject).forEach(function (k) {
      subjectSlots++;
      if (classDaySubject[k] > 1) repeats += classDaySubject[k] - 1;
    });
    add('spread', 'توزيع المادة على أيام الشعبة', 10,
      subjectSlots ? 100 - repeats / Math.max(1, cells.length) * 220 : 100,
      repeats + ' حصة مكررة من نفس المادة في نفس اليوم للشعبة',
      'توزيع المادة على أيام مختلفة أفضل من تكدّسها في يوم واحد.');
    // 6) Friday fill for high loads (fridayFill)
    var friCons = constraintsOf(state).filter(function (c) {
      return c.key === 'fridayFill';
    })[0];
    var friShort = shortDayOf(ppd), friMissing = 0, friWantTotal = 0, friHigh = 0;
    var fridayTargetsR = fridayFillTargets(state, friCons, totals, ppd);
    Object.keys(totals).forEach(function (tid) {
      var w = fridayTargetsR[tid];
      if (!w) return;
      friHigh++;
      var want = Math.min(w.want, num(ppd[friShort]));
      friWantTotal += want;
      friMissing += Math.max(0, want - (td[tid + '|' + friShort] || 0));
    });
    add('fridayFill', 'أولوية تعبئة الجمعة للأعلى كثافة', 5,
      friWantTotal ? 100 - friMissing / friWantTotal * 160 : 100,
      friHigh + ' معلماً في أولويات تعبئة الجمعة، ناقصهم ' + friMissing + ' حصة جمعة عن المطلوب',
      'الأولوية الأولى أربع حصص: نصاب 26 فأعلى أو كثافة الأيام الطويلة فوق 5.5 مع تفريغ أيام كاملة، ثم مادة 7 ثم 6 ثم بقية المعلمين، ولا جمعة فارغة إلا للضرورة.');
    // 7) free conditions respected
    var freeViolations = cells.filter(function (c) {
      var t = teachersOf(state).filter(function (x) { return String(x.id) === String(c.teacherId); })[0];
      return t && isFreeBlocked(state, t, c.subject, c.day, c.period);
    }).length;
    add('free', 'احترام شروط التفريغ', 10, freeViolations ? Math.max(0, 100 - freeViolations * 25) : 100,
      freeViolations + ' حصة داخل وقت تفريغ',
      'لا حصة للمعلم في وقت مفرَّغ له.');
    // 8) waiting gaps in teacher day
    var gaps = 0, gapDays = 0;
    Object.keys(tp).forEach(function (k) {
      var ps = tp[k].slice().sort(function (a, b) { return a - b; });
      if (ps.length < 2) return;
      gapDays++;
      gaps += (ps[ps.length - 1] - ps[0] + 1) - ps.length;
    });
    var avgGaps = gapDays ? gaps / gapDays : 0;
    add('gaps', 'فجوات الانتظار في يوم المعلم', 5, 100 - avgGaps * 22,
      'متوسط ' + (Math.round(avgGaps * 10) / 10) + ' حصة انتظار بين أول وآخر حصة',
      'فجوات أقل تعني يوماً مدمجاً للمعلم دون انتظار طويل.');
    var totalWeight = criteria.reduce(function (a, c) { return a + c.weight; }, 0);
    var overall = Math.round(criteria.reduce(function (a, c) {
      return a + c.score * c.weight;
    }, 0) / totalWeight);
    var teacherSummary = teacherQualitySummary(state, cells);
    var activeSummary = teacherSummary.filter(function (r) { return r.load > 0; });
    var excellent = activeSummary.filter(function (r) { return r.score >= 85; }).length;
    var needsReview = activeSummary.filter(function (r) { return r.score < 65; });
    var summary = 'الجدول ' + overall + '/100: ' + cells.length + ' حصة' +
      (shortfall ? '، ناقص ' + shortfall + ' عن الخطة من ' + demand
        : unplaced ? ' و' + unplaced + ' بلا توزيع' : ' مكتمل التوزيع') +
      '؛ ' + excellent + ' معلماً بتقييم ممتاز' +
      (needsReview.length
        ? '، و' + needsReview.length + ' يحتاج مراجعة (أولهم ' +
          needsReview[0].name + ': ' + needsReview[0].notes.join('، ') + ')'
        : '، ولا معلم يحتاج مراجعة') + '.';
    return { overall: overall, band: qualityBand(overall), criteria: criteria,
      cells: cells.length, unplaced: unplaced, demand: demand,
      shortfall: shortfall,
      teacherSummary: teacherSummary, summary: summary };
  }

  // ---------- solver ----------
  /*
   * generate(state, opts) — opts {seed=42, attempts}
   * Slot-by-slot bipartite matching (classes x teachers) with forced-teacher
   * pre-assignment, feasibility pruning and deterministic seeded restarts;
   * soft fairness scoring (subject spread per class/day, teacher daily
   * balance/gaps) chooses the best complete attempt. Returns
   * {cells, unplaced:[{classId,subject,teacherId,count,reason}], complete, loads, score, attemptsUsed}
   * `complete` is never true while anything is unplaced.
   */
  function generateFresh(state, opts) {
    opts = opts || {};
    var seed = opts.seed != null ? opts.seed : 42;
    // Process the short day (Friday) first: left last, it inherits whatever
    // remains and ends up 4-for-some / 0-for-others. Fairness there must be
    // decided while every teacher is still available.
    var ppdForOrder = configOf(state).periodsPerDay;
    var allSlots = slots(state).slice().sort(function (a, b) {
      return (num(ppdForOrder[a.day]) - num(ppdForOrder[b.day])) || (a.day - b.day) || (a.period - b.period);
    });
    var teacherMap = {};
    teachersOf(state).forEach(function (t) { teacherMap[t.id] = t; });
    var blockedCache = {};
    function blocked(tid, subject, day, period) {
      var k = tid + '|' + subject + '|' + day + '|' + period;
      if (blockedCache[k] == null)
        blockedCache[k] = isFreeBlocked(state, teacherMap[tid], subject, day, period);
      return blockedCache[k];
    }
    var consList = constraintsOf(state).filter(function (c) { return c.enabled; });
    var consByKey = {};
    consList.forEach(function (c) { consByKey[c.key] = c; });
    var consWeights = {}, hasMandatory = false;
    consList.forEach(function (c) {
      consWeights[c.key] = constraintWeight(c) / 10;
      if (c.priority === 'mandatory' || c.priority === 'fixed')
        hasMandatory = true;
    });
    // maxConsecutive derived priority is mandatory when any limit
    // Mahmoud set is mandatory (loop above); the homeroom slot and
    // fridayFill carry their single priority likewise.
    if (consByKey.homeroomLessons &&
        consByKey.homeroomLessons.priority === 'mandatory')
      hasMandatory = true;
    var ppdArr0 = configOf(state).periodsPerDay;
    var shortDay = shortDayOf(ppdArr0);
    // Homeroom fixed cells: valid only when the teacher exists and his
    // first subject is in the section plan; invalid ones are reported
    // by constraintViolations, never forced into an impossible slot.
    var homeFixed = [], homeWanted = [];
    if (consByKey.homeroomLessons &&
        homeroomSlotValid(state, consByKey.homeroomLessons)) {
      var homeMandatory =
        consByKey.homeroomLessons.priority === 'mandatory';
      arr(state && state.classes).map(String).forEach(function (cid) {
        var t = homeroomTeacherForClass(state, cid);
        if (!t || isGroupTeacher(t)) return;
        var subj = homeroomSubjectOf(t);
        var plan = planForClass(state, cid);
        var inPlan = Object.keys(plan).some(function (x) {
          return canonicalSubject(x) === subj && num(plan[x]) > 0;
        });
        if (subj && inPlan)
          (homeMandatory ? homeFixed : homeWanted).push({
            classId: cid, subject: subj, teacherId: t.id,
            day: consByKey.homeroomLessons.day,
            period: consByKey.homeroomLessons.period });
      });
    }
    function consW(key) { return consWeights[key] || 0; }
    var req = requiredLessons(state, { seed: seed });
    var unplacedSeed = [];
    var units = [];
    req.forEach(function (e) {
      if (!e.teacherId) {
        unplacedSeed.push({ classId: e.classId, subject: e.subject, teacherId: null, count: e.count, reason: e.reason || 'لا يوجد معلم مسند' });
        return;
      }
      for (var i = 0; i < e.count; i++)
        units.push({ classId: String(e.classId), subject: e.subject, teacherId: e.teacherId, vacancy: !!e.vacancy });
    });
    // Trim units that can never fit: teacher over effective max, or blocked everywhere.
    var byTeacher = {};
    units.forEach(function (u) { (byTeacher[u.teacherId] = byTeacher[u.teacherId] || []).push(u); });
    var trimmed = [];
    Object.keys(byTeacher).forEach(function (tid) {
      var t = teacherById(state, tid);
      var max = t ? effectiveMax(state, t) : 0;
      var list = byTeacher[tid].slice().sort(function (a, b) { return (a.vacancy ? 1 : 0) - (b.vacancy ? 1 : 0); });
      list.forEach(function (u, i) {
        var anySlot = allSlots.some(function (s) { return !blocked(u.teacherId, u.subject, s.day, s.period); });
        if (!anySlot) trimmed.push({ unit: u, reason: 'شرط تفريغ يمنع الإسناد في جميع الحصص' });
        // Completion first: over-cap units stay placeable.
        else units._keep = true, trimmed._x = 1, u._keep = true;
      });
    });
    var placeable = units.filter(function (u) { return u._keep; });
    placeable.forEach(function (u) { delete u._keep; });
    trimmed.filter(function (x) { return x.unit; }).forEach(function (x) { delete x.unit._keep; });

    // subjectsByTeacher: {teacherId:{subject:1}} for the current remaining set
    function allowedSlotsLeft(tid, subjects, fromIdx) {
      var subs = Object.keys(subjects || {});
      var n = 0;
      for (var i = fromIdx; i < allSlots.length; i++) {
        var s = allSlots[i];
        for (var j = 0; j < subs.length; j++)
          if (!blocked(tid, subs[j], s.day, s.period)) { n++; break; }
      }
      return n;
    }

    var futureDaysFrom = [];
    for (var fdi = allSlots.length - 1, seenDays = {}; fdi >= 0; fdi--) {
      seenDays = Object.assign({}, seenDays);
      seenDays[allSlots[fdi].day] = 1;
      futureDaysFrom[fdi] = Object.keys(seenDays).map(Number);
    }
    var currentSi = 0;
    function attempt(rng, jitter) {
      var remaining = placeable.map(function (u) {
        return { classId: u.classId, subject: u.subject, teacherId: u.teacherId,
          vacancy: u.vacancy, _canon: canonicalSubject(u.subject) };
      });
      var cells = [];
      var classSubjectDay = {}, teacherDay = {}, teacherPeriodsDay = {};
      var classSlotSubject = {}, classSubjectDayPeriods = {};
      var subjectDayCounts = {}, classSubjectLate = {};
      var ppdArr = configOf(state).periodsPerDay;
      var totalSlotsAll = ppdArr.reduce(function (a, b) { return a + num(b); }, 0) || 36;
      var diagnosis = null;
      // First dead-end of this attempt, named by day/period/constraint,
      // instead of silently returning a partial week (2026-12-23).
      function noteDiagnosis(slot, cause) {
        if (diagnosis) return;
        var tally = {}, bestKey = null, bestLabel = null;
        remaining.forEach(function (u) {
          if (blocked(u.teacherId, u.subject, slot.day, slot.period)) return;
          var v = hasMandatory ? mandatoryViolation(u, slot) : null;
          if (v) {
            tally[v.key] = (tally[v.key] || 0) + 1;
            if (!bestKey || tally[v.key] > tally[bestKey]) {
              bestKey = v.key; bestLabel = v.label;
            }
          }
        });
        diagnosis = { day: slot.day, dayName: CONFIG.DAYS[slot.day],
          period: slot.period, cause: cause,
          constraintKey: bestKey, constraintLabel: bestLabel,
          remaining: remaining.length,
          message: 'تعذّر إكمال التوزيع عند ' + CONFIG.DAYS[slot.day] +
            ' الحصة ' + slot.period +
            (bestLabel ? ' بسبب قيد إلزامي: «' + bestLabel + '»' : ' (' + cause + ')') +
            '؛ أُكملت بقية خانات الأسبوع بما أمكن وبقيت الحصص الناقصة موسومة بسببها' };
      }
      var teacherTotals = {}, subjectsByTeacherAll = {};
      placeable.forEach(function (u) {
        teacherTotals[u.teacherId] = (teacherTotals[u.teacherId] || 0) + 1;
        (subjectsByTeacherAll[u.teacherId] =
          subjectsByTeacherAll[u.teacherId] || {})[u.subject] = 1;
      });
      var classSubjectTotals = {};
      placeable.forEach(function (u) {
        var k = u.classId + '|' + u.subject;
        classSubjectTotals[k] = (classSubjectTotals[k] || 0) + 1;
      });
      var teacherTargets = {};
      var fridayWantByTeacher = fridayFillTargets(state,
        consByKey.fridayFill, teacherTotals, ppdArr,
        subjectsByTeacherAll);
      Object.keys(teacherTotals).forEach(function (tid) {
        teacherTargets[tid] = teacherDayTargets(state,
          teacherById(state, tid) || { id: tid },
          teacherTotals[tid], ppdArr,
          fridayWantByTeacher[tid]
            ? Math.min(fridayWantByTeacher[tid].want,
                num(ppdArr[shortDay])) : null,
          Object.keys(subjectsByTeacherAll[tid] || {}));
      });
      // Necessity for a repeat (fixed rule 1): more sections of the
      // subject than Friday has periods, or freed whole days.
      var teacherSubjectSectionsG = {};
      placeable.forEach(function (u) {
        var k = u.teacherId + '|' + canonicalSubject(u.subject);
        (teacherSubjectSectionsG[k] =
          teacherSubjectSectionsG[k] || {})[u.classId] = 1;
      });
      var weeklyMapG = planWeeklyMap(state);
      var necessityCacheG = {};
      function repeatNecessityG(u) {
        var cacheKey = u.teacherId + '|' + canonicalSubject(u.subject);
        if (necessityCacheG[cacheKey] != null)
          return necessityCacheG[cacheKey];
        var secMap = teacherSubjectSectionsG[cacheKey] || {};
        var weeklyMap = weeklyMapG, lessons = 0, sections = 0;
        Object.keys(secMap).forEach(function (cid) {
          var w = weeklyMap[cid + '|' +
            canonicalSubject(u.subject)] || 0;
          if (w <= 5) { lessons += w; sections++; }
        });
        var capacity = 0;
        for (var d = 0; d < 5; d++) {
          var avail = 0;
          for (var p = 1; p <= num(ppdArr[d]); p++)
            if (!blocked(u.teacherId, u.subject, d, p)) avail++;
          capacity += Math.min(sections, avail);
        }
        necessityCacheG[cacheKey] = lessons > capacity;
        return necessityCacheG[cacheKey];
      }
      function commitCell(cell) {
        cells.push(cell);
        classSubjectDay[key3(cell.classId, cell.subject, cell.day)] =
          (classSubjectDay[key3(cell.classId, cell.subject, cell.day)] || 0) + 1;
        teacherDay[key3(cell.teacherId, cell.day, '')] =
          (teacherDay[key3(cell.teacherId, cell.day, '')] || 0) + 1;
        var pk = key3(cell.teacherId, cell.day, '');
        (teacherPeriodsDay[pk] = teacherPeriodsDay[pk] || {})[cell.period] = 1;
        classSlotSubject[key3(cell.classId, cell.day, cell.period)] =
          canonicalSubject(cell.subject);
        (classSubjectDayPeriods[key3(cell.classId, cell.subject, cell.day)] =
          classSubjectDayPeriods[key3(cell.classId, cell.subject, cell.day)] || [])
          .push(cell.period);
        subjectDayCounts[canonicalSubject(cell.subject) + '|' + cell.day] =
          (subjectDayCounts[canonicalSubject(cell.subject) + '|' + cell.day] || 0) + 1;
        if (num(ppdArr[cell.day]) >= 6 &&
            cell.period >= num(ppdArr[cell.day]) - 1) {
          var lateKey = cell.classId + '|' + cell.subject;
          classSubjectLate[lateKey] = (classSubjectLate[lateKey] || 0) + 1;
        }
      }
      // Fix homeroom cells first; nobody else takes that section or
      // that teacher at the homeroom slot.
      var homeFixedClass = {}, homeFixedTeacher = {};
      homeFixed.forEach(function (h) {
        var idx = remaining.findIndex(function (u) {
          return u.classId === h.classId &&
            canonicalSubject(u.subject) === h.subject &&
            String(u.teacherId) === String(h.teacherId);
        });
        if (idx < 0 || blocked(h.teacherId, h.subject, h.day, h.period)) return;
        remaining.splice(idx, 1);
        homeFixedClass[h.classId] = 1;
        homeFixedTeacher[String(h.teacherId)] = 1;
        commitCell({ day: h.day, period: h.period, classId: h.classId,
          subject: h.subject, teacherId: h.teacherId, homeroom: true });
      });
      // True when placing u at slot forms the ONE exempt adjacent
      // double-lesson pair for its class+subject this week.
      function doubleExemptPlacement(u, slot, weekly) {
        if (!consByKey.doubleLesson || weekly < 2 || weekly > 5)
          return false;
        if (arr(consByKey.doubleLesson.subjects)
            .indexOf(canonicalSubject(u.subject)) < 0) return false;
        var csP = classSubjectDayPeriods[
          key3(u.classId, u.subject, slot.day)] || [];
        if (csP.length !== 1 || Math.abs(csP[0] - slot.period) !== 1)
          return false;
        for (var d = 0; d < 5; d++) {
          if (d === slot.day) continue;
          if ((classSubjectDay[key3(u.classId, u.subject, d)] || 0) >= 2)
            return false;
        }
        return true;
      }
      function penalty(u, slot) {
        var p = 0;
        p += (classSubjectDay[key3(u.classId, u.subject, slot.day)] || 0) * 12;
        var dayLoad = teacherDay[key3(u.teacherId, slot.day, '')] || 0;
        var total = teacherTotals[u.teacherId] || 0;
        var target = (teacherTargets[u.teacherId] || [])[slot.day] || 0;
        var isShort = slot.day === shortDay;
        // No stacking (fixed rule 3) and no empty Friday at load
        // >= 10 (fixed rule 4; Friday slots are processed first).
        var wDev = isShort ? 30 : 20;
        p += ((dayLoad + 1 - target) * (dayLoad + 1 - target) -
              (dayLoad - target) * (dayLoad - target)) * wDev;
        if (isShort && dayLoad === 0 && total >= 10) p -= 800;
        if (isShort) {
          var fw = fridayWantByTeacher[u.teacherId];
          if (fw) {
            var want = Math.min(fw.want, num(ppdArr[slot.day]));
            // Friday priority order (Mahmoud 2026-12-27): the
            // marginal bonus falls by tier and lesson number, so
            // failing 4 still tries 3 then 2; exceeding the want
            // earns a small fairness bonus, never a penalty.
            if (dayLoad < want)
              p -= fridayShortfallWeight(fw, dayLoad) *
                (fw.priority === 'mandatory' ? 3
                  : (consByKey.fridayFill &&
                      consByKey.fridayFill._mitigated) ? 1.2
                  : 0.25 + consW('fridayFill') / 80);
            else p -= fridayShortfallWeight(fw, dayLoad) * 0.08;
          } else {
            if (dayLoad === 0) p -= total * 0.8;
            else if (dayLoad === 1) p -= total * 0.35;
            else p += 120 * (dayLoad - 1) * (dayLoad - 1);
          }
        }
        p += dayLoad * dayLoad * 3;
        var periods = teacherPeriodsDay[key3(u.teacherId, slot.day, '')] || {};
        var run = 1, q;
        for (q = slot.period - 1; periods[q]; q--) run++;
        for (q = slot.period + 1; periods[q]; q++) run++;
        if (run >= 4) p += (run - 3) * (run - 3) * 70;
        else if (run === 3) p += 2;
        if (num(ppdArr[slot.day]) >= 6 && dayLoad + 1 >= num(ppdArr[slot.day])) p += 25;
        if (Object.keys(periods).length && !periods[slot.period - 1] && !periods[slot.period + 1]) p += 1.0;
        var mc = consByKey.maxConsecutive;
        if (mc) {
          // Each limit penalised on its own priority.
          maxConsecutiveBands(mc, run).forEach(function (band) {
            p += band.priority === 'mandatory'
              ? band.count * 10000
              : band.mitigated
                ? band.count * 450 + band.count * band.count * 60
                : band.count * (30 + consW('maxConsecutive'));
          });
          var optLimits = maxConsecutiveLimits(mc)
            .filter(function (x) { return x.priority === 'optional'; });
          if (optLimits.length && run === Math.min.apply(null,
              optLimits.map(function (x) { return x.limit; })))
            p += consW('maxConsecutive') * 0.2;
        }
        p += Math.max(0, Math.abs(dayLoad + 1 - target) - 1) * consW('dayBalance') * 0.5;
        if (consByKey.idealDayBalance && slot.day !== shortDay) {
          var meanI = 0, nI = 0;
          for (var di = 0; di < 5; di++)
            if (di !== shortDay && num(ppdArr[di]) > 0 &&
                ((teacherTargets[u.teacherId] || [])[di] || 0) > 0) {
              meanI += (teacherTargets[u.teacherId] || [])[di] || 0;
              nI++;
            }
          meanI = nI ? meanI / nI : target;
          p += ((dayLoad + 1 - meanI) * (dayLoad + 1 - meanI) -
                (dayLoad - meanI) * (dayLoad - meanI)) *
            consW('idealDayBalance');
        }
        var csPeriods = classSubjectDayPeriods[key3(u.classId, u.subject, slot.day)] || [];
        var weeklyForClass = classSubjectTotals[u.classId + '|' + u.subject] || 0;
        // Subject-day urgency: a subject whose remaining lessons need
        // every remaining day must be placed today (noRepeat mandatory
        // by default makes late discovery a dead end).
        var placedSubject = 0;
        for (var dd = 0; dd < 5; dd++)
          placedSubject += classSubjectDay[key3(u.classId, u.subject, dd)] || 0;
        var remainingSubject = weeklyForClass - placedSubject;
        var availDays = (futureDaysFrom[currentSi] || []).filter(function (d) {
          return !(classSubjectDay[key3(u.classId, u.subject, d)] > 0);
        }).length;
        var doubleSubjectChosen = consByKey.doubleLesson &&
          consByKey.doubleLesson.enabled &&
          arr(consByKey.doubleLesson.subjects).indexOf(u._canon) >= 0 &&
          weeklyForClass >= 2;
        var doubleChosen = doubleSubjectChosen && weeklyForClass <= 5;
        var doubleAlready = false;
        if (doubleChosen) for (var dd2 = 0; dd2 < 5; dd2++)
          if ((classSubjectDay[key3(u.classId, u.subject, dd2)] || 0) >= 2)
            doubleAlready = true;
        // This placement forms the one exempt adjacent double pair.
        var doubleExemptHere = doubleChosen && !doubleAlready &&
          csPeriods.length === 1 &&
          Math.abs(csPeriods[0] - slot.period) === 1;
        var effectiveAvail = availDays +
          (doubleChosen && !doubleAlready ? 1 : 0);
        // Graduated daily urgency by weekly count (Mahmoud
        // 2026-12-26): a 7/week subject claims its day first
        // (Friday included), then 6/week, then 5/week if
        // possible, so other subjects still reach Friday.
        var dailyUrgencyW = weeklyForClass === 7 ? 4000
          : weeklyForClass === 6 ? 2000
          : weeklyForClass === 5 ? 1400 : 2000;
        if (!csPeriods.length && remainingSubject >= effectiveAvail &&
            availDays > 0)
          p -= dailyUrgencyW;
        // Weekly 6–7 subjects must repeat on some day, separated by
        // nature (Mahmoud 2026-12-26) unless chosen for consecutive
        // doubles: reward taking the repeat now in the wanted shape
        // instead of piling up Thursday.
        if (csPeriods.length === 1 && remainingSubject > availDays &&
            (doubleSubjectChosen
              ? Math.abs(csPeriods[0] - slot.period) === 1
              : Math.abs(csPeriods[0] - slot.period) !== 1))
          p -= dailyUrgencyW;
        if (!csPeriods.length && weeklyForClass >= 6 &&
            remainingSubject > availDays)
          p += slot.period * 8; // early first lesson leaves room to repeat
        p -= remainingSubject * 2;
        // Fixed rule 1: avoidable repeat is near-forbidden, a
        // necessity repeat is priced but allowed.
        var repeatW = weeklyForClass <= 5 && repeatNecessityG(u)
          ? 60 : consW('noRepeatSubjectDay');
        if (!doubleExemptHere && csPeriods.length >= 2)
          p += repeatW;
        // Default separation: an adjacent repeat of a non-chosen
        // subject is priced; separated is the natural shape.
        if (!doubleSubjectChosen && csPeriods.some(function (x) {
              return Math.abs(x - slot.period) === 1;
            }))
          p += 1500;
        if (!doubleExemptHere && weeklyForClass <= 5 &&
            csPeriods.length >= 1)
          p += repeatW;
        var spreadCap = Math.max(1, Math.ceil(weeklyForClass / 5)) +
          (doubleExemptHere ? 1 : 0);
        if (csPeriods.length >= spreadCap) p += consW('subjectSpread');
        if (u._canon === 'التربية الرياضية' && consByKey.sportLate &&
            num(ppdArr[slot.day]) >= 6 &&
            slot.period > num(ppdArr[slot.day]) - num(consByKey.sportLate.value, 2))
          p += consW('sportLate');
        if (consByKey.minDailyFree && slot.day !== shortDay) {
          var wantFreeG = num(consByKey.minDailyFree.value, 1);
          var missAfter = Math.max(0,
            wantFreeG - (num(ppdArr[slot.day]) - dayLoad - 1));
          var missBefore = Math.max(0,
            wantFreeG - (num(ppdArr[slot.day]) - dayLoad));
          p += (missAfter - missBefore) * consW('minDailyFree');
        }
        // Optional homeroom: reward the wanted cell at the slot,
        // penalise occupying that section/teacher slot otherwise.
        if (homeWanted.length && consByKey.homeroomLessons &&
            slot.day === consByKey.homeroomLessons.day &&
            slot.period === consByKey.homeroomLessons.period) {
          var wanted = homeWanted.some(function (h) {
            return h.classId === u.classId &&
              String(h.teacherId) === String(u.teacherId) &&
              h.subject === u._canon;
          });
          var blocksWanted = homeWanted.some(function (h) {
            return h.classId === u.classId ||
              String(h.teacherId) === String(u.teacherId);
          });
          if (wanted) p -= consW('homeroomLessons');
          else if (blocksWanted) p += consW('homeroomLessons');
        }
        var doubleSubjects = consByKey.doubleLesson
          ? arr(consByKey.doubleLesson.subjects) : [];
        if (doubleSubjects.length && doubleSubjects.indexOf(u._canon) >= 0 &&
            weeklyForClass >= 2) {
          var adjacentSame = csPeriods.some(function (x) {
            return Math.abs(x - slot.period) === 1;
          });
          if (adjacentSame) p -= consW('doubleLesson') * 0.8;
          else if (csPeriods.length) p += consW('doubleLesson') * 0.35;
        }
        if (weeklyForClass === 2) {
          var sameSubjectDay = subjectDayCounts[u._canon + '|' + slot.day] || 0;
          p += Math.max(0, sameSubjectDay - 1) * consW('twoLessonSpread') * 0.45;
        }
        var isLate = num(ppdArr[slot.day]) >= 6 &&
          slot.period >= num(ppdArr[slot.day]) - 1;
        if (isLate && weeklyForClass >= 2 &&
            (classSubjectLate[u.classId + '|' + u.subject] || 0) >= 1)
          p += consW('subjectTimeFairness');
        return p + rng() * jitter;
      }
      function mandatoryViolation(u, slot) {
        var periods = teacherPeriodsDay[key3(u.teacherId, slot.day, '')] || {};
        var dayLoad = teacherDay[key3(u.teacherId, slot.day, '')] || 0;
        var csPeriods = classSubjectDayPeriods[key3(u.classId, u.subject, slot.day)] || [];
        var subjC = canonicalSubject(u.subject);
        for (var ci = 0; ci < consList.length; ci++) {
          var c = consList[ci];
          if (c.key === 'maxConsecutive') {
            // Only a limit Mahmoud set mandatory is a hard filter.
            var run = 1, q;
            for (q = slot.period - 1; periods[q]; q--) run++;
            for (q = slot.period + 1; periods[q]; q++) run++;
            var mandLimit = mandatoryRunLimit(c);
            if (mandLimit != null && run > mandLimit) return c;
            continue;
          }
          if (c.key === 'fridayFill') {
            // Want is a priority floor, never a cap (Mahmoud
            // 2026-12-27): exceeding it is allowed.
            continue;
          }
          // Fixed programming priorities filter like mandatory in
          // the greedy builder, except a necessity repeat (rule 1).
          if (c.priority !== 'mandatory' && c.priority !== 'fixed')
            continue;
          if (c.key === 'dayBalance') {
            var tgt = (teacherTargets[u.teacherId] || [])[slot.day] || 0;
            if (dayLoad + 1 > Math.ceil(tgt) + 1) return c;
          } else if (c.key === 'noRepeatSubjectDay') {
            var weeklyR = classSubjectTotals[u.classId + '|' + u.subject] || 0;
            if (!(weeklyR <= 5 && repeatNecessityG(u)) &&
                repeatExcess(csPeriods.concat([slot.period]), weeklyR,
                doubleExemptPlacement(u, slot, weeklyR)) >
                repeatExcess(csPeriods, weeklyR, false))
              return c;
          } else if (c.key === 'subjectSpread') {
            var weeklyS = classSubjectTotals[u.classId + '|' + u.subject] || 0;
            var cap = Math.max(1, Math.ceil(weeklyS / 5)) +
              (doubleExemptPlacement(u, slot, weeklyS) ? 1 : 0);
            if (csPeriods.length >= cap) return c;
          } else if (c.key === 'sportLate') {
            if (subjC === 'التربية الرياضية' &&
                num(ppdArr[slot.day]) >= 6 &&
                slot.period > num(ppdArr[slot.day]) - num(c.value, 2)) return c;
          } else if (c.key === 'minDailyFree') {
            if (slot.day !== shortDay &&
                num(ppdArr[slot.day]) - dayLoad - 1 < num(c.value, 1))
              return c;
          } else if (c.key === 'twoLessonSpread') {
            var weekly2 = classSubjectTotals[u.classId + '|' + u.subject] || 0;
            if (weekly2 === 2 &&
                (subjectDayCounts[subjC + '|' + slot.day] || 0) >= 4) return c;
          } else if (c.key === 'subjectTimeFairness') {
            var weeklyT = classSubjectTotals[u.classId + '|' + u.subject] || 0;
            if (weeklyT >= 2 && num(ppdArr[slot.day]) >= 6 &&
                slot.period >= num(ppdArr[slot.day]) - 1 &&
                (classSubjectLate[u.classId + '|' + u.subject] || 0) >= 1) return c;
          }
          // doubleLesson (chosen subjects) is enforced by reward and
          // reported from the final cells if unmet; homeroomLessons by
          // the fixed cells above.
        }
        return null;
      }
      for (var si = 0; si < allSlots.length; si++) {
        currentSi = si;
        var slot = allSlots[si];
        var slotsLeftAfter = allSlots.length - si - 1;
        if (!remaining.length) break;
        // candidate best unit per (class, teacher) at this slot
        var classRemain = {}, teacherRemain = {}, subjectsByTeacher = {};
        remaining.forEach(function (u) {
          classRemain[u.classId] = (classRemain[u.classId] || 0) + 1;
          teacherRemain[u.teacherId] = (teacherRemain[u.teacherId] || 0) + 1;
          (subjectsByTeacher[u.teacherId] = subjectsByTeacher[u.teacherId] || {})[u.subject] = 1;
        });
        var options = {}; // classId -> [{teacherId, unit, score}]
        var violatingOptions = {};
        function addOption(map, u, score) {
          var list = map[u.classId] = map[u.classId] || [];
          var found = null;
          for (var i = 0; i < list.length; i++)
            if (String(list[i].teacherId) === String(u.teacherId)) found = list[i];
          if (!found) list.push({ teacherId: u.teacherId, unit: u, score: score });
          else if (score < found.score) { found.unit = u; found.score = score; }
        }
        remaining.forEach(function (u) {
          if (consByKey.homeroomLessons &&
              slot.day === consByKey.homeroomLessons.day &&
              slot.period === consByKey.homeroomLessons.period &&
              (homeFixedClass[u.classId] || homeFixedTeacher[String(u.teacherId)]))
            return;
          if (blocked(u.teacherId, u.subject, slot.day, slot.period)) return;
          var violates = hasMandatory && mandatoryViolation(u, slot);
          // Mandatory-violating placements are a last resort (huge
          // score): a complete timetable with a reported mandatory
          // violation beats silently dropping lessons.
          addOption(violates ? violatingOptions : options, u,
            penalty(u, slot) + (violates ? 1000000 : 0));
        });
        // Classes with no strict option wait for a later slot while
        // compensation is still possible; violating options are only
        // expanded below when the class/teacher would otherwise die.
        // Accepting a mandatory violation immediately created long
        // runs/repeats that repair could not undo (2026-12-24).
        var classIds = Object.keys(options);
        // teacher urgency: remaining lessons vs remaining allowed slots
        var urgency = {};
        Object.keys(teacherRemain).forEach(function (tid) {
          var allowed = allowedSlotsLeft(tid, subjectsByTeacher[tid], si);
          urgency[tid] = allowed > 0 ? teacherRemain[tid] / allowed : 99;
        });
        function runMatching(opts) {
          var matchedClass = {}, matchedTeacher = {};
          var cids = Object.keys(opts);
          cids.forEach(function (cid) {
            opts[cid].sort(function (a, b) {
              var friPri = slot.day === shortDay
                ? ((teacherTotals[b.teacherId] || 0) -
                   (teacherTotals[a.teacherId] || 0)) * 1.5 : 0;
              return (urgency[b.teacherId] - urgency[a.teacherId]) * 20 +
                (a.score - b.score) - friPri;
            });
          });
          var forced = Object.keys(teacherRemain).filter(function (tid) {
            var allowed = allowedSlotsLeft(tid, subjectsByTeacher[tid], si);
            var canNow = cids.some(function (cid) {
              return opts[cid].some(function (o) {
                return String(o.teacherId) === String(tid);
              });
            });
            return canNow && teacherRemain[tid] >= allowed;
          }).sort(function (a, b) { return urgency[b] - urgency[a]; });
          var failed = false;
          forced.forEach(function (tid) {
            if (failed) return;
            var candidates = cids.filter(function (cid) {
              return !matchedClass[cid] && opts[cid].some(function (o) {
                return String(o.teacherId) === String(tid);
              });
            }).sort(function (a, b) {
              var oa = opts[a].filter(function (o) {
                return String(o.teacherId) === String(tid);
              })[0];
              var ob = opts[b].filter(function (o) {
                return String(o.teacherId) === String(tid);
              })[0];
              return (classRemain[b] - classRemain[a]) * 5 +
                (oa.score - ob.score);
            });
            if (!candidates.length) { failed = true; return; }
            var cid = candidates[0];
            var opt = opts[cid].filter(function (o) {
              return String(o.teacherId) === String(tid);
            })[0];
            matchedClass[cid] = opt; matchedTeacher[tid] = cid;
          });
          var order = cids.filter(function (cid) { return !matchedClass[cid]; })
            .sort(function (a, b) {
              return classRemain[b] - classRemain[a] || (rng() - 0.5) * jitter;
            });
          function tryAssign(cid, seen) {
            var list = opts[cid] || [];
            for (var i = 0; i < list.length; i++) {
              var tid = list[i].teacherId;
              if (seen[tid]) continue;
              seen[tid] = 1;
              if (!matchedTeacher[tid] || tryAssign(matchedTeacher[tid], seen)) {
                matchedClass[cid] = list[i]; matchedTeacher[tid] = cid;
                return true;
              }
            }
            return false;
          }
          order.forEach(function (cid) { tryAssign(cid, {}); });
          return { matchedClass: matchedClass, matchedTeacher: matchedTeacher,
            failed: failed };
        }
        var matching = runMatching(options);
        var dead = Object.keys(classRemain).some(function (cid) {
          return !matching.matchedClass[cid] &&
            classRemain[cid] > slotsLeftAfter;
        });
        if ((dead || matching.failed) &&
            Object.keys(violatingOptions).length) {
          var expanded = {};
          Object.keys(options).forEach(function (cid) {
            expanded[cid] = options[cid].slice();
          });
          Object.keys(violatingOptions).forEach(function (cid) {
            expanded[cid] = (expanded[cid] || []).concat(
              violatingOptions[cid].filter(function (o) {
                return !(expanded[cid] || []).some(function (x) {
                  return String(x.teacherId) === String(o.teacherId);
                });
              }));
          });
          var retry = runMatching(expanded);
          var retryDead = Object.keys(classRemain).some(function (cid) {
            return !retry.matchedClass[cid] &&
              classRemain[cid] > slotsLeftAfter;
          });
          if (!retryDead || Object.keys(retry.matchedClass).length >
              Object.keys(matching.matchedClass).length) {
            matching = retry; dead = retryDead;
          }
        }
        if (matching.failed)
          noteDiagnosis(slot, 'معلم مجبَر على التدريس الآن لم يجد خانة');
        if (dead) noteDiagnosis(slot, 'شعبة ستفقد خانة لا تعوَّض');
        var matchedClass = matching.matchedClass;
        var assignment = [];
        // Commit assignment
        assignment = Object.keys(matchedClass).map(function (cid) { return matchedClass[cid]; });
        var usedUnits = new Set();
        assignment.forEach(function (o) {
          var u = o.unit;
          usedUnits.add(u);
          var cell = { day: slot.day, period: slot.period, classId: u.classId, subject: u.subject, teacherId: u.teacherId };
          if (u.vacancy) cell.vacancy = true;
          commitCell(cell);
        });
        remaining = remaining.filter(function (u) { return !usedUnits.has(u); });
        // Feasibility prune
        var cr = {}, tr = {}, sbt = {};
        remaining.forEach(function (u) {
          cr[u.classId] = (cr[u.classId] || 0) + 1; tr[u.teacherId] = (tr[u.teacherId] || 0) + 1;
          (sbt[u.teacherId] = sbt[u.teacherId] || {})[u.subject] = 1;
        });
        var infeasible = Object.keys(cr).some(function (cid) { return cr[cid] > slotsLeftAfter; }) ||
          Object.keys(tr).some(function (tid) { return tr[tid] > allowedSlotsLeft(tid, sbt[tid], si + 1); });
        if (infeasible) noteDiagnosis(slot, 'استحالة جدوى بعد الالتزام بهذه الخانة');
      }
      return { cells: cells, remaining: remaining,
        failed: remaining.length > 0, diagnosis: diagnosis };
    }

    function scoreCells(cells) {
      var csd = {}, td = {}, tpd = {}, totals = {}, score = 0;
      cells.forEach(function (c) {
        var k = key3(c.classId, c.subject, c.day);
        csd[k] = (csd[k] || 0) + 1;
        var tk = key3(c.teacherId, c.day, '');
        td[tk] = (td[tk] || 0) + 1;
        (tpd[tk] = tpd[tk] || []).push(c.period);
        totals[c.teacherId] = (totals[c.teacherId] || 0) + 1;
      });
      Object.keys(csd).forEach(function (k) { if (csd[k] > 1) score += (csd[k] - 1) * 10; });
      var ppdArr = configOf(state).periodsPerDay;
      var totalSlotsAll = ppdArr.reduce(function (a, b) { return a + num(b); }, 0) || 36;
      var fridayTargetsS = fridayFillTargets(state,
        consByKey.fridayFill, totals, ppdArr);
      Object.keys(totals).forEach(function (tid) {
        var friDensity = { target: fridayTargetsS[tid] };
        for (var day = 0; day < ppdArr.length; day++) {
          if (!num(ppdArr[day])) continue;
          var load = td[key3(tid, day, '')] || 0;
          var expected = teacherDayTargets(state,
            teacherById(state, tid) || { id: tid }, totals[tid], ppdArr,
            fridayTargetFor(consByKey, totals[tid], ppdArr,
              friDensity))[day];
          var dev = load - expected;
          var isShortDay = day === shortDay;
          var w = isShortDay ? 40 : 3;
          score += dev * dev * w;
          if (isShortDay) {
            var fw = fridayFillWant(consByKey.fridayFill, totals[tid],
              friDensity);
            if (fw) {
              var want = Math.min(fw.want, num(ppdArr[day]));
              if (load < want) score +=
                fridayMarginalSum(fw, load, want) *
                (fw.priority === 'mandatory' ? 20
                  : (consByKey.fridayFill &&
                      consByKey.fridayFill._mitigated) ? 10
                  : fw.tier === 1 ? 10 : 1.5);
              else score += fridayMarginalSum(fw, load,
                num(ppdArr[day])) * 0.45;
            } else {
              if (load === 0) score += 70 + totals[tid] * 3;
              if (load > 2) score += 160 * (load - 2) * (load - 2);
            }
          } else if (load === 0 && totals[tid] >= 12) score += 6;
          var ps = (tpd[key3(tid, day, '')] || []).slice().sort(function (a, b) { return a - b; });
          if (ps.length) {
            score += ((ps[ps.length - 1] - ps[0] + 1) - ps.length) * 0.7; // gaps
            var run = 1;
            for (var i = 1; i < ps.length; i++) {
              run = ps[i] === ps[i - 1] + 1 ? run + 1 : 1;
              if (run >= 4) score += (run - 3) * (run - 3) * 90; // long consecutive runs
            }
            if (num(ppdArr[day]) >= 6 && ps.length >= num(ppdArr[day])) score += 30; // no break all day
          }
        }
      });
      var mandatory = 0;
      constraintViolations(state, cells).forEach(function (v) {
        var c = consByKey[v.key];
        if (!c) return;
        if (v.priority === 'mandatory') mandatory += v.count;
        var base = v.priority === 'mandatory' ? 10000
          : v.priority === 'fixed' ? 0 : 40; // fixed: prog score below
        score += v.count * base * Math.max(0.25, 1 - (c.order || 0) * 0.05) / 3;
      });
      // The four fixed programming rules, measured whole.
      score += programmingRuleViolations(state, cells).score * 3;
      return { score: score, mandatory: mandatory };
    }

    // School-sized: a dozen greedy attempts plus annealing beats
    // forty greedy attempts alone, in a third of the time.
    var maxAttempts = opts.attempts ||
      (placeable.length > 360 ? 8 : 120);
    var minAttempts = Math.min(opts.attempts || 40, maxAttempts);
    var best = null, attemptsUsed = 0, diagnosisTally = {};
    for (var a = 0; a < maxAttempts; a++) {
      attemptsUsed++;
      var rng = mulberry32(seed + a * 7919);
      var jitter = a === 0 ? 0.01 : 0.5 + (a % 8) * 0.8;
      var res = attempt(rng, jitter);
      var scored = scoreCells(res.cells);
      var score = scored.score;
      if (res.diagnosis) {
        var dk = res.diagnosis.day + '|' + res.diagnosis.period + '|' +
          (res.diagnosis.constraintKey || res.diagnosis.cause);
        if (!diagnosisTally[dk])
          diagnosisTally[dk] = { diagnosis: res.diagnosis, attempts: 0 };
        diagnosisTally[dk].attempts++;
      }
      var cand = { cells: res.cells, remaining: res.remaining, score: score,
        mandatory: scored.mandatory, diagnosis: res.diagnosis || null };
      // Mandatory execution outranks every quality score: a prettier
      // timetable that leaves Emad on an 8-run against a mandatory
      // limit of 4 is never the «best» attempt (Mahmoud 2026-12-24).
      if (!best || cand.remaining.length < best.remaining.length ||
          (cand.remaining.length === best.remaining.length &&
           (cand.mandatory < best.mandatory ||
            (cand.mandatory === best.mandatory && cand.score < best.score))))
        best = cand;
      if (best.remaining.length === 0 && attemptsUsed >= minAttempts) break;
    }
    var unplacedMap = {};
    function addUnplaced(classId, subject, teacherId, reason) {
      var k = key3(classId, subject, teacherId) + '|' + reason;
      if (!unplacedMap[k]) unplacedMap[k] = { classId: classId, subject: subject, teacherId: teacherId, count: 0, reason: reason };
      unplacedMap[k].count++;
    }
    unplacedSeed.forEach(function (u) { for (var i = 0; i < u.count; i++) addUnplaced(u.classId, u.subject, u.teacherId, u.reason); });
    trimmed.forEach(function (x) { addUnplaced(x.unit.classId, x.unit.subject, x.unit.teacherId, x.reason); });
    var generationDiagnosis = null;
    Object.keys(diagnosisTally).forEach(function (k) {
      var entry = diagnosisTally[k];
      if (!generationDiagnosis || entry.attempts > generationDiagnosis.attempts)
        generationDiagnosis = { day: entry.diagnosis.day,
          dayName: entry.diagnosis.dayName, period: entry.diagnosis.period,
          cause: entry.diagnosis.cause,
          constraintKey: entry.diagnosis.constraintKey,
          constraintLabel: entry.diagnosis.constraintLabel,
          message: entry.diagnosis.message, attempts: entry.attempts };
    });
    if (!best.remaining.length) generationDiagnosis = null;
    best.remaining.forEach(function (u) {
      addUnplaced(u.classId, u.subject, u.teacherId,
        generationDiagnosis ? generationDiagnosis.message
          : 'تعذر الإسناد بسبب التعارض أو شروط التفريغ أو الحد الأقصى للنصاب');
    });
    var unplaced = Object.keys(unplacedMap).map(function (k) { return unplacedMap[k]; });
    var cells = best.cells.slice().sort(function (x, y) {
      return x.day - y.day || x.period - y.period || String(x.classId).localeCompare(String(y.classId));
    });
    var unplaced = Object.keys(unplacedMap).map(function (k) { return unplacedMap[k]; });
    // Polish: annealing local search over the required units clears
    // the mandatory violations and unplaced lessons slot-by-slot
    // matching cannot avoid (Mahmoud 2026-12-24 night: greedy left
    // 466/468 with 28 mandatory violations on his school; the
    // annealer completes 468 conflict-free, down to the proven
    // impossible minimum). Accepted only when strictly better on
    // (conflicts, unplaced, mandatory) — never a conflicted grid
    // over a conflict-free one.
    if (!opts.noPolish) {
      var violBefore = constraintViolations(state, cells);
      var mandBefore = violBefore.filter(function (v) {
        return v.priority === 'mandatory';
      }).reduce(function (a, v) { return a + v.count; }, 0);
      var optBefore = violBefore.filter(function (v) {
        return v.priority !== 'mandatory';
      }).reduce(function (a, v) { return a + v.count; }, 0);
      var progBefore = programmingRuleViolations(state, cells).score +
        fridayShortfallScore(state, cells) * 4;
      var confBefore = validateCells(state, cells).length;
      // Polish even when only «إن أمكن» violations remain: stopping
      // at the first valid grid left hundreds of avoidable optional
      // violations (Claude review 2, item 2).
      if (mandBefore > 0 || optBefore > 0 || unplaced.length ||
          confBefore > 0) {
        var polished = annealOptimize(state, cells,
          { seed: seed, feedbackAvoid: opts.feedbackAvoid,
            ms: opts.polishMs != null ? opts.polishMs
              : (unplaced.length || confBefore > 0 ||
                 mandBefore > 0 ? 7000 : 3500) });
        if (polished) {
          var polishedUnplaced = polished.unplaced.reduce(function (a, u) {
            return a + num(u.count, 1);
          }, 0);
          var beforeUnplaced = unplaced.reduce(function (a, u) {
            return a + num(u.count, 1);
          }, 0);
          var polishedOpt = constraintViolations(state, polished.cells)
            .filter(function (v) { return v.priority !== 'mandatory'; })
            .reduce(function (a, v) { return a + v.count; }, 0);
          var polishedProg =
            programmingRuleViolations(state, polished.cells).score +
            fridayShortfallScore(state, polished.cells) * 4;
          var better = polished.conflicts < confBefore ||
            (polished.conflicts === confBefore &&
             (polishedUnplaced < beforeUnplaced ||
              (polishedUnplaced === beforeUnplaced &&
               (polished.mandatory < mandBefore ||
                (polished.mandatory === mandBefore &&
                 (polishedProg < progBefore ||
                  (polishedProg === progBefore &&
                   polishedOpt < optBefore)))))));
          if (better) {
            cells = polished.cells;
            unplaced = polished.unplaced;
            if (!unplaced.length) generationDiagnosis = null;
          }
        }
      }
    }
    cells = fridayFillRepair(state, cells, {});
    cells = dailySubjectRepair(state, cells, {});
    return finalizeGeneration(state, cells, unplaced, best.score,
      attemptsUsed, { generationDiagnosis: generationDiagnosis });
  }

  function cellSignature(c) {
    return [c.day, c.period, String(c.classId),
      canonicalSubject(c.subject), String(c.teacherId)].join('|');
  }
  function changedFromBaseCount(baseCells, cells) {
    var base = {};
    arr(baseCells).filter(function (c) { return !c.formal; }).forEach(function (c) {
      var k = cellSignature(c); base[k] = (base[k] || 0) + 1;
    });
    var changed = 0;
    arr(cells).filter(function (c) { return !c.formal; }).forEach(function (c) {
      var k = cellSignature(c);
      if (base[k] > 0) base[k]--; else changed++;
    });
    // Dropped base cells are changes too: a moved cell counts once
    // (max of both sides), a dropped or added cell counts once.
    var dropped = Object.keys(base).reduce(function (a, k) {
      return a + base[k];
    }, 0);
    return Math.max(changed, dropped);
  }
  /* fallbackBeatsRepair(fresh, repair) — lexicographic safety order
     (Claude review 2026-12-25, item 3, verified): conflicts first,
     then unplaced, then mandatory violations, then changed cells.
     The old weighted/mandatory-first order let a copy with 6 missing
     lessons and a double-booked teacher beat a complete conflict-
     free copy with one mandatory violation — «all mandatory rules
     met» beside an incomplete timetable. Mandatory still outranks
     quality and least-change; it no longer outranks the timetable
     being whole and physically possible. */
  function fallbackBeatsRepair(fresh, repair) {
    var a = [fresh.conflicts, fresh.unplaced, fresh.mandatory,
      fresh.changed];
    var b = [repair.conflicts, repair.unplaced, repair.mandatory,
      repair.changed];
    for (var i = 0; i < a.length; i++) {
      if (a[i] < b[i]) return true;
      if (a[i] > b[i]) return false;
    }
    return false;
  }
  function finalizeGeneration(state, cells, unplaced, score, attemptsUsed, extra) {
    extra = extra || {};
    var loadsState = clone(state || {});
    loadsState.timetable = { cells: cells, generatedAt: null,
      complete: unplaced.length === 0, unplaced: unplaced };
    var finalViolations = constraintViolations(state, cells);
    var conflicts = validateCells(state, cells);
    var out = {
      cells: cells,
      constraintViolations: finalViolations,
      mandatoryUnmet: finalViolations.filter(function (v) {
        return v.priority === 'mandatory';
      }),
      unplaced: unplaced,
      generationDiagnosis: extra.generationDiagnosis || null,
      conflicts: conflicts,
      complete: unplaced.length === 0 && !conflicts.length &&
        !finalViolations.some(function (v) { return v.priority === 'mandatory'; }),
      loads: teacherLoads(loadsState),
      score: score,
      attemptsUsed: attemptsUsed
    };
    if (extra.baseCells) {
      out.changedFromBase = changedFromBaseCount(extra.baseCells, cells);
      out.baseCells = arr(extra.baseCells).filter(function (c) {
        return !c.formal;
      }).length;
    }
    if (extra.repair) out.repair = extra.repair;
    return out;
  }

  /* ---------- محسّن التلدين (simulated annealing) ----------
     Mahmoud 2026-12-24 night: generation on his phone returned
     462/468 with a double-booked teacher and called it the best
     copy. Root cause: slot-by-slot greedy matching leaves ~28
     mandatory violations on his school, and the hill-climb repair
     (improving moves only, 60 moves) cannot escape that minimum,
     so the stale-grid repair won the comparison incomplete and
     conflicted. This annealer searches over the required lesson
     units directly (class+subject+teacher fixed, slot variable),
     with exact delta costs, targeted bad-unit moves and reheating
     cycles. Conflicts/blocked placements outweigh mandatory
     violations, which outweigh every soft quality term, so a
     conflicted or incomplete timetable is never «best» while a
     complete conflict-free one exists. */
  function annealOptimize(state, initialCells, opts) {
    opts = opts || {};
    var ppd = configOf(state).periodsPerDay.map(function (x) { return num(x); });
    var slotDay = [], slotPeriod = [], slotIndex = {};
    ppd.forEach(function (count, day) {
      for (var p = 1; p <= count; p++) {
        slotIndex[day + '|' + p] = slotDay.length;
        slotDay.push(day); slotPeriod.push(p);
      }
    });
    var NS = slotDay.length;
    if (!NS) return null;
    var maxPeriod = Math.max.apply(null, ppd.concat([1]));
    var shortDay = shortDayOf(ppd);
    var classes = arr(state && state.classes).map(String);
    var classIdx = {}; classes.forEach(function (c, i) { classIdx[c] = i; });
    var teachers = teachersOf(state);
    var teacherIdx = {};
    teachers.forEach(function (t, i) { teacherIdx[String(t.id)] = i; });
    var req = requiredLessons(state,
      { seed: opts.seed != null ? opts.seed : 42 });
    var subjectList = [], subjectIdx = {};
    function subjIndex(subject) {
      var canon = canonicalSubject(subject);
      if (subjectIdx[canon] == null) {
        subjectIdx[canon] = subjectList.length;
        subjectList.push(canon);
      }
      return subjectIdx[canon];
    }
    var units = [], unplacedSeed = [];
    req.forEach(function (e) {
      if (!e.teacherId || teacherIdx[String(e.teacherId)] == null ||
          classIdx[String(e.classId)] == null) {
        unplacedSeed.push({ classId: e.classId, subject: e.subject,
          teacherId: e.teacherId || null, count: e.count,
          reason: e.reason || 'لا يوجد معلم مسند' });
        return;
      }
      for (var i = 0; i < e.count; i++) units.push({
        c: classIdx[String(e.classId)], t: teacherIdx[String(e.teacherId)],
        subj: subjIndex(e.subject), subject: e.subject,
        classId: String(e.classId), teacherId: e.teacherId,
        vacancy: !!e.vacancy, homeroom: false, locked: false,
        slot: -1, baseSlot: -1 });
    });
    if (!units.length) return null;
    var NC = classes.length, NT = teachers.length, NSUB = subjectList.length;
    var rng = mulberry32((opts.seed != null ? opts.seed : 42) + 987643);
    // Initial slots from the given cells; base slots (least-harm
    // reference) from opts.baseCells when different.
    function assignFrom(cells, field) {
      var queues = {};
      arr(cells).forEach(function (c) {
        if (!c || c.formal) return;
        var sl = slotIndex[c.day + '|' + c.period];
        if (sl == null) return;
        var k = String(c.classId) + '|' + canonicalSubject(c.subject) +
          '|' + String(c.teacherId);
        (queues[k] = queues[k] || []).push({ slot: sl, cell: c });
      });
      units.forEach(function (u) {
        var k = u.classId + '|' + subjectList[u.subj] + '|' +
          String(u.teacherId);
        var q = queues[k];
        if (q && q.length) {
          var got = q.shift();
          u[field] = got.slot;
          if (field === 'slot' && got.cell.homeroom) u.homeroom = true;
          if (got.cell.vacancy) u.vacancy = true;
        }
      });
    }
    assignFrom(initialCells, 'slot');
    if (opts.baseCells) assignFrom(opts.baseCells, 'baseSlot');
    else units.forEach(function (u) { u.baseSlot = u.slot; });
    var changedWeight = num(opts.changedWeight);
    // Homeroom mandatory: lock the expected unit into its slot.
    var consByKey = {};
    constraintsOf(state).forEach(function (c) { consByKey[c.key] = c; });
    var homeCons = consByKey.homeroomLessons;
    var homeExpected = {}; // classIdx -> {t, subj}
    if (homeCons && homeCons.enabled &&
        homeCons.period <= num(ppd[homeCons.day])) {
      classes.forEach(function (cid, ci) {
        var t = homeroomTeacherForClass(state, cid);
        if (!t || isGroupTeacher(t)) return;
        var subj = homeroomSubjectOf(t);
        var plan = planForClass(state, cid);
        var inPlan = subj && Object.keys(plan).some(function (x) {
          return canonicalSubject(x) === subj && num(plan[x]) > 0;
        });
        if (inPlan && teacherIdx[String(t.id)] != null)
          homeExpected[ci] = { t: teacherIdx[String(t.id)],
            subj: subjIndex(subj) };
      });
      if (homeCons.priority === 'mandatory') {
        var homeSlot = slotIndex[homeCons.day + '|' + homeCons.period];
        Object.keys(homeExpected).forEach(function (ci) {
          var exp = homeExpected[ci];
          for (var i = 0; i < units.length; i++) {
            var u = units[i];
            if (u.c === Number(ci) && u.t === exp.t &&
                u.subj === exp.subj && !u.locked) {
              u.slot = homeSlot; u.locked = true; u.homeroom = true;
              break;
            }
          }
        });
      }
    }
    NSUB = subjectList.length;
    // Fill unslotted units into empty class slots first.
    var classBusy0 = {};
    units.forEach(function (u) {
      if (u.slot >= 0) classBusy0[u.c + '|' + u.slot] = 1;
    });
    units.forEach(function (u) {
      if (u.slot >= 0) return;
      for (var sl = 0; sl < NS; sl++)
        if (!classBusy0[u.c + '|' + sl]) {
          u.slot = sl; classBusy0[u.c + '|' + sl] = 1; break;
        }
      if (u.slot < 0) u.slot = Math.floor(rng() * NS);
    });
    // Blocked[teacher][subject][slot] from free conditions.
    var blocked = new Uint8Array(NT * NSUB * NS);
    if (arr(state && state.freeConditions).length) {
      teachers.forEach(function (t, ti) {
        subjectList.forEach(function (subj, si) {
          for (var sl = 0; sl < NS; sl++)
            if (isFreeBlocked(state, t, subj, slotDay[sl], slotPeriod[sl]))
              blocked[(ti * NSUB + si) * NS + sl] = 1;
        });
      });
    }
    function isBlocked(u, sl) {
      return blocked[(u.t * NSUB + u.subj) * NS + sl] === 1;
    }
    var csWeekly = new Int32Array(NC * NSUB);
    var teacherTotals = new Int32Array(NT);
    var subjectsByTeacher = {};
    units.forEach(function (u) {
      csWeekly[u.c * NSUB + u.subj]++;
      teacherTotals[u.t]++;
      (subjectsByTeacher[u.teacherId] =
        subjectsByTeacher[u.teacherId] || {})[subjectList[u.subj]] = 1;
    });
    var totalsObj = {};
    teachers.forEach(function (t, ti) { totalsObj[t.id] = teacherTotals[ti]; });
    var fridayTargets = fridayFillTargets(state, consByKey.fridayFill,
      totalsObj, ppd, subjectsByTeacher);
    var teacherTargets = [], teacherFridayWant = [];
    teachers.forEach(function (t, ti) {
      var fw = fridayTargets[t.id] || null;
      teacherFridayWant.push(fw);
      teacherTargets.push(teacherDayTargets(state, t,
        teacherTotals[ti], ppd,
        fw ? Math.min(fw.want, num(ppd[shortDay])) : null,
        Object.keys(subjectsByTeacher[t.id] || {})));
    });
    // Ideal Mon-Thu mean per teacher (Friday ignored) for the
    // idealDayBalance constraint Mahmoud sets the priority of.
    var idealMean = teacherTargets.map(function (targets) {
      var vals = [];
      // Attending long days only: a delegated teacher's freed
      // days carry target 0 and diluted the mean (15 lessons
      // Mon+Thu+Fri read mean 2.75, not 5.5), so the ideal
      // term pushed his attending days down toward a mean he
      // can never meet (audit 2026-12-27).
      for (var d = 0; d < 5; d++)
        if (d !== shortDay && num(ppd[d]) > 0 &&
            (targets[d] || 0) > 0) vals.push(targets[d] || 0);
      return vals.length
        ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length
        : 0;
    });
    // Fixed-rule yardsticks: per class+subject its teacher, whether
    // a repeat there is necessity (teacher teaches more sections of
    // the subject than Friday has periods, or is freed whole days),
    // which days that teacher is freed whole for the subject (a 6/7
    // subject cannot be daily then), and whether each teacher can
    // teach at all on Friday.
    var csTeacherIdx = new Int32Array(NC * NSUB).fill(-1);
    var teacherSubjectSections = {};
    units.forEach(function (u) {
      csTeacherIdx[u.c * NSUB + u.subj] = u.t;
      var k = u.t + '|' + u.subj;
      (teacherSubjectSections[k] =
        teacherSubjectSections[k] || {})[u.c] = 1;
    });
    function freedWholeDayIdx(t, subj, d) {
      if (!(num(ppd[d]) > 0)) return false;
      for (var p = 1; p <= num(ppd[d]); p++) {
        var sl = slotIndex[d + '|' + p];
        if (sl != null && !blocked[(t * NSUB + subj) * NS + sl])
          return false;
      }
      return true;
    }
    var csNecessity = new Uint8Array(NC * NSUB);
    // Forced repeat count per teacher+subject: only that many
    // repeats are discounted; any more are avoidable-priced.
    var tsForced = new Int32Array(NT * NSUB);
    var tsExcess = new Int32Array(NT * NSUB);
    var csFreedDay = new Uint8Array(NC * NSUB * 5);
    var csSectionsN = new Int32Array(NC * NSUB);
    for (var csI = 0; csI < NC * NSUB; csI++) {
      var tI = csTeacherIdx[csI];
      if (tI < 0 || !csWeekly[csI]) continue;
      var subjI = csI % NSUB;
      var secMapI = teacherSubjectSections[tI + '|' + subjI] || {};
      csSectionsN[csI] = Object.keys(secMapI).length;
      var sectionsN = Object.keys(secMapI).filter(function (cIdx) {
        return csWeekly[Number(cIdx) * NSUB + subjI] <= 5;
      }).length;
      for (var dI = 0; dI < 5; dI++)
        if (freedWholeDayIdx(tI, subjI, dI))
          csFreedDay[csI * 5 + dI] = 1;
      var lessonsTS = 0, capacityTS = 0;
      Object.keys(secMapI).forEach(function (cIdx) {
        var wI = csWeekly[Number(cIdx) * NSUB + subjI];
        if (wI <= 5) lessonsTS += wI;
      });
      for (var dJ = 0; dJ < 5; dJ++) {
        var availJ = 0;
        for (var pJ = 1; pJ <= num(ppd[dJ]); pJ++) {
          var slJ = slotIndex[dJ + '|' + pJ];
          if (slJ != null && !blocked[(tI * NSUB + subjI) * NS + slJ])
            availJ++;
        }
        capacityTS += Math.min(sectionsN, availJ);
      }
      if (lessonsTS > capacityTS) {
        csNecessity[csI] = 1;
        tsForced[tI * NSUB + subjI] = lessonsTS - capacityTS;
      }
    }
    var teacherFridayAvailable = teachers.map(function (t, ti) {
      if (shortDay < 0) return false;
      var subjects = Object.keys(subjectsByTeacher[t.id] || {});
      return subjects.some(function (subject) {
        var si = subjectIdx[canonicalSubject(subject)];
        return si != null && !freedWholeDayIdx(ti, si, shortDay);
      });
    });
    // Repair anneal (changedWeight set): a changed cell weighs
    // 2000, so mandatory violations weigh 4000 there — above a
    // two-cell swap, while least-change still outweighs every
    // fixed/optional gain and the walk stays near the base
    // (audit 2026-12-25: changed 5000 vs mandatory 1000 never
    // repaired; changed 150 repaired wholesale, 361 cells).
    // Fresh generation weights are unchanged.
    var mandatoryScale = changedWeight ? 4 : 1;
    function priW(key, mandatoryW, optionalW) {
      var c = consByKey[key];
      if (!c || !c.enabled || c.priority === 'off') return 0;
      var orderW = Math.max(0.4, 1 - num(c.order) * 0.06);
      return c.priority === 'mandatory'
        ? mandatoryW * mandatoryScale
        : c.priority === 'fixed' ? mandatoryW
        // Mitigated mandatory (failed, then waived to complete):
        // strong but below mandatory, so it is implemented as
        // far as possible instead of ignored whole.
        : c._mitigated ? 1800
        : optionalW * orderW;
    }
    var W = {
      conflict: 20000, blocked: 20000,
      // Fixed programming priorities (Mahmoud 2026-12-25), below
      // conflicts and mandatory limits, above every إن أمكن weight:
      // avoidable repeat 2400 (necessity 100, in tsCost), an empty
      // Friday at load >= 10 2400, stacking priced in tDayCost.
      // Daily presence graduated by weekly count (2026-12-26):
      // 7/week 4200 (above a repeat or a Friday duplicate, so
      // maths keeps every day), 6/week 1500, 5/week 500 if
      // possible, leaving Friday room for the other subjects.
      noRepeat: 3600, noRepeatNecessity: 100,
      dailySubject7: 6000, dailySubject6: 1600, dailySubject5: 900,
      fridayEmpty: 4000,
      // Mahmoud 2026-12-26: Friday duplicate for one section,
      // triple in one day, and 7 Mon-Thu before a full Friday.
      fridayRepeat: 3600, tripleDay: 15000, adjacentRepeat: 5000,
      heavyBeforeFriday: 5000,
      spread: priW('subjectSpread', 9000, 20),
      dayBalanceMand: 0,
      sport: priW('sportLate', 9000, 12),
      minFree: priW('minDailyFree', 10000, 30),
      idealBalance: priW('idealDayBalance', 9000, 140),
      twoSpread: priW('twoLessonSpread', 9000, 15),
      timeFair: priW('subjectTimeFairness', 9000, 15),
      double: priW('doubleLesson', 9000, 25),
      homeroom: priW('homeroomLessons', 9000, 40)
    };
    var mcCons = consByKey.maxConsecutive;
    var mcEnabled = !!(mcCons && mcCons.enabled);
    var mcLimits = mcEnabled ? maxConsecutiveLimits(mcCons).slice()
      .sort(function (a, b) { return a.limit - b.limit; }) : [];
    var doubleSubjects = consByKey.doubleLesson &&
        consByKey.doubleLesson.enabled
      ? arr(consByKey.doubleLesson.subjects).map(canonicalSubject) : [];
    var isDoubleSubj = subjectList.map(function (s) {
      return doubleSubjects.indexOf(s) >= 0;
    });
    var sportSubj = subjectIdx['التربية الرياضية'];
    var twoSections = new Int32Array(NSUB);
    for (var ci2 = 0; ci2 < NC; ci2++)
      for (var si2 = 0; si2 < NSUB; si2++)
        if (csWeekly[ci2 * NSUB + si2] === 2) twoSections[si2]++;
    // Mutable occupancy structures.
    var classSlot = new Int32Array(NC * NS);
    var teacherSlot = new Int32Array(NT * NS);
    var csDayCount = new Int32Array(NC * NSUB * 5);
    var csDayPeriod = new Int32Array(NC * NSUB * 5 * maxPeriod);
    var tDayCount = new Int32Array(NT * 5);
    var tDayPeriod = new Int32Array(NT * 5 * maxPeriod);
    var subjDay = new Int32Array(NSUB * 5);
    var csLate = new Int32Array(NC * NSUB);
    function addUnit(u, dir) {
      var d = slotDay[u.slot], p = slotPeriod[u.slot];
      classSlot[u.c * NS + u.slot] += dir;
      teacherSlot[u.t * NS + u.slot] += dir;
      var cs = u.c * NSUB + u.subj;
      if (csWeekly[cs] <= 5) {
        var beforeN = csDayCount[cs * 5 + d];
        tsExcess[u.t * NSUB + u.subj] +=
          Math.max(0, beforeN + dir - 1) - Math.max(0, beforeN - 1);
      }
      csDayCount[cs * 5 + d] += dir;
      csDayPeriod[(cs * 5 + d) * maxPeriod + (p - 1)] += dir;
      tDayCount[u.t * 5 + d] += dir;
      tDayPeriod[(u.t * 5 + d) * maxPeriod + (p - 1)] += dir;
      subjDay[u.subj * 5 + d] += dir;
      if (ppd[d] >= 6 && p >= ppd[d] - 1) csLate[cs] += dir;
    }
    units.forEach(function (u) { addUnit(u, 1); });
    function csDayPeriods(cs, d) {
      var out = [];
      for (var p = 0; p < maxPeriod; p++) {
        var n = csDayPeriod[(cs * 5 + d) * maxPeriod + p];
        for (var k = 0; k < n; k++) out.push(p + 1);
      }
      return out;
    }
    function doubleExemptDay(cs, d) {
      if (!isDoubleSubj[cs % NSUB]) return false;
      var weekly = csWeekly[cs];
      if (weekly < 2 || weekly > 5) return false;
      if (!hasAdjacentPair(csDayPeriods(cs, d))) return false;
      for (var dd = 0; dd < 5; dd++)
        if (dd !== d && csDayCount[cs * 5 + dd] >= 2) return false;
      return true;
    }
    function csDayCost(cs, d) {
      var weekly = csWeekly[cs];
      if (!weekly) return 0;
      var cost = 0, n = csDayCount[cs * 5 + d];
      // Rule 2: daily presence graduated by weekly count —
      // 7 strongest, then 6, then 5 if possible (except a day
      // its teacher is freed whole).
      if (weekly >= 5 && weekly <= 7 && n === 0 && num(ppd[d]) > 0 &&
          !csFreedDay[cs * 5 + d] &&
          !(weekly === 5 && d === shortDay && csSectionsN[cs] > 4))
        cost += weekly === 7 ? W.dailySubject7
          : weekly === 6 ? W.dailySubject6 : W.dailySubject5;
      if (n > 1 && !isDoubleSubj[cs % NSUB]) {
        // Separated by nature: adjacent pairs of a non-chosen
        // subject cost; chosen double subjects are exempt here
        // and rewarded for their pair in csCost instead.
        var psAdj = csDayPeriods(cs, d), adjPairs = 0;
        for (var ap = 1; ap < psAdj.length; ap++)
          if (psAdj[ap] === psAdj[ap - 1] + 1) adjPairs++;
        cost += adjPairs * W.adjacentRepeat;
      }
      if (W.noRepeat && n > 1) {
        var exempt = doubleExemptDay(cs, d), excess;
        if (weekly <= 5) excess = Math.max(0, n - (exempt ? 2 : 1));
        else excess = n > 2 ? (n - 2) * 2 : 0;
        // Rule 1: an avoidable repeat is expensive; a necessity
        // repeat (more sections than Friday periods, or freed days)
        // is allowed but still priced, so no more repeats than the
        // necessity forces.
        cost += excess * W.noRepeat;
      }
      if (n >= 3) cost += (n - 2) * W.tripleDay;
      if (d === shortDay && n > 1 && !doubleExemptDay(cs, d))
        cost += (n - 1) * W.fridayRepeat;
      if (W.spread) {
        var cap = Math.max(1, Math.ceil(weekly / 5)) +
          (doubleExemptDay(cs, d) ? 1 : 0);
        if (n > cap) cost += (n - cap) * W.spread;
      }
      return cost;
    }
    function tsCost(ts) {
      // Discount only the forced repeats back to the necessity
      // price; repeats beyond the forced count stay avoidable.
      if (!tsForced[ts]) return 0;
      return -Math.min(tsExcess[ts], tsForced[ts]) *
        (W.noRepeat - W.noRepeatNecessity);
    }
    // Feedback between attempts (Mahmoud 2026-12-26): teacher-days
    // that carried a mandatory violation in an earlier candidate
    // cost a little more in the next, so attempts learn instead
    // of repeating the same failure. Light: one small array.
    var feedbackAvoid = new Float64Array(NT * 5);
    if (opts.feedbackAvoid)
      Object.keys(opts.feedbackAvoid).forEach(function (k) {
        var parts = k.split('|');
        var ti = teacherIdx[parts[0]];
        if (ti != null) feedbackAvoid[ti * 5 + num(parts[1])] +=
          num(opts.feedbackAvoid[k]);
      });
    function tDayCost(t, d) {
      var cost = feedbackAvoid[t * 5 + d] * 250 *
        tDayCount[t * 5 + d], run = 0;
      function flush(runLen) {
        if (!runLen) return;
        if (mcEnabled) {
          var strongest = null;
          for (var li = 0; li < mcLimits.length; li++) {
            var lim = mcLimits[li];
            if (lim.priority === 'mandatory') strongest = 'mandatory';
            else if (!strongest) strongest = 'optional';
            var upper = li + 1 < mcLimits.length
              ? mcLimits[li + 1].limit : runLen;
            var bandCount = Math.min(runLen, upper) - lim.limit;
            if (bandCount > 0)
              cost += strongest === 'mandatory'
                ? bandCount * 1000 * mandatoryScale
                : lim.mitigated
                  ? bandCount * 450 + bandCount * bandCount * 60
                  : bandCount * 25;
          }
        }
        if (runLen >= 4) cost += (runLen - 3) * (runLen - 3) * 25;
        else if (runLen === 3) cost += 0.3;
      }
      for (var p = 0; p < maxPeriod; p++) {
        if (tDayPeriod[(t * 5 + d) * maxPeriod + p] > 0) run++;
        else { flush(run); run = 0; }
      }
      flush(run);
      var load = tDayCount[t * 5 + d];
      var target = (teacherTargets[t] || [])[d] || 0;
      var dev = Math.abs(load - target);
      // Rule 3, no stacking (fixed): deviation from the day target
      // is priced convexly, so 2 one day and 7 another costs far
      // more than the same lessons spread evenly.
      cost += dev * dev * (d === shortDay ? 16 : 8) +
        Math.max(0, dev - 1) * Math.max(0, dev - 1) * 60;
      // Ideal distribution Mon-Thu, Friday ignored, at the
      // priority Mahmoud set (2026-12-26).
      if (W.idealBalance && d !== shortDay && teacherTotals[t] > 0) {
        var devI = load - idealMean[t];
        cost += devI * devI * W.idealBalance;
      }
      // Rule 4: Friday wholly empty only under load 10 (or freed).
      if (d === shortDay && load === 0 && teacherTotals[t] >= 10 &&
          teacherFridayAvailable[t])
        cost += W.fridayEmpty;
      if (W.minFree && d !== shortDay && teacherTotals[t] > 0 &&
          num(ppd[d]) > 0) {
        var freeShort = num(consByKey.minDailyFree.value, 1) -
          (num(ppd[d]) - load);
        if (freeShort > 0) cost += freeShort * W.minFree;
      }
      var first = -1, last = -1, n = 0;
      for (var q = 0; q < maxPeriod; q++) {
        var cnt = tDayPeriod[(t * 5 + d) * maxPeriod + q];
        if (cnt > 0) { if (first < 0) first = q; last = q; n += cnt; }
      }
      if (n > 0) cost += ((last - first + 1) - n) * 0.7;
      if (ppd[d] >= 6 && load >= ppd[d]) cost += 8;
      if (d === shortDay && num(ppd[d]) === 4 && load < 4) {
        // 7 Mon-Thu only once Friday is full (Mahmoud 2026-12-26).
        for (var hd2 = 0; hd2 < 5; hd2++) {
          if (hd2 === d || !(num(ppd[hd2]) >= 8)) continue;
          var hLoad2 = tDayCount[t * 5 + hd2];
          if (hLoad2 > 6)
            cost += (hLoad2 - 6) * W.heavyBeforeFriday;
        }
      }
      if (d === shortDay) {
        var fw = teacherFridayWant[t];
        if (fw) {
          var want = Math.min(fw.want, num(ppd[d]));
          if (load < want)
            // First Friday priority (load 26+ / dense delegated)
            // is priced above a 5/week subject's daily presence
            // (900): at the old optional factor 1.5 his 3rd/4th
            // Friday lesson cost only ~399/285, so daily-5
            // teachers took his Friday slots and a 26-load PE
            // teacher ended on 1-3 Friday lessons although the
            // wants sum (46) fits Friday capacity (52) — pricing,
            // not impossibility (audit 2026-12-27). Factor 10
            // puts his marginals at ~4180/3420/2660/1900: above
            // daily-5 and daily-6, below daily-7 (6000), so 4 is
            // tried first and 3 then 2 remain priced, never a
            // whole ignore.
            cost += fridayMarginalSum(fw, load, want) *
              (fw.priority === 'mandatory'
                ? 10 * mandatoryScale
                : (consByKey.fridayFill &&
                    consByKey.fridayFill._mitigated) ? 10
                : fw.tier === 1 ? 10 : 1.5);
          else cost += fridayMarginalSum(fw, load, num(ppd[d])) *
            0.45;
        }
      }
      return cost;
    }
    function subjDayCost(subj, d) {
      if (!W.twoSpread) return 0;
      var sections = twoSections[subj];
      if (sections < 2) return 0;
      var expected = sections * 2 / 5;
      var n = subjDay[subj * 5 + d];
      return n > Math.ceil(expected) + 1
        ? (n - Math.ceil(expected) - 1) * W.twoSpread : 0;
    }
    function csCost(cs) {
      var cost = 0, weekly = csWeekly[cs];
      if (weekly >= 2 && W.timeFair) {
        var late = csLate[cs];
        if (late >= 2 && late >= Math.min(weekly, 2))
          cost += (late - 1) * W.timeFair;
      }
      if (weekly >= 2 && W.double && isDoubleSubj[cs % NSUB]) {
        var hasDouble = false;
        for (var d = 0; d < 5 && !hasDouble; d++)
          if (hasAdjacentPair(csDayPeriods(cs, d))) hasDouble = true;
        if (!hasDouble) cost += W.double;
      }
      return cost;
    }
    function ownCost(u) {
      var cost = 0, d = slotDay[u.slot], p = slotPeriod[u.slot];
      if (isBlocked(u, u.slot)) cost += W.blocked;
      if (W.sport && u.subj === sportSubj &&
          consByKey.sportLate && consByKey.sportLate.enabled &&
          num(ppd[d]) >= 6 &&
          p > ppd[d] - num(consByKey.sportLate.value, 2))
        cost += W.sport;
      if (changedWeight && u.baseSlot >= 0 && u.slot !== u.baseSlot)
        cost += changedWeight;
      if (W.homeroom && homeCons && homeCons.enabled &&
          homeCons.priority !== 'mandatory' &&
          d === homeCons.day && p === homeCons.period) {
        var exp = homeExpected[u.c];
        if (exp && exp.t === u.t && exp.subj === u.subj) cost -= W.homeroom;
        else if (exp) cost += W.homeroom;
      }
      return cost;
    }
    // Exact delta cost over every component a move can touch:
    // old AND new days/slots of both units. Stamp arrays keep the
    // hot path allocation-free.
    var stampCsDay = new Int32Array(NC * NSUB * 5);
    var stampTDay = new Int32Array(NT * 5);
    var stampSubjDay = new Int32Array(NSUB * 5);
    var stampCs = new Int32Array(NC * NSUB);
    var stampClassSlot = new Int32Array(NC * NS);
    var stampTeacherSlot = new Int32Array(NT * NS);
    var stampGen = 0;
    var keyBuf = new Int32Array(256);
    function affectedCost(list, targetSlots) {
      stampGen++;
      var gen = stampGen, nKeys = 0, cost = 0, i, k;
      // key kinds encoded: 0 csDay,1 tDay,2 subjDay,3 cs,4 classDay,
      // 5 classSlot,6 teacherSlot; stored as kind*1000000+key in buf
      // via separate small arrays per kind for clarity/speed.
      var csDayKeys = [], tDayKeys = [], subjDayKeys = [], csKeys = [],
        classSlotKeys = [], teacherSlotKeys = [], tsKeys = [];
      for (i = 0; i < list.length; i++) {
        var u = list[i];
        var d0 = slotDay[u.slot];
        var d1 = targetSlots && targetSlots[i] != null
          ? slotDay[targetSlots[i]] : d0;
        var cs = u.c * NSUB + u.subj;
        if (isDoubleSubj[u.subj]) {
          for (var dd = 0; dd < 5; dd++) {
            k = cs * 5 + dd;
            if (stampCsDay[k] !== gen) { stampCsDay[k] = gen; csDayKeys.push(k); }
          }
        } else {
          k = cs * 5 + d0;
          if (stampCsDay[k] !== gen) { stampCsDay[k] = gen; csDayKeys.push(k); }
          if (d1 !== d0) {
            k = cs * 5 + d1;
            if (stampCsDay[k] !== gen) { stampCsDay[k] = gen; csDayKeys.push(k); }
          }
        }
        k = u.t * 5 + d0;
        if (stampTDay[k] !== gen) { stampTDay[k] = gen; tDayKeys.push(k); }
        if (d1 !== d0) {
          k = u.t * 5 + d1;
          if (stampTDay[k] !== gen) { stampTDay[k] = gen; tDayKeys.push(k); }
        }
        // The 7-before-full-Friday rule prices Mon-Thu loads inside
        // Friday's tDayCost, so Friday is always affected.
        if (shortDay >= 0) {
          k = u.t * 5 + shortDay;
          if (stampTDay[k] !== gen) { stampTDay[k] = gen; tDayKeys.push(k); }
        }
        k = u.subj * 5 + d0;
        if (stampSubjDay[k] !== gen) { stampSubjDay[k] = gen; subjDayKeys.push(k); }
        if (d1 !== d0) {
          k = u.subj * 5 + d1;
          if (stampSubjDay[k] !== gen) { stampSubjDay[k] = gen; subjDayKeys.push(k); }
        }
        if (stampCs[cs] !== gen) { stampCs[cs] = gen; csKeys.push(cs); }
        k = u.t * NSUB + u.subj;
        if (tsKeys.indexOf(k) < 0) tsKeys.push(k);
        k = u.c * NS + u.slot;
        if (stampClassSlot[k] !== gen) { stampClassSlot[k] = gen; classSlotKeys.push(k); }
        k = u.t * NS + u.slot;
        if (stampTeacherSlot[k] !== gen) { stampTeacherSlot[k] = gen; teacherSlotKeys.push(k); }
        if (targetSlots && targetSlots[i] != null) {
          k = u.c * NS + targetSlots[i];
          if (stampClassSlot[k] !== gen) { stampClassSlot[k] = gen; classSlotKeys.push(k); }
          k = u.t * NS + targetSlots[i];
          if (stampTeacherSlot[k] !== gen) { stampTeacherSlot[k] = gen; teacherSlotKeys.push(k); }
        }
        cost += ownCost(u);
      }
      for (i = 0; i < csDayKeys.length; i++) {
        k = csDayKeys[i]; cost += csDayCost(Math.floor(k / 5), k % 5);
      }
      for (i = 0; i < tDayKeys.length; i++) {
        k = tDayKeys[i]; cost += tDayCost(Math.floor(k / 5), k % 5);
      }
      for (i = 0; i < subjDayKeys.length; i++) {
        k = subjDayKeys[i]; cost += subjDayCost(Math.floor(k / 5), k % 5);
      }
      for (i = 0; i < csKeys.length; i++) cost += csCost(csKeys[i]);
      for (i = 0; i < tsKeys.length; i++) cost += tsCost(tsKeys[i]);
      for (i = 0; i < classSlotKeys.length; i++) {
        var n1 = classSlot[classSlotKeys[i]];
        if (n1 > 1) cost += (n1 - 1) * W.conflict;
      }
      for (i = 0; i < teacherSlotKeys.length; i++) {
        var n2 = teacherSlot[teacherSlotKeys[i]];
        if (n2 > 1) cost += (n2 - 1) * W.conflict;
      }
      return cost;
    }
    function totalCost() {
      var cost = 0, c, sj, d, t;
      for (c = 0; c < NC; c++) for (sj = 0; sj < NSUB; sj++) {
        var cs = c * NSUB + sj;
        if (!csWeekly[cs]) continue;
        for (d = 0; d < 5; d++) cost += csDayCost(cs, d);
        cost += csCost(cs);
      }
      for (t = 0; t < NT; t++)
        for (d = 0; d < 5; d++) cost += tDayCost(t, d);
      for (sj = 0; sj < NSUB; sj++)
        for (d = 0; d < 5; d++) cost += subjDayCost(sj, d);
      for (t = 0; t < NT; t++)
        for (sj = 0; sj < NSUB; sj++) cost += tsCost(t * NSUB + sj);
      var i;
      for (i = 0; i < classSlot.length; i++)
        if (classSlot[i] > 1) cost += (classSlot[i] - 1) * W.conflict;
      for (i = 0; i < teacherSlot.length; i++)
        if (teacherSlot[i] > 1) cost += (teacherSlot[i] - 1) * W.conflict;
      units.forEach(function (u) { cost += ownCost(u); });
      return cost;
    }
    function hardCounts() {
      var conf = 0, i;
      for (i = 0; i < classSlot.length; i++)
        if (classSlot[i] > 1) conf += classSlot[i] - 1;
      for (i = 0; i < teacherSlot.length; i++)
        if (teacherSlot[i] > 1) conf += teacherSlot[i] - 1;
      units.forEach(function (u) { if (isBlocked(u, u.slot)) conf++; });
      // Mandatory count from the same component definitions the
      // objective uses, via the authoritative violation counter on
      // the current cells (cheap enough at checkpoints).
      var cellsNow = units.map(function (u) {
        return { day: slotDay[u.slot], period: slotPeriod[u.slot],
          classId: u.classId, subject: u.subject, teacherId: u.teacherId };
      });
      var mand = constraintViolations(state, cellsNow, { details: false })
        .filter(function (v) { return v.priority === 'mandatory'; })
        .reduce(function (a, v) { return a + v.count; }, 0);
      return { conflicts: conf, mandatory: mand };
    }
    var byClass = [], byTeacher = [];
    for (var bc = 0; bc < NC; bc++) byClass.push([]);
    for (var bt = 0; bt < NT; bt++) byTeacher.push([]);
    units.forEach(function (u, i) {
      byClass[u.c].push(i); byTeacher[u.t].push(i);
    });
    var badUnits = [];
    function computeBad() {
      // Optional violations only drive the search in phase 2
      // (hard tuple already optimal); in phase 1 they would
      // dilute the targeted mandatory/conflict moves.
      var optionalFocus = typeof best !== 'undefined' && best &&
        best.conflicts === 0 &&
        typeof provenBound !== 'undefined' &&
        best.mandatory <= provenBound;
      badUnits = [];
      units.forEach(function (u, i) {
        if (u.locked) return;
        var d = slotDay[u.slot], bad = false;
        if (classSlot[u.c * NS + u.slot] > 1 ||
            teacherSlot[u.t * NS + u.slot] > 1 ||
            isBlocked(u, u.slot)) bad = true;
        var cs = u.c * NSUB + u.subj;
        // Fixed rules drive targeted moves in both phases: a repeat
        // day, and a 6/7 subject doubled today while another day
        // has none (the unit that should move to the missing day).
        if (repeatExcess(csDayPeriods(cs, d),
            csWeekly[cs], doubleExemptDay(cs, d)) > 0) bad = true;
        if (!isDoubleSubj[u.subj] &&
            hasAdjacentPair(csDayPeriods(cs, d))) bad = true;
        if (csWeekly[cs] >= 6 && csWeekly[cs] <= 7 &&
            csDayCount[cs * 5 + d] >= 2) {
          for (var md = 0; md < 5; md++)
            if (num(ppd[md]) > 0 && !csFreedDay[cs * 5 + md] &&
                csDayCount[cs * 5 + md] === 0) bad = true;
        }
        if (true) {
          // Stacking day, or a load>=10 teacher with empty Friday:
          // his lessons on his heaviest day are the movers.
          var tLoad = tDayCount[u.t * 5 + d];
          var tTarget = (teacherTargets[u.t] || [])[d] || 0;
          if (tLoad - tTarget > 1.5) bad = true;
          if (teacherTotals[u.t] >= 10 && shortDay >= 0 &&
              teacherFridayAvailable[u.t] &&
              tDayCount[u.t * 5 + shortDay] === 0 &&
              d !== shortDay) bad = true;
          // Friday shortfall (2026-12-25 photo): a high/mid-density
          // teacher below his Friday want — his weekday lessons on
          // a day above target are the movers toward Friday.
          var fwBad = shortDay >= 0 ? teacherFridayWant[u.t] : null;
          if (fwBad && fwBad.tier <= 2 && d !== shortDay &&
              tDayCount[u.t * 5 + shortDay] <
                Math.min(fwBad.want, num(ppd[shortDay])) &&
              tLoad - tTarget > 0.5) bad = true;
        }
        if (optionalFocus && W.spread && csDayCount[cs * 5 + d] >
            Math.max(1, Math.ceil(csWeekly[cs] / 5)) +
              (doubleExemptDay(cs, d) ? 1 : 0)) bad = true;
        if (optionalFocus && W.sport && u.subj === sportSubj &&
            consByKey.sportLate &&
            consByKey.sportLate.enabled && num(ppd[d]) >= 6 &&
            slotPeriod[u.slot] >
              ppd[d] - num(consByKey.sportLate.value, 2)) bad = true;
        // Mandatory min daily free: lessons on a day fuller than
        // periods-minus-want are the movers (audit 2026-12-25:
        // repair returned the base unchanged with 4 violations).
        var mfBad = consByKey.minDailyFree;
        if (mfBad && mfBad.enabled && mfBad.priority === 'mandatory' &&
            d !== shortDay && num(ppd[d]) > 0 &&
            tDayCount[u.t * 5 + d] >
              num(ppd[d]) - num(mfBad.value, 1)) bad = true;
        if (mcEnabled && mandatoryRunLimit(mcCons) != null) {
          var run = 1, p = slotPeriod[u.slot];
          while (p - run >= 1 &&
              tDayPeriod[(u.t * 5 + d) * maxPeriod + (p - run - 1)] > 0)
            run++;
          var up = 1;
          while (p + up <= maxPeriod &&
              tDayPeriod[(u.t * 5 + d) * maxPeriod + (p + up - 1)] > 0) {
            run++; up++;
          }
          if (run > mandatoryRunLimit(mcCons)) bad = true;
        }
        if (bad) badUnits.push(i);
      });
    }
    computeBad();
    // Deterministic step budget (Claude review item 10, verified):
    // the same seed and inputs must give the same timetable on the
    // phone and the laptop. opts.ms is kept as a size hint only,
    // converted at a fixed rate; no wall clock decides the result.
    var budgetIterations = opts.iterations != null
      ? Math.max(1000, Math.floor(num(opts.iterations)))
      : Math.max(1000, Math.floor((opts.ms != null ? num(opts.ms)
          : 3500) * 75));
    // Proven lower bound on mandatory violations (availability is
    // about unplaced lessons, not mandatory violations, so it is
    // excluded). Two phases over ONE fixed deterministic step
    // budget (Claude review 2, item 2, verified): phase 1 reaches
    // zero conflicts and the proven mandatory bound; phase 2 then
    // keeps improving the «إن أمكن» constraints at low temperature
    // instead of stopping at the first valid solution, and only a
    // state whose hard tuple is no worse can ever be snapshotted
    // or returned. Repair passes improveOptional:false — there
    // least-change outranks optional polish, so it may stop at
    // the hard optimum.
    var provenBound = mandatoryProvenBound(state);
    var improveOptional = opts.improveOptional !== false;
    var cycleIterations = Math.max(10000,
      Math.floor(budgetIterations / 4));
    var cycleStartIteration = 0;
    var best = hardCounts();
    var bestSlots = units.map(function (u) { return u.slot; });
    var currentCost = totalCost(), bestCost = currentCost;
    var bestCostSlots = bestSlots.slice();
    var bestHardCost = currentCost;
    function hardOptimal() {
      return best.conflicts === 0 && best.mandatory <= provenBound;
    }
    function snapshotIfBest() {
      var h = hardCounts(), c = totalCost();
      currentCost = c;
      if (h.conflicts < best.conflicts ||
          (h.conflicts === best.conflicts &&
           (h.mandatory < best.mandatory ||
            (h.mandatory === best.mandatory && c < bestHardCost - 0.001)))) {
        var hardImproved = h.conflicts < best.conflicts ||
          h.mandatory < best.mandatory;
        best = h;
        bestHardCost = c;
        bestSlots = units.map(function (u) { return u.slot; });
        if (hardImproved) computeBad();
        return true;
      }
      return false;
    }
    var iterations = 0, sinceCheck = 0;
    while (iterations < budgetIterations) {
      if (iterations - cycleStartIteration >= cycleIterations &&
          iterations < budgetIterations) {
        // Reheat from the best state found so far; in phase 2 that
        // is the best hard-optimal state, never a cheaper state
        // that traded mandatory violations for optional gains.
        var reheatSlots = hardOptimal() ? bestSlots : bestCostSlots;
        units.forEach(function (u, k) {
          addUnit(u, -1); u.slot = reheatSlots[k]; addUnit(u, 1);
        });
        currentCost = totalCost();
        cycleStartIteration = iterations;
        computeBad();
      }
      var temp = 50 * Math.pow(0.05 / 50,
        Math.min(1, (iterations - cycleStartIteration) /
          cycleIterations));
      // Phase 2: low temperature — a mandatory violation (1000)
      // or a conflict (20000) can never be bought with optional
      // gains, so the hard tuple cannot regress.
      if (hardOptimal() && improveOptional) temp = Math.min(temp, 6);
      // Inner batch between clock checks.
      for (var batch = 0; batch < 2000; batch++) {
        iterations++; sinceCheck++;
        var i = (badUnits.length && rng() < 0.7)
          ? badUnits[Math.floor(rng() * badUnits.length)]
          : Math.floor(rng() * units.length);
        var a = units[i];
        if (a.locked) continue;
        var mode = rng(), j, b = null, targetSlot = null;
        if (mode < 0.08) {
          targetSlot = Math.floor(rng() * NS);
          if (targetSlot === a.slot) continue;
        } else {
          var pool;
          // Fixed-rule targeted swap: partner from the same class
          // on the day this lesson should move to (empty Friday,
          // missing daily-subject day, a day without the repeated
          // subject, or the teacher's lightest day). Random partners
          // almost never land on that day.
          var targetDay = -1;
          if (rng() < 0.75) {
            var aDay = slotDay[a.slot];
            var aCs = a.c * NSUB + a.subj;
            var fwA = shortDay >= 0 ? teacherFridayWant[a.t] : null;
            if (shortDay >= 0 && teacherFridayAvailable[a.t] &&
                aDay !== shortDay &&
                ((teacherTotals[a.t] >= 10 &&
                  tDayCount[a.t * 5 + shortDay] === 0) ||
                 (fwA && fwA.tier <= 2 &&
                  tDayCount[a.t * 5 + shortDay] <
                   Math.min(fwA.want, num(ppd[shortDay])))))
              targetDay = shortDay;
            else if (csWeekly[aCs] >= 6 && csWeekly[aCs] <= 7 &&
                csDayCount[aCs * 5 + aDay] >= 2) {
              for (var md2 = 0; md2 < 5; md2++)
                if (num(ppd[md2]) > 0 && !csFreedDay[aCs * 5 + md2] &&
                    csDayCount[aCs * 5 + md2] === 0) targetDay = md2;
            } else if (csWeekly[aCs] <= 5 &&
                csDayCount[aCs * 5 + aDay] >= 2) {
              for (var rd = 0; rd < 5; rd++)
                if (num(ppd[rd]) > 0 &&
                    csDayCount[aCs * 5 + rd] === 0) targetDay = rd;
            } else if (tDayCount[a.t * 5 + aDay] -
                ((teacherTargets[a.t] || [])[aDay] || 0) > 1.5) {
              var bestDev = 1e9;
              for (var sd = 0; sd < 5; sd++) {
                if (!(num(ppd[sd]) > 0)) continue;
                var dev2 = tDayCount[a.t * 5 + sd] -
                  ((teacherTargets[a.t] || [])[sd] || 0);
                if (dev2 < bestDev) { bestDev = dev2; targetDay = sd; }
              }
              if (targetDay === aDay) targetDay = -1;
            }
          }
          if (targetDay >= 0) {
            pool = byClass[a.c].filter(function (idx) {
              return slotDay[units[idx].slot] === targetDay;
            });
            if (!pool.length) pool = byClass[a.c];
          } else if (mode < 0.68) pool = byClass[a.c];
          else if (mode < 0.88) pool = byTeacher[a.t];
          else pool = null;
          j = pool ? pool[Math.floor(rng() * pool.length)]
            : Math.floor(rng() * units.length);
          if (j === i) continue;
          b = units[j];
          if (b.locked || b.slot === a.slot) continue;
          targetSlot = b.slot;
        }
        var list = b ? [a, b] : [a];
        var targets = b ? [b.slot, a.slot] : [targetSlot];
        var before = affectedCost(list, targets);
        addUnit(a, -1);
        if (b) addUnit(b, -1);
        var sa = a.slot;
        a.slot = targetSlot;
        if (b) b.slot = sa;
        addUnit(a, 1);
        if (b) addUnit(b, 1);
        var delta = affectedCost(list, targets) - before;
        if (delta <= 0 || rng() < Math.exp(-delta / temp)) {
          currentCost += delta;
          if (currentCost < bestCost - 0.001) {
            bestCost = currentCost;
            bestCostSlots = units.map(function (u) { return u.slot; });
          }
        } else {
          addUnit(a, -1);
          if (b) addUnit(b, -1);
          var sb = a.slot;
          a.slot = b ? b.slot : sa;
          if (b) b.slot = sb;
          addUnit(a, 1);
          if (b) addUnit(b, 1);
        }
      }
      if (sinceCheck >= 20000) {
        sinceCheck = 0;
        snapshotIfBest();
        if (hardOptimal()) {
          computeBad();
          if (!improveOptional) break;
        }
      }
    }
    snapshotIfBest();
    // Return the best state found (hard tuple first, then cost),
    // not wherever the walk ended. The cheapest state overall is
    // considered too, but only if its hard tuple is no worse.
    function loadSlots(slots) {
      units.forEach(function (u, k) {
        addUnit(u, -1); u.slot = slots[k]; addUnit(u, 1);
      });
    }
    loadSlots(bestCostSlots);
    var costHard = hardCounts(), costTotal = totalCost();
    if (costHard.conflicts < best.conflicts ||
        (costHard.conflicts === best.conflicts &&
         (costHard.mandatory < best.mandatory ||
          (costHard.mandatory === best.mandatory &&
           costTotal < bestHardCost - 0.001)))) {
      best = costHard;
      bestHardCost = costTotal;
    } else {
      loadSlots(bestSlots);
    }
    var cells = units.map(function (u) {
      var cell = { day: slotDay[u.slot], period: slotPeriod[u.slot],
        classId: u.classId, subject: u.subject, teacherId: u.teacherId };
      if (u.vacancy) cell.vacancy = true;
      if (u.homeroom) cell.homeroom = true;
      return cell;
    }).sort(function (x, y) {
      return x.day - y.day || x.period - y.period ||
        String(x.classId).localeCompare(String(y.classId));
    });
    var changed = units.filter(function (u) {
      return u.baseSlot >= 0 && u.slot !== u.baseSlot;
    }).length;
    return { cells: cells, unplaced: unplacedSeed,
      conflicts: best.conflicts, mandatory: best.mandatory,
      changed: changed, iterations: iterations };
  }

  /* mandatoryImpossibility(state) -> [{key,label,count,cause,message}]
     Proven impossibility only (pigeonhole bounds), never a guess:
     a mandatory constraint listed here cannot be met by ANY
     timetable with the current plan, manual sections and free
     conditions, so Mahmoud must change it to «إن أمكن» or change
     the data. Example from his school: a teacher with 5 sections
     of a 5-lesson subject under mandatory no-repeat needs a Friday
     lesson in every section, but Friday has 4 periods. */
  function mandatoryImpossibility(state) {
    var out = [];
    var ppd = configOf(state).periodsPerDay.map(function (x) { return num(x); });
    var shortDay = shortDayOf(ppd);
    var weekSlots = ppd.reduce(function (a, b) { return a + b; }, 0);
    var consByKey = {};
    constraintsOf(state).forEach(function (c) { consByKey[c.key] = c; });
    var req = requiredLessons(state, { seed: 42 });
    var byTeacherSubject = {}, teacherTotals = {}, subjectsByTid = {};
    var classSubject = {}, subjectTotals = {}, classTotals = {};
    req.forEach(function (e) {
      var subj = canonicalSubject(e.subject);
      classTotals[String(e.classId)] =
        (classTotals[String(e.classId)] || 0) + e.count;
      if (!e.teacherId) return;
      var k = String(e.teacherId) + '|' + subj;
      if (!byTeacherSubject[k]) byTeacherSubject[k] = {
        teacherId: e.teacherId, subject: subj,
        sections: 0, lessons: 0, weeklyMax: 0, counts: [] };
      var g = byTeacherSubject[k];
      g.sections++; g.lessons += e.count; g.counts.push(e.count);
      g.weeklyMax = Math.max(g.weeklyMax, e.count);
      teacherTotals[String(e.teacherId)] =
        (teacherTotals[String(e.teacherId)] || 0) + e.count;
      (subjectsByTid[String(e.teacherId)] =
        subjectsByTid[String(e.teacherId)] || {})[subj] = 1;
      var ck = String(e.classId) + '|' + subj;
      if (!classSubject[ck]) classSubject[ck] = {
        classId: String(e.classId), subject: subj,
        teacherId: e.teacherId, weekly: 0 };
      classSubject[ck].weekly += e.count;
      subjectTotals[subj] = (subjectTotals[subj] || 0) + e.count;
    });
    function availableSlots(teacher, subject, day) {
      var n = 0;
      for (var p = 1; p <= num(ppd[day]); p++)
        if (!isFreeBlocked(state, teacher, subject, day, p)) n++;
      return n;
    }
    // Slots open for at least one subject this teacher actually
    // teaches — the only sound availability for a proven bound
    // (a subject-scoped free condition must not block his other
    // subject).
    function teacherAvailDay(teacher, day) {
      var subjects = Object.keys(subjectsByTid[String(teacher.id)] || {});
      if (!subjects.length) subjects = canonicalSubjects(teacher.subjects);
      if (!subjects.length) subjects = [null];
      var n = 0;
      for (var p = 1; p <= num(ppd[day]); p++)
        if (subjects.some(function (subject) {
          return !isFreeBlocked(state, teacher, subject, day, p);
        })) n++;
      return n;
    }
    function teacherAvailTotal(teacher) {
      return ppd.reduce(function (a, count, day) {
        return a + teacherAvailDay(teacher, day);
      }, 0);
    }
    var dblCons = consByKey.doubleLesson;
    var doubleSubjects = dblCons && dblCons.enabled
      ? arr(dblCons.subjects).map(canonicalSubject) : [];
    function doubleSectionsOf(g) {
      if (doubleSubjects.indexOf(g.subject) < 0) return 0;
      return g.counts.filter(function (n) {
        return n >= 2 && n <= 5;
      }).length;
    }
    function proven(key, label, count, cause) {
      out.push({ key: key, label: label, count: count, cause: cause,
        message: '«' + label + '» مستحيل: ' + cause +
          '. غيّره إلى «إن أمكن».' });
    }
    function mandatoryCons(key) {
      var c = consByKey[key];
      return c && c.enabled && c.priority === 'mandatory' ? c : null;
    }
    // --- Availability (Claude review 2, item 4): a teacher whose
    // load exceeds his non-freed slots can never place them all;
    // name him BEFORE generation instead of returning 11 unplaced
    // lessons with no prior warning. Same for a class+subject
    // against its teacher's slots, a subject against its whole
    // teaching group, and a class against the week itself.
    Object.keys(teacherTotals).forEach(function (tid) {
      var teacher = teacherById(state, tid);
      if (!teacher) return;
      var free = teacherAvailTotal(teacher);
      if (teacherTotals[tid] > free) out.push({
        key: 'availability', label: 'خانات المعلم المتاحة',
        teacherId: teacher.id,
        count: teacherTotals[tid] - free, cause: teacher.name,
        message: teacher.name + ': نصابه ' + teacherTotals[tid] +
          ' والمتاح بعد التفريغ ' + free + ' خانة.' });
    });
    var csAvailCauses = [], csAvailMax = 0;
    Object.keys(classSubject).forEach(function (ck) {
      var cs = classSubject[ck];
      var teacher = teacherById(state, cs.teacherId);
      if (!teacher) return;
      var free = ppd.reduce(function (a, count, day) {
        return a + availableSlots(teacher, cs.subject, day);
      }, 0);
      if (cs.weekly > free) {
        csAvailMax = Math.max(csAvailMax, cs.weekly - free);
        csAvailCauses.push('شعبة ' + classLabel(cs.classId) + ' (' +
          cs.subject + '): ' + cs.weekly + ' حصص أسبوعياً ومعلمها ' +
          teacher.name + ' متاح له ' + free + ' خانة فقط');
      }
    });
    if (csAvailCauses.length) out.push({
      key: 'availability', label: 'خانات المعلم المتاحة',
      count: csAvailMax, cause: csAvailCauses.join('؛ '),
      message: 'خانات غير كافية: ' + csAvailCauses.join('؛ ') + '.' });
    Object.keys(subjectTotals).forEach(function (subj) {
      var capacity = 0, names = [];
      Object.keys(byTeacherSubject).forEach(function (k) {
        var g = byTeacherSubject[k];
        if (g.subject !== subj) return;
        var teacher = teacherById(state, g.teacherId);
        if (!teacher) return;
        names.push(teacher.name);
        capacity += Math.min(g.lessons, ppd.reduce(
          function (a, count, day) {
            return a + availableSlots(teacher, subj, day);
          }, 0));
      });
      if (subjectTotals[subj] > capacity) out.push({
        key: 'availability', label: 'خانات معلمي المادة المتاحة',
        count: subjectTotals[subj] - capacity,
        cause: subj + ': ' + subjectTotals[subj] + ' حصة وسعة معلميها (' +
          names.join('، ') + ') بعد التفريغ ' + capacity,
        message: subj + ': تحتاج ' + subjectTotals[subj] +
          ' حصة وسعة معلميها بعد التفريغ ' + capacity + '.' });
    });
    Object.keys(classTotals).forEach(function (cid) {
      if (classTotals[cid] > weekSlots) out.push({
        key: 'availability', label: 'خانات الشعبة في الأسبوع',
        count: classTotals[cid] - weekSlots,
        cause: 'شعبة ' + classLabel(cid) + ': ' + classTotals[cid] +
          ' حصة مطلوبة والأسبوع ' + weekSlots + ' خانة',
        message: 'شعبة ' + classLabel(cid) + ': مطلوب ' +
          classTotals[cid] + ' حصة والأسبوع ' + weekSlots + ' خانة.' });
    });
    // --- No-repeat, counting the double-lesson exemption in the
    // capacity (item 3): each chosen-double section may repeat
    // once a week as an adjacent pair, so capacity grows by at
    // most one per such section, and only where a day actually
    // has room for the extra lesson. Without this the bound
    // declared 3 impossible while the generator achieved 2.
    var noRepeat = mandatoryCons('noRepeatSubjectDay');
    if (noRepeat) {
      var excessTotal = 0, causes = [];
      Object.keys(byTeacherSubject).forEach(function (k) {
        var g = byTeacherSubject[k];
        if (g.weeklyMax > 5) return; // repeats allowed adjacent
        var teacher = teacherById(state, g.teacherId);
        if (!teacher) return;
        var capacity = 0, extraRoom = 0;
        var dblSections = doubleSectionsOf(g);
        ppd.forEach(function (count, day) {
          var av = availableSlots(teacher, g.subject, day);
          capacity += Math.min(av, g.sections);
          extraRoom += Math.max(0,
            Math.min(av, g.sections + dblSections) - g.sections);
        });
        capacity += Math.min(dblSections, extraRoom);
        if (g.lessons > capacity) {
          excessTotal += g.lessons - capacity;
          causes.push(teacher.name + ' (' + g.subject + '): ' +
            g.sections + ' شعبة، ' + g.lessons +
            ' حصة أسبوعياً، وأقصى ما يمكن دون تكرار في اليوم ' +
            capacity + (dblSections
              ? ' (مع احتساب استثناء الحصة المزدوجة)' : '') +
            ' لأن ' + CONFIG.DAYS[shortDay] + ' فيه ' +
            num(ppd[shortDay]) + ' حصص فقط');
        }
      });
      if (excessTotal > 0)
        proven('noRepeatSubjectDay', noRepeat.label, excessTotal,
          causes.join('؛ '));
    }
    // --- Subject spread: same teacher-capacity argument with the
    // per-day cap ceil(weekly/5) (+1 on the one double day).
    var spread = mandatoryCons('subjectSpread');
    if (spread) {
      var spreadExcess = 0, spreadCauses = [];
      Object.keys(byTeacherSubject).forEach(function (k) {
        var g = byTeacherSubject[k];
        var teacher = teacherById(state, g.teacherId);
        if (!teacher) return;
        var cap = Math.max(1, Math.ceil(g.weeklyMax / 5));
        var dblSections = doubleSectionsOf(g);
        var capacity = 0, extraRoom = 0;
        ppd.forEach(function (count, day) {
          var av = availableSlots(teacher, g.subject, day);
          capacity += Math.min(av, cap * g.sections);
          extraRoom += Math.max(0, Math.min(av,
            cap * g.sections + dblSections) - cap * g.sections);
        });
        capacity += Math.min(dblSections, extraRoom);
        // Per-section plan bound too.
        var planCapacity = g.counts.reduce(function (a, n) {
          var c = Math.max(1, Math.ceil(n / 5));
          var dbl = doubleSubjects.indexOf(g.subject) >= 0 &&
            n >= 2 && n <= 5 ? 1 : 0;
          return a + Math.min(n, 5 * c + dbl);
        }, 0);
        capacity = Math.min(capacity, planCapacity);
        if (g.lessons > capacity) {
          spreadExcess += g.lessons - capacity;
          spreadCauses.push(teacher.name + ' (' + g.subject + '): ' +
            g.lessons + ' حصة وأقصى ما ينتشر على الأيام بسقف ' +
            cap + ' في اليوم للشعبة هو ' + capacity);
        }
      });
      if (spreadExcess > 0)
        proven('subjectSpread', spread.label, spreadExcess,
          spreadCauses.join('؛ '));
    }
    // --- Sport late: sport lessons against the allowed slots.
    var sport = mandatoryCons('sportLate');
    if (sport) {
      var sportExcess = 0, sportCauses = [];
      Object.keys(byTeacherSubject).forEach(function (k) {
        var g = byTeacherSubject[k];
        if (g.subject !== 'التربية الرياضية') return;
        var teacher = teacherById(state, g.teacherId);
        if (!teacher) return;
        var allowed = 0;
        ppd.forEach(function (count, day) {
          var lastAllowed = num(count) >= 6
            ? count - num(sport.value, 2) : count;
          for (var p = 1; p <= lastAllowed; p++)
            if (!isFreeBlocked(state, teacher, g.subject, day, p))
              allowed++;
        });
        if (g.lessons > allowed) {
          sportExcess += g.lessons - allowed;
          sportCauses.push(teacher.name + ': ' + g.lessons +
            ' حصة رياضة والخانات المسموحة بعيداً عن آخر اليوم ' +
            allowed);
        }
      });
      if (sportExcess > 0)
        proven('sportLate', sport.label, sportExcess,
          sportCauses.join('؛ '));
    }
    // --- Min daily free: a teacher's load against the slots left
    // after reserving his chosen free periods every day.
    var minFree = mandatoryCons('minDailyFree');
    if (minFree) {
      var mfExcess = 0, mfCauses = [];
      Object.keys(teacherTotals).forEach(function (tid) {
        var teacher = teacherById(state, tid);
        if (!teacher || isGroupTeacher(teacher)) return;
        var capacity = 0;
        ppd.forEach(function (count, day) {
          // Friday exempt: no free periods reserved there.
          capacity += Math.min(teacherAvailDay(teacher, day),
            day === shortDay ? num(count)
              : Math.max(0, num(count) - num(minFree.value, 1)));
        });
        if (teacherTotals[tid] > capacity) {
          mfExcess += teacherTotals[tid] - capacity;
          mfCauses.push(teacher.name + ': نصابه ' +
            teacherTotals[tid] + ' وسعة أيامه بعد حجز ' +
            num(minFree.value, 1) + ' فراغ كل يوم عدا الجمعة ' +
            capacity);
        }
      });
      if (mfExcess > 0)
        proven('minDailyFree', minFree.label, mfExcess,
          mfCauses.join('؛ '));
    }
    // --- Day balance: exact minimum violations per teacher by
    // integer allocation against the same targets the counter
    // uses (delegated days excluded), capped by available slots.
    var balance = mandatoryCons('dayBalance');
    if (balance) {
      var balanceTargetsF = fridayFillTargets(state,
        consByKey.fridayFill, teacherTotals, ppd);
      var balanceExcess = 0, balanceCauses = [];
      Object.keys(teacherTotals).forEach(function (tid) {
        var teacher = teacherById(state, tid);
        if (!teacher) return;
        var total = teacherTotals[tid];
        var targets = teacherDayTargets(state, teacher, total, ppd,
          fridayTargetFor(consByKey, total, ppd,
            { target: balanceTargetsF[tid] }),
          Object.keys(subjectsByTid[tid] || {}));
        var caps = ppd.map(function (count, day) {
          return teacherAvailDay(teacher, day);
        });
        if (caps.reduce(function (a, b) { return a + b; }, 0) < total)
          return; // availability already names this teacher
        var dp = [0];
        for (var i = 1; i <= total; i++) dp.push(Infinity);
        ppd.forEach(function (count, day) {
          var next = [];
          for (var i2 = 0; i2 <= total; i2++) next.push(Infinity);
          for (var used = 0; used <= total; used++) {
            if (!isFinite(dp[used])) continue;
            for (var load = 0; load <= Math.min(caps[day],
                total - used); load++) {
              var dev = Math.abs(load - targets[day]);
              var cost = dev > 1 ? Math.ceil(dev - 1) : 0;
              if (dp[used] + cost < next[used + load])
                next[used + load] = dp[used] + cost;
            }
          }
          dp = next;
        });
        if (isFinite(dp[total]) && dp[total] > 0) {
          balanceExcess += dp[total];
          balanceCauses.push(teacher.name + ': نصابه ' + total +
            ' على أيام دوامه، وأقرب توزيع ممكن يخالف التوازن بـ' +
            dp[total]);
        }
      });
      if (balanceExcess > 0)
        proven('dayBalance', balance.label, balanceExcess,
          balanceCauses.join('؛ '));
    }
    // --- Double lesson: no adjacent available pair for a section.
    var dbl = mandatoryCons('doubleLesson');
    if (dbl && doubleSubjects.length) {
      var dblExcess = 0, dblCauses = [];
      Object.keys(classSubject).forEach(function (ck) {
        var cs = classSubject[ck];
        if (doubleSubjects.indexOf(cs.subject) < 0 ||
            cs.weekly < 2) return;
        var teacher = teacherById(state, cs.teacherId);
        if (!teacher) return;
        var hasPair = false;
        ppd.forEach(function (count, day) {
          for (var p = 1; p < count; p++)
            if (!isFreeBlocked(state, teacher, cs.subject, day, p) &&
                !isFreeBlocked(state, teacher, cs.subject, day, p + 1))
              hasPair = true;
        });
        if (!hasPair) {
          dblExcess++;
          dblCauses.push('شعبة ' + classLabel(cs.classId) + ' (' +
            cs.subject + '): لا حصتان متتاليتان متاحتان لمعلمها ' +
            teacher.name);
        }
      });
      if (dblExcess > 0)
        proven('doubleLesson', dbl.label, dblExcess,
          dblCauses.join('؛ '));
    }
    // --- Two-lesson spread: weekly total against the per-day cap.
    var twoSpread = mandatoryCons('twoLessonSpread');
    if (twoSpread) {
      var twoBySubject = {};
      Object.keys(classSubject).forEach(function (ck) {
        var cs = classSubject[ck];
        if (cs.weekly === 2)
          twoBySubject[cs.subject] = (twoBySubject[cs.subject] || 0) + 1;
      });
      var twoExcess = 0, twoCauses = [];
      Object.keys(twoBySubject).forEach(function (subj) {
        var sections = twoBySubject[subj];
        if (sections < 2) return;
        var capDay = Math.ceil(sections * 2 / 5) + 1;
        if (sections * 2 > 5 * capDay) {
          twoExcess += sections * 2 - 5 * capDay;
          twoCauses.push(subj + ': ' + (sections * 2) +
            ' حصة وسقف اليوم ' + capDay + ' على خمسة أيام = ' +
            (5 * capDay));
        }
      });
      if (twoExcess > 0)
        proven('twoLessonSpread', twoSpread.label, twoExcess,
          twoCauses.join('؛ '));
    }
    // --- Subject time fairness: at most one late lesson per
    // class+subject without a violation.
    var timeFair = mandatoryCons('subjectTimeFairness');
    if (timeFair) {
      var nonLate = ppd.reduce(function (a, count) {
        return a + (count >= 6 ? count - 2 : count);
      }, 0);
      var fairExcess = 0, fairCauses = [];
      Object.keys(classSubject).forEach(function (ck) {
        var cs = classSubject[ck];
        if (cs.weekly >= 2 && cs.weekly > nonLate + 1) {
          fairExcess += cs.weekly - (nonLate + 1);
          fairCauses.push('شعبة ' + classLabel(cs.classId) + ' (' +
            cs.subject + '): ' + cs.weekly +
            ' حصص والخانات غير المتأخرة ' + nonLate);
        }
      });
      if (fairExcess > 0)
        proven('subjectTimeFairness', timeFair.label, fairExcess,
          fairCauses.join('؛ '));
    }
    // --- Homeroom slot that can never be satisfied as configured.
    var home = mandatoryCons('homeroomLessons');
    if (home) {
      var homeExcess = 0, homeCauses = [];
      arr(state && state.classes).map(String).forEach(function (cid) {
        var teacher = homeroomTeacherForClass(state, cid);
        if (teacher && isGroupTeacher(teacher)) return; // optional
        var subj = teacher ? homeroomSubjectOf(teacher) : '';
        var plan = planForClass(state, cid);
        var inPlan = subj && Object.keys(plan).some(function (x) {
          return canonicalSubject(x) === subj && num(plan[x]) > 0;
        });
        if (home.period > num(ppd[home.day])) {
          homeExcess++;
          homeCauses.push('التوقيت المحدد خارج حصص ' +
            CONFIG.DAYS[home.day]);
        } else if (!teacher) {
          homeExcess++;
          homeCauses.push('شعبة ' + classLabel(cid) + ' بلا رائد صف');
        } else if (!inPlan) {
          homeExcess++;
          homeCauses.push('مادة رائد شعبة ' + classLabel(cid) +
            ' ليست في خطتها');
        }
      });
      if (homeExcess > 0)
        proven('homeroomLessons', home.label, homeExcess,
          homeCauses.join('؛ '));
    }
    var mc = consByKey.maxConsecutive;
    var mcLimit = mc && mc.enabled ? mandatoryRunLimit(mc) : null;
    if (mcLimit != null) {
      var mcExcess = 0, mcCauses = [];
      Object.keys(teacherTotals).forEach(function (tid) {
        var teacher = teacherById(state, tid);
        if (!teacher) return;
        var capacity = 0;
        ppd.forEach(function (count, day) {
          var avail = teacherAvailDay(teacher, day);
          if (avail >= count) {
            // Exact max lessons in `count` periods with run <= limit:
            // pattern limit-on, one-off, repeated.
            var blocks = Math.floor(count / (mcLimit + 1));
            var rem = count % (mcLimit + 1);
            capacity += blocks * mcLimit + Math.min(rem, mcLimit);
          } else capacity += avail; // blocked gaps only help runs
        });
        if (teacherTotals[tid] > capacity) {
          mcExcess += teacherTotals[tid] - capacity;
          mcCauses.push(teacher.name + ': نصابه ' +
            teacherTotals[tid] + ' حصة وأقصى ما يمكن بسلسلة لا تتجاوز ' +
            mcLimit + ' هو ' + capacity);
        }
      });
      if (mcExcess > 0)
        proven('maxConsecutive', mc.label, mcExcess,
          mcCauses.join('؛ '));
    }
    var ff = mandatoryCons('fridayFill');
    if (ff) {
      var targets = fridayFillTargets(state, ff, teacherTotals, ppd);
      var wantTotal = Object.keys(targets).reduce(function (a, tid) {
        return a + Math.min(targets[tid].want, num(ppd[shortDay]));
      }, 0);
      var fridayCapacity = arr(state && state.classes).length *
        num(ppd[shortDay]);
      if (wantTotal > fridayCapacity)
        proven('fridayFill', ff.label, wantTotal - fridayCapacity,
          'مجموع حصص ' + CONFIG.DAYS[shortDay] + ' المطلوبة ' +
          wantTotal + ' وسعة ' + CONFIG.DAYS[shortDay] + ' كلها ' +
          fridayCapacity + ' حصة (' +
          arr(state && state.classes).length + ' شعبة × ' +
          num(ppd[shortDay]) + ')');
    }
    // No joint Friday-fill + min-free bound: Friday is exempt
    // from min daily free (Mahmoud 2026-12-26), so mandatory
    // Friday fill and mandatory daily free no longer conflict.
    // Red line (Mahmoud 2026-12-26): never 3 lessons of one
    // subject for one section in one day. It is a hard ban in the
    // optimiser; the only excuse is a proven impossibility named
    // to him: weekly lessons exceed 2 per available day for that
    // section+subject (teacher freed whole days shrink the cap).
    var tripleBound = 0, tripleExamples = [];
    Object.keys(classSubject).forEach(function (ck) {
      var cs = classSubject[ck];
      var teacher = teacherById(state, cs.teacherId);
      if (!teacher) return;
      var cap = 0, availDays = 0;
      ppd.forEach(function (count, day) {
        var avail = availableSlots(teacher, cs.subject, day);
        if (avail > 0) availDays++;
        cap += Math.min(2, avail, num(count));
      });
      var excess = cs.weekly - cap;
      if (excess > 0) {
        tripleBound += excess;
        if (tripleExamples.length < 3)
          tripleExamples.push(cs.subject + ' ' +
            classLabel(cs.classId) + ' (' + cs.weekly +
            ' أسبوعياً على ' + availDays + ' أيام متاحة)');
      }
    });
    if (tripleBound > 0) out.push({ key: 'tripleDay',
      label: 'لا 3 حصص مادة واحدة للشعبة في يوم',
      count: tripleBound,
      cause: 'حصص المادة الأسبوعية تتجاوز حصتين في كل يوم متاح: ' +
        tripleExamples.join('، '),
      message: 'خط أحمر تعذّر تنفيذه لاستحالة مثبتة: «لا 3 حصص ' +
        'مادة واحدة للشعبة في يوم» — السبب: حصص المادة ' +
        'الأسبوعية تتجاوز حصتين في كل يوم متاح بعد الانتداب ' +
        'والتفريغ (' +
        tripleExamples.join('، ') + ')، فلا بد من ثلاثية في ' +
        tripleBound + ' موضع على الأقل. عدّل التفريغ أو الشعب ' +
        'ثم أعد التوليد.' });
    return out;
  }

  /* mandatoryProvenBound(state) — proven lower bound on TOTAL
     mandatory violations: individual bounds sum, except the
     joint Friday+free bound replaces (never adds to) the two
     individual bounds it overlaps, and availability (unplaced
     lessons, not mandatory violations) is excluded. */
  function mandatoryProvenBound(state) {
    var individual = 0, pair = 0, joint = 0;
    mandatoryImpossibility(state).forEach(function (p) {
      if (p.key === 'availability' || p.key === 'tripleDay') return;
      if (p.key === 'fridayFill+minDailyFree') joint = p.count;
      else if (p.key === 'fridayFill' || p.key === 'minDailyFree')
        pair += p.count;
      else individual += p.count;
    });
    return individual + Math.max(pair, joint);
  }

  /* generationFeasibility(state) -> {impossible:[...], overloaded:[...]}
     Checked BEFORE generation (Claude review items 5-6, verified):
     proven-impossible mandatory constraints named with their cause,
     and teachers whose manual sections already exceed their cap
     (social-studies 29 against a default 25 silently lost 4-6
     lessons inside the generator). The UI names both and asks
     before searching on data that cannot complete. */
  function generationFeasibility(state) {
    // Deserved load from plan + manual sections. requiredLessons
    // is already trimmed to the cap, so it can never show the
    // overload; assignment + cap deficit is the true total
    // (social studies 29 with cap 25 -> 25 + 4).
    var loads = teacherLoads(state);
    var totals = {};
    Object.keys(loads).forEach(function (id) {
      var l = loads[id] || {};
      totals[id] = num(l.assignmentTotal != null
        ? l.assignmentTotal : l.total) + num(l.deficit);
    });
    var overloaded = [];
    teachersOf(state).forEach(function (t) {
      if (isGroupTeacher(t)) return;
      var total = totals[String(t.id)] || 0;
      var max = effectiveMax(state, t);
      if (total > max) overloaded.push({
        teacherId: t.id, name: t.name, total: total, max: max,
        excess: total - max,
        message: t.name + ': نصابه ' + total + ' وحده ' + max +
          '، سيوزع كاملاً ويظهر تجاوز الحد. ارفع حده الفردي.'
      });
    });
    return { impossible: mandatoryImpossibility(state),
      overloaded: overloaded, warnings: feasibilityWarnings(state) };
  }
  /* Tight-but-not-proven warnings: named as تعذّر/ضغط, never as
     proven impossibility (Claude review 2, item 8). Sport load
     exactly equal to the allowed slots (26 = 26 on Mahmoud's
     school) leaves no slack against the consecutive-run limit. */
  function feasibilityWarnings(state) {
    var warnings = [];
    var consByKey = {};
    constraintsOf(state).forEach(function (c) { consByKey[c.key] = c; });
    var sport = consByKey.sportLate;
    if (sport && sport.enabled && sport.priority === 'mandatory') {
      var ppd = configOf(state).periodsPerDay.map(function (x) {
        return num(x);
      });
      var totals = {};
      requiredLessons(state, { seed: 42 }).forEach(function (e) {
        if (e.teacherId &&
            canonicalSubject(e.subject) === 'التربية الرياضية')
          totals[String(e.teacherId)] =
            (totals[String(e.teacherId)] || 0) + e.count;
      });
      Object.keys(totals).forEach(function (tid) {
        var teacher = teacherById(state, tid);
        if (!teacher) return;
        var allowed = 0;
        ppd.forEach(function (count, day) {
          var lastAllowed2 = num(count) >= 6
            ? count - num(sport.value, 2) : count;
          for (var per = 1; per <= lastAllowed2; per++)
            if (!isFreeBlocked(state, teacher, 'التربية الرياضية',
                day, per)) allowed++;
        });
        if (totals[tid] > 0 && totals[tid] === allowed) warnings.push({
          key: 'sportLate', teacherId: teacher.id,
          message: teacher.name + ': رياضة ' + totals[tid] +
            ' بقدر الخانات المسموحة تماماً، بلا هامش.' });
      });
    }
    return warnings;
  }
  function changedApprovalThreshold(baseCells) {
    return Math.max(20, Math.ceil(num(baseCells) * 0.25));
  }

  /* generationReplacementCheck(state, result) — Claude review item
     9, verified: generation used to replace the current timetable
     unconditionally, even when the new copy was worse (quality
     62 -> 60 with missing lessons). Worse = more conflicts, more
     unplaced, or more mandatory violations than the current grid;
     the UI then shows the comparison and asks before applying. */
  function generationReplacementCheck(state, result) {
    var cells = cellsOf(state).filter(function (c) { return !c.formal; });
    if (!cells.length || !result)
      return { worse: false, needsApproval: false, current: null,
        next: null, reasons: [], changedFromBase: 0 };
    var curMand = constraintViolations(state, cells)
      .filter(function (v) { return v.priority === 'mandatory'; })
      .reduce(function (a, v) { return a + v.count; }, 0);
    var cur = {
      cells: cells.length,
      conflicts: timetableConflicts(state, cells).length,
      unplaced: arr(state.timetable && state.timetable.unplaced)
        .reduce(function (a, u) { return a + num(u.count, 1); }, 0),
      mandatory: curMand,
      quality: state.timetable && state.timetable.quality
        ? num(state.timetable.quality.overall) : null
    };
    var next = {
      cells: arr(result.cells).length,
      conflicts: arr(result.conflicts).length,
      unplaced: arr(result.unplaced)
        .reduce(function (a, u) { return a + num(u.count, 1); }, 0),
      mandatory: arr(result.mandatoryUnmet)
        .reduce(function (a, v) { return a + num(v.count); }, 0),
      quality: result.qualityOverall != null
        ? num(result.qualityOverall) : null,
      changedFromBase: result.changedFromBase != null
        ? num(result.changedFromBase)
        : changedFromBaseCount(cells, arr(result.cells))
    };
    var reasons = [];
    if (next.conflicts > cur.conflicts)
      reasons.push('التعارضات ' + cur.conflicts + ' ← ' + next.conflicts);
    if (next.unplaced > cur.unplaced)
      reasons.push('الحصص بلا توزيع ' + cur.unplaced + ' ← ' +
        next.unplaced);
    if (next.mandatory > cur.mandatory)
      reasons.push('مخالفات القيود الإلزامية ' + cur.mandatory +
        ' ← ' + next.mandatory);
    var worse = reasons.length > 0;
    // Design note (Claude review 2): in update mode a wholly new
    // copy that changes most of the timetable is never accepted
    // silently for one fewer violation — explicit approval with
    // the changed-cell count, even when it is not «worse».
    var wholesale = generationModeOf(state) !== 'fresh' &&
      next.changedFromBase > changedApprovalThreshold(cells.length);
    if (next.changedFromBase > 20)
      reasons.push('الخانات المتغيرة عن الجدول الحالي ' +
        next.changedFromBase + ' من ' + cells.length);
    return { worse: worse, needsApproval: worse || wholesale,
      wholesaleChange: wholesale,
      changedFromBase: next.changedFromBase,
      current: cur, next: next, reasons: reasons };
  }

  /* Cap automatic generation drafts (Claude review, localStorage
     suspicion): each draft is ~50k chars inside the saved state,
     so unbounded drafts eventually fill localStorage and the draft
     write fails. Manual/comprehensive backups are never pruned. */
  var GENERATION_DRAFT_LIMIT = 20;
  function pruneGenerationDrafts(state, limit) {
    var keep = limit != null ? Math.max(1, Math.floor(num(limit)))
      : GENERATION_DRAFT_LIMIT;
    var list = backupsOf(state);
    var genIdx = [];
    list.forEach(function (b, i) {
      if (b && b.kind === 'generation') genIdx.push(i);
    });
    if (genIdx.length <= keep) return 0;
    var drop = {};
    genIdx.slice(0, genIdx.length - keep).forEach(function (i) {
      drop[i] = 1;
    });
    state.timetableBackups = list.filter(function (b, i) {
      return !drop[i];
    });
    return Object.keys(drop).length;
  }

  /*
   * repairFromBase(state, baseCells, opts) — least-change regeneration:
   * start from the current timetable's valid cells, fill what is
   * missing, then hill-climb with local swaps/moves/replacements that
   * reduce conflicts and (new) constraint violations, charging every
   * changed cell so most of the timetable survives a constraint tweak.
   * Returns null when the base covers too little to be worth repairing.
   */
  function repairFromBase(state, baseCells, opts) {
    opts = opts || {};
    var ppd = configOf(state).periodsPerDay;
    var classSet = {}, teacherMap = {};
    arr(state && state.classes).forEach(function (c) { classSet[String(c)] = 1; });
    teachersOf(state).forEach(function (t) { teacherMap[String(t.id)] = t; });
    var req = requiredLessons(state, { seed: opts.seed != null ? opts.seed : 42 });
    var reqCounts = {}, reqTotal = 0, unplacedSeed = [];
    req.forEach(function (e) {
      if (!e.teacherId) {
        unplacedSeed.push({ classId: e.classId, subject: e.subject,
          teacherId: null, count: e.count,
          reason: e.reason || 'لا يوجد معلم مسند' });
        return;
      }
      var k = [String(e.classId), canonicalSubject(e.subject),
        String(e.teacherId)].join('|');
      reqCounts[k] = (reqCounts[k] || 0) + e.count;
      reqTotal += e.count;
    });
    if (!reqTotal) return null;
    var cells = [], seenClass = {}, seenTeacher = {}, dropped = 0;
    arr(baseCells).forEach(function (c) {
      if (!c || c.formal || !classSet[String(c.classId)] ||
          !teacherMap[String(c.teacherId)] ||
          c.day < 0 || c.day > 4 || c.period < 1 || c.period > num(ppd[c.day])) {
        dropped++; return;
      }
      var ck = c.classId + '|' + c.day + '|' + c.period;
      var tk = c.teacherId + '|' + c.day + '|' + c.period;
      if (seenClass[ck] || seenTeacher[tk]) { dropped++; return; }
      seenClass[ck] = 1; seenTeacher[tk] = 1;
      var cell = { day: c.day, period: c.period, classId: String(c.classId),
        subject: c.subject, teacherId: c.teacherId };
      if (c.vacancy) cell.vacancy = true;
      if (c.homeroom) cell.homeroom = true;
      cells.push(cell);
    });
    var baseCounts = {};
    cells.forEach(function (c) {
      var k = [String(c.classId), canonicalSubject(c.subject),
        String(c.teacherId)].join('|');
      baseCounts[k] = (baseCounts[k] || 0) + 1;
    });
    var matched = Object.keys(reqCounts).reduce(function (a, k) {
      return a + Math.min(reqCounts[k], baseCounts[k] || 0);
    }, 0);
    if (!opts.repairOnly && matched < reqTotal * 0.8) return null;
    var consByKey = {};
    constraintsOf(state).forEach(function (c) { consByKey[c.key] = c; });
    var baseSigCounts = {};
    arr(baseCells).filter(function (c) { return !c.formal; }).forEach(function (c) {
      var k = cellSignature(c);
      baseSigCounts[k] = (baseSigCounts[k] || 0) + 1;
    });
    var csWeekly = {}, reqTotals = {};
    Object.keys(reqCounts).forEach(function (k) {
      var parts = k.split('|');
      var ck = parts[0] + '|' + parts.slice(1, -1).join('|');
      csWeekly[ck] = (csWeekly[ck] || 0) + reqCounts[k];
      var tid = parts[parts.length - 1];
      reqTotals[tid] = (reqTotals[tid] || 0) + reqCounts[k];
    });
    var blockedCache = {};
    var hasFreeConditions = arr(state && state.freeConditions).length > 0;
    function blocked(cell) {
      if (!hasFreeConditions) return false;
      var k = [cell.teacherId, cell.subject, cell.day, cell.period].join('|');
      if (blockedCache[k] == null)
        blockedCache[k] = isFreeBlocked(state,
          teacherMap[String(cell.teacherId)], cell.subject,
          cell.day, cell.period);
      return blockedCache[k];
    }
    // Fast mandatory counter for repair candidate evaluation:
    // every mandatory kind constraintViolations can report
    // (maxConsecutive band, fridayFill, minDailyFree, homeroom,
    // subjectSpread, sportLate, doubleLesson, twoLessonSpread,
    // subjectTimeFairness) counted directly, no details. The
    // fixed programming priorities are not mandatory violations
    // and stay priced separately. Audit 2026-12-25: minDailyFree
    // was missing here, so update-current repair never saw the
    // new mandatory free-period violations it had to fix.
    var fastMandatoryPossible = true; // all mandatory kinds counted below
    var homeExpected = null, homeInvalid = 0;
    if (consByKey.homeroomLessons && consByKey.homeroomLessons.enabled &&
        consByKey.homeroomLessons.priority === 'mandatory') {
      homeExpected = {};
      arr(state && state.classes).map(String).forEach(function (cid) {
        var t = homeroomTeacherForClass(state, cid);
        if (t && isGroupTeacher(t)) return; // invalid, not mandatory
        var subj = t ? homeroomSubjectOf(t) : '';
        var plan = planForClass(state, cid);
        var inPlan = subj && Object.keys(plan).some(function (x) {
          return canonicalSubject(x) === subj && num(plan[x]) > 0;
        });
        if (t && inPlan &&
            consByKey.homeroomLessons.period <=
              num(ppd[consByKey.homeroomLessons.day]))
          homeExpected[cid] = { teacherId: String(t.id), subject: subj };
        else homeInvalid++;
      });
    }
    var fridayTargetsF = fridayFillTargets(state,
      consByKey.fridayFill, reqTotals, ppd);
    function fastMandatoryCount(list) {
      var count = homeInvalid, csd = {}, tp = {}, totals = {}, fri = {};
      var td = {}, classSlot = {}, csCells = {}, subjectDay = {};
      var subjectsFast = {};
      var shortDay = shortDayOf(ppd);
      list.forEach(function (c) {
        var canon = canonicalSubject(c.subject);
        (subjectsFast[String(c.teacherId)] =
          subjectsFast[String(c.teacherId)] || {})[canon] = 1;
        var ck = c.classId + '|' + canon + '|' + c.day;
        (csd[ck] = csd[ck] || []).push(c.period);
        var tk = c.teacherId + '|' + c.day;
        (tp[tk] = tp[tk] || []).push(c.period);
        td[tk] = (td[tk] || 0) + 1;
        totals[c.teacherId] = (totals[c.teacherId] || 0) + 1;
        if (c.day === shortDay) fri[c.teacherId] = (fri[c.teacherId] || 0) + 1;
        classSlot[c.classId + '|' + c.day + '|' + c.period] = canon;
        var csk = c.classId + '|' + canon;
        (csCells[csk] = csCells[csk] || []).push(c);
        var sdk = canon + '|' + c.day;
        subjectDay[sdk] = (subjectDay[sdk] || 0) + 1;
        if (homeExpected && homeExpected[String(c.classId)] &&
            c.day === consByKey.homeroomLessons.day &&
            c.period === consByKey.homeroomLessons.period) {
          var exp = homeExpected[String(c.classId)];
          if (String(c.teacherId) !== exp.teacherId ||
              canon !== exp.subject) count++;
          exp._seen = true;
        }
      });
      if (homeExpected) Object.keys(homeExpected).forEach(function (cid) {
        if (!homeExpected[cid]._seen) count++;
        delete homeExpected[cid]._seen;
      });
      function mandatoryOn(key) {
        var c = consByKey[key];
        return c && c.enabled && c.priority === 'mandatory' ? c : null;
      }
      if (mandatoryOn('noRepeatSubjectDay') || mandatoryOn('subjectSpread')) {
        var dblCons = consByKey.doubleLesson;
        var exemptFast = doubleExemptDays(csd, function (cid, subj, tk) {
          return csWeekly[tk] || 0;
        }, dblCons && dblCons.enabled ? arr(dblCons.subjects) : []);
        Object.keys(csd).forEach(function (k) {
          var ps = csd[k].slice().sort(function (a, b) { return a - b; });
          var parts = k.split('|');
          var day = Number(parts[parts.length - 1]);
          var tk = parts.slice(0, -1).join('|');
          var weekly = csWeekly[tk] || 0;
          var exempt = exemptFast[tk] === day;
          if (mandatoryOn('noRepeatSubjectDay'))
            count += repeatExcess(ps, weekly, exempt);
          if (mandatoryOn('subjectSpread')) {
            var cap = Math.max(1, Math.ceil(weekly / 5)) +
              (exempt ? 1 : 0);
            if (ps.length > cap) count += ps.length - cap;
          }
        });
      }
      var mc = consByKey.maxConsecutive;
      var mcMandLimit = mc && mc.enabled ? mandatoryRunLimit(mc) : null;
      if (mcMandLimit != null)
        Object.keys(tp).forEach(function (k) {
          var ps = tp[k].slice().sort(function (a, b) { return a - b; });
          var run = 1;
          for (var i = 1; i <= ps.length; i++) {
            if (i < ps.length && ps[i] === ps[i - 1] + 1) { run++; continue; }
            if (run > mcMandLimit) count += run - mcMandLimit;
            run = 1;
          }
        });
      if (consByKey.fridayFill && consByKey.fridayFill.enabled)
        Object.keys(reqTotals).forEach(function (tid) {
          var w = fridayTargetsF[tid];
          if (w && w.priority === 'mandatory') {
            var want = Math.min(w.want, num(ppd[shortDay]));
            if ((fri[tid] || 0) < want) count += want - (fri[tid] || 0);
          }
        });
      if (mandatoryOn('dayBalance'))
        Object.keys(reqTotals).forEach(function (tid) {
          var targets = teacherDayTargets(state,
            teacherMap[String(tid)] || { id: tid }, reqTotals[tid], ppd,
            fridayTargetFor(consByKey, reqTotals[tid], ppd,
              { target: fridayTargetsF[tid] }));
          ppd.forEach(function (x, day) {
            if (!num(x)) return;
            var dev = Math.abs((td[tid + '|' + day] || 0) - targets[day]);
            if (dev > 1) count += Math.ceil(dev - 1);
          });
        });
      var minFreeFast = mandatoryOn('minDailyFree');
      if (minFreeFast && list.length) {
        var wantFreeFast = num(minFreeFast.value, 1);
        var freeTids = {};
        Object.keys(reqTotals).forEach(function (tid) {
          freeTids[tid] = 1;
        });
        Object.keys(totals).forEach(function (tid) {
          freeTids[tid] = 1;
        });
        Object.keys(freeTids).forEach(function (tid) {
          var loadFast = reqTotals[tid] > 0 ? reqTotals[tid]
            : (totals[tid] || 0);
          if (!(loadFast > 0)) return;
          var tFast = teacherMap[String(tid)];
          if (tFast && isGroupTeacher(tFast)) return;
          ppd.forEach(function (dayCount, day) {
            if (!num(dayCount) || day === shortDay) return;
            var freeFast = num(dayCount) - (td[tid + '|' + day] || 0);
            if (freeFast < wantFreeFast)
              count += wantFreeFast - freeFast;
          });
        });
      }
      // idealDayBalance was missing here (bundle C12): repair
      // never saw the mandatory ideal-balance violations it had
      // to fix. Attending days as in constraintViolations.
      var idealFast = mandatoryOn('idealDayBalance');
      if (idealFast && list.length) {
        var idealTids = {};
        Object.keys(reqTotals).forEach(function (tid) {
          idealTids[tid] = 1;
        });
        Object.keys(totals).forEach(function (tid) {
          idealTids[tid] = 1;
        });
        Object.keys(idealTids).forEach(function (tid) {
          var loadIdeal = reqTotals[tid] > 0 ? reqTotals[tid]
            : (totals[tid] || 0);
          if (!(loadIdeal > 0)) return;
          var tIdeal = teacherMap[String(tid)];
          if (tIdeal && isGroupTeacher(tIdeal)) return;
          var daysIdeal = teacherAvailableDays(state,
            tIdeal || { id: tid }, ppd,
            Object.keys(subjectsFast[String(tid)] || {}))
            .filter(function (d) { return d !== shortDay; });
          if (daysIdeal.length < 2) return;
          var loadsIdeal = daysIdeal.map(function (d) {
            return td[tid + '|' + d] || 0;
          });
          var rangeIdeal = Math.max.apply(null, loadsIdeal) -
            Math.min.apply(null, loadsIdeal);
          if (rangeIdeal > 2) count += rangeIdeal - 2;
        });
      }
      var sport = mandatoryOn('sportLate');
      if (sport) list.forEach(function (c) {
        var canon = canonicalSubject(c.subject);
        // Long days only, as in constraintViolations and the
        // annealer: Friday (4 periods) is exempt, otherwise
        // repair counted Friday PE periods 3-4 as mandatory
        // violations and capped PE Friday at 2 (audit
        // 2026-12-27).
        if (canon === 'التربية الرياضية' &&
            num(ppd[c.day]) >= 6 &&
            c.period > num(ppd[c.day]) - num(sport.value, 2)) count++;
      });
      var dbl = mandatoryOn('doubleLesson');
      var timeFair = mandatoryOn('subjectTimeFairness');
      if (dbl || timeFair) {
        // Required class+subjects with no placed cell yet still
        // miss their double lesson, as constraintViolations
        // counts them from the plan.
        var csKeysFast = {};
        Object.keys(csCells).forEach(function (k) {
          csKeysFast[k] = 1;
        });
        Object.keys(csWeekly).forEach(function (k) {
          csKeysFast[k] = 1;
        });
        Object.keys(csKeysFast).forEach(function (k) {
        var cells2 = csCells[k] || [];
        var weekly = csWeekly[k] > 0 ? csWeekly[k] : cells2.length;
        var subject = k.split('|').slice(1).join('|');
        if (dbl && weekly >= 2 && arr(dbl.subjects).length &&
            arr(dbl.subjects).indexOf(subject) >= 0 &&
            !cells2.some(function (a) {
              return cells2.some(function (b) {
                return a.day === b.day && b.period === a.period + 1;
              });
            })) count++;
        if (timeFair && weekly >= 2) {
          var late = cells2.filter(function (c) {
            return num(ppd[c.day]) >= 6 && c.period >= num(ppd[c.day]) - 1;
          }).length;
          if (late >= 2 && late >= Math.min(weekly, 2)) count += late - 1;
        }
        });
      }
      if (mandatoryOn('twoLessonSpread')) {
        var twoSubjects = {};
        var twoKeysFast = {};
        Object.keys(csCells).forEach(function (k) {
          twoKeysFast[k] = 1;
        });
        Object.keys(csWeekly).forEach(function (k) {
          twoKeysFast[k] = 1;
        });
        Object.keys(twoKeysFast).forEach(function (k) {
          if ((csWeekly[k] > 0 ? csWeekly[k]
              : (csCells[k] || []).length) === 2) {
            var subj = k.split('|').slice(1).join('|');
            twoSubjects[subj] = (twoSubjects[subj] || 0) + 1;
          }
        });
        Object.keys(twoSubjects).forEach(function (subj) {
          var sections = twoSubjects[subj];
          if (sections < 2) return;
          var expected = sections * 2 / 5;
          for (var day = 0; day < 5; day++) {
            var n = subjectDay[subj + '|' + day] || 0;
            if (n > Math.ceil(expected) + 1)
              count += n - Math.ceil(expected) - 1;
          }
        });
      }
      return count;
    }
    function objective(list, light) {
      var counts = {}, classSlot = {}, teacherSlot = {}, score = 0;
      var missing = 0, extra = 0, conflicts = 0;
      list.forEach(function (c) {
        var k = [String(c.classId), canonicalSubject(c.subject),
          String(c.teacherId)].join('|');
        counts[k] = (counts[k] || 0) + 1;
        var ck = c.classId + '|' + c.day + '|' + c.period;
        var tk = c.teacherId + '|' + c.day + '|' + c.period;
        if (classSlot[ck]) conflicts++; else classSlot[ck] = 1;
        if (teacherSlot[tk]) conflicts++; else teacherSlot[tk] = 1;
        if (blocked(c)) conflicts++;
      });
      Object.keys(reqCounts).forEach(function (k) {
        if ((counts[k] || 0) < reqCounts[k]) missing += reqCounts[k] - (counts[k] || 0);
      });
      Object.keys(counts).forEach(function (k) {
        if (counts[k] > (reqCounts[k] || 0)) extra += counts[k] - (reqCounts[k] || 0);
      });
      var violations = [], mandatory = 0;
      if (light === 'fast' && fastMandatoryPossible) {
        mandatory = fastMandatoryCount(list);
        score += mandatory * 100000;
      } else {
        violations = constraintViolations(state, list,
          light ? { details: false } : null);
        violations.forEach(function (v) {
          var c = consByKey[v.key];
          var orderW = Math.max(0.4, 1 - ((c && c.order) || 0) * 0.06);
          if (v.priority === 'mandatory') {
            mandatory += v.count;
            score += v.count * 100000;
          } else if (v.priority !== 'fixed') {
            if (v.key === 'fridayFill' && arr(v.details).length)
              score += arr(v.details).reduce(function (a, d) {
                return a + fridayMarginalSum(d,
                  num(d.friday), num(d.want)) * 0.15;
              }, 0);
            else score += v.count *
              (c && (c._mitigated || c._firstMitigated ||
                c._secondMitigated) ? 3000 : 30 * orderW);
          }
        });
        // Fixed programming priorities priced by their strongest
        // errors only (programming score), worth a least-change
        // swap, never a rebuild: the broad day-balance violation
        // count must not drag hundreds of cells around.
        score += programmingRuleViolations(state, list).score * 3;
      }
      var baseLeft = Object.assign({}, baseSigCounts), changed = 0;
      list.forEach(function (c) {
        var k = cellSignature(c);
        if (baseLeft[k] > 0) baseLeft[k]--; else changed++;
      });
      var droppedBase = Object.keys(baseLeft).reduce(function (a, k) {
        return a + baseLeft[k];
      }, 0);
      changed = Math.max(changed, droppedBase);
      // Least-change is priced like a real constraint (Claude
      // review 2, item 1, verified): at weight 4 an optional gain
      // (30) happily moved cells; at 100 no optional gain buys a
      // changed cell, while a mandatory fix (100000) still does.
      var hardScore = mandatory * 100000 + conflicts * 200000 +
        (missing + extra) * 50000 + changed * 300;
      score += conflicts * 200000 + (missing + extra) * 50000 +
        changed * 300;
      return { score: score, hardScore: hardScore,
        violations: violations, mandatory: mandatory,
        conflicts: conflicts, missing: missing, extra: extra,
        changed: changed };
    }
    // Fill missing units into empty class slots (teacher free, not
    // free-blocked, homeroom slot respected).
    var home = consByKey.homeroomLessons &&
        consByKey.homeroomLessons.enabled &&
        consByKey.homeroomLessons.priority === 'mandatory'
      ? consByKey.homeroomLessons : null;
    function missingUnits(list) {
      var counts = {};
      list.forEach(function (c) {
        var k = [String(c.classId), canonicalSubject(c.subject),
          String(c.teacherId)].join('|');
        counts[k] = (counts[k] || 0) + 1;
      });
      var out = [];
      Object.keys(reqCounts).forEach(function (k) {
        var parts = k.split('|');
        for (var i = counts[k] || 0; i < reqCounts[k]; i++)
          out.push({ classId: parts[0], subject: parts.slice(1, -1).join('|'),
            teacherId: parts[parts.length - 1] });
      });
      return out;
    }
    missingUnits(cells).forEach(function (u) {
      var classBusy = {}, teacherBusy = {};
      cells.forEach(function (c) {
        if (String(c.classId) === u.classId) classBusy[c.day + '|' + c.period] = 1;
        if (String(c.teacherId) === String(u.teacherId))
          teacherBusy[c.day + '|' + c.period] = 1;
      });
      var bestSlot = null, bestScore = null;
      for (var day = 0; day < ppd.length; day++)
        for (var period = 1; period <= num(ppd[day]); period++) {
          if (classBusy[day + '|' + period] || teacherBusy[day + '|' + period])
            continue;
          var cand = { day: day, period: period, classId: u.classId,
            subject: u.subject, teacherId: u.teacherId };
          if (blocked(cand)) continue;
          if (home && day === home.day && period === home.period) {
            var ht = homeroomTeacherForClass(state, u.classId);
            if (!ht || String(ht.id) !== String(u.teacherId) ||
                homeroomSubjectOf(ht) !== canonicalSubject(u.subject)) continue;
          }
          cells.push(cand);
          var sc = objective(cells).score;
          cells.pop();
          if (bestScore == null || sc < bestScore) {
            bestScore = sc; bestSlot = cand;
          }
        }
      if (bestSlot) cells.push(bestSlot);
    });
    // No wall-clock deadline: a fixed evaluation budget decides
    // the result, so the same seed reproduces on any device
    // (item 10). The annealer after this hill-climb does the deep
    // search; this phase only needs its bounded local moves.
    var evalBudget = opts.repairEvals != null
      ? Math.max(100, Math.floor(num(opts.repairEvals))) : 3500;
    var totalEvals = 0;
    var moves = 0, current = objective(cells);
    // Escape moves may worsen the timetable temporarily; never return
    // worse than the best state actually reached (post-fill baseline).
    var bestCells = clone(cells), bestObj = current;
    function noteBest() {
      if (current.hardScore < bestObj.hardScore ||
          (current.hardScore === bestObj.hardScore &&
           current.score < bestObj.score)) {
        bestCells = clone(cells); bestObj = current;
      }
    }
    var optionalMoves = 0, stalls = 0;
    var repairRng = mulberry32((opts.seed != null ? opts.seed : 42) + 104729);
    while (moves < 60 && totalEvals < evalBudget) {
      var hardPhase = current.mandatory > 0 || current.conflicts > 0 ||
        current.missing > 0 || current.extra > 0;
      if (!hardPhase && optionalMoves >= 6) break;
      // Cells involved in violations/conflicts/extras drive the search.
      var involved = {};
      var byTeacherDay = {}, byClassDay = {}, byClassSubjectDay = {};
      cells.forEach(function (c, i) {
        var tk = c.teacherId + '|' + c.day;
        (byTeacherDay[tk] = byTeacherDay[tk] || []).push(i);
        var ck = c.classId + '|' + c.day;
        (byClassDay[ck] = byClassDay[ck] || []).push(i);
        var sk = c.classId + '|' + canonicalSubject(c.subject) + '|' + c.day;
        (byClassSubjectDay[sk] = byClassSubjectDay[sk] || []).push(i);
      });
      current.violations.forEach(function (v) {
        if (!hardPhase && v.priority === 'mandatory') return;
        if (hardPhase && v.priority !== 'mandatory' &&
            !current.conflicts && !current.missing && !current.extra) return;
        arr(v.details).forEach(function (d) {
          if (d.teacherId != null) {
            if (v.key === 'fridayFill') {
              cells.forEach(function (c, i) {
                if (String(c.teacherId) === String(d.teacherId)) involved[i] = 1;
              });
            } else if (d.day != null)
              arr(byTeacherDay[d.teacherId + '|' + d.day]).forEach(function (i) {
                involved[i] = 1;
              });
          }
          if (v.key === 'homeroomLessons' && d.teacherId != null &&
              d.classId != null) {
            // The homeroom teacher's lesson for this section, wherever
            // it currently sits, is the cell that must move to the slot.
            cells.forEach(function (c, i) {
              if (String(c.teacherId) === String(d.teacherId) &&
                  String(c.classId) === String(d.classId)) involved[i] = 1;
            });
          }
          if (d.classId != null && d.day != null) {
            var list = d.subject != null && v.key !== 'homeroomLessons'
              ? byClassSubjectDay[d.classId + '|' +
                  canonicalSubject(d.subject) + '|' + d.day]
              : byClassDay[d.classId + '|' + d.day];
            arr(list).forEach(function (i) { involved[i] = 1; });
          }
        });
      });
      var countsNow = {};
      cells.forEach(function (c) {
        var k = [String(c.classId), canonicalSubject(c.subject),
          String(c.teacherId)].join('|');
        countsNow[k] = (countsNow[k] || 0) + 1;
      });
      cells.forEach(function (c, i) {
        var k = [String(c.classId), canonicalSubject(c.subject),
          String(c.teacherId)].join('|');
        if (countsNow[k] > (reqCounts[k] || 0)) involved[i] = 1;
        if (blocked(c)) involved[i] = 1;
      });
      var involvedIdx = Object.keys(involved).map(Number).sort(function (x, y) {
        function weight(i) {
          var c = cells[i], w = 0;
          current.violations.forEach(function (v) {
            if (v.priority !== 'mandatory') return;
            arr(v.details).forEach(function (d) {
              if (d.teacherId != null && String(d.teacherId) === String(c.teacherId) &&
                  (d.day == null || d.day === c.day))
                w += 100 + num(d.excess) * 20 + num(d.longestRun);
              if (d.classId != null && String(d.classId) === String(c.classId) &&
                  d.day === c.day) w += 50;
            });
          });
          return w;
        }
        return weight(y) - weight(x) || x - y;
      }).slice(0, hardPhase ? 30 : 8);
      if (!involvedIdx.length) break;
      var missing = missingUnits(cells);
      var bestMove = null, evals = 0;
      var bestScore = hardPhase ? current.hardScore : current.score;
      var bestMandatory = current.mandatory;
      var evalCap = hardPhase ? 300 : 320;
      function consider(apply, revert, describe) {
        if (evals >= evalCap || totalEvals >= evalBudget) return;
        evals++; totalEvals++;
        apply();
        var obj = hardPhase ? objective(cells, 'fast')
          : objective(cells, true);
        var sc = hardPhase ? obj.hardScore : obj.score;
        revert();
        // Physical constraints are not weights (Claude review item
        // 2, verified): no move may buy mandatory fixes with a new
        // double-booking or a newly missing/extra lesson, whatever
        // the weighted score says.
        if (obj.conflicts > current.conflicts ||
            obj.missing + obj.extra > current.missing + current.extra)
          return;
        if (sc < bestScore - 0.001) {
          bestScore = sc; bestMove = describe;
          bestMandatory = obj.mandatory;
        }
      }
      var teacherSlotIdx = {}, csDayCounts = {}, csDayPeriods = {};
      cells.forEach(function (c, i) {
        teacherSlotIdx[c.teacherId + '|' + c.day + '|' + c.period] = i;
        var ck = c.classId + '|' + canonicalSubject(c.subject) + '|' + c.day;
        csDayCounts[ck] = (csDayCounts[ck] || 0) + 1;
        (csDayPeriods[ck] = csDayPeriods[ck] || []).push(c.period);
      });
      // A move that piles a subject over its per-day cap (1 for
      // weekly<=5, 2 above) cannot fix a mandatory repeat: skip it
      // without paying for a full objective evaluation.
      function subjectDayOk(cell, day, period, excludeCells) {
        var subj = canonicalSubject(cell.subject);
        var n = csDayCounts[cell.classId + '|' + subj + '|' + day] || 0;
        var periods = (csDayPeriods[cell.classId + '|' + subj + '|' +
          day] || []).slice();
        (excludeCells || []).forEach(function (x) {
          if (String(x.classId) === String(cell.classId) &&
              canonicalSubject(x.subject) === subj && x.day === day) {
            n--;
            var pi = periods.indexOf(x.period);
            if (pi >= 0) periods.splice(pi, 1);
          }
        });
        if (cell.day === day) {
          var selfIdx = periods.indexOf(cell.period);
          if (selfIdx >= 0) { periods.splice(selfIdx, 1); n--; }
        }
        var weekly = csWeekly[cell.classId + '|' + subj] || 0;
        if (weekly > 5) {
          // Six/seven weekly: the unavoidable repeat must be one
          // adjacent double, never two separated lessons.
          return n === 0 || (n === 1 && period != null &&
            Math.abs(periods[0] - period) === 1);
        }
        if (n + 1 <= 1) return true;
        // The one chosen double-lesson pair may sit adjacent even
        // when weekly <= 5, if no other day already holds the double.
        var dbl = consByKey.doubleLesson;
        if (!dbl || !dbl.enabled || weekly < 2 || weekly > 5 ||
            arr(dbl.subjects).indexOf(subj) < 0) return false;
        if (n !== 1 || period == null ||
            Math.abs(periods[0] - period) !== 1) return false;
        for (var d = 0; d < 5; d++) {
          if (d === day) continue;
          if ((csDayCounts[cell.classId + '|' + subj + '|' + d] || 0) >= 2)
            return false;
        }
        return true;
      }
      function swapFree(a, ai, b, bi) {
        var x = teacherSlotIdx[a.teacherId + '|' + b.day + '|' + b.period];
        if (x != null && x !== ai && x !== bi) return false;
        var y = teacherSlotIdx[b.teacherId + '|' + a.day + '|' + a.period];
        if (y != null && y !== ai && y !== bi) return false;
        return !blocked({ teacherId: a.teacherId, subject: a.subject,
            day: b.day, period: b.period }) &&
          !blocked({ teacherId: b.teacherId, subject: b.subject,
            day: a.day, period: a.period });
      }
      var byClassIdx = {}, byTeacherIdx = {}, bySlotIdx = {}, byClassSlotIdx = {};
      cells.forEach(function (c, i) {
        (byClassIdx[c.classId] = byClassIdx[c.classId] || []).push(i);
        (byTeacherIdx[c.teacherId] = byTeacherIdx[c.teacherId] || []).push(i);
        var sk = c.day + '|' + c.period;
        (bySlotIdx[sk] = bySlotIdx[sk] || []).push(i);
        byClassSlotIdx[c.classId + '|' + sk] = i;
      });
      var pairSeen = {};
      involvedIdx.forEach(function (i) {
        var a = cells[i];
        // Replace an extra/wrong cell with a missing unit.
        missing.forEach(function (u) {
          if (String(u.classId) !== String(a.classId)) return;
          // Replacing must not double-book the missing unit's
          // teacher or land in his free period.
          var busyAt = teacherSlotIdx[u.teacherId + '|' + a.day + '|' +
            a.period];
          if (busyAt != null && busyAt !== i) return;
          if (blocked({ teacherId: u.teacherId, subject: u.subject,
              day: a.day, period: a.period })) return;
          var os = a.subject, ot = a.teacherId;
          consider(function () { a.subject = u.subject; a.teacherId = u.teacherId; },
            function () { a.subject = os; a.teacherId = ot; },
            { type: 'replace', i: i, subject: u.subject, teacherId: u.teacherId });
        });
        var partnerIdx = (byClassIdx[a.classId] || []).slice();
        if (hardPhase) {
          partnerIdx = partnerIdx.concat(byTeacherIdx[a.teacherId] || [])
            .concat(bySlotIdx[a.day + '|' + a.period] || []);
        }
        if (hardPhase) {
          var teacherPeriods = {};
          cells.forEach(function (c) {
            var k = c.teacherId + '|' + c.day;
            (teacherPeriods[k] = teacherPeriods[k] || {})[c.period] = 1;
          });
          partnerIdx.sort(function (x, y) {
            function pen(j) {
              var b = cells[j]; if (!b) return 999;
              var pa = teacherPeriods[a.teacherId + '|' + b.day] || {};
              var pb = teacherPeriods[b.teacherId + '|' + a.day] || {};
              return (pa[b.period - 1] ? 4 : 0) + (pa[b.period + 1] ? 4 : 0) +
                (pb[a.period - 1] ? 4 : 0) + (pb[a.period + 1] ? 4 : 0) +
                (b.day === a.day ? 2 : 0);
            }
            return pen(x) - pen(y) || x - y;
          });
        }
        partnerIdx.forEach(function (j) {
          if (j === i) return;
          var b = cells[j];
          var pk = Math.min(i, j) + ':' + Math.max(i, j);
          if (pairSeen[pk]) return;
          pairSeen[pk] = 1;
          if (hardPhase && (!swapFree(a, i, b, j) ||
              (String(b.classId) === String(a.classId) &&
               (!subjectDayOk(a, b.day, b.period, [b]) ||
                !subjectDayOk(b, a.day, a.period, [a]))))) return;
          consider(function () {
            var d = a.day, p = a.period;
            a.day = b.day; a.period = b.period; b.day = d; b.period = p;
          }, function () {
            var d = a.day, p = a.period;
            a.day = b.day; a.period = b.period; b.day = d; b.period = p;
          }, { type: 'swap', i: i, j: j });
        });
        // Move to an empty slot of the same class.
        var classBusy = {};
        cells.forEach(function (c) {
          if (String(c.classId) === String(a.classId))
            classBusy[c.day + '|' + c.period] = 1;
        });
        for (var day = 0; day < ppd.length; day++)
          for (var period = 1; period <= num(ppd[day]); period++) {
            if (classBusy[day + '|' + period]) continue;
            // Moving must not double-book the teacher or land in
            // his free period.
            var tBusy = teacherSlotIdx[a.teacherId + '|' + day + '|' +
              period];
            if (tBusy != null && tBusy !== i) continue;
            if (blocked({ teacherId: a.teacherId, subject: a.subject,
                day: day, period: period })) continue;
            (function (day2, period2) {
              var od = a.day, op = a.period;
              consider(function () { a.day = day2; a.period = period2; },
                function () { a.day = od; a.period = op; },
                { type: 'move', i: i, day: day2, period: period2 });
            })(day, period);
          }
      });
      if (hardPhase && bestMandatory >= current.mandatory) {
        // Compound moves only when no simple swap/replace improves:
        // building them every iteration dominated repair time.
        evalCap += 300;
        involvedIdx.forEach(function (i) {
          var a = cells[i];
        // Rectangle swap (hard phase): two sections x two slots,
        // a(C,s1)<->b(C,s2) together with d(D,s1)<->e(D,s2). Moves a
        // homeroom lesson into its slot even when the homeroom teacher
        // is busy at that slot with another section.
        if (hardPhase) {
          (byClassIdx[a.classId] || []).forEach(function (j) {
            if (j === i || evals >= evalCap) return;
            var b = cells[j];
            if (b.day === a.day && b.period === a.period) return;
            Object.keys(byClassIdx).forEach(function (cid) {
              if (cid === String(a.classId) || evals >= evalCap) return;
              var di = byClassSlotIdx[cid + '|' + a.day + '|' + a.period];
              var ei = byClassSlotIdx[cid + '|' + b.day + '|' + b.period];
              if (di == null || ei == null) return;
              var d = cells[di], e = cells[ei];
              var quad = [a, b, d, e], quadIdx = [i, j, di, ei];
              var targets = [[b.day, b.period], [a.day, a.period],
                [e.day, e.period], [d.day, d.period]];
              var ok = quad.every(function (cell, qi) {
                var x = teacherSlotIdx[cell.teacherId + '|' +
                  targets[qi][0] + '|' + targets[qi][1]];
                if (x != null && quadIdx.indexOf(x) < 0) return false;
                if (blocked({ teacherId: cell.teacherId,
                    subject: cell.subject, day: targets[qi][0],
                    period: targets[qi][1] })) return false;
                return subjectDayOk(cell, targets[qi][0], targets[qi][1],
                  quad.filter(function (y) { return y !== cell; }));
              });
              if (!ok) return;
              var orig = quad.map(function (cell) {
                return [cell.day, cell.period];
              });
              consider(function () {
                quad.forEach(function (cell, qi) {
                  cell.day = targets[qi][0]; cell.period = targets[qi][1];
                });
              }, function () {
                quad.forEach(function (cell, qi) {
                  cell.day = orig[qi][0]; cell.period = orig[qi][1];
                });
              }, { type: 'rect', i: i, j: j, k: di, l: ei });
            });
          });
        }
        // 3-cycles inside the same class (hard phase): rotate times
        // a->b, b->c, c->a when conflict-free. Fixes repeats that no
        // single swap can move without a teacher clash.
        if (hardPhase) {
          var sameClass = (byClassIdx[a.classId] || []).filter(function (j) {
            return j !== i;
          });
          sameClass.forEach(function (j) {
            var b = cells[j];
            if (!swapFree(a, i, b, j) ||
                !subjectDayOk(a, b.day, b.period, [b])) return;
            sameClass.forEach(function (k) {
              if (k === j || evals >= evalCap) return;
              var c = cells[k];
              var x = teacherSlotIdx[b.teacherId + '|' + c.day + '|' + c.period];
              if (x != null && x !== i && x !== j && x !== k) return;
              var y = teacherSlotIdx[c.teacherId + '|' + a.day + '|' + a.period];
              if (y != null && y !== i && y !== j && y !== k) return;
              if (blocked({ teacherId: b.teacherId, subject: b.subject,
                    day: c.day, period: c.period }) ||
                  blocked({ teacherId: c.teacherId, subject: c.subject,
                    day: a.day, period: a.period })) return;
              if (!subjectDayOk(b, c.day, c.period, [c]) ||
                  !subjectDayOk(c, a.day, a.period, [a])) return;
              var slots0 = [[a.day, a.period], [b.day, b.period],
                [c.day, c.period]];
              consider(function () {
                a.day = slots0[1][0]; a.period = slots0[1][1];
                b.day = slots0[2][0]; b.period = slots0[2][1];
                c.day = slots0[0][0]; c.period = slots0[0][1];
              }, function () {
                a.day = slots0[0][0]; a.period = slots0[0][1];
                b.day = slots0[1][0]; b.period = slots0[1][1];
                c.day = slots0[2][0]; c.period = slots0[2][1];
              }, { type: 'cycle', i: i, j: j, k: k });
            });
          });
        }
        });
      }
      if (!bestMove) {
        // Escape local minima: a random conflict-free same-class swap
        // involving a violating cell, then keep hill-climbing.
        if (!hardPhase || stalls >= 40) break;
        var escIdx = involvedIdx[Math.floor(repairRng() * involvedIdx.length)];
        var escA = cells[escIdx];
        var escPartners = cells.map(function (c, j) { return j; }).filter(
          function (j) {
            var b = cells[j];
            return j !== escIdx &&
              String(b.classId) === String(escA.classId) &&
              swapFree(escA, escIdx, b, j) &&
              subjectDayOk(escA, b.day, b.period, [b]) &&
              subjectDayOk(b, escA.day, escA.period, [escA]);
          });
        if (!escPartners.length) { stalls++; continue; }
        var escJ = escPartners[Math.floor(repairRng() * escPartners.length)];
        var escB = cells[escJ];
        var ed = escA.day, ep = escA.period, bd = escB.day, bp = escB.period;
        escA.day = bd; escA.period = bp;
        escB.day = ed; escB.period = ep;
        var escObjective = objective(cells);
        if (escObjective.conflicts > current.conflicts ||
            escObjective.missing + escObjective.extra >
              current.missing + current.extra ||
            escObjective.hardScore > current.hardScore + 100000) {
          escA.day = ed; escA.period = ep;
          escB.day = bd; escB.period = bp;
          stalls++;
          continue;
        }
        moves++; stalls++;
        current = escObjective;
        noteBest();
        continue;
      }
      stalls = 0;
      var cell = cells[bestMove.i];
      if (bestMove.type === 'swap') {
        var other = cells[bestMove.j];
        var d0 = cell.day, p0 = cell.period;
        cell.day = other.day; cell.period = other.period;
        other.day = d0; other.period = p0;
      } else if (bestMove.type === 'rect') {
        var rB = cells[bestMove.j], rD = cells[bestMove.k],
          rE = cells[bestMove.l];
        var rSlots = [[cell.day, cell.period], [rB.day, rB.period],
          [rD.day, rD.period], [rE.day, rE.period]];
        cell.day = rSlots[1][0]; cell.period = rSlots[1][1];
        rB.day = rSlots[0][0]; rB.period = rSlots[0][1];
        rD.day = rSlots[3][0]; rD.period = rSlots[3][1];
        rE.day = rSlots[2][0]; rE.period = rSlots[2][1];
      } else if (bestMove.type === 'cycle') {
        var cycB = cells[bestMove.j], cycC = cells[bestMove.k];
        var sd = cell.day, sp = cell.period;
        cell.day = cycB.day; cell.period = cycB.period;
        cycB.day = cycC.day; cycB.period = cycC.period;
        cycC.day = sd; cycC.period = sp;
      } else if (bestMove.type === 'move') {
        cell.day = bestMove.day; cell.period = bestMove.period;
      } else {
        cell.subject = bestMove.subject; cell.teacherId = bestMove.teacherId;
      }
      moves++;
      if (!hardPhase) optionalMoves++;
      current = objective(cells);
      noteBest();
    }
    if (current.hardScore > bestObj.hardScore ||
        (current.hardScore === bestObj.hardScore &&
         current.score > bestObj.score)) {
      cells = bestCells;
      current = objective(cells);
    }
    // Hill-climbing alone stalls incomplete/conflicted on a stale
    // grid (Mahmoud 2026-12-24 night: 462/468, one double-booked
    // teacher, returned as «best»). Anneal from the repaired cells
    // with a least-change charge against the original base; accept
    // only a strictly better hard tuple.
    if (!opts.noAnneal && (current.mandatory > 0 ||
        current.conflicts > 0 || current.missing > 0 ||
        current.extra > 0)) {
      var annealed = annealOptimize(state, cells, {
        seed: opts.seed != null ? opts.seed : 42,
        ms: opts.annealMs != null ? opts.annealMs : 3500,
        // In the repair annealer a mandatory violation weighs
        // 4000 and a changed cell 2000 (audit 2026-12-25: at
        // changed 5000 vs mandatory 1000 the annealer refused
        // every swap fixing a mandatory min-daily-free
        // violation; at changed 150 it repaired wholesale).
        // Least-change still outweighs fixed/optional gains.
        baseCells: baseCells, changedWeight: 2000,
        improveOptional: false });
      if (annealed) {
        var annealedObj = objective(annealed.cells);
        var annealedTuple = [annealedObj.conflicts,
          annealedObj.missing + annealedObj.extra,
          annealedObj.mandatory, annealedObj.changed];
        var currentTuple = [current.conflicts,
          current.missing + current.extra,
          current.mandatory, current.changed];
        var annealBetter = false;
        for (var ti = 0; ti < annealedTuple.length; ti++) {
          if (annealedTuple[ti] < currentTuple[ti]) {
            annealBetter = true; break;
          }
          if (annealedTuple[ti] > currentTuple[ti]) break;
        }
        if (annealBetter) {
          cells = annealed.cells;
          current = annealedObj;
        }
      }
    }
    cells = fridayFillRepair(state, cells,
      { changedPenalty: 250, maxSwaps: 8 });
    cells = dailySubjectRepair(state, cells,
      { changedPenalty: 250, maxSwaps: 8 });
    cells.sort(function (x, y) {
      return x.day - y.day || x.period - y.period ||
        String(x.classId).localeCompare(String(y.classId));
    });
    var unplaced = unplacedSeed.slice();
    missingUnits(cells).forEach(function (u) {
      unplaced.push({ classId: u.classId, subject: u.subject,
        teacherId: u.teacherId, count: 1,
        reason: 'تعذر إصلاحه من الجدول الحالي بأقل تغيير' });
    });
    var result = finalizeGeneration(state, cells, unplaced, current.score, 0, {
      baseCells: baseCells,
      repair: { used: true, moves: moves, droppedBaseCells: dropped,
        mandatoryRemaining: current.mandatory,
        conflictsRemaining: current.conflicts,
        missingRemaining: current.missing, extraRemaining: current.extra }
    });
    result._repairObjective = current;
    return result;
  }

  /*
   * generate(state, opts) — opts {seed, attempts, baseCells, fresh,
   * repairMs, repairOnly}. With a current timetable present it repairs
   * from it with least change; a full build is used when there is no
   * usable base, when opts.fresh/useBase:false asks for it, or when
   * repair still leaves mandatory violations/incompleteness that a
   * fresh build actually beats. changedFromBase counts result cells
   * whose slot/class/subject/teacher differ from the base.
   */
  function generate(state, opts) {
    opts = opts || {};
    var baseCells = opts.baseCells || cellsOf(state);
    var hasBase = arr(baseCells).some(function (c) { return c && !c.formal; });
    var freshByChoice = !opts.repairOnly && opts.useBase !== true &&
      (opts.generationMode === 'fresh' ||
        (opts.generationMode == null && !opts.fresh &&
          generationModeOf(state) === 'fresh'));
    if (hasBase && !opts.fresh && !freshByChoice && opts.useBase !== false) {
      var repaired = repairFromBase(state, baseCells, opts);
      if (repaired) {
        var obj = repaired._repairObjective;
        delete repaired._repairObjective;
        // Mandatory violations at the proven bound are not a
        // repair failure: no fresh copy can beat them, and a
        // wholesale copy for equal mandatory needs explicit
        // approval anyway (design note, review 2).
        var provenBound = mandatoryProvenBound(state);
        var repairFailed = obj.mandatory > provenBound ||
          obj.conflicts > 0 || obj.missing > 0 || obj.extra > 0;
        if (!repairFailed || opts.repairOnly) return repaired;
        var fresh = generateFresh(state, opts);
        var freshMandatory = fresh.mandatoryUnmet.reduce(function (a, v) {
          return a + v.count;
        }, 0);
        var freshUnplaced = fresh.unplaced.reduce(function (a, u) {
          return a + num(u.count, 1);
        }, 0);
        var repairUnplaced = repaired.unplaced.reduce(function (a, u) {
          return a + num(u.count, 1);
        }, 0);
        var freshChanged = changedFromBaseCount(baseCells, fresh.cells);
        if (fallbackBeatsRepair(
            { mandatory: freshMandatory, unplaced: freshUnplaced,
              conflicts: fresh.conflicts.length, changed: freshChanged },
            { mandatory: obj.mandatory, unplaced: repairUnplaced,
              conflicts: obj.conflicts,
              changed: repaired.changedFromBase || 0 })) {
          fresh.changedFromBase = freshChanged;
          fresh.baseCells = arr(baseCells).filter(function (c) {
            return !c.formal;
          }).length;
          fresh.repair = { used: false, fellBackToFresh: true,
            mandatoryRemaining: obj.mandatory };
          var baseCount = fresh.baseCells;
          if (freshChanged > changedApprovalThreshold(baseCount) &&
              fresh.conflicts.length === obj.conflicts &&
              freshUnplaced === repairUnplaced) {
            // Wholesale replacement for fewer violations only:
            // keep the least-change repair as the result and
            // offer the fresh copy for explicit approval with
            // its changed-cell count.
            repaired.pendingFreshAlternative = {
              result: fresh, changedFromBase: freshChanged,
              baseCells: baseCount, mandatory: freshMandatory,
              repairMandatory: obj.mandatory,
              repairChanged: repaired.changedFromBase || 0 };
            return repaired;
          }
          return fresh;
        }
        return repaired;
      }
    }
    var result = generateFresh(state, opts);
    if (hasBase) {
      result.changedFromBase = changedFromBaseCount(baseCells, result.cells);
      result.baseCells = arr(baseCells).filter(function (c) {
        return !c.formal;
      }).length;
      result.repair = freshByChoice
        ? { used: false, freshByChoice: true }
        : { used: false, fellBackToFresh: true };
    } else if (freshByChoice) {
      result.repair = { used: false, freshByChoice: true };
    }
    return result;
  }



  /* ---------- توليد عدة نسخ داخلية واختيار الأفضل ----------
     Mahmoud 2026-12-24: generate three or five copies internally
     according to size/performance, compare them by conflicts and
     unplaced first, then mandatory execution, overall quality and
     teacher evaluations, and show only the best. Least-harm is a
     quality adjustment, so a fresh copy must genuinely earn the
     extra changed cells. */
  function generationCandidateSummary(state, result, baseCells) {
    var mandatory = arr(result && result.mandatoryUnmet).reduce(
      function (a, v) { return a + num(v.count); }, 0);
    var unplaced = arr(result && result.unplaced).reduce(
      function (a, u) { return a + num(u.count, 1); }, 0);
    var probe = clone(state || {});
    probe.timetable = { cells: clone(arr(result && result.cells)),
      unplaced: clone(arr(result && result.unplaced)) };
    var quality = timetableQuality(probe);
    var teachers = teacherQualitySummary(probe).filter(function (t) {
      return num(t.load) > 0;
    });
    var scores = teachers.map(function (t) { return num(t.score); });
    var hasBaseCells = arr(baseCells).some(function (c) {
      return c && !c.formal;
    });
    var changed = !hasBaseCells ? 0
      : result && result.changedFromBase != null
        ? num(result.changedFromBase)
        : changedFromBaseCount(baseCells || [], arr(result && result.cells));
    var mitigatedKeys = constraintsOf(state).filter(function (c) {
      return c._mitigated || c._firstMitigated || c._secondMitigated;
    }).map(function (c) { return c.key; });
    var mitigated = mitigatedKeys.length
      ? constraintViolations(state, arr(result && result.cells),
          { details: false }).filter(function (v) {
            return mitigatedKeys.indexOf(v.key) >= 0;
          }).reduce(function (a, v) { return a + num(v.count); }, 0)
      : 0;
    return {
      mandatory: mandatory, mitigated: mitigated, unplaced: unplaced,
      conflicts: arr(result && result.conflicts).length,
      programming: programmingRuleViolations(state,
        arr(result && result.cells)).score,
      // x4: on the programming-score scale a tier-1 teacher's
      // 4th Friday lesson (~190) must outweigh the daily-5
      // Friday presence it displaces (60, or 290 with a repeat),
      // or generateMulti discards the copy that fills him
      // (audit 2026-12-27).
      fridayShortfall: fridayShortfallScore(state,
        arr(result && result.cells)) * 4,
      quality: quality.overall,
      effectiveQuality: Math.round((quality.overall -
        (generationModeOf(state) === 'fresh' ? 0
          : Math.min(10, changed * 0.02))) * 100) / 100,
      worstTeacherScore: scores.length ? Math.min.apply(null, scores) : 100,
      averageTeacherScore: scores.length ? Math.round(
        scores.reduce(function (a, b) { return a + b; }, 0) /
        scores.length * 100) / 100 : 100,
      teachersNeedingReview: teachers.filter(function (t) {
        return t.level === 'review';
      }).length,
      changedFromBase: changed,
      cells: arr(result && result.cells).length,
      seed: result && result.seed != null ? result.seed : null
    };
  }
  function compareGenerationCandidates(a, b) {
    // Safety before mandatory (item 3 above): a complete conflict-
    // free copy always beats an incomplete or double-booked one.
    return a.conflicts - b.conflicts || a.unplaced - b.unplaced ||
      a.mandatory - b.mandatory ||
      // Mitigated mandatory constraints (waived to complete) are
      // still implemented as far as possible: fewer remaining
      // violations wins before quality (Mahmoud 2026-12-27).
      (a.mitigated || 0) - (b.mitigated || 0) ||
      // Friday fill for the highest density first (2026-12-25
      // photo): density-weighted shortfall, so a copy that fills
      // rank 1 and leaves the lowest density short beats the
      // reverse even at the same missing count.
      // Combined with the fixed programming score, so Friday
      // fill never buys itself with avoidable repeats.
      ((a.programming || 0) + (a.fridayShortfall || 0)) -
        ((b.programming || 0) + (b.fridayShortfall || 0)) ||
      b.effectiveQuality - a.effectiveQuality ||
      b.worstTeacherScore - a.worstTeacherScore ||
      a.teachersNeedingReview - b.teachersNeedingReview ||
      b.averageTeacherScore - a.averageTeacherScore ||
      a.changedFromBase - b.changedFromBase;
  }
  function generateMulti(state, opts) {
    opts = opts || {};
    var req = requiredLessons(state);
    var lessonCount = req.reduce(function (a, e) { return a + num(e.count); }, 0);
    var wanted = opts.candidates != null ? num(opts.candidates)
      : (lessonCount > 360 ? 3 : 5);
    wanted = Math.max(1, Math.min(5, wanted || 1));
    var baseCells = opts.baseCells || cellsOf(state);
    var hasBase = arr(baseCells).some(function (c) { return c && !c.formal; });
    var baseSeed = opts.seed != null ? num(opts.seed) : 42;
    var results = [], summaries = [], feedbackAvoid = {};
    for (var i = 0; i < wanted; i++) {
      var candOpts = clone(opts);
      delete candOpts.candidates;
      candOpts.seed = baseSeed + i * 1013;
      candOpts.baseCells = baseCells;
      if (generationModeOf(state) === 'fresh' && !opts.repairOnly)
        candOpts.generationMode = 'fresh';
      // Least-harm repair that still misses a mandatory
      // constraint above the proven bound gets ONE more seed as
      // a repair before fresh copies take over (audit
      // 2026-12-25: seed 42 repair stopped at 1 min-daily-free
      // violation, the next seed reached 0 with 11 changed
      // cells, while a fresh copy changed 405). Retry is then
      // genuinely different, never the identical failing repair.
      var repairRetry = i === 1 && hasBase && !opts.fresh &&
        !opts.repairOnly && generationModeOf(state) !== 'fresh' &&
        summaries.length === 1 &&
        summaries[0].mandatory > mandatoryProvenBound(state) &&
        summaries[0].changedFromBase <=
          changedApprovalThreshold(arr(baseCells).filter(
            function (c) { return c && !c.formal; }).length);
      if (repairRetry) candOpts.repairOnly = true;
      else if (i > 0 && hasBase && !opts.repairOnly)
        candOpts.fresh = true;
      if (candOpts.attempts == null && lessonCount > 360)
        candOpts.attempts = 8;
      if (Object.keys(feedbackAvoid).length)
        candOpts.feedbackAvoid = feedbackAvoid;
      var result = generate(state, candOpts);
      var summary = generationCandidateSummary(state, result, baseCells);
      summary.candidate = i + 1;
      summary.kind = generationModeOf(state) === 'fresh' ? 'fresh'
        : repairRetry ? 'repair-retry'
        : i === 0 && hasBase && !opts.fresh ? 'repair-or-best' : 'fresh';
      results.push(result); summaries.push(summary);
      // Learn from this candidate: its mandatory-violation
      // teacher-days (presence-type failures excluded — avoiding
      // Friday would make those worse) steer the next attempt.
      arr(result.mandatoryUnmet).forEach(function (v) {
        if (v.key === 'fridayFill' || v.key === 'minDailyFree' ||
            v.key === 'homeroomLessons') return;
        arr(v.details).forEach(function (d) {
          if (d.teacherId == null || d.day == null) return;
          var k = String(d.teacherId) + '|' + d.day;
          feedbackAvoid[k] = Math.min(3, (feedbackAvoid[k] || 0) + 1);
        });
      });
      // A perfect mandatory result with excellent quality need not
      // burn the remaining copies on a school-sized timetable.
      if (summary.mandatory === 0 && summary.unplaced === 0 &&
          summary.conflicts === 0 && summary.quality >= 92 &&
          summaries.length >= Math.min(3, wanted)) break;
    }
    var bestIdx = 0;
    summaries.forEach(function (summary, i) {
      if (compareGenerationCandidates(summary, summaries[bestIdx]) < 0)
        bestIdx = i;
    });
    // Wholesale-change guard (design note, review 2): in update
    // mode the winning fresh copy may change most of the
    // timetable for one fewer violation or better quality. When
    // a least-change candidate is equally safe (same conflicts
    // and unplaced), it becomes the result and the fresh copy is
    // offered only for explicit approval with its changed count.
    var pendingFresh = null;
    if (hasBase && generationModeOf(state) !== 'fresh' &&
        !opts.fresh && !opts.repairOnly) {
      var baseCount2 = arr(baseCells).filter(function (c) {
        return c && !c.formal;
      }).length;
      var bestSummary = summaries[bestIdx];
      if (bestSummary.changedFromBase >
          changedApprovalThreshold(baseCount2)) {
        var altIdx = -1;
        summaries.forEach(function (summary, i) {
          if (i === bestIdx) return;
          if (summary.changedFromBase > 20) return;
          if (summary.conflicts !== bestSummary.conflicts ||
              summary.unplaced !== bestSummary.unplaced) return;
          if (altIdx < 0 ||
              compareGenerationCandidates(summary,
                summaries[altIdx]) < 0) altIdx = i;
        });
        if (altIdx >= 0) {
          pendingFresh = {
            result: results[bestIdx],
            changedFromBase: bestSummary.changedFromBase,
            baseCells: baseCount2,
            mandatory: bestSummary.mandatory,
            repairMandatory: summaries[altIdx].mandatory,
            repairChanged: summaries[altIdx].changedFromBase,
            quality: bestSummary.quality,
            repairQuality: summaries[altIdx].quality };
          bestIdx = altIdx;
        }
      }
    }
    var best = results[bestIdx];
    if (pendingFresh && !best.pendingFreshAlternative)
      best.pendingFreshAlternative = pendingFresh;
    best.candidatesCompared = summaries.length;
    best.candidatesRequested = wanted;
    best.selectedCandidate = bestIdx + 1;
    best.candidateSummaries = summaries;
    best.qualityOverall = summaries[bestIdx].quality;
    best.worstTeacherScore = summaries[bestIdx].worstTeacherScore;
    var bestTriple = programmingRuleViolations(state, best.cells)
      .tripleDay;
    best.impossibleConstraints = mandatoryImpossibility(state)
      .filter(function (p) {
        if (p.key === 'tripleDay') return bestTriple > 0;
        return arr(best.mandatoryUnmet).some(function (v) {
          return v.key === p.key ||
            (p.key === 'fridayFill+minDailyFree' &&
             (v.key === 'fridayFill' || v.key === 'minDailyFree'));
        });
      });
    return best;
  }

  /* waiveAndComplete(state, result, opts) — Mahmoud 2026-12-26:
     «تنازل وإكمال» must COMPLETE every lesson, even violating the
     waived constraints, implemented mitigated as far as possible
     and never ignored whole (Mahmoud 2026-12-27: failing to avoid
     a run of 4 does not waive the limit entirely; same for every
     constraint); it must not leave 463 of 468. His missing
     5 were cap clipping in requiredLessons (social studies 29 and
     PE 26 over a 25 cap), so the waiver pass demotes only the
     failed mandatory constraints to إن أمكن and raises caps in a
     CLONE to the manual-section load, then regenerates least-harm
     from the waived result. The real state is untouched: caps and
     priorities stay as he set them, and the violations are named
     against the original state, briefly. Lessons with no teacher
     at all stay honestly unplaced. */
  function waiveAndComplete(state, result, opts) {
    opts = opts || {};
    var waivedKeys = [];
    arr(result && result.mandatoryUnmet).forEach(function (v) {
      if (waivedKeys.indexOf(v.key) < 0) waivedKeys.push(v.key);
    });
    var relaxed = clone(state || {});
    if (!relaxed.config) relaxed.config = {};
    relaxed.config.constraints = constraintsOf(relaxed).map(function (c) {
      if (waivedKeys.indexOf(c.key) < 0) return c;
      var d = clone(c);
      if (d.priority === 'mandatory') {
        d.priority = 'optional'; d._mitigated = true;
      }
      if (d.firstLimitPriority === 'mandatory') {
        d.firstLimitPriority = 'optional';
        d._firstMitigated = true;
      }
      if (d.secondLimitPriority === 'mandatory') {
        d.secondLimitPriority = 'optional';
        d._secondMitigated = true;
      }
      return d;
    });
    var loads = teacherLoads(state);
    var overCap = [];
    relaxed.teachers = teachersOf(relaxed).map(function (t) {
      var l = loads[String(t.id)] || {};
      var deserved = num(l.assignmentTotal != null
        ? l.assignmentTotal : l.total) + num(l.deficit);
      var max = effectiveMax(state, t);
      if (deserved <= max) return t;
      overCap.push({ teacherId: t.id, name: t.name,
        total: deserved, max: max });
      var d = clone(t); d.maxLoad = deserved; return d;
    });
    var baseCells = arr(result && result.cells);
    relaxed.timetable = clone(relaxed.timetable || {});
    relaxed.timetable.cells = clone(baseCells);
    var completed = generateMulti(relaxed, {
      seed: opts.seed != null ? num(opts.seed) : 42,
      baseCells: baseCells });
    delete completed.pendingFreshAlternative;
    // Mitigated polish (Mahmoud 2026-12-27): once every lesson
    // is placed, one least-change repair pass with the original
    // mandatory priorities restored implements the waived
    // constraints as far as possible (fixture: consecutive-limit
    // violations 10 -> 5, ideal 2 -> 1, 9 cells changed, still
    // 468/468). Accepted only if it stays complete and
    // conflict-free with fewer mandatory violations in total.
    if (!arr(completed.unplaced).length &&
        arr(completed.cells).length) {
      var beforeMand = constraintViolations(state, completed.cells,
        { details: false }).filter(function (v) {
          return v.priority === 'mandatory';
        }).reduce(function (a, v) { return a + num(v.count); }, 0);
      if (beforeMand > 0) {
        var polishState = clone(state || {});
        polishState.timetable = clone(polishState.timetable || {});
        polishState.timetable.cells = clone(completed.cells);
        var polished = generateMulti(polishState, {
          seed: (opts.seed != null ? num(opts.seed) : 42) + 81,
          baseCells: completed.cells, repairOnly: true,
          candidates: 1 });
        var afterMand = arr(polished.mandatoryUnmet).reduce(
          function (a, v) { return a + num(v.count); }, 0);
        if (!arr(polished.unplaced).length &&
            !arr(polished.conflicts).length &&
            arr(polished.cells).length >=
              arr(completed.cells).length &&
            afterMand < beforeMand) {
          polished.waivedKeys = waivedKeys;
          polished.overCapTeachers = overCap;
          completed = polished;
          delete completed.pendingFreshAlternative;
        }
      }
    }
    completed.constraintViolations =
      constraintViolations(state, completed.cells);
    completed.mandatoryUnmet = completed.constraintViolations
      .filter(function (v) { return v.priority === 'mandatory'; });
    completed.conflicts = validateCells(state, completed.cells);
    completed.complete = !arr(completed.unplaced).length &&
      !completed.conflicts.length && !completed.mandatoryUnmet.length;
    completed.lessonsComplete = !arr(completed.unplaced).length;
    completed.waivedKeys = waivedKeys;
    completed.overCapTeachers = overCap;
    completed._mandatoryApproved = true;
    completed.impossibleConstraints = mandatoryImpossibility(state)
      .filter(function (p) {
        return completed.mandatoryUnmet.some(function (v) {
          return v.key === p.key ||
            (p.key === 'fridayFill+minDailyFree' &&
             (v.key === 'fridayFill' || v.key === 'minDailyFree'));
        });
      });
    return completed;
  }

  /* diagnoseCompletionBlocker(state, result, opts) — Mahmoud
     2026-12-26: when lessons stay unplaced, trial-waive each
     mandatory constraint ONE at a time and regenerate; the one
     whose waiver completes the timetable is the obstacle, named
     briefly. Free days / delegation are never waived or touched. */
  function diagnoseCompletionBlocker(state, result, opts) {
    opts = opts || {};
    var unplaced = arr(result && result.unplaced).reduce(
      function (a, u) { return a + num(u.count, 1); }, 0);
    if (!unplaced) return null;
    var mand = constraintsOf(state).filter(function (c) {
      return c.enabled && (c.priority === 'mandatory' ||
        c.firstLimitPriority === 'mandatory' ||
        c.secondLimitPriority === 'mandatory');
    });
    for (var i = 0; i < mand.length; i++) {
      var trial = clone(state || {});
      trial.config = trial.config || {};
      trial.config.constraints = constraintsOf(trial).map(function (c) {
        if (c.key !== mand[i].key) return c;
        var d = clone(c);
        if (d.priority === 'mandatory') {
          d.priority = 'optional'; d._mitigated = true;
        }
        if (d.firstLimitPriority === 'mandatory') {
          d.firstLimitPriority = 'optional';
          d._firstMitigated = true;
        }
        if (d.secondLimitPriority === 'mandatory') {
          d.secondLimitPriority = 'optional';
          d._secondMitigated = true;
        }
        return d;
      });
      trial.timetable = clone(trial.timetable || {});
      trial.timetable.cells = [];
      var r = generateMulti(trial, {
        seed: opts.seed != null ? num(opts.seed) : 42,
        candidates: 1, attempts: 4, fresh: true });
      var left = arr(r.unplaced).reduce(function (a, u) {
        return a + num(u.count, 1); }, 0);
      if (!left)
        return { key: mand[i].key, label: mand[i].label,
          message: 'القيد العائق عن الإكمال: ' + mand[i].label +
            ' — بتنازله اكتملت الحصص في التجربة.' };
    }
    return { key: null, label: null,
      message: 'لم يكمل التنازل عن أي قيد إلزامي وحده الحصص؛ ' +
        'العائق غالباً تفريغ الأيام أو غياب معلم مسند.' };
  }

  /* ---------- نسخ احتياطية للجدول + إعادة توزيع مختار ---------- */
  function cellsSignature(cells) {
    return arr(cells).filter(function (c) { return !c.formal; }).map(function (c) {
      return [c.day, c.period, c.classId, c.subject, c.teacherId, c.vacancy ? 1 : 0].join('|');
    }).sort().join(';');
  }
  function backupsOf(state) { return arr(state && state.timetableBackups); }
  /* Print naming (Mahmoud 2026-12-27): a saved timetable is named
     at print by its activation date plus a number starting at 01
     for that date (2026-12-28-01, then -02 …). The number is
     derived from the saved timetables already carrying that
     activation date, so old timetable.json files without the
     fields simply start at 01 and nothing breaks. */
  function printRefLabel(activationDate, number) {
    var d = String(activationDate || '').trim();
    var n = Math.max(1, Math.floor(num(number, 1)));
    return (d ? d + '-' : '') + String(n).padStart(2, '0');
  }
  function nextPrintRef(state, activationDate) {
    var date = String(activationDate || '').trim();
    var max = 0;
    backupsOf(state).forEach(function (b) {
      if (b && String(b.activationDate || '') === date)
        max = Math.max(max, Math.floor(num(b.printNumber)));
    });
    var tt = (state && state.timetable) || {};
    if (String(tt.activationDate || '') === date)
      max = Math.max(max, Math.floor(num(tt.printNumber)));
    var number = max + 1;
    return { activationDate: date, number: number,
      label: printRefLabel(date, number) };
  }
  function nextBackupRef(state, now) {
    var d = now ? new Date(now) : new Date();
    var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0');
    var prefix = 'TT-' + stamp + '-';
    var max = 0;
    backupsOf(state).forEach(function (b) {
      var ref = String((b && b.ref) || '');
      if (ref.indexOf(prefix) === 0) max = Math.max(max, num(ref.slice(prefix.length)));
    });
    return prefix + String(max + 1).padStart(2, '0');
  }
  /* Full-state snapshot for a comprehensive backup (Mahmoud
     2026-12-24): timetable, settings, plan, constraints, teachers,
     duties, timing and every other datum — restoring returns the
     whole state as it was, not the timetable alone. The backups
     list itself is excluded from the snapshot (it would nest every
     earlier backup inside each new one); restore preserves the
     current list so no backup is lost by restoring. */
  function fullBackupState(state) {
    var snap = clone(state || {});
    delete snap.timetableBackups;
    return snap;
  }
  function isFullBackup(b) {
    // Audit 2026-12-29 (bundle A5): a bare {savedAt, state} wrapper
    // (a draft / timetable.json content) is NOT a comprehensive
    // backup. A real one carries its reference and/or kind; without
    // either it must go through the bare-state path below so the
    // backups stored inside the file are merged, not dropped.
    return !!(b && (b.ref || b.kind === 'full') &&
      b.state && typeof b.state === 'object' &&
      b.state.config && Array.isArray(b.state.teachers) &&
      Array.isArray(b.state.classes));
  }
  /* Merge backup lists without losing any entry: current list
     first, then uploaded/inner backups whose ref is new; a ref
     collision with different content keeps BOTH (the incoming one
     is renamed with a suffix) instead of silently dropping it. */
  function mergeBackupLists(current, incoming) {
    var out = clone(arr(current));
    arr(incoming).forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      var copy = clone(b);
      var same = out.filter(function (x) {
        return copy.ref != null && String(x.ref) === String(copy.ref);
      })[0];
      if (same && JSON.stringify(same) === JSON.stringify(copy)) return;
      if (same) {
        var base = String(copy.ref), k = 2, ref = base + '-مرفوعة';
        while (out.some(function (x) { return String(x.ref) === ref; }))
          ref = base + '-مرفوعة' + (k++);
        copy.ref = ref;
      }
      out.push(copy);
    });
    return out;
  }
  /*
   * createTimetableBackup(state, opts{now,kind}) -> {ok, backup}
   * Manual backups are comprehensive (kind 'full', whole state);
   * generation drafts (kind 'generation') stay timetable-only.
   * Pure: returns the backup object; the caller appends it to
   * state.timetableBackups (saved inside timetable.json).
   */
  function createTimetableBackup(state, opts) {
    opts = opts || {};
    var cells = cellsOf(state);
    var kind = opts.kind === 'generation' ? 'generation'
      : opts.kind === 'saved' ? 'saved' : 'full';
    if (kind === 'generation' && !cells.length)
      return { ok: false, error: 'لا جدول مولّد لحفظ نسخة احتياطية منه بعد.' };
    var now = opts.now ? new Date(opts.now) : new Date();
    var tt = (state && state.timetable) || {};
    var q = timetableQuality(state);
    var ref = nextBackupRef(state, now);
    var dateLabel = now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0');
    var number = num(ref.slice(ref.lastIndexOf('-') + 1));
    return { ok: true, backup: {
      ref: ref, kind: kind,
      name: opts.name || (kind === 'generation'
        ? 'مسودة توليد ' + dateLabel + ' رقم ' + number
        : kind === 'saved' ? 'جدول محفوظ ' + dateLabel
        : 'نسخة احتياطية شاملة ' + dateLabel + ' رقم ' + number),
      note: String(opts.note != null ? opts.note : (opts.comment || '')),
      comment: String(opts.comment != null ? opts.comment : (opts.note || '')),
      activationDate: opts.activationDate || null,
      printNumber: opts.printNumber != null
        ? Math.max(1, Math.floor(num(opts.printNumber, 1))) : null,
      printRef: opts.printRef || (opts.activationDate
        ? printRefLabel(opts.activationDate, opts.printNumber || 1) : null),
      savedAt: now.toISOString(),
      cells: clone(cells),
      unplaced: clone(arr(tt.unplaced)),
      complete: !!tt.complete,
      generatedAt: tt.generatedAt || null,
      seed: tt.seed != null ? tt.seed : null,
      qualityOverall: q.overall,
      mode: configOf(state).mode,
      periodsPerDay: configOf(state).periodsPerDay.slice(),
      generationFingerprint: tt.generationFingerprint || null,
      signature: cellsSignature(cells),
      state: kind === 'full' ? fullBackupState(state) : null,
      summary: kind === 'full' ? {
        teachers: arr(state && state.teachers).length,
        classes: arr(state && state.classes).length,
        cells: cells.length,
        dutiesPlaces: arr(state && state.duties && state.duties.places).length,
        dutiesPeriods: arr(state && state.duties && state.duties.periods).length
      } : null
    } };
  }
  /* Every generation is saved as a draft named by its generation date
     and number, with a reminder note, so Mahmoud can return to any
     draft at any time and restore it (Mahmoud, instead of cell locking). */
  function createGenerationDraft(state, opts) {
    opts = opts || {};
    return createTimetableBackup(state, {
      kind: 'generation', now: opts.now,
      note: opts.note != null && String(opts.note).trim()
        ? String(opts.note).trim()
        : 'مسودة توليد تلقائية — راجعها وعدّل ملاحظة التذكير عند الحاجة.'
    });
  }
  function generationDraftsOf(state) {
    return backupsOf(state).filter(function (b) { return b.kind === 'generation'; });
  }
  function findBackup(state, ref) {
    return backupsOf(state).filter(function (b) { return String(b.ref) === String(ref); })[0] || null;
  }
  /* restoreFullBackup(state, backupOrRef) -> {ok, state, backup}
     Restores the whole state as it was when the comprehensive
     backup was taken. The current backups list is preserved (and
     the restored backup kept in it) so restoring loses no backup. */
  function restoreFullBackup(state, backupOrRef) {
    var b = backupOrRef && typeof backupOrRef === 'object'
      ? backupOrRef : findBackup(state, backupOrRef);
    if (!b) return { ok: false, error: 'النسخة الاحتياطية غير موجودة.' };
    if (!isFullBackup(b))
      return { ok: false, error: 'هذه نسخة جدول فقط لا نسخة شاملة، فلا تعيد الإعدادات والبيانات.' };
    var restored = clone(b.state);
    // Backups that travelled inside the uploaded file (on the
    // wrapper or inside its state) merge into the list instead of
    // being dropped by the restore (bundle A5).
    var list = mergeBackupLists(backupsOf(state),
      arr(b.timetableBackups).concat(arr(b.state.timetableBackups)));
    if (!list.some(function (x) { return String(x.ref) === String(b.ref); }))
      list.push(clone(b));
    restored.timetableBackups = list;
    restored.timetable = restored.timetable || {};
    restored.timetable.restoredFrom = b.ref;
    return { ok: true, backup: b, state: restored };
  }
  /* parseFullBackup(input) -> {ok, backup} | {ok:false,error}
     Accepts an uploaded comprehensive-backup JSON file, or a bare
     saved state (timetable.json content) wrapped as a full backup. */
  function parseFullBackup(input) {
    var obj = input;
    if (typeof input === 'string') {
      try { obj = JSON.parse(input); }
      catch (e) { return { ok: false, error: 'الملف المرفوع ليس JSON صالحاً.' }; }
    }
    if (isFullBackup(obj)) return { ok: true, backup: obj };
    var bare = obj && obj.state && obj.state.config ? obj.state : obj;
    if (bare && bare.config && Array.isArray(bare.teachers) &&
        Array.isArray(bare.classes)) {
      var now = new Date();
      return { ok: true, backup: {
        ref: 'UPLOAD-' + now.getTime(), kind: 'full',
        name: 'نسخة شاملة مرفوعة ' + now.toISOString().slice(0, 10),
        note: '', savedAt: now.toISOString(),
        cells: clone(arr(bare.timetable && bare.timetable.cells)),
        complete: !!(bare.timetable && bare.timetable.complete),
        mode: bare.config.mode || 'normal',
        // The backups stored inside the uploaded timetable.json
        // travel with the wrapper so restore merges them (A5);
        // fullBackupState strips them from the snapshot itself.
        timetableBackups: clone(arr(bare.timetableBackups)),
        state: fullBackupState(bare),
        summary: { teachers: bare.teachers.length,
          classes: bare.classes.length,
          cells: arr(bare.timetable && bare.timetable.cells).length }
      } };
    }
    return { ok: false, error: 'الملف المرفوع ليس نسخة احتياطية شاملة ولا ملف حالة صالحاً.' };
  }
  /* restoreTimetableBackup(state, ref) -> {ok, timetable, backup,
     state?} (pure). Comprehensive backups also return the whole
     restored state; generation drafts return the timetable only. */
  function restoreTimetableBackup(state, ref) {
    var b = findBackup(state, ref);
    if (!b) return { ok: false, error: 'النسخة الاحتياطية ' + ref + ' غير موجودة.' };
    if (isFullBackup(b)) {
      var full = restoreFullBackup(state, b);
      if (!full.ok) return full;
      return { ok: true, backup: b, state: full.state,
        timetable: full.state.timetable };
    }
    var prev = (state && state.timetable) || {};
    return { ok: true, backup: b, timetable: {
      cells: clone(arr(b.cells)),
      unplaced: clone(arr(b.unplaced)),
      complete: !!b.complete,
      generatedAt: b.generatedAt || null,
      seed: b.seed != null ? b.seed : null,
      manuallyEdited: false,
      previousQuality: prev.quality || null,
      quality: b.qualityOverall != null ? { overall: b.qualityOverall } : null,
      restoredFrom: b.ref, draftName: b.name || '', draftNote: b.note || '',
      name: b.name || '', comment: b.comment || b.note || '',
      activationDate: b.activationDate || null,
      printNumber: b.printNumber != null ? b.printNumber : null,
      printRef: b.printRef || null,
      generationFingerprint: b.generationFingerprint || null,
      mode: b.mode || null, periodsPerDay: b.periodsPerDay || null
    } };
  }
  /* True when the current cells already match a saved backup exactly. */
  function currentTimetableBackedUp(state) {
    var sig = cellsSignature(cellsOf(state));
    if (!sig) return true;
    return backupsOf(state).some(function (b) {
      return (b.signature || cellsSignature(b.cells)) === sig;
    });
  }
  /*
   * timetableDiff(cellsA, cellsB) — compare by class slot.
   * -> {changed:[{classId,day,period,from,to}], changeCount, changedKeys:{}}
   * from/to: {subject,teacherId} | null. changedKeys keyed 'classId|day|period'
   * and also 'teacherId|day|period' for teacher-row highlighting.
   */
  function timetableDiff(cellsA, cellsB) {
    function mapOf(cells) {
      var m = {};
      arr(cells).forEach(function (c) {
        if (c.formal) return;
        m[String(c.classId) + '|' + c.day + '|' + c.period] =
          { subject: c.subject, teacherId: c.teacherId, classId: String(c.classId), day: c.day, period: c.period };
      });
      return m;
    }
    var a = mapOf(cellsA), b = mapOf(cellsB), changed = [], keys = {};
    var all = {};
    Object.keys(a).forEach(function (k) { all[k] = 1; });
    Object.keys(b).forEach(function (k) { all[k] = 1; });
    Object.keys(all).sort().forEach(function (k) {
      var x = a[k] || null, y = b[k] || null;
      if (x && y && String(x.subject) === String(y.subject) && String(x.teacherId) === String(y.teacherId)) return;
      var ref = y || x;
      changed.push({ classId: ref.classId, day: ref.day, period: ref.period,
        from: x ? { subject: x.subject, teacherId: x.teacherId } : null,
        to: y ? { subject: y.subject, teacherId: y.teacherId } : null });
      keys[k] = 1;
      if (x) keys[String(x.teacherId) + '|' + x.day + '|' + x.period] = 1;
      if (y) keys[String(y.teacherId) + '|' + y.day + '|' + y.period] = 1;
    });
    return { changed: changed, changeCount: changed.length, changedKeys: keys };
  }


  /* Shared violation vector (bundle C14): constraintViolations
     plus each fixed programming rule on its own line, exactly as
     redistributeErrors measures them. violationIncreases names
     every entry a proposal would raise — nothing silent. */
  var PROG_VIOLATION_TYPES = [
    ['repeatSubjectDay', 'تكرار مادة للشعبة في يوم (غير ضروري)',
      'repeatExcess', 'repeatDetails'],
    ['dailySubject', 'مادة بلا حصة في يوم (7 أولاً ثم 6 ثم 5)',
      'missingDaily', 'missingDailyDetails'],
    ['dayBalance', 'تكديس أيام معلم (فرق 4 فأكثر)',
      'stackingTeachers', 'stackingDetails'],
    ['fridayEmpty', 'جمعة فارغة لنصاب 10 فأكثر',
      'fridayEmpty', 'fridayEmptyDetails'],
    ['fridayRepeat', 'مادة مرتين للشعبة يوم الجمعة',
      'fridayRepeat', 'fridayRepeatDetails'],
    ['tripleDay', 'ثلاث حصص مادة للشعبة في يوم',
      'tripleDay', 'tripleDetails'],
    ['heavyDayBeforeFriday', '7 حصص قبل جمعة غير ممتلئة',
      'heavyDayBeforeFriday', 'heavyDayDetails'],
    ['adjacentRepeat', 'حصتان متتاليتان مادة للشعبة في يوم',
      'adjacentRepeat', 'adjacentRepeatDetails']
  ];
  function violationVector(state, cells, details, cache) {
    var map = {};
    constraintViolations(state, cells,
      { details: !!details, cache: cache || null })
      .forEach(function (v) {
        map[v.key + '|' + v.priority] = v;
      });
    var prog = programmingRuleViolations(state, cells,
      { details: !!details, cache: cache || null });
    PROG_VIOLATION_TYPES.forEach(function (x) {
      var n = num(prog[x[2]]);
      if (!(n > 0)) return;
      map['prog:' + x[0] + '|fixed'] = {
        key: 'prog:' + x[0], label: x[1], priority: 'fixed',
        priorityLabel: 'أولوية برمجية ثابتة',
        count: n, occurrences: n,
        details: details ? arr(prog[x[3]]) : [] };
    });
    return map;
  }
  function violationIncreases(state, beforeCells, afterCells, cache) {
    var before = violationVector(state, beforeCells, true, cache);
    var after = violationVector(state, afterCells, true, cache);
    var out = [], keys = {};
    Object.keys(before).forEach(function (k) { keys[k] = 1; });
    Object.keys(after).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var b = before[k], a = after[k];
      var dOcc = (a ? a.occurrences : 0) - (b ? b.occurrences : 0);
      var dCount = (a ? a.count : 0) - (b ? b.count : 0);
      if (dOcc <= 0 && dCount <= 0) return;
      var e = a || b;
      var seenBefore = {};
      arr(b && b.details).map(formatViolationDetail)
        .filter(Boolean).forEach(function (w) {
          seenBefore[w] = (seenBefore[w] || 0) + 1;
        });
      var who = arr(a && a.details).map(formatViolationDetail)
        .filter(Boolean).filter(function (w) {
          if (seenBefore[w] > 0) { seenBefore[w]--; return false; }
          return true;
        }).slice(0, 10);
      out.push({ key: e.key, label: e.label, priority: e.priority,
        priorityLabel: e.priorityLabel,
        occBefore: b ? b.occurrences : 0,
        occAfter: a ? a.occurrences : 0,
        countBefore: b ? b.count : 0,
        countAfter: a ? a.count : 0, who: who });
    });
    var rank = { mandatory: 3, fixed: 2, optional: 1 };
    out.sort(function (x, y) {
      return (rank[y.priority] || 0) - (rank[x.priority] || 0);
    });
    return out;
  }
  function violationIncreaseText(inc) {
    return (inc.priority === 'mandatory' ? 'قيد إلزامي: '
      : inc.priority === 'fixed' ? 'أولوية برمجية ثابتة: ' : '') +
      inc.label + ' من ' + inc.occBefore + ' إلى ' + inc.occAfter +
      (arr(inc.who).length ? ' (' + inc.who.join('؛ ') + ')' : '');
  }

  /*
   * redistributeErrors(state, {groupKeys}) — Mahmoud 2026-12-27:
   * from «تظليل الأخطاء», redistribute the highlighted errors away.
   * Phase 1 (safe): greedy swaps / moves to empty slots that reduce
   * the targeted errors and increase NO constraint violation at
   * all — fixing 3 of 4 positions without violating any other
   * constraint, exactly his example. Phase 2: if targeted errors
   * remain and the only improving move left would violate another
   * constraint, that move is NOT applied or hidden: it returns as
   * `tradeoff`, naming every violation it would increase (label,
   * priority, before/after positions, who) and whether that
   * constraint outranks the error being fixed, so the UI warns him
   * and lets him choose before anything is executed. Pure
   * proposal: the timetable changes only on his approval. Manual
   * sections are never touched (only lesson times move), hard
   * conflicts never increase, free/delegation blocks are honoured.
   */
  function redistributeErrors(state, opts) {
    opts = opts || {};
    var original = clone(cellsOf(state));
    if (!original.some(function (c) { return !c.formal; }))
      return { ok: false, error: 'لا جدول مولّد بعد لإعادة توزيع أخطائه. لم يتغير شيء.' };
    var wanted = arr(opts.groupKeys).map(String);
    var groups = constraintHighlights(state, original).filter(function (g) {
      return g.count > 0 && (!wanted.length || wanted.indexOf(g.key) >= 0);
    });
    if (!groups.length)
      return { ok: false, error: 'لا أخطاء في الأنواع المختارة لإعادة توزيعها. لم يتغير شيء.' };
    var groupKeys = groups.map(function (g) { return g.key; });
    // The fixed programming rules are measured per highlighted
    // type, not only through the aggregate noRepeat/dayBalance
    // violations: a subject twice on Friday, an adjacent pair, a
    // missing daily lesson, an empty Friday, a triple, a heavy
    // day and stacking each stand in the vector on their own.
    // Without them a «safe» fix could create a Friday repeat
    // while claiming no other constraint was violated, and
    // selecting «مادة مرتين يوم الجمعة» alone targeted an
    // aggregate that was already zero, so nothing could fix it
    // (audit 2026-12-27, fixture: safe fix raised missing-daily,
    // empty-Friday and adjacent counts unnamed).
    var PROG_TYPES = PROG_VIOLATION_TYPES;
    var progByGroup = {};
    PROG_TYPES.forEach(function (x) { progByGroup[x[0]] = x; });
    var targetKeys = {};
    groups.forEach(function (g) {
      if (progByGroup[g.key])
        targetKeys['prog:' + g.key + '|fixed'] = 1;
      else if (g.constraintKey)
        targetKeys[g.constraintKey + '|' + g.priority] = 1;
    });
    var orderOf = {};
    constraintsOf(state).forEach(function (c) { orderOf[c.key] = c.order; });
    function importance(e) {
      var rank = e.priority === 'mandatory' ? 3
        : e.priority === 'fixed' ? 2 : 1;
      return rank * 100 - (orderOf[e.key] || 0);
    }
    var violCache = {};
    function vector(cells, details) {
      return violationVector(state, cells, details, violCache);
    }
    function summary(map) {
      return Object.keys(map).map(function (k) {
        var v = map[k];
        return { key: v.key, label: v.label, priority: v.priority,
          priorityLabel: v.priorityLabel, count: v.count,
          occurrences: v.occurrences, target: !!targetKeys[k] };
      }).sort(function (a, b) {
        return importance(b) - importance(a);
      });
    }
    function targetRemaining(map) {
      return Object.keys(targetKeys).reduce(function (sum, k) {
        return sum + (map[k] ? map[k].occurrences : 0);
      }, 0);
    }
    var formal = formalCells(state);
    function conflictCount(cells) {
      return validateCells(state, cells.concat(formal)).length;
    }
    var baseConflicts = conflictCount(original);
    var ppd = configOf(state).periodsPerDay;

    function focusIndices(cells) {
      var gs = constraintHighlights(state, cells).filter(function (g) {
        return g.count > 0 && groupKeys.indexOf(g.key) >= 0;
      });
      var cellKeys = {}, classKeys = {}, teacherIds = {};
      gs.forEach(function (g) {
        arr(g.cellKeys).forEach(function (k) { cellKeys[k] = 1; });
        arr(g.classKeys).forEach(function (k) { classKeys[k] = 1; });
        arr(g.teacherIds).forEach(function (id) { teacherIds[String(id)] = 1; });
      });
      var idx = [], represented = {};
      cells.forEach(function (c, i) {
        if (c.formal) return;
        if (cellKeys[c.teacherId + '|' + c.day + '|' + c.period] ||
            classKeys[c.classId + '|' + c.day + '|' + c.period] ||
            (!Object.keys(cellKeys).length &&
              teacherIds[String(c.teacherId)])) {
          idx.push(i);
          represented[String(c.teacherId)] = 1;
        }
      });
      // «جمعة فارغة» and «تعبئة الجمعة» shade the EMPTY Friday
      // slots, so no real cell matches their cellKeys and the
      // search had no focus at all — selecting either type alone
      // failed instantly without searching (audit 2026-12-27).
      // Fall back to those teachers' own lessons (Mon–Thu first:
      // one of them must move to Friday), round-robin so one
      // teacher cannot fill the whole focus cap.
      var missing = Object.keys(teacherIds).filter(function (id) {
        return !represented[id];
      });
      if (missing.length && idx.length < 16) {
        var shortDay = shortDayOf(ppd), byTeacher = {};
        cells.forEach(function (c, i) {
          if (c.formal || missing.indexOf(String(c.teacherId)) < 0)
            return;
          (byTeacher[String(c.teacherId)] =
            byTeacher[String(c.teacherId)] || []).push(i);
        });
        missing.forEach(function (id) {
          (byTeacher[id] || []).sort(function (a, b) {
            return (cells[a].day === shortDay ? 1 : 0) -
              (cells[b].day === shortDay ? 1 : 0);
          });
        });
        for (var round = 0; idx.length < 16; round++) {
          var added = false;
          for (var m = 0; m < missing.length && idx.length < 16; m++) {
            var list = byTeacher[missing[m]] || [];
            if (round < list.length) { idx.push(list[round]); added = true; }
          }
          if (!added) break;
        }
      }
      return idx.slice(0, 16);
    }
    // One search round over focus cells: best safe move (no
    // violation increases anywhere) and best tradeoff move
    // (targeted errors fall, another violation rises — named).
    var evalBudget = 1600;
    function searchRound(cells) {
      var cur = vector(cells, false);
      var curTarget = targetRemaining(cur);
      if (!curTarget) return { done: true };
      var focus = focusIndices(cells);
      var bestSafe = null, bestTrade = null, seenPairs = {};
      function consider(cand, movedIdx) {
        if (evalBudget-- <= 0) return;
        var vec = vector(cand, false);
        var gain = 0, decreases = [], increases = [];
        var keys = {};
        Object.keys(cur).forEach(function (k) { keys[k] = 1; });
        Object.keys(vec).forEach(function (k) { keys[k] = 1; });
        Object.keys(keys).forEach(function (k) {
          var b = cur[k], a = vec[k];
          var dOcc = (a ? a.occurrences : 0) - (b ? b.occurrences : 0);
          var dCount = (a ? a.count : 0) - (b ? b.count : 0);
          if (!dOcc && !dCount) return;
          var e = a || b;
          var rec = { key: e.key, label: e.label, priority: e.priority,
            priorityLabel: e.priorityLabel, target: !!targetKeys[k],
            occBefore: b ? b.occurrences : 0,
            occAfter: a ? a.occurrences : 0,
            countBefore: b ? b.count : 0,
            countAfter: a ? a.count : 0,
            importance: importance(e) };
          if (dOcc > 0 || dCount > 0) increases.push(rec);
          else {
            decreases.push(rec);
            if (targetKeys[k])
              gain += (-dOcc * 100 - dCount) *
                (e.priority === 'mandatory' ? 3
                  : e.priority === 'fixed' ? 2 : 1);
          }
        });
        if (gain <= 0) return;
        // Free/delegation blocks and hard conflicts are never
        // traded away, not even in the tradeoff option.
        for (var m = 0; m < movedIdx.length; m++) {
          var c = cand[movedIdx[m]];
          if (isFreeBlocked(state, teacherById(state, c.teacherId),
              c.subject, c.day, c.period)) return;
        }
        if (conflictCount(cand) > baseConflicts) return;
        var bonus = decreases.filter(function (d) { return !d.target; })
          .reduce(function (s, d) {
            return s + (d.occBefore - d.occAfter) * 10 +
              (d.countBefore - d.countAfter);
          }, 0);
        if (!increases.length) {
          var safeScore = gain + bonus;
          if (!bestSafe || safeScore > bestSafe.score)
            bestSafe = { cells: cand, score: safeScore, gain: gain,
              decreases: decreases };
        } else {
          var penalty = increases.reduce(function (s, d) {
            return s + ((d.occAfter - d.occBefore) * 100 +
              (d.countAfter - d.countBefore)) *
              (d.priority === 'mandatory' ? 3
                : d.priority === 'fixed' ? 2 : 1);
          }, 0);
          var tradeScore = gain + bonus - penalty;
          if (!bestTrade || tradeScore > bestTrade.score)
            bestTrade = { cells: cand, score: tradeScore, gain: gain,
              decreases: decreases, increases: increases };
        }
      }
      focus.forEach(function (i) {
        var a = cells[i];
        // Swap times with a lesson of the same section or the same
        // teacher (the moves that can actually dissolve an error),
        // likeliest first and capped per focus cell so the
        // evaluation budget covers several rounds on a phone.
        var partners = [];
        cells.forEach(function (b, j) {
          if (j === i || b.formal) return;
          if (String(b.classId) !== String(a.classId) &&
              String(b.teacherId) !== String(a.teacherId)) return;
          if (b.day === a.day && b.period === a.period) return;
          var rank = String(b.classId) === String(a.classId) &&
              b.day !== a.day ? 0
            : String(b.teacherId) === String(a.teacherId) &&
              String(b.classId) !== String(a.classId) ? 1 : 2;
          partners.push({ j: j, rank: rank });
        });
        partners.sort(function (x, y) { return x.rank - y.rank; });
        partners.slice(0, 28).forEach(function (p) {
          var j = p.j, b = cells[j];
          var pk = Math.min(i, j) + '|' + Math.max(i, j);
          if (seenPairs[pk]) return;
          seenPairs[pk] = 1;
          var cand = cells.slice();
          cand[i] = Object.assign({}, a, { day: b.day, period: b.period });
          cand[j] = Object.assign({}, b, { day: a.day, period: a.period });
          consider(cand, [i, j]);
        });
        // Move into a genuinely empty slot for section + teacher.
        ppd.forEach(function (count, day) {
          for (var period = 1; period <= num(count); period++) {
            if (day === a.day && period === a.period) continue;
            var busy = cells.some(function (c, j) {
              return j !== i && !c.formal && c.day === day &&
                c.period === period &&
                (String(c.classId) === String(a.classId) ||
                  String(c.teacherId) === String(a.teacherId));
            });
            if (busy) continue;
            var cand2 = cells.slice();
            cand2[i] = Object.assign({}, a, { day: day, period: period });
            consider(cand2, [i]);
          }
        });
      });
      return { safe: bestSafe, tradeoff: bestTrade,
        remaining: curTarget };
    }

    var cells = original, steps = [];
    for (var iter = 0; iter < 10; iter++) {
      var round = searchRound(cells);
      if (round.done || !round.safe) break;
      steps.push(lessonMoveDescription(state,
        cellChangesBetween(state, cells, round.safe.cells).changes));
      cells = round.safe.cells;
    }
    var afterSafeMap = vector(cells, true);
    var remaining = targetRemaining(afterSafeMap);
    var tradeoff = null;
    if (remaining > 0) {
      evalBudget += 500; // reserve for the tradeoff search
      var tRound = searchRound(cells);
      if (tRound.tradeoff) {
        var t = tRound.tradeoff;
        var afterTradeMap = vector(t.cells, true);
        var maxDecImportance = t.decreases.filter(function (d) {
          return d.target;
        }).reduce(function (mx, d) {
          return Math.max(mx, d.importance);
        }, 0);
        tradeoff = {
          cells: t.cells,
          step: lessonMoveDescription(state,
            cellChangesBetween(state, cells, t.cells).changes),
          decreases: t.decreases,
          increases: t.increases.map(function (inc) {
            var entry = afterTradeMap[inc.key + '|' + inc.priority];
            // «Who» names only the newly worsened positions, not
            // the first ten pre-existing offenders: the old list
            // blamed teachers the move never touched and, past
            // ten existing violations, could cut off the teacher
            // actually hit (audit 2026-12-27).
            var beforeEntry = afterSafeMap[inc.key + '|' + inc.priority];
            var seenBefore = {};
            arr(beforeEntry && beforeEntry.details)
              .map(formatViolationDetail).filter(Boolean)
              .forEach(function (w) { seenBefore[w] = (seenBefore[w] || 0) + 1; });
            var whoNew = entry ? arr(entry.details)
              .map(formatViolationDetail).filter(Boolean)
              .filter(function (w) {
                if (seenBefore[w] > 0) { seenBefore[w]--; return false; }
                return true;
              }) : [];
            return Object.assign({}, inc, {
              higherPriority: inc.importance > maxDecImportance,
              who: whoNew.slice(0, 10)
            });
          }),
          after: summary(afterTradeMap)
        };
      }
    }
    var safeDiff = cellChangesBetween(state, original, cells);
    if (!safeDiff.changes.length && !tradeoff) {
      var left = summary(afterSafeMap).filter(function (e) {
        return e.target && e.occurrences > 0;
      }).map(function (e) {
        return '«' + e.label + '» في ' + e.occurrences + ' موضع';
      }).join('، ');
      return { ok: false,
        error: 'تعذّرت إعادة توزيع الأخطاء المختارة بتبديلات دون مخالفة قيد آخر' +
          (left ? '؛ الباقي: ' + left : '') +
          '. لم يتغير شيء؛ جرّب إعادة التوليد أو التعديل اليدوي بالسحب.' };
    }
    function teacherScores(beforeCells, afterCells, ids) {
      var bMap = {}, aMap = {};
      teacherQualitySummary(state, beforeCells).forEach(function (r) {
        bMap[String(r.teacherId)] = r;
      });
      teacherQualitySummary(state, afterCells).forEach(function (r) {
        aMap[String(r.teacherId)] = r;
      });
      return ids.map(function (id) {
        var b = bMap[String(id)] || {}, af = aMap[String(id)] || {};
        return { teacherId: String(id),
          scoreBefore: b.score != null ? b.score : null,
          scoreAfter: af.score != null ? af.score : null,
          loadBefore: b.load != null ? b.load : null,
          loadAfter: af.load != null ? af.load : null,
          maxLoad: af.maxLoad != null ? af.maxLoad : b.maxLoad };
      });
    }
    function qualityOf(cs) {
      var qState = clone(state);
      qState.timetable = clone(state.timetable || {});
      qState.timetable.cells = cs;
      return timetableQuality(qState).overall;
    }
    var result = { ok: true, groupKeys: groupKeys,
      before: summary(vector(original, true)),
      afterSafe: summary(afterSafeMap),
      remainingTarget: remaining,
      qualityBefore: timetableQuality(state).overall,
      qualityAfterSafe: qualityOf(cells),
      safe: { cells: cells, changes: safeDiff.changes,
        involvedTeacherIds: safeDiff.involvedTeacherIds,
        changeCount: safeDiff.changes.length, steps: steps,
        teacherScores: teacherScores(original, cells,
          safeDiff.involvedTeacherIds) },
      tradeoff: null };
    if (tradeoff) {
      var tDiff = cellChangesBetween(state, original, tradeoff.cells);
      tradeoff.changes = tDiff.changes;
      tradeoff.involvedTeacherIds = tDiff.involvedTeacherIds;
      tradeoff.changeCount = tDiff.changes.length;
      tradeoff.teacherScores = teacherScores(original, tradeoff.cells,
        tDiff.involvedTeacherIds);
      result.qualityAfterTradeoff = qualityOf(tradeoff.cells);
      result.tradeoff = tradeoff;
    }
    return result;
  }

  /*
   * redistributeSelected(state, {teacherIds, days, seed}) — re-place only
   * the selected teachers' lessons on the selected days; every other cell
   * stays exactly as-is. Selected lessons move among class slots that are
   * free once the selected lessons are lifted (plus genuinely empty class
   * slots on those days when the timetable is incomplete), respecting
   * teacher/class double-booking, formal lessons, free conditions and the
   * Friday 1–2 fairness shape. Pure proposal: nothing is applied here.
   * -> {ok, cells, changed, changeCount, qualityBefore, qualityAfter}
   *    | {ok:false, error}
   */
  function redistributePool(state, opts) {
    opts = opts || {};
    var teacherIds = arr(opts.teacherIds).map(String);
    var days = arr(opts.days).map(function (d) { return num(d, -1); })
      .filter(function (d) { return d >= 0 && d < CONFIG.DAYS.length; });
    if (!teacherIds.length) return { ok: false, error: 'اختر معلماً واحداً على الأقل لإعادة التوزيع.' };
    if (!days.length) return { ok: false, error: 'اختر يوماً واحداً على الأقل لإعادة التوزيع.' };
    var tSet = {}, dSet = {};
    teacherIds.forEach(function (id) { tSet[id] = 1; });
    days.forEach(function (d) { dSet[d] = 1; });
    var ppd = configOf(state).periodsPerDay;
    var all = cellsOf(state);
    var selected = [], fixed = [];
    all.forEach(function (c) {
      if (!c.formal && tSet[String(c.teacherId)] && dSet[c.day]) selected.push(c);
      else fixed.push(c);
    });
    if (!selected.length)
      return { ok: false, error: 'لا حصص للمعلمين المختارين في الأيام المختارة لإعادة توزيعها.' };
    // Occupancy from fixed cells + formal lessons.
    var classBusy = {}, teacherBusy = {};
    fixed.forEach(function (c) {
      if (!c.formal) classBusy[String(c.classId) + '|' + c.day + '|' + c.period] = 1;
      teacherBusy[String(c.teacherId) + '|' + c.day + '|' + c.period] = 1;
    });
    formalCells(state).forEach(function (c) {
      teacherBusy[String(c.teacherId) + '|' + c.day + '|' + c.period] = 1;
    });
    // Candidate slots per class on the selected days.
    var slotsByClass = {};
    arr(state.classes).map(String).forEach(function (cid) {
      var list = [];
      days.forEach(function (d) {
        for (var p = 1; p <= num(ppd[d]); p++)
          if (!classBusy[cid + '|' + d + '|' + p]) list.push({ day: d, period: p });
      });
      slotsByClass[cid] = list;
    });
    var units = selected.map(function (c) {
      return { classId: String(c.classId), subject: c.subject, teacherId: c.teacherId,
        vacancy: !!c.vacancy, fromDay: c.day, fromPeriod: c.period };
    });
    // Domains, with an explicit reason when a lesson can go nowhere.
    var domains = units.map(function (u) {
      var t = teacherById(state, u.teacherId);
      return arr(slotsByClass[u.classId]).filter(function (s) {
        return !teacherBusy[String(u.teacherId) + '|' + s.day + '|' + s.period] &&
          !isFreeBlocked(state, t, u.subject, s.day, s.period);
      });
    });
    for (var i = 0; i < units.length; i++) {
      if (!domains[i].length) {
        return { ok: false, error: 'تعذّرت إعادة التوزيع: حصة ' + units[i].subject +
          ' لشعبة ' + classLabel(units[i].classId) + ' مع ' + teacherName(state, units[i].teacherId) +
          ' لا تجد أي توقيت متاح في الأيام المختارة دون كسر شرط تفريغ أو تعارض. لم يتغير شيء.' };
      }
    }
    var qualityBefore = timetableQuality(state).overall;
    var shortDay = ppd.indexOf(Math.min.apply(null, ppd.filter(function (x) { return num(x) > 0; })));
    var teacherTotals = {};
    all.forEach(function (c) { if (!c.formal) teacherTotals[c.teacherId] = (teacherTotals[c.teacherId] || 0) + 1; });
    var friConsR = constraintsOf(state).filter(function (c) {
      return c.key === 'fridayFill'; })[0];
    var fridayTargetsD = fridayFillTargets(state, friConsR,
      teacherTotals, ppd);
    var fridayCapByTeacher = {};
    Object.keys(teacherTotals).forEach(function (tid) {
      var w = fridayTargetsD[tid];
      // Friday want is a floor, not a cap: only a full Friday
      // (all its periods) is priced in selective redistribution.
      fridayCapByTeacher[tid] = num(ppd[shortDay]);
    });
    var seed = opts.seed != null ? num(opts.seed, 42) : 42;

    function solveAttempt(rng) {
      var usedClass = {}, usedTeacher = {}, placed = new Array(units.length).fill(null);
      var nodes = 0, nodeLimit = 60000;
      // Value score: prefer a genuinely different, balanced placement.
      function valueScore(idx, s) {
        var u = units[idx], score = rng() * 6;
        if (s.day !== u.fromDay || s.period !== u.fromPeriod) score -= 4; // real change
        // Teacher's load that day (fixed + already placed).
        var dayLoad = 0;
        fixed.forEach(function (c) {
          if (!c.formal && String(c.teacherId) === String(u.teacherId) && c.day === s.day) dayLoad++;
        });
        placed.forEach(function (pl, j) {
          if (pl && String(units[j].teacherId) === String(u.teacherId) && pl.day === s.day) dayLoad++;
        });
        var target = teacherDayTargets(state,
          teacherById(state, u.teacherId) || { id: u.teacherId },
          teacherTotals[u.teacherId] || 0, ppd, null)[s.day];
        score += Math.abs(dayLoad + 1 - target) * (s.day === shortDay ? 14 : 3);
        if (s.day === shortDay &&
            dayLoad >= (fridayCapByTeacher[u.teacherId] != null
              ? fridayCapByTeacher[u.teacherId] : 2))
          score += 120; // Friday up to his load/density tier, else 1–2
        // Same subject twice for the class that day (fixed + placed).
        var repeats = 0;
        fixed.forEach(function (c) {
          if (!c.formal && String(c.classId) === u.classId && c.day === s.day && c.subject === u.subject) repeats++;
        });
        placed.forEach(function (pl, j) {
          if (pl && units[j].classId === u.classId && pl.day === s.day && units[j].subject === u.subject) repeats++;
        });
        score += repeats * 10;
        return score;
      }
      function search(left) {
        if (!left) return true;
        if (++nodes > nodeLimit) return false;
        // MRV: unplaced unit with fewest currently-free slots.
        var bestIdx = -1, bestOptions = null;
        for (var i = 0; i < units.length; i++) {
          if (placed[i]) continue;
          var u = units[i];
          var options = domains[i].filter(function (s) {
            return !usedClass[u.classId + '|' + s.day + '|' + s.period] &&
              !usedTeacher[String(u.teacherId) + '|' + s.day + '|' + s.period];
          });
          if (!options.length) return false;
          if (!bestOptions || options.length < bestOptions.length) {
            bestIdx = i; bestOptions = options;
            if (options.length === 1) break;
          }
        }
        var unit = units[bestIdx];
        var scored = bestOptions.map(function (s) { return { slot: s, score: valueScore(bestIdx, s) }; });
        scored.sort(function (a, b) { return a.score - b.score; });
        var ordered = scored.map(function (x) { return x.slot; });
        for (var k = 0; k < ordered.length; k++) {
          var s = ordered[k];
          placed[bestIdx] = s;
          usedClass[unit.classId + '|' + s.day + '|' + s.period] = 1;
          usedTeacher[String(unit.teacherId) + '|' + s.day + '|' + s.period] = 1;
          if (search(left - 1)) return true;
          placed[bestIdx] = null;
          delete usedClass[unit.classId + '|' + s.day + '|' + s.period];
          delete usedTeacher[String(unit.teacherId) + '|' + s.day + '|' + s.period];
          if (nodes > nodeLimit) return false;
        }
        return false;
      }
      if (!search(units.length)) return null;
      return placed;
    }

    var best = null;
    var poolViolCache = {};
    for (var attempt = 0; attempt < 24; attempt++) {
      var rng = mulberry32(seed + attempt * 104729);
      var placed = solveAttempt(rng);
      if (!placed) continue;
      var proposed = fixed.concat(units.map(function (u, idx) {
        var cell = { day: placed[idx].day, period: placed[idx].period,
          classId: u.classId, subject: u.subject, teacherId: u.teacherId };
        if (u.vacancy) cell.vacancy = true;
        return cell;
      })).sort(function (x, y) {
        return x.day - y.day || x.period - y.period ||
          String(x.classId).localeCompare(String(y.classId));
      });
      var conflicts = validateCells(state, proposed.concat(formalCells(state)));
      if (conflicts.length) continue;
      // «اقتراح آخر» (Mahmoud 2026-12-27): never hand back the
      // identical scenario he already saw.
      if (opts.excludeSignature &&
          cellsSignature(proposed) === opts.excludeSignature) continue;
      var diff = timetableDiff(all, proposed);
      var qState = clone(state); qState.timetable = clone(state.timetable || {});
      qState.timetable.cells = proposed;
      var qualityAfter = timetableQuality(qState).overall;
      // Same violation vector as redistributeErrors (C14): a
      // proposal raising a mandatory/fixed rule is ranked far
      // below any that does not, and any increase left in the
      // chosen proposal is named in the preview before approval.
      var increases = violationIncreases(state, all, proposed,
        poolViolCache);
      var hardIncreases = increases.filter(function (inc) {
        return inc.priority === 'mandatory' ||
          inc.priority === 'fixed';
      });
      var incPenalty = hardIncreases.reduce(function (sum, inc) {
        return sum + (inc.occAfter - inc.occBefore) *
          (inc.priority === 'mandatory' ? 3 : 2) +
          Math.max(0, inc.countAfter - inc.countBefore);
      }, 0);
      var rank = qualityAfter * 10 + Math.min(diff.changeCount, 20) -
        incPenalty * 1000;
      if (!best || rank > best.rank)
        best = { cells: proposed, diff: diff, qualityAfter: qualityAfter,
          rank: rank, violationIncreases: increases };
      if (best.qualityAfter >= qualityBefore && best.diff.changeCount > 0 && attempt >= 11) break;
    }
    if (best && best.diff.changeCount === 0) {
      return { ok: false, noChange: true, error: 'لا توزيع مختلف ممكن للمختارين في الأيام المختارة مع تثبيت بقية الجدول: ' +
        'حصصهم محصورة في توقيتاتها الحالية. أضف معلمين آخرين يشاركونهم الشعب نفسها أو أياماً أخرى ثم أعد المحاولة. لم يتغير شيء.' };
    }
    if (!best && opts.excludeSignature) {
      return { ok: false, noOther: true, error: 'لا اقتراح آخر مختلف عن المعروض ' +
        'للمختارين في الأيام المختارة؛ المعروض هو الوحيد السليم. لم يتغير شيء.' };
    }
    if (!best) {
      return { ok: false, error: 'تعذّرت إعادة توزيع الحصص المختارة دون كسر قيود الجدول ' +
        '(تعارض معلم/شعبة أو شرط تفريغ) مع تثبيت بقية الجدول. جرّب إضافة يوم آخر أو معلم آخر، ولم يتغير شيء.' };
    }
    return { ok: true, cells: best.cells, changed: best.diff.changed,
      changeCount: best.diff.changeCount, changedKeys: best.diff.changedKeys,
      qualityBefore: qualityBefore, qualityAfter: best.qualityAfter,
      violationIncreases: best.violationIncreases || [],
      teacherIds: teacherIds, days: days,
      signature: cellsSignature(best.cells) };
  }


  /* Light per-teacher comfort score (same ingredients as
     teacherQualitySummary) for fast swap evaluation. */
  function teacherComfortScore(state, cells, teacherId) {
    var ppd = configOf(state).periodsPerDay;
    var shortDay = ppd.indexOf(Math.min.apply(null,
      ppd.filter(function (x) { return num(x) > 0; })));
    var mine = cells.filter(function (c) {
      return !c.formal && String(c.teacherId) === String(teacherId);
    });
    var load = mine.length;
    var t = teacherById(state, teacherId);
    var max = t ? effectiveMax(state, t) : 0;
    var td = {}, tp = {};
    mine.forEach(function (c) {
      td[c.day] = (td[c.day] || 0) + 1;
      (tp[c.day] = tp[c.day] || []).push(c.period);
    });
    var totalsC0 = {};
    cells.forEach(function (c) {
      if (!c.formal) totalsC0[c.teacherId] = (totalsC0[c.teacherId] || 0) + 1;
    });
    var friWantC0 = fridayFillTargets(state,
      constraintsOf(state).filter(function (c) {
        return c.key === 'fridayFill'; })[0], totalsC0, ppd)[teacherId];
    var targets = teacherDayTargets(state, t, load, ppd,
      friWantC0 ? Math.min(friWantC0.want, num(ppd[shortDay])) : null);
    var dev = 0, maxRun = 0, gaps = 0, noBreak = 0;
    ppd.forEach(function (x, day) {
      if (!num(x)) return;
      dev += Math.abs((td[day] || 0) - targets[day]);
      var ps = (tp[day] || []).slice().sort(function (a, b) { return a - b; });
      var run = 0;
      ps.forEach(function (per, i) {
        run = i && per === ps[i - 1] + 1 ? run + 1 : 1;
        if (run > maxRun) maxRun = run;
      });
      if (ps.length >= 2) gaps += (ps[ps.length - 1] - ps[0] + 1) - ps.length;
      if (num(x) >= 6 && ps.length >= num(x)) noBreak++;
    });
    var friday = shortDay >= 0 ? (td[shortDay] || 0) : 0;
    var score = 100;
    if (!load) score = 0;
    if (t) {
      var freeViolC = mine.filter(function (c) {
        return isFreeBlocked(state, t, c.subject, c.day, c.period);
      }).length;
      score -= Math.min(40, freeViolC * 8);
      var slotSeenC = {}, doubleC = 0;
      mine.forEach(function (c) {
        var k = c.day + '|' + c.period;
        if (slotSeenC[k]) doubleC++; else slotSeenC[k] = 1;
      });
      score -= Math.min(45, doubleC * 15);
    }
    if (max && load > max) score -= 35;
    if (maxRun >= 4) score -= (maxRun - 3) * 12;
    score -= noBreak * 10;
    if (dev > 4) score -= Math.min(20, (dev - 4) * 3);
    if (gaps >= 6) score -= Math.min(15, gaps);
    var totalsC = {};
    cells.forEach(function (c) {
      if (!c.formal) totalsC[c.teacherId] = (totalsC[c.teacherId] || 0) + 1;
    });
    var friWantC = fridayFillTargets(state,
      constraintsOf(state).filter(function (c) {
        return c.key === 'fridayFill'; })[0], totalsC, ppd)[teacherId];
    if (friWantC) {
      var wantC = Math.min(friWantC.want, num(ppd[shortDay]));
      if (friday < wantC) score -= (wantC - friday) * 8;
    } else {
      if (load >= 8 && friday === 0) score -= 8;
      if (friday > 2) score -= (friday - 2) * 10;
    }
    return { score: Math.max(0, Math.min(100, Math.round(score))),
      load: load, maxLoad: max, maxRun: maxRun, gaps: gaps };
  }

  /*
   * suggestLessonMoves(state, {cellIndex, limit}) — Mahmoud
   * 2026-12-22: clicking a lesson asks the program to move it
   * smartly instead of the old manual edit form. Ranked proposals:
   * move to an empty slot, swap times with another subject's lesson
   * for the same section, swap with another lesson, give it to
   * another teacher (same slot or a new day/period), convert it to
   * another subject with that subject's teacher (labelled: section
   * subject counts change), and three-lesson rotations inside the
   * section involving two or more other teachers. Every proposal
   * respects the binding manual sections (a section never goes to a
   * teacher whose sections do not include it), introduces no new
   * conflict, and is ranked by least harm to the other teachers and
   * the timetable as a whole. Pure proposal: nothing changes until
   * Mahmoud picks an option and approves it in the UI.
   */
  function lessonMoveDescription(state, changes) {
    return changes.map(function (ch) {
      var what = ch.fromSubject + ' ' + classLabel(ch.fromClassId || ch.classId);
      if (ch.removed)
        return 'تُحذف الحصة الزائدة ' + what + ' عند ' +
          teacherName(state, ch.fromTeacherId) + ' — ' +
          CONFIG.DAYS[ch.fromDay] + ' الحصة ' + ch.fromPeriod +
          ' (شعبة فوق مجموعها الأسبوعي وفي التوقيت نفسه حصة أخرى)';
      if (ch.fromClassId && String(ch.fromClassId) !== String(ch.classId))
        return 'تنتقل حصة ' + ch.fromSubject + ' من شعبة ' +
          classLabel(ch.fromClassId) + ' إلى شعبة ' + classLabel(ch.classId) +
          ' عند ' + teacherName(state, ch.toTeacherId) + ' — ' +
          CONFIG.DAYS[ch.toDay] + ' الحصة ' + ch.toPeriod;
      if (String(ch.fromTeacherId) !== String(ch.toTeacherId) &&
          ch.fromSubject !== ch.toSubject)
        return 'تصبح حصة ' + ch.toSubject + ' ' + classLabel(ch.classId) +
          ' عند ' + teacherName(state, ch.toTeacherId) + ' بدل ' + what +
          ' عند ' + teacherName(state, ch.fromTeacherId) + ' — ' +
          CONFIG.DAYS[ch.toDay] + ' الحصة ' + ch.toPeriod +
          ' (يتغير عدد حصص المادتين للشعبة)';
      if (String(ch.fromTeacherId) !== String(ch.toTeacherId))
        return 'تنتقل حصة ' + what + ' إلى ' +
          teacherName(state, ch.toTeacherId) + ' — ' +
          CONFIG.DAYS[ch.toDay] + ' الحصة ' + ch.toPeriod;
      return 'تنتقل حصة ' + what + ' عند ' +
        teacherName(state, ch.fromTeacherId) + ' من ' +
        CONFIG.DAYS[ch.fromDay] + ' الحصة ' + ch.fromPeriod + ' إلى ' +
        CONFIG.DAYS[ch.toDay] + ' الحصة ' + ch.toPeriod;
    }).join('؛ ');
  }
  function cellChangesBetween(state, original, proposed) {
    // Multiset diff (deletion-safe): exact cells cancel out, the rest
    // pair up as moves/changes, leftovers are removals/additions.
    function keyOf(c) {
      return [c.teacherId, c.classId, c.subject, c.day, c.period, c.formal ? 1 : 0].join('|');
    }
    var pool = {};
    arr(original).forEach(function (c, i) {
      var k = keyOf(c);
      (pool[k] = pool[k] || []).push({ cell: c, index: i });
    });
    var added = [];
    arr(proposed).forEach(function (c, i) {
      var k = keyOf(c);
      if (pool[k] && pool[k].length) pool[k].shift();
      else added.push({ cell: c, index: i });
    });
    var removed = [];
    Object.keys(pool).forEach(function (k) {
      pool[k].forEach(function (x) { removed.push(x); });
    });
    var changes = [], involved = [];
    function involve(id) {
      if (id != null && involved.indexOf(String(id)) < 0) involved.push(String(id));
    }
    added.forEach(function (a) {
      var c = a.cell, bestIdx = -1, bestScore = -1;
      removed.forEach(function (r, ri) {
        var o = r.cell, score = 0;
        if (String(o.classId) === String(c.classId)) score += 4;
        if (o.subject === c.subject) score += 4;
        if (String(o.teacherId) === String(c.teacherId)) score += 2;
        if (o.day === c.day && o.period === c.period) score += 1;
        if (score > bestScore) { bestScore = score; bestIdx = ri; }
      });
      var o = bestIdx >= 0 ? removed.splice(bestIdx, 1)[0].cell : null;
      changes.push({ index: a.index, classId: String(c.classId),
        fromClassId: o ? String(o.classId) : String(c.classId),
        fromTeacherId: o ? String(o.teacherId) : String(c.teacherId),
        toTeacherId: String(c.teacherId),
        fromSubject: o ? o.subject : c.subject, toSubject: c.subject,
        fromDay: o ? o.day : c.day, fromPeriod: o ? o.period : c.period,
        toDay: c.day, toPeriod: c.period, added: !o });
      involve(o ? o.teacherId : c.teacherId); involve(c.teacherId);
    });
    removed.forEach(function (r) {
      var o = r.cell;
      changes.push({ index: r.index, classId: String(o.classId),
        fromClassId: String(o.classId),
        fromTeacherId: String(o.teacherId), toTeacherId: String(o.teacherId),
        fromSubject: o.subject, toSubject: o.subject,
        fromDay: o.day, fromPeriod: o.period, toDay: null, toPeriod: null,
        removed: true });
      involve(o.teacherId);
    });
    return { changes: changes, involvedTeacherIds: involved };
  }
  function introducedConflicts(state, original, proposed) {
    var sig = function (x) {
      return x.type + '|' + (x.teacherId || '') + '|' +
        (x.cell ? x.cell.classId + '|' + x.cell.day + '|' + x.cell.period +
          '|' + x.cell.teacherId : '') + '|' + (x.message || '');
    };
    var before = {};
    validateCells(state, arr(original).concat(formalCells(state)))
      .forEach(function (x) { before[sig(x)] = 1; });
    return validateCells(state, arr(proposed).concat(formalCells(state)))
      .filter(function (x) { return !before[sig(x)]; });
  }
  function suggestLessonMoves(state, opts) {
    opts = opts || {};
    var original = clone(cellsOf(state));
    var idx = num(opts.cellIndex, -1);
    var a = original[idx];
    if (!a || a.formal)
      return { ok: false, error: 'حصة غير موجودة لاقتراح نقلها. لم يتغير شيء.' };
    var limit = num(opts.limit) > 0 ? num(opts.limit) : 8;
    var ppd = configOf(state).periodsPerDay;
    var qualityBefore = timetableQuality(state).overall;
    var comfortBefore = {};
    function comfortBeforeOf(id) {
      if (!comfortBefore[id])
        comfortBefore[id] = teacherComfortScore(state, original, id);
      return comfortBefore[id];
    }
    function repeatPenalty(cells, keys) {
      var counts = {};
      cells.forEach(function (c) {
        if (c.formal) return;
        var k = c.classId + '|' + c.subject + '|' + c.day;
        if (keys[k]) counts[k] = (counts[k] || 0) + 1;
      });
      return Object.keys(counts).reduce(function (sum, k) {
        return sum + Math.max(0, counts[k] - 1);
      }, 0);
    }
    var candidates = [], seenSig = {};
    var mandatoryBefore = {};
    constraintViolations(state, original).forEach(function (v) {
      if (v.priority === 'mandatory' ||
          (v.priority === 'fixed' && v.key === 'noRepeatSubjectDay'))
        mandatoryBefore[v.key] = v.count;
    });
    function mandatoryWorsened(proposed) {
      return constraintViolations(state, proposed).some(function (v) {
        return (v.priority === 'mandatory' ||
          (v.priority === 'fixed' && v.key === 'noRepeatSubjectDay')) &&
          v.count > (mandatoryBefore[v.key] || 0);
      });
    }
    function addCandidate(kind, proposed, typePenalty) {
      var diff = cellChangesBetween(state, original, proposed);
      if (!diff.changes.length) return;
      if (sectionAssignmentErrors(state, original, proposed).length) return;
      if (introducedConflicts(state, original, proposed).length) return;
      // Hard filter: a suggestion must never break/worsen a mandatory
      // constraint (e.g. raise consecutive lessons 3 -> 4 when the
      // mandatory limit is 3).
      if (mandatoryWorsened(proposed)) return;
      var sig = diff.changes.map(function (ch) {
        return [ch.index, ch.toTeacherId, ch.toSubject, ch.toDay, ch.toPeriod].join('|');
      }).join(';');
      if (seenSig[sig]) return;
      seenSig[sig] = 1;
      var comfort = diff.involvedTeacherIds.map(function (id) {
        var before = comfortBeforeOf(id);
        var after = teacherComfortScore(state, proposed, id);
        return { teacherId: id, name: teacherName(state, id),
          // An empty timetable is not discomfort: comfort score 0 at
          // load 0 must not bury every change-teacher proposal.
          scoreBefore: before.load ? before.score : 100,
          scoreAfter: after.load ? after.score : 100,
          loadBefore: before.load, loadAfter: after.load,
          maxRunBefore: before.maxRun, maxRunAfter: after.maxRun };
      });
      var keys = {};
      diff.changes.forEach(function (ch) {
        keys[ch.fromClassId + '|' + ch.fromSubject + '|' + ch.fromDay] = 1;
        keys[ch.classId + '|' + ch.toSubject + '|' + ch.toDay] = 1;
      });
      var score = comfort.reduce(function (sum, c) {
        var weight = String(c.teacherId) === String(a.teacherId) ? 1.5 : 1;
        return sum + weight * (c.scoreAfter - c.scoreBefore) -
          2 * Math.abs(c.loadAfter - c.loadBefore);
      }, 0);
      score -= typePenalty + 1.5 * (diff.changes.length - 1);
      score -= 3 * Math.max(0,
        repeatPenalty(proposed, keys) - repeatPenalty(original, keys));
      var main = diff.changes.filter(function (ch) { return ch.index === idx; })[0] ||
        diff.changes[0];
      if (main.toDay !== a.day) score += 0.5;
      candidates.push({ kind: kind, cells: proposed,
        changes: diff.changes, involvedTeacherIds: diff.involvedTeacherIds,
        comfort: comfort, score: Math.round(score * 10) / 10,
        description: lessonMoveDescription(state, diff.changes),
        toDay: main.toDay, toPeriod: main.toPeriod });
    }
    function proposedWith(mutator) {
      var proposed = clone(original);
      mutator(proposed);
      return proposed;
    }
    // 1) Move to an empty slot, same teacher and section.
    ppd.forEach(function (count, day) {
      for (var period = 1; period <= num(count); period++) {
        if (day === a.day && period === a.period) continue;
        addCandidate('move', proposedWith(function (p) {
          p[idx].day = day; p[idx].period = period;
        }), 0);
      }
    });
    // 2) Swap times with any other lesson: another subject for the
    //    same section first in ranking, then the teacher's own other
    //    lessons, then any other lesson.
    original.forEach(function (b, j) {
      if (j === idx || b.formal) return;
      if (b.day === a.day && b.period === a.period) return;
      var kind = String(b.classId) === String(a.classId) &&
          b.subject !== a.subject ? 'swap-subject'
        : String(b.teacherId) === String(a.teacherId) ? 'swap-own'
        : 'swap';
      addCandidate(kind, proposedWith(function (p) {
        var d = p[idx].day, per = p[idx].period;
        p[idx].day = p[j].day; p[idx].period = p[j].period;
        p[j].day = d; p[j].period = per;
      }), kind === 'swap' ? 3 : 1);
    });
    // 3) Another teacher: same slot, a new slot, or as another subject.
    var sectionBusy = {};
    original.forEach(function (c) {
      if (!c.formal && String(c.classId) === String(a.classId))
        sectionBusy[c.day + ':' + c.period] = 1;
    });
    teachersOf(state).forEach(function (t) {
      if (String(t.id) === String(a.teacherId) || isGroupTeacher(t)) return;
      if (!teacherOwnsClass(state, t.id, a.classId)) return;
      var subjects = canonicalSubjects(arr(t.subjects).concat(t.dept || []));
      var sameSubject = subjects.indexOf(canonicalSubject(a.subject)) >= 0;
      // Hard filter: the lesson itself only goes to a teacher of its
      // subject. Giving it to another subject's teacher exists solely
      // as the labelled convert-subject option below.
      if (sameSubject) {
        addCandidate('change-teacher', proposedWith(function (p) {
          p[idx].teacherId = t.id;
        }), 4);
        ppd.forEach(function (count, day) {
          for (var period = 1; period <= num(count); period++) {
            if (sectionBusy[day + ':' + period]) continue;
            addCandidate('change-teacher-move', proposedWith(function (p) {
              p[idx].teacherId = t.id; p[idx].day = day; p[idx].period = period;
            }), 5);
          }
        });
      }
      var primary = subjects[0];
      if (primary && primary !== canonicalSubject(a.subject))
        addCandidate('convert-subject', proposedWith(function (p) {
          p[idx].teacherId = t.id; p[idx].subject = primary;
        }), 25);
    });
    // 4) Three-lesson rotation inside the section: two or more other
    //    teachers change with him, often the only way out of a full
    //    timetable without breaking anything.
    var sameSection = original.map(function (c, j) { return j; })
      .filter(function (j) {
        return j !== idx && !original[j].formal &&
          String(original[j].classId) === String(a.classId);
      });
    sameSection.forEach(function (j) {
      sameSection.forEach(function (k) {
        if (k === j) return;
        addCandidate('cycle', proposedWith(function (p) {
          var ad = p[idx].day, ap = p[idx].period;
          p[idx].day = p[j].day; p[idx].period = p[j].period;
          p[j].day = p[k].day; p[j].period = p[k].period;
          p[k].day = ad; p[k].period = ap;
        }), 6);
      });
    });
    if (!candidates.length)
      return { ok: false, error: 'لا اقتراح نقل سليم لهذه الحصة دون كسر الشعب ' +
        'اليدوية الملزمة أو إحداث تعارض. لم يتغير شيء.' };
    candidates.sort(function (x, y) {
      return y.score - x.score || x.changes.length - y.changes.length ||
        x.toDay - y.toDay || x.toPeriod - y.toPeriod ||
        x.description.localeCompare(y.description);
    });
    // Diverse shortlist, still presented in ranked order: best of
    // each kind first, then fill by rank with a cap per kind.
    var selected = [], perKind = {};
    function take(c) {
      if (selected.indexOf(c) >= 0 || selected.length >= limit) return;
      selected.push(c); perKind[c.kind] = (perKind[c.kind] || 0) + 1;
    }
    ['move', 'swap-subject', 'swap-own', 'change-teacher',
     'change-teacher-move', 'cycle'].forEach(function (kind) {
      var best = candidates.filter(function (c) { return c.kind === kind; })[0];
      if (best) take(best);
    });
    candidates.forEach(function (c) {
      if ((perKind[c.kind] || 0) < 3) take(c);
    });
    candidates.forEach(take);
    selected.sort(function (x, y) {
      return y.score - x.score || x.changes.length - y.changes.length ||
        x.toDay - y.toDay || x.toPeriod - y.toPeriod;
    });
    selected.forEach(function (c, i) {
      c.rank = i + 1;
      var qState = clone(state);
      qState.timetable = clone(state.timetable || {});
      qState.timetable.cells = c.cells;
      c.qualityBefore = qualityBefore;
      c.qualityAfter = timetableQuality(qState).overall;
    });
    return { ok: true, cellIndex: idx,
      lesson: { classId: String(a.classId), subject: a.subject,
        teacherId: String(a.teacherId),
        teacherName: teacherName(state, a.teacherId),
        day: a.day, period: a.period },
      qualityBefore: qualityBefore, options: selected };
  }

  /*
   * validateLessonMoveProposal(state, proposedCells) -> {ok, errors[]}
   * Re-checked at approval time (not only when suggestions were built):
   * manual sections, new conflicts, mandatory constraints not worsened,
   * and no lesson handed to a teacher who does not teach its subject
   * (a labelled subject conversion changes the subject itself).
   */
  function validateLessonMoveProposal(state, proposedCells) {
    var original = clone(cellsOf(state)), proposed = clone(arr(proposedCells));
    var errors = sectionAssignmentErrors(state, original, proposed).slice();
    introducedConflicts(state, original, proposed).forEach(function (c) {
      errors.push(c.message || 'تعارض جديد');
    });
    // Mandatory AND fixed programming rules (bundle C14): a drag
    // creating a same-day repeat/triple used to pass ok:true.
    // The prog:* lines name the specific fixed rule, so the
    // aggregate fixed dayBalance/noRepeat entries are not
    // repeated beside them.
    var increases = violationIncreases(state, original, proposed)
      .filter(function (inc) {
        return inc.priority === 'mandatory' ||
          (inc.priority === 'fixed' &&
            inc.key !== 'dayBalance' &&
            inc.key !== 'noRepeatSubjectDay');
      });
    increases.forEach(function (inc) {
      errors.push('يكسر ' + violationIncreaseText(inc));
    });
    subjectAssignmentErrors(state, original, proposed).forEach(
      function (msg) { errors.push(msg); });
    return { ok: !errors.length, errors: errors,
      hardErrors: errors.slice(), violationIncreases: increases };
  }

  /*
   * proposeDragMove(state, {cellIndex, toDay, toPeriod, toTeacherId})
   * — Mahmoud 2026-12-23: dragging a lesson in «العرض والتعديل» no
   * longer applies blindly and clicking a lesson does nothing. The
   * drop intent is honoured (empty slot: the lesson lands there,
   * with the target teacher; occupied by the same teacher: times
   * swap; occupied by another teacher: teachers swap), then the
   * program searches compensating swaps with other teachers so the
   * timetable comes back مضبوطاً: no new hard conflict, no mandatory
   * constraint worsened, manual sections binding (a section never
   * goes to a teacher who does not teach it), no lesson to a
   * teacher who does not teach its subject. Returns ranked
   * proposals (best first, for موافق / اقتراح آخر / السابق) plus the
   * manual as-is result («تعديل يدوي») with its hard errors, which
   * the UI only allows when hardErrors is empty. Pure proposal:
   * nothing changes until Mahmoud approves.
   */
  function proposeDragMove(state, drag) {
    drag = drag || {};
    var original = clone(cellsOf(state));
    var idx = num(drag.cellIndex, -1);
    var a = original[idx];
    if (!a || a.formal)
      return { ok: false, error: 'حصة غير موجودة لنقلها. لم يتغير شيء.',
        manual: null, proposals: [] };
    var toDay = num(drag.toDay, -1), toPeriod = num(drag.toPeriod, 0);
    var toTeacherId = drag.toTeacherId != null
      ? String(drag.toTeacherId) : String(a.teacherId);
    var ppd = configOf(state).periodsPerDay;
    if (toDay < 0 || toDay > 4 || toPeriod < 1 || toPeriod > num(ppd[toDay]))
      return { ok: false, error: 'مكان الإفلات خارج الجدول. لم يتغير شيء.',
        manual: null, proposals: [] };
    var targetTeacher = teacherById(state, toTeacherId);
    if (!targetTeacher || isGroupTeacher(targetTeacher))
      return { ok: false, error: 'معلم الهدف غير معروف. لم يتغير شيء.',
        manual: null, proposals: [] };
    var occupant = -1;
    original.forEach(function (c, i) {
      if (occupant < 0 && i !== idx && !c.formal &&
          String(c.teacherId) === toTeacherId &&
          c.day === toDay && c.period === toPeriod) occupant = i;
    });
    if (occupant < 0 && String(a.teacherId) === toTeacherId &&
        a.day === toDay && a.period === toPeriod)
      return { ok: false, error: 'الحصة في مكانها أصلاً. لم يتغير شيء.',
        manual: null, proposals: [] };
    // The drop intent, exactly as Mahmoud dragged it.
    function intentCells() {
      var cells = original.slice();
      cells[idx] = Object.assign({}, a);
      if (occupant >= 0) {
        cells[occupant] = Object.assign({}, original[occupant]);
        if (String(a.teacherId) === toTeacherId) {
          cells[idx].day = toDay; cells[idx].period = toPeriod;
          cells[occupant].day = a.day; cells[occupant].period = a.period;
        } else {
          cells[idx].teacherId = toTeacherId;
          cells[occupant].teacherId = a.teacherId;
        }
      } else {
        cells[idx].day = toDay; cells[idx].period = toPeriod;
        cells[idx].teacherId = toTeacherId;
      }
      return cells;
    }
    var conflictSig = function (x) {
      return x.type + '|' + (x.teacherId || '') + '|' +
        (x.cell ? x.cell.classId + '|' + x.cell.day + '|' + x.cell.period +
          '|' + x.cell.teacherId : '') + '|' + (x.message || '');
    };
    var formal = formalCells(state);
    var beforeSigs = {};
    validateCells(state, original.concat(formal))
      .forEach(function (x) { beforeSigs[conflictSig(x)] = 1; });
    var mandatoryBefore = {}, optionalBefore = 0;
    constraintViolations(state, original, { details: false })
      .forEach(function (v) {
        if (v.priority === 'mandatory' ||
            (v.priority === 'fixed' && v.key === 'noRepeatSubjectDay'))
          mandatoryBefore[v.key] = v.count;
        else if (v.priority === 'optional') optionalBefore += v.count;
      });
    function mandatoryExcess(cells) {
      var excess = 0;
      constraintViolations(state, cells, { details: false })
        .forEach(function (v) {
          if (v.priority === 'mandatory' ||
              (v.priority === 'fixed' && v.key === 'noRepeatSubjectDay'))
            excess += Math.max(0, v.count - (mandatoryBefore[v.key] || 0));
        });
      return excess;
    }
    function optionalDelta(cells) {
      var total = 0;
      constraintViolations(state, cells, { details: false })
        .forEach(function (v) {
          if (v.priority === 'optional') total += v.count;
        });
      return total - optionalBefore;
    }
    // Fast node evaluation for the beam search: one scan mirroring
    // validateCells + manual-section + subject checks, with cached
    // teacher/free lookups. Full mandatory checking (constraint-
    // Violations) runs only on conflict-free nodes; other nodes get
    // a cheap repeat/run penalty to guide the beam.
    var teacherMap = {}, maxByTeacher = {}, ownsSet = {}, subjectSet = {};
    teachersOf(state).forEach(function (t) {
      teacherMap[String(t.id)] = t;
      maxByTeacher[String(t.id)] = effectiveMax(state, t);
      arr(t.classes).forEach(function (c) {
        ownsSet[String(t.id) + '|' + String(c)] = 1;
      });
      canonicalSubjects(t.subjects).forEach(function (x) {
        subjectSet[String(t.id) + '|' + x] = 1;
      });
    });
    var classSet = {};
    arr(state && state.classes).forEach(function (c) {
      classSet[String(c)] = 1;
    });
    var hasClasses = Object.keys(classSet).length > 0;
    var canonCache = {};
    function canonSubject(x) {
      if (canonCache[x] == null) canonCache[x] = canonicalSubject(x);
      return canonCache[x];
    }
    var origPairCount = {}, origPairSubjectCount = {};
    original.forEach(function (c) {
      if (c.formal) return;
      var pk = c.teacherId + '|' + c.classId;
      origPairCount[pk] = (origPairCount[pk] || 0) + 1;
      var sk = pk + '|' + canonSubject(c.subject);
      origPairSubjectCount[sk] = (origPairSubjectCount[sk] || 0) + 1;
    });
    var freeCache = {};
    function freeBlocked(c) {
      var k = c.teacherId + '|' + c.subject + '|' + c.day + '|' + c.period;
      if (freeCache[k] == null) {
        var t = teacherMap[String(c.teacherId)];
        freeCache[k] = t ? isFreeBlocked(state, t, c.subject, c.day, c.period)
          : false;
      }
      return freeCache[k];
    }
    var consByKey = {};
    constraintsOf(state).forEach(function (c) { consByKey[c.key] = c; });
    function evaluate(cells) {
      var conflicts = [], sectionErr = [], subjErr = [];
      var byTeacherSlot = {}, byClassSlot = {}, loadCount = {};
      var pairCount = {}, pairSubjectCount = {}, csd = {}, csTotal = {},
        tp = {};
      var all = cells.concat(formal);
      all.forEach(function (c, i) {
        if (c.formal) return;
        var teacher = teacherMap[String(c.teacherId)];
        if (!teacher) conflicts.push({ type: 'unknown-teacher', index: i,
          cell: c, message: 'معلم غير معروف: ' + c.teacherId });
        if (hasClasses && !classSet[String(c.classId)])
          conflicts.push({ type: 'unknown-class', index: i, cell: c,
            message: 'شعبة غير معروفة: ' + c.classId });
        if (c.day < 0 || c.day > 4 || c.period < 1 ||
            c.period > (ppd[c.day] || 0))
          conflicts.push({ type: 'invalid-slot', index: i, cell: c,
            message: 'توقيت خارج الجدول: يوم ' + c.day + ' حصة ' + c.period });
        if (teacher && freeBlocked(c))
          conflicts.push({ type: 'free-condition', index: i, cell: c,
            message: 'يخالف شرط تفريغ: ' + teacher.name + ' يوم ' +
              CONFIG.DAYS[c.day] + ' حصة ' + c.period });
        var tk = c.teacherId + '|' + c.day + '|' + c.period;
        if (byTeacherSlot[tk] != null)
          conflicts.push({ type: 'teacher-double', index: i,
            otherIndex: byTeacherSlot[tk], cell: c,
            message: 'المعلم مسند في حصتين في التوقيت نفسه: ' +
              teacherName(state, c.teacherId) });
        else byTeacherSlot[tk] = i;
        var ck = c.classId + '|' + c.day + '|' + c.period;
        if (byClassSlot[ck] != null)
          conflicts.push({ type: 'class-double', index: i,
            otherIndex: byClassSlot[ck], cell: c,
            message: 'الشعبة ' + classLabel(c.classId) +
              ' لديها حصتان في التوقيت نفسه' });
        else byClassSlot[ck] = i;
        loadCount[c.teacherId] = (loadCount[c.teacherId] || 0) + 1;
        if (i < cells.length) {
          var pk = c.teacherId + '|' + c.classId;
          pairCount[pk] = (pairCount[pk] || 0) + 1;
          var sk2 = pk + '|' + canonSubject(c.subject);
          pairSubjectCount[sk2] = (pairSubjectCount[sk2] || 0) + 1;
          var dk = c.classId + '|' + c.subject + '|' + c.day;
          (csd[dk] = csd[dk] || []).push(c.period);
          var wk = c.classId + '|' + c.subject;
          csTotal[wk] = (csTotal[wk] || 0) + 1;
          var rk = c.teacherId + '|' + c.day;
          (tp[rk] = tp[rk] || []).push(c.period);
        }
      });
      Object.keys(loadCount).forEach(function (tid) {
        var t = teacherMap[String(tid)];
        if (t && loadCount[tid] > maxByTeacher[String(tid)])
          conflicts.push({ type: 'max-load', teacherId: tid,
            message: 'تجاوز ' + t.name + ' الحد الأقصى للنصاب (' +
              loadCount[tid] + '/' + maxByTeacher[String(tid)] + ')' });
      });
      conflicts = conflicts.filter(function (x) {
        return !beforeSigs[conflictSig(x)];
      });
      var seenSection = {};
      cells.forEach(function (c) {
        if (c.formal) return;
        var pk = c.teacherId + '|' + c.classId;
        if (pairCount[pk] <= (origPairCount[pk] || 0)) return;
        if (ownsSet[String(c.teacherId) + '|' + String(c.classId)]) return;
        var msg = 'لا تُعطى شعبة ' + classLabel(c.classId) + ' لـ' +
          teacherName(state, c.teacherId) +
          ' لأنها ليست من شعبه اليدوية الملزمة؛ لم يتغير شيء.';
        if (!seenSection[msg]) { seenSection[msg] = 1; sectionErr.push(msg); }
      });
      var seenSubj = {};
      cells.forEach(function (c) {
        if (c.formal) return;
        var sk3 = c.teacherId + '|' + c.classId + '|' +
          canonSubject(c.subject);
        if (pairSubjectCount[sk3] <= (origPairSubjectCount[sk3] || 0))
          return;
        pairSubjectCount[sk3]--;
        var t = teacherMap[String(c.teacherId)];
        if (t && !subjectSet[String(c.teacherId) + '|' +
            canonSubject(c.subject)]) {
          var msg = 'لا تُسند حصة ' + c.subject + ' شعبة ' +
            classLabel(c.classId) + ' إلى ' + t.name +
            ' لأنها ليست من مواده';
          if (!seenSubj[msg]) { seenSubj[msg] = 1; subjErr.push(msg); }
        }
      });
      // Cheap mandatory guidance: repeat-subject-day + long runs.
      var penalty = 0;
      var noRepeat = consByKey.noRepeatSubjectDay;
      if (noRepeat && noRepeat.enabled) {
        var dblDrag = consByKey.doubleLesson;
        var exemptDrag = doubleExemptDays(csd, function (cid, subj, tk) {
          return csTotal[tk] || 0;
        }, dblDrag && dblDrag.enabled ? arr(dblDrag.subjects) : []);
        Object.keys(csd).forEach(function (k) {
          var ps = csd[k].slice().sort(function (x, y) { return x - y; });
          var parts = k.split('|');
          var tk = parts.slice(0, -1).join('|');
          var weekly = csTotal[tk] || 0;
          penalty += repeatExcess(ps, weekly,
            exemptDrag[tk] === Number(parts[parts.length - 1]));
        });
        penalty = Math.max(0,
          penalty - (mandatoryBefore.noRepeatSubjectDay || 0));
      }
      var mc = consByKey.maxConsecutive;
      var mcMandLimit2 = mc && mc.enabled ? mandatoryRunLimit(mc) : null;
      if (mcMandLimit2 != null) {
        var runExcess = 0;
        Object.keys(tp).forEach(function (k) {
          var ps = tp[k].slice().sort(function (x, y) { return x - y; });
          var run = 1;
          for (var i = 1; i <= ps.length; i++) {
            if (i < ps.length && ps[i] === ps[i - 1] + 1) { run++; continue; }
            if (run > mcMandLimit2) runExcess += run - mcMandLimit2;
            run = 1;
          }
        });
        penalty += Math.max(0,
          runExcess - (mandatoryBefore.maxConsecutive || 0));
      }
      // Cheap penalty already proves a mandatory worsening for the
      // repeat/run keys; full checking only when it is zero.
      var mand = (!conflicts.length && !sectionErr.length)
        ? (penalty > 0 ? penalty : mandatoryExcess(cells)) : null;
      var sigParts = [];
      cells.forEach(function (c, i) {
        var o = original[i];
        if (!o || String(c.teacherId) !== String(o.teacherId) ||
            c.day !== o.day || c.period !== o.period)
          sigParts.push(i + ':' + c.teacherId + ',' + c.day + ',' + c.period);
      });
      return { conflicts: conflicts, sectionErrors: sectionErr,
        subjectErrors: subjErr, mandatoryExcess: mand, penalty: penalty,
        sig: sigParts.join(';'),
        clean: !conflicts.length && !sectionErr.length && mand === 0 };
    }
    function describe(cells) {
      var diff = cellChangesBetween(state, original, cells);
      var involved = diff.involvedTeacherIds.slice();
      // Context teachers at the origin/target slots of the section
      // are affected too, so the preview shows at least two strips.
      [a, { day: toDay, period: toPeriod }].forEach(function (slot) {
        original.forEach(function (c) {
          if (!c.formal && String(c.classId) === String(a.classId) &&
              c.day === slot.day && c.period === slot.period &&
              involved.indexOf(String(c.teacherId)) < 0)
            involved.push(String(c.teacherId));
        });
      });
      [String(a.teacherId), toTeacherId].forEach(function (id) {
        if (involved.indexOf(id) < 0) involved.push(id);
      });
      return { changes: diff.changes, involvedTeacherIds: involved,
        description: lessonMoveDescription(state, diff.changes) };
    }
    var intent = intentCells();
    var intentEval = evaluate(intent);
    var manualInfo = describe(intent);
    var manual = { cells: clone(intent),
      changes: manualInfo.changes,
      involvedTeacherIds: manualInfo.involvedTeacherIds,
      description: manualInfo.description,
      // Hard = manual-section breach, a NEW subject assignment to a
      // teacher who does not teach it, or a new hard conflict. An
      // existing سد شاغر lesson may still move in time (pairing count
      // unchanged, no subject error).
      hardErrors: intentEval.sectionErrors
        .concat(intentEval.subjectErrors)
        .concat(intentEval.conflicts.map(function (c) { return c.message; }))
        .concat(violationIncreases(state, original, intent)
          .filter(function (inc) {
            return inc.priority === 'mandatory' ||
              (inc.priority === 'fixed' &&
                inc.key !== 'dayBalance' &&
                inc.key !== 'noRepeatSubjectDay');
          }).map(function (inc) {
            return 'يكسر ' + violationIncreaseText(inc);
          })) };
    // Compensating-swap search (beam, depth <= 2): neighbours swap
    // times / teachers with a conflicted lesson, or move it to a
    // slot empty for both its teacher and its section. The dragged
    // and occupant lessons are never touched again: intent stands.
    var protectedIdx = {}; protectedIdx[idx] = 1;
    if (occupant >= 0) protectedIdx[occupant] = 1;
    function focusIndexes(node) {
      var focus = {};
      node.eval.conflicts.forEach(function (c) {
        if (c.index != null && !protectedIdx[c.index] &&
            node.cells[c.index] && !node.cells[c.index].formal)
          focus[c.index] = 1;
        if (c.otherIndex != null && !protectedIdx[c.otherIndex] &&
            node.cells[c.otherIndex] && !node.cells[c.otherIndex].formal)
          focus[c.otherIndex] = 1;
        if (c.type === 'max-load' && c.teacherId != null)
          node.cells.forEach(function (cell, i) {
            if (!cell.formal && !protectedIdx[i] &&
                String(cell.teacherId) === String(c.teacherId))
              focus[i] = 1;
          });
      });
      if (!Object.keys(focus).length && node.eval.mandatoryExcess > 0) {
        // No hard conflict but a mandatory constraint worsened:
        // focus the named teachers'/sections' lessons.
        constraintViolations(state, node.cells).forEach(function (v) {
          if (!((v.priority === 'mandatory' ||
              (v.priority === 'fixed' &&
               v.key === 'noRepeatSubjectDay')) &&
              v.count > (mandatoryBefore[v.key] || 0))) return;
          (v.details || []).forEach(function (d) {
            node.cells.forEach(function (cell, i) {
              if (cell.formal || protectedIdx[i]) return;
              if (d.teacherId != null &&
                  String(cell.teacherId) === String(d.teacherId) &&
                  (d.day == null || cell.day === d.day)) focus[i] = 1;
              if (d.classId != null &&
                  String(cell.classId) === String(d.classId) &&
                  (d.day == null || cell.day === d.day)) focus[i] = 1;
            });
          });
        });
      }
      return Object.keys(focus).map(Number).slice(0, 10);
    }
    // Stable partner indexes (class/subject never change in ops).
    var byClassIdx = {}, bySubjectIdx = {};
    original.forEach(function (c, i) {
      if (c.formal) return;
      (byClassIdx[String(c.classId)] = byClassIdx[String(c.classId)] || [])
        .push(i);
      var sk = canonSubject(c.subject);
      (bySubjectIdx[sk] = bySubjectIdx[sk] || []).push(i);
    });
    function neighbours(node) {
      var cells = node.cells, out = [], seen = {};
      var teacherBusy = {}, classBusy = {}, byTeacherIdx = {};
      cells.forEach(function (c, i) {
        if (c.formal) return;
        teacherBusy[c.teacherId + '|' + c.day + '|' + c.period] = 1;
        classBusy[c.classId + '|' + c.day + '|' + c.period] = 1;
        (byTeacherIdx[String(c.teacherId)] =
          byTeacherIdx[String(c.teacherId)] || []).push(i);
      });
      function push(opKey, next) {
        if (seen[opKey]) return;
        seen[opKey] = 1;
        out.push(next);
      }
      focusIndexes(node).forEach(function (i) {
        var f = cells[i];
        var partners = {};
        (byClassIdx[String(f.classId)] || []).forEach(function (j) {
          partners[j] = 1;
        });
        (byTeacherIdx[String(f.teacherId)] || []).forEach(function (j) {
          partners[j] = 1;
        });
        Object.keys(partners).forEach(function (jKey) {
          var j = Number(jKey), g = cells[j];
          if (j === i || g.formal || protectedIdx[j]) return;
          if (g.day === f.day && g.period === f.period) return;
          var swapped = cells.slice();
          swapped[i] = Object.assign({}, f, { day: g.day, period: g.period });
          swapped[j] = Object.assign({}, g, { day: f.day, period: f.period });
          push('t' + Math.min(i, j) + '-' + Math.max(i, j), swapped);
        });
        // Teacher swap: same subject, each owns the other's section
        // (manual sections binding).
        (bySubjectIdx[canonSubject(f.subject)] || []).forEach(function (j) {
          var g = cells[j];
          if (j === i || g.formal || protectedIdx[j]) return;
          if (String(g.teacherId) === String(f.teacherId)) return;
          if (!ownsSet[String(g.teacherId) + '|' + String(f.classId)]) return;
          if (!ownsSet[String(f.teacherId) + '|' + String(g.classId)]) return;
          var exchanged = cells.slice();
          exchanged[i] = Object.assign({}, f, { teacherId: g.teacherId });
          exchanged[j] = Object.assign({}, g, { teacherId: f.teacherId });
          push('w' + Math.min(i, j) + '-' + Math.max(i, j), exchanged);
        });
        // Move the conflicted lesson to a slot empty for both its
        // teacher and its section.
        ppd.forEach(function (count, day) {
          for (var period = 1; period <= num(count); period++) {
            if (day === f.day && period === f.period) continue;
            if (teacherBusy[f.teacherId + '|' + day + '|' + period]) continue;
            if (classBusy[f.classId + '|' + day + '|' + period]) continue;
            var moved = cells.slice();
            moved[i] = Object.assign({}, f, { day: day, period: period });
            push('m' + i + '-' + day + '-' + period, moved);
          }
        });
      });
      return out;
    }
    function nodeRank(node) {
      return node.eval.conflicts.length * 100 +
        node.eval.sectionErrors.length * 100 +
        node.eval.subjectErrors.length * 100 +
        (node.eval.mandatoryExcess || 0) * 10 +
        (node.eval.penalty || 0) * 10 + node.ops;
    }
    var cleanBySig = {}, cleanNodes = [];
    function collect(node) {
      if (!node.eval.clean || node.eval.subjectErrors.length) return;
      if (cleanNodes.length >= 16) return;
      var sig = node.eval.sig;
      if (cleanBySig[sig]) return;
      cleanBySig[sig] = 1;
      cleanNodes.push(node);
    }
    var startNode = { cells: intent, ops: 0, eval: intentEval };
    collect(startNode);
    // If the intent itself gives a section to a teacher who does not
    // teach it, or a subject to a teacher who does not teach it, no
    // compensating swap can honour the drop: proposals stay empty
    // (manual as-is is judged by hardErrors alone).
    var intentImpossible = intentEval.sectionErrors.length > 0 ||
      intentEval.subjectErrors.length > 0;
    var frontier = [startNode];
    var evaluatedChildren = 0;
    for (var depth = 0; depth < 3 && !intentImpossible; depth++) {
      // Expand while nothing clean yet, or to offer alternatives.
      if (cleanNodes.length >= 3) break;
      if (cleanNodes.length >= 2 && depth >= 1) break;
      var expand = frontier.slice()
        .sort(function (x, y) { return nodeRank(x) - nodeRank(y); })
        .slice(0, depth === 0 ? 1 : depth === 1 ? 6 : 4);
      var nextFrontier = [], seenNode = {};
      expand.forEach(function (node) {
        if (evaluatedChildren >= 1000) return;
        neighbours(node).forEach(function (cells) {
          // Bounded search: a drop must never freeze the page.
          if (evaluatedChildren >= 1000) return;
          evaluatedChildren++;
          var ev = evaluate(cells);
          var child = { cells: cells, ops: node.ops + 1, eval: ev };
          collect(child);
          if (!ev.clean && !seenNode[ev.sig]) {
            seenNode[ev.sig] = 1; nextFrontier.push(child);
          }
        });
      });
      frontier = nextFrontier
        .sort(function (x, y) { return nodeRank(x) - nodeRank(y); })
        .slice(0, 16);
      if (!frontier.length && cleanNodes.length) break;
      if (!frontier.length) break;
    }
    var qualityBefore = timetableQuality(state).overall;
    var scoresBefore = {};
    teacherQualitySummary(state, original).forEach(function (r) {
      scoresBefore[String(r.teacherId)] = r;
    });
    var proposals = cleanNodes.map(function (node) {
      var info = describe(node.cells);
      var comfort = info.involvedTeacherIds.map(function (id) {
        var before = teacherComfortScore(state, original, id);
        var after = teacherComfortScore(state, node.cells, id);
        return { teacherId: id, name: teacherName(state, id),
          scoreBefore: before.load ? before.score : 100,
          scoreAfter: after.load ? after.score : 100,
          loadBefore: before.load, loadAfter: after.load,
          maxLoad: after.maxLoad,
          maxRunBefore: before.maxRun, maxRunAfter: after.maxRun };
      });
      var harm = comfort.reduce(function (sum, c) {
        return sum + (c.scoreBefore - c.scoreAfter) +
          2 * Math.abs(c.loadAfter - c.loadBefore);
      }, 0) + 3 * Math.max(0, optionalDelta(node.cells)) +
        1.5 * (info.changes.length - 1);
      var qState = clone(state);
      qState.timetable = clone(state.timetable || {});
      qState.timetable.cells = node.cells;
      var scoresAfter = {};
      teacherQualitySummary(state, node.cells).forEach(function (r) {
        scoresAfter[String(r.teacherId)] = r;
      });
      return { cells: clone(node.cells), ops: node.ops,
        changes: info.changes,
        involvedTeacherIds: info.involvedTeacherIds,
        description: info.description, comfort: comfort,
        teacherScores: info.involvedTeacherIds.map(function (id) {
          var b = scoresBefore[String(id)] || {};
          var af = scoresAfter[String(id)] || {};
          return { teacherId: String(id),
            scoreBefore: b.score != null ? b.score : null,
            scoreAfter: af.score != null ? af.score : null,
            loadBefore: b.load != null ? b.load : null,
            loadAfter: af.load != null ? af.load : null,
            maxLoad: af.maxLoad != null ? af.maxLoad : b.maxLoad };
        }),
        qualityBefore: qualityBefore,
        qualityAfter: timetableQuality(qState).overall,
        harm: Math.round(harm * 10) / 10 };
    }).filter(function (p) {
      // Final gate at proposal time, same as approval time.
      return validateLessonMoveProposal(state, p.cells).ok;
    }).sort(function (x, y) {
      return x.harm - y.harm || y.qualityAfter - x.qualityAfter ||
        x.changes.length - y.changes.length;
    }).slice(0, 8);
    proposals.forEach(function (p, i) { p.rank = i + 1; });
    return { ok: true, cellIndex: idx,
      lesson: { classId: String(a.classId), subject: a.subject,
        teacherId: String(a.teacherId),
        teacherName: teacherName(state, a.teacherId),
        day: a.day, period: a.period },
      target: { day: toDay, period: toPeriod, teacherId: toTeacherId,
        teacherName: targetTeacher.name, occupantIndex: occupant },
      manual: manual, proposals: proposals,
      error: proposals.length ? null
        : 'لا اقتراح تبديل سليم يجعل الجدول مضبوطاً بعد هذا السحب دون كسر ' +
          'الشعب اليدوية الملزمة أو إحداث تعارض. ' +
          (manual.hardErrors.length
            ? 'والتعديل اليدوي كما هو يخلق: ' + manual.hardErrors.join('؛ ')
            : 'يمكنك تنفيذ التعديل اليدوي كما هو.') };
  }

  /*
   * autoFixConflicts(state) — Mahmoud 2026-12-22: after a hand edit
   * leaves wrong conflicts, «تعديل تلقائي» repairs them again by
   * itself, least harm first and respecting the binding manual
   * sections. Greedy: at each step, among every move / time swap /
   * teacher change touching a conflicted lesson that strictly
   * reduces the conflict count, apply the least harmful (comfort of
   * the involved teachers, fewer changed lessons). Pure proposal
   * with a clear change list for approval or rejection; nothing
   * changes before Mahmoud approves. If it cannot clear every
   * conflict it says so and lists what remains.
   */
  function autoFixConflicts(state) {
    var original = clone(cellsOf(state));
    var conflictsBefore = timetableConflicts(state, original);
    if (!conflictsBefore.length)
      return { ok: false, error: 'لا تعارضات خاطئة لإصلاحها تلقائياً. لم يتغير شيء.' };
    var ppd = configOf(state).periodsPerDay;
    var cells = clone(original);
    var steps = [];
    function conflictCells(list, conflicts) {
      var focus = {};
      conflicts.forEach(function (c) {
        if (c.index != null && list[c.index] && !list[c.index].formal)
          focus[c.index] = 1;
        if (c.otherIndex != null && list[c.otherIndex] &&
            !list[c.otherIndex].formal) focus[c.otherIndex] = 1;
        if (c.teacherId != null)
          list.forEach(function (cell, i) {
            if (!cell.formal && String(cell.teacherId) === String(c.teacherId))
              focus[i] = 1;
          });
        if (c.type === 'shared-room')
          list.forEach(function (cell, i) {
            if (!cell.formal && cell.day === c.day && cell.period === c.period)
              focus[i] = 1;
          });
      });
      return Object.keys(focus).map(Number);
    }
    for (var iter = 0; iter < 16; iter++) {
      var conflicts = timetableConflicts(state, cells);
      if (!conflicts.length) break;
      var focus = conflictCells(cells, conflicts);
      var best = null;
      function consider(proposed, extraPenalty) {
        if (sectionAssignmentErrors(state, cells, proposed).length) return;
        var mandBefore = {};
        constraintViolations(state, cells).forEach(function (v) {
          if (v.priority === 'mandatory') mandBefore[v.key] = v.count;
        });
        if (constraintViolations(state, proposed).some(function (v) {
          return v.priority === 'mandatory' && v.count > (mandBefore[v.key] || 0);
        })) return;
        var remaining = timetableConflicts(state, proposed).length;
        if (remaining >= conflicts.length) return;
        var diff = cellChangesBetween(state, cells, proposed);
        if (!diff.changes.length) return;
        var score = -(extraPenalty || 0) + diff.involvedTeacherIds.reduce(function (sum, id) {
          var b = teacherComfortScore(state, cells, id);
          var a2 = teacherComfortScore(state, proposed, id);
          return sum + (a2.load ? a2.score : 100) - (b.load ? b.score : 100);
        }, 0) - 1.5 * diff.changes.length;
        if (!best || remaining < best.remaining ||
            (remaining === best.remaining && score > best.score))
          best = { cells: proposed, remaining: remaining, score: score,
            changes: diff.changes };
      }
      focus.forEach(function (i) {
        var a = cells[i];
        ppd.forEach(function (count, day) {
          for (var period = 1; period <= num(count); period++) {
            if (day === a.day && period === a.period) continue;
            var moved = clone(cells);
            moved[i].day = day; moved[i].period = period;
            consider(moved);
          }
        });
        cells.forEach(function (b, j) {
          if (j === i || b.formal) return;
          if (b.day === a.day && b.period === a.period) return;
          var swapped = clone(cells);
          var d = swapped[i].day, per = swapped[i].period;
          swapped[i].day = swapped[j].day; swapped[i].period = swapped[j].period;
          swapped[j].day = d; swapped[j].period = per;
          consider(swapped);
        });
        teachersOf(state).forEach(function (t) {
          if (String(t.id) === String(a.teacherId) || isGroupTeacher(t)) return;
          if (!teacherOwnsClass(state, t.id, a.classId)) return;
          if (!teacherHasSubject(t, a.subject)) return;
          var changed = clone(cells);
          changed[i].teacherId = t.id;
          consider(changed);
        });
        // A section over its weekly total (37/36, two lessons in one
        // slot) can never be fixed by moving/swapping in time — the
        // extra lesson itself must go, or move to a section that is
        // short and is one of the teacher's manual sections.
        var totalsNow = sectionTotals(state, cells);
        var myTotal = totalsNow.filter(function (t) {
          return t.classId === String(a.classId);
        })[0];
        var planWant = num(planForClass(state, a.classId)[a.subject]);
        var subjHave = cells.filter(function (c) {
          return !c.formal && String(c.classId) === String(a.classId) &&
            canonicalSubject(c.subject) === canonicalSubject(a.subject);
        }).length;
        if ((myTotal && myTotal.diff > 0) || subjHave > planWant) {
          var removedCells = clone(cells);
          removedCells.splice(i, 1);
          consider(removedCells, subjHave > planWant ? 0 : 60);
          totalsNow.filter(function (t) { return t.diff < 0; }).forEach(function (t) {
            if (!teacherOwnsClass(state, a.teacherId, t.classId)) return;
            var movedClass = clone(cells);
            movedClass[i].classId = t.classId;
            consider(movedClass);
          });
        }
      });
      if (!best) break;
      steps.push(lessonMoveDescription(state, best.changes));
      cells = best.cells;
    }
    var conflictsAfter = timetableConflicts(state, cells);
    if (conflictsAfter.length >= conflictsBefore.length)
      return { ok: false, conflictsBefore: conflictsBefore.length,
        error: 'تعذّر إصلاح التعارضات تلقائياً دون كسر الشعب اليدوية الملزمة ' +
          'أو إحداث تعارضات جديدة. لم يتغير شيء.' };
    var diff = cellChangesBetween(state, original, cells);
    var qState = clone(state);
    qState.timetable = clone(state.timetable || {});
    qState.timetable.cells = cells;
    // Same before/after strips as the drag-swap window: score + load
    // per involved teacher (was missing, so strips showed «—»).
    var scoresBefore = {}, scoresAfter = {};
    teacherQualitySummary(state, original).forEach(function (r) {
      scoresBefore[String(r.teacherId)] = r;
    });
    teacherQualitySummary(state, cells).forEach(function (r) {
      scoresAfter[String(r.teacherId)] = r;
    });
    return { ok: true, cells: cells, changes: diff.changes,
      involvedTeacherIds: diff.involvedTeacherIds, steps: steps,
      teacherScores: diff.involvedTeacherIds.map(function (id) {
        var b = scoresBefore[String(id)] || {};
        var af = scoresAfter[String(id)] || {};
        return { teacherId: String(id),
          scoreBefore: b.score != null ? b.score : null,
          scoreAfter: af.score != null ? af.score : null,
          loadBefore: b.load != null ? b.load : null,
          loadAfter: af.load != null ? af.load : null,
          maxLoad: af.maxLoad != null ? af.maxLoad : b.maxLoad };
      }),
      description: lessonMoveDescription(state, diff.changes),
      conflictsBefore: conflictsBefore.length,
      conflictsAfter: conflictsAfter.length,
      remaining: conflictsAfter.map(function (c) { return c.message || String(c); }),
      qualityBefore: timetableQuality(state).overall,
      qualityAfter: timetableQuality(qState).overall };
  }

  /*
   * redistributeSelected(state, {teacherIds, days, seed})
   * Several teachers: re-place their lessons on the selected days
   * (redistributePool). ONE teacher (Mahmoud 2026-12-22): never answer
   * «لا توزيع مختلف ممكن» or ask him to pick more teachers — the
   * program itself picks the most comfortable, highest-rated partners
   * who share his classes, swaps lessons with them so the average
   * stays fair, and returns a clear summary (what swapped, with whom,
   * scores before/after) for his approval. Pure proposal: the live
   * timetable changes only when he approves in the UI.
   */
  function redistributeSelected(state, opts) {
    opts = opts || {};
    var teacherIds = arr(opts.teacherIds).map(String);
    if (teacherIds.length !== 1) return redistributePool(state, opts);
    var targetId = teacherIds[0];
    var target = teacherById(state, targetId);
    var all = cellsOf(state).filter(function (c) { return !c.formal; });
    if (!target || !all.some(function (c) { return String(c.teacherId) === targetId; }))
      return { ok: false, error: 'لا حصص لهذا المعلم في الجدول الحالي لإعادة توزيعها. لم يتغير شيء.' };
    var ppd = configOf(state).periodsPerDay;
    var qualityBefore = timetableQuality(state).overall;
    var targetBefore = teacherComfortScore(state, all, targetId);
    // Partner ranking: highest evaluation / most comfortable first,
    // sharing a class with the target (a swap needs a shared class
    // slot), lighter relative load, shorter consecutive run.
    var targetClasses = {};
    all.forEach(function (c) {
      if (String(c.teacherId) === targetId) targetClasses[String(c.classId)] = 1;
    });
    var summaryById = {};
    teacherQualitySummary(state).forEach(function (r) { summaryById[String(r.teacherId)] = r; });
    var partners = teachersOf(state).filter(function (t) {
      return String(t.id) !== targetId && !isGroupTeacher(t) &&
        all.some(function (c) {
          return String(c.teacherId) === String(t.id) && targetClasses[String(c.classId)];
        });
    }).map(function (t) {
      var q = summaryById[String(t.id)] || teacherComfortScore(state, all, t.id);
      return { id: String(t.id), name: t.name, score: q.score,
        load: q.load, maxLoad: q.maxLoad, maxRun: q.maxRun,
        evaluation: q.evaluation || '' };
    }).sort(function (a, b) {
      return b.score - a.score ||
        (a.maxLoad ? a.load / a.maxLoad : 9) - (b.maxLoad ? b.load / b.maxLoad : 9) ||
        a.maxRun - b.maxRun;
    });
    // «اقتراح آخر»: a variant rotates the partner shortlist and
    // perturbs swap choice deterministically, so the next
    // scenario genuinely differs instead of repeating the first.
    var variant = Math.max(0, Math.floor(num(opts.variant)));
    if (variant && partners.length > 1) {
      var rot = variant % partners.length;
      partners = partners.slice(rot).concat(partners.slice(0, rot));
    }
    partners = partners.slice(0, 8);
    var partnerIds = {};
    partners.forEach(function (x) { partnerIds[x.id] = x; });

    var cells = clone(all);
    var swaps = [], usedPairs = {};
    // Selected day(s) = where the problem is: target lessons there are
    // swapped first, partners may come from any day. Only if that
    // yields nothing does the search widen to the target's whole week.
    var problemDays = arr(opts.days).map(function (d) { return num(d, -1); })
      .filter(function (d) { return d >= 0 && d < CONFIG.DAYS.length; });
    var focusDays = problemDays.length ? problemDays.slice() : null;
    function busyAt(list, key, value, day, period, except) {
      return list.some(function (c) {
        return c !== except && String(c[key]) === String(value) &&
          c.day === day && c.period === period;
      });
    }
    function swapValid(a, b) { // a: target cell, b: partner cell
      if (a.day === b.day && a.period === b.period) return false;
      var pt = teacherById(state, b.teacherId);
      if (isFreeBlocked(state, target, a.subject, b.day, b.period)) return false;
      if (isFreeBlocked(state, pt, b.subject, a.day, a.period)) return false;
      if (busyAt(cells, 'teacherId', targetId, b.day, b.period, a)) return false;
      if (busyAt(cells, 'teacherId', b.teacherId, a.day, a.period, b)) return false;
      if (busyAt(cells, 'classId', a.classId, b.day, b.period, b)) return false;
      if (busyAt(cells, 'classId', b.classId, a.day, a.period, a)) return false;
      return true;
    }
    for (var iter = 0; iter < 8; iter++) {
      var curTarget = teacherComfortScore(state, cells, targetId).score;
      var bestSwap = null;
      var targetCells = cells.filter(function (c) {
        return String(c.teacherId) === targetId &&
          (!focusDays || focusDays.indexOf(c.day) >= 0);
      });
      var partnerCells = cells.filter(function (c) { return partnerIds[String(c.teacherId)]; });
      targetCells.forEach(function (a) {
        partnerCells.forEach(function (b) {
          var pairKey = [a.classId, a.day, a.period, b.classId, b.day, b.period].join('|');
          if (usedPairs[pairKey] || !swapValid(a, b)) return;
          var ad = a.day, ap = a.period, bd = b.day, bp = b.period;
          a.day = bd; a.period = bp; b.day = ad; b.period = ap;
          var tAfter = teacherComfortScore(state, cells, targetId).score;
          var pBefore = teacherComfortScore(state,
            cells.map(function (c) { return c === a ? Object.assign({}, c, { day: ad, period: ap })
              : c === b ? Object.assign({}, c, { day: bd, period: bp }) : c; }),
            b.teacherId).score;
          var pAfter = teacherComfortScore(state, cells, b.teacherId).score;
          a.day = ad; a.period = ap; b.day = bd; b.period = bp;
          // Fair average: target gain counts triple, partner loss
          // counts fully, and pushing a partner below the target's
          // starting comfort is penalised extra.
          var delta = 3 * (tAfter - curTarget) + 2 * (pAfter - pBefore) - 1 -
            Math.max(0, targetBefore.score - pAfter) * 0.5;
          if (variant) {
            var h = 0, pk = pairKey + '|' + variant;
            for (var hi = 0; hi < pk.length; hi++)
              h = ((h * 31) + pk.charCodeAt(hi)) >>> 0;
            delta += (h % 1000) / 1000 * 6 - 3;
          }
          if (!bestSwap || delta > bestSwap.delta)
            bestSwap = { a: a, b: b, delta: delta, tAfter: tAfter,
              pBefore: pBefore, pAfter: pAfter, pairKey: pairKey };
        });
      });
      // Move to a genuinely empty class slot (incomplete timetable).
      targetCells.forEach(function (a) {
        ppd.forEach(function (count, day) {
          for (var period = 1; period <= num(count); period++) {
            if (day === a.day && period === a.period) continue;
            if (busyAt(cells, 'classId', a.classId, day, period, a)) continue;
            if (busyAt(cells, 'teacherId', targetId, day, period, a)) continue;
            if (isFreeBlocked(state, target, a.subject, day, period)) continue;
            var ad = a.day, ap = a.period;
            a.day = day; a.period = period;
            var tAfter = teacherComfortScore(state, cells, targetId).score;
            a.day = ad; a.period = ap;
            var delta = 3 * (tAfter - curTarget) - 1;
            if (!bestSwap || delta > bestSwap.delta)
              bestSwap = { a: a, b: null, day: day, period: period,
                delta: delta, tAfter: tAfter, pairKey: 'move|' + a.classId + '|' + day + '|' + period };
          }
        });
      });
      if (!bestSwap || bestSwap.delta <= 0.5) {
        if (focusDays && !swaps.length) { focusDays = null; continue; }
        break;
      }
      usedPairs[bestSwap.pairKey] = 1;
      var a0 = bestSwap.a;
      if (bestSwap.b) {
        var b0 = bestSwap.b;
        swaps.push({
          partnerId: String(b0.teacherId),
          partnerName: teacherName(state, b0.teacherId),
          targetLesson: { classId: String(a0.classId), subject: a0.subject,
            fromDay: a0.day, fromPeriod: a0.period, toDay: b0.day, toPeriod: b0.period },
          partnerLesson: { classId: String(b0.classId), subject: b0.subject,
            fromDay: b0.day, fromPeriod: b0.period, toDay: a0.day, toPeriod: a0.period },
          partnerScoreBefore: bestSwap.pBefore, partnerScoreAfter: bestSwap.pAfter
        });
        var td0 = a0.day, tp0 = a0.period;
        a0.day = b0.day; a0.period = b0.period; b0.day = td0; b0.period = tp0;
      } else {
        swaps.push({
          partnerId: null, partnerName: '',
          targetLesson: { classId: String(a0.classId), subject: a0.subject,
            fromDay: a0.day, fromPeriod: a0.period,
            toDay: bestSwap.day, toPeriod: bestSwap.period },
          partnerLesson: null
        });
        a0.day = bestSwap.day; a0.period = bestSwap.period;
      }
    }
    if (!swaps.length) {
      return { ok: false, comfortable: true,
        error: 'جدول ' + teacherName(state, targetId) + ' مريح أصلاً (تقييمه ' +
          targetBefore.score + '/100، أطول سلسلة ' + targetBefore.maxRun +
          ' حصص): أي تبديل مع المعلمين الأكثر راحة سيجعله أو يجعلهم أسوأ، ' +
          'فلم يُقترح تغيير. لم يتغير شيء.' };
    }
    var proposed = cells.slice().sort(function (x, y) {
      return x.day - y.day || x.period - y.period ||
        String(x.classId).localeCompare(String(y.classId));
    });
    // Reject only conflicts the proposal INTRODUCES; pre-existing
    // issues (e.g. a teacher already over max) must not block a
    // least-harm improvement.
    var conflictSig = function (x) {
      return x.type + '|' + (x.teacherId || '') + '|' +
        (x.cell ? x.cell.classId + '|' + x.cell.day + '|' + x.cell.period : '');
    };
    var beforeSigs = {};
    validateCells(state, all.concat(formalCells(state)))
      .forEach(function (x) { beforeSigs[conflictSig(x)] = 1; });
    var conflicts = validateCells(state, proposed.concat(formalCells(state)))
      .filter(function (x) { return !beforeSigs[conflictSig(x)]; });
    if (conflicts.length)
      return { ok: false, error: 'تعذّر بناء مقترح سليم دون تعارضات جديدة. لم يتغير شيء.' };
    var diff = timetableDiff(all, proposed);
    var qState = clone(state);
    qState.timetable = clone(state.timetable || {});
    qState.timetable.cells = proposed;
    var involved = [targetId], involvedDays = {};
    swaps.forEach(function (s) {
      if (s.partnerId && involved.indexOf(s.partnerId) < 0) involved.push(s.partnerId);
      involvedDays[s.targetLesson.fromDay] = 1;
      involvedDays[s.targetLesson.toDay] = 1;
    });
    var targetAfter = teacherComfortScore(state, proposed, targetId);
    return { ok: true, cells: proposed, changed: diff.changed,
      changeCount: diff.changeCount, changedKeys: diff.changedKeys,
      qualityBefore: qualityBefore,
      qualityAfter: timetableQuality(qState).overall,
      violationIncreases: violationIncreases(state, all, proposed),
      teacherIds: involved,
      days: Object.keys(involvedDays).map(Number).sort(function (x, y) { return x - y; }),
      autoPartners: partners.filter(function (x) { return involved.indexOf(x.id) >= 0; }),
      problemDays: problemDays,
      signature: cellsSignature(proposed),
      summary: {
        targetId: targetId, targetName: teacherName(state, targetId),
        targetScoreBefore: targetBefore.score, targetScoreAfter: targetAfter.score,
        targetMaxRunBefore: targetBefore.maxRun, targetMaxRunAfter: targetAfter.maxRun,
        swaps: swaps
      } };
  }

  // ---------- absence / cover machinery ----------
  function eventMatchesCtx(ev, ctx) {
    if (!ctx) return true;
    // The date is authoritative: a record saved under an older
    // week identity (before the school calendar was linked) must
    // not vanish from its own date (Mahmoud 2026-12-27: two
    // absent teachers showed «حصص تحتاج توزيعاً: 0»).
    if (ctx.date && ev.date) return ev.date === ctx.date;
    if (ctx.weekId != null && ev.weekId != null && String(ev.weekId) !== String(ctx.weekId)) return false;
    return true;
  }
  /* Who actually carries an extra lesson in an event (Claude
     review item 11, verified): a plain cover's coverTeacher; in a
     swap chain only the final free teacher (fromClassId null)
     teaches an extra lesson while the others exchange lessons; a
     direct/cross-day exchange is equal, so neither side is
     credited. A swap with no counterpart credits its coverTeacher. */
  /* Date the absent teacher teaches the swap partner's lesson:
     same weekday = same date; otherwise roll forward over
     school days (a Friday absence swapping into Monday lands
     next week). Null when undated / no counterpart. */
  function swapPartnerDate(ev) {
    if (!ev || ev.type !== 'swap' || !ev.swapWith || !ev.date)
      return null;
    if (ev.swapWith.day === ev.day) return ev.date;
    var steps = (ev.swapWith.day - ev.day + 5) % 5;
    var d = new Date(ev.date + 'T12:00:00');
    while (steps > 0) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() >= 1 && d.getDay() <= 5) steps--;
    }
    return d.toISOString().slice(0, 10);
  }
  /* Date of another weekday in ctx's week: ctx.date belongs
     to ctx.day, so a counterpart lesson on a different day
     must match records/events of ITS date, not ctx's. */
  function ctxDateForDay(ctx, day) {
    if (!ctx || !ctx.date || ctx.day == null || day == null)
      return ctx && ctx.date;
    if (Number(day) === Number(ctx.day)) return ctx.date;
    var d = new Date(ctx.date + 'T12:00:00');
    d.setDate(d.getDate() + (Number(day) - Number(ctx.day)));
    return d.toISOString().slice(0, 10);
  }
  function coverCreditTeacherId(ev) {
    if (!ev) return null;
    if (ev.type === 'cover') return ev.coverTeacherId;
    if (ev.type !== 'swap') return null;
    var chain = arr(ev.chain);
    if (chain.length) {
      var last = chain.filter(function (st) {
        return st && st.fromClassId == null;
      })[0];
      return last ? last.teacherId : null;
    }
    if (ev.swapWith) return null;
    return ev.coverTeacherId != null ? ev.coverTeacherId
      : (ev.swapWith && ev.swapWith.teacherId);
  }
  function coversThisWeek(state, teacherId, weekId, events) {
    return arr(events).filter(function (ev) {
      return String(coverCreditTeacherId(ev)) === String(teacherId) &&
        (weekId == null || ev.weekId == null || String(ev.weekId) === String(weekId));
    }).length;
  }
  // Monthly balance (Mahmoud 2026-12-24): covers in the same calendar
  // month as the cover date, so the burden does not fall on the same
  // names every week. Undated events cannot be placed in a month.
  function coversInMonth(state, teacherId, date, events) {
    var month = /^\d{4}-\d{2}/.test(String(date || ''))
      ? String(date).slice(0, 7) : null;
    if (!month) return 0;
    return arr(events).filter(function (ev) {
      return String(coverCreditTeacherId(ev)) === String(teacherId) &&
        String(ev.date || '').slice(0, 7) === month;
    }).length;
  }
  /* Cover free-block (Mahmoud 2026-12-24): الانتداب alone is an
     explicit blocker, because the teacher is away from school.
     اجتماع القسم / اجتماع المنسقين are not weekly, and other free
     reasons are treated normally: their holder is proposed for cover
     as usual, with no warning. The one exception is a full-day free
     condition of any reason: no cover on a full free day. Generation
     still honours every free condition (isFreeBlocked). */
  function coverBlockReason(state, teacher, subject, day, period) {
    var t = teacher && typeof teacher === 'object' ? teacher
      : teacherById(state, teacher);
    if (!t) return null;
    var ppd = configOf(state).periodsPerDay;
    var dayPeriods = num(ppd[day]);
    var fullDay = false;
    var conds = arr(state && state.freeConditions);
    // Subject/department scope hits the TEACHER whose subjects or
    // department it names, whatever subject the covered lesson is
    // (2026-12-26 bundle): a delegated maths teacher covering an
    // Arabic lesson is still away from school. Generation keeps
    // its own subject-of-lesson reading (isFreeBlocked).
    var mine = canonicalSubjects(arr(t.subjects).length
      ? t.subjects : []).concat(t.dept ? [canonicalSubject(t.dept)] : []);
    function coverHit(c) {
      if (c.scope === 'teacher')
        return arr(c.targets).map(String).indexOf(String(t.id)) >= 0;
      if (c.scope === 'subject' || c.scope === 'dept' ||
          c.scope === 'depts')
        return canonicalSubjects(c.targets).some(function (x) {
          return mine.indexOf(x) >= 0;
        });
      return false;
    }
    for (var i = 0; i < conds.length; i++) {
      var c = conds[i];
      if (!coverHit(c)) continue;
      var days = arr(c.days), periods = arr(c.periods).map(Number);
      if (days.length && days.indexOf(day) < 0) continue;
      var isFull = dayPeriods > 0 && (!periods.length ||
        (function () {
          for (var p = 1; p <= dayPeriods; p++)
            if (periods.indexOf(p) < 0) return false;
          return true;
        })());
      if (isFull) fullDay = true;
      if (periods.length && periods.indexOf(period) < 0) continue;
      if (parseFreeReason(c).key === 'delegation') return 'delegation';
    }
    return fullDay ? 'fullDay' : null;
  }
  function isCoverBlocked(state, teacher, subject, day, period) {
    return !!coverBlockReason(state, teacher, subject, day, period);
  }
  /* Effective load for cover fairness: delegated teachers are judged
     by density over attending days, not raw load (15 lessons freed
     two full days = effective 27, denser than 20 over five days).
     Only delegation removes slots here; other free reasons are
     treated normally, exactly as Mahmoud directed. */
  function coverEffectiveLoad(state, teacher, load) {
    var t = teacher && typeof teacher === 'object' ? teacher
      : teacherById(state, teacher);
    var ppd = configOf(state).periodsPerDay;
    var totalSlots = ppd.reduce(function (a, b) { return a + num(b); }, 0);
    if (!t || !totalSlots) return num(load);
    // Multi-subject teacher: delegation by any of his subjects/
    // department removes the slot once (coverBlockReason already
    // resolves scope against the teacher, not the lesson).
    var available = 0;
    ppd.forEach(function (count, day) {
      for (var period = 1; period <= num(count); period++) {
        if (coverBlockReason(state, t, null, day, period) !== 'delegation')
          available++;
      }
    });
    return available > 0 ? num(load) * totalSlots / available : num(load);
  }
  /* Every teaching step of an event: cover teacher; swap chain
   * steps; swap counterpart (absent teacher teaches swapWith's
   * lesson). Day counts, conflicts and occupancy all read steps,
   * so the chain final and both swap ends are never invisible. */
  function eventSteps(ev) {
    if (!ev) return [];
    if (ev.type === 'cover')
      return ev.coverTeacherId == null ? [] : [{
        teacherId: ev.coverTeacherId, day: ev.day, period: ev.period,
        classId: ev.classId, subject: ev.subject, role: 'cover' }];
    if (ev.type !== 'swap') return [];
    if (arr(ev.chain).length)
      return arr(ev.chain).map(function (st) {
        return { teacherId: st.teacherId,
          day: st.day != null ? st.day : ev.day,
          period: st.period != null ? st.period : ev.period,
          classId: st.toClassId, subject: st.toSubject,
          fromClassId: st.fromClassId != null ? st.fromClassId : null,
          role: 'chain' };
      });
    var steps = [];
    var coverId = ev.coverTeacherId != null ? ev.coverTeacherId
      : (ev.swapWith && ev.swapWith.teacherId);
    if (coverId != null) steps.push({ teacherId: coverId, day: ev.day,
      period: ev.period, classId: ev.classId, subject: ev.subject,
      fromClassId: ev.swapWith && ev.swapWith.day === ev.day &&
        ev.swapWith.period === ev.period ? ev.swapWith.classId : null,
      role: 'swap' });
    if (ev.swapWith && ev.absentTeacherId != null)
      steps.push({ teacherId: ev.absentTeacherId,
        day: ev.swapWith.day, period: ev.swapWith.period,
        classId: ev.swapWith.classId, subject: ev.swapWith.subject,
        role: 'counterpart' });
    return steps;
  }
  /*
   * Occupancy at one slot given approved events/cancellations.
   * busy: teacherId -> {kind:'lesson'|'cover'|'swap', classId, subject}
   * cancelledTeachers: teachers whose real lesson at this slot was cancelled
   *   (free, and get cover priority at this slot).
   * Formal lessons never make a teacher busy here.
   */
  function slotOccupancy(state, day, period, events, cancellations, ctx) {
    /* Occupancy of another weekday matches that day's date. */
    if (ctx && ctx.date && ctx.day != null &&
        Number(day) !== Number(ctx.day))
      ctx = Object.assign({}, ctx,
        { date: ctxDateForDay(ctx, day), day: day });
    var busy = {}, cancelledTeachers = {}, cancelledClasses = {}, coveredClasses = {};
    var lessonByClass = {}, lessonByTeacher = {};
    cellsOf(state).forEach(function (c) {
      if (c.day === day && c.period === period && !c.formal) {
        lessonByClass[String(c.classId)] = c;
        lessonByTeacher[String(c.teacherId)] = c;
        busy[c.teacherId] = { kind: 'lesson', classId: c.classId, subject: c.subject };
      }
    });
    arr(cancellations).forEach(function (cn) {
      if (cn.day !== day || !eventMatchesCtx(cn, ctx)) return;
      if (arr(cn.periods).indexOf(period) < 0) return;
      cancelledClasses[String(cn.classId)] = 1;
      var lesson = lessonByClass[String(cn.classId)];
      if (lesson) { cancelledTeachers[lesson.teacherId] = 1; delete busy[lesson.teacherId]; }
    });
    arr(events).forEach(function (ev) {
      /* Incoming cross-day swap (audit 2026-12-29): the event
         is dated the absence day, but the absent teacher
         teaches the partner's lesson TODAY — he is busy at
         that slot and the partner is free. Date-matching
         alone proposed him for a second lesson in the very
         period he was already covering. */
      var incoming = ev.type === 'swap' && ev.swapWith &&
        ctx && ctx.date && ev.date !== ctx.date &&
        swapPartnerDate(ev) === ctx.date &&
        ev.swapWith.day === day;
      if (!eventMatchesCtx(ev, ctx) && !incoming) return;
      if (ev.type === 'cancel' && ev.day === day && ev.period === period) {
        cancelledClasses[String(ev.classId)] = 1;
        // Cancellation frees only the cancelled lesson's owner;
        // it must not delete an approved cover that teacher is
        // giving another class at the same slot.
        var lesson0 = lessonByClass[String(ev.classId)];
        if (lesson0) {
          cancelledTeachers[lesson0.teacherId] = 1;
          if (busy[lesson0.teacherId] &&
              busy[lesson0.teacherId].kind === 'lesson' &&
              String(busy[lesson0.teacherId].classId) ===
                String(ev.classId))
            delete busy[lesson0.teacherId];
        }
      } else if (ev.type === 'cover' && ev.day === day && ev.period === period) {
        if (ev.coverTeacherId != null) busy[ev.coverTeacherId] = { kind: 'cover', classId: ev.classId, subject: ev.subject };
        coveredClasses[String(ev.classId)] = 1;
        if (ev.absentTeacherId != null && busy[ev.absentTeacherId] &&
            String(busy[ev.absentTeacherId].classId) === String(ev.classId)) delete busy[ev.absentTeacherId];
      } else if (ev.type === 'swap') {
        var coverId = ev.coverTeacherId != null ? ev.coverTeacherId : (ev.swapWith && ev.swapWith.teacherId);
        if (!incoming && ev.day === day && ev.period === period) {
          if (coverId != null) busy[coverId] = { kind: 'swap', classId: ev.classId, subject: ev.subject };
          coveredClasses[String(ev.classId)] = 1;
          if (ev.absentTeacherId != null && busy[ev.absentTeacherId] &&
              busy[ev.absentTeacherId].kind === 'lesson' &&
              String(busy[ev.absentTeacherId].classId) === String(ev.classId)) delete busy[ev.absentTeacherId];
        }
        if (!incoming) {
          arr(ev.chain).forEach(function (step) {
            if ((step.day != null ? step.day : ev.day) !== day ||
                (step.period != null ? step.period : ev.period) !== period)
              return;
            if (step.teacherId != null) busy[step.teacherId] = { kind: 'swap', classId: step.toClassId, subject: step.toSubject };
            if (step.toClassId != null)
              coveredClasses[String(step.toClassId)] = 1;
          });
        }
        if (ev.swapWith && ev.swapWith.day === day && ev.swapWith.period === period) {
          // Absent teacher teaches swapWith's lesson here; swapWith teacher is free here.
          if (ev.absentTeacherId != null)
            busy[ev.absentTeacherId] = { kind: 'swap', classId: ev.swapWith.classId, subject: ev.swapWith.subject };
          if (ev.swapWith.teacherId != null && busy[ev.swapWith.teacherId] &&
              String(busy[ev.swapWith.teacherId].classId) === String(ev.swapWith.classId))
            delete busy[ev.swapWith.teacherId];
          coveredClasses[String(ev.swapWith.classId)] = 1;
        }
      }
    });
    return { busy: busy, cancelledTeachers: cancelledTeachers, cancelledClasses: cancelledClasses, coveredClasses: coveredClasses, lessonByClass: lessonByClass, lessonByTeacher: lessonByTeacher };
  }

  /* rankInternal — «الأعدل إجمالاً» (Mahmoud 2026-12-24, adopted
     with no priority dropdown): one fair score balancing covers
     this week, covers this month, that day's density and the
     effective (density) load together.
     Hard exclusions: absent, busy at the slot, delegation at the
     slot, a full free day. Meeting/other free periods never block
     and never warn. Necessity tier (proposed only when nobody
     normal exists, flagged exceptional in the preview): a bridge
     lesson before AND after the slot, a long chain that day, a
     second cover the same day, or max load reached. The teacher
     whose lesson was cancelled at this slot comes first. */
  function rankInternal(state, ctx, includeMax) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var absent = {};
    arr(ctx.absentIds).forEach(function (id) { absent[String(id)] = 1; });
    if (ctx.absentTeacherId != null) absent[String(ctx.absentTeacherId)] = 1;
    var occ = slotOccupancy(state, ctx.day, ctx.period, events, cancellations, ctx);
    var loads = teacherLoads(state);
    var ppd = configOf(state).periodsPerDay;
    var dayPeriods = Math.max(1, num(ppd[ctx.day], 8));
    var mc = constraintsOf(state).filter(function (c) {
      return c.key === 'maxConsecutive';
    })[0];
    var runLimit = (mc && mandatoryRunLimit(mc)) || 4;
    var candidates = [];
    teachersOf(state).forEach(function (t) {
      if (absent[String(t.id)]) return;
      // «استبعاد معلمي الاحتياط» toggle above the proposal table
      // (Mahmoud 2026-12-27): when on, reserve teachers are not
      // proposed at all; off, they appear last as before.
      if (ctx.excludeReserveTeachers &&
          teacherTypeOf(t) === 'reserve') return;
      if (occ.busy[t.id]) return;                       // real lesson / approved cover / swap
      if (isCoverBlocked(state, t, ctx.subject, ctx.day, ctx.period)) return;
      // formal lesson at this slot does NOT block (by design);
      // meeting/other free periods do not block and do not warn.
      var covers = coversThisWeek(state, t.id, ctx.weekId, events);
      var coversMonth = coversInMonth(state, t.id, ctx.date, events);
      var todayPeriods = {}, basePeriods = {};
      cellsOf(state).forEach(function (c) {
        if (String(c.teacherId) === String(t.id) && c.day === ctx.day && !c.formal) {
          todayPeriods[c.period] = 1;
          basePeriods[c.period] = 1;
        }
      });
      // A lesson of his cancelled today frees that period again
      // (base lesson only; an approved cover he gives at that
      // slot below re-adds the period).
      arr(cancellations).forEach(function (cn) {
        if (cn.day !== ctx.day || !eventMatchesCtx(cn, ctx)) return;
        cellsOf(state).forEach(function (c) {
          if (String(c.teacherId) === String(t.id) && c.day === ctx.day &&
              String(c.classId) === String(cn.classId) &&
              arr(cn.periods).indexOf(c.period) >= 0) {
            delete todayPeriods[c.period];
            delete basePeriods[c.period];
          }
        });
      });
      var todayCovers = 0;
      arr(events).forEach(function (ev) {
        /* Incoming cross-day swap: partner lesson is taught
           today by the absent teacher (busy + a cover given
           today), and the partner's own lesson today is taken
           from him. See slotOccupancy. */
        var incoming = ev.type === 'swap' && ev.swapWith &&
          ctx.date && ev.date !== ctx.date &&
          swapPartnerDate(ev) === ctx.date &&
          ev.swapWith.day === ctx.day;
        if (!eventMatchesCtx(ev, ctx) && !incoming) return;
        if (incoming) {
          if (String(ev.absentTeacherId) === String(t.id)) {
            todayPeriods[ev.swapWith.period] = 1;
            todayCovers++;
          }
          if (String(ev.swapWith.teacherId) === String(t.id)) {
            delete todayPeriods[ev.swapWith.period];
            delete basePeriods[ev.swapWith.period];
          }
          return;
        }
        if (ev.type === 'cancel' && ev.day === ctx.day) {
          var lessonC = cellsOf(state).filter(function (c) {
            return c.day === ctx.day && c.period === ev.period &&
              String(c.classId) === String(ev.classId) && !c.formal;
          })[0];
          if (lessonC && String(lessonC.teacherId) === String(t.id)) {
            delete todayPeriods[ev.period];
            delete basePeriods[ev.period];
          }
          return;
        }
        // His own lesson covered/swapped away frees that period;
        // every step he teaches (chain final, both swap ends)
        // occupies its period.
        if ((ev.type === 'cover' || ev.type === 'swap') &&
            ev.day === ctx.day &&
            String(ev.absentTeacherId) === String(t.id) &&
            !eventSteps(ev).some(function (st) {
              return String(st.teacherId) === String(t.id) &&
                st.day === ctx.day && st.period === ev.period;
            })) {
          delete todayPeriods[ev.period];
          delete basePeriods[ev.period];
        }
        if (ev.type === 'swap' && ev.swapWith &&
            ev.swapWith.day === ctx.day &&
            String(ev.swapWith.teacherId) === String(t.id)) {
          delete todayPeriods[ev.swapWith.period];
          delete basePeriods[ev.swapWith.period];
        }
        eventSteps(ev).forEach(function (st) {
          if (String(st.teacherId) === String(t.id) &&
              st.day === ctx.day)
            todayPeriods[st.period] = 1;
        });
        /* A cover on a lesson cancelled afterwards was never
           taught (audit 2026-12-29): it must not push its
           teacher into the necessity tier all day. */
        var evCancelled = arr(cancellations).some(function (cn) {
          return String(cn.classId) === String(ev.classId) &&
            arr(cn.periods).indexOf(ev.period) >= 0 &&
            (cn.date && ev.date ? cn.date === ev.date
              : eventMatchesCtx(cn, ctx));
        }) || arr(events).some(function (x) {
          return x.type === 'cancel' && x.day === ev.day &&
            x.period === ev.period &&
            String(x.classId) === String(ev.classId) &&
            eventMatchesCtx(x, ctx);
        });
        if (!evCancelled && ev.day === ctx.day &&
            String(coverCreditTeacherId(ev)) === String(t.id))
          todayCovers++;
      });
      var todayBase = Object.keys(basePeriods).length;
      var longest = 0, run = 0;
      for (var p = 1; p <= dayPeriods; p++) {
        run = todayPeriods[p] ? run + 1 : 0;
        if (run > longest) longest = run;
      }
      var bridge = !!todayPeriods[ctx.period - 1] && !!todayPeriods[ctx.period + 1];
      var joined = 1, q;
      for (q = ctx.period - 1; todayPeriods[q]; q--) joined++;
      for (q = ctx.period + 1; todayPeriods[q]; q++) joined++;
      var longChain = longest > runLimit || joined > runLimit;
      var load = loads[t.id] || { base: 0, vacancy: 0, total: 0, max: effectiveMax(state, t) };
      var totalLoad = load.base + load.vacancy + covers;
      var atMax = totalLoad >= load.max;
      var secondCover = todayCovers >= 1;
      var necessityReasons = [];
      if (bridge) necessityReasons.push('حصة قبلها وبعدها مباشرة فيصير الاحتياط جسراً يطيل يومه');
      if (longChain) necessityReasons.push('سلسلة طويلة ذلك اليوم (' +
        Math.max(longest, joined) + ' حصص متتالية)');
      if (secondCover) necessityReasons.push(todayCovers === 1
        ? 'لديه حصة احتياط اليوم'
        : todayCovers === 2 ? 'لديه حصتان احتياط اليوم'
        : 'لديه ' + todayCovers + ' حصص احتياط اليوم');
      if (atMax) necessityReasons.push('بلغ الحد الأقصى للنصاب (' + load.max + ')');
      var exceptional = necessityReasons.length > 0;
      var effectiveLoad = coverEffectiveLoad(state, t, load.base + load.vacancy);
      var todayLoad = Object.keys(todayPeriods).length;
      var todayDensity = todayLoad / dayPeriods;
      // الأعدل إجمالاً: week covers weigh most (recency), then the
      // month, then today's density, then effective load.
      var fairScore = covers * 4 + coversMonth * 2 +
        todayDensity * 6 + effectiveLoad / 5;
      var cancelledPriority = !!occ.cancelledTeachers[t.id];
      var effLabel = Math.round(effectiveLoad * 10) / 10;
      var reason = cancelledPriority
        ? 'أولوية: أُلغيت حصته في هذا التوقيت فأصبح متاحاً'
        : 'الأعدل إجمالاً: احتياط الأسبوع ' + covers + '، الشهر ' + coversMonth +
          '، حصص اليوم ' + todayLoad + '، النصاب الفعّال ' + effLabel;
      if (exceptional)
        reason += '؛ حالة استثنائية لضرورة: ' + necessityReasons.join('، ');
      var tType = teacherTypeOf(t);
      var groupTeacher = GROUP_TEACHER_TYPES.indexOf(tType) >= 0;
      var groupLesson = groupTeacher && arr(t.formalLessons).some(function (f) {
        return f.day === ctx.day && f.period === ctx.period;
      });
      if (tType === 'reserve') reason += '؛ معلم احتياط — يظهر بعد معلمي المواد';
      if (groupTeacher) reason += '؛ معلم مجموعة — آخر المقترحين' +
        (groupLesson ? ' وتنبيه: لديه حصة مجموعة في هذا التوقيت' : '');
      // Duties never block cover (Mahmoud 2026-12-27): a break
      // duty touching this lesson is proposed with an alert only.
      var dutyAlert = '';
      (function () {
        var duties = dutiesOf(state);
        var lt = ctx.classId ? periodTime(state, ctx.day, ctx.period,
          ctx.classId) : null;
        duties.periods.forEach(function (per) {
          if (dutyAlert || per.kind === 'assembly') return;
          var slot = dutyPeriodTimeOf(duties.periods, state, per.id,
            ctx.day);
          if (!slot) return;
          var touches = !lt || intervalsOverlap(slot, lt) ||
            slot.end === lt.start || slot.start === lt.end;
          if (!touches) return;
          dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
            var ids = arr(((duties.assignments[per.id] || {})[pl.id] ||
              {})[ctx.day]);
            if (ids.map(String).indexOf(String(t.id)) >= 0)
              dutyAlert = 'مناوب فسحة: ' + per.name + ' في «' +
                pl.name + '»';
          });
        });
      })();
      if (dutyAlert) reason += '؛ تنبيه: ' + dutyAlert;
      candidates.push({
        teacherId: t.id, name: t.name, reason: reason,
        teacherType: tType, isReserveTeacher: tType === 'reserve',
        isGroupTeacher: groupTeacher, hasGroupLesson: groupLesson,
        groupWarning: groupLesson ? 'لديه حصة مجموعة في هذا التوقيت' : '',
        dutyAlert: dutyAlert,
        exceptional: exceptional, necessity: exceptional,
        necessityReasons: necessityReasons,
        bridge: bridge, longChain: longChain,
        secondCoverToday: secondCover, atMax: atMax,
        coversThisWeek: covers, coversThisMonth: coversMonth,
        totalLoad: totalLoad, effectiveLoad: effLabel, fairScore: fairScore,
        baseLoad: load.base, vacancyLoad: load.vacancy, maxLoad: load.max,
        cancelledPriority: cancelledPriority,
        todayBase: todayBase, todayCovers: todayCovers,
        todayLoad: todayLoad, todayDensity: todayDensity,
        loadLabel: 'اليوم: ' + todayBase + ' حصة' +
          (todayCovers ? ' + ' + todayCovers + ' احتياط اليوم' : '') +
          ' • احتياط الأسبوع: ' + covers + ' • الشهر: ' + coversMonth,
        subjectMatch: teacherHasSubject(t, ctx.subject)
      });
    });
    // A normal GROUP teacher must not hide a necessity-tier
    // subject teacher: group teachers are never auto-proposed,
    // so the necessity candidate is the real automatic option.
    var normal = candidates.filter(function (c) {
      return !c.exceptional && !c.isGroupTeacher;
    });
    // Group teachers stay in the manual list (sorted last) even
    // when a normal teacher hides necessity candidates.
    var pool = includeMax ? candidates : (normal.length
      ? candidates.filter(function (c) {
          return (!c.exceptional && !c.isGroupTeacher) ||
            c.isGroupTeacher;
        })
      : candidates);
    pool.sort(function (a, b) {
      // Reserve teachers always come last in the dropdown / nomination,
      // after every eligible subject/support teacher.
      if (!!a.isGroupTeacher !== !!b.isGroupTeacher) return a.isGroupTeacher ? 1 : -1;
      if (!!a.isReserveTeacher !== !!b.isReserveTeacher) return a.isReserveTeacher ? 1 : -1;
      if (a.cancelledPriority !== b.cancelledPriority) return a.cancelledPriority ? -1 : 1;
      if (a.exceptional !== b.exceptional) return a.exceptional ? 1 : -1;
      return (a.fairScore - b.fairScore) ||
        String(a.name).localeCompare(String(b.name)) ||
        String(a.teacherId).localeCompare(String(b.teacherId));
    });
    return pool;
  }
  /*
   * rankSubstitutes(state, ctx) ctx {date,weekId,day,period,classId,subject,
   * absentIds,events,cancellations} -> ranked [{teacherId,reason,exceptional,
   * coversThisWeek,coversThisMonth,effectiveLoad,fairScore,...}] by
   * «الأعدل إجمالاً». Necessity-tier teachers (bridge / long chain /
   * second cover today / max load) appear only when nobody normal
   * exists, flagged exceptional:true. Empty = needs a decision.
   */
  function rankSubstitutes(state, ctx) { return rankInternal(state, ctx, false); }

  function collectCoverNeeds(state, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var records = ctx.records || absence.records.filter(function (r) {
      // Same rule as eventMatchesCtx: the date decides, so a
      // stale weekId/day on an old record cannot zero the count
      // of lessons needing distribution on that date.
      if (ctx.date && r.date) return r.date === ctx.date;
      if (ctx.weekId != null && r.weekId != null && String(r.weekId) !== String(ctx.weekId)) return false;
      if (ctx.day != null && r.day !== ctx.day) return false;
      return true;
    });
    var absentByPeriod = {}; // period -> {teacherId:1}
    var absentAll = {};
    records.forEach(function (r) {
      if (r.periods === 'all' || !arr(r.periods).length) absentAll[String(r.teacherId)] = 1;
      var periods = r.periods === 'all' || !arr(r.periods).length
        ? slots(state).filter(function (s) { return s.day === ctx.day; }).map(function (s) { return s.period; })
        : arr(r.periods);
      periods.forEach(function (p) { (absentByPeriod[p] = absentByPeriod[p] || {})[String(r.teacherId)] = 1; });
    });
    arr(ctx.absentIds).forEach(function (id) {
      absentAll[String(id)] = 1;
      slots(state).filter(function (s) { return s.day === ctx.day; }).forEach(function (s) {
        (absentByPeriod[s.period] = absentByPeriod[s.period] || {})[String(id)] = 1;
      });
    });
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var needs = [];
    cellsOf(state).forEach(function (c) {
      if (c.day !== ctx.day || c.formal) return;
      if (!absentByPeriod[c.period] || !absentByPeriod[c.period][String(c.teacherId)]) return;
      var occ = slotOccupancy(state, c.day, c.period, events, cancellations, ctx);
      if (occ.cancelledClasses[String(c.classId)]) return;   // cancelled: no cover needed
      if (occ.coveredClasses[String(c.classId)]) return;     // already covered/swapped
      needs.push({
        date: ctx.date || null, weekId: ctx.weekId != null ? ctx.weekId : null,
        day: c.day, period: c.period, classId: c.classId, subject: c.subject,
        absentTeacherId: c.teacherId,
        absentIds: Object.keys(absentByPeriod[c.period])
      });
    });
    needs.sort(function (a, b) { return a.period - b.period || String(a.classId).localeCompare(String(b.classId)); });
    return { needs: needs, records: records, absentAll: absentAll, absentByPeriod: absentByPeriod };
  }

  /* Refresh substitutes' necessity flags/reasons against the
   * other chosen proposals: an alternative who was normal alone
   * may be a second cover today once the rest of the plan is
   * chosen, and his stale exceptional:false must not survive. */
  function refreshProposalSubstitutes(state, proposals, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var baseEvents = ctx.events || absence.events;
    proposals.forEach(function (p, i) {
      if (!arr(p.substitutes).length) return;
      var others = baseEvents.concat(
        proposalChoiceEvents(proposals, i, ctx));
      var fresh = {};
      rankInternal(state, {
        date: ctx.date, weekId: ctx.weekId, day: p.day,
        period: p.period, classId: p.classId, subject: p.subject,
        absentIds: p.absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: others,
        cancellations: ctx.cancellations || absence.cancellations
      }, true).forEach(function (x) { fresh[String(x.teacherId)] = x; });
      p.substitutes = p.substitutes.filter(function (x) {
        /* Excluded reserve teachers must not survive as stale
           substitutes when the fresh ranking drops them. */
        if (!ctx.excludeReserveTeachers) return true;
        var xt = teachersOf(state).filter(function (y) {
          return String(y.id) === String(x.teacherId);
        })[0];
        return !(xt && teacherTypeOf(xt) === 'reserve');
      }).map(function (x) {
        return fresh[String(x.teacherId)] || x;
      });
      var chosen = chosenTeacherOfProposal(p);
      var chosenSub = p.substitutes.filter(function (x) {
        return String(x.teacherId) === String(chosen);
      })[0];
      if (chosenSub && p.method !== 'smartSwap') {
        p.exceptional = !!chosenSub.exceptional;
        p.necessityReasons = chosenSub.necessityReasons || [];
        if (String(chosen) === String(p.proposedTeacherId))
          p.reason = chosenSub.reason;
      }
    });
    return proposals;
  }
  /*
   * proposeCovers(state, ctx) ctx {date,weekId,day,records?,events?,cancellations?}
   * One proposal per affected real lesson (cancelled/already-covered lessons
   * are skipped). Proposals are sequenced so the same teacher is not proposed
   * twice in one period and weekly cover counts grow as proposals are made.
   */
  function proposeCovers(state, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var workingEvents = clone(ctx.events || absence.events);
    var collected = collectCoverNeeds(state, ctx);
    var proposals = collected.needs.map(function (need) {
      // Full candidate pool (approved events only) is kept on the proposal so
      // the UI can filter out teachers chosen for another class at the same
      // slot dynamically — and restore them when that choice is cancelled.
      var substitutes = rankSubstitutes(state, {
        date: ctx.date, weekId: ctx.weekId, day: need.day, period: need.period,
        classId: need.classId, subject: need.subject, absentIds: need.absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: ctx.events || absence.events,
        cancellations: ctx.cancellations || absence.cancellations
      });
      // The automatic proposal itself is sequenced against earlier proposals
      // (workingEvents) so the same teacher is never proposed twice at a slot.
      var sequenced = rankSubstitutes(state, {
        date: ctx.date, weekId: ctx.weekId, day: need.day, period: need.period,
        classId: need.classId, subject: need.subject, absentIds: need.absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: workingEvents, cancellations: ctx.cancellations || absence.cancellations
      });
      var proposed = sequenced.filter(function (x) { return !x.isGroupTeacher; })[0] || null;
      if (proposed && !substitutes.some(function (x) { return String(x.teacherId) === String(proposed.teacherId); }))
        substitutes = [proposed].concat(substitutes);
      if (proposed) {
        workingEvents.push({
          id: null, date: ctx.date || null, weekId: ctx.weekId != null ? ctx.weekId : null,
          type: 'cover', day: need.day, period: need.period, classId: need.classId,
          subject: need.subject, absentTeacherId: need.absentTeacherId,
          coverTeacherId: proposed.teacherId, swapWith: null, proposed: true
        });
      }
      return {
        date: need.date, weekId: need.weekId, day: need.day, period: need.period,
        classId: need.classId, subject: need.subject, absentTeacherId: need.absentTeacherId,
        absentIds: need.absentIds, substitutes: substitutes,
        proposedTeacherId: proposed ? proposed.teacherId : null,
        exceptional: proposed ? !!proposed.exceptional : false,
        needsDecision: !proposed,
        reason: proposed ? proposed.reason : 'لا يوجد بديل صالح — تحتاج قرارًا'
      };
    });
    return refreshProposalSubstitutes(state, proposals, ctx);
  }


  /* absencePlan(state, ctx) ctx {date,weekId,day,method?}
     The absence-entry screen choice: 'distribution' (توزيع الاحتياط)
     or 'smartSwap' (تبديل ذكي). A record's own method wins over the
     global ctx.method. Smart-swap proposals carry swapEvent for
     approval; when no swap exists the lesson is needsDecision with
     the reason, never silently distributed instead. */
  function absencePlan(state, ctx) {
    ctx = ctx || {};
    var distribution = proposeCovers(state, ctx);
    var records = absenceOf(state).records.filter(function (r) {
      return r.day === ctx.day && eventMatchesCtx(r, ctx);
    });
    function methodFor(need) {
      // Per-lesson method chosen under the period in the proposal
      // table (Mahmoud 2026-12-27): distribution by default, one
      // press smart swap, another cross-day swap, another back
      // to distribution. When the UI sends lessonMethods, lessons
      // without an entry are distribution, whatever an old absence
      // record stored.
      var key = String(need.absentTeacherId) + '|' + need.period +
        '|' + String(need.classId);
      if (ctx.lessonMethods) {
        var lm = ctx.lessonMethods[key];
        return lm === 'smartSwap' || lm === 'crossSwap'
          ? lm : 'distribution';
      }
      // Duplicate records: the record naming this period wins
      // over a whole-day record, so method can differ per lesson.
      var mine = records.filter(function (r) {
        return String(r.teacherId) === String(need.absentTeacherId);
      });
      var rec = mine.filter(function (r) {
        return arr(r.periods).indexOf(need.period) >= 0;
      })[0] || mine[0];
      var m = (rec && rec.method) || ctx.method || 'distribution';
      return m === 'smartSwap' || m === 'swap' ? 'smartSwap' : 'distribution';
    }
    distribution.forEach(function (p) { p.method = methodFor(p); });
    if (!distribution.some(function (p) {
      return p.method === 'smartSwap' || p.method === 'crossSwap';
    })) return applyCoverQuotas(state, distribution, ctx,
      ctx.coverAssignments);
    // Seed working events with the distribution choices FIRST:
    // a swap must never reassign a teacher already chosen by
    // distribution at the same slot (mixed plan double-booking).
    var workingEvents = clone(ctx.events || absenceOf(state).events);
    distribution.forEach(function (need) {
      if (need.method !== 'distribution' || !need.proposedTeacherId)
        return;
      workingEvents.push({
        id: null, date: ctx.date || null,
        weekId: ctx.weekId != null ? ctx.weekId : null,
        type: 'cover', day: need.day, period: need.period,
        classId: need.classId, subject: need.subject,
        absentTeacherId: need.absentTeacherId,
        coverTeacherId: need.proposedTeacherId, swapWith: null,
        proposed: true
      });
    });
    var plan = distribution.map(function (need) {
      if (need.method !== 'smartSwap' &&
          need.method !== 'crossSwap') return need;
      var swapFn = need.method === 'crossSwap'
        ? proposeCrossDaySwap : proposeSwap;
      var swap = swapFn(state, {
        date: ctx.date, weekId: ctx.weekId, day: need.day,
        period: need.period, classId: need.classId,
        subject: need.subject,
        absentTeacherId: need.absentTeacherId,
        absentIds: need.absentIds, events: workingEvents,
        swapScope: ctx.swapScope || null,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        cancellations: ctx.cancellations || absenceOf(state).cancellations
      });
      if (!swap || !swap.ok) {
        return { date: need.date, weekId: need.weekId, day: need.day,
          period: need.period, classId: need.classId,
          subject: need.subject,
          absentTeacherId: need.absentTeacherId,
          absentIds: need.absentIds, method: need.method,
          substitutes: need.substitutes, proposedTeacherId: null,
          exceptional: false, needsDecision: true, swapEvent: null,
          reason: (swap && swap.reason) ||
            'لا يوجد تبديل ذكي ممكن لهذه الحصة' };
      }
      workingEvents.push(swap.event);
      return { date: need.date, weekId: need.weekId, day: need.day,
        period: need.period, classId: need.classId,
        subject: need.subject,
        absentTeacherId: need.absentTeacherId,
        absentIds: need.absentIds, method: need.method,
        substitutes: [{ teacherId: swap.coverTeacherId,
          name: teacherName(state, swap.coverTeacherId),
          reason: swap.reason,
          exceptional: !!swap.exceptional,
          necessityReasons: swap.necessityReasons || [] }],
        proposedTeacherId: swap.coverTeacherId,
        exceptional: !!swap.exceptional,
        necessityReasons: swap.necessityReasons || [],
        needsDecision: false, swapEvent: swap.event,
        swapWith: swap.swapWith, chain: swap.chain || null,
        reason: swap.reason };
    });
    return applyCoverQuotas(state,
      refreshProposalSubstitutes(state, plan, ctx), ctx,
      ctx.coverAssignments);
  }

  /* ---------- eligible cover teachers + quotas ----------
   * Mahmoud 2026-12-27: before «اقتراح الاحتياط», a button
   * determines who is eligible to cover that day, how many
   * lessons need covering (countdown while quotas are set),
   * each eligible teacher's free periods (most free first) and
   * a smart suggestion of how many lessons each should take.
   * Reducing one teacher's quota hands the freed lesson to the
   * most suitable other teacher, until the whole distribution
   * is complete. Eligibility uses the same reserve rules
   * (rankInternal with the necessity tier named, group teachers
   * never auto-suggested); capacity is distinct periods, since
   * nobody covers two sections in one period. */
  function eligibleCoverPlan(state, ctx, opts) {
    ctx = ctx || {}; opts = opts || {};
    var absence = absenceOf(state);
    var collected = collectCoverNeeds(state, ctx);
    var needs = collected.needs;
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var ppd = configOf(state).periodsPerDay;
    var dayPeriods = Math.max(0, num(ppd[ctx.day]));
    var byTeacher = {};
    var candidatesByNeed = needs.map(function (need) {
      var cands = rankInternal(state, {
        date: ctx.date, weekId: ctx.weekId, day: need.day,
        period: need.period, classId: need.classId,
        subject: need.subject, absentIds: need.absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: events, cancellations: cancellations
      }, true);
      cands.forEach(function (cand) {
        var id = String(cand.teacherId);
        if (!byTeacher[id]) {
          var t = teacherById(state, id) || {};
          byTeacher[id] = {
            teacherId: cand.teacherId,
            name: cand.name || teacherName(state, id),
            subjects: arr(t.subjects).slice(),
            eligiblePeriods: {}, needIndexes: [],
            fairTotal: 0, fairCount: 0,
            exceptional: false, necessityReasons: [],
            isReserveTeacher: !!cand.isReserveTeacher,
            isGroupTeacher: !!cand.isGroupTeacher,
            groupWarning: cand.groupWarning || '',
            coversThisWeek: cand.coversThisWeek,
            coversThisMonth: cand.coversThisMonth,
            loadLabel: cand.loadLabel || ''
          };
        }
        var row = byTeacher[id];
        row.eligiblePeriods[need.period] = 1;
        row.needIndexes.push(needs.indexOf(need));
        row.fairTotal += num(cand.fairScore); row.fairCount++;
        if (cand.exceptional) {
          row.exceptional = true;
          arr(cand.necessityReasons).forEach(function (r) {
            if (row.necessityReasons.indexOf(r) < 0)
              row.necessityReasons.push(r);
          });
        }
      });
      return cands;
    });
    // Free periods that day: not teaching, not already covering,
    // not absent, not delegated / full free day.
    var absentToday = {};
    arr(absence.records).forEach(function (r) {
      if (!eventMatchesCtx(r, ctx) || r.day !== ctx.day) return;
      var ps = r.periods === 'all' || !arr(r.periods).length
        ? Array.from({ length: dayPeriods }, function (_, i) { return i + 1; })
        : arr(r.periods);
      ps.forEach(function (per) {
        absentToday[String(r.teacherId) + ':' + per] = 1;
      });
    });
    Object.keys(byTeacher).forEach(function (id) {
      var row = byTeacher[id];
      var t = teacherById(state, id);
      row.freePeriods = [];
      for (var per = 1; per <= dayPeriods; per++) {
        var occ = slotOccupancy(state, ctx.day, per, events,
          cancellations, ctx);
        if (occ.busy[id]) continue;
        if (absentToday[id + ':' + per]) continue;
        if (t && isCoverBlocked(state, t, null, ctx.day, per)) continue;
        row.freePeriods.push(per);
      }
      row.freeCount = row.freePeriods.length;
      row.capacity = Object.keys(row.eligiblePeriods).length;
      row.fairScore = row.fairCount
        ? Math.round(row.fairTotal / row.fairCount * 10) / 10 : 999;
      delete row.fairTotal; delete row.fairCount;
      row.eligiblePeriods = Object.keys(row.eligiblePeriods)
        .map(Number).sort(function (a, b) { return a - b; });
    });
    var teachers = Object.keys(byTeacher).map(function (id) {
      return byTeacher[id];
    }).sort(function (a, b) {
      // Display priority: most free periods first (his words),
      // then the fairest, group/reserve teachers last.
      if (!!a.isGroupTeacher !== !!b.isGroupTeacher)
        return a.isGroupTeacher ? 1 : -1;
      if (!!a.isReserveTeacher !== !!b.isReserveTeacher)
        return a.isReserveTeacher ? 1 : -1;
      return b.freeCount - a.freeCount ||
        a.fairScore - b.fairScore ||
        String(a.name).localeCompare(String(b.name));
    });
    function suitability(row, quotas) {
      // Lower is more suitable for one more lesson.
      return (row.isGroupTeacher ? 1000 : 0) +
        (row.isReserveTeacher ? 100 : 0) +
        (row.exceptional ? 40 : 0) +
        row.fairScore + num(quotas[String(row.teacherId)]) * 8 -
        row.freeCount * 1.5;
    }
    function assignWithQuotas(quotas) {
      var remaining = {};
      Object.keys(quotas).forEach(function (id) {
        remaining[id] = Math.max(0, Math.floor(num(quotas[id])));
      });
      var usedAtPeriod = {}, assignments = [], unassigned = [];
      var order = needs.map(function (need, i) { return i; })
        .sort(function (a, b) {
          return candidatesByNeed[a].length - candidatesByNeed[b].length ||
            needs[a].period - needs[b].period;
        });
      order.forEach(function (ni) {
        var need = needs[ni];
        var options = candidatesByNeed[ni].filter(function (cand) {
          var id = String(cand.teacherId);
          return remaining[id] > 0 &&
            !usedAtPeriod[id + ':' + need.period];
        }).sort(function (a, b) {
          var ra = byTeacher[String(a.teacherId)];
          var rb = byTeacher[String(b.teacherId)];
          return suitability(ra, quotas) - suitability(rb, quotas) ||
            num(a.fairScore) - num(b.fairScore);
        });
        if (!options.length) { unassigned.push(ni); return; }
        var chosen = options[0];
        remaining[String(chosen.teacherId)]--;
        usedAtPeriod[String(chosen.teacherId) + ':' + need.period] = 1;
        assignments.push({
          needIndex: ni, day: need.day, period: need.period,
          classId: need.classId, subject: need.subject,
          absentTeacherId: need.absentTeacherId,
          teacherId: chosen.teacherId,
          exceptional: !!chosen.exceptional,
          necessityReasons: chosen.necessityReasons || []
        });
      });
      assignments.sort(function (a, b) {
        return a.period - b.period ||
          String(a.classId).localeCompare(String(b.classId));
      });
      return { assignments: assignments, unassigned: unassigned };
    }
    // Suggested quotas: greedily assign every need to the most
    // suitable eligible teacher (capacity = distinct periods),
    // then read the quotas off the assignment.
    var fullQuotas = {};
    teachers.forEach(function (row) {
      fullQuotas[String(row.teacherId)] = row.isGroupTeacher
        ? 0 : row.capacity;
    });
    var suggested = assignWithQuotas(fullQuotas);
    var quotas = {};
    teachers.forEach(function (row) { quotas[String(row.teacherId)] = 0; });
    suggested.assignments.forEach(function (a) {
      quotas[String(a.teacherId)]++;
    });
    // Manual quotas: clip to capacity, then rebalance to the
    // number of needs. A reduced teacher (opts.reducedId) does
    // not immediately regain the freed lesson; it goes to the
    // most suitable other teacher. An increased teacher takes
    // from the least suitable others. Countdown = needs still
    // without quota after rebalancing (0 when complete).
    if (opts.quotas) {
      quotas = {};
      teachers.forEach(function (row) {
        var id = String(row.teacherId);
        quotas[id] = Math.max(0, Math.min(row.capacity,
          Math.floor(num(opts.quotas[id]))));
      });
      var total = Object.keys(quotas).reduce(function (sum, id) {
        return sum + quotas[id];
      }, 0);
      var guard = 0;
      while (total < needs.length && guard++ < 500) {
        var addable = teachers.filter(function (row) {
          return !row.isGroupTeacher &&
            quotas[String(row.teacherId)] < row.capacity &&
            String(row.teacherId) !== String(opts.reducedId || '');
        }).sort(function (a, b) {
          return suitability(a, quotas) - suitability(b, quotas);
        });
        if (!addable.length) break;
        quotas[String(addable[0].teacherId)]++; total++;
      }
      guard = 0;
      while (total > needs.length && guard++ < 500) {
        var removable = teachers.filter(function (row) {
          return quotas[String(row.teacherId)] > 0 &&
            String(row.teacherId) !== String(opts.increasedId || '');
        }).sort(function (a, b) {
          return suitability(b, quotas) - suitability(a, quotas);
        });
        if (!removable.length) break;
        quotas[String(removable[0].teacherId)]--; total--;
      }
    }
    var result = assignWithQuotas(quotas);
    // Quotas can be period-infeasible (two needs, one period);
    // relax to the most suitable teacher with a free slot and
    // name it, rather than leaving a lesson uncovered silently.
    var relaxed = [];
    if (result.unassigned.length) {
      var usedAt = {};
      result.assignments.forEach(function (a) {
        usedAt[String(a.teacherId) + ':' + a.period] = 1;
      });
      result.unassigned.slice().forEach(function (ni) {
        var need = needs[ni];
        var options = candidatesByNeed[ni].filter(function (cand) {
          return !cand.isGroupTeacher &&
            !usedAt[String(cand.teacherId) + ':' + need.period];
        }).sort(function (a, b) {
          return suitability(byTeacher[String(a.teacherId)], quotas) -
            suitability(byTeacher[String(b.teacherId)], quotas);
        });
        if (!options.length) return;
        var chosen = options[0];
        usedAt[String(chosen.teacherId) + ':' + need.period] = 1;
        result.assignments.push({
          needIndex: ni, day: need.day, period: need.period,
          classId: need.classId, subject: need.subject,
          absentTeacherId: need.absentTeacherId,
          teacherId: chosen.teacherId, quotaRelaxed: true,
          exceptional: !!chosen.exceptional,
          necessityReasons: chosen.necessityReasons || []
        });
        relaxed.push(ni);
        result.unassigned = result.unassigned.filter(function (x) {
          return x !== ni;
        });
      });
      result.assignments.sort(function (a, b) {
        return a.period - b.period ||
          String(a.classId).localeCompare(String(b.classId));
      });
    }
    var assignedQuotas = {};
    result.assignments.forEach(function (a) {
      assignedQuotas[String(a.teacherId)] =
        (assignedQuotas[String(a.teacherId)] || 0) + 1;
    });
    teachers.forEach(function (row) {
      row.quota = quotas[String(row.teacherId)] || 0;
      row.assigned = assignedQuotas[String(row.teacherId)] || 0;
    });
    var quotaTotal = Object.keys(quotas).reduce(function (sum, id) {
      return sum + quotas[id];
    }, 0);
    return {
      ok: true, day: ctx.day, date: ctx.date || null,
      weekId: ctx.weekId != null ? ctx.weekId : null,
      totalNeeds: needs.length, needs: needs,
      teachers: teachers, quotas: quotas, quotaTotal: quotaTotal,
      remaining: Math.max(0, needs.length - quotaTotal),
      assignments: result.assignments,
      unassigned: result.unassigned, relaxed: relaxed
    };
  }
  /* Apply quota assignments to distribution proposals: the
     chosen teacher becomes the quota teacher (added to the
     substitutes list when the necessity tier hid him), smart
     swaps are left alone. */
  function applyCoverQuotas(state, plan, ctx, assignments) {
    if (!arr(assignments).length) return plan;
    var byKey = {};
    assignments.forEach(function (a) {
      byKey[a.day + ':' + a.period + ':' + String(a.classId)] = a;
    });
    plan.forEach(function (p) {
      if (p.method === 'smartSwap') return;
      var a = byKey[p.day + ':' + p.period + ':' + String(p.classId)];
      if (!a) return;
      /* «استبعاد معلمي الاحتياط» binds manual quota picks too
         (audit 2026-12-29): an excluded reserve teacher must
         not end up chosen while absent from substitutes. */
      if (ctx && ctx.excludeReserveTeachers) {
        var qt = teachersOf(state).filter(function (x) {
          return String(x.id) === String(a.teacherId);
        })[0];
        if (qt && teacherTypeOf(qt) === 'reserve') return;
      }
      p.chosenTeacherId = a.teacherId;
      p.quotaApplied = true;
      p.quotaRelaxed = !!a.quotaRelaxed;
      p.needsDecision = false;
      if (!arr(p.substitutes).some(function (x) {
        return String(x.teacherId) === String(a.teacherId);
      })) {
        var fresh = rankInternal(state, {
          date: ctx.date, weekId: ctx.weekId, day: p.day,
          period: p.period, classId: p.classId, subject: p.subject,
          absentIds: p.absentIds,
          excludeReserveTeachers: !!ctx.excludeReserveTeachers,
          events: ctx.events || absenceOf(state).events,
          cancellations: ctx.cancellations ||
            absenceOf(state).cancellations
        }, true).filter(function (x) {
          return String(x.teacherId) === String(a.teacherId);
        })[0];
        if (fresh) p.substitutes = [fresh].concat(arr(p.substitutes));
      }
      var sub = arr(p.substitutes).filter(function (x) {
        return String(x.teacherId) === String(a.teacherId);
      })[0];
      if (sub) {
        p.exceptional = !!sub.exceptional;
        p.necessityReasons = sub.necessityReasons || [];
        p.reason = sub.reason;
      }
    });
    return plan;
  }

  // ---------- proposal choice exclusion (no double assignment) ----------
  function chosenTeacherOfProposal(p) {
    if (!p) return null;
    if (p.chosenTeacherId !== undefined) return p.chosenTeacherId || null;
    return p.proposedTeacherId || null;
  }
  // Every teaching step a proposal would create (chain steps and
  // both swap ends included). A manually changed choice on a
  // smart-swap proposal becomes a plain cover step.
  function proposalSteps(p) {
    if (!p) return [];
    var chosen = chosenTeacherOfProposal(p);
    if (chosen == null) return [];
    if (p.swapEvent && String(chosen) === String(p.proposedTeacherId))
      return eventSteps(p.swapEvent);
    return [{ teacherId: chosen, day: p.day, period: p.period,
      classId: p.classId, subject: p.subject, role: 'cover' }];
  }
  // Teachers already chosen for OTHER proposals at the same slot,
  // chain steps included.
  function assignedElsewhereAtSlot(proposals, index) {
    var me = arr(proposals)[index], taken = {};
    if (!me) return taken;
    arr(proposals).forEach(function (p, i) {
      if (i === index) return;
      proposalSteps(p).forEach(function (st) {
        if (st.day === me.day && st.period === me.period &&
            st.teacherId != null) taken[String(st.teacherId)] = p;
      });
    });
    return taken;
  }
  /*
   * availableSubstitutes(proposals, index): the proposal's ranked substitutes
   * minus anyone already chosen for another class at the same day+period,
   * renumbered by priority. Cancelling that other choice (chosenTeacherId='')
   * makes the teacher available again, since the full list is kept on the
   * proposal and only filtered here.
   */
  function availableSubstitutes(proposals, index) {
    var p = arr(proposals)[index];
    if (!p) return [];
    var taken = assignedElsewhereAtSlot(proposals, index);
    return arr(p.substitutes).filter(function (x) {
      return !taken[String(x.teacherId)];
    }).map(function (x, i) {
      var copy = clone(x); copy.priority = i + 1; return copy;
    });
  }
  function proposalChoiceConflicts(proposals) {
    var seen = {}, conflicts = [];
    arr(proposals).forEach(function (p, i) {
      proposalSteps(p).forEach(function (st) {
        if (st.teacherId == null) return;
        var k = st.day + ':' + st.period + ':' + st.teacherId;
        if (seen[k] != null)
          conflicts.push({ teacherId: st.teacherId, day: st.day,
            period: st.period, indexes: [seen[k], i] });
        else seen[k] = i;
      });
    });
    return conflicts;
  }
  // Chosen proposals (except `exceptIndex`) as cover events, so swap/rank
  // machinery treats those teachers as busy at that slot.
  function proposalChoiceEvents(proposals, exceptIndex, ctx) {
    ctx = ctx || {};
    var events = [];
    arr(proposals).forEach(function (p, i) {
      if (i === exceptIndex) return;
      var id = chosenTeacherOfProposal(p);
      if (id == null) return;
      if (p.swapEvent && String(id) === String(p.proposedTeacherId)) {
        var swapEv = clone(p.swapEvent);
        swapEv.proposed = true;
        events.push(swapEv);
        return;
      }
      events.push({
        id: null, date: ctx.date || p.date || null,
        weekId: ctx.weekId != null ? ctx.weekId : (p.weekId != null ? p.weekId : null),
        type: 'cover', day: p.day, period: p.period, classId: p.classId,
        subject: p.subject, absentTeacherId: p.absentTeacherId,
        coverTeacherId: id, swapWith: null, proposed: true
      });
    });
    return events;
  }
  /*
   * visualCoverCandidates(state, ctx, proposals, index)
   * For the visual (full-grid) cover view: eligible candidates for proposal
   * `index`, ranked by the current priority with anyone already chosen for
   * another class at the same slot excluded, plus every other teacher with
   * the reason they are ineligible at that slot.
   */
  function visualCoverCandidates(state, ctx, proposals, index) {
    ctx = ctx || {};
    var p = arr(proposals)[index];
    if (!p) return { eligible: [], ineligible: [] };
    var absence = absenceOf(state);
    var baseEvents = ctx.events || absence.events;
    var events = baseEvents.concat(proposalChoiceEvents(proposals, index, ctx));
    var cancellations = ctx.cancellations || absence.cancellations;
    var absentIds = arr(p.absentIds).slice();
    arr(absence.records).forEach(function (r) {
      if (r.day !== p.day || !eventMatchesCtx(r, ctx)) return;
      if (r.periods === 'all' || !arr(r.periods).length || arr(r.periods).indexOf(p.period) >= 0)
        if (absentIds.map(String).indexOf(String(r.teacherId)) < 0) absentIds.push(r.teacherId);
    });
    if (p.absentTeacherId != null && absentIds.map(String).indexOf(String(p.absentTeacherId)) < 0)
      absentIds.push(p.absentTeacherId);
    var eligible = rankSubstitutes(state, {
      date: ctx.date, weekId: ctx.weekId, day: p.day, period: p.period,
      classId: p.classId, subject: p.subject, absentIds: absentIds,
      excludeReserveTeachers: !!ctx.excludeReserveTeachers,
      events: events, cancellations: cancellations
    }).map(function (x, i) { var c = clone(x); c.priority = i + 1; return c; });
    var eligibleIds = {};
    eligible.forEach(function (x) { eligibleIds[String(x.teacherId)] = 1; });
    var taken = assignedElsewhereAtSlot(proposals, index);
    var occ = slotOccupancy(state, p.day, p.period, events, cancellations, ctx);
    var absentSet = {};
    absentIds.forEach(function (id) { absentSet[String(id)] = 1; });
    var necById = {};
    rankInternal(state, {
      date: ctx.date, weekId: ctx.weekId, day: p.day, period: p.period,
      classId: p.classId, subject: p.subject, absentIds: absentIds,
      excludeReserveTeachers: !!ctx.excludeReserveTeachers,
      events: events, cancellations: cancellations
    }, true).forEach(function (x) { necById[String(x.teacherId)] = x; });
    var ineligible = [];
    teachersOf(state).forEach(function (t) {
      if (eligibleIds[String(t.id)]) return;
      var reason;
      if (taken[String(t.id)])
        reason = 'معيّن لشعبة ' + classLabel(taken[String(t.id)].classId) + ' في الحصة نفسها';
      else if (absentSet[String(t.id)]) reason = 'غائب في هذه الحصة';
      else if (occ.busy[t.id] && occ.busy[t.id].kind === 'lesson')
        reason = 'يدرّس شعبة ' + classLabel(occ.busy[t.id].classId) + ' في هذه الحصة';
      else if (occ.busy[t.id]) reason = 'لديه احتياط/تبديل معتمد في هذه الحصة';
      else if (coverBlockReason(state, t, p.subject, p.day, p.period) === 'delegation')
        reason = 'منتدب في هذه الحصة — الانتداب مانع صريح للاحتياط';
      else if (coverBlockReason(state, t, p.subject, p.day, p.period) === 'fullDay')
        reason = 'يوم تفريغ كامل — لا احتياط في يوم التفريغ الكامل';
      else {
        // Necessity tier while a normal candidate exists: name why.
        var nec = necById[String(t.id)];
        reason = nec && nec.necessityReasons && nec.necessityReasons.length
          ? 'لا يُقترح إلا لضرورة: ' + nec.necessityReasons.join('، ')
          : 'غير مؤهل في هذه الحصة';
      }
      ineligible.push({ teacherId: t.id, name: t.name, reason: reason });
    });
    return { eligible: eligible, ineligible: ineligible };
  }


  // All teachers absent at a slot, from absence records (not only ctx).
  function absentIdsAtSlot(state, ctx, day, period) {
    ctx = ctx || {}; var ids = [], seen = {};
    function add(id){ if(id!=null && !seen[String(id)]){seen[String(id)]=1;ids.push(id);} }
    // ctx.absentIds describes the ctx slot only; it must not leak into the
    // counterpart day of a cross-day swap.
    if (ctx.day == null || (day === ctx.day && period === ctx.period))
      arr(ctx.absentIds).forEach(add);
    if (ctx.absentTeacherId != null && day === ctx.day && period === ctx.period) add(ctx.absentTeacherId);
    var slotCtx = (ctx.date && ctx.day != null &&
        Number(day) !== Number(ctx.day))
      ? Object.assign({}, ctx, { date: ctxDateForDay(ctx, day) })
      : ctx;
    absenceOf(state).records.forEach(function (r) {
      if (r.day !== day || !eventMatchesCtx(r, slotCtx)) return;
      if (r.periods === 'all' || !arr(r.periods).length || arr(r.periods).indexOf(period) >= 0) add(r.teacherId);
    });
    return ids;
  }
  function isAbsentAt(state, ctx, teacherId, day, period) {
    return absentIdsAtSlot(state, ctx, day, period).map(String).indexOf(String(teacherId)) >= 0;
  }
  /*
   * validateApprovalEvents(state, events, ctx) -> {ok, errors[]}
   * Final conflict check run at approval time (not only at proposal time):
   * duplicate teacher at a slot, absent cover teacher, teacher busy with a
   * lesson/approved event, delegation/full-free-day block, swap chain sanity.
   * Meeting/other free periods never block approval (not weekly).
   */
  function validateApprovalEvents(state, events, ctx) {
    ctx = ctx || {}; var errors = [], absence = absenceOf(state);
    var existing = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var weekId = ctx.weekId;
    if (weekId == null) arr(events).forEach(function (ev) {
      if (weekId == null && ev && ev.weekId != null) weekId = ev.weekId;
    });
    /* Date must ride along (audit 2026-12-29): without it the
       occupancy check matched by weekId only and an incoming
       cross-day swap from last week never made its teacher
       busy, so approval accepted him twice in one period. */
    var weekCtx = weekId != null
      ? { weekId: weekId,
          day: ctx.day != null ? ctx.day
            : (arr(events)[0] && arr(events)[0].day),
          period: ctx.period,
          date: ctx.date || (arr(events)[0] &&
            arr(events)[0].date) || null,
          absentIds: ctx.absentIds, absentTeacherId: ctx.absentTeacherId }
      : ctx;
    var ppd = configOf(state).periodsPerDay;
    function slotValid(day, period) {
      return isFinite(Number(day)) && isFinite(Number(period)) &&
        Math.floor(Number(day)) === Number(day) &&
        Math.floor(Number(period)) === Number(period) &&
        Number(day) >= 0 && Number(day) < CONFIG.DAYS.length &&
        Number(period) >= 1 && Number(period) <= num(ppd[Number(day)]);
    }
    function lessonAt(day, period, classId) {
      return cellsOf(state).filter(function (c) {
        return !c.formal && Number(c.day) === Number(day) &&
          Number(c.period) === Number(period) &&
          String(c.classId) === String(classId);
      })[0] || null;
    }
    function dayName(day) {
      return CONFIG.DAYS[Number(day)] || ('يوم ' + day);
    }
    var seenTeacher = {}, seenClass = {};
    arr(events).forEach(function (ev) {
      if (!ev || (ev.type !== 'cover' && ev.type !== 'swap')) {
        errors.push('حدث اعتماد غير صالح النوع');
        return;
      }
      if (!slotValid(ev.day, ev.period)) {
        errors.push('حصة غير صالحة: ' + dayName(ev.day) +
          ' الحصة ' + ev.period);
        return;
      }
      var mainLesson = lessonAt(ev.day, ev.period, ev.classId);
      if (!mainLesson) {
        errors.push('لا حصة أصلية لشعبة ' + classLabel(ev.classId) +
          ' في ' + dayName(ev.day) + ' الحصة ' + ev.period);
      } else if (String(mainLesson.teacherId) !==
          String(ev.absentTeacherId)) {
        errors.push('الحصة لمعلم آخر غير المسجل غائباً عنها');
      }
      if (!teacherById(state, ev.absentTeacherId))
        errors.push('المعلم الغائب غير موجود في البيانات');
      else if (!isAbsentAt(state, weekCtx, ev.absentTeacherId,
          ev.day, ev.period))
        errors.push(teacherName(state, ev.absentTeacherId) +
          ' ليس غائباً في ' + dayName(ev.day) + ' الحصة ' +
          ev.period + ' فلا تُغطى حصته');
      var occMain = slotOccupancy(state, ev.day, ev.period, existing,
        cancellations, weekCtx);
      if (occMain.cancelledClasses[String(ev.classId)])
        errors.push('حصة شعبة ' + classLabel(ev.classId) +
          ' ملغاة فلا تُغطى');
      if (occMain.coveredClasses[String(ev.classId)])
        errors.push('حصة شعبة ' + classLabel(ev.classId) +
          ' مغطاة معتمداً أصلاً');

      // Structural checks per event kind.
      if (ev.type === 'cover') {
        if (ev.coverTeacherId == null || ev.coverTeacherId === '')
          errors.push('حدث احتياط بلا معلم معيّن');
        else if (String(ev.coverTeacherId) ===
            String(ev.absentTeacherId))
          errors.push(teacherName(state, ev.coverTeacherId) +
            ' لا يغطي حصته بنفسه');
      } else if (arr(ev.chain).length) {
        var chain = arr(ev.chain);
        if (chain.length < 2 || chain.length > 3)
          errors.push('سلسلة تبديل ناقصة أو أطول من ثلاثة معلمين');
        if (String(chain[0].toClassId) !== String(ev.classId))
          errors.push('سلسلة التبديل لا تبدأ بحصة الغائب');
        if (String(ev.coverTeacherId) !== String(chain[0].teacherId))
          errors.push('أول السلسلة ليس معلم التغطية المسجل');
        chain.forEach(function (st, i) {
          if (!slotValid(st.day != null ? st.day : ev.day,
              st.period != null ? st.period : ev.period) ||
              Number(st.day != null ? st.day : ev.day) !== Number(ev.day) ||
              Number(st.period != null ? st.period : ev.period) !==
                Number(ev.period))
            errors.push('خطوة سلسلة في حصة غير حصة الغائب');
          var toLesson = lessonAt(ev.day, ev.period, st.toClassId);
          if (!toLesson)
            errors.push('خطوة سلسلة لحصة غير موجودة (شعبة ' +
              classLabel(st.toClassId) + ')');
          if (i === chain.length - 1) {
            if (st.fromClassId != null)
              errors.push('سلسلة تبديل ناقصة: آخرها ليس معلماً حراً');
          } else {
            if (st.fromClassId == null ||
                String(chain[i + 1].toClassId) !== String(st.fromClassId))
              errors.push('سلسلة تبديل منقطعة بين خطواتها');
            var fromLesson = lessonAt(ev.day, ev.period, st.fromClassId);
            if (!fromLesson ||
                String(fromLesson.teacherId) !== String(st.teacherId))
              errors.push('خطوة سلسلة من حصة ليست لمعلمها');
          }
          if (i > 0 && occMain.coveredClasses[String(st.toClassId)])
            errors.push('حصة شعبة ' + classLabel(st.toClassId) +
              ' في السلسلة مغطاة معتمداً أصلاً');
          if (i > 0 && occMain.cancelledClasses[String(st.toClassId)])
            errors.push('حصة شعبة ' + classLabel(st.toClassId) +
              ' في السلسلة ملغاة');
        });
        var chainIds = chain.map(function (st) {
          return String(st.teacherId);
        });
        if (chainIds.some(function (id, i) {
          return chainIds.indexOf(id) !== i;
        })) errors.push('معلم مكرر في سلسلة التبديل نفسها');
      } else if (ev.swapWith) {
        var sw = ev.swapWith;
        if (!slotValid(sw.day, sw.period))
          errors.push('حصة التبديل المقابلة غير صالحة: ' +
            dayName(sw.day) + ' الحصة ' + sw.period);
        else {
          var counterpart = lessonAt(sw.day, sw.period, sw.classId);
          if (!counterpart)
            errors.push('لا حصة مقابلة لشعبة ' +
              classLabel(sw.classId) + ' في ' + dayName(sw.day) +
              ' الحصة ' + sw.period);
          else if (String(counterpart.teacherId) !==
              String(sw.teacherId))
            errors.push('الحصة المقابلة لمعلم آخر غير المسجل');
          if (String(ev.coverTeacherId) !== String(sw.teacherId))
            errors.push('معلم التغطية ليس صاحب الحصة المقابلة');
          var occSw = slotOccupancy(state, sw.day, sw.period,
            existing, cancellations, weekCtx);
          if (occSw.coveredClasses[String(sw.classId)])
            errors.push('الحصة المقابلة مغطاة معتمداً أصلاً');
          if (occSw.cancelledClasses[String(sw.classId)])
            errors.push('الحصة المقابلة ملغاة');
          if (isAbsentAt(state, weekCtx, sw.teacherId,
              sw.day, sw.period))
            errors.push(teacherName(state, sw.teacherId) +
              ' غائب في حصته المقابلة فلا يصلح طرفاً في التبديل');
        }
      } else {
        errors.push('تبديل ناقص: لا سلسلة ولا حصة مقابلة');
      }

      // Per-step checks: existence, duplicates (teacher and
      // class slot), absence, busy, delegation/full-free-day.
      var classSlotsInEvent = {};
      eventSteps(ev).forEach(function (st) {
        var x = { id: st.teacherId, day: st.day, period: st.period,
          subject: st.subject, classId: st.classId,
          chainFrom: st.fromClassId,
          isAbsentTeacher: st.role === 'counterpart' };
        if (x.id == null || x.id === '') {
          errors.push('حدث بلا معلم معيّن'); return;
        }
        if (!teacherById(state, x.id)) {
          errors.push('معلم غير موجود في البيانات: ' + x.id);
          return;
        }
        if (!slotValid(x.day, x.period)) {
          errors.push('حصة غير صالحة: ' + dayName(x.day) +
            ' الحصة ' + x.period);
          return;
        }
        var k = x.day + ':' + x.period + ':' + x.id;
        if (seenTeacher[k])
          errors.push(teacherName(state, x.id) + ' معيّن مرتين في ' +
            dayName(x.day) + ' الحصة ' + x.period);
        seenTeacher[k] = 1;
        var ck = x.day + ':' + x.period + ':' + x.classId;
        if (!classSlotsInEvent[ck]) {
          if (seenClass[ck])
            errors.push('شعبة ' + classLabel(x.classId) +
              ' معيّن لها بديلان في ' + dayName(x.day) +
              ' الحصة ' + x.period);
          seenClass[ck] = 1;
          classSlotsInEvent[ck] = 1;
        }
        if (isAbsentAt(state, weekCtx, x.id, x.day, x.period))
          errors.push(x.isAbsentTeacher
            ? teacherName(state, x.id) +
              ' غائب أيضاً في حصة التبديل المقابلة'
            : teacherName(state, x.id) + ' غائب في ' +
              dayName(x.day) + ' الحصة ' + x.period + ' فلا يغطي');
        var occ = slotOccupancy(state, x.day, x.period, existing,
          cancellations, weekCtx);
        var busy = occ.busy[x.id];
        var ownLesson = busy && busy.kind === 'lesson' &&
          String(busy.classId) === String(x.chainFrom);
        if (busy && !ownLesson)
          errors.push(teacherName(state, x.id) + ' مشغول في ' +
            dayName(x.day) + ' الحصة ' + x.period + ' (شعبة ' +
            classLabel(busy.classId) + ')');
        var t = teacherById(state, x.id);
        var block = t && coverBlockReason(state, t, x.subject,
          x.day, x.period);
        if (block === 'delegation')
          errors.push(teacherName(state, x.id) + ' منتدب في ' +
            dayName(x.day) + ' الحصة ' + x.period + ' فلا يغطي');
        else if (block === 'fullDay')
          errors.push(teacherName(state, x.id) +
            ' في يوم تفريغ كامل ' + dayName(x.day) + ' فلا احتياط فيه');
      });
    });
    errors = errors.filter(function (e, i) {
      return errors.indexOf(e) === i;
    });
    return { ok: !errors.length, errors: errors };
  }
  /*
   * validateDutyAssignment(state, teacherId, day, periodId, placeId)
   * Manual duty pick check: period exists that day, not already in another
   * place same period, no lesson conflict, within limit / not exempt.
   */
  function validateDutyAssignment(state, teacherId, day, periodId,
      placeId, opts) {
    opts = opts || {};
    var errors = [], warnings = [], duties = dutiesOf(state);
    if (teacherId == null || teacherId === '')
      return { ok: true, errors: [], warnings: [] };
    if (!dutyPeriodTimeOf(duties.periods, state, periodId, Number(day)))
      errors.push('هذه الفترة غير موجودة في توقيت ' +
        CONFIG.DAYS[Number(day)] + ' فلا مناوبة فيها');
    var entry = dutyPlacesForPeriod(duties, periodId).filter(function (pl) {
      return String(pl.id) === String(placeId);
    })[0];
    if (!entry)
      errors.push('هذا المكان غير مهيأ في هذه الفترة فلا يُعيَّن فيه');
    else if (!entry.required)
      errors.push('العدد المطلوب في «' + entry.name + '» صفر فلا خانة للتعيين');
    dutyPlacesForPeriod(duties, periodId).forEach(function (pl) {
      var ids = (((duties.assignments[periodId] || {})[pl.id] || {})[day]) || [];
      if (ids.map(String).indexOf(String(teacherId)) < 0) return;
      if (String(pl.id) === String(placeId) &&
          opts.replacingId != null &&
          String(opts.replacingId) === String(teacherId)) return;
      errors.push(String(pl.id) === String(placeId)
        ? dutyPersonName(state, teacherId) + ' معيّن أصلاً في «' + pl.name + '» في الفترة نفسها، فلا يُختار مرتين في الخلية نفسها'
        : dutyPersonName(state, teacherId) + ' معيّن أصلاً في «' + pl.name + '» في الفترة نفسها');
    });
    // Time overlap across periods (Ramadan breaks share a slot).
    var overlap = dutyOverlapAssignment(duties, state, teacherId,
      Number(day), periodId, { periodId: periodId, placeId: placeId });
    if (overlap && !errors.length)
      errors.push(dutyPersonName(state, teacherId) + ' معيّن أصلاً في «' +
        overlap.placeName + '» (' + overlap.periodName +
        ') في وقت متداخل');
    var blockedInfo = dutyBlockedInfo(state, teacherId, Number(day),
      dutyPeriodTimeOf(duties.periods, state, periodId, Number(day)));
    if (blockedInfo)
      errors.push(dutyPersonName(state, teacherId) +
        (blockedInfo.key === 'delegation'
          ? ' منتدب في هذا الوقت فلا مناوبة فيه'
          : ' في يوم تفريغ كامل فلا مناوبة فيه'));
    else if (dutyConflict(state, teacherId, Number(day), periodId))
      errors.push(dutyPersonName(state, teacherId) +
        ' لديه حصة تتعارض زمنياً مع هذه المناوبة');
    if (entry && entry.required) {
      var curIds = (((duties.assignments[periodId] || {})[placeId] || {})[day]) || [];
      var effective = curIds.length;
      if (opts.replacingId != null &&
          curIds.map(String).indexOf(String(opts.replacingId)) >= 0 &&
          String(opts.replacingId) !== String(teacherId)) effective--;
      if (curIds.map(String).indexOf(String(teacherId)) < 0 &&
          effective >= entry.required)
        errors.push('«' + entry.name + '» ممتلئ بالعدد المطلوب (' +
          entry.required + ')');
    }
    var counts = dutyCounts(duties), limit = teacherDutyLimit(duties, teacherId);
    var already = (((duties.assignments[periodId] || {})[placeId] || {})[day] || [])
      .map(String).indexOf(String(teacherId)) >= 0;
    if (!dutyPeople(state).some(function (tc) {
          return String(tc.id) === String(teacherId); }))
      errors.push(dutyPersonName(state, teacherId) +
        ' ليس في قائمة المناوبين فلا يُعيَّن');
    if (!errors.length &&
        dutySandwichedOf(duties, state, teacherId, Number(day), periodId))
      warnings.push(dutyPersonName(state, teacherId) +
        ': حصة قبلها وبعدها — يُستبعد من مناوبة الفسحة قدر الإمكان');
    return { ok: !errors.length, errors: errors, warnings: warnings };
  }
  /*
   * validateFixedDutyAssignment(state, teacherId, periodId, placeId)
   * -> {ok, errors[], warnings[]}. Errors: roster/limit (general
   * limit and existing duties counted), same teacher in the other
   * fixed dropdown of a required-2 place, time-overlapping duty
   * any period, clashing lesson. Warnings: a day with no timing
   * (skipped), sandwiched break days (حصة قبلها وبعدها).
   */
  function validateFixedDutyAssignment(state, teacherId, periodId, placeId, opts) {
    opts = opts || {};
    var errors = [], warnings = [], duties = dutiesOf(state);
    var requiredLimit = null;
    if (teacherId == null || teacherId === '')
      return { ok: true, errors: [], warnings: [] };
    var per = duties.periods.filter(function (p) {
      return p.id === periodId;
    })[0];
    var place = duties.places.filter(function (p) {
      return String(p.id) === String(placeId);
    })[0];
    var entry = dutyPlacesForPeriod(duties, periodId).filter(function (pl) {
      return String(pl.id) === String(placeId);
    })[0];
    if (!entry)
      errors.push('هذا المكان غير مهيأ في هذه الفترة فلا مناوب دائم فيه');
    else if (!entry.required)
      errors.push('العدد المطلوب في «' + entry.name +
        '» صفر فلا مناوب دائم');
    else if (arr(entry.fixedTeacherIds).map(String)
        .indexOf(String(teacherId)) >= 0 &&
        entry.required > 0) {
      /* Length check removed 2026-12-28: with required 2 and one
         fixed name so far, picking him in the second dropdown was
         accepted here and then silently deduped away in the UI;
         the old limit-3 rejection had been masking it. */
      // Same teacher already fixed in another dropdown of this
      // place: one person cannot fill two required slots. (When
      // re-validating his own single slot, required==1 and he is
      // the only fixed name, which is fine.)
      var occurrences = arr(entry.fixedTeacherIds).filter(function (id) {
        return String(id) === String(teacherId);
      }).length;
      var ownSlot = opts.slotIndex != null &&
        String(arr(entry.fixedTeacherIds)[opts.slotIndex] || '') ===
          String(teacherId) && occurrences === 1;
      if (!ownSlot && (occurrences > 1 || entry.required > 1))
        errors.push(dutyPersonName(state, teacherId) +
          ' مناوب دائم أصلاً في «' + entry.name +
          '» فلا يُختار في المنسدلة الثانية أيضاً');
    }
    var limit = teacherDutyLimit(duties, teacherId);
    if (!dutyPeople(state).some(function (tc) {
          return String(tc.id) === String(teacherId); }))
      errors.push(dutyPersonName(state, teacherId) +
        ' ليس في قائمة المناوبين فلا يُعيَّن مناوباً دائماً في «' +
        (place ? place.name : placeId) + '»');
    var validDays = 0, sandwichedDays = [];
    for (var day = 0; day < CONFIG.DAYS.length; day++) {
      if (!dutyPeriodTimeOf(duties.periods, state, periodId, day)) {
        warnings.push(CONFIG.DAYS[day] + ': فترة «' +
          (per ? per.name : periodId) +
          '» لا توقيت لها هذا اليوم، فلن تظهر مناوبة «' +
          (place ? place.name : placeId) + '» الثابتة فيه');
        continue;
      }
      validDays++;
      if (dutySandwichedOf(duties, state, teacherId, day, periodId))
        sandwichedDays.push(CONFIG.DAYS[day]);
      var overlap = dutyOverlapAssignment(duties, state, teacherId,
        day, periodId, { periodId: periodId, placeId: placeId });
      if (overlap)
        errors.push(CONFIG.DAYS[day] + ': ' +
          dutyPersonName(state, teacherId) + ' معيّن أصلاً في «' +
          overlap.placeName + '» (' + overlap.periodName +
          ') في وقت متداخل');
      // Fixed in another place whose period overlaps this one,
      // even if materialisation has not placed him there.
      duties.periods.forEach(function (otherPer) {
        var a = dutyPeriodTimeOf(duties.periods, state, periodId, day);
        var b = dutyPeriodTimeOf(duties.periods, state, otherPer.id, day);
        if (!a || !b || !intervalsOverlap(a, b)) return;
        dutyPlacesForPeriod(duties, otherPer.id).forEach(function (pl) {
          if (otherPer.id === periodId &&
              String(pl.id) === String(placeId)) return;
          if (arr(pl.fixedTeacherIds).map(String)
              .indexOf(String(teacherId)) >= 0 &&
              !errors.some(function (e) {
                return e.indexOf(pl.name) >= 0 &&
                  e.indexOf(CONFIG.DAYS[day]) === 0;
              }))
            errors.push(CONFIG.DAYS[day] + ': ' +
              dutyPersonName(state, teacherId) +
              ' مناوب دائم أصلاً في «' + pl.name +
              '» في وقت متداخل');
        });
      });
      var fixedBlocked = dutyBlockedInfo(state, teacherId, day,
        dutyPeriodTimeOf(duties.periods, state, periodId, day));
      if (fixedBlocked)
        errors.push(CONFIG.DAYS[day] + ': ' +
          dutyPersonName(state, teacherId) +
          (fixedBlocked.key === 'delegation'
            ? ' منتدب في هذا الوقت فلا يكون مناوباً دائماً فيه'
            : ' في يوم تفريغ كامل فلا يكون مناوباً دائماً فيه'));
      else if (dutyConflict(state, teacherId, day, periodId))
        errors.push(CONFIG.DAYS[day] + ': ' +
          dutyPersonName(state, teacherId) +
          ' لديه حصة تتعارض زمنياً مع مناوبة «' +
          (place ? place.name : placeId) + '» الثابتة');
    }
    if (sandwichedDays.length)
      warnings.push(dutyPersonName(state, teacherId) +
        ': حصة قبلها وبعدها في ' + sandwichedDays.join('، ') +
        ' — تحذير فقط، يُستبعد قدر الإمكان');
    return { ok: !errors.length, errors: errors, warnings: warnings,
      requiredLimit: null };
  }
  // Draft write guard: refuse to overwrite a draft newer than the one this
  // tab based its state on (another tab saved in between).
  function draftWriteDecision(existingSavedAt, baseSavedAt) {
    if (!existingSavedAt) return { ok: true };
    if (!baseSavedAt) return { ok: false, reason: 'newer-draft' };
    return new Date(existingSavedAt) > new Date(baseSavedAt)
      ? { ok: false, reason: 'newer-draft' } : { ok: true };
  }
  // Print fit: font px so `rows` rows fit one landscape page.
  function printFitFontPx(rows, size) {
    var usable = (size === 'A3' ? 980 : 600); // px after header/margins, approx
    var rowH = usable / Math.max(1, rows + 1);
    return Math.max(4.5, Math.min(11, Math.floor(rowH * 0.52 * 10) / 10));
  }

  // ---------- swaps ----------
  function absentPeriodsFor(state, ctx, teacherId, day) {
    // returns 'all', a Set-like object of periods, or null when unknown
    var records = absenceOf(state).records.filter(function (r) {
      return String(r.teacherId) === String(teacherId) && r.day === day && eventMatchesCtx(r, ctx);
    });
    if (!records.length) return null;
    var set = {};
    for (var i = 0; i < records.length; i++) {
      if (records[i].periods === 'all' || !arr(records[i].periods).length) return 'all';
      arr(records[i].periods).forEach(function (p) { set[p] = 1; });
    }
    return set;
  }
  function swapProposal(state, ctx, mode, coverTeacherId, swapWith, chain, reason, necessity) {
    var event = {
      id: null, date: ctx.date || null, weekId: ctx.weekId != null ? ctx.weekId : null,
      type: 'swap', day: ctx.day, period: ctx.period, classId: ctx.classId,
      subject: ctx.subject, absentTeacherId: ctx.absentTeacherId,
      coverTeacherId: coverTeacherId, swapWith: swapWith || null
    };
    if (chain) event.chain = chain;
    return {
      ok: true, type: 'swap', mode: mode,
      date: ctx.date || null, weekId: ctx.weekId != null ? ctx.weekId : null,
      day: ctx.day, period: ctx.period, classId: ctx.classId, subject: ctx.subject,
      absentTeacherId: ctx.absentTeacherId, coverTeacherId: coverTeacherId,
      swapWith: swapWith || null, chain: chain || null, event: event,
      reason: reason,
      exceptional: !!(necessity && necessity.exceptional),
      necessityReasons: (necessity && necessity.necessityReasons) || []
    };
  }
  function noSwap(reason) { return { ok: false, proposal: null, reason: reason }; }

  /*
   * proposeSwap(state, ctx) — smart same-day swap, chain of at most 3 teachers.
   * Either a direct exchange (only when the absent teacher is known to be
   * present at another period that day: single-period absence) or a chain at
   * the absent slot: B (busy) takes the absent lesson, C takes B's lesson,
   * optionally D takes C's lesson. Returns a proposal {ok:true,...,event}
   * or {ok:false, proposal:null, reason}.
   */
  /* Swap scope: in العرض المختصر (Mahmoud 2026-12-28) the
     UI offers only the same section, or one of the absent
     teacher's own sections — نفس الصف / نفس المرحلة / عام
     were removed from the interface and an old saved scope
     falls back there. The core keeps the legacy scopes for
     callers that name them explicitly; differentSection is
     the explicit الجدول كامل choice he named there. */
  function swapScopeAllows(ctx, classId, state, partnerTeacherId) {
    var scope = ctx && ctx.swapScope;
    if (!scope || scope === 'general') return true;
    if (scope === 'section')
      return String(classId) === String(ctx.classId);
    if (scope === 'differentSection')
      return String(classId) !== String(ctx.classId);
    if (scope === 'teacherClasses') {
      /* The two swapped sections come from the affected
         teachers' classes (Mahmoud 2026-12-28): the partner
         lesson's section is one the absent teacher teaches,
         or the absent lesson's section is one the partner
         teaches. Same-section is its own scope above. */
      var t = state && ctx.absentTeacherId != null
        ? teacherById(state, ctx.absentTeacherId) : null;
      var mine = t ? arr(t.classes).map(String)
        : arr(ctx.absentTeacherClasses).map(String);
      if (!mine.length) mine = [String(ctx.classId)];
      if (mine.indexOf(String(classId)) >= 0) return true;
      var partner = state && partnerTeacherId != null
        ? teacherById(state, partnerTeacherId) : null;
      return !!(partner && arr(partner.classes).map(String)
        .indexOf(String(ctx.classId)) >= 0);
    }
    var g = String(classId == null ? '' : classId).charAt(0);
    var myGrade = String(ctx.classId == null ? '' : ctx.classId)
      .charAt(0);
    if (!g || !myGrade) return true;
    if (scope === 'grade') return g === myGrade;
    if (scope === 'band')
      return (g <= '6') === (myGrade <= '6');
    return true;
  }
  function proposeSwap(state, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var absentIds = absentIdsAtSlot(state, ctx, ctx.day, ctx.period);
    var occ = slotOccupancy(state, ctx.day, ctx.period, events, cancellations, ctx);

    // Absent the whole day (Mahmoud 2026-12-28): no same-day
    // swap at all — he is not there to take anything back that
    // day. Distribution or a cross-day swap only, with the
    // reason named so the UI warns instead of accepting.
    var absentPeriods = ctx.absentAllDay ? 'all' : absentPeriodsFor(state, ctx, ctx.absentTeacherId, ctx.day);
    if (absentPeriods === 'all')
      return noSwap('المعلم غائب اليوم كاملاً؛ لا تبديل في نفس اليوم. اختر توزيعاً أو تبديلاً ليوم آخر.');
    // 1) Direct same-day exchange when absent teacher is present later/earlier.
    var exchangeKnown = absentPeriods && absentPeriods !== 'all';
    if (exchangeKnown || ctx.allowSameDayExchange) {
      var freeNow = rankInternal(state, {
        date: ctx.date, weekId: ctx.weekId, day: ctx.day, period: ctx.period,
        classId: ctx.classId, subject: ctx.subject, absentIds: absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: events, cancellations: cancellations
      }, true);
      freeNow = freeNow.filter(function (x) { return !x.isGroupTeacher; });
      for (var fi = 0; fi < freeNow.length; fi++) {
        var bId = freeNow[fi].teacherId;
        var bLessons = cellsOf(state).filter(function (c) {
          return c.day === ctx.day && !c.formal && String(c.teacherId) === String(bId) && c.period !== ctx.period;
        });
        for (var li = 0; li < bLessons.length; li++) {
          var bl = bLessons[li];
          if (absentPeriods && absentPeriods !== 'all' && absentPeriods[bl.period]) continue;
          var occT = slotOccupancy(state, ctx.day, bl.period, events, cancellations, ctx);
          if (occT.busy[ctx.absentTeacherId]) continue;
          if (!swapScopeAllows(ctx, bl.classId, state, bId)) continue;
          if (occT.cancelledClasses[String(bl.classId)]) continue;
          if (occT.coveredClasses[String(bl.classId)]) continue;
          if (isAbsentAt(state, ctx, bId, ctx.day, bl.period)) continue;
          var absentTeacher = teacherById(state, ctx.absentTeacherId);
          if (isCoverBlocked(state, absentTeacher, bl.subject, ctx.day, bl.period)) continue;
          var swapWith = { teacherId: bId, day: ctx.day, period: bl.period, classId: bl.classId, subject: bl.subject };
          return swapProposal(state, ctx, 'same-day-exchange', bId, swapWith, null,
            teacherName(state, bId) + ' يغطي حصة ' + CONFIG.DAYS[ctx.day] + ' ' + ctx.period +
            '، و' + teacherName(state, ctx.absentTeacherId) + ' يغطي حصته في الحصة ' + bl.period + ' من اليوم نفسه',
            freeNow[fi]);
        }
      }
    }

    // 2) Chain at the absent slot (max 3 covering teachers).
    function chainFairness(t) {
      return coversThisWeek(state, t.id, ctx.weekId, events) * 4 +
        coversInMonth(state, t.id, ctx.date, events) * 2;
    }
    var busyTeachers = teachersOf(state).filter(function (t) {
      var b = occ.busy[t.id];
      return b && b.kind === 'lesson' && !isGroupTeacher(t) &&
        !(ctx.excludeReserveTeachers &&
          teacherTypeOf(t) === 'reserve') &&
        absentIds.map(String).indexOf(String(t.id)) < 0 &&
        String(b.classId) !== String(ctx.classId) &&
        swapScopeAllows(ctx, b.classId, state, t.id) &&
        !occ.coveredClasses[String(b.classId)] &&
        !occ.cancelledClasses[String(b.classId)] &&
        !isCoverBlocked(state, t, ctx.subject, ctx.day, ctx.period);
    }).sort(function (a, b) {
      var sa = teacherHasSubject(a, ctx.subject) ? 0 : 1;
      var sb = teacherHasSubject(b, ctx.subject) ? 0 : 1;
      return sa - sb || (chainFairness(a) - chainFairness(b)) ||
        String(a.name).localeCompare(String(b.name));
    });
    function freeFor(classId, subject, excludeIds) {
      return rankInternal(state, {
        date: ctx.date, weekId: ctx.weekId, day: ctx.day, period: ctx.period,
        classId: classId, subject: subject, absentIds: absentIds.concat(excludeIds),
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: events, cancellations: cancellations
      }, true).filter(function (x) { return !x.isGroupTeacher; });
    }
    for (var bi = 0; bi < busyTeachers.length; bi++) {
      var B = busyTeachers[bi], bLesson = occ.busy[B.id];
      var cands = freeFor(bLesson.classId, bLesson.subject, [B.id]);
      if (cands.length) {
        var C = cands[0];
        var chain2 = [
          { teacherId: B.id, fromClassId: bLesson.classId, fromSubject: bLesson.subject, toClassId: ctx.classId, toSubject: ctx.subject, day: ctx.day, period: ctx.period },
          { teacherId: C.teacherId, fromClassId: null, fromSubject: null, toClassId: bLesson.classId, toSubject: bLesson.subject, day: ctx.day, period: ctx.period }
        ];
        return swapProposal(state, ctx, 'chain', B.id, null, chain2,
          'سلسلة تبديل: ' + B.name + ' يغطي حصة الغائب، و' + teacherName(state, C.teacherId) + ' يغطي حصة ' + B.name,
          C);
      }
    }
    for (var bj = 0; bj < busyTeachers.length; bj++) {
      var B2 = busyTeachers[bj], b2Lesson = occ.busy[B2.id];
      var midTeachers = teachersOf(state).filter(function (t) {
        var b = occ.busy[t.id];
        return b && b.kind === 'lesson' && !isGroupTeacher(t) &&
          !(ctx.excludeReserveTeachers &&
            teacherTypeOf(t) === 'reserve') &&
          String(t.id) !== String(B2.id) &&
          absentIds.map(String).indexOf(String(t.id)) < 0 &&
          String(b.classId) !== String(ctx.classId) && String(b.classId) !== String(b2Lesson.classId) &&
          swapScopeAllows(ctx, b.classId, state, t.id) &&
          !occ.coveredClasses[String(b.classId)] &&
          !occ.cancelledClasses[String(b.classId)] &&
          !isCoverBlocked(state, t, b2Lesson.subject, ctx.day, ctx.period);
      }).sort(function (a, b) {
        return (chainFairness(a) - chainFairness(b)) ||
          String(a.name).localeCompare(String(b.name));
      });
      for (var mi = 0; mi < midTeachers.length; mi++) {
        var M = midTeachers[mi], mLesson = occ.busy[M.id];
        var dCands = freeFor(mLesson.classId, mLesson.subject, [B2.id, M.id]);
        if (!dCands.length) continue;
        var D = dCands[0];
        var chain3 = [
          { teacherId: B2.id, fromClassId: b2Lesson.classId, fromSubject: b2Lesson.subject, toClassId: ctx.classId, toSubject: ctx.subject, day: ctx.day, period: ctx.period },
          { teacherId: M.id, fromClassId: mLesson.classId, fromSubject: mLesson.subject, toClassId: b2Lesson.classId, toSubject: b2Lesson.subject, day: ctx.day, period: ctx.period },
          { teacherId: D.teacherId, fromClassId: null, fromSubject: null, toClassId: mLesson.classId, toSubject: mLesson.subject, day: ctx.day, period: ctx.period }
        ];
        return swapProposal(state, ctx, 'chain', B2.id, null, chain3,
          'سلسلة تبديل من ثلاثة معلمين: ' + B2.name + ' ← ' + M.name + ' ← ' + teacherName(state, D.teacherId),
          D);
      }
    }
    return noSwap('لا يوجد تبديل ذكي ممكن في اليوم نفسه بسلسلة لا تتجاوز ثلاثة معلمين');
  }

  /*
   * proposeCrossDaySwap(state, ctx) — B (free at the absent slot) teaches the
   * absent lesson; the absent teacher teaches one of B's lessons on another
   * day of the same week. Same proposal shape as proposeSwap.
   */
  function proposeCrossDaySwap(state, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var absentIds = absentIdsAtSlot(state, ctx, ctx.day, ctx.period);
    var freeNow = rankInternal(state, {
      date: ctx.date, weekId: ctx.weekId, day: ctx.day, period: ctx.period,
      classId: ctx.classId, subject: ctx.subject, absentIds: absentIds,
      excludeReserveTeachers: !!ctx.excludeReserveTeachers,
      events: events, cancellations: cancellations
    }, true);
    var absentTeacher = teacherById(state, ctx.absentTeacherId);
    var best = null;
    freeNow = freeNow.filter(function (x) { return !x.isGroupTeacher; });
    freeNow.forEach(function (cand, candIdx) {
      cellsOf(state).forEach(function (c) {
        if (c.formal || String(c.teacherId) !== String(cand.teacherId) || c.day === ctx.day) return;
        if (!swapScopeAllows(ctx, c.classId, state, cand.teacherId)) return;
        var occT = slotOccupancy(state, c.day, c.period, events, cancellations, { weekId: ctx.weekId });
        if (occT.busy[ctx.absentTeacherId]) return;
        if (occT.cancelledClasses[String(c.classId)]) return;
        if (occT.coveredClasses[String(c.classId)]) return;
        if (isAbsentAt(state, { weekId: ctx.weekId },
            cand.teacherId, c.day, c.period)) return;
        if (isCoverBlocked(state, absentTeacher, c.subject, c.day, c.period)) return;
        var absentThatDay = absentPeriodsFor(state, { weekId: ctx.weekId }, ctx.absentTeacherId, c.day);
        if (absentThatDay === 'all' || (absentThatDay && absentThatDay[c.period])) return;
        // Full 5-school-day cycle: Tuesday may roll to next
        // Monday; nearer in the cycle is preferred.
        var cycleSteps = (c.day - ctx.day + 5) % 5 || 5;
        var score = candIdx * 10 + cycleSteps
          + (teacherHasSubject(absentTeacher, c.subject) ? 0 : 5)
          + (cand.exceptional ? 50 : 0);
        if (!best || score < best.score) best = { score: score, cand: cand, lesson: c };
      });
    });
    if (!best) return noSwap('لا يوجد تبديل ممكن مع حصة في دورة خمسة أيام دوام');
    var swapWith = { teacherId: best.cand.teacherId, day: best.lesson.day, period: best.lesson.period, classId: best.lesson.classId, subject: best.lesson.subject };
    return swapProposal(state, ctx, 'cross-day', best.cand.teacherId, swapWith, null,
      teacherName(state, best.cand.teacherId) + ' يغطي حصة ' + CONFIG.DAYS[ctx.day] + ' ' + ctx.period +
      '، و' + teacherName(state, ctx.absentTeacherId) + ' يغطي حصته يوم ' +
      CONFIG.DAYS[best.lesson.day] +
      (best.lesson.day <= ctx.day ? ' القادم' : '') +
      ' حصة ' + best.lesson.period,
      best.cand);
  }

  // ---------- reshape day (إعادة تشكيل اليوم) ----------
  function fairnessMetric(state, weekId, events, proposals, date) {
    var assigned = {}, unassigned = 0;
    proposals.forEach(function (p) {
      if (p.proposedTeacherId != null || p.teacherId != null) {
        var id = p.proposedTeacherId != null ? p.proposedTeacherId : p.teacherId;
        assigned[id] = (assigned[id] || 0) + 1;
      } else unassigned++;
    });
    var metric = unassigned * 10000;
    teachersOf(state).forEach(function (t) {
      var total = coversThisWeek(state, t.id, weekId, events) +
        coversInMonth(state, t.id, date, events) / 2 + (assigned[t.id] || 0);
      metric += total * total;
    });
    return metric;
  }
  // Min-cost max-flow (Bellman-Ford augmentations; graphs here are tiny).
  function minCostFlow(nodeCount, edges, source, sink) {
    var graph = [];
    for (var i = 0; i < nodeCount; i++) graph.push([]);
    function addEdge(u, v, cap, cost, tag) {
      graph[u].push({ to: v, cap: cap, cost: cost, rev: graph[v].length, tag: tag || null, flow: 0 });
      graph[v].push({ to: u, cap: 0, cost: -cost, rev: graph[u].length - 1, tag: null, flow: 0 });
    }
    edges.forEach(function (e) { addEdge(e.u, e.v, e.cap, e.cost, e.tag); });
    var flow = 0;
    while (true) {
      var dist = [], prevNode = [], prevEdge = [];
      for (var j = 0; j < nodeCount; j++) { dist.push(Infinity); prevNode.push(-1); prevEdge.push(-1); }
      dist[source] = 0;
      for (var iter = 0; iter < nodeCount; iter++) {
        var updated = false;
        for (var u = 0; u < nodeCount; u++) {
          if (dist[u] === Infinity) continue;
          for (var ei = 0; ei < graph[u].length; ei++) {
            var e = graph[u][ei];
            if (e.cap > 0 && dist[u] + e.cost < dist[e.to] - 1e-9) {
              dist[e.to] = dist[u] + e.cost; prevNode[e.to] = u; prevEdge[e.to] = ei; updated = true;
            }
          }
        }
        if (!updated) break;
      }
      if (dist[sink] === Infinity) break;
      var v = sink;
      while (v !== source) {
        var edge = graph[prevNode[v]][prevEdge[v]];
        edge.cap -= 1; edge.flow += 1;
        var rev = graph[v][edge.rev];
        rev.cap += 1; rev.flow -= 1;
        v = prevNode[v];
      }
      flow++;
    }
    var used = [];
    graph.forEach(function (list) {
      list.forEach(function (e) { if (e.tag && e.flow > 0) used.push(e.tag); });
    });
    return { flow: flow, used: used };
  }
  /*
   * reshapeDay(state, ctx) ctx {date,weekId,day}
   * Jointly reassigns the day's cover needs (min-cost flow with convex
   * per-teacher costs) for a fairer spread than sequential greedy proposals.
   * Returns {proposals, fairnessBefore, fairnessAfter, metric} where the
   * metric is sum of squared (weekly + half monthly covers) over all teachers
   * (+10000 per unassigned need); lower is fairer. Never worse than greedy.
   */
  function reshapeDay(state, ctx) {
    ctx = ctx || {};
    var absence = absenceOf(state);
    var events = ctx.events || absence.events;
    var cancellations = ctx.cancellations || absence.cancellations;
    var greedy = proposeCovers(state, ctx);
    var before = fairnessMetric(state, ctx.weekId, events, greedy, ctx.date);
    var collected = collectCoverNeeds(state, ctx);
    var needs = collected.needs;
    if (!needs.length)
      return { proposals: [], fairnessBefore: before, fairnessAfter: before, metric: 'sum of squared (weekly + half monthly) covers per teacher (lower is fairer)' };

    var teacherIds = teachersOf(state).map(function (t) { return t.id; });
    // node layout: 0 source, 1..N needs, then teacher-period nodes, teacher nodes, sink
    var tpIndex = {}, next = 1 + needs.length;
    var candPerNeed = needs.map(function (need) {
      var cands = rankInternal(state, {
        date: ctx.date, weekId: ctx.weekId, day: need.day, period: need.period,
        classId: need.classId, subject: need.subject, absentIds: need.absentIds,
        excludeReserveTeachers: !!ctx.excludeReserveTeachers,
        events: events, cancellations: cancellations
      }, true);
      cands = cands.filter(function (c) { return !c.isGroupTeacher; });
      cands.forEach(function (c) {
        var k = c.teacherId + '|' + need.period;
        if (tpIndex[k] == null) tpIndex[k] = next++;
      });
      return cands;
    });
    var teacherNode = {};
    teacherIds.forEach(function (id) { teacherNode[id] = next++; });
    var sink = next++;
    var edges = [];
    needs.forEach(function (need, i) { edges.push({ u: 0, v: 1 + i, cap: 1, cost: 0 }); });
    needs.forEach(function (need, i) {
      candPerNeed[i].forEach(function (c) {
        // Group teachers last, reserve after subject teachers —
        // the same tiers rankInternal sorts by (Claude review item
        // 8, verified: reshape sent 60/117 picks to group teachers
        // because their zero load looked «fairest» to the flow).
        var pref = (c.cancelledPriority ? -1000 : 0) + (c.subjectMatch ? -3 : 0) +
          (c.exceptional ? 500 : 0) + (c.fairScore || 0) * 0.1 +
          (c.isGroupTeacher ? 1000 : 0) +
          (c.isReserveTeacher ? 300 : 0);
        edges.push({
          u: 1 + i, v: tpIndex[c.teacherId + '|' + need.period], cap: 1, cost: pref,
          tag: { needIndex: i, teacherId: c.teacherId, exceptional: c.exceptional, reason: c.reason }
        });
      });
    });
    Object.keys(tpIndex).forEach(function (k) {
      var tid = k.split('|')[0];
      // teacher ids may contain '|' in theory; recover by matching known ids
      teacherIds.forEach(function (id) { if (k.indexOf(String(id) + '|') === 0) tid = id; });
      edges.push({ u: tpIndex[k], v: teacherNode[tid], cap: 1, cost: 0 });
    });
    teacherIds.forEach(function (id) {
      var base = coversThisWeek(state, id, ctx.weekId, events);
      for (var k = 1; k <= needs.length; k++) {
        var inc = (base + k) * (base + k) - (base + k - 1) * (base + k - 1);
        edges.push({ u: teacherNode[id], v: sink, cap: 1, cost: inc * 10 });
      }
    });
    var result = minCostFlow(sink + 1, edges, 0, sink);
    var chosen = {};
    result.used.forEach(function (tag) { chosen[tag.needIndex] = tag; });
    var proposals = needs.map(function (need, i) {
      var tag = chosen[i];
      return {
        date: need.date, weekId: need.weekId, day: need.day, period: need.period,
        classId: need.classId, subject: need.subject, absentTeacherId: need.absentTeacherId,
        absentIds: need.absentIds, substitutes: rankSubstitutes(state, {
          date: ctx.date, weekId: ctx.weekId, day: need.day, period: need.period,
          classId: need.classId, subject: need.subject, absentIds: need.absentIds,
          excludeReserveTeachers: !!ctx.excludeReserveTeachers,
          events: events, cancellations: cancellations
        }),
        proposedTeacherId: tag ? tag.teacherId : null,
        exceptional: tag ? !!tag.exceptional : false,
        needsDecision: !tag,
        reason: tag ? tag.reason : 'لا يوجد بديل صالح — تحتاج قرارًا'
      };
    });
    proposals = refreshProposalSubstitutes(state, proposals, ctx);
    var after = fairnessMetric(state, ctx.weekId, events, proposals, ctx.date);
    if (after > before) { proposals = greedy; after = before; }
    return {
      proposals: proposals, fairnessBefore: before, fairnessAfter: after,
      metric: 'sum of squared (weekly + half monthly) covers per teacher (lower is fairer)'
    };
  }

  // ---------- reports & day view ----------
  function rangeInRange(ev, range) {
    range = range || {};
    if (range.fromDate || range.toDate) {
      if (!ev.date) return false;
      if (range.fromDate && String(ev.date) < String(range.fromDate)) return false;
      if (range.toDate && String(ev.date) > String(range.toDate)) return false;
      return true;
    }
    return weekInRange(ev.weekId,
      range.fromWeek != null ? range.fromWeek : range.from,
      range.toWeek != null ? range.toWeek : range.to);
  }
  function weekInRange(weekId, fromWeek, toWeek) {
    if (weekId == null) return fromWeek == null && toWeek == null;
    if (fromWeek != null && String(weekId) < String(fromWeek)) return false;
    if (toWeek != null && String(weekId) > String(toWeek)) return false;
    return true;
  }
  /*
   * coverReport(state, {fromWeek,toWeek}) ->
   * {byTeacher:{id:{teacherId,name,coversGiven,coversReceived,swaps,cancels}},
   *  teachers:[...], totals:{covers,swaps,cancels}}
   * A swap counts once (per participating teacher and once in totals),
   * never once per affected day. Cancels are distinct from covers and are
   * de-duplicated between cancel events and cancellation records.
   */
  /* A lesson cancelled after its cover was approved (Mahmoud
     2026-12-27: period 8 cancelled for the whole school) must not
     keep counting as covered: the cover event stays stored (so
     un-cancelling restores it) but reports and day view treat the
     lesson as cancelled, never as covered. */
  function lessonCancelled(absence, date, weekId, day, period, classId) {
    return arr(absence && absence.cancellations).some(function (cn) {
      if (date && cn.date) { if (cn.date !== date) return false; }
      else if (weekId != null && cn.weekId != null &&
          String(cn.weekId) !== String(weekId)) return false;
      return Number(cn.day) === Number(day) &&
        String(cn.classId) === String(classId) &&
        arr(cn.periods).map(Number).indexOf(Number(period)) >= 0;
    });
  }
  function coverReport(state, range) {
    range = range || {};
    var fromWeek = range.fromWeek != null ? range.fromWeek : range.from;
    var toWeek = range.toWeek != null ? range.toWeek : range.to;
    // Period by dates (Mahmoud 2026-12-27): from/to date fields or
    // a preset dropdown, never weekId text boxes. Date range wins
    // when present; week range stays for old callers/tests.
    var fromDate = range.fromDate || null;
    var toDate = range.toDate || null;
    function inRange(ev) { return rangeInRange(ev, range); }
    var loads = teacherLoads(state);
    var byTeacher = {};
    teachersOf(state).forEach(function (t) {
      byTeacher[t.id] = { teacherId: t.id, name: t.name,
        baseLoad: loads[t.id] ? loads[t.id].total : 0,
        coversGiven: 0, coversReceived: 0, swaps: 0, cancels: 0 };
    });
    function ensure(id) {
      if (id == null) return null;
      if (!byTeacher[id]) byTeacher[id] = { teacherId: id, name: teacherName(state, id),
        baseLoad: loads[id] ? loads[id].total : 0,
        coversGiven: 0, coversReceived: 0, swaps: 0, cancels: 0 };
      return byTeacher[id];
    }
    var totals = { covers: 0, swaps: 0, cancels: 0 };
    var cancelKeys = {};
    var absence = absenceOf(state);
    absence.events.forEach(function (ev) {
      if (!inRange(ev)) return;
      if ((ev.type === 'cover' || ev.type === 'swap') &&
          lessonCancelled(absence, ev.date, ev.weekId, ev.day,
            ev.period, ev.classId)) return;
      if (ev.type === 'cover') {
        totals.covers++;
        var g = ensure(ev.coverTeacherId); if (g) g.coversGiven++;
        var r = ensure(ev.absentTeacherId); if (r) r.coversReceived++;
      } else if (ev.type === 'swap') {
        totals.swaps++;
        var participants = {};
        if (ev.absentTeacherId != null) participants[ev.absentTeacherId] = 1;
        var coverId = ev.coverTeacherId != null ? ev.coverTeacherId : (ev.swapWith && ev.swapWith.teacherId);
        if (coverId != null) participants[coverId] = 1;
        arr(ev.chain).forEach(function (s) { if (s.teacherId != null) participants[s.teacherId] = 1; });
        Object.keys(participants).forEach(function (id) { var p = ensure(id); if (p) p.swaps++; });
        // Chain final carries the extra lesson: coversGiven too.
        var credit = coverCreditTeacherId(ev);
        if (credit != null) { var g2 = ensure(credit); if (g2) g2.coversGiven++; }
      } else if (ev.type === 'cancel') {
        var k = [ev.weekId || ev.date || '', ev.day, ev.period, ev.classId].join('|');
        if (cancelKeys[k]) return;
        cancelKeys[k] = 1; totals.cancels++;
        var t = ev.absentTeacherId;
        if (t == null) {
          var lesson = cellsOf(state).filter(function (c) {
            return c.day === ev.day && c.period === ev.period && String(c.classId) === String(ev.classId) && !c.formal;
          })[0];
          t = lesson && lesson.teacherId;
        }
        var row = ensure(t); if (row) row.cancels++;
      }
    });
    absence.cancellations.forEach(function (cn) {
      if (!inRange(cn)) return;
      arr(cn.periods).forEach(function (period) {
        var k = [cn.weekId || cn.date || '', cn.day, period, cn.classId].join('|');
        if (cancelKeys[k]) return;
        cancelKeys[k] = 1; totals.cancels++;
        var lesson = cellsOf(state).filter(function (c) {
          return c.day === cn.day && c.period === period && String(c.classId) === String(cn.classId) && !c.formal;
        })[0];
        var row = lesson && ensure(lesson.teacherId);
        if (row) row.cancels++;
      });
    });
    // Net and result (Mahmoud 2026-12-27): load 20, covered 5,
    // covered-for 2 -> net +3, result 23 with his timetable.
    Object.keys(byTeacher).forEach(function (id) {
      var row = byTeacher[id];
      row.net = row.coversGiven - row.coversReceived;
      row.resultLoad = row.baseLoad + row.net;
    });
    return { byTeacher: byTeacher, teachers: Object.keys(byTeacher).map(function (id) { return byTeacher[id]; }), totals: totals };
  }

  /*
   * dayView(state, day, events) -> rows for that day:
   * [{day,period,classId,subject,teacherId(effective),originalTeacherId,
   *   status:'normal'|'cover'|'swap'|'cancel'|'formal',coverTeacherId,
   *   absentTeacherId,note}]
   * A cross-day swap annotates both the source day and the destination day.
   * When events is omitted, state.absence events/cancellations are used.
   */
  function dayView(state, day, events) {
    var absence = absenceOf(state);
    var useStateAbsence = events == null;
    events = arr(useStateAbsence ? absence.events : events);
    var rows = {};
    function rowFor(c) {
      var k = key3(c.day, c.period, c.classId) + (c.formal ? '|f' + c.teacherId : '');
      if (!rows[k]) {
        rows[k] = {
          day: c.day, period: c.period, classId: c.classId, subject: c.subject,
          teacherId: c.teacherId, originalTeacherId: c.teacherId,
          status: c.formal ? 'formal' : 'normal', formal: !!c.formal,
          coverTeacherId: null, absentTeacherId: null, note: c.formal ? 'حصة مجموعة (شكلية)' : ''
        };
      }
      return rows[k];
    }
    cellsOf(state).filter(function (c) { return c.day === day; }).forEach(rowFor);
    formalCells(state).filter(function (c) { return c.day === day; }).forEach(rowFor);
    function findRow(period, classId) {
      return rows[key3(day, period, classId)] || null;
    }
    events.forEach(function (ev) {
      if (ev.type === 'cover' && ev.day === day) {
        var r = findRow(ev.period, ev.classId); if (!r) return;
        r.status = 'cover'; r.coverTeacherId = ev.coverTeacherId;
        r.absentTeacherId = ev.absentTeacherId; r.teacherId = ev.coverTeacherId;
        r.note = 'احتياط: ' + teacherName(state, ev.coverTeacherId) + ' بدلًا من ' + teacherName(state, ev.absentTeacherId);
      } else if (ev.type === 'cancel' && ev.day === day) {
        var rc = findRow(ev.period, ev.classId); if (!rc) return;
        rc.status = 'cancel'; rc.absentTeacherId = ev.absentTeacherId || rc.originalTeacherId;
        rc.note = 'حصة ملغاة';
      } else if (ev.type === 'swap') {
        var coverId = ev.coverTeacherId != null ? ev.coverTeacherId : (ev.swapWith && ev.swapWith.teacherId);
        if (ev.day === day) {
          var rs = findRow(ev.period, ev.classId);
          if (rs) {
            rs.status = 'swap'; rs.coverTeacherId = coverId;
            rs.absentTeacherId = ev.absentTeacherId; rs.teacherId = coverId;
            rs.note = 'تبديل: ' + teacherName(state, coverId) + ' يغطي حصة ' + teacherName(state, ev.absentTeacherId) +
              (ev.swapWith ? ' مقابل حصته يوم ' + CONFIG.DAYS[ev.swapWith.day] + ' حصة ' + ev.swapWith.period : '');
          }
          arr(ev.chain).forEach(function (step) {
            var rch = findRow(step.period != null ? step.period : ev.period,
              step.toClassId);
            if (rch && String(step.teacherId) !== String(coverId)) {
              rch.status = 'swap'; rch.coverTeacherId = step.teacherId; rch.teacherId = step.teacherId;
              rch.note = 'تبديل (سلسلة): ' + teacherName(state, step.teacherId) + ' يغطي هذه الحصة';
            }
          });
        }
        if (ev.swapWith && ev.swapWith.day === day) {
          var rd = findRow(ev.swapWith.period, ev.swapWith.classId);
          if (rd) {
            rd.status = 'swap'; rd.coverTeacherId = ev.absentTeacherId;
            rd.absentTeacherId = ev.swapWith.teacherId; rd.teacherId = ev.absentTeacherId;
            rd.note = 'تبديل: ' + teacherName(state, ev.absentTeacherId) + ' يغطي حصة ' +
              teacherName(state, ev.swapWith.teacherId) + ' مقابل تغطية حصته يوم ' +
              CONFIG.DAYS[ev.day] + ' حصة ' + ev.period;
          }
        }
      }
    });
    if (useStateAbsence) {
      absence.cancellations.forEach(function (cn) {
        if (cn.day !== day) return;
        arr(cn.periods).forEach(function (period) {
          var r = findRow(period, cn.classId);
          if (r && !r.formal) {
            r.status = 'cancel'; r.note = 'حصة ملغاة';
            r.coverTeacherId = null;
            r.teacherId = r.originalTeacherId;
          }
        });
      });
    }
    return Object.keys(rows).map(function (k) { return rows[k]; }).sort(function (a, b) {
      return a.period - b.period || String(a.classId).localeCompare(String(b.classId)) ||
        (a.formal ? 1 : 0) - (b.formal ? 1 : 0);
    });
  }


  /*
   * teacherRowsView(state) -> one row per teacher, 36 slot cells
   * (Mon-Thu 8 + Fri 4 with default periodsPerDay; generally slots(state)).
   * Cell: {day,dayName,period,classId,label,subject,formal,vacancy,empty}
   * label is the section shown in the cell, e.g. '5/1'; formal/vacancy are
   * flagged so the UI/Excel can distinguish them. A real lesson and a
   * formal lesson may share a slot: real wins the cell, formal is appended.
   */
  function teacherRowsView(state) {
    var slotList = slots(state);
    var loads = teacherLoads(state);
    var real = cellsOf(state), formal = formalCells(state);
    // Indexed lookups (2026-12-23 UI performance): the old per-slot
    // linear filter over all cells + freeCellsForTeacher per slot
    // cost ~17ms on a realistic 288-cell timetable, on every render
    // of عرض الجدول and العرض والتعديل. First cell wins, as before.
    var realBySlot = {}, formalBySlot = {};
    real.forEach(function (c) {
      if (c.formal) return;
      var k = c.teacherId + '|' + c.day + '|' + c.period;
      if (!realBySlot[k]) realBySlot[k] = c;
    });
    formal.forEach(function (c) {
      var k = c.teacherId + '|' + c.day + '|' + c.period;
      if (!formalBySlot[k]) formalBySlot[k] = c;
    });
    return sortTeachersForDisplay(teachersOf(state).filter(function (t) { return !isGroupTeacher(t); })).map(function (t) {
      var freeBySubject = {};
      function freeAt(subject, day, period) {
        var key = subject || '';
        if (!freeBySubject[key])
          freeBySubject[key] = freeCellsForTeacher(state, t, subject || null);
        return freeBySubject[key][day + ':' + period] || null;
      }
      var cells = slotList.map(function (slot) {
        var k = t.id + '|' + slot.day + '|' + slot.period;
        var cell = realBySlot[k] || null;
        var fcell = formalBySlot[k] || null;
        var main = cell || fcell;
        var free = freeAt(main ? main.subject : null, slot.day, slot.period);
        return {
          day: slot.day, dayName: CONFIG.DAYS[slot.day], period: slot.period,
          classId: main ? String(main.classId) : '',
          label: main ? classLabel(main.classId) : '',
          subject: main ? canonicalSubject(main.subject || main.label || '') : '',
          formal: !cell && !!fcell,
          formalClassId: fcell ? String(fcell.classId) : '',
          formalLabel: fcell ? classLabel(fcell.classId) : '',
          vacancy: !!(cell && cell.vacancy),
          free: free,
          empty: !main
        };
      });
      var subjects = canonicalSubjects(t.subjects);
      return {
        teacherId: t.id, name: t.name, displayName: teacherDisplayName(state, t), dept: canonicalSubject(t.dept || ''),
        subjects: subjects, subject: subjects.join('، '),
        subjectAbbreviations: subjects.map(subjectAbbreviation),
        role: t.role || '', teacherType: teacherTypeOf(t), manual: !!t.manual, load: loads[t.id] || { base: 0, vacancy: 0, formal: 0, total: 0, max: effectiveMax(state, t) },
        cells: cells
      };
    });
  }

  // Independent manual timetable for group teachers (معلم مجموعة):
  // their lessons are added by hand, sit outside the 36, and never
  // conflict with class lessons or with each other.

  // Add one group-teacher lesson with NO restrictions (Mahmoud): no max
  // load, no repeat limit, no conflict checks — three lessons for 5/1
  // and none for 5/2 is the school's call. Only a real day/period/class
  // is required so the weekly grid can show it.
  function addGroupLesson(state, teacherId, lesson) {
    var t = teacherById(state, teacherId);
    if (!t) return { ok: false, errors: ['معلم غير معروف: ' + teacherId] };
    lesson = lesson || {};
    var day = Math.floor(num(lesson.day, -1));
    var period = Math.floor(num(lesson.period, 0));
    var ppd = configOf(state).periodsPerDay;
    if (day < 0 || day >= CONFIG.DAYS.length || period < 1 ||
        period > num(ppd[day]))
      return { ok: false, errors: ['يوم أو حصة خارج الأسبوع'] };
    if (!lesson.classId) return { ok: false, errors: ['شعبة غير معروفة'] };
    t.formalLessons = arr(t.formalLessons);
    var entry = { day: day, period: period, classId: String(lesson.classId),
      label: String(lesson.label || teacherTypeLabel(t)) };
    t.formalLessons.push(entry);
    return { ok: true, lesson: entry, count: t.formalLessons.length };
  }
  function groupTeachersView(state) {
    return sortTeachersForDisplay(teachersOf(state).filter(isGroupTeacher)).map(function (t) {
      return {
        teacherId: t.id, name: t.name, displayName: teacherDisplayName(state, t),
        teacherType: teacherTypeOf(t),
        typeLabel: teacherTypeLabel(t),
        subjects: canonicalSubjects(t.subjects),
        lessons: arr(t.formalLessons).map(function (f) {
          return { day: f.day, dayName: CONFIG.DAYS[f.day] || '', period: f.period,
            classId: f.classId, classLabel: classLabel(f.classId),
            label: f.label || teacherTypeLabel(t) };
        }).sort(function (a, b) { return a.day - b.day || a.period - b.period; })
      };
    });
  }

  /*
   * staffingNeeds(state, targetLoad?) -> school teacher needs per subject.
   * Demand = per-grade plan matrix x sections in each grade (the temporary
   * reduced vacancy plan is intentionally NOT
   * used, since staffing need reflects the full plan). Current teachers
   * are those whose subjects (or dept, when no subjects listed) match the
   * subject after smart adaptation. Capacity sums each matched teacher's
   * effective max load. Required = ceil(demand / load). Surplus/deficit
   * is measured against the fair/target load (default 20, editable and
   * persisted in config.targetLoad); the max-load requirement is shown
   * alongside. Summary only: subjects not in the plan at all (e.g.
   * Japanese/Spanish unless added) are hidden; support/group subjects
   * (special education, learning resources, jiu-jitsu) appear only when
   * their teachers actually have schedules (formal/group lessons).
   */
  function staffingNeeds(state, targetLoad) {
    var cfg = configOf(state);
    var third = cfg.thirdLanguage;
    var target = targetLoad != null && num(targetLoad) > 0 ? num(targetLoad) : cfg.targetLoad;
    var maxLoad = cfg.maxLoad > 0 ? cfg.maxLoad : CONFIG.defaultMaxLoad;
    var classes = arr(state && state.classes).map(String);
    var classCount = classes.length;
    var teachers = teachersOf(state);
    var matrix = cfg.planByGrade;
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    var sections = sectionsByGrade(state);
    var order = sortSubjectsForDisplay(CONFIG.portalSubjects);
    grades.forEach(function (g) {
      Object.keys(matrix[g]).forEach(function (name) { if (order.indexOf(name) < 0) order.push(name); });
    });
    if (third.enabled && order.indexOf(third.language) < 0) order.push(third.language);
    teachers.forEach(function (t) {
      canonicalSubjects(arr(t.subjects).length ? t.subjects : [t.dept]).forEach(function (name) {
        name = resolveSubject(name, third);
        if (name && order.indexOf(name) < 0) order.push(name);
      });
    });
    order = visibleSubjectsForDisplay(state, order);
    function round1(x) { return Math.round(x * 10) / 10; }
    var demandState = clone(state || {});
    if (demandState.vacancy) demandState.vacancy = Object.assign({}, demandState.vacancy, { reducedPlan: null });
    // Temporary vacancy cover (سد الشواغر) must not leak into staffing
    // need: moving a اجتماعيات lesson to a دراما teacher does not reduce
    // the school's real اجتماعيات demand (9 stays 9, not 8).
    demandState.redistributedLessons = [];
    var classPlans = classes.map(function (c) { return planForClass(demandState, c); });
    var rows = order.map(function (subject) {
      // Demand per actual section (activity subjects may cover chosen
      // sections only); periodsByGrade keeps the grade-plan label.
      var periodsByGrade = {}, demand = 0, relevantClasses = 0, sectionCounts = [];
      grades.forEach(function (g) { periodsByGrade[g] = Math.max(0, num(matrix[g][subject])); });
      classPlans.forEach(function (cp) {
        var per = SUPPORT_SUBJECTS.indexOf(subject) >= 0 ? 0 : Math.max(0, num(cp[subject]));
        demand += per;
        if (per > 0) { relevantClasses++; sectionCounts.push(per); }
      });
      var distinct = [];
      grades.forEach(function (g) {
        if ((sections[g] || 0) > 0 && distinct.indexOf(periodsByGrade[g]) < 0) distinct.push(periodsByGrade[g]);
      });
      var uniform = distinct.length <= 1;
      var perClass = uniform ? (distinct[0] || 0) : null;
      var presentGrades = grades.filter(function (g) { return (sections[g] || 0) > 0; });
      var positive = presentGrades.filter(function (g) { return periodsByGrade[g] > 0; });
      var positiveUniform = positive.length > 0 &&
        positive.every(function (g) { return periodsByGrade[g] === periodsByGrade[positive[0]]; });
      var periodsLabel = demand === 0 ? '0'
        : uniform ? String(perClass)
        : positiveUniform && positive.length < presentGrades.length
          ? periodsByGrade[positive[0]] + ' لصفوف ' + positive.join('، ')
          : presentGrades.map(function (g) { return 'صف ' + g + ': ' + periodsByGrade[g]; }).join('، ');
      var matched = teachers.filter(function (t) {
        var subs = canonicalSubjects(t.subjects);
        if (!subs.length && t.dept) subs = [canonicalSubject(t.dept)];
        subs = subs.map(function (x) { return resolveSubject(x, third); });
        return subs.indexOf(subject) >= 0;
        });
      var current = matched.length;
      var currentReserve = matched.filter(function (t) {
        return teacherTypeOf(t) === 'reserve';
      }).length;
      var currentBasic = current - currentReserve;
      var currentDelegated = matched.filter(function (t) {
        return teacherTypeOf(t) === 'delegated';
      }).length;
      var delegatedNote = currentDelegated
        ? 'منهم ' + (currentDelegated === 1 ? 'واحد' : currentDelegated) + ' منتدب' : '';
      var currentLabel = (currentReserve
        ? currentBasic + ' + ' + currentReserve + ' احتياط' : String(current)) +
        (delegatedNote ? ' (' + delegatedNote + ')' : '');
      var scheduledLessons = matched.reduce(function (a, t) {
        return a + arr(t.formalLessons).length;
      }, 0) + arr(state && state.timetable && state.timetable.cells).filter(function (c) {
        return canonicalSubject(c.subject) === subject;
      }).length;
      // A generated cell moved by vacancy cover changed subject; count
      // it back under its original subject so cover never leaks here.
      netRedistributedMoves(state).forEach(function (m) {
        if (m.subject === subject) scheduledLessons += m.cellMovedCount;
        if (m.toSubject === subject) scheduledLessons -= m.cellMovedCount;
      });
      scheduledLessons = Math.max(0, scheduledLessons);
      var caps = matched.map(function (t) { return Math.max(0, effectiveMax(state, t)); });
      var capacity = caps.reduce(function (a, x) { return a + x; }, 0);
      var requiredAtTarget = demand > 0 ? Math.ceil(demand / target) : 0;
      var requiredAtMax = demand > 0 ? Math.ceil(demand / maxLoad) : 0;
      var uncovered = Math.max(0, demand - capacity);
      /* Required and deficit/surplus are on the MAX load (Mahmoud):
         demand 26 with one teacher capped at 25 is a deficit of a
         teacher even for the single lesson over the cap — never
         «فائض» while demand exceeds current capacity at max.
         And capacity is EFFECTIVE, not raw max: sections are given
         whole, so a subject of 3 lessons per section caps a teacher
         at 8 sections x 3 = 24, never 25. Surplus exists only if the
         sections can actually be distributed among the remaining
         teachers per the plan without anyone exceeding his max;
         deficit is the fewest extra teachers (at default max) that
         makes that whole-section distribution feasible. */
      var gap, requiredTeachers;
      if (demand === 0) { gap = 0; requiredTeachers = 0; }
      else {
        var secs = sectionCounts.slice().sort(function (a, b) { return b - a; });
        var feasible = function (capList) {
          var rem = capList.slice().sort(function (a, b) { return b - a; });
          var memo = {};
          var go = function (i) {
            if (i >= secs.length) return true;
            var key = i + '|' + rem.slice().sort(function (a, b) { return b - a; }).join(',');
            if (memo[key]) return false;
            var tried = {};
            for (var j = 0; j < rem.length; j++) {
              if (rem[j] < secs[i] || tried[rem[j]]) continue;
              tried[rem[j]] = 1;
              rem[j] -= secs[i];
              if (go(i + 1)) return true;
              rem[j] += secs[i];
            }
            memo[key] = 1;
            return false;
          };
          return go(0);
        };
        if (feasible(caps)) {
          // Surplus: most teachers removable while a feasible
          // whole-section distribution remains (keep the best subset).
          var removable = 0;
          for (var k = 1; k < current && !removable; k++) {
            var subsets = [];
            (function pick(start, chosen) {
              if (chosen.length === k) { subsets.push(chosen.slice()); return; }
              for (var x = start; x < caps.length; x++) {
                chosen.push(caps[x]); pick(x + 1, chosen); chosen.pop();
              }
            })(0, []);
            if (subsets.some(feasible)) removable = current - k;
          }
          gap = -removable;
          requiredTeachers = current - removable;
        } else {
          gap = 1;
          while (gap <= secs.length &&
                 !feasible(caps.concat(Array(gap).fill(maxLoad)))) gap++;
          if (gap > secs.length) gap = Math.max(1, Math.ceil(uncovered / maxLoad));
          requiredTeachers = current + gap;
          uncovered = Math.max(uncovered,
            demand - caps.reduce(function (a, cap) {
              var per = secs.length ? secs[secs.length - 1] : 1;
              return a + Math.floor(cap / per) * per;
            }, 0));
        }
      }
      var status, recommendation;
      if (demand === 0) {
        status = 'جدول مجموعة';
        recommendation = 'جدول مجموعة يدوي خارج الـ36.';
      } else if (gap > 0) {
        status = 'عجز ' + gap;
        recommendation = 'ينقص ' + gap + ' معلم' +
          (uncovered > 0 ? '؛ ' + uncovered + ' حصة فوق الحد الأقصى.' : '.');
      } else if (gap < 0) {
        status = 'فائض ' + (-gap);
        recommendation = 'فائض ' + (-gap) + ' عن الحاجة.';
      } else {
        status = 'كافٍ';
        recommendation = 'كافٍ؛ لا احتياج.';
      }
      return {
        subject: subject, abbreviation: subjectAbbreviation(subject),
        periodsPerClass: perClass, periodsLabel: periodsLabel, periodsByGrade: periodsByGrade,
        classCount: relevantClasses, totalClassCount: classCount, demand: demand,
        currentTeachers: current, currentBasicTeachers: currentBasic,
        currentReserveTeachers: currentReserve,
        currentDelegatedTeachers: currentDelegated,
        currentDelegatedNote: delegatedNote, currentLabel: currentLabel,
        capacityAtMax: capacity,
        averageLoad: current > 0 ? round1(demand / current) : null,
        requiredAtMax: requiredAtMax, requiredAtTarget: requiredAtTarget,
        requiredTeachers: requiredTeachers, gap: gap,
        gapAtTarget: demand > 0 ? requiredAtTarget - current : 0,
        deficit: demand > 0 ? Math.max(0, gap) : 0,
        surplus: demand > 0 ? Math.max(0, -gap) : 0,
        uncoveredPeriods: uncovered, scheduledLessons: scheduledLessons,
        status: status, recommendation: recommendation
      };
    });
    var allRows = rows;
    rows = rows.filter(function (r) {
      return r.demand > 0 ||
        (SUPPORT_SUBJECTS.indexOf(r.subject) >= 0 && r.scheduledLessons > 0);
    });
    var totals = {
      classCount: classCount,
      demand: allRows.reduce(function (a, r) { return a + r.demand; }, 0),
      currentTeachers: teachers.length,
      currentReserveTeachers: teachers.filter(function (t) {
        return teacherTypeOf(t) === 'reserve';
      }).length,
      currentBasicTeachers: teachers.filter(function (t) {
        return teacherTypeOf(t) !== 'reserve';
      }).length,
      currentMatchedTeachers: allRows.reduce(function (a, r) { return a + r.currentTeachers; }, 0),
      capacityAtMax: allRows.reduce(function (a, r) { return a + r.capacityAtMax; }, 0),
      requiredAtMax: allRows.reduce(function (a, r) { return a + r.requiredAtMax; }, 0),
      requiredTeachers: allRows.reduce(function (a, r) { return a + r.requiredTeachers; }, 0),
      requiredAtTarget: allRows.reduce(function (a, r) { return a + r.requiredAtTarget; }, 0),
      deficitTeachers: allRows.reduce(function (a, r) { return a + r.deficit; }, 0),
      surplusTeachers: allRows.reduce(function (a, r) { return a + r.surplus; }, 0),
      uncoveredPeriods: allRows.reduce(function (a, r) { return a + r.uncoveredPeriods; }, 0),
      zeroDemandTeachers: allRows.reduce(function (a, r) { return a + (r.demand === 0 ? r.currentTeachers : 0); }, 0)
    };
    return {
      targetLoad: target, maxLoad: maxLoad, classCount: classCount,
      thirdLanguage: third, grades: grades, rows: rows, totals: totals
    };
  }
  function staffingSheet(state, targetLoad) {
    var need = staffingNeeds(state, targetLoad);
    var sheet = [
      ['احتياج المدرسة من المعلمين لكل مادة', 'النصاب المستهدف', need.targetLoad, 'الحد الأقصى للنصاب', need.maxLoad, 'عدد الشعب', need.classCount],
      ['المادة', 'الاختصار', 'حصص لكل شعبة (حسب الصف)', 'الشعب المعنية', 'إجمالي الطلب الأسبوعي', 'المعلمون الحاليون',
       'الطاقة بالحد الأقصى', 'متوسط حصص كل معلم', 'المطلوب بالحد الأقصى', 'المطلوب بالنصاب المستهدف',
       'حصص بلا تغطية', 'الحالة']
    ];
    need.rows.forEach(function (r) {
      sheet.push([r.subject, r.abbreviation, r.periodsLabel, r.classCount, r.demand, r.currentLabel,
        r.capacityAtMax, r.averageLoad == null ? '' : r.averageLoad, r.requiredAtMax, r.requiredAtTarget,
        r.uncoveredPeriods, r.status]);
    });
    var t = need.totals;
    sheet.push(['الإجمالي', '', '', t.classCount, t.demand, t.currentTeachers, t.capacityAtMax, '',
      t.requiredAtMax, t.requiredAtTarget,
      t.uncoveredPeriods, 'عجز ' + t.deficitTeachers + ' / فائض ' + t.surplusTeachers]);
    return sheet;
  }

  // Weekly plan matrix sheet (subjects x grades) for Excel export.
  function planSheet(state) {
    var cfg = configOf(state), third = cfg.thirdLanguage;
    var matrix = cfg.planByGrade;
    var grades = Object.keys(matrix).map(Number).sort(function (a, b) { return a - b; });
    var sections = sectionsByGrade(state);
    var sheet = [
      ['خطة المواد الأسبوعية حسب الصف',
       third.enabled ? 'اللغة الثالثة: ' + third.language + ' (صفوف ' + third.grades.join('، ') + ')' : 'اللغة الثالثة: غير مفعّلة'],
      ['المادة', 'الاختصار'].concat(grades.map(function (g) {
        return 'الصف ' + g + (sections[g] ? ' (' + sections[g] + ' شعبة)' : '');
      })).concat(['إجمالي الطلب الأسبوعي'])
    ];
    var order = CONFIG.portalSubjects.slice();
    grades.forEach(function (g) {
      Object.keys(matrix[g]).forEach(function (name) { if (order.indexOf(name) < 0) order.push(name); });
    });
    var sheetState = clone(state || {});
    if (sheetState.vacancy) sheetState.vacancy = Object.assign({}, sheetState.vacancy, { reducedPlan: null });
    sheetState.redistributedLessons = [];
    var sheetClassPlans = arr(state && state.classes).map(function (c) { return planForClass(sheetState, String(c)); });
    order.forEach(function (subject) {
      var demand = sheetClassPlans.length
        ? sheetClassPlans.reduce(function (a, cp) { return a + Math.max(0, num(cp[subject])); }, 0)
        : grades.reduce(function (a, g) { return a + num(matrix[g][subject]) * (sections[g] || 0); }, 0);
      sheet.push([subject, subjectAbbreviation(subject)]
        .concat(grades.map(function (g) { return num(matrix[g][subject]); }))
        .concat([demand]));
    });
    var validation = planValidation(state);
    sheet.push(['المجموع لكل شعبة', '']
      .concat(validation.rows.map(function (r) { return r.total; }))
      .concat([validation.rows.reduce(function (a, r, i) {
        return a + r.total * (sections[validation.rows[i].grade] || 0);
      }, 0)]));
    sheet.push(['حصص الأسبوع لكل شعبة', validation.slots]);
    return sheet;
  }

  // ---------- Excel sheets (AOA, editable) ----------
  function eventLogRows(state, range) {
    range = range || {};
    var fromWeek = range.fromWeek != null ? range.fromWeek : range.from;
    var toWeek = range.toWeek != null ? range.toWeek : range.to;
    var rows = [['التاريخ', 'الأسبوع', 'اليوم', 'الحصة', 'الشعبة', 'المادة', 'النوع', 'المعلم الغائب', 'المعلم البديل', 'ملاحظة']];
    absenceOf(state).events.forEach(function (ev) {
      if (!rangeInRange(ev, range)) return;
      var typeAr = ev.type === 'cover' ? 'احتياط' : ev.type === 'swap' ? 'تبديل' : 'إلغاء';
      var coverId = ev.coverTeacherId != null ? ev.coverTeacherId : (ev.swapWith && ev.swapWith.teacherId);
      rows.push([
        ev.date || '', ev.weekId != null ? ev.weekId : '', CONFIG.DAYS[ev.day] || ev.day, ev.period,
        classLabel(ev.classId), ev.subject || '', typeAr,
        teacherName(state, ev.absentTeacherId), coverId != null ? teacherName(state, coverId) : '',
        ev.type === 'swap' && ev.swapWith
          ? 'مقابل حصة يوم ' + CONFIG.DAYS[ev.swapWith.day] + ' حصة ' + ev.swapWith.period + ' شعبة ' + classLabel(ev.swapWith.classId)
          : ''
      ]);
      if (ev.type === 'swap' && arr(ev.chain).length) {
        arr(ev.chain).forEach(function (st, i) {
          rows.push([
            ev.date || '', ev.weekId != null ? ev.weekId : '',
            CONFIG.DAYS[st.day != null ? st.day : ev.day] || ev.day,
            st.period != null ? st.period : ev.period,
            classLabel(st.toClassId), st.toSubject || '',
            'تبديل (سلسلة ' + (i + 1) + ')',
            teacherName(state, ev.absentTeacherId),
            teacherName(state, st.teacherId),
            st.fromClassId != null
              ? 'من شعبة ' + classLabel(st.fromClassId)
              : 'المعلم الحر آخر السلسلة']);
        });
      }
      if (ev.type === 'swap' && ev.swapWith) {
        var counterpartDate = ev.date || '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(counterpartDate)) {
          var dt = new Date(counterpartDate + 'T00:00:00Z');
          dt.setUTCDate(dt.getUTCDate() +
            (Number(ev.swapWith.day) - Number(ev.day)));
          counterpartDate = dt.toISOString().slice(0, 10);
        }
        rows.push([
          counterpartDate, ev.weekId != null ? ev.weekId : '', CONFIG.DAYS[ev.swapWith.day] || ev.swapWith.day,
          ev.swapWith.period, classLabel(ev.swapWith.classId), ev.swapWith.subject || '', 'تبديل (اليوم المقابل)',
          teacherName(state, ev.swapWith.teacherId), teacherName(state, ev.absentTeacherId),
          'مقابل تغطية حصة يوم ' + CONFIG.DAYS[ev.day] + ' حصة ' + ev.period + ' شعبة ' + classLabel(ev.classId)
        ]);
      }
    });
    return rows;
  }
  function exportSheets(state) {
    var ppd = configOf(state).periodsPerDay;
    var maxPeriods = Math.max.apply(null, ppd.concat([8]));
    var periodHeaders = [];
    for (var p = 1; p <= maxPeriods; p++) periodHeaders.push('الحصة ' + p);
    var cells = cellsOf(state);

    var byClass = [['الشعبة', 'اليوم'].concat(periodHeaders)];
    arr(state && state.classes).forEach(function (classId) {
      CONFIG.DAYS.forEach(function (dayName, day) {
        var row = [classLabel(classId), dayName];
        for (var period = 1; period <= maxPeriods; period++) {
          var cell = cells.filter(function (c) {
            return c.day === day && c.period === period && String(c.classId) === String(classId) && !c.formal;
          })[0];
          row.push(cell ? subjectAbbreviation(cell.subject) + ' (' + teacherDisplayName(state, cell.teacherId) + ')' : '');
        }
        byClass.push(row);
      });
    });

    var byTeacher = [['النصاب', 'المعلم', 'المادة', 'اليوم'].concat(periodHeaders)];
    var byTeacherLoads = teacherLoads(state);
    var formal = formalCells(state);
    teachersOf(state).forEach(function (t) {
      CONFIG.DAYS.forEach(function (dayName, day) {
        var row = [(byTeacherLoads[t.id] || {}).total || 0, teacherDisplayName(state, t), subjectAbbreviations(t.subjects || []).join('، '), dayName];
        for (var period = 1; period <= maxPeriods; period++) {
          var cell = cells.filter(function (c) {
            return c.day === day && c.period === period && String(c.teacherId) === String(t.id) && !c.formal;
          })[0];
          var fcell = formal.filter(function (c) {
            return c.day === day && c.period === period && String(c.teacherId) === String(t.id);
          })[0];
          var parts = [];
          if (cell) parts.push(classLabel(cell.classId) + ' ' + cell.subject);
          if (fcell) parts.push('مجموعة ' + classLabel(fcell.classId) + ' ' + (fcell.label || ''));
          row.push(parts.join(' + '));
        }
        byTeacher.push(row);
      });
    });

    // Teacher-row sheet: النصاب أول عمود، اسم مختصر (اسمان) + المادة،
    // خلية = الشعبة، والتفريغ المتصل يُدمج (merges) ويُكتب سببه مرة واحدة.
    var rowView = teacherRowsView(state);
    var slotList = slots(state);
    var teacherRowsRows = [
      ['النصاب', 'المعلم', 'المادة'].concat(slotList.map(function (sl) { return CONFIG.DAYS[sl.day]; })),
      ['', '', ''].concat(slotList.map(function (sl) { return 'الحصة ' + sl.period; }))
    ];
    var teacherRowsMerges = [];
    rowView.forEach(function (r, ri) {
      var rowIdx = ri + 2;
      var vals = r.cells.map(function (c) {
        if (c.empty) return c.free ? c.free.label : '';
        var text = c.label;
        if (c.vacancy) text += ' (سد شاغر)';
        if (c.formal) text += ' (شكلية)';
        else if (c.formalLabel) text += ' + مجموعة ' + c.formalLabel + ' (شكلية)';
        if (c.free) text += ' — تفريغ: ' + c.free.label;
        return text;
      });
      mergeFreeRuns(r.cells).forEach(function (run) {
        if (run.free && run.span > 1) {
          teacherRowsMerges.push({ s: { r: rowIdx, c: 3 + run.start },
            e: { r: rowIdx, c: 3 + run.start + run.span - 1 } });
          for (var k = run.start + 1; k < run.start + run.span; k++) vals[k] = '';
        }
      });
      teacherRowsRows.push([r.load.total, r.displayName || shortTeacherName(r.name),
        (r.subjectAbbreviations || []).join('، ')].concat(vals));
    });
    var teacherRowsSheet = { rows: teacherRowsRows, merges: teacherRowsMerges,
      colWidths: [8, 20, 12].concat(slotList.map(function () { return 7; })),
      freeze: { x: 3, y: 2 }, fit: { orientation: 'landscape', paper: 'A3' } };

    var loads = teacherLoads(state);
    var vacancy = clone((state && state.vacancy) || {});
    if (vacancy.subject) vacancy.subject = resolveSubject(vacancy.subject, thirdLanguageOf(state));
    var loadsSheet = [
      ['مادة الشاغر', vacancy.subject || '', 'إجمالي الشاغر', num(vacancy.total)],
      ['المعلم', 'القسم', 'رائد صف', 'الحصص الأساسية', 'حصص سد الشاغر', 'الحصص الشكلية (مجموعات)', 'المجموع', 'الحد الأقصى للنصاب']
    ];
    teachersOf(state).forEach(function (t) {
      var l = loads[t.id] || { base: 0, vacancy: 0, formal: 0, total: 0, max: 0 };
      loadsSheet.push([t.name, resolveSubject(t.dept || '', thirdLanguageOf(state)), t.homeroom || '', l.base, l.vacancy, l.formal, l.total, l.max]);
    });

    var duties = dutiesOf(state);
    var dutiesRows = [['الفترة', 'المكان', 'العدد المطلوب'].concat(CONFIG.DAYS)];
    duties.periods.forEach(function (per) {
      // Period timing in Excel as in print (evening audit
      // 2026-12-30): a renamed period is known by its timing,
      // and two periods could otherwise read identically.
      var slotMonX = dutyPeriodTimeOf(duties.periods, state, per.id, 0);
      var slotFriX = dutyPeriodTimeOf(duties.periods, state, per.id, 4);
      var perLabel = per.name + (slotMonX
        ? ' (' + slotMonX.start + '–' + slotMonX.end +
          (slotFriX && (slotFriX.start !== slotMonX.start ||
              slotFriX.end !== slotMonX.end)
            ? '، الجمعة ' + slotFriX.start + '–' + slotFriX.end : '') +
          ')' : '');
      dutyPlacesForPeriod(duties, per.id).forEach(function (pl) {
        dutiesRows.push([perLabel, pl.name, pl.required]
          .concat(CONFIG.DAYS.map(function (_, day) {
            return arr(((duties.assignments[per.id] || {})[pl.id] || {})[day])
              .map(function (id) { return dutyDisplayName(state, id); }).join('، ');
          })));
      });
    });
    if (duties.printNotes.trim())
      dutiesRows.push(['تعليمات عامة', duties.printNotes.trim()]);
    var busView = busDutyView(state);
    var busRows = [['الحافلة'].concat(CONFIG.DAYS)];
    busView.supervisors.filter(function (row) {
      return row.all || Object.keys(row.days).some(function (day) {
        return row.days[day];
      });
    }).forEach(function (row, i, rows) {
      busRows.push([(row.name || 'المشرف العام')].concat(CONFIG.DAYS.map(function (_, day) {
        return row.days[day]
          ? dutyDisplayName(state, row.days[day]) : '';
      })));
    });
    busView.rows.forEach(function (r) {
      busRows.push(['حافلة ' + r.bus].concat(r.days.map(function (id) {
        return id ? dutyDisplayName(state, id) : '';
      })));
    });
    var timingRows = [['الفئة', 'اليوم', 'البند', 'من', 'إلى']];
    ['g56', 'g78'].forEach(function (g) {
      [['الاثنين–الخميس', scheduleFor(state, g, 0)], ['الجمعة', scheduleFor(state, g, 4)]]
        .forEach(function (pair) {
          pair[1].forEach(function (r) {
            timingRows.push([timingOf(state).groups[g].label, pair[0], r.label, r.start, r.end]);
          });
        });
    });
    return {
      'خطة المواد حسب الصف': planSheet(state),
      'احتياج المعلمين': staffingSheet(state),
      'الجدول صف لكل معلم': teacherRowsSheet,
      'الجدول حسب الشعبة': { rows: byClass, freeze: { x: 2, y: 1 },
        colWidths: [10, 12].concat(periodHeaders.map(function () { return 16; })),
        fit: { orientation: 'landscape', paper: 'A4' } },
      'الجدول حسب المعلم': { rows: byTeacher, freeze: { x: 4, y: 1 },
        colWidths: [8, 20, 12, 12].concat(periodHeaders.map(function () { return 13; })),
        fit: { orientation: 'landscape', paper: 'A4' } },
      'النصاب وسد الشاغر': loadsSheet,
      'المناوبات': { rows: dutiesRows, freeze: { x: 3, y: 1 },
        colWidths: [24, 22, 12].concat(CONFIG.DAYS.map(function () { return 24; })),
        fit: { orientation: 'landscape', paper: 'A4' } },
      'مناوبات الحافلات': { rows: busRows, freeze: { x: 1, y: 1 },
        colWidths: [18].concat(CONFIG.DAYS.map(function () { return 24; })),
        fit: { orientation: 'portrait', paper: 'A4' } },
      'التوزيع الزمني': timingRows,
      'الاحتياط والتبديل': eventLogRows(state, {})
    };
  }
  function reserveSheets(state, range) {
    var report = coverReport(state, range || {});
    var sheet = [['المعلم', 'نصابه', 'غطّى', 'غُطي عنه',
      'المحصلة', 'الناتج مع جدوله', 'تبديل', 'إلغاء']];
    report.teachers.forEach(function (t) {
      sheet.push([t.name, t.baseLoad, t.coversGiven,
        t.coversReceived, t.net, t.resultLoad, t.swaps, t.cancels]);
    });
    sheet.push(['الإجمالي', '', report.totals.covers,
      report.totals.covers, 0, '', report.totals.swaps,
      report.totals.cancels]);
    return { 'تقرير الاحتياط': sheet, 'سجل الاحتياط والتبديل': eventLogRows(state, range || {}) };
  }

  // ---------- portal (بوابة الرازي) format ----------
  // Day column: 8 dash-separated class codes, 0 = empty. e.g. '51-0-62-0-0-0-0-0'
  function portalDayColumns(state) {
    var out = {};
    var cells = cellsOf(state);
    teachersOf(state).forEach(function (t) {
      out[t.id] = {};
      CONFIG.DAYS.forEach(function (dayName, day) {
        var codes = [];
        for (var period = 1; period <= 8; period++) {
          var cell = cells.filter(function (c) {
            return c.day === day && c.period === period && String(c.teacherId) === String(t.id) && !c.formal;
          })[0];
          codes.push(cell ? String(cell.classId) : '0');
        }
        out[t.id][dayName] = codes.join('-');
      });
    });
    return out;
  }
  /* applyToTeacherRows(rows, state) -> updated rows (pure).
     Identity is Oracle-first, like matchPortalTeacher (audit
     2026-12-29, bundle A6): two teachers sharing a name used to
     collapse into the last one by name, so one row received the
     other's days/sections/subject. A row whose Oracle matches no
     teacher never falls back to a same-name teacher with a
     different Oracle, and a duplicate name with no Oracle to
     disambiguate is left untouched and named in rows.warnings
     instead of being written over silently. */
  function applyToTeacherRows(rows, state) {
    var columns = portalDayColumns(state);
    var teachers = teachersOf(state);
    var byId = {}, byOracle = {}, byName = {};
    teachers.forEach(function (t) {
      byId[String(t.id)] = t;
      var ora = String(t.oracle || '').trim();
      if (ora && !byOracle[ora]) byOracle[ora] = t;
      var norm = normalizeTeacherName(t.name);
      if (norm) (byName[norm] = byName[norm] || []).push(t);
    });
    var warnings = [];
    var out = arr(rows).map(function (row) {
      var copy = clone(row) || {};
      var idVal = copy.id != null ? copy.id : copy.teacherId != null ? copy.teacherId : copy['المعرف'];
      var nameVal = copy['اسم المعلم'] != null ? copy['اسم المعلم'] : copy.name;
      var oraVal = String(copy['رقم الاوراكل'] == null ? '' : copy['رقم الاوراكل']).trim();
      var teacher = null;
      if (oraVal && byOracle[oraVal]) teacher = byOracle[oraVal];
      else if (idVal != null && byId[String(idVal)] &&
          (!oraVal || !String(byId[String(idVal)].oracle || '').trim() ||
           String(byId[String(idVal)].oracle).trim() === oraVal))
        teacher = byId[String(idVal)];
      else if (nameVal != null && String(nameVal).trim()) {
        var sameName = byName[normalizeTeacherName(nameVal)] || [];
        var cands = sameName.filter(function (t) {
          var tOra = String(t.oracle || '').trim();
          return !oraVal || !tOra || tOra === oraVal;
        });
        // A row Oracle matching nobody, with several same-name
        // teachers, must not land on the one teacher who happens
        // to have no Oracle recorded.
        if (oraVal && sameName.length > 1) cands = [];
        if (cands.length === 1) teacher = cands[0];
        else if (sameName.length > 1)
          warnings.push('اسم مكرر بلا رقم أوراكل يميّزه: ' +
            String(nameVal).trim() + ' — لم يُكتب صفّه في التصدير.');
      }
      if (!teacher) return copy;
      CONFIG.DAYS.forEach(function (dayName) { copy[dayName] = columns[teacher.id][dayName]; });
      // Teacher edits made in the timetable program ride along with the
      // جدول export (Mahmoud 2026-12-22): sections, subject, type and
      // homeroom are always written back, even when the workbook lacks
      // the column yet (the app inserts the missing header). Subject
      // was preview-only before (bundle A6): shown, never written.
      copy['الصفوف'] = arr(teacher.classes).join('-');
      copy['مادة التدريس'] = canonicalSubjects(teacher.subjects)
        .map(function (x) { return resolveSubject(x, thirdLanguageOf(state)); }).join('، ');
      copy['نوع المعلم'] = teacherTypeLabel(teacher);
      copy['رائد الصف'] = teacher.homeroom || '';
      return copy;
    });
    out.warnings = warnings;
    return out;
  }
  function parseClassCodes(value) {
    // Eastern Arabic digits (٥١-٥٢) read as 51-52 (bundle C17):
    // without this the teacher silently arrived section-less.
    if (Array.isArray(value)) return value.map(function (v) {
      return latinDigits(v).trim();
    }).filter(function (s) { return s && s !== '0'; });
    var s = latinDigits(value == null ? '' : value)
      .replace(/(\d+)\s*\/\s*(\d+)/g, '$1$2'); // '5/1' -> '51'
    var found = s.match(/\d{2,3}/g) || [];
    return found.filter(function (c) { return c !== '0' && c !== '00'; });
  }
  /*
   * parsePortalData({schoolInfo, teacherRows}) -> {classes, teachers, cells, timetable}
   * schoolInfo: object with 'صفوف المدرسة' (e.g. '51-52-61-62') or a string.
   * teacherRows: [{اسم المعلم, مادة التدريس, الصفوف:'51-52', رائد الصف, ...}]
   *
   * Mahmoud's binding import rule (2026-12-24): the timetable stored in
   * بيانات المدرسة is NOT assumed correct. Import takes only the
   * teacher's data, subject, sections (الصفوف) and homeroom; his load
   * is computed by the program from the weekly subject plan (step 2),
   * never from the imported timetable. The day columns are therefore
   * ignored entirely: distributed lessons in them (e.g. two French
   * lessons handed to other subjects as سد شاغر) must not move, must
   * not create a vacancy cover, must not add a section to a teacher
   * and must not change any load. Their count is reported back as
   * ignoredTimetableCells so the import can say so out loud.
   */
  /* Teacher identity across portal imports (Claude review item 1,
     verified): match by Oracle number first, then by normalized
     name — never by an id derived from Excel row order, which
     renumbered everyone when a row was added or sorted and carried
     maxLoad/manual sections/duties to a different person. */
  function normalizeTeacherName(name) {
    return String(name == null ? '' : name)
      .replace(/[\u064B-\u0652\u0640]/g, '')
      .replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function stableTeacherId(oracle, name, seen) {
    var base;
    var ora = String(oracle == null ? '' : oracle).trim();
    if (ora) base = 'oracle-' + ora.replace(/[^A-Za-z0-9_-]/g, '-');
    else {
      var norm = normalizeTeacherName(name), h = 5381;
      for (var i = 0; i < norm.length; i++)
        h = ((h << 5) + h + norm.charCodeAt(i)) >>> 0;
      base = 'teacher-' + h.toString(36);
    }
    var id = base, k = 2;
    while (seen && seen[id]) id = base + '-' + (k++);
    if (seen) seen[id] = 1;
    return id;
  }
  // One-to-one portal matching (Claude review 2, item 5,
  // verified): two imported teachers must never take one id.
  // A reserved set (batch API) or a per-teacher mark keyed by the
  // imported signature (sequential single calls, as the old merge
  // loop made) keeps each previous teacher matched at most once;
  // a name match is refused when both Oracle numbers exist and
  // differ; and an unmatched import whose derived id collides
  // with a saved id is re-derived with a suffix instead of
  // silently sharing the id.
  var portalMatchMarks = typeof WeakMap !== 'undefined'
    ? new WeakMap() : null;
  function importedTeacherSig(t) {
    return [normalizeTeacherName(t && t.name),
      String(t && t.oracle || '').trim(),
      arr(t && t.classes).map(String).slice().sort().join('-'),
      arr(t && t.subjects).map(canonicalSubject).sort().join('-')
    ].join('|');
  }
  function matchPortalTeacher(prevTeachers, imported, reserved) {
    var list = arr(prevTeachers);
    var ora = String(imported && imported.oracle || '').trim();
    var sig = importedTeacherSig(imported);
    function isReserved(t) {
      if (!reserved) return false;
      if (typeof reserved.has === 'function') return reserved.has(t.id);
      return !!reserved[String(t.id)];
    }
    function isMarked(t) {
      if (!portalMatchMarks || !t || typeof t !== 'object') return false;
      var mark = portalMatchMarks.get(t);
      return mark != null && mark !== sig;
    }
    function claim(t) {
      if (portalMatchMarks && t && typeof t === 'object')
        portalMatchMarks.set(t, sig);
      return t;
    }
    var chosen = null;
    if (ora) {
      chosen = list.filter(function (t) {
        return String(t && t.oracle || '').trim() === ora &&
          !isReserved(t) && !isMarked(t);
      })[0] || null;
    }
    if (!chosen) {
      var norm = normalizeTeacherName(imported && imported.name);
      if (norm) chosen = list.filter(function (t) {
        if (normalizeTeacherName(t && t.name) !== norm) return false;
        var prevOra = String(t && t.oracle || '').trim();
        // Different Oracle numbers = different people, however
        // identical the name.
        if (ora && prevOra && ora !== prevOra) return false;
        return !isReserved(t) && !isMarked(t);
      })[0] || null;
    }
    if (chosen) return claim(chosen);
    // Unmatched: never leave a derived id that collides with a
    // saved or reserved id (renamed teacher + new teacher with
    // the old name derived the same hash id).
    if (imported && imported.id != null) {
      var seen = {};
      list.forEach(function (t) { if (t) seen[String(t.id)] = 1; });
      if (reserved && typeof reserved.forEach === 'function')
        reserved.forEach(function (id) { seen[String(id)] = 1; });
      else if (reserved) Object.keys(reserved).forEach(function (id) {
        seen[String(id)] = 1;
      });
      if (seen[String(imported.id)])
        imported.id = stableTeacherId(ora, imported.name, seen);
    }
    return null;
  }
  /* matchPortalTeachers(prev, importedList) -> {matches,
     unmatchedImported, unmatchedPrev} — batch one-to-one match
     with a reserved set; unmatched on both sides are reported
     so the UI can offer manual linking instead of silently
     dropping a renamed teacher (item 5d). */
  function matchPortalTeachers(prevTeachers, importedList) {
    var reserved = {};
    var matches = arr(importedList).map(function (t) {
      var old = matchPortalTeacher(prevTeachers, t, reserved);
      if (old) reserved[String(old.id)] = 1;
      return old;
    });
    return {
      matches: matches,
      unmatchedImported: arr(importedList).filter(function (t, i) {
        return !matches[i];
      }),
      unmatchedPrev: arr(prevTeachers).filter(function (t) {
        return t && !reserved[String(t.id)];
      })
    };
  }
  /* portalMergeDeletions(prev, incoming, unmatchedPrev) -> what a
     portal merge would DELETE (audit 2026-12-29, bundle A2):
     sections saved here but absent from the portal, previous
     teachers matched by nobody (manual teachers excluded — they
     always survive), and a saved school calendar the incoming file
     does not carry (calendar sheet missing/incomplete). The caller
     decides: auto-merge keeps all of these and warns; a manual
     import deletes only after an explicit confirmation naming them. */
  function portalMergeDeletions(prev, incoming, unmatchedPrev) {
    prev = prev || {}; incoming = incoming || {};
    var inClasses = {};
    arr(incoming.classes).forEach(function (c) { inClasses[String(c)] = 1; });
    var removedClasses = arr(incoming.classes).length
      ? arr(prev.classes).map(String).filter(function (c) {
          return c && !inClasses[c];
        }) : [];
    var removedTeachers = arr(unmatchedPrev).filter(function (t) {
      return t && !t.manual;
    }).map(function (t) { return { id: t.id, name: t.name }; });
    var calendarAtRisk = !!(prev.schoolCalendar && !incoming.schoolCalendar);
    return {
      removedClasses: removedClasses,
      removedTeachers: removedTeachers,
      calendarAtRisk: calendarAtRisk,
      needsConfirm: !!(removedClasses.length || removedTeachers.length ||
        calendarAtRisk)
    };
  }
  /* Union keeping the saved order, then new portal sections. */
  function unionClasses(prevClasses, incomingClasses) {
    var seen = {}, out = [];
    arr(prevClasses).concat(arr(incomingClasses)).forEach(function (c) {
      c = String(c);
      if (c && !seen[c]) { seen[c] = 1; out.push(c); }
    });
    return out;
  }
  /* ---------- week identity from بيانات المدرسة ----------
   * Mahmoud 2026-12-27: the reserve day's week identity is
   * academic year + term + week number, taken from the school
   * data file when present; when it is not, weeks keep the
   * current ISO numbering (2026-W51). The identity field itself
   * is never shown. Parsing is defensive: labels are matched in
   * the calendar sheet's key/value pairs and raw grid, Arabic
   * digits and Excel serial dates included. A current week
   * number is anchored to the import date; a term-start date
   * needs no anchor. Anything incomplete returns null and the
   * ISO fallback applies — old records keep their weekId. */
  function latinDigits(v) {
    return String(v == null ? '' : v)
      .replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
      .replace(/[۰-۹]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'.indexOf(d); });
  }
  function isoWeekId(dateISO) {
    var p = String(dateISO || '').split('-');
    if (p.length !== 3) return null;
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    if (isNaN(d.getTime())) return null;
    var dayNum = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dayNum + 3);
    var firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    var fDay = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fDay + 3);
    var week = 1 + Math.round((d - firstThu) / (7 * 24 * 3600 * 1000));
    return d.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
  }
  function mondayOfISO(dateISO) {
    var p = String(dateISO || '').split('-');
    if (p.length !== 3) return null;
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    if (isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d;
  }
  function parseCalendarDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v.getTime()))
      return v.getFullYear() + '-' +
        String(v.getMonth() + 1).padStart(2, '0') + '-' +
        String(v.getDate()).padStart(2, '0');
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      var serial = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
      return serial.toISOString().slice(0, 10);
    }
    var s = latinDigits(v).trim();
    var m = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) return m[1] + '-' + String(Number(m[2])).padStart(2, '0') +
      '-' + String(Number(m[3])).padStart(2, '0');
    m = s.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (m) return m[3] + '-' + String(Number(m[2])).padStart(2, '0') +
      '-' + String(Number(m[1])).padStart(2, '0');
    return null;
  }
  function parseSchoolCalendar(schoolInfo, opts) {
    opts = opts || {};
    /* Mahmoud's بيانات المدرسة calendar sheet (2026-12-27 photo):
       «بيانات الفصول» with three term column-pairs side by side —
       header row repeats «الفصل الدراسي | تاريخ البداية», and each
       row under a pair is «الأسبوع N | <start date>». Term order is
       the pair order (1, 2, 3). The academic year sits in the
       school-info rows above («العام الدراسي 2026-2027»). */
    var gridTerms = [];
    var gridYear = null;
    if (schoolInfo && Array.isArray(schoolInfo.calendarRows)) {
      var grid = schoolInfo.calendarRows;
      grid.forEach(function (row) {
        arr(row).forEach(function (cell, ci) {
          var text = latinDigits(cell == null ? '' : cell).trim();
          if (!gridYear && /العام الدراسي|السنة الدراسية/.test(text)) {
            var ym = (text + ' ' + latinDigits(row[ci + 1] == null
              ? '' : row[ci + 1]) + ' ' +
              latinDigits(row[ci - 1] == null ? '' : row[ci - 1]))
              .match(/(\d{4})\s*[/\-–]\s*(\d{4})/);
            if (ym) gridYear = ym[1] + '/' + ym[2];
          }
        });
      });
      var headerRow = -1, pairCols = [];
      grid.forEach(function (row, ri) {
        if (headerRow >= 0) return;
        var cols = [];
        arr(row).forEach(function (cell, ci) {
          if (/تاريخ البداية/.test(latinDigits(cell == null ? '' : cell)))
            cols.push(ci);
        });
        if (cols.length) { headerRow = ri; pairCols = cols; }
      });
      if (headerRow >= 0) {
        pairCols.forEach(function (dateCol, ti) {
          var weeks = [];
          for (var ri = headerRow + 1; ri < grid.length; ri++) {
            var row = arr(grid[ri]);
            var label = latinDigits(row[dateCol - 1] == null
              ? '' : row[dateCol - 1]).trim();
            var wm = label.match(/الأسبوع\s*(\d{1,2})/);
            var start = parseCalendarDate(row[dateCol]);
            if (wm && start)
              weeks.push({ week: Number(wm[1]), startDate: start });
          }
          weeks.sort(function (a, b) {
            return a.startDate < b.startDate ? -1 : 1;
          });
          if (weeks.length)
            gridTerms.push({ term: ti + 1, weeks: weeks });
        });
      }
    }
    var pairs = [];
    function addPair(label, value) {
      if (label == null || value == null || value === '') return;
      pairs.push([latinDigits(label).trim(), value]);
    }
    if (schoolInfo && typeof schoolInfo === 'object') {
      Object.keys(schoolInfo).forEach(function (k) {
        if (k === 'calendarRows') return;
        addPair(k, schoolInfo[k]);
      });
      arr(schoolInfo.calendarRows).forEach(function (row, ri, grid) {
        arr(row).forEach(function (cell, ci) {
          if (cell == null || cell === '') return;
          addPair(cell, row[ci + 1]);
          addPair(cell, row[ci - 1]);
          if (grid[ri + 1]) addPair(cell, grid[ri + 1][ci]);
          // A combined cell like «الفصل الأول — الأسبوع 12» or
          // «العام الدراسي 2026/2027» carries label and value together.
          addPair(cell, cell);
        });
      });
    }
    var year = null, term = null, week = null, termStart = null;
    pairs.forEach(function (pair) {
      var label = pair[0], raw = pair[1];
      var value = latinDigits(raw).trim();
      if (!year && /(العام الدراسي|السنة الدراسية|العام الأكاديمي|academic year)/i.test(label)) {
        var ym = value.match(/(\d{4})\s*[/\-–]\s*(\d{4})/) ||
          value.match(/(\d{4})/);
        if (ym) year = ym[2] ? ym[1] + '/' + ym[2] : ym[1];
      }
      if (!term && /(الفصل الدراسي|الترم|term)/i.test(label) ||
          (!term && /^الفصل$/.test(label))) {
        if (/الأول|الاول|first/i.test(value) || /(^|\D)1(\D|$)/.test(value)) term = 1;
        else if (/الثاني|second/i.test(value) || /(^|\D)2(\D|$)/.test(value)) term = 2;
        else if (/الثالث|third/i.test(value) || /(^|\D)3(\D|$)/.test(value)) term = 3;
      }
      if (!week && /(رقم الأسبوع|الأسبوع الدراسي|الأسبوع الحالي|week)/i.test(label)) {
        var wm = value.match(/(\d{1,2})/);
        if (wm && Number(wm[1]) >= 1 && Number(wm[1]) <= 60)
          week = Number(wm[1]);
      }
      if (!termStart &&
          /(بداية الفصل|بدء الفصل|أول يوم|بداية العام|بدء العام|تاريخ البداية|term start)/i.test(label)) {
        termStart = parseCalendarDate(raw) || parseCalendarDate(value);
      }
    });
    // Combined labels anywhere in the pairs (year/term/week in one cell).
    if (!year || !term || !week) {
      pairs.forEach(function (pair) {
        var text = pair[0] + ' ' + latinDigits(pair[1]);
        if (!year) {
          var ym = text.match(/(\d{4})\s*[/\-–]\s*(\d{4})/);
          if (ym && /(عام|سنة|دراسي)/.test(text)) year = ym[1] + '/' + ym[2];
        }
        if (!term && /الفصل\s*(الأول|الاول)/.test(text)) term = 1;
        if (!term && /الفصل\s*الثاني/.test(text)) term = 2;
        if (!term && /الفصل\s*الثالث/.test(text)) term = 3;
        if (!week) {
          var wm = text.match(/الأسبوع\s*(?:رقم\s*)?(\d{1,2})/);
          if (wm && Number(wm[1]) >= 1 && Number(wm[1]) <= 60)
            week = Number(wm[1]);
        }
      });
    }
    if (gridTerms.length) {
      var gy = gridYear || year;
      if (gy) return {
        academicYear: gy, term: gridTerms[0].term,
        termLabel: 'الفصل الأول', weekNumber: null,
        weekAnchorDate: null,
        termStartDate: gridTerms[0].weeks[0].startDate,
        terms: gridTerms, source: 'portal'
      };
    }
    if (!year || !term || (!week && !termStart)) return null;
    return {
      academicYear: year, term: term,
      termLabel: term === 1 ? 'الفصل الأول'
        : term === 2 ? 'الفصل الثاني' : 'الفصل الثالث',
      weekNumber: week || null,
      weekAnchorDate: week
        ? (parseCalendarDate(opts.anchorDate) ||
           new Date().toISOString().slice(0, 10)) : null,
      termStartDate: termStart || null,
      source: 'portal'
    };
  }
  function weekIdentity(stateOrCalendar, dateISO) {
    var cal = stateOrCalendar && stateOrCalendar.schoolCalendar
      ? stateOrCalendar.schoolCalendar : stateOrCalendar;
    var date = parseCalendarDate(dateISO) ||
      new Date().toISOString().slice(0, 10);
    var calendarStale = false;
    if (cal && cal.academicYear && Array.isArray(cal.terms) &&
        cal.terms.length) {
      var bestTerm = null, bestWeek = null;
      var allStarts = [];
      cal.terms.forEach(function (t) {
        arr(t.weeks).forEach(function (w) {
          if (w.startDate) allStarts.push(w.startDate);
          if (w.startDate <= date &&
              (!bestWeek || w.startDate > bestWeek.startDate)) {
            bestTerm = t; bestWeek = w;
          }
        });
      });
      allStarts.sort();
      // Upper/lower bound (bundle C18): more than one week past
      // the last listed week (its 7 days + 7 grace), or before
      // the first listed week, the calendar is stale — fall
      // back to ISO instead of keeping the last T3 week forever
      // and colliding with next year.
      if (allStarts.length) {
        var lastStart = mondayOfISO(allStarts[allStarts.length - 1]);
        var dateObj = mondayOfISO(date);
        if (date < allStarts[0]) calendarStale = true;
        else if (lastStart && dateObj &&
            (dateObj - lastStart) > 14 * 86400000)
          calendarStale = true;
      }
      if (calendarStale) { bestTerm = null; bestWeek = null; }
      if (bestTerm && bestWeek) {
        var tLabel = bestTerm.term === 1 ? 'الفصل الأول'
          : bestTerm.term === 2 ? 'الفصل الثاني' : 'الفصل الثالث';
        return {
          weekId: cal.academicYear + '-T' + bestTerm.term + '-W' +
            String(bestWeek.week).padStart(2, '0'),
          label: 'العام ' + cal.academicYear + ' — ' + tLabel +
            ' — الأسبوع ' + bestWeek.week,
          academicYear: cal.academicYear, term: bestTerm.term,
          weekNumber: bestWeek.week, source: 'portal'
        };
      }
    }
    if (!calendarStale && cal && cal.academicYear && cal.term &&
        (cal.termStartDate || (cal.weekNumber && cal.weekAnchorDate))) {
      var monday = mondayOfISO(date);
      var base = mondayOfISO(cal.termStartDate || cal.weekAnchorDate);
      if (monday && base) {
        var diff = Math.round((monday - base) / (7 * 86400000));
        var week = cal.termStartDate ? diff + 1
          : Math.floor(num(cal.weekNumber)) + diff;
        if (week >= 1 && week <= 60) {
          return {
            weekId: cal.academicYear + '-T' + cal.term + '-W' +
              String(week).padStart(2, '0'),
            label: 'العام ' + cal.academicYear + ' — ' +
              (cal.termLabel || ('الفصل ' + cal.term)) +
              ' — الأسبوع ' + week,
            academicYear: cal.academicYear, term: cal.term,
            weekNumber: week, source: 'portal'
          };
        }
      }
    }
    var iso = isoWeekId(date);
    var warning = calendarStale
      ? 'التقويم قديم: التاريخ خارج أسابيع بيانات المدرسة؛ ' +
        'استُخدم ترقيم ISO حتى يُحدَّث التقويم.'
      : null;
    return { weekId: iso,
      label: 'الأسبوع ' + iso + (warning ? ' — ' + warning : ''),
      academicYear: null, term: null,
      weekNumber: iso ? Number(iso.slice(-2)) : null, source: 'iso',
      warning: warning, calendarStale: calendarStale };
  }

  function parsePortalData(input) {
    input = input || {};
    var schoolInfo = input.schoolInfo || {};
    var classesRaw = typeof schoolInfo === 'string' ? schoolInfo
      : schoolInfo['صفوف المدرسة'] != null ? schoolInfo['صفوف المدرسة']
      : schoolInfo.classes != null ? schoolInfo.classes : '';
    var classSet = {}, classes = [];
    function addClass(c) { c = String(c); if (c && c !== '0' && !classSet[c]) { classSet[c] = 1; classes.push(c); } }
    parseClassCodes(classesRaw).forEach(addClass);

    var teachers = [], subjectMappings = [], mappingSeen = {},
      seenTeacherIds = {};
    var ignoredTimetableCells = 0;
    arr(input.teacherRows).forEach(function (row, idx) {
      row = row || {};
      var name = row['اسم المعلم'] != null ? row['اسم المعلم'] : row.name != null ? row.name : '';
      // A blank portal row is not a ghost teacher (bundle C17).
      if (!String(name).trim()) return;
      var subjectRaw = row['مادة التدريس'] != null ? row['مادة التدريس'] : row['المادة'] != null ? row['المادة'] : row.subject || '';
      var subjectsOriginal = String(subjectRaw).split(/[,،+]/).map(function (s) { return s.trim(); }).filter(Boolean);
      var subjects = subjectsOriginal.map(function (rawSubject) {
        var m = matchSubject(rawSubject);
        var mk = m.input + '|' + m.subject;
        if (!mappingSeen[mk]) { mappingSeen[mk] = 1; subjectMappings.push(m); }
        return m.subject;
      }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
      var teacherClasses = parseClassCodes(row['الصفوف'] != null ? row['الصفوف'] : row['الشعب'] != null ? row['الشعب'] : row.classes);
      var oracleRaw = row['رقم الاوراكل'] != null ? String(row['رقم الاوراكل']) : '';
      var id = stableTeacherId(oracleRaw, name, seenTeacherIds);
      var teacher = {
        id: id, name: String(name),
        dept: canonicalSubject(row['القسم'] != null ? row['القسم'] : row.dept != null ? row.dept : (subjects[0] || '')),
        subjects: subjects, subjectsOriginal: subjectsOriginal, classes: teacherClasses.slice(),
        maxLoad: row.maxLoad != null ? num(row.maxLoad) : null,
        homeroom: row['رائد الصف'] != null ? String(row['رائد الصف'])
          : row.homeroom != null ? String(row.homeroom) : '',
        // «نوع المعلم» lives in بيانات المدرسة.xlsx; the portal label is
        // read back as-is and normalized to the program's type value.
        teacherType: row['نوع المعلم'] != null ? String(row['نوع المعلم'])
          : row.teacherType != null ? String(row.teacherType) : '',
        phone: row['رقم التواصل'] != null ? String(row['رقم التواصل'])
          : row.phone != null ? String(row.phone) : '',
        oracle: oracleRaw,
        role: row.role || '', vacancyEligible: row.vacancyEligible === true, formalLessons: [],
        sourceRowIndex: idx
      };
      teacher.teacherType = teacherTypeOf(teacher);
      teacherClasses.forEach(addClass);
      // Day columns are counted only so the import can report that the
      // stored timetable was ignored; they add no section and no cell.
      CONFIG.DAYS.forEach(function (dayName) {
        var raw = row[dayName];
        if (raw == null) return;
        var codes = Array.isArray(raw) ? raw.map(String)
          : String(raw).split('-').map(function (x) { return x.trim(); });
        codes.forEach(function (code) {
          if (code && code !== '0') ignoredTimetableCells++;
        });
      });
      teachers.push(teacher);
    });
    classes.sort();
    return {
      classes: classes, teachers: teachers, cells: [],
      // Named in the import summary, never silent (bundle C17):
      // a teacher with no sections teaches nothing.
      teachersWithoutSections: teachers.filter(function (t) {
        return !arr(t.classes).length;
      }).map(function (t) { return t.name; }),
      schoolCalendar: parseSchoolCalendar(schoolInfo,
        { anchorDate: input.importDate }),
      subjectMappings: subjectMappings,
      ignoredTimetableCells: ignoredTimetableCells,
      timetable: { cells: [], generatedAt: null, complete: false, unplaced: [] }
    };
  }

  /*
   * dropForeignImportedCells(state) -> count dropped.
   * Cells that were never generated by this program (no generatedAt,
   * no generation fingerprint) can only be the old portal timetable
   * adopted by an earlier import, or foreign data. Under Mahmoud's
   * import rule they must not stay trapped in the draft/file after an
   * update and skew loads/audits: drop them on load. A timetable the
   * program generated (generatedAt/fingerprint present), including
   * hand edits after generation, is his work and is never touched.
   */
  function dropForeignImportedCells(state) {
    var tt = state && state.timetable;
    if (!tt || !arr(tt.cells).length) return 0;
    if (tt.generatedAt || tt.generationFingerprint) return 0;
    var dropped = tt.cells.length;
    tt.cells = [];
    tt.complete = false;
    tt.unplaced = [];
    return dropped;
  }

  // ---------- storage pure helpers (draft / linked file) ----------
  function makeDraft(state) {
    return { savedAt: new Date().toISOString(), state: clone(state) };
  }
  function parseDraft(json) {
    try {
      var obj = typeof json === 'string' ? JSON.parse(json) : json;
      if (!obj || typeof obj !== 'object') return null;
      if (obj.state && typeof obj.state === 'object')
        return { savedAt: obj.savedAt || null, state: migrateStateSubjects(obj.state) };
      if (obj.version != null && obj.config) // a bare state saved directly
        return { savedAt: obj.updatedAt || null, state: migrateStateSubjects(obj) };
      return null;
    } catch (e) { return null; }
  }
  /*
   * externalChange(draftMeta, fileMeta) -> bool
   * draftMeta: {savedAt, fileLastModified?} — fileLastModified is the linked
   *   file's lastModified as known when the draft was based on it.
   * fileMeta: {lastModified?, savedAt?} — current linked-file metadata.
   * True when the file changed outside the program since the draft's base.
   */
  function externalChange(draftMeta, fileMeta) {
    if (!draftMeta || !fileMeta) return false;
    if (draftMeta.fileLastModified != null && fileMeta.lastModified != null)
      return num(fileMeta.lastModified) > num(draftMeta.fileLastModified);
    if (fileMeta.lastModified != null && draftMeta.savedAt) {
      var draftTime = Date.parse(draftMeta.savedAt);
      if (isFinite(draftTime)) return num(fileMeta.lastModified) > draftTime;
    }
    if (fileMeta.savedAt && draftMeta.savedAt)
      return Date.parse(fileMeta.savedAt) > Date.parse(draftMeta.savedAt);
    return false;
  }
  /*
   * savePlan({fsaSupported, permission, fileChanged}) ->
   * 'write' | 'warn-external' | 'permission-denied' | 'unsupported-fallback'
   * The caller keeps the browser draft in every non-'write' case and must
   * never claim the linked file (or Drive sync) succeeded.
   */
  function savePlan(input) {
    input = input || {};
    if (!input.fsaSupported) return 'unsupported-fallback';
    if (input.permission !== 'granted') return 'permission-denied';
    if (input.fileChanged) return 'warn-external';
    return 'write';
  }
  /* jsonOverwriteDecision({size, text}) -> {needsConfirm, nonEmpty}
     Audit 2026-12-29 (bundle A3): «إنشاء ملف جديد» over an existing
     non-empty timetable.json (and saving after declining to load a
     linked existing file) overwrote it with no program check. Any
     chosen file with real content needs an explicit confirmation
     naming the overwrite; an empty/new file does not. */
  function jsonOverwriteDecision(fileInfo) {
    fileInfo = fileInfo || {};
    var text = fileInfo.text != null ? String(fileInfo.text) : null;
    var nonEmpty = text != null
      ? text.trim().length > 0
      : num(fileInfo.size) > 0;
    return { nonEmpty: nonEmpty, needsConfirm: nonEmpty };
  }
  /* fileNewerThanDraft(fileUpdatedAt, draftContentUpdatedAt) -> bool
     Audit 2026-12-29 (bundle A4): auto-load compared the file's
     content time with the draft's SAVED time, which advances on
     every autosave (even a no-change portal merge), so a genuinely
     newer file could never load again. Compare content with
     content: the file loads only when its updatedAt is newer than
     the draft state's own updatedAt. */
  function fileNewerThanDraft(fileUpdatedAt, draftContentUpdatedAt) {
    var f = fileUpdatedAt ? Date.parse(fileUpdatedAt) : NaN;
    if (!isFinite(f)) return false;
    var d = draftContentUpdatedAt ? Date.parse(draftContentUpdatedAt) : NaN;
    return !isFinite(d) || f > d;
  }
  /* True when two draft states are byte-identical content, so the
     autosave must not rewrite the draft or advance its saved time
     (bundle A4: a no-change auto-merge was doing exactly that). */
  function draftContentUnchanged(existingState, nextState) {
    if (!existingState || !nextState) return false;
    try {
      return JSON.stringify(existingState) === JSON.stringify(nextState);
    } catch (e) { return false; }
  }

  return {
    CONFIG: CONFIG,
    DAYS: CONFIG.DAYS,
    PORTAL_SUBJECTS: CONFIG.portalSubjects,
    normalizeSubjectName: normalizeSubjectName,
    matchSubject: matchSubject,
    canonicalSubject: canonicalSubject,
    canonicalSubjects: canonicalSubjects,
    canonicalPlan: canonicalPlan,
    SUBJECT_ABBREVIATIONS: SUBJECT_ABBREVIATIONS,
    subjectAbbreviation: subjectAbbreviation,
    SUBJECT_DISPLAY_ORDER: SUBJECT_DISPLAY_ORDER,
    ACTIVITY_SUBJECTS: ACTIVITY_SUBJECTS,
    TEACHER_TYPES: TEACHER_TYPES,
    sortSubjectsForDisplay: sortSubjectsForDisplay,
    visibleSubjectsForDisplay: visibleSubjectsForDisplay,
    teacherTypeOf: teacherTypeOf,
    isGroupTeacher: isGroupTeacher,
    GROUP_TEACHER_TYPES: GROUP_TEACHER_TYPES,
    syncPlanFromActivityThird: syncPlanFromActivityThird,
    applyPlanCellEdit: applyPlanCellEdit,
    officialPlanProblems: officialPlanProblems,
    planTotalProblems: planTotalProblems,
    timetableReadiness: timetableReadiness,
    printExportGate: printExportGate,
    defaultChosenSections: defaultChosenSections,
    dedupeWarnings: dedupeWarnings,
    planCellSectionValues: planCellSectionValues,
    officialPlanSectionDiff: officialPlanSectionDiff,
    teacherTypeLabel: teacherTypeLabel,
    sortTeachersForDisplay: sortTeachersForDisplay,
    addManualTeacher: addManualTeacher,
    migrateStateSubjects: migrateStateSubjects,
    teacherRowsView: teacherRowsView,
    groupTeachersView: groupTeachersView,
    staffingNeeds: staffingNeeds,
    noteLegacySectionsCorrected: noteLegacySectionsCorrected,
    settleLegacyWarningAfterGeneration: settleLegacyWarningAfterGeneration,
    staffingSheet: staffingSheet,
    planSheet: planSheet,
    THIRD_LANGUAGES: CONFIG.thirdLanguages,
    normalizeThirdLanguage: normalizeThirdLanguage,
    thirdLanguageOf: thirdLanguageOf,
    resolveSubject: resolveSubject,
    isThirdLanguageSubject: isThirdLanguageSubject,
    gradeOfClass: gradeOfClass,
    gradesPresent: gradesPresent,
    sectionsByGrade: sectionsByGrade,
    planByGradeOf: planByGradeOf,
    planForGrade: planForGrade,
    planValidation: planValidation,
    planFixSuggestion: planFixSuggestion,
    previewThirdLanguage: previewThirdLanguage,
    ACTIVITY_LABELS: ACTIVITY_LABELS,
    activityLabel: activityLabel,
    normalizeActivitySubjects: normalizeActivitySubjects,
    activitySubjectsOf: activitySubjectsOf,
    distributeActivityPeriods: distributeActivityPeriods,
    previewActivitySubjects: previewActivitySubjects,
    previewOfficialPlan: previewOfficialPlan,
    redistributeActivitySubjects: redistributeActivitySubjects,
    generationModeOf: generationModeOf,
    freshStartState: freshStartState,
    sectionDistributionModel: sectionDistributionModel,
    sectionDistributionLoads: sectionDistributionLoads,
    applySectionDistribution: applySectionDistribution,
    planRowVisible: planRowVisible,
    GRADE_COLORS: GRADE_COLORS,
    gradeColor: gradeColor,
    normalizePhone: normalizePhone,
    coverWhatsAppMessage: coverWhatsAppMessage,
    coverWhatsAppLink: coverWhatsAppLink,
    ABSENCE_REASONS: ABSENCE_REASONS,
    normalizeAbsenceReason: normalizeAbsenceReason,
    defaultTiming: defaultTiming, normalizeTiming: normalizeTiming,
    ramadanTiming: ramadanTiming, reducePlanForRamadan: reducePlanForRamadan,
    switchTimetableMode: switchTimetableMode,
    applyRestoredTimetable: applyRestoredTimetable,
    timingOf: timingOf, buildTiming: buildTiming,
    periodTime: periodTime, periodTimeLabel: periodTimeLabel,
    timingGroupForClass: timingGroupForClass, scheduleFor: scheduleFor,
    shortTeacherName: shortTeacherName, teacherDisplayName: teacherDisplayName,
    mergeFreeRuns: mergeFreeRuns,
    DUTY_PERIODS: DUTY_PERIODS, DUTY_PERIOD_DEFS: DUTY_PERIOD_DEFS,
    DUTY_PLACE_CATALOG: DUTY_PLACE_CATALOG, dutyPeriodTime: dutyPeriodTime,
    dutyPlacesForPeriod: dutyPlacesForPeriod, dutyPeople: dutyPeople,
    busDutyPeople: busDutyPeople, dutyExemptPeople: dutyExemptPeople,
    busEligibleTeachers: busEligibleTeachers,
    dutyPersonName: dutyPersonName,
    dutyConflict: dutyConflict, dutyCounts: dutyCounts,
    dutySandwiched: dutySandwiched,
    dutyOverlapAssignment: dutyOverlapAssignment,
    teacherDutyLimit: teacherDutyLimit, dutyLimitAllows: dutyLimitAllows,
    dutySuggestedLimits: dutySuggestedLimits,
    dutyDensityLoad: dutyDensityLoad,
    dutyManualOptions: dutyManualOptions,
    dutyFixedOptions: dutyFixedOptions,
    teacherDuties: teacherDuties,
    defaultDuties: defaultDuties, normalizeDuties: normalizeDuties,
    dutiesOf: dutiesOf, autoAssignDuties: autoAssignDuties, dutySummary: dutySummary,
    dutyClassifyTiming: dutyClassifyTiming,
    dutyCanonicalTiming: dutyCanonicalTiming,
    dutyBlockedInfo: dutyBlockedInfo,
    dutyTeacherBand: dutyTeacherBand,
    dutyQuotaPlan: dutyQuotaPlan, dutyApplyQuotas: dutyApplyQuotas,
    defaultBuses: defaultBuses, normalizeBuses: normalizeBuses,
    lastPeriodOfDay: lastPeriodOfDay,
    busEligibleTeachers: busEligibleTeachers,
    busSupervisorsOnDay: busSupervisorsOnDay,
    busDutyView: busDutyView, autoAssignBuses: autoAssignBuses,
    validateBusAssignment: validateBusAssignment,
    validateBusSupervisor: validateBusSupervisor,
    dutiesPrintFit: dutiesPrintFit,
    generationMetrics: generationMetrics, timetableQuality: timetableQuality,
    teacherQualitySummary: teacherQualitySummary,
    CONSTRAINT_DEFS: CONSTRAINT_DEFS, CONSTRAINT_PRIORITIES: CONSTRAINT_PRIORITIES,
    normalizeConstraints: normalizeConstraints, constraintsOf: constraintsOf,
    constraintProblems: constraintProblems,
    constraintViolations: constraintViolations, wizardStepStatus: wizardStepStatus,
    programmingRuleViolations: programmingRuleViolations,
    dailySubjectRepair: dailySubjectRepair,
    generationFingerprint: generationFingerprint,
    generationStale: generationStale, STALE_NOTICE: STALE_NOTICE,
    constraintHighlights: constraintHighlights,
    formatViolationDetail: formatViolationDetail,
    alertSummaryLine: alertSummaryLine, conflictCause: conflictCause,
    ALERT_DETAIL_LIMIT: ALERT_DETAIL_LIMIT,
    addGroupLesson: addGroupLesson,
    dayLoadTargets: dayLoadTargets,
    teacherDayTargets: teacherDayTargets,
    teacherAvailableDays: teacherAvailableDays,
    thirdLanguageSuggestion: thirdLanguageSuggestion,
    defaultState: defaultState,
    classLabel: classLabel, nextSectionCode: nextSectionCode,
    slots: slots,
    planForClass: planForClass,
    planSectionGroups: planSectionGroups,
    thirdAppliesToClass: thirdAppliesToClass,
    thirdPeriodsForClass: thirdPeriodsForClass,
    requiredLessons: requiredLessons,
    teacherLoads: teacherLoads,
    lessonAssignmentsOf: lessonAssignmentsOf,
    overloadedTeacherLessons: overloadedTeacherLessons,
    vacancyRedistributionTargets: vacancyRedistributionTargets,
    redistributeLesson: redistributeLesson,
    redistributedOrigin: redistributedOrigin,
    returnRedistributedLesson: returnRedistributedLesson,
    returnAllRedistributedLessons: returnAllRedistributedLessons,
    netRedistributedMoves: netRedistributedMoves,
    vacancyPlanAdjustments: vacancyPlanAdjustments,
    vacancyPlanNotes: vacancyPlanNotes,
    redistributedChipsForTeacher: redistributedChipsForTeacher,
    vacancySummary: vacancySummary,
    teacherLoadAudit: teacherLoadAudit,
    planOverrideMoves: planOverrideMoves,
    planDistribution: planDistribution,
    applyPlanDistribution: applyPlanDistribution,
    planDistributionWithoutVacancyCover: planDistributionWithoutVacancyCover,
    applyRedistributionWithoutVacancyCover: applyRedistributionWithoutVacancyCover,
    planTeacherLoadsRefresh: planTeacherLoadsRefresh,
    teacherLoadTotals: teacherLoadTotals,
    applyTeacherLoadsRefresh: applyTeacherLoadsRefresh,
    maxConsecutiveLimits: maxConsecutiveLimits,
    maxConsecutiveBands: maxConsecutiveBands,
    remapTeacherIds: remapTeacherIds,
    migrateRedistributedLessons: migrateRedistributedLessons,
    syncRedistributedCellMoved: syncRedistributedCellMoved,
    effectiveMax: effectiveMax,
    isFreeBlocked: isFreeBlocked,
    FREE_REASONS: FREE_REASONS, freeReasonInfo: freeReasonInfo,
    normalizeHomeroomClass: normalizeHomeroomClass,
    homeroomTeacherForClass: homeroomTeacherForClass,
    homeroomConstraintOf: homeroomConstraintOf,
    homeroomSubjectOf: homeroomSubjectOf,
    fridayFillWant: fridayFillWant,
    teacherFridayDensity: teacherFridayDensity,
    fridayFillTargets: fridayFillTargets,
    fridayShortfallWeight: fridayShortfallWeight,
    fridayShortfallScore: fridayShortfallScore,
    fridayFillRepair: fridayFillRepair,
    mandatoryFailureReport: mandatoryFailureReport,
    violationWhoShort: violationWhoShort,
    changedFromBaseCount: changedFromBaseCount,
    fallbackBeatsRepair: fallbackBeatsRepair,
    repeatExcess: repeatExcess,
    setHomeroomTeacher: setHomeroomTeacher,
    normalizeFreeReason: normalizeFreeReason,
    freeCellsForTeacher: freeCellsForTeacher, freeLegend: freeLegend,
    matchingFreeCondition: matchingFreeCondition,
    freeConditionEditDays: freeConditionEditDays,
    freeDayIsFull: freeDayIsFull,
    generate: generate, generateMulti: generateMulti,
    waiveAndComplete: waiveAndComplete,
    diagnoseCompletionBlocker: diagnoseCompletionBlocker,
    annealOptimize: annealOptimize,
    mandatoryImpossibility: mandatoryImpossibility,
    mandatoryProvenBound: mandatoryProvenBound,
    generationCandidateSummary: generationCandidateSummary,
    compareGenerationCandidates: compareGenerationCandidates,
    backupsOf: backupsOf, nextBackupRef: nextBackupRef,
    createTimetableBackup: createTimetableBackup,
    createGenerationDraft: createGenerationDraft,
    generationDraftsOf: generationDraftsOf,
    restoreTimetableBackup: restoreTimetableBackup,
    restoreFullBackup: restoreFullBackup, parseFullBackup: parseFullBackup,
    isFullBackup: isFullBackup,
    currentTimetableBackedUp: currentTimetableBackedUp,
    cellsSignature: cellsSignature, timetableDiff: timetableDiff,
    redistributeSelected: redistributeSelected,
    suggestLessonMoves: suggestLessonMoves,
    proposeDragMove: proposeDragMove,
    autoFixConflicts: autoFixConflicts,
    redistributeErrors: redistributeErrors,
    validateCells: validateCells,
    previewEdit: previewEdit,
    directEditCells: directEditCells, editLoadDeltas: editLoadDeltas,
    teacherOwnsClass: teacherOwnsClass,
    pushEditUndo: pushEditUndo, popEditUndo: popEditUndo,
    timetableConflicts: timetableConflicts,
    step6SaveCheck: step6SaveCheck,
    sectionTotals: sectionTotals,
    formalCells: formalCells,
    configOf: configOf,
    rankSubstitutes: rankSubstitutes,
    coverBlockReason: coverBlockReason, isCoverBlocked: isCoverBlocked,
    coverEffectiveLoad: coverEffectiveLoad, coversInMonth: coversInMonth,
    chosenTeacherOfProposal: chosenTeacherOfProposal,
    assignedElsewhereAtSlot: assignedElsewhereAtSlot,
    availableSubstitutes: availableSubstitutes,
    proposalChoiceConflicts: proposalChoiceConflicts,
    eventSteps: eventSteps, proposalSteps: proposalSteps,
    proposalChoiceEvents: proposalChoiceEvents,
    visualCoverCandidates: visualCoverCandidates,
    absentIdsAtSlot: absentIdsAtSlot,
    validateApprovalEvents: validateApprovalEvents,
    validateDutyAssignment: validateDutyAssignment,
    validateFixedDutyAssignment: validateFixedDutyAssignment,
    validateLessonMoveProposal: validateLessonMoveProposal,
    violationIncreases: violationIncreases,
    draftWriteDecision: draftWriteDecision,
    printFitFontPx: printFitFontPx,
    proposeCovers: proposeCovers, absencePlan: absencePlan,
    collectCoverNeeds: collectCoverNeeds,
    lessonCancelled: lessonCancelled,
    swapPartnerDate: swapPartnerDate,
    eligibleCoverPlan: eligibleCoverPlan,
    applyCoverQuotas: applyCoverQuotas,
    parseSchoolCalendar: parseSchoolCalendar,
    weekIdentity: weekIdentity, isoWeekId: isoWeekId,
    nextPrintRef: nextPrintRef, printRefLabel: printRefLabel,
    proposeSwap: proposeSwap,
    proposeCrossDaySwap: proposeCrossDaySwap,
    reshapeDay: reshapeDay,
    coverReport: coverReport, eventLogRows: eventLogRows,
    dayView: dayView,
    exportSheets: exportSheets,
    reserveSheets: reserveSheets,
    portalDayColumns: portalDayColumns,
    applyToTeacherRows: applyToTeacherRows,
    parsePortalData: parsePortalData,
    normalizeTeacherName: normalizeTeacherName,
    stableTeacherId: stableTeacherId,
    matchPortalTeacher: matchPortalTeacher,
    matchPortalTeachers: matchPortalTeachers,
    portalMergeDeletions: portalMergeDeletions,
    unionClasses: unionClasses,
    generationFeasibility: generationFeasibility,
    generationReplacementCheck: generationReplacementCheck,
    pruneGenerationDrafts: pruneGenerationDrafts,
    GENERATION_DRAFT_LIMIT: GENERATION_DRAFT_LIMIT,
    coverCreditTeacherId: coverCreditTeacherId,
    coversThisWeek: coversThisWeek,
    dropForeignImportedCells: dropForeignImportedCells,
    makeDraft: makeDraft,
    parseDraft: parseDraft,
    externalChange: externalChange,
    savePlan: savePlan,
    jsonOverwriteDecision: jsonOverwriteDecision,
    fileNewerThanDraft: fileNewerThanDraft,
    draftContentUnchanged: draftContentUnchanged,
    mergeBackupLists: mergeBackupLists
  };
});
