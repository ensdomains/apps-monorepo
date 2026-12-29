#!/usr/bin/env bash

VE_LABEL=verify-explorer.run
# This bigname commit includes the dev-only Sepolia start switch.
VE_BIGNAME_COMMIT=1f7eeebc7942637361aa781738bb8f2b5f5bbddd
VE_BIGNAME_REPO=https://github.com/ensdomains/bigname.git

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

  [[ -n $VE_PROJECT ]] || ve_die "$run_dir is not a stack run (run.json has no stack.project)"
  [[ $(dirname "$run_dir") == "$VE_HOME/runs" && $VE_RUN_ID == "$(basename "$run_dir")" ]] ||
    ve_die "run.json in $run_dir names run '$VE_RUN_ID', which is not the folder's own run under $VE_HOME/runs; nothing was touched"
  [[ $VE_RUN_ID =~ $VE_RUN_ID_PATTERN ]] || ve_die "'$VE_RUN_ID' is not a run id launch.sh makes; nothing was touched"
  expected=$(ve_project_of "$VE_RUN_ID")
  [[ $VE_PROJECT == "$expected" ]] ||
    ve_die "run.json names the Compose project '$VE_PROJECT', but run $VE_RUN_ID owns '$expected'; nothing was touched"
}


# The reason the current engine is not the run's, or nothing when it is.
ve_engine_problem() {
  local now
  now=$(ve_engine_id)
  [[ -n $now && $now == "$VE_ENGINE_ID" ]] && return 0
  printf 'run %s uses the Docker engine with id %s, but %s answers with id %s' \
    "$VE_RUN_ID" "${VE_ENGINE_ID:-unknown}" "$(ve_engine_label)" "${now:-none}"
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
