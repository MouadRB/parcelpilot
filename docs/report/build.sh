#!/usr/bin/env bash
# Renders every report in src/ to PDF with headless Chromium: ./docs/report/build.sh
set -euo pipefail
cd "$(dirname "$0")"
for html in src/p*.html; do
  name=$(basename "${html%.html}")
  chromium --headless=new --disable-gpu --no-pdf-header-footer --virtual-time-budget=8000 \
    --print-to-pdf="$PWD/$name.pdf" "file://$PWD/$html" >/dev/null 2>&1
  echo "built $name.pdf ($(pdfinfo "$name.pdf" | awk '/^Pages/ {print $2}') pages)"
done
