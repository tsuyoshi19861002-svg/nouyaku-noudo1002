"""データ取得スクリプトの単体テスト（python3 -m unittest discover -s tests で実行）。

ネットワークには接続しない。小さな偽のデータで、取得・解析の判定だけを確かめる。
"""
import csv
import io
import os
import sys
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import fetch_famic as ff  # noqa: E402

try:
    import fetch_rac as fr  # openpyxl が無い環境では RAC のテストを飛ばす
except SystemExit:
    fr = None

PAGE = """
<!--<p class="bold">2026年10月29日登録及び2026年10月失効反映分</p>-->
<p class="bold">2026年11月18日登録反映分</p>
<a href="datacsv/R0811180.zip">基本部</a>
<a href="datacsv/R0811181.zip">適用部一</a>
<a href="datacsv/R0811182.zip">適用部二</a>
<!--<a href="datacsv/R0810290.zip">古い</a>-->
"""


def make_zip(header, rows, name="x.csv"):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(header)
    w.writerows(rows)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(name, buf.getvalue().encode("cp932"))
    return out.getvalue()


def apply_row(no, crop, dil="1000倍"):
    r = [""] * len(ff.APPLY_HEADER)
    r[0], r[1], r[3], r[5], r[9], r[19], r[20] = no, "殺菌剤", "テスト剤", crop, dil, "1", "3回以内"
    return r


class TestPage(unittest.TestCase):
    def test_コメントの中の古い日付とリンクは無視する(self):
        date, label, links = ff.parse_page(PAGE)
        self.assertEqual(date, "2026-11-18")
        self.assertEqual(label, "2026年11月18日登録反映分")
        self.assertEqual(links, {0: "datacsv/R0811180.zip", 1: "datacsv/R0811181.zip", 2: "datacsv/R0811182.zip"})

    def test_ページの日付とZIP名の日付が違えば失敗(self):
        with self.assertRaises(ff.FetchError):
            ff.parse_page(PAGE.replace("2026年11月18日", "2026年11月25日"))

    def test_ZIPが3つそろっていなければ失敗(self):
        with self.assertRaises(ff.FetchError):
            ff.parse_page(PAGE.replace('<a href="datacsv/R0811182.zip">適用部二</a>', ""))

    def test_反映日の表記が無ければ失敗(self):
        with self.assertRaises(ff.FetchError):
            ff.parse_page(PAGE.replace("登録反映分", "お知らせ"))


class TestCsv(unittest.TestCase):
    def setUp(self):
        self.saved = dict(ff.MIN_ROWS)
        ff.MIN_ROWS.update({0: 1, 1: 1, 2: 1})

    def tearDown(self):
        ff.MIN_ROWS.clear()
        ff.MIN_ROWS.update(self.saved)

    def test_正しいCSVは読める(self):
        blob = make_zip(ff.APPLY_HEADER, [apply_row("1", "ﾒﾛﾝ")])
        _, rows = ff.read_csv_from_zip(blob, 1, ff.APPLY_HEADER)
        self.assertEqual(rows[0][5], "ﾒﾛﾝ")

    def test_見出しが変わっていたら失敗(self):
        header = list(ff.APPLY_HEADER)
        header[5] = "作物"
        with self.assertRaises(ff.FetchError):
            ff.read_csv_from_zip(make_zip(header, [apply_row("1", "ﾒﾛﾝ")]), 1, ff.APPLY_HEADER)

    def test_列数のおかしい行があれば失敗(self):
        with self.assertRaises(ff.FetchError):
            ff.read_csv_from_zip(make_zip(ff.APPLY_HEADER, [apply_row("1", "ﾒﾛﾝ")[:-1]]), 1, ff.APPLY_HEADER)

    def test_行数が少なすぎれば失敗(self):
        ff.MIN_ROWS[1] = 5
        with self.assertRaises(ff.FetchError):
            ff.read_csv_from_zip(make_zip(ff.APPLY_HEADER, [apply_row("1", "ﾒﾛﾝ")]), 1, ff.APPLY_HEADER)

    def test_壊れたZIPは失敗(self):
        with self.assertRaises(ff.FetchError):
            ff.read_csv_from_zip(b"not a zip", 1, ff.APPLY_HEADER)


class TestCropMatch(unittest.TestCase):
    """作物名の完全一致による絞り込み（取得スクリプト側）"""

    def build(self, names):
        basic = [["1", "種類", "テスト剤", "会社", "成分A", "成分A", "10%", "1", "殺菌剤", "水和剤", "2020/1/1"]]
        applies = [apply_row("1", n) for n in names]
        return ff.build({"メロン": ["メロン", "野菜類"]}, basic, applies)

    def test_全角で設定しても半角の登録と一致する(self):
        products, crops, warnings = self.build(["ﾒﾛﾝ", "野菜類"])
        self.assertEqual(crops["メロン"]["一致した作物名と行数"], {"ﾒﾛﾝ": 1, "野菜類": 1})
        self.assertEqual(warnings, [])

    def test_除く_条件付き_部分一致の表記は採らない(self):
        names = ["うり科野菜(すいか､きゅうり､ﾒﾛﾝを除く)", "野菜類(ﾒﾛﾝを除く)", "ﾒﾛﾝ(施設栽培)", "漬物用ﾒﾛﾝ"]
        products, crops, warnings = self.build(names)
        self.assertEqual(crops["メロン"]["一致した作物名と行数"], {})
        self.assertEqual(crops["メロン"]["剤数"], 0)
        # 一致しなかった設定の表記は警告に残る
        self.assertEqual(len(warnings), 2)

    def test_一致した行だけが品目の適用表に入る(self):
        products, crops, _ = self.build(["ﾒﾛﾝ", "きゅうり", "野菜類"])
        cid = crops["メロン"]["ID"]
        self.assertEqual([r["作物名"] for r in products["1"]["適用"][cid]], ["ﾒﾛﾝ", "野菜類"])
        self.assertEqual(products["1"]["登録作物名"], ["ﾒﾛﾝ", "きゅうり", "野菜類"])

    def test_基本部に無い登録番号があれば失敗(self):
        basic = [["1", "種類", "テスト剤", "会社", "成分A", "成分A", "10%", "1", "殺菌剤", "水和剤", "2020/1/1"]]
        with self.assertRaises(ff.FetchError):
            ff.build({"メロン": ["ﾒﾛﾝ"]}, basic, [apply_row("2", "ﾒﾛﾝ")])


class TestSwap(unittest.TestCase):
    """データの入れ替えに失敗したとき、古いデータが元に戻ること"""

    def setUp(self):
        import tempfile
        self.tmp = tempfile.mkdtemp()
        self.saved = (ff.DATA_DIR, ff.FAMIC_DIR)
        ff.DATA_DIR = self.tmp
        ff.FAMIC_DIR = os.path.join(self.tmp, "famic")
        os.makedirs(ff.FAMIC_DIR)
        open(os.path.join(ff.FAMIC_DIR, "x.json"), "w").write("old")
        open(os.path.join(self.tmp, "meta.json"), "w").write("old-meta")
        self.new = os.path.join(self.tmp, "new")
        os.makedirs(self.new)
        open(os.path.join(self.new, "x.json"), "w").write("new")
        self.meta_tmp = os.path.join(self.tmp, ".meta_new.json")
        open(self.meta_tmp, "w").write("new-meta")

    def tearDown(self):
        import shutil
        ff.DATA_DIR, ff.FAMIC_DIR = self.saved
        shutil.rmtree(self.tmp, ignore_errors=True)

    def read(self, *p):
        return open(os.path.join(self.tmp, *p)).read()

    def test_成功すれば新しいデータになる(self):
        ff.swap_in(self.new, os.path.join(self.tmp, ".old"), self.meta_tmp)
        self.assertEqual(self.read("famic", "x.json"), "new")
        self.assertEqual(self.read("meta.json"), "new-meta")

    def test_metaの置き換えに失敗したら古いデータに戻す(self):
        from unittest import mock
        with mock.patch.object(ff.os, "replace", side_effect=OSError("書き込み失敗")):
            with self.assertRaises(OSError):
                ff.swap_in(self.new, os.path.join(self.tmp, ".old"), self.meta_tmp)
        self.assertEqual(self.read("famic", "x.json"), "old")
        self.assertEqual(self.read("meta.json"), "old-meta")
        self.assertEqual(self.read("new", "x.json"), "new")  # 新しいデータは後片付け用の場所に戻る


@unittest.skipIf(fr is None, "openpyxl が無いため RAC のテストを飛ばす")
class TestRac(unittest.TestCase):
    def test_コードの書き方の読み取り(self):
        self.assertEqual(fr.parse_code("4A"), {"部品": [{"コード": "4A", "区分": None}]})
        self.assertEqual(fr.parse_code("8F(I*), M2(F*)")["部品"],
                         [{"コード": "8F", "区分": "IRAC"}, {"コード": "M2", "区分": "FRAC"}])
        self.assertIn("対象外", fr.parse_code("「-(生)」"))
        with self.assertRaises(fr.FetchError):
            fr.parse_code("4A, 5")  # 印の無い複数コードは想定外

    def test_区分は確実なときだけ付ける(self):
        products = [
            {"登録番号": "1", "用途": "殺菌剤", "成分": [("A", "11")]},
            {"登録番号": "2", "用途": "殺虫殺菌剤", "成分": [("A", "11"), ("B", "28")]},
            {"登録番号": "3", "用途": "殺虫剤", "成分": [("B", "28")]},
            {"登録番号": "4", "用途": "殺菌剤", "成分": [("B", "28")]},  # Bは殺虫剤と殺菌剤にまたがる
            {"登録番号": "5", "用途": "殺菌剤", "成分": [("C", "1"), ("D", "M5")]},
            {"登録番号": "6", "用途": "殺菌剤", "成分": [("C", "2")]},  # Cは剤によってコードが違う
        ]
        out, stats = fr.build(products)
        self.assertEqual(out["A"]["状態"], "区分あり")
        self.assertEqual(out["A"]["コード"][0]["区分"], "FRAC")
        self.assertEqual(out["B"]["状態"], "区分要確認")
        self.assertEqual(out["C"]["状態"], "要確認")
        self.assertEqual(stats["コード食い違い"], 1)

    def test_ページのリンクと版(self):
        html = '<a href="/assets/file/labo/mechanism/mechanism_rac.xlsx" class="link">RACコード検索表（2025年6月版）</a>'
        url, label = fr.find_link(html)
        self.assertTrue(url.startswith("https://www.croplifejapan.org/"))
        self.assertEqual(label, "RACコード検索表（2025年6月版）")
        with self.assertRaises(fr.FetchError):
            fr.find_link("<p>リンクなし</p>")


if __name__ == "__main__":
    unittest.main()
