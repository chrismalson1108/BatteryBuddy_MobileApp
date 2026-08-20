#!/usr/bin/env bash
# Build / flash / monitor the BatteryBuddy firmware.
#
#   ./build.sh              build
#   ./build.sh flash        build, flash, then open the serial monitor
#   ./build.sh monitor      just open the monitor
#   ./build.sh clean        wipe the build directory
#
# This wrapper exists because of one trap: ESP-IDF derives its Python venv name
# from whatever `python3` resolves to. This machine's ESP-IDF 5.4.1 venv was
# built against Python 3.9, and system Python has since moved to 3.14, so
# export.sh looks for "idf5.4_py3.14_env", does not find it, and tells you to
# re-run the installer. Pointing IDF_PYTHON_ENV_PATH at the venv that actually
# exists fixes it without reinstalling anything.
set -euo pipefail

IDF_DIR="${IDF_DIR:-$HOME/esp/v5.4.1/esp-idf}"
[ -f "$IDF_DIR/export.sh" ] || { echo "ESP-IDF not found at $IDF_DIR (set IDF_DIR)"; exit 1; }

# Pick the newest venv that is actually on disk, whatever Python built it.
if [ -z "${IDF_PYTHON_ENV_PATH:-}" ]; then
  for env in "$HOME/.espressif/python_env"/idf*_env; do
    [ -x "$env/bin/python" ] && IDF_PYTHON_ENV_PATH="$env"
  done
  export IDF_PYTHON_ENV_PATH
fi
echo "Using Python env: ${IDF_PYTHON_ENV_PATH:-<default>}"

# shellcheck disable=SC1090
source "$IDF_DIR/export.sh" > /dev/null

cd "$(dirname "$0")"
case "${1:-build}" in
  clean)   idf.py fullclean ;;
  monitor) idf.py monitor ;;
  flash)   idf.py build && idf.py flash monitor ;;
  *)       idf.py build ;;
esac
