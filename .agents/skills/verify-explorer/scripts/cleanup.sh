#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/cleanup.sh RUN_DIR | cleanup.sh --all
# Stops the recorded server processes of a run (or of every open run of this checkout),
# frees and releases its port, marks run.json stopped, compares git status with launch,
# and lists the evidence. Never deletes evidence; the slot scratch stays for reuse.
# A stack run also loses its Compose project (containers, volumes, network, by the project's
# exact name) and its copy of e2e/infra; images stay.
source "$(dirname "$0")/lib.sh"
source "$VE_SCRIPTS/stack-lib.sh"

# Number of this run's own containers, volumes and networks left (the project's label and the run's label).
stack_left() {
  local containers volumes networks
  containers=$(docker ps -a -q $(ve_own_filters) | wc -l | tr -d ' ')
  volumes=$(docker volume ls -q $(ve_own_filters) | wc -l | tr -d ' ')
  networks=$(docker network ls -q $(ve_own_filters) | wc -l | tr -d ' ')
  echo "$containers $volumes $networks"
}

# Takes the run's stack down: logs into the evidence (filtered), then the project by the name the
# run's id gives, with its volumes and network, then the copied files. Stops when anything of the
# project lacks this run's label. Never prunes, never removes by a pattern, never removes an image.
cleanup_stack() {
  local run_dir=$1 problem service cid left id hits foreign left_containers left_volumes left_networks anonymous volume
  ve_stack_load "$run_dir"
  echo "stack: project $VE_PROJECT on $(ve_engine_label)"
  if [[ -f $VE_COPY/docker-compose.yml ]]; then
    ve_redact_init "$VE_COPY/docker-compose.yml"
  else
    ve_redact_init "$VE_CHECKOUT/e2e/infra/docker-compose.yml"
  fi
  problem=$(ve_engine_problem)
  if [[ -n $problem ]]; then
    echo "verify-explorer: $problem; the stack of this run was NOT removed. Run cleanup again on that engine." >&2
    return 1
  fi
  foreign=$(ve_stack_foreign)
  if [[ -n $foreign ]]; then
    echo "verify-explorer: project $VE_PROJECT holds objects without the label $VE_LABEL=$VE_RUN_ID; nothing was stopped or removed:" >&2
    echo "$foreign" | sed 's/^/  /' >&2
    return 1
  fi

  # 1. Logs of every service, filtered, while the containers still exist.
  mkdir -p "$run_dir/evidence/stack/logs"
  for service in $VE_STACK_SERVICES; do
    cid=$(ve_container "$service")
    [[ -n $cid ]] || continue
    docker logs --tail 3000 "$cid" 2>&1 | ve_redact >"$run_dir/evidence/stack/logs/$service.log"
  done

  # 2. The project, by its name, with its volumes and network; then whatever still carries both labels.
  #    Anonymous volumes (an image's VOLUME, such as postgres's) carry no label: they are taken from
  #    the run's own containers first and removed by name if the down left them.
  anonymous=$(for id in $(docker ps -a -q $(ve_own_filters)); do
    for volume in $(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}' "$id" 2>/dev/null); do
      docker volume inspect -f '{{range $k, $v := .Labels}}{{$k}} {{end}}' "$volume" 2>/dev/null | /usr/bin/grep -qw com.docker.volume.anonymous && echo "$volume"
    done
  done | sort -u)
  if [[ -f $VE_COPY/docker-compose.yml && -f $VE_OVERRIDE ]]; then
    echo "docker compose -p $VE_PROJECT --profile bigname down --volumes --remove-orphans --timeout 30"
    ve_compose down --volumes --remove-orphans --timeout 30 2>&1 | ve_redact | sed 's/^/  /'
  fi
  for id in $(docker ps -a -q $(ve_own_filters)); do docker rm -f -v "$id" >/dev/null && echo "  removed container $id"; done
  for id in $(docker volume ls -q $(ve_own_filters)); do docker volume rm "$id" >/dev/null && echo "  removed volume $id"; done
  for id in $(docker network ls -q $(ve_own_filters)); do docker network rm "$id" >/dev/null && echo "  removed network $id"; done
  for volume in $anonymous; do
    docker volume inspect "$volume" >/dev/null 2>&1 || continue
    [[ -z $(docker ps -a -q --filter "volume=$volume") ]] && docker volume rm "$volume" >/dev/null && echo "  removed anonymous volume $volume"
  done
  read -r left_containers left_volumes left_networks < <(stack_left)
  for volume in $anonymous; do docker volume inspect "$volume" >/dev/null 2>&1 && left_volumes=$((left_volumes + 1)); done
  [[ -z $anonymous ]] || echo "anonymous volumes of the run's containers: $(echo "$anonymous" | wc -l | tr -d ' '), left: $(for volume in $anonymous; do docker volume inspect "$volume" >/dev/null 2>&1 && echo x; done | wc -l | tr -d ' ')"
  echo "left with labels com.docker.compose.project=$VE_PROJECT and $VE_LABEL=$VE_RUN_ID: containers $left_containers, volumes $left_volumes, networks $left_networks"
  left=$((left_containers + left_volumes + left_networks))

  # 3. The copied files, once nothing of the run is left.
  if ((left == 0)); then
    if ve_stack_remove_copy "$VE_STACK_DIR"; then
      echo "removed the run's copy of e2e/infra and its override ($VE_STACK_DIR)"
    else
      echo "verify-explorer: $VE_STACK_DIR could not be removed completely" >&2
      left=1
    fi
  else
    echo "verify-explorer: the copy stays at $VE_STACK_DIR until nothing of the run is left" >&2
  fi

  # 4. The upstream address must not be anywhere in the run folder but its copy (a count, never the matches).
  hits=$(ve_secret_hits "$run_dir")
  echo "files in the run folder holding an upstream address: $hits"
  echo "images stay on the engine (bigname: $VE_IMAGE)"
  ((left == 0 && hits == 0))
}

# Stacks on this engine that carry this skill's label but have no run folder under VE_HOME: listed
# with their age and the exact commands that remove them. Nothing is removed here.
list_orphans() {
  local ids id project created found=0 port containers volumes networks
  docker info >/dev/null 2>&1 || return 0
  ids=$({
    docker ps -a --filter "label=$VE_LABEL" --format "{{.Label \"$VE_LABEL\"}}"
    docker volume ls --filter "label=$VE_LABEL" --format "{{.Label \"$VE_LABEL\"}}"
    docker network ls --filter "label=$VE_LABEL" --format "{{.Label \"$VE_LABEL\"}}"
  } 2>/dev/null | sort -u)
  while IFS= read -r id; do
    [[ -n $id ]] || continue
    if [[ ! $id =~ $VE_RUN_ID_PATTERN ]]; then
      echo "objects with a $VE_LABEL label that is not a run id this skill makes: left alone and not listed further"
      continue
    fi
    [[ -d $VE_HOME/runs/$id ]] && continue
    found=1
    project=$(ve_project_of "$id")
    # A stack whose chain answers is running, most likely for another VERIFY_EXPLORER_HOME: no command for it.
    port=$(docker ps --filter "label=$VE_LABEL=$id" --filter "label=com.docker.compose.project=$project" \
      --filter "label=com.docker.compose.service=anvil" --format '{{.Ports}}' | sed -n 's/.*127\.0\.0\.1:\([0-9]*\)->8545.*/\1/p' | head -n 1)
    if [[ -n $port ]] && curl -fsS -m 3 -X POST -H 'content-type: application/json' \
      --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "http://127.0.0.1:$port" >/dev/null 2>&1; then
      echo "running stack on $(ve_engine_label): run $id, project $project, its chain answers on 127.0.0.1:$port; no run folder under $VE_HOME/runs (another VERIFY_EXPLORER_HOME?); left alone"
      continue
    fi
    created=$(docker ps -a --filter "label=$VE_LABEL=$id" --format '{{.CreatedAt}}' | sort | head -n 1)
    containers=$(docker ps -a -q --filter "label=$VE_LABEL=$id" --filter "label=com.docker.compose.project=$project" | xargs)
    volumes=$(docker volume ls -q --filter "label=$VE_LABEL=$id" --filter "label=com.docker.compose.project=$project" | xargs)
    networks=$(docker network ls -q --filter "label=$VE_LABEL=$id" --filter "label=com.docker.compose.project=$project" | xargs)
    if [[ -z $containers$volumes$networks ]]; then
      echo "objects labelled with run $id but not in its project $project: left alone"
      continue
    fi
    echo "orphan stack on $(ve_engine_label): run $id (no folder under $VE_HOME/runs), project $project, oldest container created ${created:-unknown (volumes or networks only)}"
    echo "  to remove it, after checking that no other session uses it:"
    [[ -z $containers ]] || echo "    docker rm -f -v $containers"
    [[ -z $volumes ]] || echo "    docker volume rm $volumes"
    [[ -z $networks ]] || echo "    docker network rm $networks"
  done <<<"$ids"
  ((found == 1)) || echo "no stack of this skill without a run folder on $(ve_engine_label)"
}

# stop_pid PID WANT LABEL: prints one outcome line per recorded pid, stopping it when it still runs WANT.
stop_pid() {
  local pid=$1 want=$2 label=$3 cmd
  if ! ve_alive "$pid"; then
    echo "$label pid $pid: already exited"
    return 0
  fi
  echo "$label pid $pid: stopping"
  ps -o pid,ppid,command -p "$pid"
  cmd=$(ve_cmdline "$pid")
  if [[ $cmd != *"$want"* ]]; then
    echo "verify-explorer: $label pid $pid no longer runs '$want'; left alone" >&2
    return 1
  fi
  kill -TERM "$pid" 2>/dev/null || true
  for ((i = 0; i < 20; i++)); do
    if ! ve_alive "$pid"; then
      echo "$label pid $pid: stopped"
      return 0
    fi
    sleep 0.5
  done
  echo "$label pid $pid: still alive after 10 s; sending KILL"
  kill -KILL "$pid" 2>/dev/null || true
  sleep 0.5
  if ve_alive "$pid"; then
    echo "verify-explorer: $label pid $pid survived KILL" >&2
    return 1
  fi
  echo "$label pid $pid: killed"
}

cleanup_run() {
  [[ -n ${1:-} && $1 != / && -f $1/run.json ]] || ve_die "invalid run directory"
  local run_dir=$1 run_json=$1/run.json ok=0
  local mode port pid workerd slot claim holders left
  mode=$(ve_json_get "$run_json" mode)
  port=$(ve_json_get "$run_json" port)
  pid=$(ve_json_get "$run_json" pid)
  workerd=$(ve_json_get "$run_json" workerdPids)
  slot=$(ve_json_get "$run_json" slot)
  echo "== cleanup $(basename "$run_dir") ($mode, port $port)"

  if [[ -n $pid ]]; then
    stop_pid "$pid" "vite/bin/vite.js" vite || ok=1
  fi
  if [[ $mode == preview && -z $workerd ]]; then
    echo "workerd: no pid recorded"
  fi
  for w in $workerd; do
    stop_pid "$w" "workerd" workerd || ok=1
  done
  ve_restore_build_state "$run_dir"

  left=$(ve_listeners $pid $workerd)
  if [[ -n $left ]]; then
    echo "verify-explorer: recorded processes still listen: $left" >&2
    ok=1
  fi
  holders=$(ve_port_pids "$port" | tr '\n' ' ')
  if [[ -z ${holders// /} ]]; then
    echo "port $port is free"
  else
    echo "verify-explorer: port $port still has listeners: $holders" >&2
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 || true
    ok=1
  fi

  if [[ -n $(ve_json_get "$run_json" stack.project) ]]; then
    cleanup_stack "$run_dir" || ok=1
  fi

  claim="$slot/claim"
  if [[ -f $claim && $(cd "$(cat "$claim")" 2>/dev/null && pwd -P) == "$run_dir" ]]; then
    rm -f "$claim"
    echo "released port $port (slot scratch kept at $slot)"
  fi
  # The stack's ports (Anvil and the bigname API), released only once the stack is gone.
  for p in $(ve_json_get "$run_json" claims); do
    [[ $p == "$port" ]] && continue
    claim="$VE_HOME/slots/$p/claim"
    if ((ok == 0)) && [[ -f $claim && $(cd "$(cat "$claim")" 2>/dev/null && pwd -P) == "$run_dir" ]]; then
      rm -f "$claim"
      echo "released port $p"
    elif [[ -f $claim ]]; then
      echo "port $p stays claimed until the stack is cleaned up"
    fi
  done
  if ((ok == 0)) || [[ -z $(ve_json_get "$run_json" stack.project) ]]; then
    ve_json_set "$run_json" "status=stopped" "stoppedAt=$(ve_iso)"
  else
    # Kept open, so that cleanup.sh --all tries the stack again.
    ve_json_set "$run_json" "status=cleanup-failed" "cleanupFailedAt=$(ve_iso)"
  fi

  git -C "$VE_CHECKOUT" status --short >"$run_dir/git-status-cleanup.txt"
  if diff -u "$run_dir/git-status-launch.txt" "$run_dir/git-status-cleanup.txt" >"$run_dir/git-status-diff.txt" 2>/dev/null; then
    echo "git status --short is the same as at launch"
  else
    echo "git status --short changed since launch:"
    cat "$run_dir/git-status-diff.txt"
  fi

  echo "evidence: $run_dir/evidence"
  (cd "$run_dir/evidence" && find . -type f | sed 's:^\./:  :' | sort)
  return "$ok"
}

target=${1:-}
[[ -n $target ]] || ve_die "usage: .agents/skills/verify-explorer/scripts/cleanup.sh RUN_DIR | cleanup.sh --all"
status=0
if [[ $target == --all ]]; then
  # Runs of this checkout whose server and launcher are gone; a live or starting run is left alone.
  runs=$(ve_open_runs)
  [[ -n $runs ]] || echo "no open runs for this checkout under $VE_HOME"
  for d in $runs; do
    if ve_run_live "$d"; then
      if [[ $(ve_json_get "$d/run.json" noApp) == true ]]; then
        started=$(ve_json_get "$d/run.json" startedAt)
        age=$(( ($(date -u +%s) - $(date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$started" +%s 2>/dev/null || date -u -d "$started" +%s)) / 60 ))
        echo "stack without the app, its chain still answers: $d, started $started ($age min ago); left alone. If no session uses it any more: .agents/skills/verify-explorer/scripts/cleanup.sh $d"
      else
        echo "live, left alone: $d (its own session stops it with cleanup.sh $d)"
      fi
      continue
    fi
    # A run that is refused (its run.json does not match its folder) does not stop the others.
    (cleanup_run "$d") || status=1
  done
  list_orphans
else
  run_dir=$(ve_run_dir "$target") || exit $?
  cleanup_run "$run_dir" || status=1
fi
exit "$status"
