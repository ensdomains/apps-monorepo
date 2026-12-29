#!/usr/bin/env bash
# Shared helpers for the verify-explorer scripts. Sourced, never run on its own.

set -euo pipefail
# Everything the scripts write (run folders, evidence, logs) is readable by its owner only.
umask 077

VE_SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
VE_SKILL="$(dirname "$VE_SCRIPTS")"
VE_CHECKOUT="$(git -C "$VE_SCRIPTS" rev-parse --show-toplevel)"
VE_APP="$VE_CHECKOUT/apps/portal"
VE_HOME="${VERIFY_EXPLORER_HOME:-/tmp/verify-explorer}"
mkdir -p "$VE_HOME"
VE_HOME="$(cd "$VE_HOME" && pwd -P)"
VE_PORTS="${VERIFY_EXPLORER_PORTS:-26600-26649}"

if [[ ! $VE_PORTS =~ ^([0-9]+)-([0-9]+)$ ]]; then
  echo "verify-explorer: VERIFY_EXPLORER_PORTS must look like 26600-26649, got '$VE_PORTS'" >&2
  exit 2
fi
VE_PORT_LO=${BASH_REMATCH[1]}
VE_PORT_HI=${BASH_REMATCH[2]}
if ((VE_PORT_LO < 1024 || VE_PORT_HI > 65535 || VE_PORT_HI < VE_PORT_LO)); then
  echo "verify-explorer: VERIFY_EXPLORER_PORTS '$VE_PORTS' must be a range between 1024 and 65535" >&2
  exit 2
fi

ve_die() {
  echo "verify-explorer: $*" >&2
  exit 2
}

ve_now() { date -u +%Y%m%dT%H%M%SZ; }
ve_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }
ve_ms() { perl -MTime::HiRes=time -e 'printf "%d", time() * 1000'; }

ve_in_range() { [[ $1 =~ ^[0-9]+$ ]] && (($1 >= VE_PORT_LO && $1 <= VE_PORT_HI)); }

# ve_json_get FILE KEY: prints the value at a dotted KEY ('' when missing; arrays space-separated).
ve_json_get() {
  node -e '
    const fs = require("node:fs")
    let v = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    for (const k of process.argv[2].split(".")) v = v == null ? undefined : v[k]
    if (v === undefined || v === null) process.exit(0)
    process.stdout.write(Array.isArray(v) ? v.join(" ") : typeof v === "object" ? JSON.stringify(v) : String(v))
  ' "$1" "$2"
}


ve_alive() { [[ -n ${1:-} ]] && kill -0 "$1" 2>/dev/null; }

# Pids listening on port $1.
ve_port_pids() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u || true
}


# Resolve and validate a RUN_DIR argument; prints the absolute path.
ve_run_dir() {
  local d=${1:-}
  [[ -n $d ]] || ve_die "missing RUN_DIR"
  [[ -f $d/run.json ]] || ve_die "no run.json in '$d'"
  (cd "$d" && pwd -P)
}
