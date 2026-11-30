#!/usr/bin/env bash
# Runs the named language-fault cases one after another on the isolated display, under a memory limit.
# usage: lsp-faults-run.sh <pass> <name>...     (FAULT_OFFLINE=1 runs them without a network)
set -u
cd "$(dirname "$0")/.."
export FAULT_OUT="${FAULT_OUT:-$(cd ../.. && pwd)/target/validation/lsp-faults-2026-11-30}"
export FAULT_PASS="$1"; shift
offline=(); [ "${FAULT_OFFLINE:-}" = 1 ] && offline=(bwrap --dev-bind / / --unshare-net --)
for name in "$@"; do
  echo "=== $name ($FAULT_PASS) $(date +%H:%M:%S) avail=$(free -m | awk 'NR==2{print $7}')M"
  systemd-run --user --scope -q -p MemoryMax=5500M -p MemorySwapMax=0 "${offline[@]}" bash scripts/with-isolated-display.sh npx playwright test --config .probe/playwright.config.ts lsp-faults -g "fault $name\$" 2>&1 | grep -v "dbus\|xdg-desktop\|MESA\|^$" | grep "passed\|failed\|Error\|^\[" | cut -c1-2800
done
echo "=== done $(date +%H:%M:%S)"
