#!/bin/sh
# Launch the Docket worker detached on this machine (used while no host is confirmed — HUMAN-TODO 6).
# Keys are read from ~/.config/{coingecko,docket} at launch (never stored in the repo).
# On a VPS use the systemd unit in deploy/docket-worker.service instead.
set -e
cd "$(dirname "$0")/.."
set -a; . "$HOME/.config/coingecko/coingecko.env"; [ -f "$HOME/.config/docket/llm.env" ] && . "$HOME/.config/docket/llm.env"; set +a
mkdir -p data
if [ -f data/worker.pid ] && kill -0 "$(cat data/worker.pid)" 2>/dev/null; then echo "already running pid $(cat data/worker.pid)"; exit 0; fi
nohup caffeinate -is ./node_modules/.bin/tsx src/worker/main.ts >> data/worker-stdout.log 2>&1 &
echo $! > data/worker.pid
echo "launched pid $(cat data/worker.pid)"
