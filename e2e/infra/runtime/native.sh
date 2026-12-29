#!/bin/bash
set -eu

if [[ $1 == available ]]; then
  [[ $OSTYPE == darwin* ]] && type -P anvil >/dev/null && type -P cast >/dev/null
  exit $?
fi

root=$(cd "$2" && pwd -P)
export HOME="$root/native-foundry"
port=$3
export ETH_RPC_URL="http://127.0.0.1:$port"

owned() {
  local cmd
  cmd=$(ps -ww -p "$pid" -o command=) || return 1
  [[ $cmd == *"anvil --fork-url "* && $cmd == *" --port $port --cache-path $HOME" ]] ||
    { echo "Native Anvil ownership mismatch" >&2; exit 1; }
}

ready() {
  lsof -nP -a -p "$pid" -iTCP:"$port" -sTCP:LISTEN >/dev/null &&
    [[ $(cast chain-id 2>/dev/null) == 11155111 ]]
}

case $1 in
  start)
    [[ $5 =~ ^127\.0\.0\.1:[0-9]+$ ]] || exit 1
    curl -fsS --retry 5 --retry-all-errors --retry-delay 1 -m 3 -d '[]' "http://$5" >/dev/null
    mkdir -m 700 "$HOME"
    cd "$HOME"
    nohup anvil --fork-url "http://$5" --fork-block-number "$4" \
      --fork-chain-id 11155111 --chain-id 11155111 --slots-in-an-epoch 32 \
      --hardfork bpo2 --retries 20 --timeout 120000 --fork-retry-backoff 2000 \
      --host 127.0.0.1 --port "$port" --cache-path "$HOME" </dev/null >anvil.log 2>&1 &
    pid=$!
    echo "$pid" > "$HOME/pid" || { kill "$pid"; exit 1; }
    until ready; do
      kill -0 "$pid" 2>/dev/null && ((SECONDS < 180)) ||
        { echo "Native Anvil failed; see $HOME/anvil.log" >&2; exit 1; }
      sleep 1
    done
    ;;
  status)
    read -r pid < "$HOME/pid"
    owned && ready
    ;;
  stop)
    [[ -f $HOME/pid ]] || exit 0
    read -r pid < "$HOME/pid"
    [[ $pid =~ ^[1-9][0-9]*$ ]] || exit 1
    owned || exit 0
    kill "$pid"
    while kill -0 "$pid" 2>/dev/null; do
      ((SECONDS < 15)) || exit 1
      sleep 0.1
    done
    ;;
  *) exit 2 ;;
esac
