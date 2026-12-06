(function () {
  var data = null;
  var field = "all";
  var qEl = document.getElementById("q");
  var fieldsEl = document.getElementById("fields");
  var listEl = document.getElementById("list");
  var figuresEl = document.getElementById("figures");
  var countEl = document.getElementById("count");
  var emptyEl = document.getElementById("empty");
  var sortEl = document.getElementById("sort");

  function total(t) {
    return t.correct + t.distractor + t.unknown + (t.body || 0);
  }

  function roleLabel(role) {
    if (role === "correct") return "正";
    if (role === "distractor") return "誤";
    if (role === "body") return "本文";
    return "不明";
  }

  function renderChips() {
    var all = document.createElement("button");
    all.type = "button";
    all.className = "chip";
    all.textContent = "すべて";
    all.setAttribute("aria-pressed", field === "all" ? "true" : "false");
    all.addEventListener("click", function () {
      field = "all";
      render();
    });
    fieldsEl.appendChild(all);
    data.fields.forEach(function (f) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = f.name;
      b.setAttribute("aria-pressed", field === f.id ? "true" : "false");
      b.addEventListener("click", function () {
        field = f.id;
        render();
      });
      fieldsEl.appendChild(b);
    });
  }

  function renderFigures() {
    figuresEl.innerHTML = "";
    var chosen = data.fields.filter(function (f) {
      return field === "all" ? false : f.id === field;
    });
    if (!chosen.length || !chosen[0].images.length) {
      figuresEl.hidden = true;
      return;
    }
    figuresEl.hidden = false;
    chosen[0].images.forEach(function (item) {
      var src = typeof item === "string" ? item : item.src;
      var caption = typeof item === "string" ? chosen[0].blurb : item.caption;
      var fig = document.createElement("figure");
      var img = document.createElement("img");
      img.src = src;
      img.alt = caption || chosen[0].name;
      var cap = document.createElement("figcaption");
      cap.textContent = caption;
      fig.appendChild(img);
      fig.appendChild(cap);
      figuresEl.appendChild(fig);
    });
  }

  function termWithoutExpansion(term) {
    return String(term || "").replace(/（[^）]*）|\([^)]*\)/g, "");
  }

  function matches(t, needle) {
    if (field !== "all" && t.field !== field) return false;
    if (!needle) return true;
    var blob = [t.term, termWithoutExpansion(t.term), t.mean, t.group]
      .concat(t.exams.map(function (e) { return e.session + "問" + e.q; }))
      .join(" ")
      .toLowerCase();
    return blob.indexOf(needle) !== -1;
  }

  var byTerm = {};
  var clusterOf = {};
  var dialog = document.getElementById("detail");
  var detailBody = document.getElementById("detail-body");

  function firstSentence(text) {
    var s = (text || "").split("。")[0];
    return s.length > 42 ? s.slice(0, 42) + "…" : s;
  }

  function clusterFor(term) {
    return clusterOf[term] || { title: term, caption: firstSentence(byTerm[term].mean), terms: [term] };
  }

  function openDetail(termName) {
    var t = byTerm[termName];
    if (!t) return;
    var names = {};
    data.fields.forEach(function (f) { names[f.id] = f.name; });
    var cluster = clusterFor(termName);
    detailBody.innerHTML = "";
    var kicker = document.createElement("p");
    kicker.className = "detail-kicker";
    kicker.textContent = names[t.field] + " / " + t.group + " / " + cluster.title;
    var h = document.createElement("h2");
    h.textContent = t.term;
    var mean = document.createElement("p");
    mean.className = "detail-mean";
    mean.textContent = t.mean;
    var fig = document.createElement("figure");
    fig.className = "detail-fig";
    var grid = document.createElement("div");
    grid.className = "diagram";
    var members = cluster.terms.filter(function (name) { return byTerm[name]; });
    if (members.length === 1) {
      t.mean.split("。").filter(Boolean).slice(0, 3).forEach(function (sentence, i) {
        var node = document.createElement("div");
        node.className = "node" + (i === 0 ? " on" : "");
        var strong = document.createElement("strong");
        strong.textContent = i === 0 ? t.term : "ここを見る";
        var span = document.createElement("span");
        span.textContent = sentence;
        node.appendChild(strong);
        node.appendChild(span);
        grid.appendChild(node);
      });
    } else {
      members.forEach(function (name) {
        var node = document.createElement("button");
        node.type = "button";
        node.className = "node" + (name === t.term ? " on" : "");
        var strong = document.createElement("strong");
        strong.textContent = name;
        var span = document.createElement("span");
        span.textContent = firstSentence(byTerm[name].mean);
        node.appendChild(strong);
        node.appendChild(span);
        node.addEventListener("click", function () { openDetail(name); });
        grid.appendChild(node);
      });
    }
    var cap = document.createElement("figcaption");
    cap.textContent = cluster.caption || "";
    fig.appendChild(grid);
    if (cluster.src) {
      var img = document.createElement("img");
      img.src = cluster.src;
      img.alt = cluster.caption || cluster.title;
      fig.appendChild(img);
    }
    fig.appendChild(cap);
    var pills = document.createElement("div");
    pills.className = "pills";
    [
      ["正解 " + t.correct, "ok"],
      ["不正解 " + t.distractor, "ng"],
      ["不明 " + t.unknown, ""],
      ["本文 " + (t.body || 0), ""],
    ].forEach(function (pair) {
      var s = document.createElement("span");
      s.className = "pill " + pair[1];
      s.textContent = pair[0];
      pills.appendChild(s);
    });
    var exams = document.createElement("ul");
    exams.className = "exams";
    t.exams.forEach(function (e) {
      var li = document.createElement("li");
      var extra = e.field !== t.field ? "・" + names[e.field] : "";
      li.textContent = e.session + "問" + e.q + "（" + roleLabel(e.role) + extra + "）";
      exams.appendChild(li);
    });
    detailBody.appendChild(kicker);
    detailBody.appendChild(h);
    detailBody.appendChild(mean);
    detailBody.appendChild(fig);
    detailBody.appendChild(pills);
    detailBody.appendChild(exams);
    if (!dialog.open) dialog.showModal();
  }

  function render() {
    var needle = qEl.value.trim().toLowerCase();
    var rows = data.terms.filter(function (t) { return matches(t, needle); });
    var mode = sortEl.value;
    rows.sort(function (a, b) {
      if (mode === "name") return a.term.localeCompare(b.term, "ja");
      if (mode === "correct") return b.correct - a.correct || total(b) - total(a);
      return total(b) - total(a) || b.correct - a.correct;
    });
    fieldsEl.querySelectorAll(".chip").forEach(function (chip, i) {
      var id = i === 0 ? "all" : data.fields[i - 1].id;
      chip.setAttribute("aria-pressed", id === field ? "true" : "false");
    });
    renderFigures();
    countEl.textContent = rows.length + " 語";
    listEl.innerHTML = "";
    emptyEl.hidden = rows.length !== 0;
    var names = {};
    data.fields.forEach(function (f) { names[f.id] = f.name; });
    rows.forEach(function (t) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "card";
      card.addEventListener("click", function () { openDetail(t.term); });
      var kicker = document.createElement("div");
      kicker.className = "kicker";
      kicker.textContent = names[t.field] + " / " + t.group;
      var h = document.createElement("p");
      h.className = "card-title";
      h.textContent = t.term;
      var mean = document.createElement("p");
      mean.className = "mean";
      mean.textContent = t.mean;
      var pills = document.createElement("div");
      pills.className = "pills";
      [
        ["正解 " + t.correct, "ok"],
        ["不正解 " + t.distractor, "ng"],
        ["不明 " + t.unknown, ""],
        ["本文 " + (t.body || 0), ""],
      ].forEach(function (pair) {
        var s = document.createElement("span");
        s.className = "pill " + pair[1];
        s.textContent = pair[0];
        pills.appendChild(s);
      });
      var exams = document.createElement("ul");
      exams.className = "exams";
      t.exams.forEach(function (e) {
        var li = document.createElement("li");
        var extra = e.field !== t.field ? "・" + names[e.field] : "";
        li.textContent = e.session + "問" + e.q + "（" + roleLabel(e.role) + extra + "）";
        exams.appendChild(li);
      });
      card.appendChild(kicker);
      card.appendChild(h);
      card.appendChild(mean);
      var more = document.createElement("p");
      more.className = "more";
      more.textContent = "図と詳しい意味";
      card.appendChild(pills);
      card.appendChild(exams);
      card.appendChild(more);
      listEl.appendChild(card);
    });
  }

  fetch("data.json")
    .then(function (r) { return r.json(); })
    .then(function (json) {
      data = json;
      byTerm = {};
      clusterOf = {};
      data.terms.forEach(function (t) { byTerm[t.term] = t; });
      (window.AP_CLUSTERS || []).forEach(function (cluster) {
        cluster.terms.forEach(function (name) {
          if (!clusterOf[name]) clusterOf[name] = cluster;
        });
      });
      renderChips();
      render();
      var foot = document.getElementById("sources");
      (data.sources || []).forEach(function (s) {
        foot.appendChild(document.createTextNode(" "));
        var a = document.createElement("a");
        a.href = s.url;
        a.textContent = s.title;
        foot.appendChild(a);
      });
    })
    .catch(function () {
      emptyEl.hidden = false;
      emptyEl.textContent = "用語データを読み込めませんでした。";
    });

  qEl.addEventListener("input", render);
  sortEl.addEventListener("change", render);
  document.getElementById("detail-close").addEventListener("click", function () {
    dialog.close();
  });
})();
