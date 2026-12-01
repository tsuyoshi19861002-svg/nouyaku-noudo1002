/*
 * 散布記録と圃場（このブラウザの中だけに保存。サーバーには送らない）。
 * ・圃場の登録（名前・面積）、記録の追加・削除・リセット、CSVでの書き出し
 * ・本剤の使用回数、成分ごとの総使用回数、前回と同じRACコードかの判定
 * 数える範囲は「同じ圃場・同じ品目の記録すべて」。作期が変わったら、CSVで保存してからリセットする運用。
 * 保存容量はブラウザごとに約5MB（記録1件 約0.6KB → 全圃場合わせて約8,000件）。
 * ブラウザでは window.NoyakuLog、Node.js（テスト）では require() で使う（数える部分だけ）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NoyakuLog = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const KEY = "noyaku.sprayLog";
  const FIELDS_KEY = "noyaku.fields";
  const N = (s) => String(s == null ? "" : s).normalize("NFKC").trim();

  // ---- 数える（純粋な関数。テストあり） ----
  // field：圃場のID。"" は「圃場を決めていない記録」。undefined なら圃場を区別しない。
  const inScope = (r, crop, field) => r.crop === crop && (field === undefined || (r.field || "") === field);

  /** その圃場・品目でその剤（登録番号）を使った回数 */
  function countProduct(records, crop, no, field) {
    return records.filter((r) => inScope(r, crop, field) && r.no === no).length;
  }

  /** その圃場・品目で、その有効成分（総使用回数における有効成分の名前）を含む剤を使った回数 */
  function countIngredient(records, crop, ingredient, field) {
    const k = N(ingredient);
    return records.filter((r) => inScope(r, crop, field) && (r.totalIngredients || []).some((x) => N(x) === k)).length;
  }

  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.added || 0) - (b.added || 0));

  /** その圃場・品目の最後の記録（日付が新しいもの、同じ日なら後から入れたもの） */
  function lastRecord(records, crop, field) {
    const list = records.filter((r) => inScope(r, crop, field)).sort(byDate);
    return list.length ? list[list.length - 1] : null;
  }

  /** 前回の記録と共通するRACコード（例 ["FRAC 11"]）。区分が分かるコードだけで比べる */
  function sharedRac(last, codes) {
    if (!last) return [];
    const prev = new Set((last.racCodes || []).map(N));
    return codes.filter((c) => prev.has(N(c)));
  }

  /** CSV（Excelで文字化けしないよう、先頭にBOMを付ける） */
  const CSV_COLS = [
    ["date", "散布日"], ["fieldName", "圃場"], ["crop", "品目"], ["cropName", "作物名（登録の表記）"], ["name", "農薬の名称"], ["no", "登録番号"],
    ["ingredients", "有効成分"], ["racCodes", "RACコード"], ["pest", "適用病害虫"], ["dilution", "希釈倍数"],
    ["rate", "10a当たり散布液量(L)"], ["area", "散布面積"], ["areaUnit", "面積の単位"], ["water", "散布液量(L)"],
    ["drug", "薬剤の量"], ["unit", "薬剤の単位"], ["period", "使用時期（登録）"], ["timesText", "本剤の使用回数（登録）"],
  ];
  function toCSV(records) {
    const cell = (v) => {
      const s = Array.isArray(v) ? v.join(" / ") : String(v == null ? "" : v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const rows = [CSV_COLS.map((c) => c[1]).join(",")].concat(
      records.slice().sort(byDate).map((r) => CSV_COLS.map((c) => cell(r[c[0]])).join(",")));
    return "﻿" + rows.join("\r\n") + "\r\n";
  }

  // ---- 保存（ブラウザのみ） ----
  function readArr(key) {
    try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function writeArr(key, list) {
    try { localStorage.setItem(key, JSON.stringify(list)); return true; } catch (e) { return false; }
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  function load() { return readArr(KEY); }
  function add(rec) {
    const list = load();
    rec.id = newId();
    rec.added = Date.now();
    list.push(rec);
    return writeArr(KEY, list) ? rec : null;
  }
  function remove(id) { writeArr(KEY, load().filter((r) => r.id !== id)); }
  /** 条件（圃場・品目）に合う記録を消す。どちらも指定しなければすべて */
  function reset(field, crop) {
    writeArr(KEY, load().filter((r) => !((field === undefined || (r.field || "") === field) && (crop === undefined || r.crop === crop))));
  }

  // 圃場：{ id, name, area（アール。任意） }
  function loadFields() { return readArr(FIELDS_KEY); }
  function addField(name, area) {
    const list = loadFields();
    const f = { id: newId(), name: name, area: area > 0 ? area : null };
    list.push(f);
    return writeArr(FIELDS_KEY, list) ? f : null;
  }
  function updateField(id, name, area) {
    const list = loadFields().map((f) => (f.id === id ? { id: id, name: name, area: area > 0 ? area : null } : f));
    writeArr(FIELDS_KEY, list);
    // 記録に残っている圃場名も新しい名前にそろえる
    writeArr(KEY, load().map((r) => (r.field === id ? Object.assign(r, { fieldName: name }) : r)));
  }
  function deleteField(id) {
    writeArr(FIELDS_KEY, loadFields().filter((f) => f.id !== id));
    reset(id);
  }
  function fieldName(id) {
    if (!id) return "圃場なし";
    const f = loadFields().find((x) => x.id === id);
    return f ? f.name : "（削除した圃場）";
  }

  // ---- 「散布記録」タブの表示（ブラウザのみ） ----
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  let fFilter = null; // null：すべての圃場、""：圃場なし、それ以外：圃場ID
  let cFilter = "";   // ""：すべての品目
  function renderTab() {
    const box = document.getElementById("logBody");
    const all = load();
    const fields = loadFields();
    const crops = [...new Set(all.map((r) => r.crop))];
    if (cFilter && crops.indexOf(cFilter) < 0) cFilter = "";
    if (fFilter && !fields.some((f) => f.id === fFilter) && !all.some((r) => r.field === fFilter)) fFilter = null;
    const list = all.filter((r) => (fFilter === null || (r.field || "") === fFilter) && (!cFilter || r.crop === cFilter))
      .sort((a, b) => -byDate(a, b));
    const scope = [fFilter === null ? "" : fieldName(fFilter), cFilter].filter(Boolean).join("・");
    const fieldOpts = '<option value="*">すべての圃場</option>' +
      fields.map((f) => '<option value="' + esc(f.id) + '"' + (fFilter === f.id ? " selected" : "") + ">" + esc(f.name) + "（" + all.filter((r) => r.field === f.id).length + "件）</option>").join("") +
      (all.some((r) => !r.field) ? '<option value=""' + (fFilter === "" ? " selected" : "") + ">圃場なし（" + all.filter((r) => !r.field).length + "件）</option>" : "");

    box.innerHTML =
      '<h2 class="sub">圃場</h2>' +
      '<p class="hint">圃場を登録すると、計算タブで圃場を選んで面積を入れられ、散布記録と使用回数が圃場ごとになります。</p>' +
      (fields.length ? '<ul class="plist">' + fields.map((f) =>
        '<li><div class="logitem"><span class="pname">' + esc(f.name) + "</span>" +
        '<span class="pmeta">' + (f.area ? "面積 " + esc(f.area) + " a" : "面積 未設定") + "・記録 " + all.filter((r) => r.field === f.id).length + "件</span>" +
        '<button type="button" class="plain" data-fedit="' + esc(f.id) + '">名前・面積を変える</button> ' +
        '<button type="button" class="plain" data-fdel="' + esc(f.id) + '">圃場を削除</button></div></li>').join("") + "</ul>"
        : '<p class="empty">まだ圃場がありません。</p>') +
      '<div class="fieldadd"><input id="fieldName" type="text" placeholder="圃場の名前（例：1号ハウス）" maxlength="30">' +
      '<input id="fieldArea" type="number" inputmode="decimal" min="0" step="any" placeholder="面積 a（任意）">' +
      '<button type="button" class="wide" id="fieldAdd">圃場を追加</button></div>' +
      '<h2 class="sub">散布記録</h2>' +
      '<p class="hint">記録はこのブラウザの中だけに保存されます（別のブラウザ・機種とは共有されません）。消えると困る場合は、ときどき「CSVで保存」してください。' +
      "本剤・成分の使用回数は、同じ圃場・同じ品目の記録をすべて数えます。作期が変わったら、CSVで保存してから記録をリセットしてください。</p>" +
      '<label for="logField">表示する圃場</label><select id="logField">' + fieldOpts + "</select>" +
      '<label for="logFilter">表示する品目</label><select id="logFilter"><option value="">すべての品目</option>' +
      crops.map((c) => '<option value="' + esc(c) + '"' + (c === cFilter ? " selected" : "") + ">" + esc(c) + "</option>").join("") + "</select>" +
      '<div class="logbtns"><button type="button" class="wide" id="logCsv"' + (list.length ? "" : " disabled") + ">CSVで保存（" + list.length + "件）</button>" +
      '<button type="button" class="wide danger" id="logReset"' + (list.length ? "" : " disabled") + ">" + (scope ? "「" + esc(scope) + "」の記録をリセット" : "すべての記録をリセット") + "</button></div>" +
      (list.length ? '<ul class="plist">' + list.map((r) =>
        '<li><div class="logitem"><span class="pname">' + esc(r.date) + "　" + esc(r.name) + "</span>" +
        '<span class="pmeta">' + esc(fieldName(r.field)) + "／" + esc(r.crop) + "（" + esc(r.cropName) + "）／ " + esc(r.pest || "-") + "<br>" +
        esc(r.dilution) + "倍・" + esc(r.rate) + "L/10a・" + esc(r.area) + esc(r.areaUnit) + " → 水 " + esc(r.water) + "L・薬剤 " + esc(r.drug) + esc(r.unit) +
        (r.racCodes && r.racCodes.length ? "<br>RAC：" + esc(r.racCodes.join(" / ")) : "") + "</span>" +
        '<button type="button" class="plain" data-logdel="' + esc(r.id) + '">この記録を消す</button></div></li>').join("") + "</ul>"
        : '<p class="empty">まだ記録がありません。「登録剤を調べる」で剤の倍率を計算に引き継ぐと、計算画面の照合欄から記録できます。</p>');

    const $ = (id) => document.getElementById(id);
    $("logField").onchange = (e) => { fFilter = e.target.value === "*" ? null : e.target.value; renderTab(); };
    $("logFilter").onchange = (e) => { cFilter = e.target.value; renderTab(); };
    $("logCsv").onclick = () => download(list);
    $("logReset").onclick = () => {
      const what = scope ? "「" + scope + "」の記録" : "すべての散布記録";
      if (!window.confirm(what + "（" + list.length + "件）を消去します。元に戻せません。\n先にCSVで保存しましたか？")) return;
      reset(fFilter === null ? undefined : fFilter, cFilter || undefined);
      renderTab();
    };
    $("fieldAdd").onclick = () => {
      const name = $("fieldName").value.trim();
      if (!name) { window.alert("圃場の名前を入れてください。"); return; }
      if (fields.some((f) => f.name === name)) { window.alert("同じ名前の圃場がすでにあります。"); return; }
      addField(name, parseFloat($("fieldArea").value));
      renderTab();
      notify();
    };
    box.querySelectorAll("[data-fedit]").forEach((b) => {
      b.onclick = () => {
        const f = fields.find((x) => x.id === b.dataset.fedit);
        const name = window.prompt("圃場の名前", f.name);
        if (name === null || !name.trim()) return;
        const area = window.prompt("面積（a）。空欄なら未設定", f.area || "");
        if (area === null) return;
        updateField(f.id, name.trim(), parseFloat(area));
        renderTab();
        notify();
      };
    });
    box.querySelectorAll("[data-fdel]").forEach((b) => {
      b.onclick = () => {
        const f = fields.find((x) => x.id === b.dataset.fdel);
        const n = all.filter((r) => r.field === f.id).length;
        if (!window.confirm("圃場「" + f.name + "」を削除します。" + (n ? "この圃場の散布記録 " + n + " 件も消えます。先にCSVで保存しましたか？" : ""))) return;
        deleteField(f.id);
        if (fFilter === f.id) fFilter = null;
        renderTab();
        notify();
      };
    });
    box.querySelectorAll("[data-logdel]").forEach((b) => {
      b.onclick = () => { if (window.confirm("この記録を消します。よろしいですか？")) { remove(b.dataset.logdel); renderTab(); } };
    });
  }
  /** 圃場が変わったことを計算タブ（圃場の選択欄）に知らせる */
  function notify() { if (typeof window.NoyakuFieldsChanged === "function") window.NoyakuFieldsChanged(); }

  function download(list) {
    const blob = new Blob([toCSV(list)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = "sanpu_kiroku_" + d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") + ".csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  return { countProduct, countIngredient, lastRecord, sharedRac, toCSV, load, add, remove, reset,
    loadFields, addField, updateField, deleteField, fieldName, renderTab };
});
