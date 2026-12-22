#!/usr/bin/env bash
# The run's own copy of the e2e stack (stack mode): helpers shared by launch.sh, doctor.sh,
# cleanup.sh, stack.sh and build-bigname-image.sh. Sourced after lib.sh, never run on its own.
# Every docker call goes to the current Docker engine; launch records which one.

VE_LABEL=verify-explorer.run
# This bigname commit includes the dev-only Sepolia start switch.
VE_BIGNAME_COMMIT=1f7eeebc7942637361aa781738bb8f2b5f5bbddd
VE_BIGNAME_REPO=https://github.com/ensdomains/bigname.git
# The services a run starts. The rest of the shared stack (bundler, paymaster, orchestrator,
# DQA, metadata service, mainnet and L2 forks) stays off.
VE_STACK_SERVICES="upstream-cache anvil-cache-init anvil bigname-postgres bigname-init bigname-roles bigname-rpc bigname-runner bigname-api"
VE_STACK_RUNNING="upstream-cache anvil bigname-postgres bigname-rpc bigname-runner bigname-api"
VE_STACK_ONESHOT="anvil-cache-init bigname-init bigname-roles"
# Accounts 0 to 3 of Anvil's public test mnemonic ("test test ... junk"): the headless wallet's
# accounts, as in e2e/fixtures/playwright.portal.fixture.ts. Their keys are public; they sign only
# on the run's own chain.
VE_WALLET_ACCOUNTS="0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC 0x90F79bf6EB2c4f870365E785982E1f101E93b906"
# The runner's terminal error after a rewind deeper than the safe lag (32 blocks with the copy's epochs).
VE_RUNNER_STOPPED='chain supervisor stopped after a terminal error'

ve_bigname_image() {
  printf 'bigname:verify-explorer-%s' "${VE_BIGNAME_COMMIT:0:12}"
}

# A missing tag can be built. Never reuse or overwrite a tag with different build inputs.
ve_bigname_cached() {
  local inputs
  inputs=$(docker image inspect --format '{{range $key, $value := .Config.Labels}}{{println $key $value}}{{end}}' "$1" 2>/dev/null |
    awk '/^verify-explorer[.]bigname-/') || return 1
  [[ $inputs == "verify-explorer.bigname-commit $VE_BIGNAME_COMMIT" ]] ||
    ve_die "$1 has unexpected build labels. Ask the engine owner to check the tag for bigname $VE_BIGNAME_COMMIT."
}

# Which Docker engine the docker commands here talk to: DOCKER_HOST when set (it wins over any context), else the current context.
ve_engine_label() {
  if [[ -n ${DOCKER_HOST:-} ]]; then
    printf 'DOCKER_HOST=%s' "$DOCKER_HOST"
  else
    printf 'docker context %s' "$(docker context show 2>/dev/null || echo unknown)"
  fi
}
ve_engine_id() { docker info --format '{{.ID}}' 2>/dev/null || true; }

# A run id as launch.sh makes it (UTC time, mode, port, launcher pid), and the Compose project it owns.
VE_RUN_ID_PATTERN='^[0-9]{8}T[0-9]{6}Z-(dev|preview|stack)-[0-9]+-[0-9]+$'
ve_project_of() { printf 'verify-explorer-%s' "$(echo "$1" | tr '[:upper:]' '[:lower:]')"; }

# Loads the stack fields of RUN_DIR/run.json into VE_* variables. The project's name is never taken
# from the file alone: it must be the one the run's id gives, for a run folder named by that id.
ve_stack_load() {
  local run_dir=$1 key value expected
  VE_RUN_ID='' VE_PROJECT='' VE_FORK_BLOCK='' VE_IMAGE='' VE_ANVIL_PORT='' VE_API_PORT='' VE_ENGINE_ID=''
  while IFS='=' read -r key value; do
    [[ $key == VE_* ]] && printf -v "$key" '%s' "$value"
  done < <(node -e '
    const run = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    const s = run.stack ?? {}
    const pairs = { VE_RUN_ID: run.id, VE_PROJECT: s.project, VE_FORK_BLOCK: s.forkBlock, VE_IMAGE: s.bignameImage,
      VE_ANVIL_PORT: s.anvilPort, VE_API_PORT: s.apiPort, VE_ENGINE_ID: s.engineId }
    for (const [k, v] of Object.entries(pairs)) {
      const text = v == null ? "" : String(v)
      if (!/^[A-Za-z0-9._:\/@+-]*$/.test(text)) { console.error(`run.json: ${k} has unexpected characters`); process.exit(2) }
      console.log(`${k}=${text}`)
    }' "$run_dir/run.json")
  VE_STACK_DIR="$run_dir/stack"
  VE_COPY="$VE_STACK_DIR/infra"
  VE_OVERRIDE="$VE_STACK_DIR/compose.override.yaml"
  [[ -n $VE_PROJECT ]] || ve_die "$run_dir is not a stack run (run.json has no stack.project)"
  [[ $(dirname "$run_dir") == "$VE_HOME/runs" && $VE_RUN_ID == "$(basename "$run_dir")" ]] ||
    ve_die "run.json in $run_dir names run '$VE_RUN_ID', which is not the folder's own run under $VE_HOME/runs; nothing was touched"
  [[ $VE_RUN_ID =~ $VE_RUN_ID_PATTERN ]] || ve_die "'$VE_RUN_ID' is not a run id launch.sh makes; nothing was touched"
  expected=$(ve_project_of "$VE_RUN_ID")
  [[ $VE_PROJECT == "$expected" ]] ||
    ve_die "run.json names the Compose project '$VE_PROJECT', but run $VE_RUN_ID owns '$expected'; nothing was touched"
}

# Containers, volumes and networks that carry the project's label but not this run's label, one
# "kind id" per line. Nothing of the project is stopped or removed while this prints anything.
ve_stack_foreign() {
  local id
  for id in $(docker ps -a -q --filter "label=com.docker.compose.project=$VE_PROJECT"); do
    [[ $(docker inspect -f "{{index .Config.Labels \"$VE_LABEL\"}}" "$id" 2>/dev/null) == "$VE_RUN_ID" ]] || echo "container $id"
  done
  for id in $(docker volume ls -q --filter "label=com.docker.compose.project=$VE_PROJECT"); do
    [[ $(docker volume inspect -f "{{index .Labels \"$VE_LABEL\"}}" "$id" 2>/dev/null) == "$VE_RUN_ID" ]] || echo "volume $id"
  done
  for id in $(docker network ls -q --filter "label=com.docker.compose.project=$VE_PROJECT"); do
    [[ $(docker network inspect -f "{{index .Labels \"$VE_LABEL\"}}" "$id" 2>/dev/null) == "$VE_RUN_ID" ]] || echo "network $id"
  done
}

# The filters that select only this run's own objects: the project's label and the run's label.
ve_own_filters() { printf -- '--filter\nlabel=com.docker.compose.project=%s\n--filter\nlabel=%s=%s\n' "$VE_PROJECT" "$VE_LABEL" "$VE_RUN_ID"; }

# The reason the current engine is not the run's, or nothing when it is.
ve_engine_problem() {
  local now
  now=$(ve_engine_id)
  [[ -n $now && $now == "$VE_ENGINE_ID" ]] && return 0
  printf 'run %s uses the Docker engine with id %s, but %s answers with id %s' \
    "$VE_RUN_ID" "${VE_ENGINE_ID:-unknown}" "$(ve_engine_label)" "${now:-none}"
}

# docker compose on the run's own project only: its copy, its override, its exact name.
ve_compose() {
  env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME -u COMPOSE_ENV_FILES \
    SEPOLIA_FORK_BLOCK="$VE_FORK_BLOCK" ANVIL_FORK_URL=http://upstream-cache:8548 BIGNAME_IMAGE="$VE_IMAGE" \
    docker compose -p "$VE_PROJECT" --project-directory "$VE_COPY" \
    -f "$VE_COPY/docker-compose.yml" -f "$VE_OVERRIDE" --profile bigname "$@"
}

# Id of the one container of SERVICE in the run's project that carries the run's label ('' when none).
ve_container() {
  local ids
  ids=$(docker ps -a -q --filter "label=com.docker.compose.project=$VE_PROJECT" \
    --filter "label=com.docker.compose.service=$1" --filter "label=$VE_LABEL=$VE_RUN_ID" 2>/dev/null || true)
  if [[ $(echo "$ids" | awk 'NF' | wc -l) -gt 1 ]]; then
    echo "verify-explorer: more than one $1 container in project $VE_PROJECT; none is used" >&2
    return 0
  fi
  echo "$ids" | awk 'NF'
}

# Copies the tracked files of the checkout's e2e/infra (as they are in the working tree) into DEST.
# Untracked files, such as a local .env, stay behind.
ve_stack_copy() {
  local dest=$1 file rel count=0
  [[ ! -e $dest ]] || ve_die "$dest exists already"
  mkdir -p "$dest"
  while IFS= read -r -d '' file; do
    [[ -f $VE_CHECKOUT/$file ]] || continue
    rel=${file#e2e/infra/}
    mkdir -p "$dest/$(dirname "$rel")"
    cp -p "$VE_CHECKOUT/$file" "$dest/$rel"
    count=$((count + 1))
  done < <(git -C "$VE_CHECKOUT" ls-files -z -- e2e/infra)
  ((count > 0)) || ve_die "the checkout has no tracked files under e2e/infra"
  echo "$count"
}

# Changes the two values of the copy and nothing else: Anvil's --slots-in-an-epoch 1024 -> 32 in
# docker-compose.yml, and the blocks mined at the start, FINALITY_DEPTH=2048 -> 64, in
# scripts/start-local-env.sh. Fails when either line is not found exactly once. The runner's own
# ANVIL_SLOTS_IN_AN_EPOCH=1024 stays: with 32 its start would lie above the 2026-12-07 contracts.
# Writes the diff against the checkout to DIFF_FILE.
ve_stack_edit() {
  local copy=$1 diff_file=$2 compose start count
  compose="$copy/docker-compose.yml"
  start="$copy/scripts/start-local-env.sh"
  [[ -f $compose && -f $start ]] || {
    echo "the copy has no docker-compose.yml or scripts/start-local-env.sh: the shared stack has moved on; update stack-lib.sh" >&2
    return 1
  }
  count=$(awk 'prev ~ /^[[:space:]]*- --slots-in-an-epoch[[:space:]]*$/ && /^[[:space:]]*- .1024.[[:space:]]*$/ { n++ } { prev = $0 } END { print n + 0 }' "$compose")
  if [[ $count != 1 ]]; then
    echo "docker-compose.yml: the line - '1024' after - --slots-in-an-epoch is there $count times, not once: the shared stack has moved on; update ve_stack_edit in stack-lib.sh" >&2
    return 1
  fi
  count=$(awk '/^FINALITY_DEPTH=2048$/ { n++ } END { print n + 0 }' "$start")
  if [[ $count != 1 ]]; then
    echo "scripts/start-local-env.sh: the line FINALITY_DEPTH=2048 is there $count times, not once: the shared stack has moved on; update ve_stack_edit in stack-lib.sh" >&2
    return 1
  fi
  awk 'prev ~ /^[[:space:]]*- --slots-in-an-epoch[[:space:]]*$/ && /^[[:space:]]*- .1024.[[:space:]]*$/ { sub(/1024/, "32") } { prev = $0; print }' \
    "$compose" >"$compose.edit" && mv "$compose.edit" "$compose"
  awk '/^FINALITY_DEPTH=2048$/ { $0 = "FINALITY_DEPTH=64" } { print }' "$start" >"$start.edit" && mv "$start.edit" "$start"
  chmod +x "$start"
  {
    diff -u "$VE_CHECKOUT/e2e/infra/docker-compose.yml" "$copy/docker-compose.yml"
    diff -u "$VE_CHECKOUT/e2e/infra/scripts/start-local-env.sh" "$copy/scripts/start-local-env.sh"
  } | sed "s#$VE_CHECKOUT/e2e/infra#checkout/e2e/infra#; s#$copy#copy#" | ve_redact >"$diff_file" || true
}

# Value of NAME=... in the copy's start-local-env.sh, or of the flag after --slots-in-an-epoch.
ve_copy_finality_depth() { awk -F= '/^FINALITY_DEPTH=[0-9]+$/ { print $2; exit }' "$1/scripts/start-local-env.sh"; }
ve_copy_slots() { awk 'prev ~ /^[[:space:]]*- --slots-in-an-epoch[[:space:]]*$/ { gsub(/[^0-9]/, ""); print; exit } { prev = $0 }' "$1/docker-compose.yml"; }

# Every service of the copy, every profile included, one per line.
ve_copy_services() {
  env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME -u COMPOSE_ENV_FILES \
    docker compose -p "$2" --project-directory "$1" -f "$1/docker-compose.yml" --profile '*' config --services 2>/dev/null
}

# Every named volume of the copy, one per line.
ve_copy_volumes() {
  env -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_PROJECT_NAME -u COMPOSE_ENV_FILES \
    docker compose -p "$2" --project-directory "$1" -f "$1/docker-compose.yml" --profile '*' config --volumes 2>/dev/null
}

# Writes the run's compose override: published ports only for Anvil and the bigname API, on
# 127.0.0.1 and from VERIFY_EXPLORER_PORTS; every other service's ports taken away (ALL_SERVICES
# lists the copy's services); the run's label on every service it starts, on its networks, whose
# names are the project's own, and on its volumes (ALL_VOLUMES).
ve_stack_override() {
  local file=$1 run_id=$2 project=$3 anvil_port=$4 api_port=$5 all_services=$6 all_volumes=$7 service volume
  {
    echo "# verify-explorer run $run_id, written by launch.sh. Applied over the run's copy of e2e/infra."
    echo "services:"
    for service in $all_services; do
      echo "  $service:"
      case $service in
      anvil) printf '    ports: !override\n      - "127.0.0.1:%s:8545"\n' "$anvil_port" ;;
      bigname-api) printf '    ports: !override\n      - "127.0.0.1:%s:3000"\n' "$api_port" ;;
      *) echo '    ports: !reset []' ;;
      esac
      [[ " $VE_STACK_SERVICES " == *" $service "* ]] && printf '    labels:\n      %s: "%s"\n' "$VE_LABEL" "$run_id"
    done
    echo "networks:"
    echo "  e2e:"
    echo "    name: ${project}_e2e"
    printf '    labels:\n      %s: "%s"\n' "$VE_LABEL" "$run_id"
    echo "  default:"
    printf '    labels:\n      %s: "%s"\n' "$VE_LABEL" "$run_id"
    [[ -n $all_volumes ]] && echo "volumes:"
    for volume in $all_volumes; do
      printf '  %s:\n    labels:\n      %s: "%s"\n' "$volume" "$VE_LABEL" "$run_id"
    done
  } >"$file"
}

# One line per started service from the rendered configuration: "service image ports networks".
# Reads `docker compose config` in memory; nothing of it is written.
ve_stack_config_summary() {
  ve_compose config --format json 2>/dev/null | node -e '
    const services = process.argv[1].split(" ")
    let text = ""
    process.stdin.on("data", (d) => (text += d)).on("end", () => {
      const config = JSON.parse(text)
      for (const name of services) {
        const s = config.services?.[name]
        if (!s) { console.log(`${name} MISSING - -`); continue }
        const ports = (s.ports ?? []).map((p) => `${p.host_ip ?? "*"}:${p.published ?? "?"}->${p.target}`).join(",") || "-"
        const networks = Object.keys(s.networks ?? {}).map((n) => config.networks?.[n]?.name ?? n).join(",") || "-"
        console.log(`${name} ${s.image ?? "-"} ${ports} ${networks}`)
      }
    })' "$VE_STACK_SERVICES"
}

# The upstream addresses a run can carry: every default of SEPOLIA_FORK_URL in the copy (a key in
# its path), and SEPOLIA_FORK_URL and BIGNAME_UPSTREAM_RPC_URL when set, each with its last path
# segment on its own. Kept in VE_REDACT_VALUES, never printed or written.
ve_redact_init() {
  local compose=$1 defaults=''
  [[ -f $compose ]] && defaults=$(awk '{ while (match($0, /SEPOLIA_FORK_URL:-[^}]*/)) { print substr($0, RSTART + 18, RLENGTH - 18); $0 = substr($0, RSTART + RLENGTH) } }' "$compose" | sort -u)
  VE_REDACT_VALUES=$(printf '%s\n' "$defaults" "${SEPOLIA_FORK_URL:-}" "${BIGNAME_UPSTREAM_RPC_URL:-}" |
    awk 'length($0) >= 8 { print; n = split($0, part, "/"); if (length(part[n]) >= 12) print part[n] }' | sort -u)
}

# Perl that turns VE_REDACT_VALUES into @patterns: each value in any case, and with a line break
# allowed between any two of its characters (a log line cut in the middle of the key).
VE_REDACT_PERL='BEGIN { @patterns = map { my $p = join("(?:\\r?\\n)?", map { quotemeta } split(//, $_)); qr/$p/i }
  sort { length($b) <=> length($a) } grep { length($_) >= 8 } split /\n/, ($ENV{VE_REDACT_VALUES} // "") }'

# Filters stdin to stdout: the upstream addresses become <upstream address>, and any URL path that
# or query holds a token of 20 or more letters and digits is cut to <cut>. Reads the whole input first.
ve_redact() {
  VE_REDACT_VALUES="${VE_REDACT_VALUES:-}" perl -0777 -pe "$VE_REDACT_PERL"'
    for my $p (@patterns) { s/$p/<upstream address>/g }
    s{(https?://[^/?#\s"\x27<>]+)[/?#][^\s"\x27<>]*[A-Za-z0-9_-]{20,}[^\s"\x27<>]*}{$1/<cut>}g'
}

# Number of files under DIR (its stack/ copy left out) that hold an upstream address, line breaks
# inside it included. Prints the count only.
ve_secret_hits() {
  [[ -n ${VE_REDACT_VALUES:-} && -d $1 ]] || {
    echo 0
    return 0
  }
  find "$1" -path "$1/stack" -prune -o -type f -print0 |
    VE_REDACT_VALUES="$VE_REDACT_VALUES" xargs -0 perl -0777 -ne "$VE_REDACT_PERL"'
      for my $p (@patterns) { if (/$p/) { print "$ARGV\n"; last } }' 2>/dev/null | sort -u | wc -l | tr -d ' '
}

# JSON-RPC call to the run's Anvil; prints the result (objects as JSON). $1 method, $2 params JSON, $3 timeout s.
ve_rpc() {
  curl -fsS -m "${3:-30}" -X POST -H 'content-type: application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":${2:-[]}}" "http://127.0.0.1:$VE_ANVIL_PORT" |
    node -e '
      let text = ""
      process.stdin.on("data", (d) => (text += d)).on("end", () => {
        const reply = JSON.parse(text)
        if (reply.error) { console.error(JSON.stringify(reply.error)); process.exit(1) }
        const r = reply.result
        process.stdout.write(typeof r === "object" && r !== null ? JSON.stringify(r) : String(r))
      })'
}

# Field at a dotted path of the JSON on stdin ('' when missing).
ve_field() {
  node -e '
    let text = ""
    process.stdin.on("data", (d) => (text += d)).on("end", () => {
      let v
      try { v = JSON.parse(text) } catch { process.exit(0) }
      for (const k of process.argv[1].split(".")) v = v == null ? undefined : v[k]
      if (v !== undefined && v !== null) process.stdout.write(typeof v === "object" ? JSON.stringify(v) : String(v))
    })' "$1"
}

ve_head() { local h; h=$(ve_rpc eth_blockNumber '[]' 10) && echo $((h)); }
ve_tag_number() { local n; n=$(ve_rpc eth_getBlockByNumber "[\"$1\",false]" 10 | ve_field number) && [[ -n $n ]] && echo $((n)); }

# bigname's view: "indexed_block status" ('0 unreachable' when the API does not answer).
ve_bigname_view() {
  local body indexed status
  body=$(curl -fsS -m 10 "http://127.0.0.1:$VE_API_PORT/v1/status" 2>/dev/null) || {
    echo "0 unreachable"
    return 0
  }
  indexed=$(echo "$body" | ve_field data.chains.11155111.indexed_block)
  status=$(echo "$body" | ve_field data.status)
  echo "${indexed:-0} ${status:-unknown}"
}

# cast in the run's Anvil container, against that Anvil.
ve_cast() {
  local cid
  cid=$(ve_container anvil)
  [[ -n $cid ]] || ve_die "no anvil container in project $VE_PROJECT"
  docker exec -e ETH_RPC_URL=http://127.0.0.1:8545 "$cid" cast "$@"
}

# ve_remove_owned DIR BASE LEAF: removes DIR file by file, then its folders, deepest first. DIR must
# be exactly BASE/<one name>/LEAF, written without . or .., and no link on the way.
ve_remove_owned() {
  local dir=$1 base=$2 leaf=$3 name entry
  [[ -e $dir || -L $dir ]] || return 0
  name=${dir#"$base"/}
  name=${name%/"$leaf"}
  if [[ $dir != "$base/$name/$leaf" || -z $name || $name == */* || $name == . || $name == .. || $dir == *"/./"* || $dir == *"/../"* ]]; then
    ve_die "refusing to remove $dir: not $base/<name>/$leaf"
  fi
  [[ ! -L $dir && $(cd "$dir" && pwd -P) == "$dir" ]] || ve_die "refusing to remove $dir: a link lies on its path"
  while IFS= read -r -d '' entry; do rm -f -- "$entry"; done < <(find "$dir" \( -type f -o -type l \) -print0)
  while IFS= read -r -d '' entry; do rmdir -- "$entry"; done < <(find "$dir" -depth -type d -print0)
  [[ ! -e $dir ]]
}

# The run's copy of e2e/infra and its override.
ve_stack_remove_copy() { ve_remove_owned "$1" "$VE_HOME/runs" stack; }
