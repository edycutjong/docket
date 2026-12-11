#!/bin/sh
# Launch the 6 h kill recorder detached so it outlives the session that started it.
# Key is read from ~/.config/coingecko/coingecko.env at launch (never stored in the repo).
# A re-launch resumes the same window (evidence/killtest/state.json).
set -e
cd "$(dirname "$0")/.."
set -a; . "$HOME/.config/coingecko/coingecko.env"; set +a
mkdir -p evidence/killtest
nohup caffeinate -is ./node_modules/.bin/tsx scripts/killtest.ts >> evidence/killtest/stdout.log 2>&1 &
echo $! > evidence/killtest/launcher.pid
echo "launched pid $(cat evidence/killtest/launcher.pid)"
