/*
 * 希釈計算の計算式（画面の表示とは切り離して、単体テストできるようにしている）。
 * ブラウザでは window.NoyakuCalc、Node.js（テスト）では require() で使う。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NoyakuCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** 面積を10a単位に直す。unit は "a"（アール）/ "m2"（平方メートル）/ "10a"（反） */
  function to10a(area, unit) {
    if (unit === "a") return area / 10;
    if (unit === "m2") return area / 1000;
    if (unit === "10a") return area;
    throw new Error("面積の単位が不明です: " + unit);
  }

  /**
   * 薬量の計算。
   *   散布液量(L) ＝ 面積(10a換算) × 10a当たり液量(L)
   *   薬剤の量(mL または g) ＝ 散布液量(L) × 1000 ÷ 希釈倍数
   * tank（タンク容量L）を渡すと、満タン何杯分と残りの量も返す。
   * 入力が不正なら null を返す（画面では「0より大きい値を…」と表示）。
   */
  function dilution(area, unit, rate, dil, tank) {
    if (!(area > 0) || !(rate > 0) || !(dil >= 1)) return null;
    const area10a = to10a(area, unit);
    const water = area10a * rate;
    const drug = water * 1000 / dil;
    const out = { area10a: area10a, water: water, drug: drug, tank: null };
    if (tank > 0) {
      const full = Math.floor(water / tank + 1e-9); // 浮動小数の誤差で1杯少なく数えないように
      const rest = water - full * tank;
      out.tank = { full: full, perTank: tank * 1000 / dil, rest: rest, restDrug: rest * 1000 / dil };
    }
    return out;
  }

  /** 倍率の逆算：希釈倍数 ＝ 水の量(L) × 1000 ÷ 薬剤の量(mL または g)。入力が不正なら null */
  function reverse(water, drug) {
    if (!(water > 0) || !(drug > 0)) return null;
    return water * 1000 / drug;
  }

  return { to10a: to10a, dilution: dilution, reverse: reverse };
});
