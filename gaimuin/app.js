(() => {
  "use strict";

  const DATA = window.GAIMUIN_DATA;
  if (!DATA) {
    document.body.innerHTML = "<p style='padding:2rem;color:red'>questions.js の読み込みに失敗しました。</p>";
    return;
  }

  const STORAGE_KEY = "gaimuin1-study-v2";
  const QUESTIONS = DATA.questions;
  const GROUPS = DATA.groups;
  const CATEGORIES = DATA.categories;
  const MOCK_SETS = DATA.mockSets;
  const CAT_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
  const GROUP_MAP = Object.fromEntries(GROUPS.map((g) => [g.id, g]));
  const Q_MAP = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));

  const DAY_MS = 24 * 60 * 60 * 1000;
  // SRS Lv.0〜5 の次回復習間隔（日）
  const SRS_INTERVALS = { 0: 0, 1: 0, 2: 1, 3: 3, 4: 7, 5: 14 };
  const SRS_LABELS = {
    0: "未学習",
    1: "Lv.1 要復習",
    2: "Lv.2 学習中",
    3: "Lv.3 記憶中",
    4: "Lv.4 定着",
    5: "Lv.5 マスター",
  };

  // ==========================================
  // 永続化ステート
  // ==========================================
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function defaultState() {
    return {
      records: {},      // { [qid]: { attempts, correct, lastResult, level(0-5), nextReviewAt, updatedAt } }
      bookmarks: {},    // { [qid]: true }
      mockHistory: [],  // [{ mockId, date, title, score, maxScore, passed, oxScore, choiceScore, elapsedSec }]
      activeMock: null,
      dailyCounts: {},  // { "YYYY-MM-DD": number }
      lastContext: null,// { type: "group"|"category"|"all", id, title, qid }
      sound: false,
    };
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (!raw || typeof raw !== "object") return defaultState();
      return Object.assign(defaultState(), raw);
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore quota error
    }
  }

  // ==========================================
  // Web Audio API 効果音（軽量・外部ファイル不要）
  // ==========================================
  let audioCtx = null;
  function playTone(kind) {
    if (!state.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;

      const beep = (freq, start, dur, type = "sine", vol = 0.08) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(vol, start);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };

      if (kind === "ok") {
        beep(880, now, 0.12, "sine", 0.07);
        beep(1174.66, now + 0.09, 0.22, "sine", 0.08);
      } else if (kind === "partial") {
        beep(659.25, now, 0.14, "triangle", 0.07);
      } else {
        beep(220, now, 0.18, "triangle", 0.07);
      }
    } catch {
      // ignore audio errors
    }
  }

  // ==========================================
  // 採点・SRS計算ユーティリティ
  // ==========================================
  function scoreQuestion(q, userSel) {
    const sel = Array.isArray(userSel) ? userSel : [];
    if (sel.length === 0) return { earned: 0, status: "blank" };
    const ans = q.answer;
    if (q.type === "multi") {
      let hits = 0;
      sel.forEach((v) => { if (ans.includes(v)) hits++; });
      if (hits === 2 && sel.length === 2) return { earned: 10, status: "ok" };
      if (hits === 1) return { earned: 5, status: "partial" };
      return { earned: 0, status: "bad" };
    }
    const ok = sel.length === 1 && sel[0] === ans[0];
    return { earned: ok ? q.points : 0, status: ok ? "ok" : "bad" };
  }

  function recordResult(q, userSel) {
    const res = scoreQuestion(q, userSel);
    if (res.status === "blank") return { res, prevLevel: 0, newLevel: 0, nextDays: 0 };

    const now = Date.now();
    const rec = state.records[q.id] || {
      attempts: 0,
      correct: 0,
      lastResult: "bad",
      level: 0,
      nextReviewAt: 0,
      updatedAt: 0,
    };
    const prevLevel = rec.level || 0;
    rec.attempts += 1;
    if (res.status === "ok") {
      rec.correct += 1;
      rec.level = prevLevel <= 1 ? 2 : Math.min(5, prevLevel + 1);
    } else {
      rec.level = 1;
    }
    const nextDays = SRS_INTERVALS[rec.level] || 0;
    rec.nextReviewAt = now + nextDays * DAY_MS;
    rec.lastResult = res.status;
    rec.updatedAt = now;
    state.records[q.id] = rec;

    // 今日の解答数カウント
    const tk = todayKey();
    state.dailyCounts[tk] = (state.dailyCounts[tk] || 0) + 1;

    return { res, prevLevel, newLevel: rec.level, nextDays };
  }

  function getDueSrsQuestions() {
    const now = Date.now();
    return QUESTIONS.filter((q) => {
      const r = state.records[q.id];
      if (!r) return false;
      return r.level === 1 || (r.nextReviewAt && r.nextReviewAt <= now);
    }).sort((a, b) => {
      const ra = state.records[a.id];
      const rb = state.records[b.id];
      return (ra.level - rb.level) || (ra.nextReviewAt - rb.nextReviewAt);
    });
  }

  function computeStreak() {
    let streak = 0;
    const d = new Date();
    // 今日まだ解いていなくても昨日まで続いていればカウントを継続表示
    const tk = todayKey();
    if (!state.dailyCounts[tk]) {
      d.setDate(d.getDate() - 1);
    }
    while (true) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      if (state.dailyCounts[key] && state.dailyCounts[key] > 0) {
        streak++;
        d.setDate(d.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return [h, m, r].map((n) => String(n).padStart(2, "0")).join(":");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function tagClass(tag) {
    if (tag === "計算") return "tag-calc";
    if (tag === "法改正") return "tag-law";
    if (tag === "一種特有") return "tag-unique";
    return "accent";
  }

  function typeLabel(q) {
    if (q.type === "ox") return "○×式（2点）";
    if (q.type === "multi") return "五肢択二（10点・各5点）";
    return "五肢択一（10点）";
  }

  function choiceNumLabel(q, idx) {
    if (q.type === "ox") return idx === 0 ? "○" : "×";
    return String(idx + 1);
  }

  function formatAnswerText(q, indices) {
    if (!indices || indices.length === 0) return "未解答";
    return indices.map((i) => {
      if (q.type === "ox") return q.choices[i];
      return `${i + 1}. ${q.choices[i]}`;
    }).join(" ／ ");
  }

  function formatDetailHtml(detailText) {
    const lines = String(detailText || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    return lines.map((line) => {
      if (/^・肢\d+（.*○.*）/.test(line) || /^・肢\d+（適法|適用される|該当しない○|普通決議○|非該当○/.test(line)) {
        return `<div class="exp-line exp-limb-ok">${escapeHtml(line)}</div>`;
      }
      if (/^・肢\d+/.test(line)) {
        return `<div class="exp-line exp-limb-bad">${escapeHtml(line)}</div>`;
      }
      if (/^【(使う公式|ステップ|計算|解法)/.test(line)) {
        return `<div class="exp-line exp-step">${escapeHtml(line)}</div>`;
      }
      return `<div class="exp-line">${escapeHtml(line)}</div>`;
    }).join("");
  }

  // ==========================================
  // DOM 参照
  // ==========================================
  const $ = (id) => document.getElementById(id);
  const homeArea = $("home-area");
  const mainTabs = $("main-tabs");
  const tabPanels = {
    subjects: $("panel-subjects"),
    mock: $("panel-mock"),
    special: $("panel-special"),
    review: $("panel-review"),
    cheatsheet: $("panel-cheatsheet"),
  };
  const runnerView = $("runner-view");
  const resultView = $("result-view");

  let session = null;
  let lastResultPayload = null;
  let currentTab = "subjects";

  // ==========================================
  // 画面切替
  // ==========================================
  function showHome(tabName) {
    stopTimer();
    runnerView.hidden = true;
    resultView.hidden = true;
    homeArea.hidden = false;

    if (tabName) currentTab = tabName;
    Object.entries(tabPanels).forEach(([k, el]) => {
      el.hidden = k !== currentTab;
    });
    mainTabs.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === currentTab);
    });

    renderSoundButton();
    renderHero();
    renderGroupsAndCategories();
    renderMockHome();
    renderSpecialCards();
    renderReviewTab();
    renderCheatsheet();
  }

  function showRunner() {
    homeArea.hidden = true;
    resultView.hidden = true;
    runnerView.hidden = false;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showResult() {
    stopTimer();
    homeArea.hidden = true;
    runnerView.hidden = true;
    resultView.hidden = false;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function renderSoundButton() {
    const btn = $("btn-sound-toggle");
    btn.textContent = state.sound ? "効果音: ON" : "効果音: OFF";
    btn.classList.toggle("sound-on", !!state.sound);
  }

  // ==========================================
  // ヒーロー＆ダッシュボード描画
  // ==========================================
  function renderHero() {
    const total = QUESTIONS.length;
    const recs = state.records;
    let solved = 0;
    let mastered = 0;
    let totalAtt = 0;
    let totalOk = 0;

    QUESTIONS.forEach((q) => {
      const r = recs[q.id];
      if (r) {
        solved++;
        if ((r.level || 0) >= 2 && r.lastResult === "ok") mastered++;
        totalAtt += r.attempts || 0;
        totalOk += r.correct || 0;
      }
    });

    const solvedPct = Math.round((solved / total) * 100);
    const masteredPct = Math.round((mastered / total) * 100);
    $("hero-progress-text").textContent = `${solved} / ${total} 問 解答済（定着 ${masteredPct}%）`;
    $("hero-bar-solved").style.width = `${solvedPct}%`;
    $("hero-bar-mastered").style.width = `${masteredPct}%`;

    $("stat-today").textContent = `${state.dailyCounts[todayKey()] || 0} 問`;
    $("stat-streak").textContent = `${computeStreak()} 日`;
    $("stat-acc").textContent = totalAtt > 0 ? `${Math.round((totalOk / totalAtt) * 100)}%` : "—";

    if (state.mockHistory.length > 0) {
      const best = Math.max(...state.mockHistory.map((h) => h.score));
      $("stat-best").textContent = `${best} / 440`;
    } else {
      $("stat-best").textContent = "— / 440";
    }

    const dueSrs = getDueSrsQuestions();
    $("hero-srs-count").textContent = String(dueSrs.length);
    $("btn-hero-srs").disabled = dueSrs.length === 0;

    // 「つづきから」メインCTA
    const contBtn = $("btn-hero-continue");
    const firstUnsolved = QUESTIONS.find((q) => !state.records[q.id]);
    if (state.lastContext && state.lastContext.title) {
      contBtn.textContent = `つづきから：${state.lastContext.title}`;
    } else if (firstUnsolved && solved > 0) {
      contBtn.textContent = `未解答のつづきから（${firstUnsolved.id}〜）`;
    } else {
      contBtn.textContent = "1問目から演習を始める";
    }
  }

  // ==========================================
  // 4大科目 & 15細目描画
  // ==========================================
  function filterByType(qs) {
    const tFilter = $("practice-type-filter").value;
    if (tFilter === "ox") return qs.filter((q) => q.type === "ox");
    if (tFilter === "choice") return qs.filter((q) => q.type !== "ox");
    return qs;
  }

  function orderPracticeQuestions(qs, resumeFromUnsolved = false) {
    const ord = $("practice-order").value;
    if (ord === "shuffle") return shuffle(qs);
    if (ord === "unsolved") {
      return qs.slice().sort((a, b) => {
        const ra = state.records[a.id];
        const rb = state.records[b.id];
        const pa = !ra ? 0 : ra.lastResult !== "ok" ? 1 : 2;
        const pb = !rb ? 0 : rb.lastResult !== "ok" ? 1 : 2;
        return pa - pb;
      });
    }
    if (resumeFromUnsolved) {
      const firstIdx = qs.findIndex((q) => !state.records[q.id]);
      if (firstIdx > 0) {
        return [...qs.slice(firstIdx), ...qs.slice(0, firstIdx)];
      }
    }
    return qs;
  }

  function renderGroupsAndCategories() {
    // 4大科目カード
    const gContainer = $("group-grid");
    gContainer.innerHTML = GROUPS.map((g) => {
      const allQs = QUESTIONS.filter((q) => q.group === g.id);
      const filtered = filterByType(allQs);
      const solvedCnt = allQs.filter((q) => state.records[q.id]).length;
      const okCnt = allQs.filter((q) => state.records[q.id]?.lastResult === "ok").length;
      const solvedPct = Math.round((solvedCnt / allQs.length) * 100);
      const okPct = Math.round((okCnt / allQs.length) * 100);
      const oxCnt = allQs.filter((q) => q.type === "ox").length;
      const chCnt = allQs.length - oxCnt;
      const calcCnt = allQs.filter((q) => q.tags.includes("計算")).length;
      const ctaLabel = solvedCnt > 0 && solvedCnt < allQs.length ? "つづきから解く" : "演習を始める";

      return `
        <div class="group-card" style="border-top-color:${g.accent}">
          <div class="group-card-head">
            <h3>${escapeHtml(g.name)}</h3>
            <span class="badge">${filtered.length} 問</span>
          </div>
          <p class="group-sub">${escapeHtml(g.subtitle)}</p>
          <div class="progress-track">
            <div class="progress-fill mastered" style="width:${okPct}%"></div>
            <div class="progress-fill solved" style="width:${solvedPct}%"></div>
          </div>
          <div class="group-stats">
            <span>○× ${oxCnt} · 5択 ${chCnt}${calcCnt ? ` · 計算 ${calcCnt}` : ""}</span>
            <span>定着 ${okCnt}/${allQs.length}（${okPct}%）</span>
          </div>
          <div class="group-actions">
            <button type="button" class="btn primary sm" data-group-resume="${g.id}" ${filtered.length === 0 ? "disabled" : ""}>${ctaLabel}</button>
            <button type="button" class="btn sm" data-group-shuffle="${g.id}" ${filtered.length === 0 ? "disabled" : ""}>ランダム10問</button>
          </div>
        </div>
      `;
    }).join("");

    gContainer.querySelectorAll("button[data-group-resume]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = btn.dataset.groupResume;
        const g = GROUP_MAP[gid];
        const qs = orderPracticeQuestions(filterByType(QUESTIONS.filter((q) => q.group === gid)), true);
        state.lastContext = { type: "group", id: gid, title: g.name };
        saveState();
        startPractice(`${g.name}（つづきから）`, qs);
      });
    });

    gContainer.querySelectorAll("button[data-group-shuffle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = btn.dataset.groupShuffle;
        const g = GROUP_MAP[gid];
        const qs = shuffle(filterByType(QUESTIONS.filter((q) => q.group === gid))).slice(0, 10);
        startPractice(`${g.name} ランダム10問`, qs);
      });
    });

    // 15細目カード
    const cContainer = $("category-groups");
    cContainer.innerHTML = GROUPS.map((g) => {
      const cats = CATEGORIES.filter((c) => c.group === g.id);
      const cards = cats.map((cat) => {
        const allCatQs = QUESTIONS.filter((q) => q.category === cat.id);
        const filtered = filterByType(allCatQs);
        const okCnt = allCatQs.filter((q) => state.records[q.id]?.lastResult === "ok").length;
        const pct = allCatQs.length ? Math.round((okCnt / allCatQs.length) * 100) : 0;
        const oxCnt = allCatQs.filter((q) => q.type === "ox").length;
        const chCnt = allCatQs.length - oxCnt;
        return `
          <button type="button" class="cat-card" data-cat="${cat.id}" ${filtered.length === 0 ? "disabled" : ""}>
            <div class="cat-card-top">
              <span class="cat-name">${escapeHtml(cat.name)}</span>
              <span class="cat-count">${filtered.length} 問</span>
            </div>
            <div class="mini-bar"><span style="width:${pct}%"></span></div>
            <div class="cat-meta">
              <span>○× ${oxCnt} · 5択 ${chCnt}</span>
              <span>定着 ${okCnt}/${allCatQs.length}（${pct}%）</span>
            </div>
          </button>
        `;
      }).join("");
      return `
        <div class="field-group">
          <h3>${escapeHtml(g.name)}</h3>
          <div class="cat-list">${cards}</div>
        </div>
      `;
    }).join("");

    cContainer.querySelectorAll(".cat-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.dataset.cat;
        const qs = orderPracticeQuestions(filterByType(QUESTIONS.filter((q) => q.category === cid)), true);
        if (qs.length === 0) return;
        state.lastContext = { type: "category", id: cid, title: CAT_MAP[cid].short };
        saveState();
        startPractice(`細目演習：${CAT_MAP[cid].short}`, qs);
      });
    });
  }

  // ==========================================
  // 模試ホーム描画（独立3回分＋ランダム）
  // ==========================================
  function renderMockHome() {
    const banner = $("resume-mock-banner");
    if (state.activeMock && Array.isArray(state.activeMock.qids) && state.activeMock.qids.length > 0) {
      const m = state.activeMock;
      const ansCnt = Object.values(m.answers || {}).filter((a) => Array.isArray(a) && a.length > 0).length;
      $("resume-mock-info").textContent = `${m.title}（${ansCnt} / ${m.qids.length} 問解答済 · 残り ${formatSec(m.remainSec)}）`;
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }

    const cardsEl = $("mock-set-cards");
    const fixedHtml = MOCK_SETS.map((ms, idx) => {
      const hist = state.mockHistory.filter((h) => h.mockId === ms.id);
      let bestLine = "未受験 · 全15科目網羅 · 計算 " + ms.calcCount + " 問";
      if (hist.length > 0) {
        const best = Math.max(...hist.map((h) => h.score));
        const passed = best >= 308;
        bestLine = `最高 ${best} / 440 点（${passed ? "合格済" : "再挑戦"} · ${hist.length}回受験）`;
      }
      return `
        <div class="mode-card">
          <div class="mode-tag">独立セット ${idx + 1} / 3（重複ゼロ）</div>
          <h3>${escapeHtml(ms.title)}</h3>
          <p>${escapeHtml(ms.desc)}</p>
          <div class="mock-best-line">${escapeHtml(bestLine)}</div>
          <button type="button" class="btn primary" data-start-mock="${ms.id}">この模試を開始（160分）</button>
        </div>
      `;
    }).join("");

    const randomHtml = `
      <div class="mode-card">
        <div class="mode-tag">全500問プールから自動生成</div>
        <h3>ランダムCBT模擬試験（100問 / 440点）</h3>
        <p>全500問から本番比率（○×70問＋五肢択一24問＋五肢択二6問）で毎回ランダムに100問を抽出して出題します。</p>
        <div class="mock-best-line">何度でも新しい組み合わせで演習可能</div>
        <button type="button" class="btn" data-start-mock="random">ランダム模試を開始（160分）</button>
      </div>
    `;

    cardsEl.innerHTML = fixedHtml + randomHtml;
    cardsEl.querySelectorAll("button[data-start-mock]").forEach((btn) => {
      btn.addEventListener("click", () => startMock(btn.dataset.startMock));
    });

    const histBlock = $("mock-history-block");
    const histList = $("mock-history-list");
    if (state.mockHistory.length === 0) {
      histBlock.hidden = true;
      return;
    }
    histBlock.hidden = false;
    histList.innerHTML = state.mockHistory.slice().reverse().slice(0, 12).map((h) => {
      const dt = new Date(h.date);
      const ds = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, "0")}/${String(dt.getDate()).padStart(2, "0")} ${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
      const badge = h.passed
        ? `<span class="badge tag-unique">合格</span>`
        : `<span class="badge tag-law">不合格</span>`;
      return `
        <div class="history-item">
          <div>
            <strong>${escapeHtml(h.title)}</strong>
            <span class="muted" style="margin-left:0.5rem;font-size:0.78rem">${ds}</span>
          </div>
          <div class="row-actions">
            ${badge}
            <strong>${h.score} / ${h.maxScore} 点</strong>
            <span class="muted" style="font-size:0.78rem">(○× ${h.oxScore}/140 · 5択 ${h.choiceScore}/300)</span>
          </div>
        </div>
      `;
    }).join("");
  }

  // ==========================================
  // テーマ特訓
  // ==========================================
  function renderSpecialCards() {
    const sets = [
      {
        id: "calc",
        tag: "1問10点・合否の最大のカギ",
        title: "計算問題 集中特訓（全56問）",
        desc: "信用取引の追証・債券各種利回り・経過利子・CBパリティ・先物/オプション損益・ストラドル・CAPM・財務比率・株式譲渡税を完全網羅。全問ステップ解説＆画面電卓つき。",
        filter: (q) => q.tags.includes("計算"),
      },
      {
        id: "unique",
        tag: "二種にはない一種独自範囲",
        title: "一種特有（信用取引＆デリバティブ）特訓",
        desc: "信用取引・先物・オプション・スワップ・特定店頭デリバティブなど、一種合格の山場となる独自論点だけを集中的に演習します。",
        filter: (q) => q.tags.includes("一種特有"),
      },
      {
        id: "law",
        tag: "2024〜2026年 現行制度完全対応",
        title: "最新法改正・制度変更ピックアップ",
        desc: "2026年5月施行TOB30%ルール・市場内取引対象化、東証15:30延伸＆クロージング・オークション、第1・3四半期報告書廃止、新NISAを総確認。",
        filter: (q) => q.tags.includes("法改正"),
      },
      {
        id: "multi",
        tag: "1問10点（各5点部分点）",
        title: "五肢択二（2つ選択）集中特訓",
        desc: "正確な知識の切り分けが問われる五肢択二形式だけを集めて演習します。",
        filter: (q) => q.type === "multi",
      },
      {
        id: "choice5",
        tag: "配点300点（全体の68%）攻略",
        title: "五肢選択式（10点問題）シャッフル30問",
        desc: "配点の大きい五肢選択問題（全163問）からランダムに30問を抽出する実戦ドリル。",
        filter: (q) => q.type !== "ox",
        limit: 30,
        doShuffle: true,
      },
      {
        id: "hot",
        tag: "スキマ時間の総復習に最適",
        title: "超頻出ベスト30問クイック演習",
        desc: "全15科目から「超頻出」タグが付いた鉄板問題だけをランダムに30問出題します。",
        filter: (q) => q.tags.includes("超頻出"),
        limit: 30,
        doShuffle: true,
      },
    ];

    const container = $("special-cards");
    container.innerHTML = sets.map((s) => {
      const qs = QUESTIONS.filter(s.filter);
      const count = s.limit ? Math.min(s.limit, qs.length) : qs.length;
      return `
        <div class="mode-card">
          <div class="mode-tag">${escapeHtml(s.tag)}</div>
          <h3>${escapeHtml(s.title)}</h3>
          <p>${escapeHtml(s.desc)}</p>
          <button type="button" class="btn primary" data-special="${s.id}">演習を開始（${count}問）</button>
        </div>
      `;
    }).join("");

    container.querySelectorAll("button[data-special]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = sets.find((x) => x.id === btn.dataset.special);
        let qs = QUESTIONS.filter(s.filter);
        if (s.doShuffle) qs = shuffle(qs);
        if (s.limit) qs = qs.slice(0, s.limit);
        startPractice(s.title, qs);
      });
    });
  }

  // ==========================================
  // 復習・問題検索 & チートシート
  // ==========================================
  function renderReviewTab() {
    const srsQs = getDueSrsQuestions();
    const wrongQs = QUESTIONS.filter((q) => state.records[q.id] && state.records[q.id].lastResult !== "ok");
    const bmQs = QUESTIONS.filter((q) => state.bookmarks[q.id]);
    const unsolvedQs = QUESTIONS.filter((q) => !state.records[q.id]);

    $("rev-srs-count").textContent = `${srsQs.length} 問`;
    $("rev-wrong-count").textContent = `${wrongQs.length} 問`;
    $("rev-bm-count").textContent = `${bmQs.length} 問`;
    $("rev-unsolved-count").textContent = `${unsolvedQs.length} 問`;

    $("btn-review-srs").disabled = srsQs.length === 0;
    $("btn-review-wrong").disabled = wrongQs.length === 0;
    $("btn-review-bm").disabled = bmQs.length === 0;
    $("btn-review-unsolved").disabled = unsolvedQs.length === 0;

    renderSearchResults();
  }

  function matchQuestion(q, kw) {
    if (!kw) return true;
    const cat = CAT_MAP[q.category]?.name || "";
    const hay = `${q.id} ${cat} ${q.tags.join(" ")} ${q.keywords.join(" ")} ${q.question} ${q.choices.join(" ")} ${q.summary} ${q.detail} ${q.basis}`.toLowerCase();
    return hay.includes(kw);
  }

  function renderSearchResults() {
    const kw = ($("question-search").value || "").trim().toLowerCase();
    const list = QUESTIONS.filter((q) => matchQuestion(q, kw));

    const el = $("search-results");
    if (list.length === 0) {
      el.innerHTML = `<p class="muted">該当する問題が見つかりませんでした。</p>`;
      return;
    }

    el.innerHTML = list.slice(0, 60).map((q) => {
      const rec = state.records[q.id];
      const lv = rec ? (rec.level || 0) : 0;
      const bmMark = state.bookmarks[q.id] ? "★" : "";
      return `
        <div class="search-item">
          <div class="search-item-head">
            <div class="row-actions">
              <strong>${q.id}</strong>
              <span class="badge muted-badge">${escapeHtml(CAT_MAP[q.category].short)}</span>
              <span class="badge">${typeLabel(q)}</span>
              <span class="badge srs-lv${lv}">${SRS_LABELS[lv]}</span>
              <span>${bmMark}</span>
            </div>
            <button type="button" class="btn sm" data-open-q="${q.id}">この問題を解く</button>
          </div>
          <div class="search-item-q">${escapeHtml(q.question.slice(0, 140))}${q.question.length > 140 ? "…" : ""}</div>
        </div>
      `;
    }).join("") + (list.length > 60 ? `<p class="muted" style="text-align:center">※上位60件を表示中（全${list.length}件）。キーワードで絞り込んでください。</p>` : "");

    el.querySelectorAll("button[data-open-q]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = Q_MAP[btn.dataset.openQ];
        if (q) startPractice(`検索から演習（${q.id}）`, [q]);
      });
    });
  }

  function renderCheatsheet() {
    const kw = ($("cheat-search").value || "").trim().toLowerCase();
    const container = $("cheatsheet-content");
    const blocks = DATA.cheatsheet.map((sec) => {
      const rows = sec.items.filter((it) => {
        if (!kw) return true;
        return `${sec.title} ${it.label} ${it.formula} ${it.note}`.toLowerCase().includes(kw);
      });
      if (rows.length === 0) return "";
      return `
        <div class="cheat-section">
          <h3>${escapeHtml(sec.title)}</h3>
          <div class="cheat-table">
            ${rows.map((it) => `
              <div class="cheat-row">
                <div class="cheat-label">${escapeHtml(it.label)}</div>
                <div class="cheat-formula">${escapeHtml(it.formula)}</div>
                <div class="cheat-note">${escapeHtml(it.note)}</div>
              </div>
            `).join("")}
          </div>
        </div>
      `;
    }).filter(Boolean);

    container.innerHTML = blocks.length > 0
      ? blocks.join("")
      : `<p class="muted">一致する公式・項目が見つかりませんでした。</p>`;
  }

  // ==========================================
  // コマンドパレット (Ctrl+K / ⌘K)
  // ==========================================
  const cmdModal = $("cmd-modal");
  const cmdInput = $("cmd-input");
  const cmdResults = $("cmd-results");

  function openCmdPalette(prefill = "") {
    cmdModal.hidden = false;
    cmdInput.value = prefill;
    renderCmdResults();
    setTimeout(() => cmdInput.focus(), 10);
  }

  function closeCmdPalette() {
    cmdModal.hidden = true;
  }

  function renderCmdResults() {
    const kw = (cmdInput.value || "").trim().toLowerCase();
    const qMatches = QUESTIONS.filter((q) => matchQuestion(q, kw)).slice(0, 20);
    const cheatMatches = [];
    if (kw) {
      DATA.cheatsheet.forEach((sec) => {
        sec.items.forEach((it) => {
          if (`${sec.title} ${it.label} ${it.formula} ${it.note}`.toLowerCase().includes(kw)) {
            cheatMatches.push({ sec: sec.title, item: it });
          }
        });
      });
    }

    const parts = [];
    if (cheatMatches.length > 0) {
      parts.push(`<div class="muted" style="font-size:0.74rem;font-weight:700;padding:0.2rem 0.4rem;">公式・法改正チートシート（${cheatMatches.length}件）</div>`);
      cheatMatches.slice(0, 5).forEach((m) => {
        parts.push(`
          <button type="button" class="cmd-item" data-cmd-cheat="${escapeHtml(m.item.label)}">
            <div class="cmd-item-top"><span class="badge tag-calc">公式</span><strong>${escapeHtml(m.item.label)}</strong></div>
            <div class="cmd-item-text">${escapeHtml(m.item.formula.replace(/\n/g, " / "))}</div>
          </button>
        `);
      });
    }

    parts.push(`<div class="muted" style="font-size:0.74rem;font-weight:700;padding:0.2rem 0.4rem;">問題検索（${qMatches.length}件表示）</div>`);
    if (qMatches.length === 0) {
      parts.push(`<p class="muted" style="padding:0.5rem;">一致する問題が見つかりませんでした。</p>`);
    } else {
      qMatches.forEach((q) => {
        parts.push(`
          <button type="button" class="cmd-item" data-cmd-qid="${q.id}">
            <div class="cmd-item-top">
              <strong>${q.id}</strong>
              <span class="badge muted-badge">${escapeHtml(CAT_MAP[q.category].short)}</span>
              <span class="badge">${typeLabel(q)}</span>
            </div>
            <div class="cmd-item-text">${escapeHtml(q.question.slice(0, 110))}${q.question.length > 110 ? "…" : ""}</div>
          </button>
        `);
      });
    }

    cmdResults.innerHTML = parts.join("");
    cmdResults.querySelectorAll("button[data-cmd-qid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = Q_MAP[btn.dataset.cmdQid];
        closeCmdPalette();
        if (q) startPractice(`クイック検索（${q.id}）`, [q]);
      });
    });
    cmdResults.querySelectorAll("button[data-cmd-cheat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const label = btn.dataset.cmdCheat;
        closeCmdPalette();
        $("cheat-search").value = label;
        showHome("cheatsheet");
      });
    });
  }

  $("btn-open-cmd").addEventListener("click", () => openCmdPalette(""));
  $("cmd-close").addEventListener("click", closeCmdPalette);
  cmdModal.addEventListener("click", (e) => {
    if (e.target === cmdModal) closeCmdPalette();
  });
  cmdInput.addEventListener("input", renderCmdResults);

  // ==========================================
  // 模試・演習の開始
  // ==========================================
  function buildRandomMockQuestions() {
    const ox = shuffle(QUESTIONS.filter((q) => q.type === "ox")).slice(0, 70);
    const single = shuffle(QUESTIONS.filter((q) => q.type === "single")).slice(0, 24);
    const multi = shuffle(QUESTIONS.filter((q) => q.type === "multi")).slice(0, 6);
    return [...ox, ...shuffle([...single, ...multi])];
  }

  function startMock(mockId) {
    if (state.activeMock && !confirm("中断中の模擬試験があります。破棄して新しい模擬試験を開始しますか？")) {
      return;
    }
    let qids;
    let title;
    if (mockId === "random") {
      qids = buildRandomMockQuestions().map((q) => q.id);
      title = "ランダムCBT模擬試験（100問 / 440点）";
    } else {
      const ms = MOCK_SETS.find((m) => m.id === mockId) || MOCK_SETS[0];
      qids = ms.qids.slice();
      title = ms.title;
      mockId = ms.id;
    }

    const totalSec = DATA.meta.mockTimeMinutes * 60;
    session = {
      mode: "exam",
      mockId,
      title,
      qids,
      answers: {},
      checked: {},
      peeked: {},
      srsFeedback: {},
      flags: {},
      idx: 0,
      remainSec: totalSec,
      totalSec,
      timerId: null,
    };
    persistActiveMock();
    openRunnerSession();
  }

  function resumeMock() {
    if (!state.activeMock) return;
    const m = state.activeMock;
    session = {
      mode: "exam",
      mockId: m.mockId || "random",
      title: m.title,
      qids: m.qids,
      answers: m.answers || {},
      checked: {},
      peeked: {},
      srsFeedback: {},
      flags: m.flags || {},
      idx: Math.min(m.currentIdx || 0, m.qids.length - 1),
      remainSec: typeof m.remainSec === "number" ? m.remainSec : DATA.meta.mockTimeMinutes * 60,
      totalSec: m.totalSec || DATA.meta.mockTimeMinutes * 60,
      timerId: null,
    };
    openRunnerSession();
  }

  function startPractice(title, qs) {
    if (!qs || qs.length === 0) return;
    session = {
      mode: "practice",
      mockId: null,
      title,
      qids: qs.map((q) => q.id),
      answers: {},
      checked: {},
      peeked: {},
      srsFeedback: {},
      flags: {},
      idx: 0,
      remainSec: 0,
      totalSec: 0,
      timerId: null,
    };
    openRunnerSession();
  }

  function persistActiveMock() {
    if (!session || session.mode !== "exam") return;
    state.activeMock = {
      mockId: session.mockId,
      title: session.title,
      qids: session.qids,
      answers: session.answers,
      flags: session.flags,
      currentIdx: session.idx,
      remainSec: session.remainSec,
      totalSec: session.totalSec,
    };
    saveState();
  }

  function stopTimer() {
    if (session && session.timerId) {
      clearInterval(session.timerId);
      session.timerId = null;
    }
  }

  function startExamTimer() {
    stopTimer();
    const timerEl = $("runner-timer");
    timerEl.hidden = false;
    const update = () => {
      timerEl.textContent = formatSec(session.remainSec);
      timerEl.classList.toggle("low", session.remainSec <= 600);
    };
    update();
    session.timerId = setInterval(() => {
      session.remainSec -= 1;
      update();
      if (session.remainSec % 10 === 0) persistActiveMock();
      if (session.remainSec <= 0) {
        stopTimer();
        alert("試験時間（160分）が終了しました。採点結果を表示します。");
        finishSession(true);
      }
    }, 1000);
  }

  function openRunnerSession() {
    showRunner();
    $("runner-title").textContent = session.title;
    const isExam = session.mode === "exam";
    $("btn-finish-exam").textContent = isExam ? "採点して終了" : "結果サマリー";
    $("runner-timer").hidden = !isExam;
    if (isExam) startExamTimer();
    renderCurrentQuestion();
    renderNavGrid();
  }

  // ==========================================
  // 問題レンダリング・解答処理
  // ==========================================
  function renderCurrentQuestion() {
    const qid = session.qids[session.idx];
    const q = Q_MAP[qid];
    const userSel = session.answers[qid] || [];
    const isChecked = !!session.checked[qid];
    const isPeeked = !!session.peeked[qid];
    const isExam = session.mode === "exam";

    $("runner-progress").textContent = `${session.idx + 1} / ${session.qids.length}`;
    const pct = Math.round(((session.idx + 1) / session.qids.length) * 100);
    $("runner-progress-bar").style.width = `${pct}%`;

    $("q-num").textContent = `第 ${session.idx + 1} 問（${q.id}）`;
    $("q-type-badge").textContent = typeLabel(q);
    $("q-cat-badge").textContent = CAT_MAP[q.category].short;

    const lv = state.records[qid]?.level || 0;
    const srsBadge = $("q-srs-badge");
    srsBadge.textContent = SRS_LABELS[lv];
    srsBadge.className = `badge srs-lv${lv}`;

    $("q-tags").innerHTML = (q.tags || []).map((t) =>
      `<span class="badge ${tagClass(t)}">${escapeHtml(t)}</span>`
    ).join("");

    const flagBtn = $("btn-flag");
    const isFlagged = !!session.flags[qid];
    flagBtn.classList.toggle("on-flag", isFlagged);
    flagBtn.textContent = isFlagged ? "⚑ 見直し中" : "⚑ 見直し";

    const bmBtn = $("btn-bookmark");
    const isBm = !!state.bookmarks[qid];
    bmBtn.classList.toggle("on-bm", isBm);
    bmBtn.textContent = isBm ? "★ しおり済" : "☆ しおり";

    $("q-text").textContent = q.question;

    const hintEl = $("q-hint");
    if (q.type === "multi") {
      hintEl.hidden = false;
      hintEl.textContent = `【五肢択二】正しい選択肢を 2つ 選んでください（現在 ${userSel.length} / 2 選択中 · 1つ正解で5点、2つ正解で10点）`;
    } else {
      hintEl.hidden = true;
    }

    const choicesEl = $("q-choices");
    choicesEl.classList.toggle("ox-grid", q.type === "ox");
    choicesEl.innerHTML = q.choices.map((text, idx) => {
      const selected = userSel.includes(idx);
      let cls = "choice-btn";
      if (!isExam && (isChecked || isPeeked)) {
        const isCorrectAns = q.answer.includes(idx);
        if (isCorrectAns) cls += " correct";
        else if (selected && !isCorrectAns) cls += " wrong";
      } else if (selected) {
        cls += " selected";
      }
      const keyTxt = choiceNumLabel(q, idx);
      return `
        <button type="button" class="${cls}" data-cidx="${idx}" ${!isExam && (isChecked || isPeeked) ? "disabled" : ""}>
          <span class="choice-key">${keyTxt}</span>
          <span>${escapeHtml(text)}</span>
        </button>
      `;
    }).join("");

    choicesEl.querySelectorAll(".choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => handleChoiceSelect(Number(btn.dataset.cidx)));
    });

    // 五肢択二確定ボタン
    const submitRow = $("q-submit-row");
    if (!isExam && q.type === "multi" && !isChecked && !isPeeked) {
      submitRow.hidden = false;
      $("btn-check-answer").disabled = userSel.length !== 2;
    } else {
      submitRow.hidden = true;
    }

    // 解答を先に見るボタン（演習モード＆未解答時）
    $("peek-row").hidden = isExam || isChecked || isPeeked;

    // 構造化された丁寧解説ボックス
    const expBox = $("q-explain");
    if (!isExam && (isChecked || isPeeked)) {
      expBox.hidden = false;
      const srsNoteEl = $("explain-srs-note");

      if (isPeeked) {
        expBox.className = "q-explain peek";
        $("explain-head").textContent = `解答と解説（先見モード） ｜ 正解：${formatAnswerText(q, q.answer)}`;
        srsNoteEl.hidden = false;
        srsNoteEl.textContent = "先に解説を確認したため、この問題の習熟度レベルは変化しません。";
      } else {
        const res = scoreQuestion(q, userSel);
        expBox.className = `q-explain ${res.status}`;
        const headText = res.status === "ok"
          ? `○ 正解！（＋${res.earned}点 / ${q.points}点）`
          : res.status === "partial"
            ? `△ 部分点（＋${res.earned}点 / ${q.points}点）`
            : `× 不正解（0点 / ${q.points}点）`;
        $("explain-head").textContent = `${headText} ｜ 正解：${formatAnswerText(q, q.answer)}`;

        const fb = session.srsFeedback[qid];
        if (fb) {
          srsNoteEl.hidden = false;
          srsNoteEl.textContent = fb.nextDays > 0
            ? `習熟度：${SRS_LABELS[fb.prevLevel]} → ${SRS_LABELS[fb.newLevel]}（次は ${fb.nextDays} 日後に「今日の復習」へ再出題）`
            : `習熟度：${SRS_LABELS[fb.newLevel]}（「今日の復習」リストに追加されました）`;
        } else {
          srsNoteEl.hidden = true;
        }
      }

      $("explain-summary").textContent = q.summary;
      $("explain-detail").innerHTML = formatDetailHtml(q.detail);
      $("explain-basis").textContent = q.basis;

      const kwEl = $("explain-keywords");
      kwEl.innerHTML = (q.keywords || []).map((kw) =>
        `<button type="button" class="kw-chip" data-kw="${escapeHtml(kw)}">#${escapeHtml(kw)}</button>`
      ).join("");
      kwEl.querySelectorAll(".kw-chip").forEach((chip) => {
        chip.addEventListener("click", () => openCmdPalette(chip.dataset.kw));
      });
    } else {
      expBox.hidden = true;
    }

    // 前後ボタン
    const isFirst = session.idx === 0;
    const isLast = session.idx === session.qids.length - 1;
    $("btn-prev").disabled = isFirst;
    $("m-btn-prev").disabled = isFirst;
    const nextLbl = isLast ? (isExam ? "採点して終了" : "結果サマリーへ") : "次の問題 →";
    $("btn-next").textContent = nextLbl;
    $("m-btn-next").textContent = isLast ? "終了" : "次へ →";
  }

  function handleChoiceSelect(cidx) {
    const qid = session.qids[session.idx];
    const q = Q_MAP[qid];
    const isExam = session.mode === "exam";
    if (!isExam && (session.checked[qid] || session.peeked[qid])) return;

    let sel = (session.answers[qid] || []).slice();
    if (q.type === "multi") {
      if (sel.includes(cidx)) sel = sel.filter((x) => x !== cidx);
      else {
        if (sel.length >= 2) sel.shift();
        sel.push(cidx);
        sel.sort((a, b) => a - b);
      }
      session.answers[qid] = sel;
    } else {
      session.answers[qid] = [cidx];
      if (!isExam) {
        session.checked[qid] = true;
        const fb = recordResult(q, session.answers[qid]);
        session.srsFeedback[qid] = fb;
        playTone(fb.res.status);
        saveState();
      }
    }

    if (isExam) persistActiveMock();
    renderCurrentQuestion();
    renderNavGrid();
  }

  function confirmMultiAnswer() {
    const qid = session.qids[session.idx];
    const q = Q_MAP[qid];
    const sel = session.answers[qid] || [];
    if (sel.length !== 2) return;
    session.checked[qid] = true;
    const fb = recordResult(q, sel);
    session.srsFeedback[qid] = fb;
    playTone(fb.res.status);
    saveState();
    renderCurrentQuestion();
    renderNavGrid();
  }

  function renderNavGrid() {
    const grid = $("nav-grid");
    const isExam = session.mode === "exam";
    let answered = 0;

    grid.innerHTML = session.qids.map((qid, i) => {
      const sel = session.answers[qid] || [];
      const q = Q_MAP[qid];
      const hasAns = q.type === "multi" ? sel.length === 2 : sel.length > 0;
      if (hasAns) answered++;

      const cls = ["nav-tile"];
      if (i === session.idx) cls.push("cur");
      else if (!isExam && session.checked[qid]) cls.push(scoreQuestion(q, sel).status);
      else if (hasAns) cls.push("done");
      if (session.flags[qid]) cls.push("flagged");

      return `<button type="button" class="${cls.join(" ")}" data-nidx="${i}">${i + 1}</button>`;
    }).join("");

    $("nav-answered-count").textContent = `${answered} / ${session.qids.length} 解答済`;
    grid.querySelectorAll(".nav-tile").forEach((btn) => {
      btn.addEventListener("click", () => {
        session.idx = Number(btn.dataset.nidx);
        if (isExam) persistActiveMock();
        renderCurrentQuestion();
        renderNavGrid();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  // ==========================================
  // 採点・結果画面
  // ==========================================
  function finishSession(force = false) {
    if (!session) return;
    const isExam = session.mode === "exam";
    if (!force && isExam) {
      const unanswered = session.qids.filter((qid) => {
        const q = Q_MAP[qid];
        const sel = session.answers[qid] || [];
        return q.type === "multi" ? sel.length < 2 : sel.length === 0;
      }).length;
      const msg = unanswered > 0
        ? `まだ未解答（または選択不足）の問題が ${unanswered} 問あります。このまま採点して終了しますか？`
        : "全問の採点を行い、結果を表示しますか？";
      if (!confirm(msg)) return;
    }

    stopTimer();

    let totalScore = 0;
    let maxScore = 0;
    let oxScore = 0;
    let oxMax = 0;
    let choiceScore = 0;
    let choiceMax = 0;
    let okCount = 0;
    let partialCount = 0;
    let badCount = 0;
    let blankCount = 0;
    const catStats = {};
    const items = [];

    session.qids.forEach((qid, idx) => {
      const q = Q_MAP[qid];
      const sel = session.answers[qid] || [];
      const res = isExam ? recordResult(q, sel).res : scoreQuestion(q, sel);

      maxScore += q.points;
      totalScore += res.earned;
      if (q.type === "ox") {
        oxMax += q.points;
        oxScore += res.earned;
      } else {
        choiceMax += q.points;
        choiceScore += res.earned;
      }

      if (res.status === "ok") okCount++;
      else if (res.status === "partial") partialCount++;
      else if (res.status === "blank") blankCount++;
      else badCount++;

      const cs = catStats[q.category] || { earned: 0, max: 0, ok: 0, total: 0 };
      cs.earned += res.earned;
      cs.max += q.points;
      cs.total += 1;
      if (res.status === "ok") cs.ok += 1;
      catStats[q.category] = cs;

      items.push({ num: idx + 1, q, sel, res, flagged: !!session.flags[qid] });
    });

    const pct = maxScore ? Math.round((totalScore / maxScore) * 1000) / 10 : 0;
    const passLine = Math.ceil(maxScore * 0.7);
    const passed = totalScore >= passLine;

    if (isExam) {
      state.mockHistory.push({
        mockId: session.mockId || "random",
        date: Date.now(),
        title: session.title,
        score: totalScore,
        maxScore,
        passed,
        oxScore,
        choiceScore,
        elapsedSec: Math.max(0, session.totalSec - session.remainSec),
      });
      state.activeMock = null;
      saveState();
    } else {
      saveState();
    }

    lastResultPayload = {
      isExam,
      title: session.title,
      totalScore,
      maxScore,
      passLine,
      passed,
      pct,
      oxScore,
      oxMax,
      choiceScore,
      choiceMax,
      okCount,
      partialCount,
      badCount,
      blankCount,
      catStats,
      items,
      elapsedSec: isExam ? Math.max(0, session.totalSec - session.remainSec) : null,
    };

    renderResultReport(lastResultPayload, "all");
    showResult();
  }

  function renderResultReport(p, filter) {
    $("result-kicker").textContent = p.title;
    $("result-score").textContent = `${p.totalScore} / ${p.maxScore} 点（${p.pct}%）`;
    const timeText = p.elapsedSec != null ? ` · 所要時間 ${formatSec(p.elapsedSec)}` : "";
    $("result-sub").textContent = `合格基準（70%）：${p.passLine}点以上 · 正解 ${p.okCount} / 部分点 ${p.partialCount} / 不正解 ${p.badCount} / 未解答 ${p.blankCount}${timeText}`;

    const verdictEl = $("result-verdict");
    verdictEl.textContent = p.passed ? "合格ライン達成" : `不合格（あと ${p.passLine - p.totalScore} 点）`;
    verdictEl.classList.toggle("fail", !p.passed);

    const calcItems = p.items.filter((it) => it.q.tags.includes("計算"));
    const calcEarned = calcItems.reduce((s, it) => s + it.res.earned, 0);
    const calcMax = calcItems.reduce((s, it) => s + it.q.points, 0);

    $("result-breakdown").innerHTML = `
      <div class="bd-box"><span>○×式（2点問題）</span><strong>${p.oxScore} / ${p.oxMax} 点</strong></div>
      <div class="bd-box"><span>五肢選択式（10点問題）</span><strong>${p.choiceScore} / ${p.choiceMax} 点</strong></div>
      <div class="bd-box"><span>計算問題</span><strong>${calcMax > 0 ? `${calcEarned} / ${calcMax} 点` : "出題なし"}</strong></div>
      <div class="bd-box"><span>得点率</span><strong>${p.pct}%</strong></div>
    `;

    $("result-categories").innerHTML = CATEGORIES.filter((c) => p.catStats[c.id]).map((c) => {
      const s = p.catStats[c.id];
      const cp = s.max ? Math.round((s.earned / s.max) * 100) : 0;
      const barCls = cp >= 70 ? "good" : cp < 50 ? "poor" : "";
      return `
        <div class="cat-bar-row">
          <span>${escapeHtml(c.short)}</span>
          <div class="cat-bar-track"><div class="cat-bar-fill ${barCls}" style="width:${cp}%"></div></div>
          <strong>${s.earned}/${s.max}点 (${cp}%)</strong>
        </div>
      `;
    }).join("");

    const wrongItems = p.items.filter((it) => it.res.status !== "ok");
    $("btn-result-retry-wrong").disabled = wrongItems.length === 0;
    $("btn-result-retry-wrong").textContent = `間違えた問題だけ復習（${wrongItems.length}問）`;

    document.querySelectorAll("button[data-rfilter]").forEach((btn) => {
      btn.classList.toggle("active-filter", btn.dataset.rfilter === filter);
    });

    const shown = p.items.filter((it) => {
      if (filter === "wrong") return it.res.status !== "ok";
      if (filter === "flagged") return it.flagged;
      return true;
    });

    $("result-list").innerHTML = shown.length === 0
      ? `<p class="muted">該当する問題はありません。</p>`
      : shown.map((it) => {
          const stLabel = it.res.status === "ok"
            ? `<span class="badge tag-unique">○ 正解 ＋${it.res.earned}点</span>`
            : it.res.status === "partial"
              ? `<span class="badge tag-calc">△ 部分点 ＋${it.res.earned}点</span>`
              : it.res.status === "blank"
                ? `<span class="badge muted-badge">— 未解答 0点</span>`
                : `<span class="badge tag-law">× 不正解 0点</span>`;
          const flagBadge = it.flagged ? `<span class="badge tag-calc">⚑ 見直し</span>` : "";
          return `
            <div class="res-item ${it.res.status === "blank" ? "bad" : it.res.status}">
              <div class="res-item-head">
                <div class="row-actions">
                  <strong>第${it.num}問（${it.q.id}）</strong>
                  <span class="badge muted-badge">${escapeHtml(CAT_MAP[it.q.category].short)}</span>
                  <span class="badge">${typeLabel(it.q)}</span>
                  ${flagBadge}
                </div>
                <div>${stLabel}</div>
              </div>
              <div class="res-item-q">${escapeHtml(it.q.question)}</div>
              <div class="res-item-ans">
                <strong>あなたの解答：</strong>${escapeHtml(formatAnswerText(it.q, it.sel))}<br>
                <strong>正解：</strong>${escapeHtml(formatAnswerText(it.q, it.q.answer))}
              </div>
              <div class="res-item-exp"><strong>【要点】</strong>${escapeHtml(it.q.summary)}

${escapeHtml(it.q.detail)}

<strong>根拠・公式：</strong>${escapeHtml(it.q.basis)}</div>
            </div>
          `;
        }).join("");
  }

  // ==========================================
  // CBT 画面ソフトウェア電卓
  // ==========================================
  const calcModal = $("calc-modal");
  const calcDisplay = $("calc-display");
  const calcExpr = $("calc-expr");
  const calcState = { cur: "0", prev: null, op: null, resetNext: false, memory: 0 };

  function renderCalc() {
    calcDisplay.textContent = calcState.cur;
    const opSym = { "+": "+", "-": "−", "*": "×", "/": "÷" }[calcState.op] || "";
    calcExpr.textContent = calcState.prev !== null && calcState.op
      ? `${calcState.prev} ${opSym}`
      : (calcState.memory !== 0 ? `M=${calcState.memory}` : "");
  }

  function calcCompute(a, b, op) {
    if (op === "+") return a + b;
    if (op === "-") return a - b;
    if (op === "*") return a * b;
    if (op === "/") return b === 0 ? NaN : a / b;
    return b;
  }

  function formatCalcNum(n) {
    if (!Number.isFinite(n)) return "Error";
    return String(Number(n.toPrecision(12)));
  }

  function handleCalcKey(k) {
    if (k === "C") {
      calcState.cur = "0"; calcState.prev = null; calcState.op = null; calcState.resetNext = false;
    } else if (k === "CE") {
      calcState.cur = "0"; calcState.resetNext = false;
    } else if (k === "BS") {
      if (calcState.resetNext) return;
      calcState.cur = calcState.cur.length <= 1 ? "0" : calcState.cur.slice(0, -1);
    } else if (k === "sign") {
      if (calcState.cur !== "0" && calcState.cur !== "Error") {
        calcState.cur = calcState.cur.startsWith("-") ? calcState.cur.slice(1) : "-" + calcState.cur;
      }
    } else if (k === "%") {
      const val = parseFloat(calcState.cur);
      if (Number.isFinite(val)) { calcState.cur = formatCalcNum(val / 100); calcState.resetNext = true; }
    } else if (k === "M+") {
      const val = parseFloat(calcState.cur);
      if (Number.isFinite(val)) calcState.memory += val;
    } else if (k === "MR") {
      calcState.cur = formatCalcNum(calcState.memory); calcState.resetNext = true;
    } else if (["+", "-", "*", "/"].includes(k)) {
      const val = parseFloat(calcState.cur);
      if (!Number.isFinite(val)) return;
      if (calcState.prev !== null && calcState.op && !calcState.resetNext) {
        const res = calcCompute(calcState.prev, val, calcState.op);
        calcState.cur = formatCalcNum(res);
        calcState.prev = Number.isFinite(res) ? res : null;
      } else {
        calcState.prev = val;
      }
      calcState.op = k;
      calcState.resetNext = true;
    } else if (k === "=") {
      if (calcState.prev === null || !calcState.op) return;
      const val = parseFloat(calcState.cur);
      const res = calcCompute(calcState.prev, val, calcState.op);
      calcState.cur = formatCalcNum(res);
      calcState.prev = null; calcState.op = null; calcState.resetNext = true;
    } else {
      if (calcState.cur === "Error" || calcState.resetNext) {
        calcState.cur = k === "." ? "0." : (k === "00" ? "0" : k);
        calcState.resetNext = false;
      } else if (k === ".") {
        if (!calcState.cur.includes(".")) calcState.cur += ".";
      } else if (k === "00") {
        if (calcState.cur !== "0") calcState.cur += "00";
      } else {
        calcState.cur = calcState.cur === "0" ? k : calcState.cur + k;
      }
    }
    renderCalc();
  }

  function toggleCalc() {
    calcModal.hidden = !calcModal.hidden;
    renderCalc();
  }

  $("calc-keys").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-k]");
    if (btn) handleCalcKey(btn.dataset.k);
  });
  $("btn-toggle-calc").addEventListener("click", toggleCalc);
  $("m-btn-calc").addEventListener("click", toggleCalc);
  $("calc-close").addEventListener("click", () => { calcModal.hidden = true; });

  // ==========================================
  // イベント配線
  // ==========================================
  $("btn-sound-toggle").addEventListener("click", () => {
    state.sound = !state.sound;
    saveState();
    renderSoundButton();
    if (state.sound) playTone("ok");
  });

  mainTabs.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => showHome(btn.dataset.tab));
  });

  // ヒーローCTA
  $("btn-hero-continue").addEventListener("click", () => {
    const ctx = state.lastContext;
    if (ctx && ctx.type === "group" && GROUP_MAP[ctx.id]) {
      const qs = orderPracticeQuestions(QUESTIONS.filter((q) => q.group === ctx.id), true);
      startPractice(`${ctx.title}（つづきから）`, qs);
      return;
    }
    if (ctx && ctx.type === "category" && CAT_MAP[ctx.id]) {
      const qs = orderPracticeQuestions(QUESTIONS.filter((q) => q.category === ctx.id), true);
      startPractice(`細目演習：${ctx.title}`, qs);
      return;
    }
    startPractice("全500問 通し演習（つづきから）", orderPracticeQuestions(QUESTIONS, true));
  });

  $("btn-hero-srs").addEventListener("click", () => {
    const due = getDueSrsQuestions();
    if (due.length > 0) startPractice(`今日の復習（SRS ${due.length}問）`, due);
  });
  $("btn-hero-calc").addEventListener("click", () => {
    startPractice("計算問題 集中特訓（全56問）", QUESTIONS.filter((q) => q.tags.includes("計算")));
  });
  $("btn-hero-mock").addEventListener("click", () => showHome("mock"));

  // 模試バナー
  $("btn-resume-mock").addEventListener("click", resumeMock);
  $("btn-discard-mock").addEventListener("click", () => {
    if (!confirm("中断中の模擬試験データを破棄しますか？")) return;
    state.activeMock = null;
    saveState();
    renderMockHome();
  });

  // 科目・細目フィルタ
  $("practice-type-filter").addEventListener("change", renderGroupsAndCategories);
  $("btn-start-all-practice").addEventListener("click", () => {
    const qs = orderPracticeQuestions(filterByType(QUESTIONS), true);
    state.lastContext = { type: "all", id: "all", title: "全500問" };
    saveState();
    startPractice("全500問 通し演習", qs);
  });

  // 復習タブ
  $("btn-review-srs").addEventListener("click", () => {
    const due = getDueSrsQuestions();
    startPractice(`今日の復習（SRS ${due.length}問）`, due);
  });
  $("btn-review-wrong").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => state.records[q.id] && state.records[q.id].lastResult !== "ok");
    startPractice("誤答リベンジ演習", qs);
  });
  $("btn-review-bm").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => state.bookmarks[q.id]);
    startPractice("しおり（保存済）問題演習", qs);
  });
  $("btn-review-unsolved").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => !state.records[q.id]);
    startPractice("未解答問題演習", qs);
  });
  $("btn-reset-progress").addEventListener("click", () => {
    if (!confirm("すべての学習履歴・習熟度・しおり・模試履歴を初期化しますか？この操作は取り消せません。")) return;
    state = defaultState();
    saveState();
    showHome("review");
  });

  $("question-search").addEventListener("input", renderSearchResults);
  $("cheat-search").addEventListener("input", renderCheatsheet);

  // Runner actions
  $("btn-exit-runner").addEventListener("click", () => {
    if (session && session.mode === "exam") persistActiveMock();
    calcModal.hidden = true;
    showHome();
  });

  function toggleNavDrawer() {
    const layout = document.querySelector(".runner-layout");
    layout.classList.toggle("nav-hidden");
    if (!layout.classList.contains("nav-hidden") && window.innerWidth <= 900) {
      $("nav-drawer").scrollIntoView({ behavior: "smooth" });
    }
  }
  $("btn-toggle-nav").addEventListener("click", toggleNavDrawer);
  $("m-btn-nav").addEventListener("click", toggleNavDrawer);

  $("btn-flag").addEventListener("click", () => {
    const qid = session.qids[session.idx];
    session.flags[qid] = !session.flags[qid];
    if (session.mode === "exam") persistActiveMock();
    renderCurrentQuestion();
    renderNavGrid();
  });

  $("btn-bookmark").addEventListener("click", () => {
    const qid = session.qids[session.idx];
    if (state.bookmarks[qid]) delete state.bookmarks[qid];
    else state.bookmarks[qid] = true;
    saveState();
    renderCurrentQuestion();
  });

  $("btn-check-answer").addEventListener("click", confirmMultiAnswer);

  $("btn-peek-answer").addEventListener("click", () => {
    if (!session || session.mode === "exam") return;
    const qid = session.qids[session.idx];
    session.peeked[qid] = true;
    renderCurrentQuestion();
  });

  function goPrev() {
    if (!session || session.idx <= 0) return;
    session.idx -= 1;
    if (session.mode === "exam") persistActiveMock();
    renderCurrentQuestion();
    renderNavGrid();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function goNext() {
    if (!session) return;
    if (session.idx < session.qids.length - 1) {
      session.idx += 1;
      if (session.mode === "exam") persistActiveMock();
      renderCurrentQuestion();
      renderNavGrid();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      finishSession(false);
    }
  }

  $("btn-prev").addEventListener("click", goPrev);
  $("m-btn-prev").addEventListener("click", goPrev);
  $("btn-next").addEventListener("click", goNext);
  $("m-btn-next").addEventListener("click", goNext);
  $("btn-finish-exam").addEventListener("click", () => finishSession(false));

  // Result actions
  $("btn-result-back").addEventListener("click", () => showHome());
  $("btn-result-retry-wrong").addEventListener("click", () => {
    if (!lastResultPayload) return;
    const qs = lastResultPayload.items.filter((it) => it.res.status !== "ok").map((it) => it.q);
    startPractice("間違えた問題の復習", qs);
  });
  document.querySelectorAll("button[data-rfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (lastResultPayload) renderResultReport(lastResultPayload, btn.dataset.rfilter);
    });
  });

  // キーボードショートカット
  document.addEventListener("keydown", (e) => {
    // Ctrl+K / Cmd+K でいつでも横断検索を開く
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (cmdModal.hidden) openCmdPalette("");
      else closeCmdPalette();
      return;
    }
    if (!cmdModal.hidden) {
      if (e.key === "Escape") { closeCmdPalette(); e.preventDefault(); }
      return;
    }
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) {
      return;
    }
    if (!calcModal.hidden) {
      if (e.key === "Escape") { calcModal.hidden = true; return; }
      if (/^[0-9.]$/.test(e.key)) { handleCalcKey(e.key); e.preventDefault(); return; }
      if (["+", "-", "*", "/"].includes(e.key)) { handleCalcKey(e.key); e.preventDefault(); return; }
      if (e.key === "Enter" || e.key === "=") { handleCalcKey("="); e.preventDefault(); return; }
      if (e.key === "Backspace") { handleCalcKey("BS"); e.preventDefault(); return; }
      return;
    }
    if (runnerView.hidden || !session) return;

    const q = Q_MAP[session.qids[session.idx]];
    if (e.key === "ArrowLeft") {
      goPrev();
      e.preventDefault();
    } else if (e.key === "ArrowRight") {
      goNext();
      e.preventDefault();
    } else if (e.key === "Enter") {
      if (!$("q-submit-row").hidden && !$("btn-check-answer").disabled) {
        confirmMultiAnswer();
        e.preventDefault();
      } else if (session.mode === "practice" && (session.checked[q.id] || session.peeked[q.id])) {
        goNext();
        e.preventDefault();
      }
    } else if (/^[1-5]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (idx < q.choices.length) {
        handleChoiceSelect(idx);
        e.preventDefault();
      }
    }
  });

  // 初期表示
  $("data-disclaimer").textContent = DATA.meta.note;
  showHome("subjects");
})();
