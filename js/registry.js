/*
 * 「登録剤を調べる」タブの画面処理。
 * このファイルはタブを初めて開いたときに読み込まれる（希釈計算だけ使うときは読み込まない）。
 * データも必要になった時点で取りに行く：
 *   タブを開く → data/meta.json（取得日・品目一覧）
 *   検索する   → data/famic/search.json（全登録剤の一覧）
 *   剤を選ぶ   → data/famic/p/<登録番号>.json（剤の詳細）、data/rac.json、
 *                登録があれば data/famic/a/<品目ID>/<登録番号>.json（選んでいる品目の適用表だけ）
 */
(function () {
  "use strict";
  const L = window.NoyakuLogic;
  const $ = (id) => document.getElementById(id);
  const CROP_KEY = "noyaku.crop";

  // ---- 小さな道具 ----
  /** 文字列をHTMLとして安全に表示できる形にする（データ中の記号で画面が崩れないように） */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const cache = {};
  function getJSON(path) {
    if (!cache[path]) {
      cache[path] = fetch(path).then((r) => {
        if (!r.ok) throw new Error(path + " を読み込めませんでした（" + r.status + "）");
        return r.json();
      });
      cache[path].catch(() => delete cache[path]); // 失敗したら次回やり直せるように
    }
    return cache[path];
  }
  function storeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function storeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 保存できなくても動作は続ける */ } }
  function fmtDate(iso) {
    const d = new Date(iso);
    return isNaN(d) ? String(iso) : d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  // ---- 状態 ----
  let meta = null;      // data/meta.json
  let crop = null;      // 選んでいる品目（meta.品目 の1件）
  let searchRows = null;

  // ---- 初期表示 ----
  function init() {
    const box = $("regStatus");
    box.innerHTML = '<p class="empty">データを読み込んでいます…</p>';
    getJSON("data/meta.json").then((m) => {
      meta = m;
      renderStatus();
      renderCropSelect();
    }).catch((e) => {
      box.innerHTML = '<p class="error">登録データを読み込めませんでした。通信状態を確認して、もう一度タブを開いてください。<br>' + esc(e.message) + "</p>";
    });
  }

  /** 取得日の表示。14日以上古ければ赤い警告 */
  function renderStatus() {
    const days = L.daysOld(meta["取得日時"]);
    const stale = L.isStale(meta["取得日時"]);
    $("regStatus").innerHTML =
      '<div class="' + (stale ? "alert" : "dataday") + '">' +
      "データ取得日：<b>" + esc(fmtDate(meta["取得日時"])) + "</b>（" + (isFinite(days) ? days + "日前" : "不明") + "）" +
      "<br>FAMIC登録反映日：" + esc(meta["FAMIC登録反映日"]) +
      (stale ? "<br><b>データが" + L.STALE_DAYS + "日以上更新されていません。最新の登録内容と違う可能性があります。必ず農林水産省のシステムとラベルで確認してください。</b>" : "") +
      "</div>";
  }

  function renderCropSelect() {
    const sel = $("regCrop");
    sel.innerHTML = meta["品目"].map((c, i) => '<option value="' + i + '">' + esc(c["品目"]) + "</option>").join("");
    const saved = storeGet(CROP_KEY);
    const idx = Math.max(0, meta["品目"].findIndex((c) => c["品目"] === saved));
    sel.value = String(idx);
    setCrop(idx);
    sel.onchange = () => { setCrop(parseInt(sel.value, 10)); runSearch(); clearDetail(); };
  }

  function setCrop(i) {
    crop = meta["品目"][i];
    storeSet(CROP_KEY, crop["品目"]);
    $("regCropNames").innerHTML =
      "照合する作物名（登録の表記・完全一致）：" + crop["設定した作物名"].map((n) => "<code>" + esc(n) + "</code>").join(" ") +
      "<br>この品目に登録のある剤：" + crop["剤数"] + "剤";
    $("regListBtn").textContent = "「" + crop["品目"] + "」に登録のある剤を一覧で見る";
  }

  // ---- 検索 ----
  function loadSearch() {
    return getJSON("data/famic/search.json").then((s) => (searchRows = s["剤"]));
  }

  let timer = null;
  function onQuery() {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 150);
  }

  function runSearch() {
    const q = $("regQuery").value;
    const out = $("regResults");
    if (!q.trim()) { out.innerHTML = ""; return; }
    out.innerHTML = '<p class="empty">検索しています…</p>';
    loadSearch().then(() => {
      const res = L.searchProducts(searchRows, q, 50);
      if (!res.total) {
        out.innerHTML = '<p class="empty">見つかりませんでした。名前の一部（例：「ｱﾐｽﾀｰ」「あみすたー」）や登録番号でも探せます。</p>';
        return;
      }
      out.innerHTML = '<p class="hint">' + res.total + "件" + (res.total > res.hits.length ? "（上位" + res.hits.length + "件を表示。もう少し詳しく入れてください）" : "") + "</p>" + listHTML(res.hits);
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  function showCropList() {
    const out = $("regResults");
    $("regQuery").value = "";
    out.innerHTML = '<p class="empty">読み込んでいます…</p>';
    loadSearch().then(() => {
      const rows = searchRows.filter((r) => r[5].indexOf(crop["ID"]) >= 0)
        .sort((a, b) => a[3].localeCompare(b[3], "ja") || a[1].localeCompare(b[1], "ja"));
      out.innerHTML = '<p class="hint">「' + esc(crop["品目"]) + "」に登録のある剤：" + rows.length + "件（用途別）</p>" + listHTML(rows, true);
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  /** 検索結果の一覧。各剤に、選んだ品目への登録の有無を付ける */
  function listHTML(rows, grouped) {
    let html = '<ul class="plist">', lastUse = null;
    for (const r of rows) {
      if (grouped && r[3] !== lastUse) { html += '<li class="grp">' + esc(r[3]) + "</li>"; lastUse = r[3]; }
      const has = r[5].indexOf(crop["ID"]) >= 0;
      html += '<li><button type="button" data-no="' + esc(r[0]) + '">' +
        '<span class="pname">' + esc(r[1]) + "</span>" +
        '<span class="badge ' + (has ? "ok" : "ng") + '">' + esc(crop["品目"]) + (has ? " 登録あり" : " 登録なし") + "</span>" +
        '<span class="pmeta">第' + esc(r[0]) + "号 ／ " + esc(r[3]) + " ／ " + esc(r[2]) + "</span></button></li>";
    }
    return html + "</ul>";
  }

  // ---- 剤の詳細 ----
  function clearDetail() { $("regDetail").innerHTML = ""; }

  function openProduct(no) {
    const out = $("regDetail");
    out.innerHTML = '<div class="card"><p class="empty">読み込んでいます…</p></div>';
    out.scrollIntoView({ behavior: "smooth", block: "start" });
    const c = crop;
    Promise.all([
      getJSON("data/famic/p/" + encodeURIComponent(no) + ".json"),
      getJSON("data/rac.json").catch(() => null), // RAC表が読めなくても登録内容は表示する（RACは全て要確認になる）
    ]).then(([p, rac]) => {
      // 選んでいる品目に登録がある剤だけ、その品目の適用表を読む
      const has = (p["登録のある品目ID"] || []).indexOf(c["ID"]) >= 0;
      const rowsP = has ? getJSON("data/famic/a/" + c["ID"] + "/" + encodeURIComponent(no) + ".json") : Promise.resolve([]);
      return rowsP.then((rows) => renderProduct(p, rac, rows));
    })
      .catch((e) => { out.innerHTML = '<div class="card"><p class="error">' + esc(e.message) + "</p></div>"; });
  }

  function racBadge(rac, name) {
    const r = L.racFor(rac ? rac["成分"] : null, name);
    const cls = r.status === "ok" ? "rac" : r.status === "対象外" ? "rac na" : "rac chk";
    return '<span class="' + cls + '" title="' + esc(r.detail) + '">' + esc(r.label) + "</span>" +
      (r.status === "ok" ? "" : '<span class="racnote">' + esc(r.detail) + "</span>");
  }

  function renderProduct(p, rac, rows) {
    let html = '<div class="card">' +
      '<div class="dname">' + esc(p["農薬の名称"]) + "</div>" +
      '<div class="pmeta">登録番号 第' + esc(p["登録番号"]) + "号 ／ " + esc(p["用途"]) + " ／ " + esc(p["農薬の種類"]) + " ／ " + esc(p["登録を有する者の名称"]) + "</div>" +
      '<table class="ing"><tr><th>有効成分</th><th>濃度</th><th>RACコード</th></tr>' +
      p["有効成分"].map((i) => "<tr><td>" + esc(i["有効成分"]) + "</td><td>" + esc(i["濃度"]) + "</td><td>" + racBadge(rac, i["有効成分"]) + "</td></tr>").join("") +
      "</table>" +
      (rac ? '<p class="src">RACコード出典：' + esc(rac["出典"]) + " " + esc(rac["版"]) + '（<a href="' + esc(rac["出典ページ"]) + '" target="_blank" rel="noopener">クロップライフジャパン</a>）。抵抗性対策は地元の病害虫防除所等の指導を受けてください。</p>'
           : '<p class="error">RACコード表を読み込めませんでした（すべて要確認として扱ってください）。</p>') +
      "</div>";

    if (!rows.length) {
      // 選んだ品目に登録が無い：適用表は出さず、倍率も引き継がない
      const others = p["登録作物名"] || [];
      html += '<div class="card"><div class="alert"><b>この剤は「' + esc(crop["品目"]) + "」に登録がありません。</b><br>" +
        "照合した作物名：" + crop["設定した作物名"].map(esc).join("、") + "<br>登録の無い作物への使用は適用外使用になります。ただし作物群での登録は表示されない場合があるため、最終的にはラベルと農林水産省のシステムで確認してください。</div>" +
        '<p class="hint">参考：この剤が登録されている作物名（登録の表記のまま・' + others.length + "件）</p>" +
        '<p class="crops">' + (others.length ? others.map(esc).join("、") : "（なし）") + "</p></div>";
      $("regDetail").innerHTML = html;
      return;
    }

    html += '<p class="hint">「' + esc(crop["品目"]) + "」として照合した適用表：" + rows.length + "行（作物名は登録の表記のまま）</p>";
    rows.forEach((a, idx) => {
      const range = L.parseDilution(a["希釈倍数使用量"]);
      const totals = L.mapTotals(p["有効成分"], a["総使用回数"]);
      const extra = ["適用場所", "使用目的", "くん蒸時間", "くん蒸温度", "適用土壌", "適用地帯名", "適用農薬名"]
        .filter((k) => a[k] && a[k] !== "-").map((k) => "<tr><th>" + k + "</th><td>" + esc(a[k]) + "</td></tr>").join("");
      html += '<div class="card arow">' +
        '<table class="kv">' +
        "<tr><th>作物名</th><td><b>" + esc(a["作物名"]) + "</b></td></tr>" +
        "<tr><th>適用病害虫</th><td>" + esc(a["適用病害虫雑草名"]) + "</td></tr>" +
        "<tr><th>希釈倍数・使用量</th><td><b>" + esc(a["希釈倍数使用量"] || "-") + "</b></td></tr>" +
        "<tr><th>使用液量</th><td>" + esc(a["散布液量"] || "-") + "</td></tr>" +
        "<tr><th>使用時期</th><td>" + esc(a["使用時期"] || "-") + "</td></tr>" +
        "<tr><th>本剤の使用回数</th><td>" + esc(a["本剤の使用回数"] || "-") + "</td></tr>" +
        "<tr><th>使用方法</th><td>" + esc(a["使用方法"] || "-") + "</td></tr>" +
        "<tr><th>成分ごとの総使用回数</th><td>" + totalsHTML(totals) + "</td></tr>" +
        extra + "</table>";
      if (range) {
        const vals = range.min === range.max ? [range.min] : [range.min, range.max];
        html += '<div class="carry">' + vals.map((v) =>
          '<button type="button" data-row="' + idx + '" data-dil="' + v + '">' + v.toLocaleString("ja-JP") + "倍で計算する</button>").join("") + "</div>";
      } else {
        html += '<p class="hint">この行は倍率の形（「○倍」「○～○倍」）ではないため、計算への引き継ぎと範囲の確認はできません。ラベルで確認してください。</p>';
      }
      html += "</div>";
    });
    $("regDetail").innerHTML = html;
    $("regDetail").querySelectorAll(".carry button").forEach((b) => {
      b.onclick = () => carry(p, rows[parseInt(b.dataset.row, 10)], parseFloat(b.dataset.dil));
    });
  }

  function totalsHTML(t) {
    if (!t.items.length) return "-";
    return t.items.map((x) => esc(x.name) + "：" + esc(x.value)).join("<br>") +
      (t.ok ? "" : '<br><span class="racnote">成分との対応を確認できません。ラベルで確認してください。</span>');
  }

  // ---- 希釈計算への引き継ぎ ----
  let linked = null; // { product, row, range }

  function carry(p, row, dil) {
    linked = { product: p, row: row, range: L.parseDilution(row["希釈倍数使用量"]), crop: crop["品目"] };
    const dilInput = $("dil");
    dilInput.value = String(dil);
    window.NoyakuShowTab("fwd");
    dilInput.dispatchEvent(new Event("input", { bubbles: true })); // 既存の計算を動かす
    renderLink();
    $("linkBox").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** 計算タブに出す「照合中の登録内容」。倍率が範囲外なら赤い警告 */
  function renderLink() {
    const box = $("linkBox");
    if (!linked) { box.className = "hidden"; box.innerHTML = ""; return; }
    const v = parseFloat($("dil").value);
    const st = L.checkDilution(v, linked.range);
    const rangeText = linked.range.min === linked.range.max ? linked.range.min + "倍" : linked.range.min + "～" + linked.range.max + "倍";
    box.className = "card " + (st === "in" ? "linkok" : "linkng");
    box.innerHTML =
      "<b>" + esc(linked.product["農薬の名称"]) + "</b>（第" + esc(linked.product["登録番号"]) + "号）<br>" +
      esc(linked.row["作物名"]) + " ／ " + esc(linked.row["適用病害虫雑草名"]) + "<br>" +
      "登録の希釈倍数：<b>" + esc(linked.row["希釈倍数使用量"]) + "</b>　使用液量：" + esc(linked.row["散布液量"] || "-") + "<br>" +
      "使用時期：" + esc(linked.row["使用時期"] || "-") + "　本剤の使用回数：" + esc(linked.row["本剤の使用回数"] || "-") +
      (st === "out" ? '<div class="alert"><b>入力した倍率（' + esc(isFinite(v) ? v : "-") + "倍）は登録の範囲（" + rangeText + "）の外です。</b></div>" :
       st === "unknown" ? '<div class="alert">倍率を入れてください（登録の範囲：' + rangeText + "）。</div>" : "") +
      '<p class="hint">ラベルと農林水産省「農薬登録情報提供システム」で確認してから使用してください。</p>' +
      '<button type="button" id="unlink" class="plain">照合をやめる</button>';
    $("unlink").onclick = () => { linked = null; renderLink(); };
  }

  // ---- 画面の部品に処理をつなぐ ----
  $("regQuery").addEventListener("input", onQuery);
  $("regQuery").addEventListener("focus", () => { loadSearch().catch(() => {}); }, { once: true }); // 入力を始める前に読み込みを始めておく
  $("regListBtn").onclick = showCropList;
  $("regResults").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-no]");
    if (b) openProduct(b.dataset.no);
  });
  $("dil").addEventListener("input", () => { if (linked) renderLink(); });

  init();
})();
