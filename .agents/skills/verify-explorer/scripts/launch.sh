#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/launch.sh dev|preview|stack [--no-app]
# Starts the Explorer on the first free port of VERIFY_EXPLORER_PORTS with its own
# slot (Vite cache, HOME, XDG folders, build), waits until the doctor passes, and
# prints RUN_DIR=... and URL=... on stdout.
# stack: a dev server pointed at the run's own copy of the e2e stack (Anvil forking
# Sepolia and bigname), started first; see SKILL.md, Stack mode.
source "$(dirname "$0")/lib.sh"

mode=${1:-}
no_app=false
[[ $mode == stack && ${2:-} == --no-app ]] && no_app=true
if [[ $mode != dev && $mode != preview && $mode != stack ]] || { [[ -n ${2:-} ]] && [[ $no_app != true ]]; }; then
  echo "usage: .agents/skills/verify-explorer/scripts/launch.sh dev|preview|stack [--no-app]" >&2
  exit 2
fi

t0=$(ve_ms)
# The browser of the doctor and the drives, before anything starts.
browser_problem=$(ve_browser_problem)
[[ -z $browser_problem ]] || ve_die "$browser_problem"
progress() { echo "verify-explorer: $*" >&2; }

if [[ $mode == stack ]]; then
  source "$VE_SCRIPTS/stack-lib.sh"
  # Check the images of the services we start before reserving ports or copying the stack.
  command -v docker >/dev/null || ve_die "docker is not installed"
  engine_label=$(ve_engine_label)
  progress "Docker engine: $engine_label"
  engine_id=$(ve_engine_id)
  [[ -n $engine_id ]] || ve_die "no Docker engine answers on $engine_label"
  compose_version=$(docker compose version --short 2>/dev/null || true)
  awk -v v="$compose_version" 'BEGIN { split(v, a, "."); exit !((a[1] > 2) || (a[1] == 2 && (a[2] > 24 || (a[2] == 24 && a[3] >= 4)))) }' ||
    ve_die "docker compose ${compose_version:-missing} is older than 2.24.4 (needed for !override and !reset)"
  bigname_image=$(ve_bigname_image)
  infra="$VE_CHECKOUT/e2e/infra"
  images=$(env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME -u COMPOSE_ENV_FILES \
    BIGNAME_IMAGE="$bigname_image" docker compose --env-file /dev/null -p verify-explorer-images \
    --project-directory "$infra" -f "$infra/docker-compose.yml" --profile bigname \
    config --images $VE_STACK_SERVICES 2>/dev/null | sort -u) || ve_die "Compose could not list the stack images"
  grep -Fxq "$bigname_image" <<<"$images" || ve_die "Compose did not list the pinned bigname image"
  instructions=''
  while IFS= read -r image; do
    [[ $image != "$bigname_image" ]] || continue
    [[ $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$ ]] || ve_die "Compose returned an invalid image name"
    if ! docker image inspect "$image" >/dev/null 2>&1; then
      instructions+=$'\n'"  docker pull $image"
    fi
  done <<<"$images"
  if [[ -n $instructions ]]; then
    instructions="
Only the engine owner should run these pulls.$instructions"
  fi
  if ! ve_bigname_cached "$bigname_image"; then
    instructions+="
The first build of $bigname_image downloads the Rust and Ubuntu base images and compiles bigname.
One cold build took about 8 minutes. Allow extra time on slower machines.
Run the builder only at the engine owner's explicit request.
  .agents/skills/verify-explorer/scripts/build-bigname-image.sh"
  fi
  [[ -z $instructions ]] || ve_die "Missing stack images on $engine_label. Nothing was started.$instructions"
fi

# Claim ports: no listener and no live run holding the port. A stack run takes three:
# the app, Anvil and the bigname API.
need=1
[[ $mode == stack ]] && need=3
mkdir -p "$VE_HOME/runs" "$VE_HOME/slots"
ve_lock claim
ports=()
for ((p = VE_PORT_LO; p <= VE_PORT_HI; p++)); do
  claim="$VE_HOME/slots/$p/claim"
  if [[ -f $claim ]] && ve_run_live "$(cat "$claim")"; then continue; fi
  if [[ -n $(ve_port_pids "$p") ]]; then continue; fi
  ports+=("$p")
  ((${#ports[@]} == need)) && break
done
if ((${#ports[@]} < need)); then
  ve_unlock claim
  ve_die "no $need free port(s) left in $VE_PORTS; stop runs you launched with cleanup.sh RUN_DIR, or set VERIFY_EXPLORER_PORTS to another range"
fi
port=${ports[0]}

run_id="$(ve_now)-$mode-$port-$$"
run_dir="$VE_HOME/runs/$run_id"
slot="$VE_HOME/slots/$port"
mkdir -p "$run_dir/evidence" "$slot"
chmod 700 "$run_dir"
run_json="$run_dir/run.json"
cold_cache=$([[ -d $slot/vite-cache ]] && echo false || echo true)
ve_json_set "$run_json" \
  "id=$run_id" "mode=$mode" "status=starting" \
  "checkout=$VE_CHECKOUT" "app=$VE_APP" "home=$VE_HOME" "runDir=$run_dir" "slot=$slot" \
  "port=$port" "url=http://localhost:$port" "launcherPid=$$" "startedAt=$(ve_iso)" \
  "coldViteCache=$cold_cache" "claims=[$(IFS=,; echo "${ports[*]}")]" \
  "head=$(git -C "$VE_CHECKOUT" rev-parse HEAD)" "fingerprint=$(ve_fingerprint)"
for p in "${ports[@]}"; do
  mkdir -p "$VE_HOME/slots/$p"
  echo "$run_dir" >"$VE_HOME/slots/$p/claim"
done
ve_unlock claim
git -C "$VE_CHECKOUT" status --short >"$run_dir/git-status-launch.txt"

finished=false
fail() {
  finished=true
  echo "verify-explorer: launch failed: $*" >&2
  ve_json_set "$run_json" "failure=$*"
  "$VE_SCRIPTS/cleanup.sh" "$run_dir" >&2 || true
  echo "RUN_DIR=$run_dir"
  exit 1
}
# Any other way out after the claim (a helper's ve_die, an unexpected error) still cleans the run up.
on_exit() {
  local code=$?
  [[ $finished == true ]] && return 0
  finished=true
  echo "verify-explorer: launch stopped (exit $code) before the run was ready; cleaning it up" >&2
  ve_json_set "$run_json" "failure=launch stopped with exit $code" || true
  "$VE_SCRIPTS/cleanup.sh" "$run_dir" >&2 || true
  echo "RUN_DIR=$run_dir"
}
trap 'fail "interrupted"' INT TERM
trap on_exit EXIT

if [[ $mode == stack ]]; then
  # The run's own copy of the stack, under its own Compose project name.
  project=$(ve_project_of "$run_id")
  # A project of that name that exists already is not this run's: nothing of it is recorded or touched.
  [[ -z $(docker ps -a -q --filter "label=com.docker.compose.project=$project") ]] ||
    fail "a Compose project named $project exists already on the engine; nothing of it was touched"
  ve_json_set "$run_json" "stack.project=$project" "stack.anvilPort=${ports[1]}" "stack.apiPort=${ports[2]}" \
    "stack.bignameImage=$bigname_image" "stack.engineId=$engine_id" "stack.engineLabel=$engine_label" \
    "stack.composeVersion=$compose_version"
  mkdir -p "$run_dir/evidence/stack"
  files=$(ve_stack_copy "$run_dir/stack/infra") || fail "copying e2e/infra failed"
  ve_redact_init "$run_dir/stack/infra/docker-compose.yml"
  ve_stack_edit "$run_dir/stack/infra" "$run_dir/evidence/stack/copy-changes.diff" || fail "the copy of e2e/infra could not be changed"
  slots=$(ve_copy_slots "$run_dir/stack/infra")
  depth=$(ve_copy_finality_depth "$run_dir/stack/infra")
  fork_block=$(tr -d '[:space:]' <"$run_dir/stack/infra/fork-block" || true)
  [[ $fork_block =~ ^[0-9]+$ ]] || fail "the copy's fork-block holds '$fork_block', not a block number"
  ve_json_set "$run_json" "stack.copiedFiles=$files" "stack.slotsInAnEpoch=$slots" "stack.finalityDepth=$depth" "stack.forkBlock=$fork_block"
  all_services=$(ve_copy_services "$run_dir/stack/infra" "$project" | tr '\n' ' ') || fail "docker compose could not list the copy's services"
  all_volumes=$(ve_copy_volumes "$run_dir/stack/infra" "$project" | tr '\n' ' ') || fail "docker compose could not list the copy's volumes"
  for service in $VE_STACK_SERVICES; do
    [[ " $all_services " == *" $service "* ]] || fail "the copy has no service $service: the shared stack has moved on; update stack-lib.sh"
  done
  ve_stack_override "$run_dir/stack/compose.override.yaml" "$run_id" "$project" "${ports[1]}" "${ports[2]}" "$all_services" "$all_volumes"
  cp "$run_dir/stack/compose.override.yaml" "$run_dir/evidence/stack/compose.override.yaml"
  ve_stack_load "$run_dir"
  progress "stack: project $project, $files files copied, epochs of $slots slots, $depth blocks mined at the start, fork block $fork_block"

  # The rendered configuration: the started services, their images, ports and network.
  summary=$(ve_stack_config_summary) || {
    ve_compose config -q 2>&1 | ve_redact | tail -n 5 >&2
    fail "docker compose config failed on the run's copy"
  }
  echo "$summary" | ve_redact >"$run_dir/evidence/stack/compose-summary.txt"
  while read -r service image published networks; do
    case $service in
    anvil) want="127.0.0.1:${ports[1]}->8545" ;;
    bigname-api) want="127.0.0.1:${ports[2]}->3000" ;;
    *) want=- ;;
    esac
    [[ $image != MISSING ]] || fail "the copy has no service $service: the shared stack has moved on; update stack-lib.sh"
    [[ $published == "$want" ]] || fail "service $service would publish '$published', not '$want'"
    [[ $networks == "${project}_e2e" || $networks == "${project}_default" ]] ||
      fail "service $service would join '$networks', not a network of $project"
  done <<<"$summary"
  missing=''
  for image in $(echo "$summary" | awk '{ print $2 }' | sort -u); do
    docker image inspect "$image" >/dev/null 2>&1 || missing="$missing $image"
  done
  [[ -z $missing ]] || fail "the shared stack's image(s)$missing are not on the engine ($engine_label). This skill fetches nothing: ask the owner whether to get them."

  # Anvil, its cache and the clock: up, healthy, then the copy's FINALITY_DEPTH blocks mined one
  # second apart up to now, as start-local-env.sh does on a fresh fork.
  ts=$(ve_ms)
  up_log="$run_dir/evidence/stack/compose-up.log"
  ve_compose up -d --no-build --pull never anvil 2>&1 | ve_redact >"$up_log" ||
    { tail -n 20 "$up_log" >&2; fail "compose up of anvil failed"; }
  last=0
  while :; do
    cid=$(ve_container anvil)
    health=$([[ -n $cid ]] && docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo none)
    [[ $health == healthy ]] && break
    elapsed=$((($(ve_ms) - ts) / 1000))
    ((elapsed < 180)) || fail "anvil not healthy within 180 s (health '$health')"
    if ((elapsed - last >= 15)); then
      progress "stack: waiting for anvil to be healthy (${elapsed} s, health $health)"
      last=$elapsed
    fi
    sleep 2
  done
  ve_json_set "$run_json" "stack.anvilHealthyMs=$(($(ve_ms) - ts))"
  read -r chain_ts head < <(ve_rpc eth_getBlockByNumber '["latest",false]' | node -e '
    let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => { const b = JSON.parse(t); console.log(Number(b.timestamp), Number(b.number)) })')
  [[ -n ${head:-} ]] || fail "anvil gave no latest block"
  now=$(date +%s)
  next=$((now - depth + 1))
  ((next > chain_ts)) || next=$((chain_ts + 1))
  target=$((head + depth))
  tm=$(ve_ms)
  ve_rpc evm_setNextBlockTimestamp "[$next]" >/dev/null || fail "evm_setNextBlockTimestamp failed"
  # Anvil keeps mining after the client gives up; the head is followed instead.
  ve_rpc anvil_mine "[\"$(printf '0x%x' "$depth")\",\"0x1\"]" 5 >/dev/null 2>&1 || true
  last=0
  while :; do
    head=$(ve_head || echo 0)
    ((head >= target)) && break
    elapsed=$((($(ve_ms) - tm) / 1000))
    ((elapsed < 600)) || fail "mining $depth blocks did not finish within 600 s (head $head of $target)"
    if ((elapsed - last >= 15)); then
      progress "stack: mining $depth blocks, head $head of $target (${elapsed} s)"
      last=$elapsed
    fi
    sleep 2
  done
  ve_json_set "$run_json" "stack.minedMs=$(($(ve_ms) - tm))"
  progress "stack: $depth blocks mined in $((($(ve_ms) - tm) / 1000)) s, head $head"

  # The wallet's accounts, as the browser tests' wallet fixture prepares them: plain accounts
  # (Sepolia gives some of them code), 10,000 ETH each, and 10,000 USDC and DAI on account 0.
  read -r usdc dai < <(node --input-type=module -e '
    import { createRequire } from "node:module"
    const require = createRequire(process.argv[1])
    const { ensL1Contracts, supportedL1Chains } = await import(require.resolve("@ensdomains/ensjs/chain"))
    const s = ensL1Contracts[supportedL1Chains.sepolia]
    console.log(s.usdc.address, s.dai.address)' "$VE_CHECKOUT/e2e/package.json")
  [[ ${usdc:-} =~ ^0x[0-9a-fA-F]{40}$ && ${dai:-} =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "could not read the USDC and DAI addresses from ensjs in the e2e workspace"
  owner=${VE_WALLET_ACCOUNTS%% *}
  {
    for account in $VE_WALLET_ACCOUNTS; do
      ve_cast rpc anvil_setCode "$account" 0x >/dev/null && echo "code cleared: $account"
      ve_cast rpc anvil_setBalance "$account" 0x21e19e0c9bab2400000 >/dev/null && echo "balance 10000 ETH: $account"
    done
    ve_cast send "$usdc" 'mint(address,uint256)' "$owner" 10000000000 --from "$owner" --unlocked >/dev/null && echo "minted 10000 USDC ($usdc) to $owner"
    ve_cast send "$dai" 'mint(address,uint256)' "$owner" 10000000000000000000000 --from "$owner" --unlocked >/dev/null && echo "minted 10000 DAI ($dai) to $owner"
    echo "USDC balance of $owner: $(ve_cast call "$usdc" 'balanceOf(address)(uint256)' "$owner")"
  } 2>&1 | ve_redact >"$run_dir/evidence/stack/wallet-accounts.txt"
  [[ $(awk '/^minted /' "$run_dir/evidence/stack/wallet-accounts.txt" | wc -l | tr -d ' ') == 2 ]] ||
    fail "preparing the wallet's accounts failed (see $run_dir/evidence/stack/wallet-accounts.txt)"

  # bigname on the copy (the switch is set there), then ready: indexed_block at the chain's head.
  ve_compose up -d --no-build --pull never --no-recreate \
    bigname-postgres bigname-init bigname-roles bigname-rpc bigname-runner bigname-api 2>&1 | ve_redact >>"$up_log" ||
    { tail -n 20 "$up_log" >&2; fail "compose up of bigname failed"; }
  tr0=$(ve_ms)
  timeout=${VERIFY_EXPLORER_STACK_TIMEOUT:-900}
  last=0
  while :; do
    head=$(ve_head || echo 0)
    read -r indexed status < <(ve_bigname_view)
    ((head > 0 && indexed >= head)) && break
    elapsed=$((($(ve_ms) - tr0) / 1000))
    runner=$(ve_container bigname-runner)
    state=$([[ -n $runner ]] && docker inspect -f '{{.State.Status}}' "$runner" 2>/dev/null || echo missing)
    [[ $state == running || $state == restarting ]] || fail "bigname-runner is $state (see .agents/skills/verify-explorer/scripts/stack.sh $run_dir logs bigname-runner)"
    ((elapsed < timeout)) || fail "bigname did not reach the head within $timeout s (indexed $indexed of $head, status $status)"
    if ((elapsed - last >= 20)); then
      progress "stack: bigname at block $indexed of head $head, status $status (${elapsed} s)"
      last=$elapsed
    fi
    sleep 3
  done
  ve_json_set "$run_json" "stack.readyMs=$(($(ve_ms) - ts))" "stack.bignameCatchUpMs=$(($(ve_ms) - tr0))" "stack.readyBlock=$indexed"
  progress "stack: ready, bigname indexed block $indexed = head $head, $((($(ve_ms) - ts) / 1000)) s after the first up"
fi

# stack --no-app: the stack alone, for checks on the chain and the indexer; no server, no browser.
if [[ $no_app == true ]]; then
  ve_json_set "$run_json" "noApp=true" "status=running" "url="
  doctor_out=$("$VE_SCRIPTS/doctor.sh" "$run_dir" 2>&1) || {
    echo "$doctor_out" >&2
    fail "doctor failed (see $(echo "$doctor_out" | sed -n 's/^DOCTOR_LOG=//p'))"
  }
  echo "$doctor_out" >&2
  ve_json_set "$run_json" "readyMs=$(($(ve_ms) - t0))" "readyAt=$(ve_iso)"
  finished=true
  trap - INT TERM EXIT
  echo "RUN_DIR=$run_dir"
  echo "ANVIL=http://localhost:${ports[1]}"
  echo "BIGNAME=http://localhost:${ports[2]}"
  exit 0
fi

# Environment of the build and the server only (doctor and drive.mjs keep the real HOME).
# Everything they write outside apps/portal goes to the run or its slot.
run_env() {
  export VITE_ENS_NETWORK=sepolia
  export HOME="$slot/home"
  export VERIFY_EXPLORER_CACHE_DIR="$slot/vite-cache"
  export WRANGLER_LOG_PATH="$run_dir/wrangler-logs"
  export WRANGLER_SEND_METRICS=false
  export MINIFLARE_REGISTRY_PATH=
  export XDG_CONFIG_HOME="$slot/xdg/config"
  export XDG_CACHE_HOME="$slot/xdg/cache"
  export XDG_DATA_HOME="$slot/xdg/data"
  export XDG_STATE_HOME="$slot/xdg/state"
  if [[ $mode == stack ]]; then
    # The app reads the run's Anvil and bigname. The dev server's proxies (/rpc, /bundler,
    # /paymaster, /orchestrator) go to the run's Anvil or to a closed port, never to the shared stack.
    export VITE_RPC_URL="http://127.0.0.1:${ports[1]}"
    export VITE_BIGNAME_API_URL="http://127.0.0.1:${ports[2]}"
    export ANVIL_RPC_URL="http://127.0.0.1:${ports[1]}"
    export E2E_BUNDLER_URL=http://127.0.0.1:9
    export E2E_PAYMASTER_URL=http://127.0.0.1:9
    export E2E_ORCHESTRATOR_URL=http://127.0.0.1:9
  fi
}
mkdir -p "$slot/home" "$slot/vite-cache" "$run_dir/wrangler-logs" \
  "$slot/xdg/config" "$slot/xdg/cache" "$slot/xdg/data" "$slot/xdg/state"
config="$VE_SCRIPTS/vite.verify.config.mjs"

# Detach into its own session so the server outlives the launching shell.
start_detached() {
  perl -MPOSIX -e 'POSIX::setsid() or die "setsid: $!"; exec @ARGV or die "exec: $!"' "$@" \
    </dev/null >"$run_dir/server.log" 2>&1 &
  echo $!
}

cd "$VE_APP"

if [[ $mode == preview ]]; then
  # vite build always writes apps/portal/.wrangler/deploy/config.json; serialise builds and put it back.
  lock="build-$(echo "$VE_CHECKOUT" | shasum | cut -c1-12)"
  tw=$(ve_ms)
  ve_lock "$lock"
  wdir="$VE_APP/.wrangler"
  cfg="$wdir/deploy/config.json"
  [[ -f $cfg ]] && cp "$cfg" "$run_dir/wrangler-deploy-config.before.json"
  ve_json_set "$run_json" \
    "buildLockWaitMs=$(($(ve_ms) - tw))" \
    "buildRestore.pending=true" \
    "buildRestore.wranglerDirExisted=$([[ -d $wdir ]] && echo true || echo false)" \
    "buildRestore.deployDirExisted=$([[ -d $wdir/deploy ]] && echo true || echo false)" \
    "buildRestore.configExisted=$([[ -f $cfg ]] && echo true || echo false)"
  tb=$(ve_ms)
  build_status=0
  (run_env && exec ./node_modules/.bin/vite build --config "$config" --outDir "$slot/dist" --emptyOutDir) \
    >"$run_dir/build.log" 2>&1 || build_status=$?
  ve_restore_build_state "$run_dir"
  ve_unlock "$lock"
  ve_json_set "$run_json" "buildMs=$(($(ve_ms) - tb))"
  ((build_status == 0)) || fail "vite build exited $build_status (see $run_dir/build.log)"
  mkdir -p "$slot/root/.wrangler/deploy"
  printf '{"configPath":"../../../dist/portal_app/wrangler.json","auxiliaryWorkers":[]}\n' \
    >"$slot/root/.wrangler/deploy/config.json"
  pid=$(run_env && start_detached ./node_modules/.bin/vite preview "$slot/root" --config "$config" \
    --port "$port" --strictPort --host 127.0.0.1)
else
  pid=$(run_env && start_detached ./node_modules/.bin/vite --config "$config" \
    --port "$port" --strictPort --host 127.0.0.1)
fi
ve_json_set "$run_json" "pid=$pid"

# Wait until the server answers the home page.
code=000
for ((i = 0; i < 240; i++)); do
  ve_alive "$pid" || fail "server exited during start (see $run_dir/server.log)"
  code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -H 'Accept: text/html' "http://localhost:$port/" || true)
  [[ $code == 200 ]] && break
  sleep 0.5
done
[[ $code == 200 ]] || fail "no 200 from / within 120 s (last status $code, see $run_dir/server.log)"

if [[ $mode == preview ]]; then
  workerd=$(ps -ax -o pid=,ppid=,command= | awk -v p="$pid" '$2 == p && /workerd/ { print $1 }' | tr '\n' ' ')
  ve_json_set "$run_json" "workerdPids=[$(echo "$workerd" | xargs | tr ' ' ',')]"
fi
ve_json_set "$run_json" "status=running" "serverReadyMs=$(($(ve_ms) - t0))"

doctor_out=$("$VE_SCRIPTS/doctor.sh" "$run_dir" 2>&1) || {
  echo "$doctor_out" >&2
  fail "doctor failed (see $(echo "$doctor_out" | sed -n 's/^DOCTOR_LOG=//p'))"
}
echo "$doctor_out" >&2
ve_json_set "$run_json" "readyMs=$(($(ve_ms) - t0))" "readyAt=$(ve_iso)"
finished=true
trap - INT TERM EXIT
echo "RUN_DIR=$run_dir"
echo "URL=http://localhost:$port"
echo "Session: $run_id" >&2
