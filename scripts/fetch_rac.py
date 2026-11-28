#!/usr/bin/env python3
"""クロップライフジャパン「RACコード検索表」（Excel）を取得して data/rac.json を作るスクリプト。

使い方:
    python3 scripts/fetch_rac.py                 # 公式サイトから取得
    python3 scripts/fetch_rac.py --local DIR     # DIRの mechanism.html と xlsx を使う（試験用）

必要なもの: openpyxl（Excelを読むためのライブラリ。requirements.txt に記載）

安全のための方針:
  - コードは公式表の値だけを使う。推測で補わない。表に無い成分は画面で「要確認」。
  - 区分（FRAC/IRAC/HRAC）は「確実に決まる場合」だけ付ける。
      1. 表に (F*) (I*) (H*) の印がある → その印どおり
      2. 印が無い → その成分を含む剤のうち、用途が「殺菌剤」「殺虫剤」「除草剤」だけの剤を見て、
         すべて同じ用途なら FRAC / IRAC / HRAC。食い違う・判断材料が無いときは区分なし（要確認）。
  - 同じ成分なのに剤によってコードが違えば、その成分は「要確認」にする。
  - 取得・解析に失敗したら data/rac.json を上書きせずにエラー終了する。
"""

import argparse
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import unicodedata
import urllib.request
from datetime import datetime, timedelta, timezone

try:
    import openpyxl
except ImportError:
    sys.exit("エラー: openpyxl がありません。 pip install -r requirements.txt を実行してください。")

PAGE_URL = "https://www.croplifejapan.org/activity/mechanism.html"
SITE = "https://www.croplifejapan.org"
JST = timezone(timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "rac.json")

HEADER_FIXED = ["頭文字", "製品名", "登録番号", "列1", "用途"]
USE_TO_KIND = {"殺菌剤": "FRAC", "殺虫剤": "IRAC", "除草剤": "HRAC"}
MARK_TO_KIND = {"F": "FRAC", "I": "IRAC", "H": "HRAC"}
# 表で「対象外」を示す書き方（表の「はじめに」シートの説明による）
NOT_COVERED = {
    "「-」": "RACコード未設定（CLI対策委員会で認定されていない成分）",
    "「-(生)」": "RACコード対象外（生物剤・天敵剤）",
    "「-(植)」": "RACコード対象外（植物成長調整剤）",
}
MIN_PRODUCTS = 2000  # これより少なければ取得失敗とみなす（2025年6月版は約3,970製品）


class FetchError(Exception):
    pass


def norm(s):
    """比較用。全角・半角の違いだけを吸収する。"""
    return unicodedata.normalize("NFKC", str(s)).strip()


def download(url):
    req = urllib.request.Request(url, headers={"User-Agent": "pesticide-dilution-page/1.0"})
    with urllib.request.urlopen(req, timeout=120) as res:
        if res.status != 200:
            raise FetchError(f"{url} の取得に失敗（HTTP {res.status}）")
        return res.read()


def find_link(html):
    """ページから「RACコード検索表（○年○月版）」のリンクと版を探す。"""
    m = re.findall(r'<a[^>]+href="([^"]+\.xlsx)"[^>]*>\s*(RACコード検索表[（(][^<]*?版[）)])\s*</a>', html)
    if len(m) != 1:
        raise FetchError(f"ページに「RACコード検索表（○版）」のリンクが1つだけ見つからない: {m}")
    href, label = m[0]
    url = href if href.startswith("http") else SITE + href
    return url, label


def code_text(v):
    """セルの値を文字列にする（Excelが数値として持っている 2 や 16.1 も文字にする）。"""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return norm(v)


def parse_code(text):
    """コードの表記を、区分付きの部品に分ける。

    例: "4A"            → [{"コード": "4A", "区分": None}]（区分は後で用途から決める）
        "8F(I*), M2(F*)" → [{"コード": "8F", "区分": "IRAC"}, {"コード": "M2", "区分": "FRAC"}]
        "「-(生)」"      → 対象外
    """
    if text in NOT_COVERED:
        return {"対象外": NOT_COVERED[text]}
    if "*" not in text:
        if text.startswith("「") or "," in text:
            raise FetchError(f"想定していないコードの書き方: {text}")
        return {"部品": [{"コード": text, "区分": None}]}
    parts = []
    for piece in re.split(r"\s*,\s*", text):
        m = re.fullmatch(r"(.+?)\s*\((F|I|H|植)\*\)", piece)
        if not m:
            raise FetchError(f"想定していないコードの書き方: {text}")
        code, mark = m.group(1).strip(), m.group(2)
        if mark == "植" or code in NOT_COVERED:
            parts.append({"コード": None, "区分": MARK_TO_KIND.get(mark), "説明": NOT_COVERED.get(code, "対象外")})
        else:
            parts.append({"コード": code, "区分": MARK_TO_KIND[mark]})
    return {"部品": parts}


def read_table(blob):
    try:
        wb = openpyxl.load_workbook(io.BytesIO(blob), read_only=True, data_only=True)
    except Exception as e:  # 壊れたファイルなど
        raise FetchError(f"Excelファイルが読めない: {e}")
    sheets = [ws for ws in wb.worksheets if ws.title.startswith("RACコード検索表")]
    if len(sheets) != 1:
        raise FetchError(f"「RACコード検索表」のシートが見つからない: {[ws.title for ws in wb.worksheets]}")
    rows = list(sheets[0].iter_rows(values_only=True))

    # 見出し行を探して、列の並びが想定どおりか確かめる
    hi = next((i for i, r in enumerate(rows[:10]) if r and "登録番号" in r), None)
    if hi is None:
        raise FetchError("見出し行（登録番号の列）が見つからない")
    header = [norm(c) if c is not None else "" for c in rows[hi]]
    start = header.index("頭文字")
    if header[start:start + 5] != HEADER_FIXED:
        raise FetchError(f"見出しの並びが想定と違う: {header}")
    pairs = []
    k = 1
    while True:
        try:
            a = header.index(f"有効成分-{k}")
        except ValueError:
            break
        if header[a + 1] != norm(f"RACｺｰﾄﾞ-{k}"):
            raise FetchError(f"「有効成分-{k}」の右隣が「RACｺｰﾄﾞ-{k}」になっていない")
        pairs.append((a, a + 1))
        k += 1
    if len(pairs) < 4:
        raise FetchError(f"有効成分の列が少ない（{len(pairs)}組）")

    version_cell = " ".join(norm(c) for r in rows[:hi] for c in r if c is not None)
    m = re.search(r"\d{4}年\d{1,2}月版", version_cell)
    if not m:
        raise FetchError("表の中に「○年○月版」の表記が見つからない")
    version = m.group(0)

    products = []
    i_no, i_use = start + 2, start + 4
    for r in rows[hi + 1:]:
        if r is None or r[i_no] is None:
            continue
        ings = []
        for a, c in pairs:
            if r[a] is None:
                continue
            if r[c] is None:
                raise FetchError(f"登録番号 {r[i_no]} の成分「{r[a]}」にコード欄が空")
            ings.append((norm(r[a]), code_text(r[c])))
        products.append({"登録番号": str(int(r[i_no])), "用途": norm(r[i_use] or ""), "成分": ings})
    if len(products) < MIN_PRODUCTS:
        raise FetchError(f"製品の行数 {len(products)} が少なすぎる")
    return version, products


def build(products):
    """成分ごとのコードと区分をまとめる。"""
    raw = {}      # 成分 → 表に書かれたコードの表記（集合）
    uses = {}     # 成分 → 含まれている剤の用途（集合）
    for p in products:
        for ing, code in p["成分"]:
            raw.setdefault(ing, set()).add(code)
            uses.setdefault(ing, set()).add(p["用途"])

    out, stats = {}, {"成分数": 0, "区分あり": 0, "区分要確認": 0, "対象外": 0, "コード食い違い": 0}
    for ing in sorted(raw):
        stats["成分数"] += 1
        codes = raw[ing]
        if len(codes) != 1:
            out[ing] = {"表記": " / ".join(sorted(codes)), "状態": "要確認", "理由": "剤によってコードが違う"}
            stats["コード食い違い"] += 1
            continue
        text = next(iter(codes))
        parsed = parse_code(text)
        if "対象外" in parsed:
            out[ing] = {"表記": text, "状態": "対象外", "説明": parsed["対象外"]}
            stats["対象外"] += 1
            continue
        parts = parsed["部品"]
        # 印の無いコードは、単一用途の剤の用途がすべて同じときだけ区分を付ける
        pure = {USE_TO_KIND[u] for u in uses[ing] if u in USE_TO_KIND}
        for part in parts:
            if part["区分"] is None and part.get("コード"):
                part["区分"] = next(iter(pure)) if len(pure) == 1 else None
        ok = all(pt["区分"] for pt in parts if pt.get("コード"))
        out[ing] = {"表記": text, "状態": "区分あり" if ok else "区分要確認", "コード": parts}
        stats["区分あり" if ok else "区分要確認"] += 1
    return out, stats


def write(obj):
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(OUT_PATH), prefix=".rac_new_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
            f.write("\n")
        os.chmod(tmp, 0o644)
        os.replace(tmp, OUT_PATH)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--local", help="このフォルダの mechanism.html と xlsx を使う（試験用）")
    args = ap.parse_args()

    if args.local:
        html = open(os.path.join(args.local, "mechanism.html"), encoding="utf-8").read()
    else:
        html = download(PAGE_URL).decode("utf-8")
    url, label = find_link(html)
    blob = open(os.path.join(args.local, os.path.basename(url)), "rb").read() if args.local else download(url)

    version, products = read_table(blob)
    if version not in label:
        raise FetchError(f"ページのリンク表記「{label}」と表の中の版「{version}」が一致しない")
    ingredients, stats = build(products)

    write({
        "出典": "クロップライフジャパン「RACコード検索表」",
        "版": version,
        "出典ページ": PAGE_URL,
        "ファイル": url,
        "SHA256": hashlib.sha256(blob).hexdigest(),
        "取得日時": datetime.now(JST).isoformat(timespec="seconds"),
        "区分の決め方": "表の(F*)(I*)(H*)の印、または成分を含む単一用途の剤の用途がすべて同じ場合のみ。それ以外は区分要確認。",
        "集計": stats,
        "成分": ingredients,
    })
    print(f"{label}: 製品 {len(products)} 件 / {stats}")
    print("data/rac.json を更新しました。")


if __name__ == "__main__":
    try:
        main()
    except (FetchError, OSError, UnicodeDecodeError) as e:
        print(f"エラー: {e}\n既存の data/rac.json は変更していません。", file=sys.stderr)
        sys.exit(1)
