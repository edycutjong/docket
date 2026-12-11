#!/bin/sh
# Stop the supervised worker gracefully (SIGTERM → the loop finishes its tick, writes a heartbeat, logs STOP).
cd "$(dirname "$0")/.."
touch data/worker.stop
pkill -TERM -f 'tsx src/worker/main.ts' || true
echo "stop requested"
