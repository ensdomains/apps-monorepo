#!/usr/bin/env bash
# Usage: .agents/skills/verify-explorer/scripts/probe.sh RUN_DIR <path> [--label text] [--accept html|any] [--expect-status N] [--expect-type type]
# Requests http://localhost:<run port><path> and saves the request, status, headers and body
# under RUN_DIR/evidence/probes/<time>-<label>/. Prints a summary.
# Exit 0: request made and every expectation held. 1: an expectation failed. 2: usage or run-health error.
source "$(dirname "$0")/lib.sh"

run_dir=$(ve_run_dir "${1:-}")
req_path=${2:-}
[[ $req_path == /* ]] || ve_die "usage: .agents/skills/verify-explorer/scripts/probe.sh RUN_DIR </path> [--label text] [--accept html|any] [--expect-status N] [--expect-type type]"
shift 2
label='' accept=any expect_status='' expect_type=''
while (($#)); do
  case $1 in
  --label) label=${2:?--label needs a value}; shift 2 ;;
  --accept) accept=${2:?--accept needs html or any}; shift 2 ;;
  --expect-status) expect_status=${2:?--expect-status needs a number}; shift 2 ;;
  --expect-type) expect_type=${2:?--expect-type needs a type}; shift 2 ;;
  *) ve_die "unknown argument $1" ;;
  esac
done
case $accept in
html) accept_header='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' ;;
any) accept_header='*/*' ;;
*) ve_die "--accept must be html or any" ;;
esac

run_json="$run_dir/run.json"
port=$(ve_json_get "$run_json" port)
pid=$(ve_json_get "$run_json" pid)
ve_in_range "$port" || ve_die "run port '$port' is outside the allowed range $VE_PORTS"
ve_alive "$pid" || ve_die "server pid $pid of this run is not alive; relaunch"
[[ " $(ve_port_pids "$port" | tr '\n' ' ') " == *" $pid "* ]] || ve_die "port $port is not held by pid $pid; relaunch"

[[ -n $label ]] || label=$(echo "$req_path" | tr -c 'A-Za-z0-9.\n' '-' | sed 's/--*/-/g; s/^-//; s/-$//' | cut -c1-60)
[[ -n $label ]] || label=root
dir="$run_dir/evidence/probes/$(ve_now)-$label"
n=2
base=$dir
while [[ -e $dir ]]; do dir="$base-$n"; n=$((n + 1)); done
mkdir -p "$dir"

{
  echo "GET http://localhost:$port$req_path"
  echo "Accept: $accept_header"
  echo "time: $(ve_iso)"
  echo "run: $(ve_json_get "$run_json" id) ($(ve_json_get "$run_json" mode))"
} >"$dir/request.txt"

meta=$(curl -s -m 90 -D "$dir/response-headers.txt" -o "$dir/body.raw" \
  -H "Accept: $accept_header" \
  -w '%{http_code}\t%{content_type}\t%{size_download}\t%{time_total}' \
  "http://localhost:$port$req_path") || ve_die "curl failed for $req_path (exit $?)"
IFS=$'\t' read -r status ctype bytes seconds <<<"$meta"
echo "$status" >"$dir/status.txt"

case $ctype in
image/png*) ext=png ;;
image/svg*) ext=svg ;;
image/jpeg*) ext=jpg ;;
image/webp*) ext=webp ;;
image/gif*) ext=gif ;;
text/html*) ext=html ;;
application/json*) ext=json ;;
text/plain*) ext=txt ;;
text/css*) ext=css ;;
*javascript*) ext=js ;;
*) ext=bin ;;
esac
mv "$dir/body.raw" "$dir/body.$ext"
body="$dir/body.$ext"

cache=$(awk 'tolower($1) == "cache-control:" { $1 = ""; sub(/^ /, ""); sub(/\r$/, ""); print; exit }' "$dir/response-headers.txt")
summary=(
  "path: $req_path"
  "status: $status"
  "type: ${ctype:-none}"
  "bytes: $bytes"
  "time: ${seconds}s"
  "cache-control: ${cache:-none}"
)
if [[ $ext == png ]]; then
  summary+=("image: $(file -b "$body")")
fi
if [[ $ext == html ]]; then
  meta_value() {
    { grep -o "<meta property=\"$1\" content=\"[^\"]*\"" "$body" || true; } | head -1 | sed 's/.*content="//; s/"$//'
  }
  title=$(sed -n 's:.*<title>\(.*\)</title>.*:\1:p' "$body" | head -1 || true)
  og_title=$(meta_value og:title)
  og_image=$(meta_value og:image)
  og_alt=$(meta_value og:image:alt)
  og_description=$(meta_value og:description)
  summary+=(
    "title: ${title:-none}"
    "og:title: ${og_title:-none}"
    "og:image: ${og_image:-none}"
    "og:image:alt: ${og_alt:-none}"
    "og:description: ${og_description:-none}"
  )
fi
failed=0
if [[ -n $expect_status && $status != "$expect_status" ]]; then
  summary+=("EXPECTATION FAILED: status $status, expected $expect_status")
  failed=1
fi
if [[ -n $expect_type && $ctype != "$expect_type"* ]]; then
  summary+=("EXPECTATION FAILED: type ${ctype:-none}, expected $expect_type")
  failed=1
fi
summary+=("evidence: $dir")
printf '%s\n' "${summary[@]}" | tee "$dir/summary.txt"
exit "$failed"
