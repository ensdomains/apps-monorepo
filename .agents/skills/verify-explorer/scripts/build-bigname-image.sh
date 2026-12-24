#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/build-bigname-image.sh
# Build the pinned bigname commit on the current engine only when launch.sh stack asks for it.
# Check both settings of the Sepolia start switch before tagging the image.
#
# VERIFY_EXPLORER_BIGNAME_SOURCE: where the commit comes from. Default: bigname's public GitHub
# repository. Another git address, or the path of a local clone (read with git only; nothing in it
# changes).
# Prints IMAGE=<tag> last. Exit 0: image ready. 1: fetch, build or check failed. 2: bad usage or conflicting tag.
source "$(dirname "$0")/lib.sh"
source "$VE_SCRIPTS/stack-lib.sh"
# The build context keeps the files' usual modes: the image's user must be able to read them.
umask 022

[[ $# -eq 0 ]] || ve_die "usage: .agents/skills/verify-explorer/scripts/build-bigname-image.sh (no arguments; see VERIFY_EXPLORER_BIGNAME_SOURCE)"
command -v docker >/dev/null || ve_die "docker is not installed"
docker info >/dev/null 2>&1 || ve_die "no Docker engine answers on $(ve_engine_label)"

image=$(ve_bigname_image)
source=${VERIFY_EXPLORER_BIGNAME_SOURCE:-$VE_BIGNAME_REPO}
short=${VE_BIGNAME_COMMIT:0:12}
echo "engine: $(ve_engine_label)" >&2
echo "image: $image (bigname $VE_BIGNAME_COMMIT)" >&2

if ve_bigname_cached "$image"; then
  echo "image $image is present already; nothing to build" >&2
  echo "IMAGE=$image"
  exit 0
fi

work_name="$(ve_now)-$short-$$"
work="$VE_HOME/bigname-build/$work_name"
src="$work/src"
mkdir -p "$work"
log="$work/build.log"
echo "work folder: $work (its clone is removed at the end; build.log and switch-off.txt stay)" >&2
trap 've_remove_owned "$src" "$VE_HOME/bigname-build" src >/dev/null 2>&1 || echo "verify-explorer: the clone at $src could not be removed" >&2' EXIT

# 1. bigname at the fixed commit. A local clone is cloned from (git reads its objects; nothing in it changes).
if [[ -d $source ]]; then
  echo "source: local clone $source" >&2
  git -C "$source" cat-file -e "$VE_BIGNAME_COMMIT^{commit}" 2>/dev/null ||
    { echo "verify-explorer: $source has no commit $VE_BIGNAME_COMMIT" >&2; exit 1; }
  git clone --quiet --no-checkout --no-hardlinks "$source" "$src" >>"$log" 2>&1 ||
    { echo "verify-explorer: git clone of $source failed (see $log)" >&2; exit 1; }
  git -C "$src" checkout --quiet --detach "$VE_BIGNAME_COMMIT" >>"$log" 2>&1 ||
    { echo "verify-explorer: checkout of $VE_BIGNAME_COMMIT failed (see $log)" >&2; exit 1; }
else
  echo "source: $source" >&2
  git init --quiet "$src"
  git -C "$src" fetch --quiet --depth 1 "$source" "$VE_BIGNAME_COMMIT" >>"$log" 2>&1 ||
    { echo "verify-explorer: fetching $VE_BIGNAME_COMMIT from $source failed (see $log)" >&2; exit 1; }
  git -C "$src" checkout --quiet --detach FETCH_HEAD >>"$log" 2>&1 ||
    { echo "verify-explorer: checkout of the fetched commit failed (see $log)" >&2; exit 1; }
fi
[[ $(git -C "$src" rev-parse HEAD) == "$VE_BIGNAME_COMMIT" ]] ||
  { echo "verify-explorer: the source gave $(git -C "$src" rev-parse HEAD), not $VE_BIGNAME_COMMIT" >&2; exit 1; }

# 2. Build the checked-out commit on the current engine.
echo "building (log: $log); a first build on this engine downloads the Rust and Ubuntu images and compiles bigname" >&2
t0=$(ve_ms)
if ! docker build --progress=plain \
  --build-arg "BIGNAME_BUILD_SHA=$short" \
  --label "verify-explorer.bigname-commit=$VE_BIGNAME_COMMIT" \
  --iidfile "$work/image.id" "$src" >>"$log" 2>&1; then
  tail -n 20 "$log" >&2
  echo "verify-explorer: docker build failed after $((($(ve_ms) - t0) / 1000)) s (see $log)" >&2
  exit 1
fi
image_id=$(cat "$work/image.id" 2>/dev/null || true)
[[ -n $image_id ]] || { echo "verify-explorer: the build finished without an image id" >&2; exit 1; }
echo "built $image_id (not tagged until the switch check passes) in $((($(ve_ms) - t0) / 1000)) s" >&2

# 3. The switch is off by default: a Sepolia source that starts above block zero is refused without
#    BIGNAME_DEV_ALLOW_SEPOLIA_START and admitted with it set to 1 (which then stops at the missing RPC).
#    No network, no database; each container is removed when it ends.
switch_run() {
  docker run --rm --network none --label "verify-explorer.image-check=$$" --entrypoint phase-runner \
    -e BIGNAME_PHASE_RUNNER_SOURCES=ethereum-sepolia:anvil:drpc:ethereum_head:12000000=SOURCE_RPC_URL \
    -e SOURCE_RPC_URL=http://127.0.0.1:9 -e BIGNAME_DATABASE_URL=postgresql://check:check@127.0.0.1:9/check \
    -e BIGNAME_PHASE_RUNNER_VERIFICATION_DATABASE_URL=postgresql://check:check@127.0.0.1:9/check -e RUST_LOG=info \
    -e BIGNAME_PHASE_RUNNER_MANIFESTS_ROOT=/app/manifests/sepolia -e BIGNAME_PHASE_RUNNER_CHAINS=ethereum-sepolia \
    "$@" "$image_id" run 2>&1
}
off=$(perl -e 'alarm shift; exec @ARGV' 60 bash -c "$(declare -f switch_run); image_id=$image_id; switch_run" 2>&1) && off_rc=0 || off_rc=$?
on=$(perl -e 'alarm shift; exec @ARGV' 60 bash -c "$(declare -f switch_run); image_id=$image_id; switch_run -e BIGNAME_DEV_ALLOW_SEPOLIA_START=1" 2>&1) && on_rc=0 || on_rc=$?
{
  echo "without BIGNAME_DEV_ALLOW_SEPOLIA_START: exit $off_rc"
  echo "$off" | tail -n 5
  echo "with BIGNAME_DEV_ALLOW_SEPOLIA_START=1: exit $on_rc"
  echo "$on" | tail -n 5
} | tee "$work/switch-off.txt" >&2
if ((off_rc == 0)) || [[ $off != *"Sepolia intake must start at block zero"* ]] || [[ $on != *dev_sepolia_start_allowed* ]]; then
  echo "verify-explorer: the switch check failed (see $work/switch-off.txt): the image must refuse the start without the variable and warn with it" >&2
  exit 1
fi
ve_bigname_cached "$image" || docker tag "$image_id" "$image"
echo "switch: off by default, on only with BIGNAME_DEV_ALLOW_SEPOLIA_START=1; tagged $image" >&2
echo "IMAGE=$image"
