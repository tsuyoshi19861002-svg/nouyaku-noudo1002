// 散布記録の数え方の単体テスト（node --test tests/*.test.js で実行）
const test = require("node:test");
const assert = require("node:assert/strict");
const LOG = require("../js/spraylog.js");

const recs = [
  { date: "2026-11-01", added: 1, crop: "メロン", no: "20574", name: "ｱﾐｽﾀｰ20ﾌﾛｱﾌﾞﾙ", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] },
  { date: "2026-11-10", added: 2, crop: "メロン", no: "21117", name: "ﾊﾟﾝﾁｮTF顆粒水和剤", totalIngredients: ["ｼﾌﾙﾌｪﾅﾐﾄﾞ", "ﾄﾘﾌﾙﾐｿﾞｰﾙ"], racCodes: ["FRAC U6", "FRAC 3"] },
  { date: "2026-11-05", added: 3, crop: "メロン", no: "20574", name: "ｱﾐｽﾀｰ20ﾌﾛｱﾌﾞﾙ", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] },
  { date: "2026-11-12", added: 4, crop: "いちご", no: "20574", name: "ｱﾐｽﾀｰ20ﾌﾛｱﾌﾞﾙ", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] },
];

test("本剤の回数は品目ごとに数える", () => {
  assert.equal(LOG.countProduct(recs, "メロン", "20574"), 2);
  assert.equal(LOG.countProduct(recs, "いちご", "20574"), 1);
  assert.equal(LOG.countProduct(recs, "メロン", "99999"), 0);
});

test("成分ごとの回数は、その成分を含む別の剤も合算する（全角・半角は同一視）", () => {
  const more = recs.concat([{ date: "2026-11-15", added: 5, crop: "メロン", no: "11111", name: "別の剤", totalIngredients: ["アゾキシストロビン"] }]);
  assert.equal(LOG.countIngredient(more, "メロン", "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"), 3);
  assert.equal(LOG.countIngredient(more, "メロン", "ﾄﾘﾌﾙﾐｿﾞｰﾙ"), 1);
});

test("前回の記録は日付で決める（入れた順ではない）", () => {
  assert.equal(LOG.lastRecord(recs, "メロン").name, "ﾊﾟﾝﾁｮTF顆粒水和剤"); // 11/10 が一番新しい
  assert.equal(LOG.lastRecord(recs, "なす"), null);
});

test("前回と同じRACコードを見つける", () => {
  const last = LOG.lastRecord(recs, "メロン");
  assert.deepEqual(LOG.sharedRac(last, ["FRAC 3"]), ["FRAC 3"]);
  assert.deepEqual(LOG.sharedRac(last, ["FRAC 11"]), []);
  assert.deepEqual(LOG.sharedRac(null, ["FRAC 11"]), []);
});

test("CSV：BOM付き・日付順・カンマや改行を含む値は囲む", () => {
  const csv = LOG.toCSV([
    { date: "2026-11-10", added: 2, crop: "メロン", name: "B", pest: "うどんこ病,べと病" },
    { date: "2026-11-01", added: 1, crop: "メロン", name: "A", ingredients: ["X", "Y"] },
  ]);
  assert.ok(csv.startsWith("﻿散布日,圃場,品目,"));
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith("2026-11-01,,メロン,,A,,X / Y")); // 圃場なしの記録は圃場の列が空
  assert.ok(lines[2].includes('"うどんこ病,べと病"'));
});

test("圃場ごとに数える（同じ品目でも別の圃場は数えない）", () => {
  const r = [
    { date: "2026-11-01", added: 1, crop: "メロン", field: "A", no: "20574", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] },
    { date: "2026-11-02", added: 2, crop: "メロン", field: "B", no: "20574", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] },
    { date: "2026-11-03", added: 3, crop: "メロン", field: "A", no: "21117", totalIngredients: ["ﾄﾘﾌﾙﾐｿﾞｰﾙ"], racCodes: ["FRAC 3"] },
    { date: "2026-11-04", added: 4, crop: "メロン", no: "20574", totalIngredients: ["ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ"], racCodes: ["FRAC 11"] }, // 圃場なし
  ];
  assert.equal(LOG.countProduct(r, "メロン", "20574", "A"), 1);
  assert.equal(LOG.countProduct(r, "メロン", "20574", "B"), 1);
  assert.equal(LOG.countProduct(r, "メロン", "20574", ""), 1);           // 圃場なしの記録だけ
  assert.equal(LOG.countProduct(r, "メロン", "20574"), 3);               // 圃場を区別しないとき
  assert.equal(LOG.countIngredient(r, "メロン", "ｱｿﾞｷｼｽﾄﾛﾋﾞﾝ", "A"), 1);
  assert.equal(LOG.lastRecord(r, "メロン", "A").no, "21117");             // 圃場Aの前回
  assert.equal(LOG.lastRecord(r, "メロン", "B").no, "20574");
});

test("CSVに圃場の列がある", () => {
  const csv = LOG.toCSV([{ date: "2026-11-01", added: 1, fieldName: "1号ハウス", crop: "メロン", name: "A" }]);
  assert.ok(csv.startsWith("﻿散布日,圃場,品目,"));
  assert.ok(csv.includes("2026-11-01,1号ハウス,メロン"));
});
