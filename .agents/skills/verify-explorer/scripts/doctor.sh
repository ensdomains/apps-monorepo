#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/doctor.sh RUN_DIR [--quick]
# Read-only health check of one run. Exit 0 only when every check passes.
# Writes its report to RUN_DIR/evidence/doctor-<time>.txt and prints DOCTOR_LOG=<path> last.
source "$(dirname "$0")/lib.sh"

run_dir=$(ve_run_dir "${1:-}")
quick=false
[[ ${2:-} == --quick ]] && quick=true
run_json="$run_dir/run.json"
mkdir -p "$run_dir/evidence"
log="$run_dir/evidence/doctor-$(ve_now).txt"
n=2
while [[ -e $log ]]; do
  log="$run_dir/evidence/doctor-$(ve_now)-$n.txt"
  n=$((n + 1))
done
failures=0

report() { echo "$*" | tee -a "$log"; }
pass() { report "PASS  $*"; }
bad() {
  report "FAIL  $*"
  failures=$((failures + 1))
}
info() { report "INFO  $*"; }

mode=$(ve_json_get "$run_json" mode)
port=$(ve_json_get "$run_json" port)
pid=$(ve_json_get "$run_json" pid)
ephemeral=$(ve_ephemeral_first)
report "doctor $(ve_iso) run $(basename "$run_dir") mode $mode port $port pid ${pid:-none}"

# 1. The run belongs to this checkout.
if [[ $(ve_json_get "$run_json" checkout) == "$VE_CHECKOUT" ]]; then
  pass "run.json present and recorded for this checkout"
else
  bad "run.json is for checkout $(ve_json_get "$run_json" checkout), not $VE_CHECKOUT"
fi

no_app=$(ve_json_get "$run_json" noApp)
if [[ $no_app == true ]]; then
  info "stack --no-app: no server; checks 2 to 8 do not apply"
else
# 2. The recorded server process is alive and is the run's vite.
cmd=$(ve_cmdline "$pid")
want="vite/bin/vite.js"
[[ $mode == preview ]] && want="vite/bin/vite.js preview"
if ! ve_alive "$pid"; then
  bad "server pid ${pid:-none} is not alive"
elif [[ $mode != preview && $cmd == *" preview "* ]]; then
  bad "pid $pid runs vite preview but the run is $mode: $cmd"
elif [[ $cmd == *"$want"* && $cmd == *"--port $port"* ]]; then
  pass "server pid $pid alive: $cmd"
else
  bad "pid $pid command line does not match a $mode run on port $port: $cmd"
fi

# 3. The run's process owns its port.
owners=$(ve_port_pids "$port" | tr '\n' ' ')
if [[ " $owners " == *" $pid "* ]]; then
  pass "port $port is held by pid $pid"
else
  bad "port $port is held by '${owners:-nobody}', not pid $pid"
fi

# 4. Every listener of the process tree is on loopback; the only one inside the range is the
#    run's port; every other one is an OS-picked port at or above the ephemeral range start.
tree=$(ve_tree "$pid" | tr '\n' ' ')
stray=0
while read -r lpid lcmd addr; do
  [[ -n ${lpid:-} ]] || continue
  host=${addr%:*}
  lport=${addr##*:}
  if [[ $host != 127.* && $host != "[::1]" ]]; then
    bad "listener $lcmd pid $lpid $addr is not bound to loopback"
    stray=1
  elif ((lport == port)); then
    info "listener $lcmd pid $lpid $addr (the run's port)"
  elif ve_in_range "$lport"; then
    bad "listener $lcmd pid $lpid $addr is inside $VE_PORTS but is not the run's port $port"
    stray=1
  elif ((lport >= ephemeral)); then
    info "listener $lcmd pid $lpid $addr (OS-picked, ephemeral range starts at $ephemeral)"
  else
    bad "listener $lcmd pid $lpid $addr is a fixed port outside $VE_PORTS and below the ephemeral range ($ephemeral)"
    stray=1
  fi
done < <(ve_alive "$pid" && ve_listeners $tree)
((stray == 0)) && pass "listeners of the process tree ($tree): loopback only, $port is the only one in $VE_PORTS, the rest are OS-picked"

# 5. HEAD and working tree against launch.
head_now=$(git -C "$VE_CHECKOUT" rev-parse HEAD)
fp_now=$(ve_fingerprint)
head_then=$(ve_json_get "$run_json" head)
fp_then=$(ve_json_get "$run_json" fingerprint)
if [[ $head_now == "$head_then" && $fp_now == "$fp_then" ]]; then
  pass "HEAD $head_now and tree fingerprint $fp_now match launch"
elif [[ $mode == preview ]]; then
  bad "STALE: the preview build is from HEAD $head_then tree $fp_then, the checkout is now HEAD $head_now tree $fp_now; relaunch"
else
  info "tree changed since launch (HEAD $head_then -> $head_now, tree $fp_then -> $fp_now); dev serves the current files"
fi

# 6. The home page is the Explorer.
body=$(curl -s -m 30 -H 'Accept: text/html' -w '\n%{http_code}' "http://localhost:$port/" || true)
code=${body##*$'\n'}
if [[ $code == 200 && $body == *"<title>ENS Explorer App</title>"* ]]; then
  pass "GET / is 200 with <title>ENS Explorer App</title>"
else
  bad "GET / returned $code without the Explorer title"
fi

# 7. Preview only: the Worker answers its own routes.
if [[ $mode == preview ]]; then
  og=$(curl -s -o /dev/null -m 30 -w '%{http_code} %{content_type}' "http://localhost:$port/og/default.png" || true)
  if [[ $og == "200 image/png" ]]; then
    pass "GET /og/default.png is 200 image/png"
  else
    bad "GET /og/default.png returned '$og'"
  fi
  if [[ $body == *'<meta property="og:image"'* ]]; then
    pass "page HTML carries the injected og:image meta tag"
  else
    bad "page HTML has no injected og:image meta tag"
  fi
fi

fi

# 9 to 14. Stack only: the run's own copy of the e2e stack.
if [[ $mode == stack ]]; then
  source "$VE_SCRIPTS/stack-lib.sh"
  ve_stack_load "$run_dir"
  problem=$(ve_engine_problem)
  if [[ -n $problem ]]; then
    bad "$problem; stack checks skipped"
  else
    info "stack project $VE_PROJECT on $(ve_engine_label), bigname image $VE_IMAGE"
    # 9. Every service: one container with the run's label, running (healthy where it has a
    #    health check); the one-shot services exited 0.
    stack_ok=1
    for service in $VE_STACK_RUNNING; do
      cid=$(ve_container "$service")
      if [[ -z $cid ]]; then
        bad "stack: no $service container with label $VE_LABEL=$VE_RUN_ID"
        stack_ok=0
        continue
      fi
      read -r state health restarts < <(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' "$cid")
      if [[ $state != running || ($health != none && $health != healthy) ]]; then
        bad "stack: $service is $state (health $health, restarts $restarts)"
        stack_ok=0
      elif ((restarts > 0)); then
        info "stack: $service running after $restarts restart(s)"
      fi
    done
    for service in $VE_STACK_ONESHOT; do
      cid=$(ve_container "$service")
      exit_code=$([[ -n $cid ]] && docker inspect -f '{{.State.ExitCode}} {{.State.Status}}' "$cid" || echo "missing")
      if [[ $exit_code != "0 exited" ]]; then
        bad "stack: one-shot $service is '$exit_code', not '0 exited'"
        stack_ok=0
      fi
    done
    ((stack_ok == 1)) && pass "stack: $VE_STACK_RUNNING running with the run's label; $VE_STACK_ONESHOT exited 0"

    # 10. Published ports: Anvil and the bigname API on 127.0.0.1 at the run's ports, nothing else.
    published=$(docker ps -a --filter "label=com.docker.compose.project=$VE_PROJECT" \
      --format '{{.Label "com.docker.compose.service"}} {{.Ports}}' |
      awk '{ service = $1; $1 = ""; n = split($0, list, ","); for (i = 1; i <= n; i++) if (list[i] ~ /->/) { gsub(/^ +| +$/, "", list[i]); print service, list[i] } }' | sort)
    want_ports=$(printf '%s\n' "anvil 127.0.0.1:$VE_ANVIL_PORT->8545/tcp" "bigname-api 127.0.0.1:$VE_API_PORT->3000/tcp" | sort)
    if [[ $published == "$want_ports" ]]; then
      pass "stack: published ports are only $(echo "$published" | tr '\n' ';' | sed 's/;$//')"
    else
      bad "stack: published ports are '$(echo "$published" | tr '\n' ';')', not '$(echo "$want_ports" | tr '\n' ';')'"
    fi

    # 11. The networks are the project's own (<project>_e2e, and <project>_default for the cache
    #     init), and only the project's containers are on them.
    strangers=0
    for network in "${VE_PROJECT}_e2e" "${VE_PROJECT}_default"; do
      for cid in $(docker network inspect -f '{{range $id, $c := .Containers}}{{$id}} {{end}}' "$network" 2>/dev/null); do
        [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$cid" 2>/dev/null) == "$VE_PROJECT" ]] || strangers=$((strangers + 1))
      done
    done
    if docker network inspect "${VE_PROJECT}_e2e" >/dev/null 2>&1 && ((strangers == 0)); then
      pass "stack: networks ${VE_PROJECT}_e2e and _default hold only containers of $VE_PROJECT"
    else
      bad "stack: network ${VE_PROJECT}_e2e is missing, or its networks hold $strangers container(s) of another project"
    fi

    # 12. Anvil: the run's fork, and the copy's epochs (finalized trails the head by 2 x 32 blocks).
    chain_id=$(ve_rpc eth_chainId '[]' 10 || true)
    fork_now=$(ve_rpc anvil_nodeInfo '[]' 10 | ve_field forkConfig.forkBlockNumber || true)
    head=$(ve_head || echo 0)
    finalized=$(ve_tag_number finalized || echo 0)
    slots=$(ve_json_get "$run_json" stack.slotsInAnEpoch)
    if [[ $chain_id == 0xaa36a7 && $fork_now == "$VE_FORK_BLOCK" && $((head - finalized)) == $((2 * slots)) ]]; then
      pass "stack: Anvil on 127.0.0.1:$VE_ANVIL_PORT is chain 11155111 forked at $VE_FORK_BLOCK, head $head, finalized $finalized ($((2 * slots)) behind: $slots slots per epoch)"
    else
      bad "stack: Anvil gives chain '$chain_id', fork block '$fork_now' (run: $VE_FORK_BLOCK), head $head, finalized $finalized (want $((2 * slots)) behind)"
    fi

    # 13. bigname has indexed the head (a few seconds' grace for a block mined just now).
    for ((i = 0; i < 5; i++)); do
      head=$(ve_head || echo 0)
      read -r indexed status < <(ve_bigname_view)
      ((head > 0 && indexed >= head)) && break
      sleep 2
    done
    if ((head > 0 && indexed >= head)); then
      pass "stack: bigname on 127.0.0.1:$VE_API_PORT indexed block $indexed, the head (status $status)"
    else
      bad "stack: bigname indexed block $indexed, head $head (status $status)"
    fi

    # 14. The runner: the switch is on in the copy, and no terminal error. After a rewind deeper
    #     than 32 blocks the runner stops while /v1/status still says ready.
    runner=$(ve_container bigname-runner)
    runner_log=$([[ -n $runner ]] && docker logs "$runner" 2>&1 || true)
    if [[ $runner_log == *"$VE_RUNNER_STOPPED"* ]]; then
      bad "stack: bigname-runner logged '$VE_RUNNER_STOPPED' (a rewind deeper than 32 blocks?); restart it with: docker restart $runner"
    else
      pass "stack: bigname-runner has no terminal error in its log"
    fi
    if [[ $runner_log == *dev_sepolia_start_allowed* ]]; then
      pass "stack: bigname-runner warned that BIGNAME_DEV_ALLOW_SEPOLIA_START is on (set in the copy only)"
    else
      bad "stack: bigname-runner never warned that BIGNAME_DEV_ALLOW_SEPOLIA_START is on"
    fi

  fi
fi

# 8. Browser smoke: the doctor's own check (doctor-smoke.mjs) through drive.mjs, with video, no GIF.
if [[ $no_app == true ]]; then
  :
elif [[ $quick == true ]]; then
  info "browser smoke skipped (--quick)"
elif ((failures > 0)); then
  info "browser smoke skipped after earlier failures"
else
  smoke_out=$(node "$VE_SCRIPTS/drive.mjs" --run "$run_dir" --script "$VE_SCRIPTS/doctor-smoke.mjs" --viewport desktop --label doctor --no-gif 2>&1) && smoke=0 || smoke=$?
  echo "$smoke_out" >>"$log"
  folder=$(echo "$smoke_out" | sed -n 's/^EVIDENCE=//p' | tail -1)
  if ((smoke == 0)); then
    pass "browser smoke passed (evidence $folder)"
  else
    bad "browser smoke exited $smoke (evidence ${folder:-none}, see $log)"
  fi
fi

if ((failures == 0)); then
  report "DOCTOR OK"
else
  report "DOCTOR FAILED ($failures failing checks)"
fi
echo "DOCTOR_LOG=$log"
((failures == 0))
