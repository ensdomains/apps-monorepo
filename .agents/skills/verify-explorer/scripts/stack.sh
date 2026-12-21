#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/stack.sh RUN_DIR <command> [args]
#   status                  head, safe and finalized blocks; bigname's indexed block and status; the runner's state
#   cast <cast args...>     Foundry's cast inside the run's Anvil container, against that Anvil (ETH_RPC_URL is set)
#   api <path>              GET on the run's bigname API, such as /v1/names/<name>
# Only for a stack run this skill launched. cast and api keep their output as
# evidence in RUN_DIR/evidence/chain/<time>-<command>.txt and print STACK_EVIDENCE=<file> last.
source "$(dirname "$0")/lib.sh"
source "$VE_SCRIPTS/stack-lib.sh"

usage() { ve_die "usage: .agents/skills/verify-explorer/scripts/stack.sh RUN_DIR status|cast <args...>|api <path>"; }
run_dir=$(ve_run_dir "${1:-}")
command=${2:-}
[[ -n $command ]] || usage
shift 2
[[ $(ve_json_get "$run_dir/run.json" mode) == stack ]] || ve_die "$run_dir is not a stack run"
[[ $(ve_json_get "$run_dir/run.json" status) == running ]] || ve_die "run $(basename "$run_dir") is $(ve_json_get "$run_dir/run.json" status), not running"
ve_stack_load "$run_dir"
problem=$(ve_engine_problem)
[[ -z $problem ]] || ve_die "$problem; nothing was asked of Docker"
ve_redact_init "$VE_COPY/docker-compose.yml"

# evidence COMMAND: a new evidence file for this call.
evidence() {
  local dir="$run_dir/evidence/chain" file n=2
  mkdir -p "$dir"
  file="$dir/$(ve_now)-$1.txt"
  while [[ -e $file ]]; do
    file="$dir/$(ve_now)-$1-$n.txt"
    n=$((n + 1))
  done
  echo "$file"
}

result=0
case $command in
status)
  head=$(ve_head || echo 0)
  safe=$(ve_tag_number safe || echo '?')
  finalized=$(ve_tag_number finalized || echo '?')
  read -r indexed bigname_status < <(ve_bigname_view)
  runner=$(ve_container bigname-runner)
  state=$([[ -n $runner ]] && docker inspect -f '{{.State.Status}}, {{.RestartCount}} restart(s)' "$runner" || echo missing)
  stopped=$([[ -n $runner ]] && docker logs "$runner" 2>&1 | awk -v s="$VE_RUNNER_STOPPED" 'index($0, s) { n++ } END { print n + 0 }' || echo 0)
  echo "anvil 127.0.0.1:$VE_ANVIL_PORT: head $head, safe $safe, finalized $finalized"
  echo "bigname 127.0.0.1:$VE_API_PORT: indexed_block $indexed, status $bigname_status"
  echo "bigname-runner: $state; terminal errors in its log: $stopped"
  ((stopped == 0)) || echo "the runner has stopped (a rewind deeper than 32 blocks?): docker restart $runner"
  exit 0
  ;;
cast)
  (($# > 0)) || usage
  file=$(evidence cast)
  {
    echo "\$ cast $*"
    ve_cast "$@" 2>&1
  } | ve_redact | tee "$file" || result=$?
  ;;
api)
  target=${1:-}
  [[ $target =~ ^/[A-Za-z0-9._~/?\&=%:+-]*$ ]] || ve_die "api needs a path such as /v1/names/example.eth"
  file=$(evidence api)
  {
    echo "GET http://127.0.0.1:$VE_API_PORT$target"
    curl -sS -m 30 -w '\nHTTP %{http_code}\n' "http://127.0.0.1:$VE_API_PORT$target" 2>&1
  } | ve_redact | tee "$file" || result=$?
  ;;
*) usage ;;
esac

# Record the pipeline outcome even if cast exited early or curl returned only a partial response.
if [[ $command == api && $result == 0 ]]; then
  [[ $(tail -n 1 "$file") == "HTTP 200" ]] || result=1
else
  {
    [[ -z $(tail -c 1 "$file") ]] || echo
    if [[ $command == api ]] && ! grep -Eq '^HTTP [0-9]{3}$' "$file"; then
      echo "HTTP 000"
    fi
    echo "exit $result"
  } | tee -a "$file"
fi
echo "STACK_EVIDENCE=$file"
exit "$result"
