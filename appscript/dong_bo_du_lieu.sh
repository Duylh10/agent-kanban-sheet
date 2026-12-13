#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cp chung/du_lieu.gs api/du_lieu.gs
cp chung/du_lieu.gs ui/du_lieu.gs

# Nếu có file sheet_id.local (đã gitignore), tự sinh api/sheet_id.gs và ui/sheet_id.gs (cũng đã gitignore)
# để clasp push lên Google mà không làm bẩn file chung/du_lieu.gs đang được Git theo dõi.
if [[ -f "../sheet_id.local" ]]; then
  SID="$(tr -d '[:space:]' < ../sheet_id.local)"
  if [[ -n "$SID" ]]; then
    printf 'var LOCAL_SHEET_ID = "%s";\n' "$SID" > api/sheet_id.gs
    printf 'var LOCAL_SHEET_ID = "%s";\n' "$SID" > ui/sheet_id.gs
    echo "Đã tạo api/sheet_id.gs và ui/sheet_id.gs từ sheet_id.local (gitignore)"
  fi
fi

echo "Đã đồng bộ chung/du_lieu.gs -> api/du_lieu.gs và ui/du_lieu.gs"
