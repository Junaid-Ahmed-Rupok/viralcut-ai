"""Drive a RUNNING ViralCut server like a user would: upload a video, find clips,
export the best one, and report time per stage and peak memory.

Usage: python e2e_client.py URL VIDEO OUT_JSON [SERVER_PID]
Standard library only, except psutil for memory if it is installed.
"""

from __future__ import annotations

import http.client
import json
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method,
                                 headers={"Content-Type": "application/json", "Origin": base})
    with OPENER.open(req, timeout=120) as r:
        return json.loads(r.read().decode())


def upload(base: str, video: Path) -> dict:
    u = urllib.parse.urlparse(base)
    conn = http.client.HTTPConnection(u.hostname, u.port, timeout=600)
    size = video.stat().st_size
    conn.putrequest("POST", "/api/uploads?rights=1")
    conn.putheader("Content-Length", str(size))
    conn.putheader("X-Filename", urllib.parse.quote(video.name))
    conn.putheader("Origin", base)
    conn.endheaders()
    with open(video, "rb") as f:
        while chunk := f.read(1 << 20):
            conn.send(chunk)
    r = conn.getresponse()
    out = json.loads(r.read().decode())
    if r.status != 200:
        raise SystemExit(f"upload failed: {out}")
    return out


def wait(base: str, job_id: str, stages: dict[str, float], timeout: float = 7200) -> dict:
    end = time.monotonic() + timeout
    last = None
    while time.monotonic() < end:
        j = call(base, "GET", f"/api/jobs/{job_id}")
        if j["stage"] and j["stage"] != last:
            stages[j["stage"]] = time.monotonic()
            last = j["stage"]
        if j["status"] in ("done", "error", "cancelled"):
            stages["_end"] = time.monotonic()
            return j
        time.sleep(0.5)
    raise SystemExit(f"timeout waiting for {job_id}")


def durations(stages: dict[str, float]) -> dict[str, float]:
    keys = [k for k in stages if k != "_end"]
    out = {}
    for i, k in enumerate(keys):
        nxt = stages[keys[i + 1]] if i + 1 < len(keys) else stages["_end"]
        out[k] = round(nxt - stages[k], 1)
    return out


def main() -> None:
    base, video, out_path = sys.argv[1].rstrip("/"), Path(sys.argv[2]), Path(sys.argv[3])
    pid = int(sys.argv[4]) if len(sys.argv) > 4 else None
    peak = {"mb": 0.0, "sys_mb": 0.0, "base_mb": 0.0}
    stop = threading.Event()
    if pid:
        try:
            import psutil

            def sample() -> None:
                # ViralCut's own process tree plus Ollama (a separate program), since both
                # must fit in the same memory on an 8 GB computer.
                p = psutil.Process(pid)
                peak["base_mb"] = psutil.virtual_memory().used / 2**20
                while not stop.is_set():
                    peak["sys_mb"] = max(peak["sys_mb"], psutil.virtual_memory().used / 2**20)
                    try:
                        procs = [p, *p.children(recursive=True)]
                        procs += [q for q in psutil.process_iter(["name"])
                                  if (q.info["name"] or "").lower().startswith("ollama")]
                        total = 0
                        for q in {x.pid: x for x in procs}.values():
                            try:
                                total += q.memory_info().rss
                            except Exception:
                                pass
                        peak["mb"] = max(peak["mb"], total / 2**20)
                    except Exception:
                        pass
                    time.sleep(0.5)

            threading.Thread(target=sample, daemon=True).start()
        except ImportError:
            pass
    rep: dict = {"video": video.name}
    t0 = time.monotonic()
    up = upload(base, video)
    rep["upload_s"] = round(time.monotonic() - t0, 1)
    proj = up["project"]["id"]
    st: dict[str, float] = {}
    j = wait(base, up["job_id"], st)
    rep["import"] = {"status": j["status"], "seconds": durations(st)}
    p = call(base, "GET", f"/api/projects/{proj}")["project"]
    rep["video_minutes"] = round(p["duration"] / 60, 2)
    st = {}
    t1 = time.monotonic()
    aj = call(base, "POST", f"/api/projects/{proj}/analyze", {"length": "auto"})["job_id"]
    j = wait(base, aj, st)
    rep["analysis"] = {"status": j["status"], "total_s": round(time.monotonic() - t1, 1), "stages_s": durations(st),
                       "error": j.get("error"), "log_tail": [e["m"] for e in j.get("log", [])[-12:]]}
    p = call(base, "GET", f"/api/projects/{proj}")["project"]
    rep["mode"] = p["analysis_mode"]
    rep["language"] = p["language"]
    rep["notes"] = p["notes"]
    clips = call(base, "GET", f"/api/projects/{proj}/clips")["clips"]
    rep["clips"] = [{"title": c["title"], "score": c["score"], "seconds": c["duration"], "text": c["text"][:160]}
                    for c in clips]
    if p["has_transcript"]:
        tr = call(base, "GET", f"/api/projects/{proj}/transcript")
        rep["transcript_sample"] = " ".join(s["text"] for s in tr["sentences"][:6])
        rep["words"] = len(tr["words"])
    if clips:
        st = {}
        t2 = time.monotonic()
        ej = call(base, "POST", f"/api/clips/{clips[0]['id']}/export", {})["job_id"]
        j = wait(base, ej, st)
        rep["export"] = {"status": j["status"], "total_s": round(time.monotonic() - t2, 1), "stages_s": durations(st),
                         "result": (j.get("result") or {}).get("export"), "error": j.get("error")}
    stop.set()
    rep["peak_memory_mb"] = round(peak["mb"]) if peak["mb"] else None
    if peak["sys_mb"]:
        # Whole-computer memory in use: before the run, and the highest during it.
        rep["system_memory_mb"] = {"before": round(peak["base_mb"]), "peak": round(peak["sys_mb"]),
                                   "added_by_run": round(peak["sys_mb"] - peak["base_mb"])}
    out_path.write_text(json.dumps(rep, indent=2, ensure_ascii=False), "utf-8")
    print(json.dumps(rep, indent=2, ensure_ascii=False))
    ok = rep["analysis"]["status"] == "done" and clips and rep.get("export", {}).get("status") == "done"
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
