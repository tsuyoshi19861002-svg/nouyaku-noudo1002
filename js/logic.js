/*
 * 登録剤検索の「計算・判定」部分。画面の操作とは切り離して、単体テストできるようにしている。
 * ブラウザでは window.NoyakuLogic、Node.js（テスト）では require() で使う。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NoyakuLogic = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** 比較用の正規化：全角・半角の違いだけを吸収する（作物名・成分名の照合に使う。完全一致用） */
  function normExact(s) {
    return String(s == null ? "" : s).normalize("NFKC").trim();
  }

  /** 検索用の正規化：全角半角・ひらがなカタカナ・大文字小文字・空白の違いを吸収する（農薬名の検索だけに使う） */
  function normSearch(s) {
    return normExact(s)
      .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)) // ひらがな→カタカナ
      .toLowerCase()
      .replace(/\s+/g, "");
  }

  /**
   * 「希釈倍数使用量」の表記から倍率の範囲を読み取る。
   * 読み取るのは「1000倍」「1000～2000倍」の形だけ。それ以外（g/株、原液、条件付きの表記など）は null を返し、
   * 画面では範囲判定をせずに「ラベルで確認」と表示する（読み違えるより判定しない方が安全なため）。
   */
  function parseDilution(text) {
    const t = normExact(text).replace(/,/g, "").replace(/[〜~]/g, "~");
    const m = t.match(/^(\d+(?:\.\d+)?)倍$/) || t.match(/^(\d+(?:\.\d+)?)~(\d+(?:\.\d+)?)倍$/);
    if (!m) return null;
    const a = parseFloat(m[1]);
    const b = m[2] !== undefined ? parseFloat(m[2]) : a;
    if (!(a > 0) || !(b > 0)) return null;
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }

  /** 入力した倍率が登録の範囲内か。"in" / "out" / "unknown"（範囲が読めない・入力が無い） */
  function checkDilution(value, range) {
    if (!range || typeof value !== "number" || !isFinite(value) || value <= 0) return "unknown";
    return value >= range.min && value <= range.max ? "in" : "out";
  }

  /**
   * 「使用液量」（散布液量）の表記から、10a当たりのリットル数の範囲を読み取る。
   * 読み取るのは「100～300㍑/10a」「100㍑/10a」の形だけ（画面の入力欄が L/10a のため）。
   * 「100～300mL/m2」「25mL/株」などの別の単位は換算せず null を返す（画面では判定せずラベルで確認と表示）。
   */
  function parseRate(text) {
    const t = normExact(text).replace(/,/g, "").replace(/[〜~]/g, "~"); // NFKCで「㍑」は「リットル」になる
    const m = t.match(/^(\d+(?:\.\d+)?)(?:~(\d+(?:\.\d+)?))?(?:リットル|L|l)\/10a$/);
    if (!m) return null;
    const a = parseFloat(m[1]);
    const b = m[2] !== undefined ? parseFloat(m[2]) : a;
    if (!(a > 0) || !(b > 0)) return null;
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }

  /** 入力した散布液量（L/10a）が登録の範囲内か。"in" / "out" / "unknown" */
  function checkRate(value, range) {
    return checkDilution(value, range); // 判定の仕方（範囲の両端を含む）は倍率と同じ
  }

  /** データの古さ（日数）。取得日時（ISO形式）と現在時刻から計算する */
  function daysOld(fetchedIso, now) {
    const t = Date.parse(fetchedIso);
    if (isNaN(t)) return Infinity; // 読めない日付は「古い」とみなす（安全側）
    return Math.floor(((now ? now.getTime() : Date.now()) - t) / 86400000);
  }
  const STALE_DAYS = 14;
  function isStale(fetchedIso, now) {
    return daysOld(fetchedIso, now) >= STALE_DAYS;
  }

  /**
   * 作物名の完全一致（全角・半角の違いのみ同一視）。
   * 「ﾒﾛﾝを除く」のような表記を拾わないよう、部分一致は使わない。
   */
  function cropMatches(cropName, targets) {
    const k = normExact(cropName);
    return targets.some((t) => normExact(t) === k);
  }

  /**
   * 検索用一覧（search.json の「剤」配列）から、検索語に合う剤を探す。
   * 対象：農薬の名称・種類名・有効成分名・登録番号。名称の先頭一致を上に並べる。
   */
  function searchProducts(rows, query, limit) {
    const q = normSearch(query);
    if (!q) return { hits: [], total: 0 };
    const scored = [];
    for (const r of rows) {
      const name = normSearch(r[1]);
      let score = -1;
      if (r[0] === q) score = 0;                       // 登録番号の完全一致
      else if (name.startsWith(q)) score = 1;          // 名称の先頭一致
      else if (name.includes(q)) score = 2;            // 名称の一部
      else if (normSearch(r[2]).includes(q)) score = 3; // 種類名
      else if (r[4].some((i) => normSearch(i).includes(q))) score = 4; // 有効成分名
      if (score >= 0) scored.push([score, r]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1][1].localeCompare(b[1][1], "ja"));
    return { hits: scored.slice(0, limit || 50).map((x) => x[1]), total: scored.length };
  }

  /**
   * 適用表の「有効成分①〜⑤を含む農薬の総使用回数」を成分名に対応づける。
   * 基本部で「総使用回数における有効成分」が書かれている成分を、並び順に①②…と対応させる。
   * 数が合わないときは対応づけをせず、ok:false を返す（画面では①②…のまま表示して要確認とする）。
   */
  function mapTotals(ingredients, totals) {
    const counted = ingredients.filter((i) => normExact(i["総使用回数における有効成分"]) !== "");
    const values = totals.map((v) => normExact(v) === "" ? null : v);
    const filled = values.filter((v) => v !== null).length;
    if (filled === 0) {
      // すべて空欄。数える成分が基本部にあるのに空欄なら、データの欠けの可能性があるので要確認（missing）。
      // 数える成分が無いとき（展着剤など）も「回数制限なし」とは決めつけず、記載なし（none）として扱う。
      return counted.length ? { ok: false, items: [], missing: true } : { ok: true, items: [], none: true };
    }
    if (filled !== counted.length || values.slice(0, filled).some((v) => v === null)) {
      return { ok: false, items: values.map((v, i) => ({ name: "有効成分" + "①②③④⑤"[i], value: v })).filter((x) => x.value !== null) };
    }
    return { ok: true, items: counted.map((ing, i) => ({ name: ing["総使用回数における有効成分"], value: values[i] })) };
  }

  /** RACコード表（rac.json の「成分」）から1成分の表示内容を作る */
  function racFor(racTable, ingredientName) {
    const e = racTable ? racTable[normExact(ingredientName)] : null;
    if (!e) return { status: "要確認", label: "要確認", detail: "RACコード検索表に掲載なし" };
    if (e["状態"] === "対象外") return { status: "対象外", label: "対象外", detail: e["説明"] };
    if (e["状態"] === "要確認") return { status: "要確認", label: "要確認", detail: e["理由"] || "" };
    const parts = (e["コード"] || []).filter((p) => p["コード"]);
    const label = parts.map((p) => (p["区分"] ? p["区分"] + " " : "") + p["コード"]).join(" / ");
    if (e["状態"] === "区分要確認") return { status: "区分要確認", label: label, detail: "FRAC/IRAC/HRACの区分は要確認（表記：" + e["表記"] + "）" };
    return { status: "ok", label: label, detail: "表記：" + e["表記"] };
  }

  /**
   * フリーワードで作物名の候補を探す（候補を出すための部分一致。選んだ後の照合は完全一致）。
   * 「野菜類(…ﾒﾛﾝ…を除く)」のように、検索語が「を除く」の括弧の中にしか出てこない表記は、
   * その作物を対象から外している登録の可能性が高いので、blocked:true（選べない）にする。
   * list は crops.json の「作物名」配列（[作物名, ID, 剤数]）。
   * 入力した言葉の一部になっている作物名（例：「水稲」に対する「稲」、「ミニトマト」に対する「ﾄﾏﾄ」）も
   * broader:true として候補に出す（登録が広い名前で書かれていることがあるため）。
   */
  function findCropNames(list, query, limit) {
    const q = normSearch(query);
    if (!q) return { hits: [], total: 0 };
    const scored = [];
    for (const c of list) {
      const n = normSearch(c[0]);
      const pos = n.indexOf(q);
      if (pos < 0) {
        // 入力の一部になっている、より広い作物名（括弧や区切りを含まない単純な名前だけ）
        if (n && n !== q && q.indexOf(n) >= 0 && !/[(),、､]/.test(n)) {
          scored.push([0.5, { name: c[0], id: c[1], count: c[2], blocked: false, broader: true }]); // 完全一致の次に出す
        }
        continue;
      }
      const before = n.slice(0, pos);
      const inParen = (before.split("(").length - 1) > (before.split(")").length - 1);
      const blocked = inParen && n.indexOf(normSearch("を除く")) >= 0; // 検索用の正規化でひらがなはカタカナになるので同じ変換をかける
      const score = n === q ? 0 : pos === 0 ? 1 : inParen ? 3 : 2;
      scored.push([blocked ? 9 : score, { name: c[0], id: c[1], count: c[2], blocked: blocked }]);
    }
    scored.sort((a, b) => a[0] - b[0] || b[1].count - a[1].count);
    return { hits: scored.slice(0, limit || 30).map((x) => x[1]), total: scored.length };
  }

  /** 剤の適用表（r/<登録番号>.json：列名＋配列の行）から、作物名が完全一致する行だけを取り出す */
  function rowsForCrop(table, targets) {
    const cols = table["列"];
    return table["行"]
      .map((r) => { const o = {}; cols.forEach((k, i) => { o[k] = r[i]; }); return o; })
      .filter((o) => cropMatches(o["作物名"], targets));
  }

  /**
   * 作物名に括弧の条件（施設栽培・露地栽培など）が付いているとき、注意文を返す。条件が無ければ null。
   * 例：「なす科果菜類(施設栽培)」→ 施設栽培に限る登録なので、露地では使えない。
   */
  function cropCondition(cropName) {
    const n = normExact(cropName);
    const i = n.indexOf("(");
    if (i < 0) return null;
    const cond = n.slice(i);
    if (cond.indexOf("施設栽培") >= 0 && cond.indexOf("露地") < 0) {
      return "この登録は「施設栽培」に限られます。露地栽培では使えません。";
    }
    if (cond.indexOf("露地栽培") >= 0 && cond.indexOf("施設") < 0) {
      return "この登録は「露地栽培」に限られます。施設栽培では使えません。";
    }
    return "作物名に条件「" + cond + "」が付いた登録です。条件に合う場合だけ使えます。";
  }

  /**
   * 「登録なし」の剤について、「○○を除く」付きの作物群での登録を探す（照合はしない。注意を出すためだけ）。
   * 例：品目メロン（作物名 ﾒﾛﾝ・野菜類 など）で、登録作物名に「野菜類(ﾄﾏﾄ､ﾐﾆﾄﾏﾄを除く)」がある
   *     → 括弧の前「野菜類」が品目の作物名にあり、除外の中に「ﾒﾛﾝ」が無いので、注意の対象にする。
   * 除外の中に品目の作物名（primary）が書かれていれば、その作物は除かれているので対象にしない。
   * 使えるかどうかの判断はしない（画面ではラベルでの確認を求める）。
   */
  function exclusionGroupHints(registeredNames, cropNames, primary) {
    const bases = cropNames.map(normExact);
    const own = normExact(primary);
    return registeredNames.filter((name) => {
      const n = normExact(name);
      const i = n.indexOf("(");
      if (i < 0 || n.indexOf("を除く") < 0) return false;
      if (bases.indexOf(n.slice(0, i)) < 0) return false;
      return own === "" || n.slice(i).indexOf(own) < 0;
    });
  }

  /**
   * 病害虫名の候補を探す（候補を出すための部分一致。ひらがな・カタカナ・全角半角の違いは吸収）。
   * index は pest/*.json の「病害虫」（病害虫名 → [[登録番号, 作物名, 希釈倍数, 使用時期], ...]）。
   * 返す count は、その病害虫名で登録のある剤の数（重複なし）。病害虫名が空の行は候補にしない。
   */
  function findPests(index, query, limit) {
    const q = normSearch(query);
    if (!q) return { hits: [], total: 0 };
    const scored = [];
    for (const name of Object.keys(index)) {
      if (!name) continue;
      const n = normSearch(name);
      const pos = n.indexOf(q);
      if (pos < 0) continue;
      const count = new Set(index[name].map((r) => r[0])).size;
      scored.push([n === q ? 0 : pos === 0 ? 1 : 2, { name: name, count: count }]);
    }
    scored.sort((a, b) => a[0] - b[0] || b[1].count - a[1].count);
    return { hits: scored.slice(0, limit || 30).map((x) => x[1]), total: scored.length };
  }

  /**
   * 使用時期の表記から「収穫の何日前まで」を読み取る。「収穫前日まで」は1日、「収穫7日前まで」は7日。
   * 「収穫当日まで」は0日。書かれていない・読めない・複数の値があるときは null（日付は計算しない）。
   */
  function parseHarvestDays(text) {
    const t = normExact(text);
    const found = new Set();
    let m;
    const re = /収穫(\d+)日前まで|収穫前日まで|収穫当日まで/g;
    while ((m = re.exec(t))) found.add(m[1] !== undefined ? parseInt(m[1], 10) : m[0] === "収穫前日まで" ? 1 : 0);
    return found.size === 1 ? [...found][0] : null;
  }

  /** "YYYY-MM-DD" を日付の通し番号（日数）に。時差の影響を受けないよう UTC で数える */
  function dayNumber(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : null;
  }
  function isoFromDay(n) { return new Date(n * 86400000).toISOString().slice(0, 10); }

  /**
   * 収穫予定日と「収穫N日前まで」から最終散布日を出す。
   * 例：収穫予定日 12/10・収穫7日前まで → 12/3。today との差（あと何日）と、過ぎているかも返す。
   */
  function lastSprayDate(harvestIso, days, todayIso) {
    const h = dayNumber(harvestIso);
    if (h === null || days === null || days === undefined) return null;
    const last = h - days;
    const t = dayNumber(todayIso);
    return { date: isoFromDay(last), daysLeft: t === null ? null : last - t, passed: t !== null && t > last };
  }

  /** 使用回数の表記「4回以内」「1回」から上限の回数を読む。それ以外（条件付き・「-」など）は null */
  function parseTimesLimit(text) {
    const m = /^(\d+)回(?:以内)?$/.exec(normExact(text));
    return m ? parseInt(m[1], 10) : null;
  }

  /** 作物名の括弧より前（例 "ﾄﾏﾄ(施設栽培)" → "トマト"）。比較用に正規化する */
  function cropBase(name) {
    const n = normExact(name);
    const i = n.indexOf("(");
    return (i < 0 ? n : n.slice(0, i)).trim();
  }

  /**
   * 名前の一部が重なるが「別の作物」として登録されている作物名を探す（取り違えの注意用）。
   * 例：ﾄﾏﾄ → ﾐﾆﾄﾏﾄ、ﾐﾆﾄﾏﾄ → ﾄﾏﾄ、ﾒﾛﾝ → 漬物用ﾒﾛﾝ。
   * 同じ作物の条件付きの表記（ﾄﾏﾄ(施設栽培) など）、作物群（「〇〇類」「〇〇科〜」。その作物を含む群なので別の作物ではない）、
   * 「を除く」付き、複数の作物を並べた表記、exclude（品目にすでに入っている表記）は対象にしない。
   * list は crops.json の「作物名」配列、name は選んだ作物名。返すのは [{name, count}]（括弧の前の名前ごと・剤数の合計）。
   */
  function relatedCrops(list, name, exclude) {
    const base = cropBase(name);
    if (!base) return [];
    const skip = new Set((exclude || []).map(cropBase));
    const out = {};
    for (const c of list) {
      const n = normExact(c[0]);
      if (/を除く|[､、,]/.test(n)) continue;
      const b = cropBase(c[0]);
      if (!b || b === base || skip.has(b) || /類$|科/.test(b)) continue;
      if (b.indexOf(base) < 0 && base.indexOf(b) < 0) continue;
      if (b.length < 2 || base.length < 2) continue; // 1文字の名前（稲・茶など）は広すぎるので対象にしない
      if (!out[b]) out[b] = { name: c[0], count: 0 };
      if (n === b) out[b].name = c[0];               // 括弧なしの表記を代表に
      out[b].count += c[2];
    }
    return Object.values(out).sort((a, b) => b.count - a.count);
  }

  return { cropBase, relatedCrops, parseHarvestDays, lastSprayDate, dayNumber, parseTimesLimit, findPests, parseRate, checkRate, exclusionGroupHints, cropCondition, normExact, normSearch, parseDilution, checkDilution, daysOld, isStale, STALE_DAYS, cropMatches, searchProducts, mapTotals, racFor, findCropNames, rowsForCrop };
});
