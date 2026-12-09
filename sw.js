/*
 * オフライン対応（サービスワーカー）。
 * 方針：いつも「まず通信で最新を取りに行き、取れたら保存。通信できないときだけ保存済みを使う」。
 *   → 電波があれば常に最新の登録データ。電波がないハウスでも、一度見たページ・データは表示できる。
 *   → オフラインで出ているデータが古い可能性は、画面の「データ取得日」で分かる。
 * 画面のファイルを変えたときは CACHE の番号を上げる（古い保存を消すため）。
 */
const CACHE = "noyaku-v2";
const SHELL = [
  "./", "index.html", "manifest.webmanifest",
  "js/calc.js", "js/logic.js", "js/registry.js", "js/spraylog.js", "js/cart.js",
  "data/meta.json", "data/rac.json",
  "icons/icon-192.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() =>
      caches.match(req, { ignoreSearch: true }).then((hit) =>
        hit || (req.mode === "navigate" ? caches.match("index.html") : Promise.reject(new Error("offline"))))
    )
  );
});
