/*
 * 「登録剤を調べる」タブの画面処理。
 * このファイルはタブを初めて開いたときに読み込まれる（希釈計算だけ使うときは読み込まない）。
 * データも必要になった時点で取りに行く：
 *   タブを開く → data/meta.json（取得日・品目一覧）
 *   検索する   → data/famic/search.json（全登録剤の一覧）
 *   剤を選ぶ   → data/famic/p/<登録番号>.json（剤の詳細）、data/famic/r/<登録番号>.json（適用表）、data/rac.json
 *   作物をフリーワードで探す → data/famic/crops.json（作物名の一覧）、選んだら data/famic/c/<ID>.json
 *   病害虫から探す → data/famic/pest/p/<品目ID>.json（プルダウンの品目）または pest/c/<作物名ID>.json（フリーワードの作物）
 * 適用表は、選んでいる品目の作物名と「完全一致」（全角・半角の違いのみ同一視）する行だけを表示する。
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
      cache[path] = fetch(path).catch(() => {
        // 通信できない（オフライン）。一度開いたデータはサービスワーカーが返すので、ここに来るのは未保存のものだけ
        throw new Error("通信できないため読み込めませんでした。電波のある所で一度開くと保存され、次からはオフラインでも表示できます。");
      }).then((r) => {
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
  /*
   * 選んでいる品目。
   *   kind: "preset"（プルダウン）… names は config/crops.json の作物名（作物群を含む）
   *   kind: "free"（フリーワード）… names は選んだ1つの表記だけ（作物群は含めない）
   */
  let crop = null;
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

  // ---- お気に入り（このブラウザの中だけに保存。サーバーには送らない） ----
  // 品目：最初は config/crops.json の品目すべて。外した品目はプルダウンに出ない。
  // 農薬：剤の詳細の☆で登録し、「お気に入りの農薬」から開ける。
  const FAV_CROPS_KEY = "noyaku.favCrops";
  const FAV_PRODUCTS_KEY = "noyaku.favProducts";

  function readJSON(key) {
    try { return JSON.parse(storeGet(key) || "null"); } catch (e) { return null; }
  }
  /** お気に入り品目の一覧。[{kind:"preset", name}, {kind:"free", name, id}] */
  function favCrops() {
    const saved = readJSON(FAV_CROPS_KEY);
    const presetNames = meta["品目"].map((c) => c["品目"]);
    if (!Array.isArray(saved)) return presetNames.map((n) => ({ kind: "preset", name: n })); // 初期状態
    return saved.filter((f) => f && (f.kind === "preset" ? presetNames.indexOf(f.name) >= 0 : f.kind === "free" && f.name && f.id));
  }
  function sameCrop(f, c) {
    return f.kind === c.kind && (f.kind === "preset" ? f.name === c.label : f.id === c.id);
  }
  function isFavCrop(c) { return favCrops().some((f) => sameCrop(f, c)); }
  function toggleFavCrop() {
    let list = favCrops();
    if (isFavCrop(crop)) list = list.filter((f) => !sameCrop(f, crop));
    else list.push(crop.kind === "preset" ? { kind: "preset", name: crop.label } : { kind: "free", name: crop.label, id: crop.id });
    storeSet(FAV_CROPS_KEY, JSON.stringify(list));
    renderCropOptions();
    showCropInfo();
  }
  function addPresetFav(name) {
    const list = favCrops();
    if (!list.some((f) => f.kind === "preset" && f.name === name)) list.push({ kind: "preset", name: name });
    storeSet(FAV_CROPS_KEY, JSON.stringify(list));
  }

  function favProducts() {
    const v = readJSON(FAV_PRODUCTS_KEY);
    return Array.isArray(v) ? v.filter((x) => x && x.no && x.name) : [];
  }
  function isFavProduct(no) { return favProducts().some((x) => x.no === no); }
  function toggleFavProduct(no, name) {
    let list = favProducts();
    if (list.some((x) => x.no === no)) list = list.filter((x) => x.no !== no);
    else list.push({ no: no, name: name });
    storeSet(FAV_PRODUCTS_KEY, JSON.stringify(list));
    renderFavProducts();
  }
  function renderFavProducts() {
    const list = favProducts();
    const sel = $("favProd");
    sel.innerHTML = '<option value="">' + (list.length ? "（お気に入りの農薬を選ぶ：" + list.length + "件）" : "（まだありません。剤の詳細の☆で登録できます）") + "</option>" +
      list.map((x) => '<option value="' + esc(x.no) + '">' + esc(x.name) + "（第" + esc(x.no) + "号）</option>").join("");
    sel.disabled = !list.length;
  }

  // ---- 品目の選択 ----
  /** プルダウンを作り直す。お気に入りの品目と、いま選んでいる品目（お気に入りでなくても）を並べる */
  function renderCropOptions() {
    const sel = $("regCrop");
    const opts = ['<option value="none">（品目を選ばない）</option>'].concat(favCrops().map((f) => f.kind === "preset"
      ? '<option value="p:' + esc(f.name) + '">' + esc(f.name) + "</option>"
      : '<option value="f:' + esc(f.id) + '" data-name="' + esc(f.name) + '">' + esc(f.name) + "（作物名）</option>"));
    if (crop && crop.kind !== "none" && !isFavCrop(crop)) {
      opts.push('<option value="cur">' + esc(crop.label) + (crop.kind === "free" ? "（作物名）" : "") + "（お気に入り外）</option>");
    }
    sel.innerHTML = opts.join("");
    if (crop) sel.value = crop.kind === "none" ? "none" : isFavCrop(crop) ? (crop.kind === "preset" ? "p:" + crop.label : "f:" + crop.id) : "cur";
  }

  function renderCropSelect() {
    const sel = $("regCrop");
    sel.onchange = () => {
      const v = sel.value;
      if (v === "cur") return;
      if (v === "none") setNone();
      else if (v.startsWith("p:")) setPreset(meta["品目"].findIndex((c) => c["品目"] === v.slice(2)));
      else if (v.startsWith("f:")) setFree(sel.options[sel.selectedIndex].dataset.name, v.slice(2), null).catch(() => {});
      afterCropChange();
    };
    // 前回選んでいた品目を復元する。無ければお気に入りの先頭（お気に入りが空なら最初の品目）
    const saved = readJSON(CROP_KEY);
    const favs = favCrops();
    if (saved && saved.kind === "none") {
      setNone();
    } else if (saved && saved.kind === "free" && saved.name && saved.id) {
      setFree(saved.name, saved.id, null).catch(() => {});
    } else if (saved && meta["品目"].some((c) => c["品目"] === saved.name)) {
      setPreset(meta["品目"].findIndex((c) => c["品目"] === saved.name));
    } else if (favs.length && favs[0].kind === "free") {
      setFree(favs[0].name, favs[0].id, null).catch(() => {});
    } else {
      setPreset(Math.max(0, favs.length ? meta["品目"].findIndex((c) => c["品目"] === favs[0].name) : 0));
    }
    renderFavProducts();
  }

  /** 品目を選ばない状態。病害虫・農薬名から探せるが、適用表は品目を選ぶまで出さない */
  function setNone() {
    crop = { kind: "none", label: "品目を選ばない", names: [], id: null, count: null, regSet: null, ready: Promise.resolve() };
    storeSet(CROP_KEY, JSON.stringify({ kind: "none" }));
    renderCropOptions();
    showCropInfo();
  }

  function setPreset(i) {
    const c = meta["品目"][i];
    crop = { kind: "preset", label: c["品目"], names: c["設定した作物名"], id: c["ID"], count: c["剤数"], regSet: null, ready: Promise.resolve() };
    storeSet(CROP_KEY, JSON.stringify({ kind: "preset", name: c["品目"] }));
    renderCropOptions();
    showCropInfo();
  }

  /** フリーワードで選んだ作物名に切り替える。その作物名に登録のある剤の一覧（c/<ID>.json）を読む */
  function setFree(name, id, count) {
    crop = { kind: "free", label: name, names: [name], id: id, count: count, regSet: null, ready: null };
    storeSet(CROP_KEY, JSON.stringify({ kind: "free", name: name, id: id }));
    renderCropOptions();
    showCropInfo();
    const c = crop;
    // 検索結果の「登録あり／なし」はこの一覧で決まるので、読み終わるまで検索結果を出さない（c.ready を待つ）
    return (c.ready = getJSON("data/famic/c/" + encodeURIComponent(id) + ".json").then((nos) => {
      c.regSet = new Set(nos);
      c.count = nos.length;
      if (crop === c) showCropInfo();
    }).catch((e) => {
      $("regCropNames").innerHTML = '<p class="error">この作物名のデータを読み込めませんでした。' + esc(e.message) + "</p>";
      throw e;
    }));
  }

  function showCropInfo() {
    showHarvestInput();
    if (crop.kind === "none") {
      $("regCropNames").innerHTML = '<span class="racnote">品目を選ばずに、病害虫名や農薬名から探せます。病害虫から探すと、登録のある作物名ごとに件数が出ます。適用表（倍率など）は品目か作物名を選ぶと表示されます。</span>';
      $("regListBtn").textContent = "品目を選ぶと、登録のある剤を一覧で見られます";
      $("regListBtn").disabled = true;
      return;
    }
    $("regListBtn").disabled = false;
    const fav = isFavCrop(crop);
    const removed = meta["品目"].map((c) => c["品目"]).filter((n) => !favCrops().some((f) => f.kind === "preset" && f.name === n));
    $("regCropNames").innerHTML =
      '<button type="button" class="star' + (fav ? " on" : "") + '" id="favCropBtn">' + (fav ? "★ お気に入り（タップで外す）" : "☆ お気に入りに追加") + "</button><br>" +
      // 照合する作物名は品目によっては十数個になるので、タップで開く形にする
      (crop.names.length > 2
        ? "<details><summary>照合する作物名（登録の表記・完全一致）：" + crop.names.length + "表記</summary>" + crop.names.map((n) => "<code>" + esc(n) + "</code>").join(" ") + "</details>"
        : "照合する作物名（登録の表記・完全一致）：" + crop.names.map((n) => "<code>" + esc(n) + "</code>").join(" ")) +
      (crop.kind === "free" ? '<span class="racnote">フリーワードで選んだ作物は、この表記と完全一致する登録だけを表示します。作物群（野菜類など）での登録は含まれません。</span>' : "") +
      '<div>この作物に登録のある剤：' + (crop.count == null ? "読み込み中…" : crop.count + "剤") + "</div>" +
      '<div id="relatedNote"></div>' +
      (removed.length ? '<div class="restore">お気に入りから外した品目：' + removed.map((n) => '<button type="button" class="plain" data-restore="' + esc(n) + '">＋' + esc(n) + "</button>").join(" ") + "</div>" : "");
    $("regListBtn").textContent = "「" + crop.label + "」に登録のある剤を一覧で見る";
    showRelated();
  }

  /** 名前の似た別の作物（ﾄﾏﾄ と ﾐﾆﾄﾏﾄ など）があれば、取り違えないよう黄色で注意する */
  function showRelated() {
    const c = crop;
    getJSON("data/famic/crops.json").then((d) => {
      if (crop !== c || !$("relatedNote")) return;
      const rel = L.relatedCrops(d["作物名"], c.names[0], c.names);
      $("relatedNote").innerHTML = rel.length
        ? '<div class="caution"><b>名前の似た別の作物があります：</b>' + rel.slice(0, 5).map((r) => "「" + esc(r.name) + "」（" + r.count + "剤）").join("、") +
          "。登録上は「" + esc(c.names[0]) + "」とは別の作物で、互いの登録は使えません。ここに出るのは「" + esc(c.label) + "」の登録です。" +
          "別の作物を作っている場合は、その品目・表記を選んでください。</div>"
        : "";
    }).catch(() => {});
  }

  function afterCropChange() {
    $("cropQuery").value = "";
    $("cropResults").innerHTML = "";
    $("pestQuery").value = "";
    $("pestResults").innerHTML = "";
    selectedPest = null;
    clearDetail();
    if ($("regQuery").value.trim()) runSearch();
    else $("regResults").innerHTML = "";
  }

  // ---- 収穫予定日と最終散布日 ----
  // 収穫予定日は品目ごとにこのブラウザに保存する（作期ごとに入れ直す想定）
  const HARVEST_KEY = "noyaku.harvest";
  function todayIso() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function harvestFor(c) {
    const v = readJSON(HARVEST_KEY) || {};
    return c && c.kind !== "none" ? v[c.label] || "" : "";
  }
  function setHarvest(c, iso) {
    const v = readJSON(HARVEST_KEY) || {};
    if (iso) v[c.label] = iso; else delete v[c.label];
    storeSet(HARVEST_KEY, JSON.stringify(v));
  }
  function showHarvestInput() {
    const el = $("harvestDate");
    el.disabled = crop.kind === "none";
    el.value = harvestFor(crop);
  }
  function fmtMD(iso) { const p = iso.split("-"); return parseInt(p[1], 10) + "月" + parseInt(p[2], 10) + "日"; }
  /** 使用時期の表記から最終散布日の表示を作る（計算できないときは空文字） */
  function lastSprayHTML(period, c) {
    const days = L.parseHarvestDays(period);
    if (days === null) return "";
    const h = harvestFor(c || crop);
    if (!h) return '<span class="racnote">収穫予定日を入れると、最終散布日を計算します。</span>';
    const r = L.lastSprayDate(h, days, todayIso());
    return r.passed
      ? '<span class="lastng">最終散布日 ' + fmtMD(r.date) + "（収穫予定日 " + fmtMD(h) + " の場合）を過ぎています。この時期には使えません。</span>"
      : '<span class="lastok">最終散布日 ' + fmtMD(r.date) + "（あと" + r.daysLeft + "日）</span>" + '<span class="racnote">収穫予定日 ' + fmtMD(h) + " から計算。収穫が早まる場合は計算し直してください。</span>";
  }

  // ---- 病害虫から探す ----
  let selectedPest = null; // 病害虫から剤を開いたとき、その病害虫の行を目立たせる

  function pestIndex(c) {
    if (c.kind === "none") return getJSON("data/famic/pest/all.json"); // 病害虫名 → 作物名ごとの剤数
    return getJSON("data/famic/pest/" + (c.kind === "preset" ? "p/" : "c/") + encodeURIComponent(c.id) + ".json");
  }

  let pestTimer = null;
  function onPestQuery() {
    clearTimeout(pestTimer);
    pestTimer = setTimeout(runPestSearch, 150);
  }
  function runPestSearch() {
    const q = $("pestQuery").value;
    const out = $("pestResults");
    if (!q.trim()) { out.innerHTML = ""; return; }
    const c = crop;
    pestIndex(c).then((d) => {
      if (crop !== c) return;
      const res = L.findPests(d["病害虫"], q, 30);
      const note = '<p class="caution">病害虫は「○○類」でまとめて登録されていることがあります（例：ｱﾌﾞﾗﾑｼ類）。細かい名前（例：わたあぶらむし）だけでなく、広い名前（例：あぶらむし）でも探してください。</p>';
      const where = c.kind === "none" ? "全作物" : "「" + esc(c.label) + "」";
      const unit = c.kind === "none" ? "作物" : "剤";
      if (!res.total) { out.innerHTML = '<p class="empty">' + where + "の登録に、この名前を含む病害虫はありません。病害虫名には漢字が使われていることがあるので、漢字でも試してください（例：「はいいろかび」→「灰色かび」）。</p>" + note; return; }
      out.innerHTML = '<p class="hint">' + where + "の登録にある病害虫名（登録の表記）：" + res.total + "件。1つ選んでください。</p>" + note +
        '<ul class="plist">' + res.hits.map((h) => '<li><button type="button" data-pest="' + esc(h.name) + '"><span class="pname">' + esc(h.name) + '</span><span class="pmeta">' + h.count + unit + "</span></button></li>").join("") + "</ul>";
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  /** 品目を選ばずに病害虫を選んだとき：その病害虫で登録のある作物名と剤数の一覧 */
  function showPestCrops(pest) {
    const out = $("regResults");
    selectedPest = pest;
    clearDetail();
    pestIndex(crop).then((d) => {
      const list = d["病害虫"][pest] || [];
      out.innerHTML = '<p class="hint">「' + esc(pest) + "」で登録のある作物名（登録の表記）：" + list.length + "件。作物名を選ぶと、その作物で登録のある剤が出ます。</p>" +
        '<p class="caution">作物群（野菜類など）や「○○(施設栽培)」の登録は、別の作物名として並びます。目的の作物に当てはまるかは、登録の表記をよく見て判断してください。</p>' +
        '<ul class="plist">' + list.map((x) => '<li><button type="button" data-pestcrop="' + esc(x[1]) + '" data-name="' + esc(x[0]) + '"><span class="pname">' + esc(x[0]) + '</span><span class="pmeta">' + x[2] + "剤</span></button></li>").join("") + "</ul>";
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  /** 選んだ病害虫で登録のある剤の一覧。RACコードの順に並べ、同じ系統の連用を避けやすくする */
  function showPestProducts(pest) {
    const out = $("regResults");
    const c = crop;
    selectedPest = pest;
    $("regQuery").value = "";
    clearDetail();
    out.innerHTML = '<p class="empty">読み込んでいます…</p>';
    Promise.all([pestIndex(c), loadSearch(), getJSON("data/rac.json").catch(() => null)]).then(([d, , rac]) => {
      if (crop !== c) return;
      const rows = d["病害虫"][pest] || [];
      const byNo = {};
      rows.forEach((r) => (byNo[r[0]] = byNo[r[0]] || []).push(r));
      const items = Object.keys(byNo).map((no) => {
        const sr = searchRows.find((x) => x[0] === no);
        const racs = sr ? sr[4].map((i) => L.racFor(rac ? rac["成分"] : null, i)) : [];
        // コードが分かる剤を先に、要確認・対象外を後に。その中はRACコードの表示順、同じなら名前順
        const known = racs.length && racs.some((r) => r.status === "ok" || r.status === "区分要確認") ? 0 : 1;
        const key = racs.map((r) => r.label).join(" / ");
        return { no: no, sr: sr, racs: racs, known: known, key: key, rows: byNo[no] };
      }).sort((a, b) => a.known - b.known || a.key.localeCompare(b.key, "ja", { numeric: true }) || (a.sr ? a.sr[1] : "").localeCompare(b.sr ? b.sr[1] : "", "ja"));
      out.innerHTML = '<p class="hint">「' + esc(c.label) + "」×「" + esc(pest) + "」で登録のある剤：" + items.length + "剤（RACコードの順）。同じRACコードの剤を続けて使わないよう、ローテーションの参考にしてください。</p>" +
        '<ul class="plist">' + items.map((it, i) => {
          // RACコードが変わるところに見出し（グループごとの剤数つき）を入れる
          const head = i === 0 || items[i - 1].key !== it.key
            ? '<li class="grp">' + esc(it.key || "RACコード不明") + "（" + items.filter((x) => x.key === it.key).length + "剤）</li>" : "";
          const name = it.sr ? it.sr[1] : "第" + it.no + "号";
          const badges = it.racs.map((r) => '<span class="racbadge' + (r.status === "ok" ? "" : " chk") + '">' + esc(r.label) + "</span>").join("");
          const uses = [];
          it.rows.forEach((r) => {
            const s = (r[2] || "-") + " ／ " + (r[3] || "-") + (L.cropCondition(r[1]) ? "（" + r[1] + "）" : "");
            if (uses.indexOf(s) < 0) uses.push(s);
          });
          return head + '<li><button type="button" data-no="' + esc(it.no) + '"><span class="pname">' + esc(name) + "</span>" + badges +
            '<span class="pmeta">' + uses.map(esc).join("<br>") + "</span></button></li>";
        }).join("") + "</ul>" +
        '<p class="src">RACコード出典：' + (rac ? esc(rac["出典"]) + " " + esc(rac["版"]) : "（読み込めませんでした）") + "。抵抗性対策は地元の病害虫防除所等の指導を受けてください。</p>";
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  /** 検索用一覧の1行（r）が、選んでいる品目に登録ありか */
  function hasReg(r) {
    if (crop.kind === "preset") return r[5].indexOf(crop.id) >= 0;
    return crop.regSet ? crop.regSet.has(r[0]) : false;
  }

  // ---- 作物のフリーワード検索 ----
  let cropTimer = null;
  function onCropQuery() {
    clearTimeout(cropTimer);
    cropTimer = setTimeout(runCropSearch, 150);
  }
  function runCropSearch() {
    const q = $("cropQuery").value;
    const out = $("cropResults");
    if (!q.trim()) { out.innerHTML = ""; return; }
    getJSON("data/famic/crops.json").then((d) => {
      const res = L.findCropNames(d["作物名"], q, 30);
      if (!res.total) { out.innerHTML = '<p class="empty">見つかりませんでした。ひらがな・カタカナ・漢字（例：「とまと」「水稲」）を変えて試してください。</p>'; return; }
      out.innerHTML = '<p class="hint">登録で使われている作物名の表記：' + res.total + "件" + (res.total > res.hits.length ? "（上位" + res.hits.length + "件）" : "") + "。表示する表記を1つ選んでください。</p>" +
        '<ul class="plist">' + res.hits.map((h) => h.blocked
          ? '<li><div class="blocked"><span class="pname">' + esc(h.name) + '</span><span class="badge ng">選べません</span><span class="pmeta">「' + esc(q) + "」を除く登録と考えられる表記です</span></div></li>"
          : '<li><button type="button" data-crop="' + esc(h.id) + '" data-name="' + esc(h.name) + '"><span class="pname">' + esc(h.name) + "</span>" +
            (h.broader ? '<span class="badge ok">より広い名前</span>' : "") +
            (L.relatedCrops(d["作物名"], h.name).length ? '<span class="badge ng">名前の似た別の作物あり</span>' : "") +
            '<span class="pmeta">' + h.count + "剤" +
            (h.broader ? "（殺菌剤・殺虫剤などが、この名前で登録されていることがあります）" : "") + "</span></button></li>"
        ).join("") + "</ul>";
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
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
    Promise.all([loadSearch(), crop.ready]).then(() => {
      const res = L.searchProducts(searchRows, q, 50);
      if (!res.total) {
        out.innerHTML = '<p class="empty">見つかりませんでした。名前の一部（例：「ｱﾐｽﾀｰ」「あみすたー」）や登録番号でも探せます。</p>';
        return;
      }
      out.innerHTML = '<p class="hint">' + res.total + "件" + (res.total > res.hits.length ? "（上位" + res.hits.length + "件を表示。もう少し詳しく入れてください）" : "") + "</p>" + listHTML(res.hits);
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  function showCropList() {
    selectedPest = null;
    const out = $("regResults");
    $("regQuery").value = "";
    out.innerHTML = '<p class="empty">読み込んでいます…</p>';
    Promise.all([loadSearch(), crop.ready]).then(() => {
      const rows = searchRows.filter(hasReg)
        .sort((a, b) => a[3].localeCompare(b[3], "ja") || a[1].localeCompare(b[1], "ja"));
      out.innerHTML = '<p class="hint">「' + esc(crop.label) + "」に登録のある剤：" + rows.length + "件（用途別）</p>" + listHTML(rows, true);
    }).catch((e) => { out.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }

  /** 検索結果の一覧。各剤に、選んだ品目への登録の有無を付ける */
  function listHTML(rows, grouped) {
    let html = '<ul class="plist">', lastUse = null;
    for (const r of rows) {
      if (grouped && r[3] !== lastUse) { html += '<li class="grp">' + esc(r[3]) + "</li>"; lastUse = r[3]; }
      const has = crop.kind === "none" ? null : hasReg(r);
      html += '<li><button type="button" data-no="' + esc(r[0]) + '">' +
        '<span class="pname">' + esc(r[1]) + "</span>" +
        (has === null ? "" : '<span class="badge ' + (has ? "ok" : "ng") + '">' + esc(crop.label) + (has ? " 登録あり" : " 登録なし") + "</span>") +
        '<span class="pmeta">第' + esc(r[0]) + "号 ／ " + esc(r[3]) + " ／ " + esc(r[2]) + "</span></button></li>";
    }
    return html + "</ul>";
  }

  // ---- 剤の詳細 ----
  function clearDetail() { $("regDetail").innerHTML = ""; }

  function openProduct(no) {
    const out = $("regDetail");
    // 一覧から開いたときは、戻る位置を覚えておく（「一覧に戻る」ボタン用）
    lastListScroll = window.scrollY;
    out.innerHTML = '<div class="card"><p class="empty">読み込んでいます…</p></div>';
    out.scrollIntoView({ behavior: "smooth", block: "start" });
    const c = crop;
    Promise.all([
      getJSON("data/famic/p/" + encodeURIComponent(no) + ".json"),
      getJSON("data/famic/r/" + encodeURIComponent(no) + ".json"),
      getJSON("data/rac.json").catch(() => null), // RAC表が読めなくても登録内容は表示する（RACは全て要確認になる）
    ]).then(([p, table, rac]) => {
      if (crop !== c) return; // 読み込み中に品目を切り替えた
      if (c.kind === "none") { renderNoCrop(p, rac); return; }
      // 選んでいる品目の作物名と完全一致する行だけを使う
      const rows = L.rowsForCrop(table, c.names);
      // 一覧の「登録あり／なし」と実際の行が食い違ったら、どちらも信用せず表示を止める
      const flag = c.kind === "preset" ? (p["登録のある品目ID"] || []).indexOf(c.id) >= 0 : (c.regSet ? c.regSet.has(p["登録番号"]) : null);
      if (flag !== null && flag !== (rows.length > 0)) {
        out.innerHTML = '<div class="card"><p class="error">データに食い違いがあるため表示できません。ラベルと農林水産省のシステムで確認してください。</p></div>';
        return;
      }
      renderProduct(p, rac, rows);
    })
      .catch((e) => {
        // お気に入りに入れた剤が、最新の登録データから無くなった（失効など）場合
        const gone = /（404）/.test(e.message) && isFavProduct(no);
        out.innerHTML = '<div class="card"><p class="error">' +
          (gone ? "この剤（第" + esc(no) + "号）は最新の登録データにありません。登録が失効した可能性があります。ラベルと農林水産省のシステムで確認してください。" : esc(e.message)) + "</p>" +
          (gone ? '<button type="button" class="plain" id="favProdRemove" data-no="' + esc(no) + '">お気に入りから外す</button>' : "") + "</div>";
      });
  }

  /** 品目を選んでいないときの剤の表示：剤の情報と登録のある作物名だけ。適用表・倍率の引き継ぎは出さない */
  function renderNoCrop(p, rac) {
    const others = p["登録作物名"] || [];
    $("regDetail").innerHTML = productHeader(p, rac) +
      '<div class="card"><div class="caution"><b>品目が選ばれていません。</b>適用表（倍率・使用時期・回数）を見るには、上の「品目」で品目を選ぶか、フリーワードで作物名を選んでください。</div>' +
      '<p class="hint">この剤が登録されている作物名（登録の表記のまま・' + others.length + "件）</p>" +
      '<p class="crops">' + (others.length ? others.map(esc).join("、") : "（なし）") + "</p></div>";
  }

  function racBadge(rac, name) {
    const r = L.racFor(rac ? rac["成分"] : null, name);
    const cls = r.status === "ok" ? "rac" : r.status === "対象外" ? "rac na" : "rac chk";
    return '<span class="' + cls + '" title="' + esc(r.detail) + '">' + esc(r.label) + "</span>" +
      (r.status === "ok" ? "" : '<span class="racnote">' + esc(r.detail) + "</span>");
  }

  let lastListScroll = null;
  /** 剤の詳細の先頭に出す「一覧に戻る」ボタン（検索結果・病害虫の一覧が出ているときだけ） */
  function backButton() {
    return $("regResults").querySelector("button[data-no]") ? '<button type="button" class="backlist" id="backToList">← 一覧に戻る</button>' : "";
  }

  function productHeader(p, rac) {
    return backButton() + '<div class="card">' +
      '<div class="dname">' + esc(p["農薬の名称"]) + "</div>" +
      '<button type="button" class="star' + (isFavProduct(p["登録番号"]) ? " on" : "") + '" id="favProdBtn" data-no="' + esc(p["登録番号"]) + '" data-name="' + esc(p["農薬の名称"]) + '">' +
      (isFavProduct(p["登録番号"]) ? "★ お気に入りの農薬（タップで外す）" : "☆ お気に入りの農薬に追加") + "</button>" +
      '<div class="pmeta">登録番号 第' + esc(p["登録番号"]) + "号 ／ " + esc(p["用途"]) + " ／ " + esc(p["農薬の種類"]) + " ／ " + esc(p["登録を有する者の名称"]) + "</div>" +
      '<table class="ing"><tr><th>有効成分</th><th>濃度</th><th>RACコード</th></tr>' +
      p["有効成分"].map((i) => "<tr><td>" + esc(i["有効成分"]) + "</td><td>" + esc(i["濃度"]) + "</td><td>" + racBadge(rac, i["有効成分"]) + "</td></tr>").join("") +
      "</table>" +
      (rac ? '<p class="src">RACコード出典：' + esc(rac["出典"]) + " " + esc(rac["版"]) + '（<a href="' + esc(rac["出典ページ"]) + '" target="_blank" rel="noopener">クロップライフジャパン</a>）。抵抗性対策は地元の病害虫防除所等の指導を受けてください。</p>'
           : '<p class="error">RACコード表を読み込めませんでした（すべて要確認として扱ってください）。</p>') +
      "</div>";
  }

  function renderProduct(p, rac, rows) {
    let html = productHeader(p, rac);

    if (!rows.length) {
      // 選んだ品目に登録が無い：適用表は出さず、倍率も引き継がない
      const others = p["登録作物名"] || [];
      html += '<div class="card"><div class="alert"><b>この剤は「' + esc(crop.label) + "」に登録がありません。</b><br>" +
        "照合した作物名：" + crop.names.map(esc).join("、") + "<br>登録の無い作物への使用は適用外使用になります。ただし作物群での登録は表示されない場合があるため、最終的にはラベルと農林水産省のシステムで確認してください。</div>" +
        exclusionHTML(others) +
        '<p class="hint">参考：この剤が登録されている作物名（登録の表記のまま・' + others.length + "件）</p>" +
        '<p class="crops">' + (others.length ? others.map(esc).join("、") : "（なし）") + "</p></div>";
      $("regDetail").innerHTML = html;
      return;
    }

    // 病害虫から開いたときは、その病害虫の行を先頭に並べて目立たせる
    if (selectedPest) rows = rows.filter((a) => a["適用病害虫雑草名"] === selectedPest).concat(rows.filter((a) => a["適用病害虫雑草名"] !== selectedPest));
    html += '<p class="hint">「' + esc(crop.label) + "」として照合した適用表：" + rows.length + "行（作物名は登録の表記のまま）</p>";
    rows.forEach((a, idx) => {
      const hit = selectedPest && a["適用病害虫雑草名"] === selectedPest;
      const range = L.parseDilution(a["希釈倍数使用量"]);
      const totals = L.mapTotals(p["有効成分"], a["総使用回数"]);
      const extra = ["適用場所", "使用目的", "くん蒸時間", "くん蒸温度", "適用土壌", "適用地帯名", "適用農薬名"]
        .filter((k) => a[k] && a[k] !== "-").map((k) => "<tr><th>" + k + "</th><td>" + esc(a[k]) + "</td></tr>").join("");
      const cond = L.cropCondition(a["作物名"]);
      html += '<div class="card arow' + (hit ? " hit" : "") + '">' +
        (hit ? '<span class="hitlabel">検索した病害虫</span>' : "") +
        (cond ? '<div class="alert"><b>' + esc(cond) + "</b></div>" : "") +
        '<table class="kv">' +
        "<tr><th>作物名</th><td><b>" + esc(a["作物名"]) + "</b></td></tr>" +
        "<tr><th>適用病害虫</th><td>" + esc(a["適用病害虫雑草名"]) + "</td></tr>" +
        "<tr><th>希釈倍数・使用量</th><td><b>" + esc(a["希釈倍数使用量"] || "-") + "</b></td></tr>" +
        "<tr><th>使用液量</th><td>" + esc(a["散布液量"] || "-") + "</td></tr>" +
        "<tr><th>使用時期</th><td>" + esc(a["使用時期"] || "-") + (lastSprayHTML(a["使用時期"]) ? "<br>" + lastSprayHTML(a["使用時期"]) : "") + "</td></tr>" +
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
      b.onclick = () => carry(p, rows[parseInt(b.dataset.row, 10)], parseFloat(b.dataset.dil), rac);
    });
  }

  /** 「○○を除く」付きの作物群での登録があれば、黄色の注意を出す（適用表は出さない・倍率も引き継がない） */
  function exclusionHTML(registered) {
    const hints = L.exclusionGroupHints(registered, crop.names, crop.names[0]);
    if (!hints.length) return "";
    return '<div class="caution"><b>ただし、この剤には次の作物群での登録があります。</b><ul>' +
      hints.map((h) => "<li>" + esc(h) + "</li>").join("") + "</ul>" +
      "括弧の中で「" + esc(crop.names[0]) + "」が除かれていなければ、使える可能性があります。" +
      "このページでは判断しないため、<b>ラベルと農林水産省のシステムで確認してください</b>（適用表と計算への引き継ぎは表示しません）。</div>";
  }

    function totalsHTML(t) {
    if (t.missing) return '<span class="caution-inline">総使用回数がデータにありません。ラベルで確認してください。</span>';
    if (!t.items.length) return "記載なし（ラベルで確認）";
    return t.items.map((x) => esc(x.name) + "：" + esc(x.value)).join("<br>") +
      (t.ok ? "" : '<br><span class="racnote">成分との対応を確認できません。ラベルで確認してください。</span>');
  }

  // ---- 希釈計算への引き継ぎ ----
  let linked = null; // { product, row, range }

  /** 剤のRACコード（区分が分かるものだけ。例 ["FRAC 11", "FRAC M5"]）。前回と同じ系統かの判定と記録に使う */
  function racCodesOf(p, rac) {
    const out = [];
    p["有効成分"].forEach((i) => {
      const r = L.racFor(rac ? rac["成分"] : null, i["有効成分"]);
      if (r.status === "ok" || r.status === "区分要確認") r.label.split(" / ").forEach((c) => { if (out.indexOf(c) < 0) out.push(c); });
    });
    return out;
  }

  function carry(p, row, dil, rac) {
    linked = { product: p, row: row, range: L.parseDilution(row["希釈倍数使用量"]), rateRange: L.parseRate(row["散布液量"]), crop: crop.label, cropRef: crop,
      racCodes: racCodesOf(p, rac), logDate: todayIso(), logMsg: "" };
    const dilInput = $("dil");
    dilInput.value = String(dil);
    window.NoyakuShowTab("fwd");
    window.NoyakuRequireUnit(); // 液剤(mL)か粉・粒(g)かを利用者に選ばせる
    dilInput.dispatchEvent(new Event("input", { bubbles: true })); // 既存の計算を動かす
    renderLink();
    $("linkBox").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /**
   * 計算タブに出す「照合中の登録内容」。
   * 倍率・散布液量が登録の範囲外（または未入力）なら赤い警告。散布液量の単位が違って判定できないときは黄色の注意。
   * 枠が緑になるのは、判定できる項目がすべて範囲内のときだけ。
   */
  function renderLink() {
    const box = $("linkBox");
    const dilWarn = $("dilWarn"), rateWarn = $("rateWarn");
    if (!linked) {
      box.className = "hidden"; box.innerHTML = "";
      dilWarn.textContent = ""; rateWarn.textContent = ""; rateWarn.className = "inwarn";
      return;
    }
    const v = parseFloat($("dil").value);
    const st = L.checkDilution(v, linked.range);
    const rangeText = linked.range.min === linked.range.max ? linked.range.min + "倍" : linked.range.min + "～" + linked.range.max + "倍";
    // 散布液量（10a当たり）の判定
    const rv = parseFloat($("rate").value);
    const rr = linked.rateRange;
    const rst = rr ? L.checkRate(rv, rr) : "skip";
    const rrText = rr ? (rr.min === rr.max ? rr.min + " L/10a" : rr.min + "～" + rr.max + " L/10a") : "";
    const rateRaw = linked.row["散布液量"] || "";
    let rateMsg = "";
    if (rst === "out") rateMsg = '<div class="alert"><b>入力した散布液量（' + esc(rv) + " L/10a）は登録の使用液量（" + rrText + "）の外です。</b></div>";
    else if (rst === "unknown") rateMsg = '<div class="alert">10a当たりの散布液量を入れてください（登録の使用液量：' + rrText + "）。</div>";
    else if (rst === "skip") rateMsg = '<div class="caution">使用液量' + (rateRaw && rateRaw !== "-" ? "「" + esc(rateRaw) + "」は10a当たりのリットルで書かれていないため" : "が登録に書かれていないため") + "、このページでは散布液量を判定していません。ラベルで確認してください。</div>";
    // 収穫予定日からみて最終散布日を過ぎていれば、倍率が範囲内でも赤にする
    const hd = L.parseHarvestDays(linked.row["使用時期"]);
    const lsd = hd === null ? null : L.lastSprayDate(harvestFor(linked.cropRef), hd, todayIso());
    const bad = st !== "in" || rst === "out" || rst === "unknown" || (lsd && lsd.passed);
    box.className = "card " + (bad ? "linkng" : rst === "skip" ? "linkcaution" : "linkok");
    // 入力欄のすぐ下にも短い警告を出す（上の照合欄が画面の外にあっても気づけるように）
    dilWarn.textContent = st === "out" ? "⚠ 登録の希釈倍数（" + rangeText + "）の範囲外です" : st === "unknown" ? "⚠ 希釈倍数を入れてください（登録：" + rangeText + "）" : "";
    rateWarn.className = "inwarn" + (rst === "skip" ? " caution" : "");
    rateWarn.textContent = rst === "out" ? "⚠ 登録の使用液量（" + rrText + "）の範囲外です" :
      rst === "unknown" ? "⚠ 散布液量を入れてください（登録：" + rrText + "）" :
      rst === "skip" ? "※ この登録の使用液量はL/10aで書かれていないため判定していません（ラベルで確認）" : "";
    box.innerHTML =
      "<b>" + esc(linked.product["農薬の名称"]) + "</b>（第" + esc(linked.product["登録番号"]) + "号）<br>" +
      esc(linked.row["作物名"]) + " ／ " + esc(linked.row["適用病害虫雑草名"]) + "<br>" +
      (L.cropCondition(linked.row["作物名"]) ? '<div class="alert"><b>' + esc(L.cropCondition(linked.row["作物名"])) + "</b></div>" : "") +
      "登録の希釈倍数：<b>" + esc(linked.row["希釈倍数使用量"]) + "</b>　使用液量：" + esc(linked.row["散布液量"] || "-") + "<br>" +
      "使用時期：" + esc(linked.row["使用時期"] || "-") + (lastSprayHTML(linked.row["使用時期"], linked.cropRef) ? "<br>" + lastSprayHTML(linked.row["使用時期"], linked.cropRef) : "") + "<br>本剤の使用回数：" + esc(linked.row["本剤の使用回数"] || "-") + "<br>" +
      "使用方法：" + esc(linked.row["使用方法"] || "-") + "<br>" +
      "成分ごとの総使用回数：" + totalsHTML(L.mapTotals(linked.product["有効成分"], linked.row["総使用回数"])) + "<br>" +
      "剤型（FAMICの分類）：" + esc(linked.product["剤型名"] || "-") + '<span class="racnote">「水和剤」には液体（フロアブル）と固体（顆粒など）があります。単位はラベルで確認してください。</span>' +
      (st === "out" ? '<div class="alert"><b>入力した倍率（' + esc(isFinite(v) ? v : "-") + "倍）は登録の範囲（" + rangeText + "）の外です。</b></div>" :
       st === "unknown" ? '<div class="alert">倍率を入れてください（登録の範囲：' + rangeText + "）。</div>" : "") +
      rateMsg +
      '<p class="hint">ラベルと農林水産省「農薬登録情報提供システム」で確認してから使用してください。登録情報はFAMICのデータを加工したものです（出典と免責は「登録剤を調べる」タブに記載）。</p>' +
      usesHTML() + logAddHTML() +
      '<button type="button" id="unlink" class="plain">照合をやめる</button>';
    $("unlink").onclick = () => { linked = null; renderLink(); };
    $("logDate").onchange = (e) => { linked.logDate = e.target.value; };
    $("logAdd").onclick = addLog;
    $("cartAdd").onclick = addCart;
  }

  // ---- 散布記録との照合 ----
  const LOG = window.NoyakuLog;

  /** 使用回数の1行。上限に達していれば赤、上限が読めなければ「ラベルで確認」 */
  function useLine(label, n, limitText) {
    const lim = L.parseTimesLimit(limitText);
    const head = esc(label) + "：記録 <b>" + n + "回</b> ／ 登録 " + esc(limitText || "-");
    if (lim === null) return "<div>" + head + '<span class="racnote">上限の回数はラベルで確認してください。</span></div>';
    if (n >= lim) return '<div class="alert">' + head + "<br><b>上限に達しています。この圃場・品目ではこれ以上使えません。</b></div>";
    return "<div>" + head + '　<span class="lastok">あと' + (lim - n) + "回</span></div>";
  }

  function usesHTML() {
    const recs = LOG.load();
    const p = linked.product, row = linked.row, c = linked.crop;
    const f = window.NoyakuCurrentField();
    let html = '<div class="uses"><b>散布記録との照合（圃場「' + esc(f.name) + "」・品目「" + esc(c) + "」の記録）</b>" +
      useLine("本剤（" + p["農薬の名称"] + "）", LOG.countProduct(recs, c, p["登録番号"], f.id), row["本剤の使用回数"]);
    const t = L.mapTotals(p["有効成分"], row["総使用回数"]);
    if (t.ok) t.items.forEach((x) => { html += useLine("成分 " + x.name, LOG.countIngredient(recs, c, x.name, f.id), x.value); });
    else html += '<div class="caution">成分ごとの総使用回数を確認できません。ラベルで確認してください。</div>';
    const last = LOG.lastRecord(recs, c, f.id);
    const shared = LOG.sharedRac(last, linked.racCodes);
    if (shared.length) {
      html += '<div class="caution">前回（' + esc(last.date) + "・" + esc(last.name) + "）と同じRACコード（" + esc(shared.join(" / ")) +
        "）です。同じ系統の連用は抵抗性がつきやすいので、ローテーションを検討してください。</div>";
    }
    return html + "</div>";
  }

  function logAddHTML() {
    return '<div class="logadd"><button type="button" class="wide" id="cartAdd">🛒 散布予定に追加（混ぜて使う剤を最大' + (window.NoyakuCart ? window.NoyakuCart.MAX : 5) + '種類まで）</button>' +
      (linked.cartMsg ? '<p class="hint">' + esc(linked.cartMsg) + "</p>" : "") + "</div>" +
      '<div class="logadd"><label for="logDate">散布日</label><input id="logDate" type="date" value="' + esc(linked.logDate) + '">' +
      '<button type="button" class="wide" id="logAdd">この内容で散布記録に追加</button>' +
      (linked.logMsg ? '<p class="hint">' + esc(linked.logMsg) + "</p>" : "") +
      '<p class="hint">記録はこのブラウザに保存されます。一覧・CSV保存・リセットは「散布記録」タブで行えます。</p></div>';
  }

  /** 照合中の剤を、いまの倍率・単位で散布予定（カート）に入れる */
  function addCart() {
    const dil = parseFloat($("dil").value);
    const on = $("formSeg").querySelector("button.on");
    if (!(dil >= 1)) { window.alert("希釈倍数を入れてから追加してください。"); return; }
    if (!on) { window.alert("薬剤の形態（液剤 mL ／ 粉・粒 g）を選んでから追加してください。"); return; }
    const p = linked.product, row = linked.row;
    const res = window.NoyakuCart.add({
      no: p["登録番号"], name: p["農薬の名称"], crop: linked.crop, cropName: row["作物名"], pest: row["適用病害虫雑草名"],
      dilText: row["希釈倍数使用量"], rateText: row["散布液量"], period: row["使用時期"], timesText: row["本剤の使用回数"],
      ingredients: p["有効成分"].map((i) => ({ "有効成分": i["有効成分"], "総使用回数における有効成分": i["総使用回数における有効成分"] })),
      totals: row["総使用回数"], racCodes: linked.racCodes, dil: dil, unit: on.dataset.u,
    });
    if (!res.ok) window.alert(res.msg);
    linked.cartMsg = res.msg;
    renderLink();
  }

  /** いまの計算内容と照合中の登録を、散布記録に1件追加する */
  function addLog() {
    const C = window.NoyakuCalc;
    const area = parseFloat($("area").value), rate = parseFloat($("rate").value), dil = parseFloat($("dil").value);
    const tank = NaN, areaUnit = $("areaUnit").value;
    const on = $("formSeg").querySelector("button.on");
    const r = C.dilution(area, areaUnit, rate, dil, tank);
    if (!r) { window.alert("面積・散布液量・希釈倍数を正しく入れてから記録してください。"); return; }
    if (!on) { window.alert("薬剤の形態（液剤 mL ／ 粉・粒 g）を選んでから記録してください。"); return; }
    if (!linked.logDate) { window.alert("散布日を入れてください。"); return; }
    // 記録すると上限を超える場合は、確認してから記録する
    const recs = LOG.load(), p = linked.product, row = linked.row, c = linked.crop;
    const f = window.NoyakuCurrentField();
    const over = [];
    const lp = L.parseTimesLimit(row["本剤の使用回数"]);
    if (lp !== null && LOG.countProduct(recs, c, p["登録番号"], f.id) + 1 > lp) over.push("本剤の使用回数（" + row["本剤の使用回数"] + "）");
    const t = L.mapTotals(p["有効成分"], row["総使用回数"]);
    if (t.ok) t.items.forEach((x) => {
      const li = L.parseTimesLimit(x.value);
      if (li !== null && LOG.countIngredient(recs, c, x.name, f.id) + 1 > li) over.push("成分 " + x.name + "（" + x.value + "）");
    });
    if (over.length && !window.confirm("この散布を記録すると、次の上限を超えます。\n・" + over.join("\n・") + "\n\n登録の範囲を超える使用は農薬取締法違反になります。それでも記録しますか？")) return;
    const unitLabel = { a: "a", m2: "m²", "10a": "×10a" }[areaUnit] || areaUnit;
    const rec = LOG.add({
      date: linked.logDate, field: f.id, fieldName: f.name, crop: c, cropName: row["作物名"], no: p["登録番号"], name: p["農薬の名称"],
      ingredients: p["有効成分"].map((i) => i["有効成分"]),
      totalIngredients: p["有効成分"].filter((i) => L.normExact(i["総使用回数における有効成分"]) !== "").map((i) => i["総使用回数における有効成分"]),
      racCodes: linked.racCodes, pest: row["適用病害虫雑草名"], dilution: dil, rate: rate, area: area, areaUnit: unitLabel,
      water: Math.round(r.water * 10) / 10, drug: C.fmtAmount(r.drug), unit: on.dataset.u, period: row["使用時期"], timesText: row["本剤の使用回数"],
    });
    linked.logMsg = rec ? "記録しました（" + rec.date + "・" + f.name + "・" + rec.name + "）。" : "記録できませんでした（ブラウザの保存領域を使えません）。";
    renderLink();
  }

  // ---- 画面の部品に処理をつなぐ ----
  $("regQuery").addEventListener("input", onQuery);
  $("regQuery").addEventListener("focus", () => { loadSearch().catch(() => {}); }, { once: true }); // 入力を始める前に読み込みを始めておく
  $("regListBtn").onclick = showCropList;
  // お気に入り
  $("regCropNames").addEventListener("click", (e) => {
    if (e.target.closest("#favCropBtn")) { toggleFavCrop(); return; }
    const r = e.target.closest("button[data-restore]");
    if (r) {
      addPresetFav(r.dataset.restore);
      setPreset(meta["品目"].findIndex((c) => c["品目"] === r.dataset.restore));
      afterCropChange();
    }
  });
  $("regDetail").addEventListener("click", (e) => {
    if (e.target.closest("#backToList")) {
      // 開く前に見ていた位置（剤の行）へ戻る。分からなければ一覧の先頭へ
      if (lastListScroll !== null) window.scrollTo({ top: lastListScroll, behavior: "smooth" });
      else $("regResultsCard").scrollIntoView({ behavior: "smooth" });
      return;
    }
    const b = e.target.closest("#favProdBtn");
    if (b) {
      toggleFavProduct(b.dataset.no, b.dataset.name);
      const on = isFavProduct(b.dataset.no);
      b.classList.toggle("on", on);
      b.textContent = on ? "★ お気に入りの農薬（タップで外す）" : "☆ お気に入りの農薬に追加";
      return;
    }
    const rm = e.target.closest("#favProdRemove");
    if (rm) { toggleFavProduct(rm.dataset.no, ""); clearDetail(); }
  });
  $("favProd").addEventListener("change", (e) => {
    selectedPest = null;
    const no = e.target.value;
    e.target.value = "";
    if (no) openProduct(no);
  });
  $("cropQuery").addEventListener("input", onCropQuery);
  $("pestQuery").addEventListener("input", onPestQuery);
  $("harvestDate").addEventListener("change", (e) => {
    setHarvest(crop, e.target.value);
    // 開いている剤の詳細と照合欄を新しい収穫予定日で描き直す
    const open = $("regDetail").querySelector("#favProdBtn");
    if (open) openProduct(open.dataset.no);
    if (linked) renderLink();
  });
  $("pestResults").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-pest]");
    if (!b) return;
    if (crop.kind === "none") showPestCrops(b.dataset.pest);
    else showPestProducts(b.dataset.pest);
  });
  // 品目なしの病害虫検索で作物名を選んだ：その作物名（フリーワードと同じ扱い）に切り替えて剤の一覧を出す
  $("regResults").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-pestcrop]");
    if (!b) return;
    const pest = selectedPest;
    setFree(b.dataset.name, b.dataset.pestcrop, null).catch(() => {});
    $("cropQuery").value = "";
    $("cropResults").innerHTML = "";
    showPestProducts(pest);
  });
  $("regQuery").addEventListener("input", () => { selectedPest = null; });
  $("cropResults").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-crop]");
    if (!b) return;
    setFree(b.dataset.name, b.dataset.crop, null).catch(() => {});
    afterCropChange();
  });
  $("regResults").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-no]");
    if (b) openProduct(b.dataset.no);
  });
  $("dil").addEventListener("input", () => { if (linked) renderLink(); });
  $("rate").addEventListener("input", () => { if (linked) renderLink(); });
  $("fieldSel").addEventListener("change", () => { if (linked) renderLink(); }); // 圃場を変えたら、その圃場の記録で数え直す

  init();
})();
