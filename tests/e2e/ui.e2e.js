// 画面操作の自動テスト（ブラウザを実際に動かして確かめる）。
// 実行：node --test tests/e2e/ （Playwright と Chromium が必要。GitHub Actions では自動で入れる）
// 登録データの件数は毎週変わるので、件数そのものではなく「出るか・正しく警告されるか」を確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".png": "image/png", ".csv": "text/csv" };

let server, base, browser;

test.before(async () => {
  // リポジトリのファイルをそのまま配る小さなサーバー（GitHub Pages の代わり）
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(ROOT, p === "/" ? "index.html" : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + server.address().port + "/";
  browser = await chromium.launch();
});

test.after(async () => {
  await browser.close();
  server.close();
});

/** スマホ（iPhone 13 相当）の新しい画面を開く。ページ内のエラーは集めておき、最後に0件か確かめる */
async function phone(t, opts) {
  const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block", ...(opts || {}) });
  const pg = await ctx.newPage();
  pg.errors = [];
  pg.on("pageerror", (e) => pg.errors.push(e.message));
  pg.on("dialog", (d) => d.accept());
  t.after(async () => { assert.deepEqual(pg.errors, [], "ページ内でエラーが出ていない"); await ctx.close(); });
  await pg.goto(base + "index.html");
  return pg;
}

async function openReg(pg, cropLabel) {
  await pg.click("#tabReg");
  await pg.waitForSelector("#favCropBtn, #regCropNames .racnote");
  if (cropLabel) await pg.selectOption("#regCrop", { label: cropLabel });
}

async function openProductByNo(pg, no) {
  await pg.fill("#regQuery", no);
  await pg.waitForSelector('#regResults button[data-no="' + no + '"]');
  await pg.click('#regResults button[data-no="' + no + '"]');
  await pg.waitForSelector("#regDetail .dname");
}

/** アミスター20フロアブル（メロン・2000倍・100～300L/10a）を計算タブへ引き継ぐ */
async function carryAmistar(pg) {
  await openReg(pg, "メロン");
  await openProductByNo(pg, "20574");
  await pg.click(".carry button");
  await pg.waitForSelector("#linkBox:not(.hidden)");
}

test("希釈計算だけのときは追加のファイルを読み込まず、計算できる", async (t) => {
  const pg = await phone(t);
  const req = [];
  pg.on("request", (r) => req.push(r.url()));
  await pg.fill("#area", "3");
  await pg.click('.chips[data-target="rate"] button[data-v="150"]');
  await pg.click('.chips[data-target="dil"] button[data-v="1000"]');
  assert.match(await pg.textContent("#fwdOut"), /45\.0\s*mL/);
  assert.equal(req.filter((u) => /\/(js\/(logic|registry|spraylog)\.js|data\/)/.test(u)).length, 0);
});

test("引き継ぐと単位を選ぶまで薬量を出さない", async (t) => {
  const pg = await phone(t);
  await pg.fill("#area", "3"); await pg.fill("#rate", "200");
  await carryAmistar(pg);
  assert.match(await pg.textContent("#fwdOut"), /選んでください/);
  await pg.click('#formSeg button[data-u="mL"]');
  assert.match(await pg.textContent("#fwdOut"), /mL/);
});

test("倍率・散布液量が範囲外なら、手入力でもボタンでも赤い警告が出る", async (t) => {
  const pg = await phone(t);
  await pg.fill("#area", "3"); await pg.fill("#rate", "200");
  await carryAmistar(pg);
  assert.equal(await pg.getAttribute("#linkBox", "class"), "card linkok");
  await pg.click('.chips[data-target="dil"] button[data-v="1000"]'); // ボタンで範囲外
  assert.match(await pg.textContent("#dilWarn"), /範囲外/);
  assert.match(await pg.getAttribute("#linkBox", "class"), /linkng/);
  await pg.fill("#dil", "2000");                                      // 手入力で範囲内
  assert.equal(await pg.textContent("#dilWarn"), "");
  await pg.click('.chips[data-target="rate"] button[data-v="500"]'); // 液量ボタンで範囲外
  assert.match(await pg.textContent("#rateWarn"), /範囲外/);
  await pg.fill("#rate", "200");
  assert.equal(await pg.getAttribute("#linkBox", "class"), "card linkok");
});

test("登録の無い剤は赤い警告で、適用表と計算ボタンを出さない", async (t) => {
  const pg = await phone(t);
  await openReg(pg, "メロン");
  await openProductByNo(pg, "14205"); // サンバード粒剤（水稲用除草剤）
  assert.match(await pg.textContent("#regDetail .alert"), /登録がありません/);
  assert.equal(await pg.locator(".carry button").count(), 0);
});

test("病害虫から探すと、RACコードごとの一覧になり、開いた剤ではその病害虫の行が先頭", async (t) => {
  const pg = await phone(t);
  await openReg(pg, "メロン");
  await pg.fill("#pestQuery", "うどんこ");
  await pg.waitForSelector('#pestResults button[data-pest="うどんこ病"]');
  await pg.click('#pestResults button[data-pest="うどんこ病"]');
  await pg.waitForSelector("#regResults li.grp");
  assert.ok(await pg.locator("#regResults .racbadge").count() > 0);
  await pg.click("#regResults button[data-no] >> nth=0");
  await pg.waitForSelector(".arow");
  assert.match(await pg.getAttribute(".arow >> nth=0", "class"), /hit/);
  // 一覧に戻る
  await pg.click("#backToList");
  await pg.waitForTimeout(800);
  assert.ok(await pg.locator("#regResults button[data-no]").first().isVisible());
});

test("品目を選ばずに病害虫から探すと、作物名ごとの件数が出る（いもち病 → 稲）", async (t) => {
  const pg = await phone(t);
  await openReg(pg);
  await pg.selectOption("#regCrop", "none");
  await pg.fill("#pestQuery", "いもち");
  await pg.waitForSelector('#pestResults button[data-pest="いもち病"]');
  await pg.click('#pestResults button[data-pest="いもち病"]');
  await pg.waitForSelector('#regResults [data-pestcrop][data-name="稲"]');
  await pg.click('#regResults [data-pestcrop][data-name="稲"]');
  await pg.waitForSelector("#regResults .racbadge");
});

test("お気に入り：品目を外して戻せる・農薬を登録すると開き直しても残る", async (t) => {
  const pg = await phone(t);
  await openReg(pg, "みずな");
  await pg.click("#favCropBtn");
  assert.equal(await pg.locator('#regCrop option:has-text("お気に入り外")').count(), 1);
  await pg.click('[data-restore="みずな"]');
  assert.equal(await pg.locator('#regCrop option:has-text("お気に入り外")').count(), 0);
  await pg.selectOption("#regCrop", { label: "メロン" });
  await openProductByNo(pg, "20574");
  await pg.click("#favProdBtn");
  await pg.reload();
  await openReg(pg);
  assert.equal(await pg.locator('#favProd option[value="20574"]').count(), 1);
});

test("散布記録：上限で赤くなり、リセットで消える", async (t) => {
  const pg = await phone(t);
  await pg.fill("#area", "3"); await pg.fill("#rate", "200");
  await openReg(pg, "メロン");
  await openProductByNo(pg, "21117"); // パンチョTF顆粒水和剤（本剤2回以内）
  await pg.click(".carry button");
  await pg.click('#formSeg button[data-u="g"]');
  await pg.click("#logAdd");
  await pg.click("#logAdd");
  assert.match(await pg.textContent("#linkBox .uses"), /上限に達しています/);
  await pg.click("#tabLog");
  await pg.waitForSelector("#logReset");
  assert.equal(await pg.locator(".logitem").count(), 2);
  await pg.click("#logReset");
  assert.match(await pg.textContent("#logBody"), /まだ記録がありません/);
});

test("収穫予定日を過ぎた使用時期は赤く表示する", async (t) => {
  const pg = await phone(t);
  await openReg(pg, "メロン");
  const d = new Date(Date.now() + 2 * 86400000);
  await pg.fill("#harvestDate", d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"));
  await pg.dispatchEvent("#harvestDate", "change");
  await openProductByNo(pg, "22345"); // ジマンダイセン水和剤（収穫7日前まで など）
  assert.ok(await pg.locator(".arow .lastng").count() > 0);
});

test("名前の似た別の作物（大玉トマトとミニトマト）を取り違えないよう注意が出る", async (t) => {
  const pg = await phone(t);
  await openReg(pg, "大玉トマト");
  await pg.waitForSelector("#relatedNote .caution");
  assert.match(await pg.textContent("#relatedNote"), /ﾐﾆﾄﾏﾄ/);
  await pg.selectOption("#regCrop", { label: "ミニトマト" });
  await pg.waitForSelector("#relatedNote .caution");
  assert.match(await pg.textContent("#relatedNote"), /ﾄﾏﾄ/);
});

test("圃場ごとに散布記録を数え、タイトルを変えられる", async (t) => {
  const pg = await phone(t);
  const answers = ["テスト農園 農薬ノート"];
  pg.removeAllListeners("dialog");
  pg.on("dialog", (d) => (d.type() === "prompt" ? d.accept(answers.shift() || "") : d.accept()));
  await pg.click("#titleEdit");
  assert.equal(await pg.textContent("#appTitle"), "テスト農園 農薬ノート");
  await pg.click("#tabLog");
  for (const [n, a] of [["1号", "5"], ["2号", "3"]]) { await pg.fill("#fieldName", n); await pg.fill("#fieldArea", a); await pg.click("#fieldAdd"); }
  await pg.click("#tabFwd");
  await pg.selectOption("#fieldSel", { label: "1号（5 a）" });
  assert.equal(await pg.inputValue("#area"), "5");
  await pg.fill("#rate", "200");
  await openReg(pg, "メロン");
  await openProductByNo(pg, "21117");
  await pg.click(".carry button");
  await pg.click('#formSeg button[data-u="g"]');
  await pg.click("#logAdd"); await pg.click("#logAdd");
  assert.match(await pg.textContent("#linkBox .uses"), /上限に達しています/);
  await pg.selectOption("#fieldSel", { label: "2号（3 a）" });          // 別の圃場では0回
  assert.match(await pg.textContent("#linkBox .uses"), /記録 0回/);
});

test("散布予定（カート）：剤をまとめて保存し、薬量を一覧にし、開き直しても残る", async (t) => {
  const pg = await phone(t);
  await pg.fill("#area", "5"); await pg.fill("#rate", "200"); await pg.fill("#tank", "100");
  for (const [no, u] of [["20574", "mL"], ["21117", "g"], ["16300", "g"]]) {
    await openReg(pg, "メロン");
    await openProductByNo(pg, no);
    await pg.click(".carry button");
    await pg.click('#formSeg button[data-u="' + u + '"]');
    await pg.click("#cartAdd");
  }
  await pg.waitForSelector("#cartBox.cart");
  assert.equal(await pg.locator(".cartitem").count(), 3);
  assert.match(await pg.textContent("#cartBox"), /薬剤 50\.0 mL/);          // アミスター20：水100L・2000倍
  assert.match(await pg.textContent("#cartBox"), /同じRACコード（FRAC 3）/); // パンチョTFとトリフミン
  await pg.click('.chips[data-target="rate"] button[data-v="500"]');        // 散布液量を範囲外に
  assert.match(await pg.getAttribute("#cartBox", "class"), /linkng/);
  await pg.reload();                                                         // 開き直しても残る
  await pg.waitForSelector("#cartBox.cart");
  assert.equal(await pg.locator(".cartitem").count(), 3);
  await pg.click("#cartClear");
  assert.equal(await pg.getAttribute("#cartBox", "class"), "hidden");
});

test("ホーム画面に追加するための設定がある", async (t) => {
  const pg = await phone(t);
  const m = await pg.evaluate(async () => (await (await fetch("manifest.webmanifest")).json()));
  assert.equal(m.display, "standalone");
  assert.ok(m.icons.length >= 2);
});
