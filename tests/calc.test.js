// 希釈計算の単体テスト（node --test tests/ で実行）
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../js/calc.js");

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} ≠ ${b}`);

test("面積の換算：a・m²・10a", () => {
  near(C.to10a(3, "a"), 0.3, "3a");
  near(C.to10a(1000, "m2"), 1, "1000m²");
  near(C.to10a(2, "10a"), 2, "2反");
  assert.throws(() => C.to10a(1, "ha"));
});

test("薬量：3a・150L/10a・1000倍 → 水45L・薬剤45mL", () => {
  const r = C.dilution(3, "a", 150, 1000);
  near(r.water, 45, "水");
  near(r.drug, 45, "薬剤");
});

test("薬量：10a・300L/10a・2000倍 → 水300L・薬剤150mL", () => {
  const r = C.dilution(1, "10a", 300, 2000);
  near(r.water, 300, "水");
  near(r.drug, 150, "薬剤");
});

test("薬量：500m²・200L/10a・4000倍 → 水100L・薬剤25mL", () => {
  const r = C.dilution(500, "m2", 200, 4000);
  near(r.water, 100, "水");
  near(r.drug, 25, "薬剤");
});

test("タンク：水300L・100Lタンク・2000倍 → 満タン3杯（1杯50mL）、残り0", () => {
  const r = C.dilution(1, "10a", 300, 2000, 100);
  assert.equal(r.tank.full, 3);
  near(r.tank.perTank, 50, "1杯の薬量");
  near(r.tank.rest, 0, "残り");
});

test("タンク：水45L・20Lタンク・1000倍 → 2杯（1杯20mL）と残り5L（5mL）", () => {
  const r = C.dilution(3, "a", 150, 1000, 20);
  assert.equal(r.tank.full, 2);
  near(r.tank.perTank, 20, "1杯の薬量");
  near(r.tank.rest, 5, "残りの水");
  near(r.tank.restDrug, 5, "残りの薬量");
});

test("タンク：浮動小数の誤差で杯数を少なく数えない（0.3×10a×1000L＝300Lを100Lタンクで3杯）", () => {
  const r = C.dilution(3, "a", 1000, 1000, 100);
  assert.equal(r.tank.full, 3);
});

test("タンク容量が無い・0なら杯数は出さない", () => {
  assert.equal(C.dilution(3, "a", 150, 1000).tank, null);
  assert.equal(C.dilution(3, "a", 150, 1000, 0).tank, null);
});

test("不正な入力は null（0・負・希釈倍数1未満・数値でない）", () => {
  assert.equal(C.dilution(0, "a", 150, 1000), null);
  assert.equal(C.dilution(3, "a", -1, 1000), null);
  assert.equal(C.dilution(3, "a", 150, 0.5), null);
  assert.equal(C.dilution(NaN, "a", 150, 1000), null);
});

test("倍率の逆算：水100L・薬剤50mL → 2000倍", () => {
  near(C.reverse(100, 50), 2000, "倍率");
  near(C.reverse(45, 45), 1000, "倍率");
  assert.equal(C.reverse(0, 50), null);
  assert.equal(C.reverse(100, 0), null);
});

test("薬量の計算と逆算が一致する", () => {
  for (const dil of [500, 1000, 1500, 2000, 3000, 4000]) {
    const r = C.dilution(7, "a", 230, dil);
    near(C.reverse(r.water, r.drug), dil, dil + "倍");
  }
});

test("薬量の表示：少量でも 0.00 にならない", () => {
  assert.equal(C.fmtAmount(150), "150");
  assert.equal(C.fmtAmount(1234.56), "1,234.6");
  assert.equal(C.fmtAmount(45), "45.0");
  assert.equal(C.fmtAmount(5.625), "5.63");
  assert.equal(C.fmtAmount(0.0253), "0.0253");   // 1m²・100L/10a・4000倍 程度
  assert.equal(C.fmtAmount(0.125), "0.125");
  assert.equal(C.fmtAmount(0.004), "0.004");
  assert.equal(C.fmtAmount(0.0004), "0.001未満");
  assert.equal(C.fmtAmount(NaN), "-");
});
