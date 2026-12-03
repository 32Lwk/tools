(() => {
  "use strict";

  const DATA = window.GAIMUIN_DATA;
  if (!DATA) {
    document.body.innerHTML = "<p style='padding:2rem;color:red'>questions.js の読み込みに失敗しました。</p>";
    return;
  }

  const STORAGE_KEY = "gaimuin1-study-v1";
  const QUESTIONS = DATA.questions;
  const CATEGORIES = DATA.categories;
  const CAT_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
  const Q_MAP = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));

  // ==========================================
  // 永続化ステート
  // ==========================================
  function defaultState() {
    return {
      records: {},      // { [qid]: { attempts, correct, lastResult: "ok"|"partial"|"bad", updatedAt } }
      bookmarks: {},    // { [qid]: true }
      mockHistory: [],  // [{ date, title, score, maxScore, passed, oxScore, choiceScore, elapsedSec }]
      activeMock: null, // 中断中の模試 { title, qids, answers, flags, currentIdx, remainSec }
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
  // 採点ユーティリティ（五肢択二の部分点5点対応）
  // ==========================================
  function scoreQuestion(q, userSel) {
    const sel = Array.isArray(userSel) ? userSel : [];
    if (sel.length === 0) return { earned: 0, status: "blank" };
    const ans = q.answer;
    if (q.type === "multi") {
      let hits = 0;
      sel.forEach((v) => {
        if (ans.includes(v)) hits++;
      });
      if (hits === 2 && sel.length === 2) return { earned: 10, status: "ok" };
      if (hits === 1) return { earned: 5, status: "partial" };
      return { earned: 0, status: "bad" };
    }
    const ok = sel.length === 1 && sel[0] === ans[0];
    return { earned: ok ? q.points : 0, status: ok ? "ok" : "bad" };
  }

  function recordResult(q, userSel) {
    const res = scoreQuestion(q, userSel);
    if (res.status === "blank") return res;
    const rec = state.records[q.id] || { attempts: 0, correct: 0, lastResult: "bad", updatedAt: 0 };
    rec.attempts += 1;
    if (res.status === "ok") rec.correct += 1;
    rec.lastResult = res.status;
    rec.updatedAt = Date.now();
    state.records[q.id] = rec;
    return res;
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

  // ==========================================
  // DOM 参照
  // ==========================================
  const $ = (id) => document.getElementById(id);

  const statsGrid = $("stats-grid");
  const mainTabs = $("main-tabs");
  const tabPanels = {
    mock: $("panel-mock"),
    practice: $("panel-practice"),
    special: $("panel-special"),
    review: $("panel-review"),
    cheatsheet: $("panel-cheatsheet"),
  };
  const runnerView = $("runner-view");
  const resultView = $("result-view");

  // 現在のセッション
  let session = null; // { mode: "exam"|"practice", title, qids, answers, checked, flags, idx, remainSec, timerId, totalSec }
  let lastResultPayload = null;
  let currentTab = "mock";

  // ==========================================
  // ビュー切替
  // ==========================================
  function showHome(tabName) {
    stopTimer();
    runnerView.hidden = true;
    resultView.hidden = true;
    statsGrid.hidden = false;
    mainTabs.hidden = false;

    if (tabName) currentTab = tabName;
    Object.entries(tabPanels).forEach(([k, el]) => {
      el.hidden = k !== currentTab;
    });
    mainTabs.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === currentTab);
    });

    renderDashboard();
    renderMockHome();
    renderCategories();
    renderSpecialCards();
    renderReviewTab();
    renderCheatsheet();
  }

  function showRunner() {
    statsGrid.hidden = true;
    mainTabs.hidden = true;
    Object.values(tabPanels).forEach((el) => { el.hidden = true; });
    resultView.hidden = true;
    runnerView.hidden = false;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showResult() {
    stopTimer();
    statsGrid.hidden = true;
    mainTabs.hidden = true;
    Object.values(tabPanels).forEach((el) => { el.hidden = true; });
    runnerView.hidden = true;
    resultView.hidden = false;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // ==========================================
  // ダッシュボード & 各タブ描画
  // ==========================================
  function renderDashboard() {
    const total = QUESTIONS.length;
    const recs = state.records;
    const solvedIds = Object.keys(recs).filter((id) => Q_MAP[id]);
    const solved = solvedIds.length;
    let totalAtt = 0;
    let totalOk = 0;
    let wrongCount = 0;

    solvedIds.forEach((id) => {
      const r = recs[id];
      totalAtt += r.attempts || 0;
      totalOk += r.correct || 0;
      if (r.lastResult !== "ok") wrongCount++;
    });

    const bmCount = Object.keys(state.bookmarks).filter((id) => state.bookmarks[id] && Q_MAP[id]).length;

    $("stat-solved").textContent = `${solved} / ${total}`;
    $("stat-solved-pct").textContent = `達成率 ${Math.round((solved / total) * 100)}%`;

    if (totalAtt > 0) {
      const acc = Math.round((totalOk / totalAtt) * 100);
      $("stat-acc").textContent = `${acc}%`;
      $("stat-acc-sub").textContent = `累計 ${totalOk} 正解 / ${totalAtt} 解答`;
    } else {
      $("stat-acc").textContent = "—";
      $("stat-acc-sub").textContent = "まずは演習を始めましょう";
    }

    $("stat-wrong").textContent = `${wrongCount} 問`;
    $("stat-bm").textContent = `ブックマーク ${bmCount} 問`;

    if (state.mockHistory.length > 0) {
      const best = Math.max(...state.mockHistory.map((h) => h.score));
      $("stat-best").textContent = `${best} / 440`;
      const passCnt = state.mockHistory.filter((h) => h.passed).length;
      $("stat-mock-count").textContent = `受験 ${state.mockHistory.length} 回（合格 ${passCnt} 回）`;
    } else {
      $("stat-best").textContent = "— / 440";
      $("stat-mock-count").textContent = "合格ライン 308点（70%）";
    }
  }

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

    const histBlock = $("mock-history-block");
    const histList = $("mock-history-list");
    if (state.mockHistory.length === 0) {
      histBlock.hidden = true;
      return;
    }
    histBlock.hidden = false;
    histList.innerHTML = state.mockHistory.slice().reverse().slice(0, 10).map((h) => {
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

  function getFilteredCategoryQuestions(catId) {
    const tFilter = $("practice-type-filter").value;
    return QUESTIONS.filter((q) => {
      if (catId && q.category !== catId) return false;
      if (tFilter === "ox" && q.type !== "ox") return false;
      if (tFilter === "choice" && q.type === "ox") return false;
      return true;
    });
  }

  function orderPracticeQuestions(qs) {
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
    return qs;
  }

  function renderCategories() {
    const container = $("category-groups");
    const fields = ["法令・諸規則", "商品業務", "関連科目"];
    container.innerHTML = fields.map((field) => {
      const cats = CATEGORIES.filter((c) => c.field === field);
      const cards = cats.map((cat) => {
        const allCatQs = QUESTIONS.filter((q) => q.category === cat.id);
        const filtered = getFilteredCategoryQuestions(cat.id);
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
          <h3><span>${escapeHtml(field)}</span></h3>
          <div class="cat-list">${cards}</div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".cat-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.dataset.cat;
        const qs = orderPracticeQuestions(getFilteredCategoryQuestions(cid));
        if (qs.length === 0) return;
        startPractice(`科目別演習：${CAT_MAP[cid].short}`, qs);
      });
    });
  }

  function renderSpecialCards() {
    const sets = [
      {
        id: "calc",
        tag: "1問10点・合否の分かれ目",
        title: "計算問題 集中特訓（全21問）",
        desc: "信用取引の追証・債券利回り・経過利子・CBパリティ・先物/オプション損益・CAPM・DDM・財務指標・株式譲渡税を完全網羅。画面電卓を使って練習できます。",
        filter: (q) => q.tags.includes("計算"),
      },
      {
        id: "unique",
        tag: "二種にはない一種独自範囲",
        title: "信用取引＆デリバティブ特訓",
        desc: "一種合格の最大の山場である「信用取引（制度・一般・追証）」と「デリバティブ（先物・オプション・スワップ）」だけを集中的に演習。",
        filter: (q) => q.tags.includes("一種特有"),
      },
      {
        id: "law",
        tag: "2024〜2026年 現行制度対応",
        title: "最新法改正・制度変更ピックアップ",
        desc: "2026年5月施行のTOB 30%ルール、東証15:30延伸＆クロージング・オークション、第1・3四半期報告書廃止、新NISAなど最新出題論点を総確認。",
        filter: (q) => q.tags.includes("法改正"),
      },
      {
        id: "multi",
        tag: "1問10点（各5点部分点）",
        title: "五肢択二（2つ選択）特訓",
        desc: "本試験で300点枠の一部を占める五肢択二形式だけを集めて演習。正確な知識の切り分けを鍛えます。",
        filter: (q) => q.type === "multi",
      },
      {
        id: "hot",
        tag: "まず押さえるべき鉄板問題",
        title: "超頻出ベスト問題シャッフル（30問）",
        desc: "全15科目から「超頻出」タグが付いた重要問題をランダムに30問出題する短時間ドリル。",
        filter: (q) => q.tags.includes("超頻出"),
        limit: 30,
        doShuffle: true,
      },
      {
        id: "choice5",
        tag: "配点300点（全体の68%）攻略",
        title: "五肢選択式（10点問題）全問演習",
        desc: "○×式を除き、配点の大きい五肢選択問題（全50問）だけを徹底攻略します。",
        filter: (q) => q.type !== "ox",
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

  function renderReviewTab() {
    const wrongQs = QUESTIONS.filter((q) => state.records[q.id] && state.records[q.id].lastResult !== "ok");
    const bmQs = QUESTIONS.filter((q) => state.bookmarks[q.id]);
    const unsolvedQs = QUESTIONS.filter((q) => !state.records[q.id]);

    $("rev-wrong-count").textContent = `${wrongQs.length} 問`;
    $("rev-bm-count").textContent = `${bmQs.length} 問`;
    $("rev-unsolved-count").textContent = `${unsolvedQs.length} 問`;

    $("btn-review-wrong").disabled = wrongQs.length === 0;
    $("btn-review-bm").disabled = bmQs.length === 0;
    $("btn-review-unsolved").disabled = unsolvedQs.length === 0;

    renderSearchResults();
  }

  function renderSearchResults() {
    const kw = ($("question-search").value || "").trim().toLowerCase();
    const list = QUESTIONS.filter((q) => {
      if (!kw) return true;
      const cat = CAT_MAP[q.category]?.name || "";
      const hay = `${q.id} ${cat} ${q.tags.join(" ")} ${q.question} ${q.choices.join(" ")} ${q.explanation}`.toLowerCase();
      return hay.includes(kw);
    });

    const el = $("search-results");
    if (list.length === 0) {
      el.innerHTML = `<p class="muted">該当する問題が見つかりませんでした。</p>`;
      return;
    }

    el.innerHTML = list.slice(0, 60).map((q) => {
      const rec = state.records[q.id];
      const stBadge = !rec
        ? `<span class="badge muted-badge">未解答</span>`
        : rec.lastResult === "ok"
          ? `<span class="badge tag-unique">正解済</span>`
          : `<span class="badge tag-law">要復習</span>`;
      const bmMark = state.bookmarks[q.id] ? "★" : "";
      return `
        <div class="search-item">
          <div class="search-item-head">
            <div class="row-actions">
              <strong>${q.id}</strong>
              <span class="badge muted-badge">${escapeHtml(CAT_MAP[q.category].short)}</span>
              <span class="badge">${typeLabel(q)}</span>
              ${stBadge}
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
  // 演習 / 模擬試験の開始
  // ==========================================
  function buildRandomMockQuestions() {
    const ox = shuffle(QUESTIONS.filter((q) => q.type === "ox")).slice(0, 70);
    const single = shuffle(QUESTIONS.filter((q) => q.type === "single")).slice(0, 24);
    const multi = shuffle(QUESTIONS.filter((q) => q.type === "multi")).slice(0, 6);
    // 本番と同じく前半：○×70問、後半：五肢選択30問（単一＋択二ミックス）
    return [...ox, ...shuffle([...single, ...multi])];
  }

  function startMock(kind) {
    if (state.activeMock && !confirm("中断中の模擬試験があります。破棄して新しい模擬試験を開始しますか？")) {
      return;
    }
    let qs;
    let title;
    if (kind === "standard") {
      const m = QUESTIONS.filter((q) => q.inStandardMock);
      const ox = m.filter((q) => q.type === "ox");
      const ch = m.filter((q) => q.type !== "ox");
      qs = [...ox, ...ch];
      title = "標準CBT模擬試験（100問 / 440点）";
    } else {
      qs = buildRandomMockQuestions();
      title = "ランダムCBT模擬試験（100問 / 440点）";
    }

    const totalSec = DATA.meta.mockTimeMinutes * 60;
    session = {
      mode: "exam",
      title,
      qids: qs.map((q) => q.id),
      answers: {},
      checked: {},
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
      title: m.title,
      qids: m.qids,
      answers: m.answers || {},
      checked: {},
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
      title,
      qids: qs.map((q) => q.id),
      answers: {},
      checked: {},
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
    $("btn-finish-exam").hidden = false;
    $("btn-finish-exam").textContent = isExam ? "採点して終了" : "結果サマリーを見る";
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
    const isExam = session.mode === "exam";

    $("runner-progress").textContent = `${session.idx + 1} / ${session.qids.length}`;
    $("q-num").textContent = `第 ${session.idx + 1} 問`;
    $("q-type-badge").textContent = typeLabel(q);
    $("q-cat-badge").textContent = CAT_MAP[q.category].name;

    $("q-tags").innerHTML = (q.tags || []).map((t) =>
      `<span class="badge ${tagClass(t)}">${escapeHtml(t)}</span>`
    ).join("");

    // フラグ & ブックマーク
    const flagBtn = $("btn-flag");
    const isFlagged = !!session.flags[qid];
    flagBtn.classList.toggle("on-flag", isFlagged);
    flagBtn.textContent = isFlagged ? "⚑ 見直し中" : "⚑ あとで見直す";

    const bmBtn = $("btn-bookmark");
    const isBm = !!state.bookmarks[qid];
    bmBtn.classList.toggle("on-bm", isBm);
    bmBtn.textContent = isBm ? "★ 保存済" : "☆ ブックマーク";

    $("q-text").textContent = q.question;

    const hintEl = $("q-hint");
    if (q.type === "multi") {
      hintEl.hidden = false;
      hintEl.textContent = `【五肢択二】正しい選択肢を 2つ 選んでください（現在 ${userSel.length} / 2 選択中 · 1つ正解で5点、2つ正解で10点）`;
    } else {
      hintEl.hidden = true;
    }

    // 選択肢
    const choicesEl = $("q-choices");
    choicesEl.classList.toggle("ox-grid", q.type === "ox");
    choicesEl.innerHTML = q.choices.map((text, idx) => {
      const selected = userSel.includes(idx);
      let cls = "choice-btn";
      if (!isExam && isChecked) {
        const isCorrectAns = q.answer.includes(idx);
        if (isCorrectAns) cls += " correct";
        else if (selected && !isCorrectAns) cls += " wrong";
      } else if (selected) {
        cls += " selected";
      }
      const keyTxt = choiceNumLabel(q, idx);
      return `
        <button type="button" class="${cls}" data-cidx="${idx}" ${!isExam && isChecked ? "disabled" : ""}>
          <span class="choice-key">${keyTxt}</span>
          <span>${escapeHtml(text)}</span>
        </button>
      `;
    }).join("");

    choicesEl.querySelectorAll(".choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        handleChoiceSelect(Number(btn.dataset.cidx));
      });
    });

    // 五肢択二の演習モード確定ボタン
    const submitRow = $("q-submit-row");
    if (!isExam && q.type === "multi" && !isChecked) {
      submitRow.hidden = false;
      $("btn-check-answer").disabled = userSel.length !== 2;
    } else {
      submitRow.hidden = true;
    }

    // 解説表示（演習モードで解答確定後のみ）
    const expBox = $("q-explain");
    if (!isExam && isChecked) {
      const res = scoreQuestion(q, userSel);
      expBox.hidden = false;
      expBox.className = `q-explain ${res.status}`;
      const headText = res.status === "ok"
        ? `○ 正解！（＋${res.earned}点 / ${q.points}点）`
        : res.status === "partial"
          ? `△ 部分点（＋${res.earned}点 / ${q.points}点）`
          : `× 不正解（0点 / ${q.points}点）`;
      $("explain-head").textContent = `${headText}　｜　正解：${formatAnswerText(q, q.answer)}`;
      $("explain-body").textContent = q.explanation;
    } else {
      expBox.hidden = true;
    }

    // 前後ボタン
    $("btn-prev").disabled = session.idx === 0;
    const isLast = session.idx === session.qids.length - 1;
    $("btn-next").textContent = isLast ? (isExam ? "採点して終了" : "結果サマリーへ") : "次の問題 →";
  }

  function handleChoiceSelect(cidx) {
    const qid = session.qids[session.idx];
    const q = Q_MAP[qid];
    const isExam = session.mode === "exam";
    if (!isExam && session.checked[qid]) return;

    let sel = (session.answers[qid] || []).slice();
    if (q.type === "multi") {
      if (sel.includes(cidx)) {
        sel = sel.filter((x) => x !== cidx);
      } else {
        if (sel.length >= 2) sel.shift();
        sel.push(cidx);
        sel.sort((a, b) => a - b);
      }
      session.answers[qid] = sel;
    } else {
      session.answers[qid] = [cidx];
      if (!isExam) {
        session.checked[qid] = true;
        recordResult(q, session.answers[qid]);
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
    recordResult(q, sel);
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
      else if (!isExam && session.checked[qid]) {
        cls.push(scoreQuestion(q, sel).status);
      } else if (hasAns) {
        cls.push("done");
      }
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
      const res = isExam ? recordResult(q, sel) : scoreQuestion(q, sel);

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

      items.push({
        num: idx + 1,
        q,
        sel,
        res,
        flagged: !!session.flags[qid],
      });
    });

    const pct = maxScore ? Math.round((totalScore / maxScore) * 1000) / 10 : 0;
    const passLine = Math.ceil(maxScore * 0.7);
    const passed = totalScore >= passLine;

    if (isExam) {
      state.mockHistory.push({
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
    verdictEl.textContent = p.passed ? "合格ライン達成" : "不合格（あと " + (p.passLine - p.totalScore) + " 点）";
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

    // 科目別バー
    const catHtml = CATEGORIES.filter((c) => p.catStats[c.id]).map((c) => {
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
    $("result-categories").innerHTML = catHtml;

    // 誤答復習ボタン
    const wrongItems = p.items.filter((it) => it.res.status !== "ok");
    $("btn-result-retry-wrong").disabled = wrongItems.length === 0;
    $("btn-result-retry-wrong").textContent = `間違えた問題だけ復習（${wrongItems.length}問）`;

    // フィルタボタン状態
    document.querySelectorAll("button[data-rfilter]").forEach((btn) => {
      btn.classList.toggle("active-filter", btn.dataset.rfilter === filter);
    });

    // 全問リスト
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
          const flagBadge = it.flagged ? `<span class="badge tag-calc">⚑ フラグ</span>` : "";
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
              <div class="res-item-exp">${escapeHtml(it.q.explanation)}</div>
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
  const calcState = {
    cur: "0",
    prev: null,
    op: null,
    resetNext: false,
    memory: 0,
  };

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
      calcState.cur = "0";
      calcState.prev = null;
      calcState.op = null;
      calcState.resetNext = false;
    } else if (k === "CE") {
      calcState.cur = "0";
      calcState.resetNext = false;
    } else if (k === "BS") {
      if (calcState.resetNext) return;
      calcState.cur = calcState.cur.length <= 1 ? "0" : calcState.cur.slice(0, -1);
    } else if (k === "sign") {
      if (calcState.cur !== "0" && calcState.cur !== "Error") {
        calcState.cur = calcState.cur.startsWith("-") ? calcState.cur.slice(1) : "-" + calcState.cur;
      }
    } else if (k === "%") {
      const val = parseFloat(calcState.cur);
      if (Number.isFinite(val)) {
        calcState.cur = formatCalcNum(val / 100);
        calcState.resetNext = true;
      }
    } else if (k === "M+") {
      const val = parseFloat(calcState.cur);
      if (Number.isFinite(val)) calcState.memory += val;
    } else if (k === "MR") {
      calcState.cur = formatCalcNum(calcState.memory);
      calcState.resetNext = true;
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
      calcState.prev = null;
      calcState.op = null;
      calcState.resetNext = true;
    } else {
      // 数字・小数点・00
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

  $("calc-keys").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-k]");
    if (btn) handleCalcKey(btn.dataset.k);
  });
  $("btn-toggle-calc").addEventListener("click", () => {
    calcModal.hidden = !calcModal.hidden;
    renderCalc();
  });
  $("calc-close").addEventListener("click", () => {
    calcModal.hidden = true;
  });

  // ==========================================
  // イベント配線
  // ==========================================
  mainTabs.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => showHome(btn.dataset.tab));
  });

  $("btn-start-standard-mock").addEventListener("click", () => startMock("standard"));
  $("btn-start-random-mock").addEventListener("click", () => startMock("random"));
  $("btn-resume-mock").addEventListener("click", () => resumeMock());
  $("btn-discard-mock").addEventListener("click", () => {
    if (!confirm("中断中の模擬試験データを破棄しますか？")) return;
    state.activeMock = null;
    saveState();
    renderMockHome();
  });

  $("practice-type-filter").addEventListener("change", renderCategories);
  $("btn-start-all-practice").addEventListener("click", () => {
    const qs = orderPracticeQuestions(getFilteredCategoryQuestions(null));
    startPractice("全15科目まとめて演習", qs);
  });

  $("btn-review-wrong").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => state.records[q.id] && state.records[q.id].lastResult !== "ok");
    startPractice("誤答リベンジ演習", qs);
  });
  $("btn-review-bm").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => state.bookmarks[q.id]);
    startPractice("ブックマーク演習", qs);
  });
  $("btn-review-unsolved").addEventListener("click", () => {
    const qs = QUESTIONS.filter((q) => !state.records[q.id]);
    startPractice("未解答問題演習", qs);
  });
  $("btn-reset-progress").addEventListener("click", () => {
    if (!confirm("すべての学習履歴・ブックマーク・模試履歴を初期化しますか？この操作は取り消せません。")) return;
    state = defaultState();
    saveState();
    showHome("review");
  });

  $("question-search").addEventListener("input", renderSearchResults);
  $("cheat-search").addEventListener("input", renderCheatsheet);

  // Runner actions
  $("btn-exit-runner").addEventListener("click", () => {
    if (session && session.mode === "exam") {
      persistActiveMock();
    }
    calcModal.hidden = true;
    showHome();
  });

  $("btn-toggle-nav").addEventListener("click", () => {
    document.querySelector(".runner-layout").classList.toggle("nav-hidden");
  });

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

  $("btn-prev").addEventListener("click", () => {
    if (!session || session.idx <= 0) return;
    session.idx -= 1;
    if (session.mode === "exam") persistActiveMock();
    renderCurrentQuestion();
    renderNavGrid();
  });

  $("btn-next").addEventListener("click", () => {
    if (!session) return;
    if (session.idx < session.qids.length - 1) {
      session.idx += 1;
      if (session.mode === "exam") persistActiveMock();
      renderCurrentQuestion();
      renderNavGrid();
    } else {
      finishSession(false);
    }
  });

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

  // キーボードショートカット（電卓オープン時は電卓優先、inputフォーカス時は無効）
  document.addEventListener("keydown", (e) => {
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
      $("btn-prev").click();
      e.preventDefault();
    } else if (e.key === "ArrowRight") {
      $("btn-next").click();
      e.preventDefault();
    } else if (e.key === "Enter") {
      if (!$("q-submit-row").hidden && !$("btn-check-answer").disabled) {
        confirmMultiAnswer();
        e.preventDefault();
      } else if (session.mode === "practice" && session.checked[q.id]) {
        $("btn-next").click();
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
  showHome("mock");
})();
