#!/usr/bin/env bash
# ============================================================
#   🎵 MusicFlow v4.0.0-OLEDPro Startup Script (macOS / Linux)
# ============================================================

cd "$(dirname "$0")"

echo "============================================================"
echo "  🎵  MusicFlow v4.0.0-OLEDPro — Premium Music Player"
echo "============================================================"
echo ""

if ! command -v node &> /dev/null; then
    echo "[ERROR] Node.js is not installed or not in PATH!"
    echo "Please download and install Node.js (LTS version) from: https://nodejs.org/"
    exit 1
fi

if [ ! -d "node_modules" ]; then
    echo "[INFO] First time setup: Installing dependencies..."
    npm install --omit=dev
    if [ $? -ne 0 ]; then
        echo "[ERROR] npm install encountered an error."
        exit 1
    fi
fi

PORT_TO_OPEN="${PORT:-3000}"
if [ -f "data/runtime.json" ]; then
    PARSED_PORT=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('data/runtime.json','utf8')).port||'')}catch{}" 2>/dev/null)
    if [ -n "$PARSED_PORT" ]; then PORT_TO_OPEN="$PARSED_PORT"; fi
fi

echo "[INFO] Opening MusicFlow on port $PORT_TO_OPEN..."
if command -v xdg-open &> /dev/null; then
    xdg-open "http://localhost:$PORT_TO_OPEN" &
elif command -v open &> /dev/null; then
    open "http://localhost:$PORT_TO_OPEN" &
fi

node server.js
