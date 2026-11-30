// 登録剤検索の判定ロジックの単体テスト（node --test tests/ で実行）
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../js/logic.js");

// ---- 範囲判定 ----
test("倍率の読み取り：「○倍」「○～○倍」だけを読む", () => {
  assert.deepEqual(L.parseDilution("1000倍"), { min: 1000, max: 1000 });
  assert.deepEqual(L.parseDilution("1000～2000倍"), { min: 1000, max: 2000 }); // 全角の波線
  assert.deepEqual(L.parseDilution("1000〜2000倍"), { min: 1000, max: 2000 }); // 別の波線
  assert.deepEqual(L.parseDilution("1,000～2,000倍"), { min: 1000, max: 2000 });
  assert.deepEqual(L.parseDilution("１０００倍"), { min: 1000, max: 1000 });     // 全角数字
  assert.deepEqual(L.parseDilution("2000～1000倍"), { min: 1000, max: 2000 });  // 逆順でも範囲は同じ
});

test("倍率の読み取り：倍率でない書き方は判定しない（null）", () => {
  for (const t of ["原液", "2g/株", "4～6kg/10a", "<床土･堆肥>1穴当り3～5mL", "1000倍(ただし…)", "", null, "0倍", "倍"]) {
    assert.equal(L.parseDilution(t), null, String(t));
  }
});

test("範囲判定：範囲内・範囲外・境界", () => {
  const r = L.parseDilution("1000～2000倍");
  assert.equal(L.checkDilution(1000, r), "in");   // 下限ちょうど
  assert.equal(L.checkDilution(1500, r), "in");
  assert.equal(L.checkDilution(2000, r), "in");   // 上限ちょうど
  assert.equal(L.checkDilution(999, r), "out");   // 濃すぎる
  assert.equal(L.checkDilution(2001, r), "out");  // 薄すぎる
  assert.equal(L.checkDilution(500, L.parseDilution("1000倍")), "out");
  assert.equal(L.checkDilution(1000, L.parseDilution("1000倍")), "in");
});

test("範囲判定：入力が無い・範囲が読めないときは unknown（範囲内とは言わない）", () => {
  const r = L.parseDilution("1000倍");
  assert.equal(L.checkDilution(NaN, r), "unknown");
  assert.equal(L.checkDilution(0, r), "unknown");
  assert.equal(L.checkDilution(1000, null), "unknown");
});

// ---- 作物名の完全一致 ----
const MELON = ["ﾒﾛﾝ", "うり科野菜類", "野菜類"];
test("作物名：完全一致だけを採る", () => {
  assert.ok(L.cropMatches("ﾒﾛﾝ", MELON));
  assert.ok(L.cropMatches("野菜類", MELON));
  assert.ok(L.cropMatches("うり科野菜類", MELON));
});

test("作物名：全角・半角の違いだけは同じとみなす", () => {
  assert.ok(L.cropMatches("メロン", MELON));
  assert.ok(L.cropMatches("ﾒﾛﾝ", ["メロン"]));
  assert.ok(L.cropMatches(" ﾒﾛﾝ ", MELON)); // 前後の空白
});

test("作物名：部分一致・「を除く」・条件付きの表記は採らない", () => {
  for (const n of [
    "うり科野菜(すいか､きゅうり､ﾒﾛﾝ､にがうり､うり類(漬物用)を除く)",
    "野菜類(きゅうり､なす､すいか､ﾒﾛﾝ､いちご､ばれいしょを除く)",
    "ﾒﾛﾝ(施設栽培)", "漬物用ﾒﾛﾝ", "野菜類(施設栽培)", "うり科野菜", "めろん", "",
  ]) {
    assert.equal(L.cropMatches(n, MELON), false, n);
  }
});

test("適用表の絞り込み：完全一致する行だけが残る", () => {
  const table = { "列": ["作物名", "希釈倍数使用量"], "行": [
    ["ﾒﾛﾝ", "2000倍"], ["きゅうり", "2000倍"], ["野菜類(ﾒﾛﾝを除く)", "1000倍"], ["野菜類", "1000倍"], ["ﾒﾛﾝ(施設栽培)", "3000倍"],
  ] };
  const rows = L.rowsForCrop(table, MELON);
  assert.deepEqual(rows.map((r) => r["作物名"]), ["ﾒﾛﾝ", "野菜類"]);
  assert.equal(rows[0]["希釈倍数使用量"], "2000倍");
});

// ---- 作物名のフリーワード検索 ----
const CROPS = [
  ["ﾒﾛﾝ", "a", 403], ["ﾒﾛﾝ(施設栽培)", "b", 2], ["漬物用ﾒﾛﾝ", "c", 30],
  ["うり科野菜(すいか､きゅうり､ﾒﾛﾝ､にがうり､うり類(漬物用)を除く)", "d", 20],
  ["ﾄﾏﾄ", "e", 585], ["ﾐﾆﾄﾏﾄ", "f", 386],
];
test("作物の候補：ひらがなでも探せ、完全一致を先頭に出す", () => {
  const r = L.findCropNames(CROPS, "めろん");
  assert.equal(r.hits[0].name, "ﾒﾛﾝ");
  assert.equal(r.total, 4);
});

test("作物の候補：「を除く」の括弧の中だけに出る表記は選べない", () => {
  const r = L.findCropNames(CROPS, "メロン");
  const ex = r.hits.find((h) => h.name.startsWith("うり科野菜"));
  assert.equal(ex.blocked, true);
  assert.equal(r.hits[r.hits.length - 1], ex); // 一番下に並ぶ
  assert.equal(r.hits.find((h) => h.name === "ﾒﾛﾝ(施設栽培)").blocked, false);
  assert.equal(r.hits.find((h) => h.name === "漬物用ﾒﾛﾝ").blocked, false);
});

// ---- 農薬名の検索 ----
const ROWS = [
  ["20574", "ｱﾐｽﾀｰ20ﾌﾛｱﾌﾞﾙ", "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ水和剤", "殺菌剤", ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], []],
  ["21813", "協友ｱﾐｽﾀｰｴｲﾄ", "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ水和剤", "殺菌剤", ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], []],
  ["16823", "ﾀﾞｺﾆｰﾙ1000", "TPN水和剤", "殺菌剤", ["TPN"], []],
];
test("農薬名の検索：ひらがな・全角・名称の一部・種類名・成分名・登録番号", () => {
  assert.equal(L.searchProducts(ROWS, "あみすたー").total, 2);
  assert.equal(L.searchProducts(ROWS, "アミスター").hits[0][0], "20574"); // 先頭一致が上
  assert.equal(L.searchProducts(ROWS, "tpn").hits[0][0], "16823");
  assert.equal(L.searchProducts(ROWS, "アゾキシ").total, 2);
  assert.equal(L.searchProducts(ROWS, "16823").hits[0][0], "16823");
  assert.equal(L.searchProducts(ROWS, "  ").total, 0);
});

// ---- 総使用回数の対応づけ ----
test("総使用回数：基本部の順に①②…を対応づける", () => {
  const ings = [{ "有効成分": "A", "総使用回数における有効成分": "A" }, { "有効成分": "B", "総使用回数における有効成分": "B" }];
  const t = L.mapTotals(ings, ["3回以内", "2回以内", "", "", ""]);
  assert.equal(t.ok, true);
  assert.deepEqual(t.items, [{ name: "A", value: "3回以内" }, { name: "B", value: "2回以内" }]);
});

test("総使用回数：数が合わなければ対応づけない（ok:false）", () => {
  const ings = [{ "有効成分": "A", "総使用回数における有効成分": "A" }];
  assert.equal(L.mapTotals(ings, ["3回以内", "2回以内", "", "", ""]).ok, false);
  assert.equal(L.mapTotals(ings, ["", "2回以内", "", "", ""]).ok, false); // 飛び飛び
  // 数える成分があるのに全部空欄 → 要確認（missing）
  assert.deepEqual(L.mapTotals(ings, ["", "", "", "", ""]), { ok: false, items: [], missing: true });
  // 数える成分が無い（展着剤など）で全部空欄 → 記載なし（none）。「制限なし」とはしない
  const spreader = [{ "有効成分": "X", "総使用回数における有効成分": "" }];
  assert.deepEqual(L.mapTotals(spreader, ["", "", "", "", ""]), { ok: true, items: [], none: true });
});

// ---- データの古さ ----
test("取得日：14日以上で古いと判定、読めない日付も古い扱い", () => {
  const now = new Date("2026-12-15T06:00:00+09:00");
  assert.equal(L.isStale("2026-12-02T06:00:00+09:00", now), false); // 13日
  assert.equal(L.isStale("2026-12-01T06:00:00+09:00", now), true);  // 14日
  assert.equal(L.isStale("壊れた日付", now), true);
});

// ---- RACコード・作物名の条件 ----
test("RACコード：区分あり・区分要確認・対象外・掲載なし", () => {
  const rac = {
    "アゾキシストロビン": { "状態": "区分あり", "表記": "11", "コード": [{ "コード": "11", "区分": "FRAC" }] },
    "硫黄": { "状態": "区分あり", "表記": "UN(I*), M2(F*)", "コード": [{ "コード": "UN", "区分": "IRAC" }, { "コード": "M2", "区分": "FRAC" }] },
    "シアントラニリプロール": { "状態": "区分要確認", "表記": "28", "コード": [{ "コード": "28", "区分": null }] },
    "ジベレリン": { "状態": "対象外", "表記": "「-(植)」", "説明": "RACコード対象外（植物成長調整剤）" },
  };
  assert.equal(L.racFor(rac, "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ").label, "FRAC 11"); // 半角でも引ける
  assert.equal(L.racFor(rac, "硫黄").label, "IRAC UN / FRAC M2");    // 複数コード
  assert.equal(L.racFor(rac, "ｼｱﾝﾄﾗﾆﾘﾌﾟﾛｰﾙ").status, "区分要確認");
  assert.equal(L.racFor(rac, "ｼﾞﾍﾞﾚﾘﾝ").status, "対象外");
  assert.equal(L.racFor(rac, "未知の成分").status, "要確認");
  assert.equal(L.racFor(null, "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ").status, "要確認"); // 表が読めないとき
});

test("作物名の条件：施設栽培・露地栽培・その他の括弧に注意文を出す", () => {
  assert.match(L.cropCondition("なす科果菜類(施設栽培)"), /施設栽培.*露地栽培では使えません/);
  assert.match(L.cropCondition("ﾒﾛﾝ(露地栽培(ﾄﾝﾈﾙ･ﾏﾙﾁ栽培))"), /露地栽培.*施設栽培では使えません/);
  assert.match(L.cropCondition("あぶらな科野菜(花蕾及び茎)"), /条件/);
  assert.equal(L.cropCondition("ﾒﾛﾝ"), null);
});

test("「を除く」付き作物群の注意：品目が除かれていない作物群だけを挙げる", () => {
  const reg = [
    "麦類", "野菜類(ﾄﾏﾄ､ﾐﾆﾄﾏﾄを除く)", "野菜類(きゅうり､なす､すいか､ﾒﾛﾝ､いちごを除く)",
    "うり科野菜(すいか､きゅうり､ﾒﾛﾝを除く)", "果樹類(ﾌﾞﾙｰﾍﾞﾘｰを除く)", "野菜類",
  ];
  assert.deepEqual(L.exclusionGroupHints(reg, MELON, "ﾒﾛﾝ"), ["野菜類(ﾄﾏﾄ､ﾐﾆﾄﾏﾄを除く)"]);
  // 全角で設定していても、除外の中の半角「ﾒﾛﾝ」を見つける
  assert.deepEqual(L.exclusionGroupHints(reg, ["メロン", "野菜類"], "メロン"), ["野菜類(ﾄﾏﾄ､ﾐﾆﾄﾏﾄを除く)"]);
  // 品目の作物名に無い作物群（果樹類など）は挙げない
  assert.deepEqual(L.exclusionGroupHints(["果樹類(ﾌﾞﾙｰﾍﾞﾘｰを除く)"], MELON, "ﾒﾛﾝ"), []);
});

// ---- 散布液量の範囲判定 ----
test("使用液量の読み取り：L/10a の形だけを読む", () => {
  assert.deepEqual(L.parseRate("100～300㍑/10a"), { min: 100, max: 300 });   // 「㍑」の1文字
  assert.deepEqual(L.parseRate("150~500リットル/10a"), { min: 150, max: 500 });
  assert.deepEqual(L.parseRate("100㍑/10a"), { min: 100, max: 100 });
  for (const t of ["100～300mL/m2", "100～300mL/㎡", "25mL/株", "2㍑/㎡", "400株当り10～20㍑(1株当り25～50mL)", "-", "", null]) {
    assert.equal(L.parseRate(t), null, String(t));
  }
});

test("散布液量の範囲判定：範囲内・範囲外・未入力", () => {
  const r = L.parseRate("100～300㍑/10a");
  assert.equal(L.checkRate(100, r), "in");
  assert.equal(L.checkRate(300, r), "in");
  assert.equal(L.checkRate(500, r), "out");
  assert.equal(L.checkRate(50, r), "out");
  assert.equal(L.checkRate(NaN, r), "unknown");
  assert.equal(L.checkRate(200, null), "unknown");
});

// ---- 病害虫の候補 ----
test("病害虫の候補：ひらがなでも探せ、完全一致・先頭一致を上に、空の名前は出さない", () => {
  const idx = {
    "うどんこ病": [["1", "ﾒﾛﾝ", "2000倍", "収穫前日まで"], ["2", "ﾒﾛﾝ", "1000倍", "収穫前日まで"], ["1", "野菜類", "2000倍", "収穫前日まで"]],
    "ｱﾌﾞﾗﾑｼ類": [["3", "ﾒﾛﾝ", "2000倍", "収穫前日まで"]],
    "ﾜﾀｱﾌﾞﾗﾑｼ": [["4", "ﾒﾛﾝ", "1000倍", "収穫7日前まで"]],
    "": [["5", "ﾒﾛﾝ", "-", "-"]],
  };
  const r = L.findPests(idx, "うどんこ");
  assert.deepEqual(r.hits, [{ name: "うどんこ病", count: 2 }]); // 同じ剤（登録番号1）は1剤と数える
  const a = L.findPests(idx, "あぶらむし");
  assert.deepEqual(a.hits.map((h) => h.name), ["ｱﾌﾞﾗﾑｼ類", "ﾜﾀｱﾌﾞﾗﾑｼ"]); // 先頭一致が上
  assert.equal(L.findPests(idx, "わたあぶらむし").hits.length, 1);  // 細かい名前では「〇〇類」は出ない（画面で注意を出す）
  assert.equal(L.findPests(idx, "  ").total, 0);
});

test("作物の候補：入力の一部になっている「より広い名前」も出す（水稲→稲、ミニトマト→ﾄﾏﾄ）", () => {
  const list = [["稲", "a", 513], ["移植水稲", "b", 790], ["水稲", "c", 64], ["稲(箱育苗)", "d", 315], ["ﾄﾏﾄ", "e", 585], ["ﾐﾆﾄﾏﾄ", "f", 386], ["陸稲", "g", 13]];
  const r = L.findCropNames(list, "水稲");
  assert.deepEqual(r.hits.map((h) => h.name + (h.broader ? "*" : "")), ["水稲", "稲*", "移植水稲"]);
  const t = L.findCropNames(list, "みにとまと");
  assert.deepEqual(t.hits.map((h) => h.name + (h.broader ? "*" : "")), ["ﾐﾆﾄﾏﾄ", "ﾄﾏﾄ*"]);
  // 括弧付きの名前（稲(箱育苗)）は「より広い名前」にはしない。「稲」で探せば出る
  assert.ok(L.findCropNames(list, "稲").hits.some((h) => h.name === "稲(箱育苗)"));
});

// ---- 最終散布日 ----
test("使用時期の読み取り：収穫N日前まで・前日・当日", () => {
  assert.equal(L.parseHarvestDays("収穫7日前まで"), 7);
  assert.equal(L.parseHarvestDays("収穫前日まで"), 1);
  assert.equal(L.parseHarvestDays("収穫当日まで"), 0);
  assert.equal(L.parseHarvestDays("発生初期 但し､収穫前日まで"), 1);
  assert.equal(L.parseHarvestDays("収穫１４日前まで"), 14);   // 全角数字
  assert.equal(L.parseHarvestDays("定植時"), null);
  assert.equal(L.parseHarvestDays("育苗期後半～定植当日"), null);
  assert.equal(L.parseHarvestDays("収穫7日前まで(露地)、収穫3日前まで(施設)"), null); // 複数の値は計算しない
  assert.equal(L.parseHarvestDays(""), null);
});

test("最終散布日：収穫予定日から逆算し、過ぎていれば passed", () => {
  assert.deepEqual(L.lastSprayDate("2026-12-10", 7, "2026-11-30"), { date: "2026-12-03", daysLeft: 3, passed: false });
  assert.deepEqual(L.lastSprayDate("2026-12-10", 1, "2026-12-09"), { date: "2026-12-09", daysLeft: 0, passed: false }); // 当日はまだ可
  assert.deepEqual(L.lastSprayDate("2026-12-10", 14, "2026-11-30"), { date: "2026-11-26", daysLeft: -4, passed: true });
  assert.deepEqual(L.lastSprayDate("2027-03-01", 3, "2027-02-25"), { date: "2027-02-26", daysLeft: 1, passed: false }); // 月またぎ
  assert.equal(L.lastSprayDate("", 7, "2026-11-30"), null);
  assert.equal(L.lastSprayDate("2026-12-10", null, "2026-11-30"), null);
});

test("使用回数の上限：「○回以内」だけ読む", () => {
  assert.equal(L.parseTimesLimit("4回以内"), 4);
  assert.equal(L.parseTimesLimit("１回以内"), 1);
  assert.equal(L.parseTimesLimit("2回以内(床土1回以内､圃場1回以内)"), null);
  assert.equal(L.parseTimesLimit("-"), null);
  assert.equal(L.parseTimesLimit("2回以内(は種前は1回以内)"), null);
  assert.equal(L.parseTimesLimit("1回"), 1);
});

// ---- 取り違えやすい別の作物 ----
test("別の作物：ﾄﾏﾄとﾐﾆﾄﾏﾄは互いに挙げ、条件付きの表記や除外付きは挙げない", () => {
  const list = [["ﾄﾏﾄ", "a", 585], ["ﾄﾏﾄ(施設栽培)", "b", 2], ["ﾐﾆﾄﾏﾄ", "c", 386], ["ﾐﾆﾄﾏﾄ(露地栽培)", "d", 3],
    ["野菜類(ﾄﾏﾄ､ﾐﾆﾄﾏﾄを除く)", "e", 8], ["ﾒﾛﾝ", "f", 403], ["漬物用ﾒﾛﾝ", "g", 30], ["稲", "h", 513], ["水稲", "i", 64]];
  assert.deepEqual(L.relatedCrops(list, "ﾄﾏﾄ"), [{ name: "ﾐﾆﾄﾏﾄ", count: 389 }]);
  assert.deepEqual(L.relatedCrops(list, "ﾐﾆﾄﾏﾄ(露地栽培)"), [{ name: "ﾄﾏﾄ", count: 587 }]);
  assert.deepEqual(L.relatedCrops(list, "ﾒﾛﾝ"), [{ name: "漬物用ﾒﾛﾝ", count: 30 }]);
  assert.deepEqual(L.relatedCrops(list, "水稲"), []); // 1文字の「稲」は広すぎるので挙げない
  // 作物群（〇〇類・〇〇科〜）はその作物を含む群なので「別の作物」にしない。品目に入っている表記も除く
  const g = [["ﾚﾀｽ", "a", 300], ["ﾚﾀｽ類", "b", 15], ["非結球ﾚﾀｽ", "c", 245], ["なす", "d", 480], ["なす科野菜", "e", 1], ["ﾐﾆﾄﾏﾄ", "f", 386]];
  assert.deepEqual(L.relatedCrops(g, "ﾚﾀｽ").map((r) => r.name), ["非結球ﾚﾀｽ"]);
  assert.deepEqual(L.relatedCrops(g, "なす"), []);
  assert.deepEqual(L.relatedCrops(g, "ﾄﾏﾄ", ["ﾄﾏﾄ", "ﾐﾆﾄﾏﾄ"]), []);
});
