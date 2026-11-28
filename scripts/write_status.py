#!/usr/bin/env python3
"""自動更新の実行記録を data/update_status.json に書く（GitHub Actions から呼ぶ）。

使い方: python3 scripts/write_status.py <FAMICの結果> <RACの結果>
  結果は GitHub Actions の steps.<id>.outcome（success / failure / skipped など）。

目的:
  - 実行のたびに必ず1つファイルが変わるので、毎週コミットが残る。
    （GitHubは60日間リポジトリに動きが無いと定期実行を止めるため、その対策）
  - 失敗したときでも、どちらが失敗したかが記録に残る。データ本体は失敗時に変わらない。
"""
import json
import os
import sys
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH = os.path.join(ROOT, "data", "update_status.json")
LABEL = {"success": "成功", "failure": "失敗（前回のデータのまま）", "skipped": "未実行", "cancelled": "中止"}

famic, rac = (sys.argv[1:3] + ["", ""])[:2]
status = {
    "最終実行日時": datetime.now(timezone(timedelta(hours=9))).isoformat(timespec="seconds"),
    "FAMIC登録データ": LABEL.get(famic, famic or "不明"),
    "RACコード表": LABEL.get(rac, rac or "不明"),
    "実行": os.environ.get("GITHUB_SERVER_URL", "") and
            f'{os.environ["GITHUB_SERVER_URL"]}/{os.environ.get("GITHUB_REPOSITORY", "")}/actions/runs/{os.environ.get("GITHUB_RUN_ID", "")}',
}
os.makedirs(os.path.dirname(PATH), exist_ok=True)
with open(PATH, "w", encoding="utf-8") as f:
    json.dump(status, f, ensure_ascii=False, indent=1)
    f.write("\n")
print(json.dumps(status, ensure_ascii=False))
