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

# First port of the OS ephemeral range: ports the OS picks for a listen on port 0 start here.
ve_ephemeral_first() {
  if [[ -r /proc/sys/net/ipv4/ip_local_port_range ]]; then
    awk '{ print $1 }' /proc/sys/net/ipv4/ip_local_port_range
  else
    sysctl -n net.inet.ip.portrange.first
  fi
}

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

# ve_json_set FILE KEY=VALUE...: sets top-level or dotted keys. VALUE is parsed as JSON when it parses, else kept as a string.
ve_json_set() {
  local file=$1
  shift
  node -e '
    const fs = require("node:fs")
    const file = process.argv[1]
    const j = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}
    for (const pair of process.argv.slice(2)) {
      const i = pair.indexOf("=")
      const keys = pair.slice(0, i).split(".")
      const raw = pair.slice(i + 1)
      let val
      try { val = JSON.parse(raw) } catch { val = raw }
      let o = j
      for (const k of keys.slice(0, -1)) o = o[k] ??= {}
      o[keys.at(-1)] = val
    }
    fs.writeFileSync(file + ".tmp", JSON.stringify(j, null, 2) + "\n")
    fs.renameSync(file + ".tmp", file)
  ' "$file" "$@"
}

ve_alive() { [[ -n ${1:-} ]] && kill -0 "$1" 2>/dev/null; }

ve_cmdline() { ps -o command= -p "$1" 2>/dev/null || true; }

# Pid and every descendant of it, one per line.
ve_tree() {
  local root=$1
  ps -ax -o pid=,ppid= | awk -v root="$root" '
    { parent[$1] = $2; pids[NR] = $1 }
    END {
      keep[root] = 1; print root
      changed = 1
      while (changed) {
        changed = 0
        for (i in pids) { p = pids[i]; if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; print p; changed = 1 } }
      }
    }'
}

# TCP listeners of the given pids, one "pid command host:port" per line.
ve_listeners() {
  local pids
  pids=$(echo "$@" | tr ' \n' ',,' | sed 's/,,*/,/g; s/^,//; s/,$//')
  [[ -n $pids ]] || return 0
  lsof -nP -a -p "$pids" -iTCP -sTCP:LISTEN -F pcn 2>/dev/null | awk '
    /^p/ { pid = substr($0, 2) }
    /^c/ { cmd = substr($0, 2) }
    /^n/ { print pid, cmd, substr($0, 2) }'
}

# Pids listening on port $1.
ve_port_pids() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u || true
}

# Fingerprint of the working tree: status, tracked diff, untracked file contents. The skill itself is left out.
ve_fingerprint() {
  local ex1=":(exclude).agents/skills/verify-explorer" ex2=":(exclude).claude/skills/verify-explorer"
  {
    git -C "$VE_CHECKOUT" status --porcelain=v1 --untracked-files=all -- . "$ex1" "$ex2"
    git -C "$VE_CHECKOUT" diff HEAD -- . "$ex1" "$ex2"
    git -C "$VE_CHECKOUT" ls-files --others --exclude-standard -z -- . "$ex1" "$ex2" |
      (cd "$VE_CHECKOUT" && xargs -0 shasum -a 256 2>/dev/null) || true
  } | shasum -a 256 | cut -c1-16
}

# mkdir-based lock with stale-holder recovery. ve_lock NAME / ve_unlock NAME.
ve_lock() {
  local dir="$VE_HOME/locks/$1.lock" waited=0 holder
  mkdir -p "$VE_HOME/locks"
  until mkdir "$dir" 2>/dev/null; do
    holder=$(cat "$dir.pid" 2>/dev/null || true)
    if [[ -n $holder ]] && ! ve_alive "$holder"; then
      rm -f "$dir.pid"
      rmdir "$dir" 2>/dev/null || true
      continue
    fi
    ((waited++ < 600)) || ve_die "lock '$1' held by pid ${holder:-unknown} for over 10 minutes"
    sleep 1
  done
  echo $$ >"$dir.pid"
}

ve_unlock() {
  local dir="$VE_HOME/locks/$1.lock"
  rm -f "$dir.pid"
  rmdir "$dir" 2>/dev/null || true
}

# A run is live when its server pid is alive, or when it is still starting and its launcher is alive.
ve_run_live() {
  local run_json=$1/run.json status
  [[ -f $run_json ]] || return 1
  status=$(ve_json_get "$run_json" status)
  case $status in
  running)
    if [[ $(ve_json_get "$run_json" noApp) == true ]]; then
      # A stack without the app is live while its chain answers.
      curl -fsS -m 3 -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' \
        "http://127.0.0.1:$(ve_json_get "$run_json" stack.anvilPort)" >/dev/null 2>&1
    else
      ve_alive "$(ve_json_get "$run_json" pid)"
    fi
    ;;
  starting) ve_alive "$(ve_json_get "$run_json" launcherPid)" || ve_alive "$(ve_json_get "$run_json" pid)" ;;
  *) return 1 ;;
  esac
}

# Run dirs of this checkout that are not marked stopped.
ve_open_runs() {
  local d
  for d in "$VE_HOME"/runs/*/; do
    d=${d%/}
    [[ -f $d/run.json ]] || continue
    [[ $(ve_json_get "$d/run.json" checkout) == "$VE_CHECKOUT" ]] || continue
    [[ $(ve_json_get "$d/run.json" status) == stopped ]] && continue
    echo "$d"
  done
}

# Resolve and validate a RUN_DIR argument; prints the absolute path.
ve_run_dir() {
  local d=${1:-}
  [[ -n $d ]] || ve_die "missing RUN_DIR"
  [[ -f $d/run.json ]] || ve_die "no run.json in '$d'"
  (cd "$d" && pwd -P)
}

# Starts and closes the Chromium that drive.mjs will use (VERIFY_EXPLORER_CHROMIUM, else the build the
# e2e workspace's Playwright expects). Prints nothing when it starts, else the sentence to act on.
ve_browser_problem() {
  node -e '
    const { createRequire } = require("node:module")
    const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
    const { chromium } = createRequire(process.argv[1])("@playwright/test")
    const executablePath = process.env.VERIFY_EXPLORER_CHROMIUM || undefined
    chromium.launch({ headless: true, executablePath }).then((b) => b.close(), (error) => {
      const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright")
      const installed = (fs.existsSync(root) ? fs.readdirSync(root) : []).filter((d) => d.startsWith("chromium"))
      const shells = installed.filter((d) => d.startsWith("chromium_headless_shell-")).flatMap((d) =>
        fs.readdirSync(path.join(root, d)).filter((s) => s.startsWith("chrome-headless-shell-")).map((s) => path.join(root, d, s, "chrome-headless-shell")))
      console.log(`no browser for drive.mjs (${executablePath ? `VERIFY_EXPLORER_CHROMIUM=${executablePath}` : "the build Playwright expects"}): ${String(error.message).split("\n")[0]}. ` +
        `Installed under ${root}: ${installed.join(", ") || "none"}. ` +
        (shells.length ? `Set VERIFY_EXPLORER_CHROMIUM=${shells[0]} and launch again.` : "Ask the owner for a browser; this skill installs nothing."))
    })' "$VE_CHECKOUT/e2e/package.json" 2>&1
}

# Puts apps/portal/.wrangler back the way it was before a preview build (vite build writes .wrangler/deploy/config.json there).
ve_restore_build_state() {
  local run_dir=$1 run_json=$1/run.json
  [[ $(ve_json_get "$run_json" buildRestore.pending) == true ]] || return 0
  local wdir="$VE_APP/.wrangler" ddir="$VE_APP/.wrangler/deploy" cfg="$VE_APP/.wrangler/deploy/config.json"
  if [[ $(ve_json_get "$run_json" buildRestore.configExisted) == true ]]; then
    cp "$run_dir/wrangler-deploy-config.before.json" "$cfg"
  else
    rm -f "$cfg"
    if [[ $(ve_json_get "$run_json" buildRestore.deployDirExisted) != true && -d $ddir ]]; then
      rmdir "$ddir" 2>/dev/null || echo "verify-explorer: $ddir is not empty after the build: $(ls -A "$ddir" | tr '\n' ' ')" >&2
    fi
    if [[ $(ve_json_get "$run_json" buildRestore.wranglerDirExisted) != true && -d $wdir ]]; then
      rmdir "$wdir" 2>/dev/null || echo "verify-explorer: $wdir is not empty after the build: $(ls -A "$wdir" | tr '\n' ' ')" >&2
    fi
  fi
  ve_json_set "$run_json" buildRestore.pending=false
}
