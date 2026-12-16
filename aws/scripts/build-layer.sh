#!/usr/bin/env bash
# Builds the Lambda layer (yfinance + pandas + numpy) WITHOUT Docker.
#
# pip downloads prebuilt manylinux wheels for Lambda's platform (Linux x86_64,
# CPython 3.13) instead of building for the host Mac. --only-binary guarantees
# nothing gets compiled locally for the wrong OS.
#
# Both platform tags are allowed: Lambda's python3.13 runtime is Amazon Linux
# 2023 (glibc 2.34), so manylinux_2_28 wheels are compatible. Without that tag
# pip falls back to older pandas/numpy (manylinux2014-only), i.e. not the
# versions the tools were tested against.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT=build/layer/python
rm -rf build/layer
mkdir -p "$OUT"

python3 -m pip install \
  --quiet \
  --platform manylinux_2_28_x86_64 \
  --platform manylinux2014_x86_64 \
  --implementation cp \
  --python-version 3.13 \
  --only-binary=:all: \
  --target "$OUT" \
  -r lambda/requirements.txt

# Trim things Lambda never loads, to stay well under the 250 MB unzipped limit.
find "$OUT" -type d \( -name "__pycache__" -o -name "tests" -o -name "test" \) -prune -exec rm -rf {} +
find "$OUT" -name "*.pyi" -delete

du -sh build/layer
