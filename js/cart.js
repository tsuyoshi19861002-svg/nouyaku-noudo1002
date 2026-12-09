/*
 * 散布予定（カート）。一度の散布で混ぜて使う剤を最大5種類まで一時保存し、
 * いまの面積・散布液量・タンク容量で、剤ごとの薬量をまとめて表示する。
 * このブラウザの中だけに保存（閉じても残る。サーバーには送らない）。
 * 使うもの：window.NoyakuCalc（計算）、window.NoyakuLogic（範囲の判定）、window.NoyakuLog（散布記録）
 */
(function () {
  "use strict";
  const KEY = "noyaku.cart";
  const MAX = 5;
  const C = window.NoyakuCalc, L = window.NoyakuLogic, LOG = window.NoyakuLog;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  }

  /**
   * カートに1件入れる。item は registry.js が照合中の登録から作る。
   * 同じ剤・同じ適用（作物名・病害虫）がすでにあれば、倍率と単位を置き換える。
   * 戻り値：{ ok, msg }
   */
  function add(item) {
    const list = load();
    const same = list.findIndex((x) => x.no === item.no && x.cropName === item.cropName && x.pest === item.pest && x.crop === item.crop);
    if (same >= 0) {
      list[same] = item;
      save(list);
      render();
      return { ok: true, msg: "散布予定の「" + item.name + "」を、いまの倍率・単位に置き換えました。" };
    }
    if (list.length >= MAX) return { ok: false, msg: "散布予定は最大" + MAX + "種類までです。不要な剤を削除してから追加してください。" };
    list.push(item);
    if (!save(list)) return { ok: false, msg: "保存できませんでした（ブラウザの保存領域を使えません）。" };
    render();
    return { ok: true, msg: "散布予定に追加しました（" + list.length + "/" + MAX + "）。計算タブの下に表示されます。" };
  }

  function inputs() {
    return {
      area: parseFloat($("area").value), unit: $("areaUnit").value,
      rate: parseFloat($("rate").value), tank: parseFloat($("tank").value),
    };
  }

  /** 剤ごとの判定：倍率と散布液量が登録の範囲内か */
  function checks(it, rate) {
    const out = [];
    const st = L.checkDilution(it.dil, L.parseDilution(it.dilText));
    if (st === "out") out.push({ bad: true, text: "倍率 " + it.dil + "倍 は登録（" + it.dilText + "）の範囲外です" });
    const rr = L.parseRate(it.rateText);
    if (rr) {
      const rs = L.checkRate(rate, rr);
      if (rs === "out") out.push({ bad: true, text: "散布液量 " + rate + " L/10a は登録の使用液量（" + it.rateText + "）の範囲外です" });
    } else if (it.rateText && it.rateText !== "-") {
      out.push({ bad: false, text: "使用液量「" + it.rateText + "」は判定していません（ラベルで確認）" });
    }
    return out;
  }

  function render() {
    const box = $("cartBox");
    if (!box) return;
    const list = load();
    if (!list.length) { box.className = "hidden"; box.innerHTML = ""; return; }
    const v = inputs();
    const r0 = C.dilution(v.area, v.unit, v.rate, 1000); // 水の量を出すため（倍率は剤ごと）
    const water = r0 ? r0.water : null;
    const tank = v.tank > 0 ? v.tank : null;
    // 同じRACコードの剤が複数入っていないか
    const racCount = {};
    list.forEach((it) => (it.racCodes || []).forEach((c) => { racCount[c] = (racCount[c] || 0) + 1; }));
    const dupRac = Object.keys(racCount).filter((c) => racCount[c] > 1);
    let anyBad = false;

    const rows = list.map((it, i) => {
      const drug = water ? water * 1000 / it.dil : null;
      const perTank = tank ? tank * 1000 / it.dil : null;
      const ck = water ? checks(it, v.rate) : [];
      if (ck.some((x) => x.bad)) anyBad = true;
      return '<li class="cartitem' + (ck.some((x) => x.bad) ? " bad" : "") + '">' +
        '<div class="cartname">' + (i + 1) + ". " + esc(it.name) + '<button type="button" class="plain cartdel" data-cartdel="' + i + '">削除</button></div>' +
        '<div class="pmeta">' + esc(it.cropName) + "／" + esc(it.pest || "-") + "／登録 " + esc(it.dilText) + "・" + esc(it.period || "-") + "</div>" +
        '<div class="cartamt"><b>' + esc(it.dil) + "倍</b>　→　薬剤 <b>" + (drug === null ? "-" : esc(C.fmtAmount(drug))) + " " + esc(it.unit) + "</b>" +
        (perTank !== null ? '<span class="pmeta">タンク' + esc(tank) + "Lあたり " + esc(C.fmtAmount(perTank)) + " " + esc(it.unit) + "</span>" : "") + "</div>" +
        ck.map((x) => '<div class="' + (x.bad ? "alert" : "racnote") + '">' + esc(x.text) + "</div>").join("") +
        "</li>";
    }).join("");

    box.className = "card cart" + (anyBad ? " linkng" : "");
    box.innerHTML =
      "<b>🛒 散布予定（" + list.length + "/" + MAX + "）</b>" +
      (water
        ? '<p class="hint">散布液量（水） <b>' + esc(Math.round(water * 10) / 10) + " L</b>（上の面積・10a当たり散布液量で計算）" + (tank ? "　タンク " + esc(tank) + " L" : "") + "</p>"
        : '<p class="error">上の「面積」「10a当たりの散布液量」を入れると、剤ごとの薬量が出ます。</p>') +
      '<ul class="plist cartlist">' + rows + "</ul>" +
      (dupRac.length ? '<div class="caution">同じRACコード（' + esc(dupRac.join(" / ")) + "）の剤が複数入っています。同じ系統を重ねる必要があるか検討してください。</div>" : "") +
      '<div class="caution">混ぜて散布（混用）できるかは、それぞれのラベルとメーカーの混用事例で確認してください。薬剤を入れる順番にも注意してください。</div>' +
      '<div class="logadd"><label for="cartDate">散布日</label><input id="cartDate" type="date" value="' + esc(today()) + '">' +
      '<button type="button" class="wide" id="cartLog"' + (water ? "" : " disabled") + ">まとめて散布記録に追加（" + list.length + "件）</button>" +
      '<button type="button" class="wide danger" id="cartClear">散布予定をすべて削除</button>' +
      '<p class="hint" id="cartMsg"></p></div>';

    box.querySelectorAll("[data-cartdel]").forEach((b) => {
      b.onclick = () => { const l = load(); l.splice(parseInt(b.dataset.cartdel, 10), 1); save(l); render(); };
    });
    $("cartClear").onclick = () => { if (window.confirm("散布予定をすべて削除します。よろしいですか？")) { save([]); render(); } };
    $("cartLog").onclick = logAll;
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /** 散布予定の剤をまとめて散布記録に追加する（いまの圃場・面積・散布液量で） */
  function logAll() {
    const list = load();
    const v = inputs();
    const date = $("cartDate").value;
    if (!date) { window.alert("散布日を入れてください。"); return; }
    const f = typeof window.NoyakuCurrentField === "function" ? window.NoyakuCurrentField() : { id: "", name: "圃場なし" };
    const recs = LOG.load();
    // 記録すると上限を超えるものを先に調べる（同じ成分を含む剤が複数あるときも合算する）
    const over = [];
    const extraIng = {};
    list.forEach((it) => {
      const lp = L.parseTimesLimit(it.timesText);
      if (lp !== null && LOG.countProduct(recs, it.crop, it.no, f.id) + 1 > lp) over.push(it.name + "：本剤の使用回数（" + it.timesText + "）");
      const t = L.mapTotals(it.ingredients, it.totals);
      if (t.ok) t.items.forEach((x) => {
        extraIng[it.crop + "|" + x.name] = (extraIng[it.crop + "|" + x.name] || 0) + 1;
        const li = L.parseTimesLimit(x.value);
        if (li !== null && LOG.countIngredient(recs, it.crop, x.name, f.id) + extraIng[it.crop + "|" + x.name] > li) over.push(it.name + "：成分 " + x.name + "（" + x.value + "）");
      });
    });
    const bad = list.filter((it) => checks(it, v.rate).some((x) => x.bad)).map((it) => it.name + "：倍率または散布液量が登録の範囲外");
    const msgs = bad.concat(over);
    if (msgs.length && !window.confirm("次の点が登録の範囲を超えます。\n・" + msgs.join("\n・") + "\n\n登録の範囲を超える使用は農薬取締法違反になります。それでも記録しますか？")) return;
    if (!window.confirm("圃場「" + f.name + "」に、散布日 " + date + " で " + list.length + " 件を散布記録に追加します。")) return;

    const unitLabel = { a: "a", m2: "m²", "10a": "×10a" }[v.unit] || v.unit;
    let n = 0;
    list.forEach((it) => {
      const r = C.dilution(v.area, v.unit, v.rate, it.dil, NaN);
      if (!r) return;
      const rec = LOG.add({
        date: date, field: f.id, fieldName: f.name, crop: it.crop, cropName: it.cropName, no: it.no, name: it.name,
        ingredients: it.ingredients.map((i) => i["有効成分"]),
        totalIngredients: it.ingredients.filter((i) => L.normExact(i["総使用回数における有効成分"]) !== "").map((i) => i["総使用回数における有効成分"]),
        racCodes: it.racCodes, pest: it.pest, dilution: it.dil, rate: v.rate, area: v.area, areaUnit: unitLabel,
        water: Math.round(r.water * 10) / 10, drug: C.fmtAmount(r.drug), unit: it.unit, period: it.period, timesText: it.timesText,
      });
      if (rec) n++;
    });
    render();
    const m = $("cartMsg");
    if (m) m.textContent = n + "件を散布記録に追加しました（「散布記録」タブで確認できます）。散布予定は残してあります。不要なら「すべて削除」してください。";
  }

  // 面積・散布液量・タンク容量・圃場を変えたら、薬量を計算し直す
  ["area", "rate", "tank"].forEach((id) => $(id).addEventListener("input", render));
  $("areaUnit").addEventListener("change", render);

  window.NoyakuCart = { add: add, load: load, render: render, MAX: MAX };
  render();
})();
