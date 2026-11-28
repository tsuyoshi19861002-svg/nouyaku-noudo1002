#!/usr/bin/env python3
"""config/crops.json を書くための手助け：登録データに出てくる作物名の表記を調べる。

使い方:
    python3 scripts/crop_names.py きゅうり        # 「きゅうり」を含む作物名の表記と行数
    python3 scripts/crop_names.py 野菜類 --exact  # 完全一致する表記だけ

注意:
  - ここに出る表記は「候補」です。どれを品目に含めるかは、ラベル・作物群の定義を見て人が決めます。
  - 「を除く」を含む表記は、その作物を対象から除いている登録です。印を付けて表示します。
  - FAMICのZIPを毎回ダウンロードするので、少し時間がかかります。
"""
import collections
import os
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_famic as ff  # 取得・検証の処理は fetch_famic.py と共通


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        sys.exit(__doc__)
    word = unicodedata.normalize("NFKC", args[0]).strip()
    exact = "--exact" in sys.argv

    html = ff.download(ff.PAGE_URL).decode("utf-8")
    _, _, links = ff.parse_page(html)
    count = collections.Counter()
    for part in (1, 2):
        _, rows = ff.read_csv_from_zip(ff.download(ff.BASE_URL + links[part]), part, ff.APPLY_HEADER)
        count.update(r[5] for r in rows)

    hits = [(n, c) for n, c in count.items()
            if (ff.norm(n) == word if exact else word in ff.norm(n))]
    if not hits:
        print(f"「{word}」を含む作物名はありません。ひらがな／カタカナの違い（例：トマトは「ﾄﾏﾄ」）も試してください。")
    for n, c in sorted(hits, key=lambda x: -x[1]):
        mark = "  ※を除く（この作物は対象外の登録）" if "を除く" in n else ""
        print(f"{c:6d} 行  {n}{mark}")


if __name__ == "__main__":
    try:
        main()
    except ff.FetchError as e:
        sys.exit(f"エラー: {e}")
