#!/bin/bash
set -eu
infra=$1
override=$2
project=$3
shift 3

files=(-f "$infra/docker-compose.yml" -f "$override")
# Linux binaries can run on the private Compose network with the existing RPC alias.
if [[ ${VERIFY_NATIVE:-0} == 1 ]]; then
  files+=(-f "$infra/docker-compose.native.yml")
elif [[ $OSTYPE == linux* && -f $infra/docker-compose.foundry.yml ]] &&
  VERIFY_ANVIL=$(type -P anvil) && VERIFY_CAST=$(type -P cast); then
  export VERIFY_ANVIL VERIFY_CAST
  files+=(-f "$infra/docker-compose.foundry.yml")
fi

exec docker compose --env-file /dev/null -p "$project" "${files[@]}" --profile bigname "$@"
