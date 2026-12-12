#!/bin/sh
cd "$(dirname "$0")/.."
touch data/web.stop
pkill -TERM -f 'src/web/server\.ts' || true
echo "web stop requested"
