#!/usr/bin/env python3
"""FAMIC「農薬登録情報ダウンロード（csvファイル）」を取得して、品目別のJSONを作るスクリプト。

使い方:
    python3 scripts/fetch_famic.py              # FAMICから取得して data/ に書き出す
    python3 scripts/fetch_famic.py --local DIR  # DIRにある index2.htm と ZIP 3つを使う（試験用）

安全のための方針:
  - 作物名の絞り込みは「完全一致」のみ。ただし全角・半角の違いだけは同じとみなす
    （Unicode NFKC 正規化。例: 「メロン」と「ﾒﾛﾝ」は一致、「ﾒﾛﾝ(施設栽培)」は不一致）。
  - 途中で1つでもおかしな点があれば、data/ を一切上書きせずにエラー終了する。
  - 画面に出す値は、登録の表記をそのまま残す（正規化は比較のときだけ使う）。

外部ライブラリは使わない（Python標準ライブラリのみ）。
"""

import argparse
import csv
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone

# ---- 設定 ----------------------------------------------------------------
PAGE_URL = "https://www.acis.famic.go.jp/ddata/index2.htm"
BASE_URL = "https://www.acis.famic.go.jp/ddata/"
JST = timezone(timedelta(hours=9))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "config", "crops.json")
DATA_DIR = os.path.join(ROOT, "data")

# CSVの見出し行。FAMICが列を変えたら、気づかずに誤った列を読まないよう、ここで止める。
BASIC_HEADER = [
    "登録番号", "農薬の種類", "農薬の名称", "登録を有する者の名称", "有効成分",
    "総使用回数における有効成分", "濃度", "混合数", "用途", "剤型名", "登録年月日",
]
APPLY_HEADER = [
    "登録番号", "用途", "農薬の種類", "農薬の名称", "登録を有する者の略称", "作物名",
    "適用場所", "適用病害虫雑草名", "使用目的", "希釈倍数使用量", "散布液量", "使用時期",
    "本剤の使用回数", "使用方法", "くん蒸時間", "くん蒸温度", "適用土壌", "適用地帯名",
    "適用農薬名", "混合数",
    "有効成分①を含む農薬の総使用回数", "有効成分②を含む農薬の総使用回数",
    "有効成分③を含む農薬の総使用回数", "有効成分④を含む農薬の総使用回数",
    "有効成分⑤を含む農薬の総使用回数",
]
TOTAL_COLS = APPLY_HEADER[20:25]

# 行数がこれより少なければ、取得の失敗（途中で切れた等）とみなす。
# 2026年11月時点: 基本部 約6,300行、適用部一 約57,000行、適用部二 約42,000行。
MIN_ROWS = {0: 3000, 1: 20000, 2: 15000}

# 出力に残す適用部の列（くん蒸・地帯などは空でも残す。表示するかは画面側で決める）
APPLY_KEEP = APPLY_HEADER[5:19]


class FetchError(Exception):
    """取得・解析の失敗。これが出たら data/ は上書きしない。"""


def norm(s):
    """比較用の正規化。全角・半角の違いだけを吸収する（NFKC）。前後の空白も除く。"""
    return unicodedata.normalize("NFKC", s).strip()


# ---- 取得 ----------------------------------------------------------------
def download(url):
    req = urllib.request.Request(url, headers={"User-Agent": "pesticide-dilution-page/1.0"})
    with urllib.request.urlopen(req, timeout=120) as res:
        if res.status != 200:
            raise FetchError(f"{url} の取得に失敗（HTTP {res.status}）")
        return res.read()


def parse_page(html):
    """ダウンロードページから「登録反映日」とZIPのファイル名を読む。"""
    # HTMLコメント <!-- ... --> の中に古い日付が残っているので、先に取り除く
    visible = re.sub(r"<!--.*?-->", "", html, flags=re.S)

    dates = re.findall(r"(\d{4})年(\d{1,2})月(\d{1,2})日[^<]*?反映分", visible)
    if not dates:
        raise FetchError("ページに「○年○月○日…反映分」の表記が見つからない")
    y, m, d = (int(x) for x in dates[0])
    page_date = f"{y:04d}-{m:02d}-{d:02d}"
    page_label = re.search(r"\d{4}年[^<]*?反映分", visible).group(0).strip()

    zips = sorted(set(re.findall(r'href="(datacsv/R(\d{2})(\d{2})(\d{2})([012])\.zip)"', visible)))
    if len(zips) != 3 or sorted(z[4] for z in zips) != ["0", "1", "2"]:
        raise FetchError(f"ZIPのリンクが想定（基本部・適用部一・適用部二の3つ）と違う: {zips}")

    # ファイル名の日付（令和）。3つとも同じ日付で、ページの日付と一致すること。
    file_dates = {(int(z[1]) + 2018, int(z[2]), int(z[3])) for z in zips}
    if len(file_dates) != 1:
        raise FetchError(f"3つのZIPの日付がそろっていない: {zips}")
    fy, fm, fd = file_dates.pop()
    file_date = f"{fy:04d}-{fm:02d}-{fd:02d}"
    if file_date != page_date:
        raise FetchError(f"ページの登録反映日 {page_date} とZIP名の日付 {file_date} が一致しない")

    links = {int(z[4]): z[0] for z in zips}  # 0:基本部 1:適用部一 2:適用部二
    return page_date, page_label, links


def read_csv_from_zip(blob, part, expected_header):
    """ZIPの中のCSVを1つ読み、見出し・列数・行数を確かめて行のリストを返す。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(blob))
    except zipfile.BadZipFile as e:
        raise FetchError(f"ZIP{part} が壊れている: {e}")
    names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
    if len(names) != 1:
        raise FetchError(f"ZIP{part} の中のCSVが1つではない: {zf.namelist()}")
    raw = zf.read(names[0])
    try:
        text = raw.decode("cp932")  # 文字化けを見逃さないよう、読めない文字があれば失敗にする
    except UnicodeDecodeError as e:
        raise FetchError(f"ZIP{part} の文字コードがShift_JIS(cp932)として読めない: {e}")

    rows = list(csv.reader(io.StringIO(text, newline="")))
    if not rows or rows[0] != expected_header:
        raise FetchError(f"ZIP{part} の見出し行が想定と違う（FAMICが列を変えた可能性）: {rows[:1]}")
    body = rows[1:]
    bad = [i + 2 for i, r in enumerate(body) if len(r) != len(expected_header)]
    if bad:
        raise FetchError(f"ZIP{part} に列数のおかしい行がある（行番号の例: {bad[:5]}）")
    if len(body) < MIN_ROWS[part]:
        raise FetchError(f"ZIP{part} の行数 {len(body)} が少なすぎる（最低 {MIN_ROWS[part]}）")
    return names[0], body


# ---- 品目別に組み立てる --------------------------------------------------
def load_config():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        raise FetchError(f"config/crops.json が読めない: {e}")
    if not isinstance(cfg, dict) or not cfg:
        raise FetchError("config/crops.json は {\"品目名\": [\"作物名\", ...]} の形にしてください")
    for k, v in cfg.items():
        if not isinstance(v, list) or not v or not all(isinstance(x, str) and x.strip() for x in v):
            raise FetchError(f"config/crops.json の「{k}」は、空でない文字列のリストにしてください")
    return cfg


def build(cfg, basic, applies):
    # 基本部: 登録番号ごとにまとめる（混合剤は有効成分ごとに1行あるので、行の順番を保つ）
    products = {}
    for r in basic:
        rec = dict(zip(BASIC_HEADER, r))
        no = rec["登録番号"]
        p = products.setdefault(no, {
            "登録番号": no,
            "農薬の種類": rec["農薬の種類"],
            "農薬の名称": rec["農薬の名称"],
            "登録を有する者の名称": rec["登録を有する者の名称"],
            "用途": rec["用途"],
            "剤型名": rec["剤型名"],
            "登録年月日": rec["登録年月日"],
            "混合数": rec["混合数"],
            "有効成分": [],
        })
        p["有効成分"].append({
            "有効成分": rec["有効成分"],
            "総使用回数における有効成分": rec["総使用回数における有効成分"],
            "濃度": rec["濃度"],
        })

    # 剤ごとに、登録のある作物名を（登録の表記のまま・重複なしで）集める。
    # 選んだ品目に登録が無い剤で「この作物には登録があります」と参考表示するため。
    for r in applies:
        no = r[0]
        if no not in products:
            raise FetchError(f"適用部の登録番号 {no} が基本部にない")
        names_list = products[no].setdefault("登録作物名", [])
        if r[5] not in names_list:
            names_list.append(r[5])
        # 全作物の適用表（フリーワードで選んだ作物にも対応するため、剤ごとに全行を持つ）
        a = dict(zip(APPLY_HEADER, r))
        row = {k: a[k] for k in APPLY_KEEP}
        row["総使用回数"] = [a[k] for k in TOTAL_COLS]
        products[no].setdefault("全適用", []).append(row)
    for p in products.values():
        p.setdefault("登録作物名", [])
        p.setdefault("全適用", [])
        p["適用"] = {}  # 品目ID → その品目に一致した適用表の行

    crops_out = {}
    warnings = []
    for crop, names in cfg.items():
        cid = crop_id(crop)
        targets = {norm(n): n for n in names}
        hit_count = {n: 0 for n in names}  # config の表記ごとの一致行数
        matched_raw = {}                    # 実際に一致した登録上の表記と行数
        hit_products = set()
        for r in applies:
            a = dict(zip(APPLY_HEADER, r))
            key = norm(a["作物名"])
            if key not in targets:  # 完全一致（全角半角のみ同一視）以外は採らない
                continue
            hit_count[targets[key]] += 1
            matched_raw[a["作物名"]] = matched_raw.get(a["作物名"], 0) + 1
            no = a["登録番号"]
            row = {k: a[k] for k in APPLY_KEEP}
            # 総使用回数は ①〜⑤ の列をそのまま残す（成分との対応は画面側で基本部の順に並べる）
            row["総使用回数"] = [a[k] for k in TOTAL_COLS]
            products[no]["適用"].setdefault(cid, []).append(row)
            hit_products.add(no)

        for n, c in hit_count.items():
            if c == 0:
                warnings.append(f"品目「{crop}」の作物名「{n}」に一致する登録がありません（表記を確認してください）")

        crops_out[crop] = {
            "ID": cid,
            "設定した作物名": names,
            "一致した作物名と行数": matched_raw,
            "剤数": len(hit_products),
        }
    return products, crops_out, warnings


# ---- 書き出し ------------------------------------------------------------
# 画面が軽く動くよう、必要なときに必要な分だけ読み込める形に分けて書き出す。
#   data/meta.json                   … 取得日・プルダウンの品目一覧（約1KB。登録剤の画面を開いたときに読む）
#   data/famic/search.json           … 全登録剤の検索用一覧（検索欄を使うときに読む）
#   data/famic/p/<登録番号>.json     … 1剤分の詳細と、登録のある作物名の一覧（剤を選んだときに読む）
#   data/famic/r/<登録番号>.json     … 1剤分の全作物の適用表（選んだ品目に登録がある剤を選んだときに読む）
#   data/famic/crops.json            … 全作物名の一覧（フリーワードで作物を探すときに読む）
#   data/famic/c/<作物名ID>.json     … その作物名に登録のある剤の登録番号（フリーワードで作物を選んだときに読む）
#   data/famic/pest/p/<品目ID>.json   … プルダウンの品目の「病害虫名 → 登録のある剤」索引（病害虫から探すときに読む）
#   data/famic/pest/c/<作物名ID>.json … フリーワードで選んだ作物名の同じ索引
#   data/famic/pest/all.json        … 品目を選ばずに病害虫から探すときの「病害虫名 → 作物名ごとの剤数」
#   ※適用表の絞り込み（作物名の完全一致）は画面側で行う。品目を増やしても1回に読む量は増えない。
PEST_COLS = ["登録番号", "作物名", "希釈倍数使用量", "使用時期"]
FAMIC_DIR = os.path.join(DATA_DIR, "famic")
ROW_COLS = APPLY_KEEP + ["総使用回数"]
SEARCH_COLS = ["登録番号", "農薬の名称", "農薬の種類", "用途", "有効成分", "登録のある品目ID"]


def crop_id(name):
    """品目名から、URLに使える短いIDを作る（同じ名前なら毎回同じID）。"""
    return hashlib.sha1(name.encode("utf-8")).hexdigest()[:8]


def dump(path, obj, pretty=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        if pretty:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        else:  # 通信量を減らすため、空白を入れずに書く
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")


def swap_in(new_dir, old_dir, meta_tmp):
    """公開中の data/famic と data/meta.json を新しいものに入れ替える。

    途中で失敗したら、古いデータを元の場所に戻してからエラーにする
    （新しいフォルダは new_dir に戻し、呼び出し元の後片付けで消える）。
    """
    if os.path.exists(old_dir):
        shutil.rmtree(old_dir)
    moved_old = installed = False
    try:
        if os.path.exists(FAMIC_DIR):
            os.rename(FAMIC_DIR, old_dir)
            moved_old = True
        os.rename(new_dir, FAMIC_DIR)
        installed = True
        os.replace(meta_tmp, os.path.join(DATA_DIR, "meta.json"))
    except Exception:
        if installed:
            os.rename(FAMIC_DIR, new_dir)
        if moved_old and not os.path.exists(FAMIC_DIR):
            os.rename(old_dir, FAMIC_DIR)
        raise


def pest_index(entries):
    """[(病害虫名, 登録番号, 作物名, 希釈倍数使用量, 使用時期), ...] を、病害虫名ごとにまとめる（重複は除く）。"""
    out = {}
    for pest, no, crop_name, dil, period in entries:
        rows = out.setdefault(pest, [])
        row = [no, crop_name, dil, period]
        if row not in rows:
            rows.append(row)
    return {"列": PEST_COLS, "病害虫": out}


def write_all(products, meta, crops=None):
    """新しいデータを別フォルダにすべて作り終えてから、古いものと入れ替える。

    途中で失敗したら新しいフォルダを消すだけで、公開中の data/ には触れない。
    """
    os.makedirs(DATA_DIR, exist_ok=True)
    new_dir = tempfile.mkdtemp(dir=DATA_DIR, prefix=".famic_new_")
    old_dir = os.path.join(DATA_DIR, ".famic_old")
    meta_tmp = os.path.join(DATA_DIR, ".meta_new.json")
    try:
        ordered = sorted(products.values(), key=lambda p: int(p["登録番号"]))
        # 検索用一覧は通信量を減らすため、見出しを1回だけ書き、各剤は配列で並べる
        dump(os.path.join(new_dir, "search.json"), {
            "列": SEARCH_COLS,
            "剤": [[
                p["登録番号"], p["農薬の名称"], p["農薬の種類"], p["用途"],
                [i["有効成分"] for i in p["有効成分"]],
                sorted(p["適用"].keys()),
            ] for p in ordered],
        })
        by_crop = {}  # 作物名（登録の表記）→ 登録番号の一覧
        for p in ordered:
            base = {k: v for k, v in p.items() if k not in ("適用", "全適用")}
            base["登録のある品目ID"] = sorted(p["適用"].keys())
            dump(os.path.join(new_dir, "p", f"{p['登録番号']}.json"), base)
            # 列名を1回だけ書き、各行は配列にする（リポジトリと通信量を小さくするため）
            dump(os.path.join(new_dir, "r", f"{p['登録番号']}.json"), {
                "列": ROW_COLS,
                "行": [[row[k] for k in ROW_COLS] for row in p["全適用"]],
            })
            for name in p["登録作物名"]:
                by_crop.setdefault(name, []).append(p["登録番号"])

        # 作物名ごとのファイル名（ID）。IDが重なったら、別の作物の情報を出してしまうので止める
        ids = {}
        for name in by_crop:
            cid = crop_id(name)
            if cid in ids and ids[cid] != name:
                raise FetchError(f"作物名のIDが重なった: {ids[cid]} / {name}")
            ids[cid] = name
        dump(os.path.join(new_dir, "crops.json"), {
            "列": ["作物名", "ID", "剤数"],
            "作物名": [[n, crop_id(n), len(v)] for n, v in sorted(by_crop.items(), key=lambda kv: -len(kv[1]))],
        })
        for name, nos in by_crop.items():
            dump(os.path.join(new_dir, "c", f"{crop_id(name)}.json"), nos)

        # 病害虫から探すための索引（作物名ごと・プルダウンの品目ごと）
        by_crop_pest = {}
        by_preset_pest = {k: [] for k in (crops or {})}
        targets = {k: {norm(n) for n in v["設定した作物名"]} for k, v in (crops or {}).items()}
        for p in ordered:
            for row in p["全適用"]:
                e = (row["適用病害虫雑草名"], p["登録番号"], row["作物名"], row["希釈倍数使用量"], row["使用時期"])
                by_crop_pest.setdefault(row["作物名"], []).append(e)
                key = norm(row["作物名"])
                for k, t in targets.items():
                    if key in t:  # 品目の作物名と完全一致（全角・半角のみ同一視）する行だけ
                        by_preset_pest[k].append(e)
        all_pests = {}
        for name, entries in by_crop_pest.items():
            idx = pest_index(entries)
            dump(os.path.join(new_dir, "pest", "c", f"{crop_id(name)}.json"), idx)
            for pest, rows in idx["病害虫"].items():
                if pest:
                    all_pests.setdefault(pest, []).append([name, crop_id(name), len({r[0] for r in rows})])
        for v in all_pests.values():
            v.sort(key=lambda x: -x[2])
        dump(os.path.join(new_dir, "pest", "all.json"), {"列": ["作物名", "ID", "剤数"], "病害虫": all_pests})
        for k, entries in by_preset_pest.items():
            dump(os.path.join(new_dir, "pest", "p", f"{crops[k]['ID']}.json"), pest_index(entries))
        dump(meta_tmp, meta, pretty=True)

        # ここまで全部できたら入れ替える（meta.json は最後。データより先に日付だけ新しくならないように）
        os.chmod(new_dir, 0o755)
        swap_in(new_dir, old_dir, meta_tmp)
        shutil.rmtree(old_dir, ignore_errors=True)
    finally:
        if os.path.exists(new_dir):
            shutil.rmtree(new_dir, ignore_errors=True)
        if os.path.exists(meta_tmp):
            os.remove(meta_tmp)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--local", help="FAMICに接続せず、このフォルダの index2.htm と ZIP を使う（試験用）")
    args = ap.parse_args()

    cfg = load_config()

    if args.local:
        with open(os.path.join(args.local, "index2.htm"), encoding="utf-8") as f:
            html = f.read()
        get = lambda rel: open(os.path.join(args.local, os.path.basename(rel)), "rb").read()
    else:
        html = download(PAGE_URL).decode("utf-8")
        get = lambda rel: download(BASE_URL + rel)

    page_date, page_label, links = parse_page(html)
    print(f"登録反映日: {page_date}（ページ表記「{page_label}」）")

    files_meta, parts = [], {}
    for part, header in ((0, BASIC_HEADER), (1, APPLY_HEADER), (2, APPLY_HEADER)):
        blob = get(links[part])
        csv_name, rows = read_csv_from_zip(blob, part, header)
        parts[part] = rows
        files_meta.append({
            "ZIP": BASE_URL + links[part],
            "CSV": csv_name,
            "SHA256": hashlib.sha256(blob).hexdigest(),
            "行数": len(rows),
        })
        print(f"  ZIP{part} {links[part]}: {len(rows)} 行")

    products, crops, warnings = build(cfg, parts[0], parts[1] + parts[2])
    for w in warnings:
        print("警告:", w)

    meta = {
        "取得日時": datetime.now(JST).isoformat(timespec="seconds"),
        "FAMIC登録反映日": page_date,
        "FAMICページ表記": page_label,
        "出典": PAGE_URL,
        "照合方法": "作物名の完全一致（全角・半角の違いのみ同一視）",
        "全登録剤数": len(products),
        "品目": [dict(品目=k, **v) for k, v in crops.items()],
        "警告": warnings,
        "ファイル": files_meta,
    }
    write_all(products, meta, crops)
    print(f"全登録剤: {len(products)} 剤")
    for k, v in crops.items():
        print(f"品目「{k}」: {v['剤数']} 剤 / 一致した表記 {v['一致した作物名と行数']}")
    print("data/meta.json と data/famic/ を更新しました。")


if __name__ == "__main__":
    try:
        main()
    except (FetchError, OSError, UnicodeDecodeError) as e:
        print(f"エラー: {e}\n公開中の data/ は変更していません。", file=sys.stderr)
        sys.exit(1)
