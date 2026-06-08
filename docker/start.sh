#!/bin/bash
set -e

echo "[start.sh] Starting Xvfb..."
Xvfb :99 -screen 0 1280x800x24 -ac +extension GLX +render -noreset &
XVFB_PID=$!

# Wait for Xvfb to be ready
sleep 2

echo "[start.sh] Starting Chrome..."
google-chrome-stable \
    --display=:99 \
    --no-sandbox \
    --disable-dev-shm-usage \
    --disable-gpu \
    --disable-software-rasterizer \
    --window-size=1280,800 \
    --window-position=0,0 \
    --no-first-run \
    --disable-extensions \
    --disable-default-apps \
    --disable-translate \
    --disable-features=TranslateUI \
    "https://www.google.com" &
CHROME_PID=$!

sleep 2

echo "[start.sh] Starting x11vnc..."
x11vnc \
    -display :99 \
    -nopw \
    -listen 0.0.0.0 \
    -rfbport 5900 \
    -xkb \
    -forever \
    -shared \
    -noxrecord \
    -noxfixes \
    -noxdamage \
    -bg \
    -quiet \
    -o /var/log/x11vnc.log

sleep 1

echo "[start.sh] Starting websockify with noVNC..."
# /usr/share/novnc is where the novnc package installs the web UI
websockify \
    --web /usr/share/novnc \
    --heartbeat 30 \
    0.0.0.0:6080 \
    localhost:5900 &
WS_PID=$!

echo "[start.sh] All services started."
echo "  Xvfb   PID: $XVFB_PID"
echo "  Chrome PID: $CHROME_PID"
echo "  WS     PID: $WS_PID"
echo "  noVNC UI available at port 6080"

# Keep alive — restart websockify if it dies
wait $WS_PID || true
wait $XVFB_PID
