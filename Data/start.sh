#!/usr/bin/env bash
# ImmersiveLyrico+ launcher for Linux (and macOS, where the Linux reader does not apply yet).
# Run once with:  chmod +x start.sh   then   ./start.sh

cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
    echo "Python 3 is needed. Install it with your package manager, e.g.:"
    echo "  sudo apt install python3 python3-venv"
    exit 1
fi

VENV="Data/venv"
if [ ! -d "$VENV" ]; then
    echo "Setting up Python (first run only)..."
    if ! python3 -m venv "$VENV"; then
        echo "Could not create the environment. On Debian/Ubuntu run: sudo apt install python3-venv"
        exit 1
    fi
fi

echo "Installing the packages this app needs (only changes when requirements change)..."
"$VENV/bin/python" -m pip install --quiet --upgrade pip
if ! "$VENV/bin/python" -m pip install --quiet -r "Data/requirements.txt"; then
    echo "Installation failed. Check your internet connection and the messages above."
    exit 1
fi

echo ""
echo "Starting ImmersiveLyrico+. Open http://127.0.0.1:8765/ in your browser."
echo "Press Ctrl+C here to stop."
echo ""

# Open the page in the default browser once the bridge has had a moment to start.
( sleep 2; if command -v xdg-open >/dev/null 2>&1; then xdg-open "http://127.0.0.1:8765/" >/dev/null 2>&1; elif command -v open >/dev/null 2>&1; then open "http://127.0.0.1:8765/"; fi ) &

exec "$VENV/bin/python" "Code/bridge.py"
