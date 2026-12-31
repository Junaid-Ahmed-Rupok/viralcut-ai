#!/usr/bin/env bash
# Full run against the real server process (streamed upload with curl), sampling
# the memory of the server and its FFmpeg children every half second.
# Usage: tests/tools/bench_server.sh VIDEO [PORT]
set -euo pipefail
VIDEO="$1"; PORT="${2:-8790}"
HERE="$(cd "$(dirname "$0")" && pwd)"; BACK="$HERE/../.."
DATA="$(mktemp -d)"
VIRALCUT_DATA="$DATA" "$BACK/../.venv/bin/python" "$HERE/serve_with_fakes.py" "$PORT" --varied >/tmp/bench_server.log 2>&1 &
SPID=$!
trap 'kill $SPID 2>/dev/null || true' EXIT
for i in $(seq 1 60); do curl -s "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 0.5; done
peak=0
sample() { local t=0; for p in $SPID $(pgrep -P $SPID || true); do r=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null || echo 0); t=$((t + r)); done; [ $t -gt $peak ] && peak=$t; true; }
api() { curl -s -H "Origin: http://127.0.0.1:$PORT" "$@"; }
t0=$(date +%s.%N)
RES=$(api -X POST -T "$VIDEO" -H "X-Filename: $(basename "$VIDEO")" -H "Content-Type: application/octet-stream" "http://127.0.0.1:$PORT/api/uploads?rights=1")
PID=$(echo "$RES" | python3 -c 'import sys,json; print(json.load(sys.stdin)["project"]["id"])')
JOB=$(echo "$RES" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
t_up=$(date +%s.%N)
wait_job() { while :; do sample; S=$(api "http://127.0.0.1:$PORT/api/jobs/$1"); st=$(echo "$S" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["status"], d["stage"])'); echo "$(date +%s.%N) $st" >> /tmp/bench_stages.txt; case "$st" in done*|error*|cancelled*) break;; esac; sleep 0.5; done; }
: > /tmp/bench_stages.txt
wait_job "$JOB"; t_imp=$(date +%s.%N)
AJ=$(api -X POST -H "Content-Type: application/json" -d '{"length":"auto"}' "http://127.0.0.1:$PORT/api/projects/$PID/analyze" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
wait_job "$AJ"; t_an=$(date +%s.%N)
CID=$(api "http://127.0.0.1:$PORT/api/projects/$PID/clips" | python3 -c 'import sys,json; c=json.load(sys.stdin)["clips"]; print(c[0]["id"], len(c), c[0]["duration"])')
set -- $CID
EJ=$(api -X POST -H "Content-Type: application/json" -d '{}' "http://127.0.0.1:$PORT/api/clips/$1/export" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
wait_job "$EJ"; t_ex=$(date +%s.%N)
python3 - "$t0" "$t_up" "$t_imp" "$t_an" "$t_ex" "$peak" "$2" "$3" <<'PY'
import sys
t0, up, imp, an, ex, peak, n, d = sys.argv[1:]
t0, up, imp, an, ex = map(float, (t0, up, imp, an, ex))
stages = {}
prev = None
for line in open("/tmp/bench_stages.txt"):
    parts = line.split()
    if len(parts) < 3:
        continue
    t, status, stage = float(parts[0]), parts[1], parts[2]
    if prev and prev[1] != stage:
        stages.setdefault(prev[1], 0)
    if prev:
        stages[prev[1]] = stages.get(prev[1], 0) + (t - prev[0])
    prev = (t, stage)
print(f"upload {up - t0:.1f} s, import {imp - up:.1f} s, analysis {an - imp:.1f} s, export {ex - an:.1f} s")
print("time per stage (s):", {k: round(v, 1) for k, v in stages.items()})
print(f"clips: {n}; exported clip length {float(d):.1f} s; peak memory (server + FFmpeg children): {int(peak) / 1024:.0f} MB")
PY
