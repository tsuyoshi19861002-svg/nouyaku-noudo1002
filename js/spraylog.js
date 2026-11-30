/*
 * 散布記録（このブラウザの中だけに保存。サーバーには送らない）。
 * ・記録の追加・削除・リセット、CSVでの書き出し
 * ・本剤の使用回数、成分ごとの総使用回数、前回と同じRACコードかの判定
 * 数える範囲は「同じ品目の記録すべて」。作期が変わったら、CSVで保存してからリセットする運用。
 * ブラウザでは window.NoyakuLog、Node.js（テスト）では require() で使う（数える部分だけ）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NoyakuLog = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const KEY = "noyaku.sprayLog";
  const N = (s) => String(s == null ? "" : s).normalize("NFKC").trim();

  // ---- 数える（純粋な関数。テストあり） ----

  /** その品目でその剤（登録番号）を使った回数 */
  function countProduct(records, crop, no) {
    return records.filter((r) => r.crop === crop && r.no === no).length;
  }

  /** その品目で、その有効成分（総使用回数における有効成分の名前）を含む剤を使った回数 */
  function countIngredient(records, crop, ingredient) {
    const k = N(ingredient);
    return records.filter((r) => r.crop === crop && (r.totalIngredients || []).some((x) => N(x) === k)).length;
  }

  /** その品目の最後の記録（日付が新しい順、同じ日なら後から入れたもの） */
  function lastRecord(records, crop) {
    const list = records.filter((r) => r.crop === crop);
    list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.added - b.added));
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
    ["date", "散布日"], ["crop", "品目"], ["cropName", "作物名（登録の表記）"], ["name", "農薬の名称"], ["no", "登録番号"],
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
      records.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.added - b.added))
        .map((r) => CSV_COLS.map((c) => cell(r[c[0]])).join(",")));
    return "﻿" + rows.join("\r\n") + "\r\n";
  }

  // ---- 保存（ブラウザのみ） ----
  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  }
  function add(rec) {
    const list = load();
    rec.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    rec.added = Date.now();
    list.push(rec);
    return save(list) ? rec : null;
  }
  function remove(id) { save(load().filter((r) => r.id !== id)); }
  /** crop を渡せばその品目だけ、渡さなければすべて消す */
  function reset(crop) { save(crop ? load().filter((r) => r.crop !== crop) : []); }

  // ---- 「散布記録」タブの表示（ブラウザのみ） ----
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  let filter = "";
  function renderTab() {
    const box = document.getElementById("logBody");
    const all = load();
    const crops = [...new Set(all.map((r) => r.crop))];
    if (filter && crops.indexOf(filter) < 0) filter = "";
    const list = all.filter((r) => !filter || r.crop === filter)
      .sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : b.added - a.added));
    box.innerHTML =
      '<p class="hint">記録はこのブラウザの中だけに保存されます（別のブラウザ・機種とは共有されません）。消えると困る場合は、ときどき「CSVで保存」してください。' +
      "本剤・成分の使用回数は、同じ品目の記録をすべて数えます。作期が変わったら、CSVで保存してから記録をリセットしてください。</p>" +
      '<label for="logFilter">表示する品目</label><select id="logFilter"><option value="">すべて（' + all.length + "件）</option>" +
      crops.map((c) => '<option value="' + esc(c) + '"' + (c === filter ? " selected" : "") + ">" + esc(c) + "（" + all.filter((r) => r.crop === c).length + "件）</option>").join("") + "</select>" +
      '<div class="logbtns"><button type="button" class="wide" id="logCsv"' + (list.length ? "" : " disabled") + ">CSVで保存（" + list.length + "件）</button>" +
      '<button type="button" class="wide danger" id="logReset"' + (list.length ? "" : " disabled") + ">" + (filter ? "「" + esc(filter) + "」の記録をリセット" : "すべての記録をリセット") + "</button></div>" +
      (list.length ? '<ul class="plist">' + list.map((r) =>
        '<li><div class="logitem"><span class="pname">' + esc(r.date) + "　" + esc(r.name) + "</span>" +
        '<span class="pmeta">' + esc(r.crop) + "（" + esc(r.cropName) + "）／ " + esc(r.pest || "-") + "<br>" +
        esc(r.dilution) + "倍・" + esc(r.rate) + "L/10a・" + esc(r.area) + esc(r.areaUnit) + " → 水 " + esc(r.water) + "L・薬剤 " + esc(r.drug) + esc(r.unit) +
        (r.racCodes && r.racCodes.length ? "<br>RAC：" + esc(r.racCodes.join(" / ")) : "") + "</span>" +
        '<button type="button" class="plain" data-logdel="' + esc(r.id) + '">この記録を消す</button></div></li>').join("") + "</ul>"
        : '<p class="empty">まだ記録がありません。「登録剤を調べる」で剤の倍率を計算に引き継ぐと、計算画面の照合欄から記録できます。</p>');
    document.getElementById("logFilter").onchange = (e) => { filter = e.target.value; renderTab(); };
    document.getElementById("logCsv").onclick = () => download(list);
    document.getElementById("logReset").onclick = () => {
      const what = filter ? "「" + filter + "」の記録" : "すべての散布記録";
      if (!window.confirm(what + "（" + list.length + "件）を消去します。元に戻せません。\n先にCSVで保存しましたか？")) return;
      reset(filter || null);
      renderTab();
    };
    box.querySelectorAll("[data-logdel]").forEach((b) => {
      b.onclick = () => { if (window.confirm("この記録を消します。よろしいですか？")) { remove(b.dataset.logdel); renderTab(); } };
    });
  }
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

  return { countProduct, countIngredient, lastRecord, sharedRac, toCSV, load, add, remove, reset, renderTab };
});
