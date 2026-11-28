#!/usr/bin/env python3
"""RACコード表（data/rac_codes.csv）の点検と、未入力の有効成分の追記を行うスクリプト。

使い方:
    python3 scripts/rac_codes.py check        # 入力内容の点検だけ（ファイルは変えない）
    python3 scripts/rac_codes.py add-missing  # 品目の登録剤に含まれる有効成分のうち、
                                              # 表にまだ無いものを「コード空欄」で末尾に追加する

方針:
  - コードは推測で埋めない。このスクリプトが書くのは有効成分名（FAMICの表記そのまま）だけ。
  - すでにある行は絶対に書き換えない（追加は末尾のみ）。
  - 有効成分の照合は完全一致。ただし全角・半角の違いだけは同じとみなす（作物名と同じ規則）。
  - 1つの成分に複数のコードがある場合は、同じ成分名で行を分けて書く。
"""

import csv
import io
import json
import os
import sys
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAC_PATH = os.path.join(ROOT, "data", "rac_codes.csv")
HINT_PATH = os.path.join(ROOT, "docs", "rac_入力対象一覧.csv")
META_PATH = os.path.join(ROOT, "data", "meta.json")
SEARCH_PATH = os.path.join(ROOT, "data", "famic", "search.json")

HEADER = ["有効成分名", "区分", "コード", "出典と版"]
KINDS = {"FRAC", "IRAC", "HRAC"}
# 用途ごとにまとめて並べる（入力するときにコード表を切り替えやすいように）
USE_ORDER = ["殺菌剤", "殺虫剤", "殺虫殺菌剤", "除草剤", "植物成長調整剤", "その他"]


def norm(s):
    return unicodedata.normalize("NFKC", s).strip()


def read_rac():
    """表を読む。Excelで保存したときに付くBOM（先頭の見えない印）にも対応する。"""
    if not os.path.exists(RAC_PATH):
        return []
    with open(RAC_PATH, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    if not rows or [h.strip() for h in rows[0]] != HEADER:
        sys.exit(f"エラー: data/rac_codes.csv の1行目は {','.join(HEADER)} にしてください（今: {rows[:1]}）")
    return rows[1:]


def check(rows):
    """入力ミスを探す。見つかった問題のリストを返す。"""
    problems, seen = [], set()
    for i, r in enumerate(rows, start=2):  # 2 = ファイル上の行番号（1行目は見出し）
        if len(r) != 4:
            problems.append(f"{i}行目: 列の数が4つではありません（カンマの数を確認）: {r}")
            continue
        name, kind, code, src = (x.strip() for x in r)
        if not name:
            problems.append(f"{i}行目: 有効成分名が空です")
        if kind and kind not in KINDS:
            problems.append(f"{i}行目: 区分「{kind}」は FRAC / IRAC / HRAC のどれかにしてください（半角大文字）")
        if kind and not code:
            problems.append(f"{i}行目: 区分があるのにコードが空です")
        if code and not kind:
            problems.append(f"{i}行目: コードがあるのに区分が空です")
        if code and not src:
            problems.append(f"{i}行目: コードを入れた行は「出典と版」も必ず書いてください")
        key = (norm(name), kind, norm(code))
        if code and key in seen:
            problems.append(f"{i}行目: 同じ成分・区分・コードの行が重複しています")
        seen.add(key)
    return problems


def ingredients_for_crops():
    """設定した品目に登録のある剤の有効成分を、主な用途・剤数・例とともに返す。"""
    with open(META_PATH, encoding="utf-8") as f:
        crop_ids = {c["ID"] for c in json.load(f)["品目"]}
    with open(SEARCH_PATH, encoding="utf-8") as f:
        search = json.load(f)
    info = {}
    for no, name, kind, use, ings, cids in search["剤"]:
        if not crop_ids & set(cids):
            continue
        for ing in ings:
            d = info.setdefault(ing, {"用途": {}, "例": []})
            d["用途"][use] = d["用途"].get(use, 0) + 1
            if len(d["例"]) < 3:
                d["例"].append(name)
    return info


def main_use(d):
    return max(d["用途"], key=lambda u: (d["用途"][u], -USE_ORDER.index(u) if u in USE_ORDER else -99))


def add_missing(rows):
    info = ingredients_for_crops()
    have = {norm(r[0]) for r in rows if r}
    missing = [ing for ing in info if norm(ing) not in have]
    missing.sort(key=lambda i: (USE_ORDER.index(main_use(info[i])) if main_use(info[i]) in USE_ORDER else 99, norm(i)))

    # 末尾に追加するだけ（既存の行は読み書きしない）
    new_file = not os.path.exists(RAC_PATH)
    os.makedirs(os.path.dirname(RAC_PATH), exist_ok=True)
    # 最後の行が改行で終わっていないと、追加した行がつながってしまうので補う
    if not new_file:
        with open(RAC_PATH, "rb") as f:
            data = f.read()
        if data and not data.endswith(b"\n"):
            with open(RAC_PATH, "ab") as f:
                f.write(b"\r\n")
    with open(RAC_PATH, "a", encoding="utf-8-sig" if new_file else "utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\r\n")
        if new_file:
            w.writerow(HEADER)
        for ing in missing:
            w.writerow([ing, "", "", ""])

    # 入力の手がかり（主な用途・剤の例）。画面では使わない参考用ファイル
    os.makedirs(os.path.dirname(HINT_PATH), exist_ok=True)
    with open(HINT_PATH, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, lineterminator="\r\n")
        w.writerow(["有効成分名", "主な用途", "含む剤の数", "剤の例"])
        for ing in sorted(info, key=lambda i: (USE_ORDER.index(main_use(info[i])) if main_use(info[i]) in USE_ORDER else 99, norm(i))):
            d = info[ing]
            w.writerow([ing, main_use(d), sum(d["用途"].values()), " / ".join(d["例"])])
    print(f"{len(missing)} 成分を data/rac_codes.csv に追加しました（コードは空欄）。")
    print("入力の手がかり: docs/rac_入力対象一覧.csv")


def report(rows):
    problems = check(rows)
    filled = {norm(r[0]) for r in rows if len(r) == 4 and r[2].strip()}
    names = {norm(r[0]) for r in rows if r}
    print(f"登録成分数 {len(names)} / コード入力済み {len(filled)} / 未入力（画面では「要確認」） {len(names - filled)}")
    for p in problems:
        print("問題:", p)
    return 1 if problems else 0


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    rows = read_rac()
    if cmd == "add-missing":
        add_missing(rows)
        rows = read_rac()
    elif cmd != "check":
        sys.exit("使い方: python3 scripts/rac_codes.py [check | add-missing]")
    sys.exit(report(rows))
