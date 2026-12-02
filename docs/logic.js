// 宅地建物取引士資格試験 学習アプリ：純粋ロジック（DOM非依存・node でテスト可能）
(function (root) {
  'use strict';

  var KEY = 'takken.progress.v1';
  var HISTORY_MAX = 50;

  // 試験設定の既定値。data.js の DATA.config で上書きできる。
  var DEFAULT_CONFIG = {
    examTitle: '宅地建物取引士資格試験',
    maxScore: 50, passScore: 35, timeLimitMin: 120,
    oxCount: 0, oxPoint: 0, mcCount: 50, mcPoint: 1, chapterTestCount: 20
  };

  function getConfig(data) {
    var c = {}, src = (data && data.config) || {};
    Object.keys(DEFAULT_CONFIG).forEach(function (k) {
      c[k] = (typeof DEFAULT_CONFIG[k] === typeof src[k] && (typeof src[k] !== 'number' || isFinite(src[k]))) ? src[k] : DEFAULT_CONFIG[k];
    });
    return c;
  }

  function gradeOx(q, ans) { return { correct: ans === q.answer }; }
  function gradeMc(q, ans) { return { correct: ans === q.answer }; }
  function kindOf(q) { return q.stem !== undefined ? 'mc' : 'ox'; }

  function emptyProgress() {
    return {
      version: 1,
      position: null,
      lessonsDone: [],
      quizResults: {},
      wrongLog: [],
      chapterTest: {},
      reports: [],
      examHistory: [],
      settings: { passRate: 0.7, unlockAll: false }
    };
  }

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function isStrArr(x) { return Array.isArray(x) && x.every(function (s) { return typeof s === 'string'; }); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }

  // 不正なら理由の文字列、正しければ null
  function validate(p) {
    if (!isObj(p)) return '進捗ファイルの形式が正しくありません';
    if (p.version !== 1) return '対応していないバージョンです';
    if (p.position !== null && !(isObj(p.position) && isNum(p.position.ch) && typeof p.position.lessonId === 'string' &&
      (p.position.page === undefined || (isNum(p.position.page) && p.position.page >= 0 && Math.floor(p.position.page) === p.position.page)))) return 'position が不正です';
    if (!isStrArr(p.lessonsDone)) return 'lessonsDone が不正です';
    if (!isObj(p.quizResults) || !Object.keys(p.quizResults).every(function (k) {
      var r = p.quizResults[k]; return isObj(r) && typeof r.correct === 'boolean' && isNum(r.ts);
    })) return 'quizResults が不正です';
    if (!isStrArr(p.wrongLog)) return 'wrongLog が不正です';
    if (!isObj(p.chapterTest) || !Object.keys(p.chapterTest).every(function (k) {
      var r = p.chapterTest[k]; return isObj(r) && isNum(r.score) && typeof r.passed === 'boolean';
    })) return 'chapterTest が不正です';
    if (!Array.isArray(p.reports) || !p.reports.every(function (r) {
      return isObj(r) && typeof r.id === 'string' && typeof r.memo === 'string';
    })) return 'reports が不正です';
    if (p.examHistory !== undefined && !(Array.isArray(p.examHistory) && p.examHistory.every(function (h) {
      return isObj(h) && isNum(h.ts) && isNum(h.points) && isNum(h.max) && typeof h.pass === 'boolean';
    }))) return 'examHistory が不正です';
    if (!isObj(p.settings) || !isNum(p.settings.passRate) || typeof p.settings.unlockAll !== 'boolean') return 'settings が不正です';
    return null;
  }

  // 古い形式（examHistory なし）を補完して返す（元は変更しない）
  function normalize(p) {
    return Object.assign({}, p, { examHistory: Array.isArray(p.examHistory) ? p.examHistory : [] });
  }

  function loadProgress(storage) {
    var raw;
    try { raw = storage.getItem(KEY); } catch (e) { return { progress: emptyProgress(), ok: false }; }
    if (raw === null || raw === undefined) return { progress: emptyProgress(), ok: true };
    try {
      var p = JSON.parse(raw);
      if (validate(p) === null) return { progress: normalize(p), ok: true };
    } catch (e) { /* 壊れたJSON */ }
    return { progress: emptyProgress(), ok: false };
  }

  function saveProgress(storage, p) {
    try { storage.setItem(KEY, JSON.stringify(p)); return true; } catch (e) { return false; }
  }

  function importProgress(json, current) {
    var p;
    try { p = JSON.parse(json); } catch (e) { return { progress: current, error: 'JSONとして読めませんでした' }; }
    var err = validate(p);
    if (err) return { progress: current, error: err };
    return { progress: normalize(p), error: null };
  }

  function isChapterUnlocked(p, no) {
    if (no <= 1 || p.settings.unlockAll) return true;
    var t = p.chapterTest[no - 1];
    return !!(t && t.passed);
  }

  function examUnlocked(p, data) {
    if (p.settings.unlockAll) return true;
    return data.chapters.every(function (c) { var t = p.chapterTest[c.no]; return !!(t && t.passed); });
  }

  // 分野ごとの問題数に比例した配分（最大剰余法、各分野の問題数が上限）
  function allocate(sizes, n) {
    var total = sizes.reduce(function (a, b) { return a + b; }, 0);
    n = Math.min(n, total);
    var alloc = sizes.map(function (s) { return total ? Math.min(s, Math.floor(s * n / total)) : 0; });
    var left = n - alloc.reduce(function (a, b) { return a + b; }, 0);
    var order = sizes.map(function (s, i) { return i; }).sort(function (a, b) {
      return (sizes[b] * n / total - alloc[b]) - (sizes[a] * n / total - alloc[a]);
    });
    while (left > 0) {
      var moved = false;
      for (var k = 0; k < order.length && left > 0; k++) {
        var i = order[k];
        if (alloc[i] < sizes[i]) { alloc[i]++; left--; moved = true; }
      }
      if (!moved) break;
    }
    return alloc;
  }

  function sample(arr, k, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a.slice(0, k);
  }

  function pick(chapters, field, n, rng) {
    var alloc = allocate(chapters.map(function (c) { return (c[field] || []).length; }), n);
    var out = [];
    chapters.forEach(function (c, i) { out = out.concat(sample(c[field] || [], alloc[i], rng)); });
    return sample(out, out.length, rng);
  }

  function buildExam(data, rng) {
    rng = rng || Math.random;
    var cfg = getConfig(data);
    return { ox: pick(data.chapters, 'ox', cfg.oxCount, rng), mc: pick(data.chapters, 'mc', cfg.mcCount, rng) };
  }

  // 分野別テスト：択一＋○×から最大 n 問（択一を優先して含め、順序はシャッフル）
  function buildChapterTest(chapter, n, rng) {
    rng = rng || Math.random;
    var mc = sample(chapter.mc, Math.min(chapter.mc.length, n), rng);
    var ox = sample(chapter.ox || [], Math.max(0, Math.min((chapter.ox || []).length, n - mc.length)), rng);
    return sample(mc.concat(ox), mc.length + ox.length, rng);
  }

  function chapterOf(id) {
    var m = /^c(\d+)-/.exec(id);
    return m ? parseInt(m[1], 10) : 0;
  }

  // 実際の出題内容に対する満点と合格点（問題数が設定に満たない場合は比例換算）
  function examLimits(exam, data) {
    var cfg = getConfig(data);
    var max = exam.fixed ? exam.ox.concat(exam.mc).reduce(function (a, q) { return a + q.pt; }, 0)
      : exam.ox.length * cfg.oxPoint + exam.mc.length * cfg.mcPoint;
    var pass = max === cfg.maxScore ? cfg.passScore : Math.ceil(cfg.passScore * max / cfg.maxScore);
    return { max: max, pass: pass };
  }

  // answers: { [問題ID]: boolean(○×) | number(択一の番号1〜) }。キーが無い問題は未回答で0点。
  function scoreExam(exam, answers, data) {
    answers = answers || {};
    var cfg = getConfig(data), lim = examLimits(exam, data);
    var points = 0, byChapter = {};
    function one(q, pt, grade) {
      var ch = chapterOf(q.id);
      var b = byChapter[ch] || (byChapter[ch] = { correct: 0, total: 0 });
      b.total++;
      if (Object.prototype.hasOwnProperty.call(answers, q.id) && answers[q.id] !== null && answers[q.id] !== undefined &&
          grade(q, answers[q.id]).correct) {
        b.correct++; points += pt;
      }
    }
    // 固定問題セット（模擬試験1/2）は問題ごとの配点 q.pt を使う
    exam.ox.forEach(function (q) { one(q, exam.fixed ? q.pt : cfg.oxPoint, gradeOx); });
    exam.mc.forEach(function (q) { one(q, exam.fixed ? q.pt : cfg.mcPoint, gradeMc); });
    return { points: points, max: lim.max, passScore: lim.pass, pass: points >= lim.pass, byChapter: byChapter };
  }

  // 模擬試験の成績を履歴に追加した新しい進捗を返す（直近 HISTORY_MAX 件）
  function addExamHistory(p, result, elapsedMs, ts) {
    var entry = { ts: ts === undefined ? Date.now() : ts, points: result.points, max: result.max, pass: result.pass, elapsedMs: elapsedMs };
    if (result.title) entry.title = result.title;
    return Object.assign({}, p, { examHistory: p.examHistory.concat([entry]).slice(-HISTORY_MAX) });
  }

  // 解答を記録した新しい進捗を返す（不正解なら復習リストへ、正解なら外す）
  function recordAnswer(p, id, correct, ts) {
    var results = Object.assign({}, p.quizResults);
    results[id] = { correct: correct, ts: ts === undefined ? Date.now() : ts };
    var wrong = p.wrongLog.filter(function (x) { return x !== id; });
    if (!correct) wrong = p.wrongLog.indexOf(id) >= 0 ? p.wrongLog.slice() : wrong.concat([id]);
    return Object.assign({}, p, { quizResults: results, wrongLog: wrong });
  }

  var api = {
    STORAGE_KEY: KEY, DEFAULT_CONFIG: DEFAULT_CONFIG, getConfig: getConfig,
    gradeOx: gradeOx, gradeMc: gradeMc, kindOf: kindOf, chapterOf: chapterOf,
    emptyProgress: emptyProgress, loadProgress: loadProgress, saveProgress: saveProgress, importProgress: importProgress,
    isChapterUnlocked: isChapterUnlocked, examUnlocked: examUnlocked,
    buildExam: buildExam, buildChapterTest: buildChapterTest, examLimits: examLimits, scoreExam: scoreExam,
    addExamHistory: addExamHistory, recordAnswer: recordAnswer, allocate: allocate
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
