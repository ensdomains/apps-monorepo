#!/bin/bash
set -eu
infra=$1
override=$2
project=$3
shift 3

# With -p alone, Compose discovers the original project from labels and skips
# default files, even when the checkout or a parent directory has another model.
if [[ $1 == down ]]; then
  exec docker compose --env-file /dev/null -p "$project" "$@"
fi

files=(-f "$infra/docker-compose.yml" -f "$override")
mounted_foundry_works() {
  docker run --rm --pull never --network none --user 1000:1000 \
    -v "$VERIFY_ANVIL:/usr/local/bin/anvil:ro" -v "$VERIFY_CAST:/usr/local/bin/cast:ro" \
    --entrypoint /bin/sh "$BIGNAME_IMAGE" -c 'anvil --version && cast --version' >/dev/null 2>&1
}

# Linux binaries can run on the private Compose network with the existing RPC alias.
if [[ ${VERIFY_NATIVE:-0} == 1 ]]; then
  files+=(-f "$infra/docker-compose.native.yml")
elif [[ $OSTYPE == linux* && -f $infra/docker-compose.foundry.yml ]] &&
  VERIFY_ANVIL=$(type -P anvil) && VERIFY_CAST=$(type -P cast) &&
  { [[ $1 == config ]] || mounted_foundry_works; }; then
  export VERIFY_ANVIL VERIFY_CAST
  files+=(-f "$infra/docker-compose.foundry.yml")
fi

exec docker compose --env-file /dev/null -p "$project" "${files[@]}" --profile bigname "$@"
