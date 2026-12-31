"""In-process job queue saved in SQLite.

Two lanes: "heavy" (analysis, rendering, model downloads) runs one job at a
time, so an 8 GB computer never holds two AI models or two encoders at once.
"light" (probing a new import, drawing its waveform) runs beside it.
Job state is written to the database, so a refresh or restart loses nothing:
jobs that were running when the app stopped are queued again and resume from
their last checkpoint.
"""

from __future__ import annotations

import subprocess
import threading
import time
import traceback
from dataclasses import dataclass, field
from typing import Any, Callable

from . import db
from .bus import bus
from .errors import Cancelled, UserError

Handler = Callable[["JobContext"], dict[str, Any] | None]
_handlers: dict[str, Handler] = {}
_stages: dict[str, list[str]] = {}
_lanes: dict[str, str] = {}


def register(kind: str, stages: list[str], lane: str = "heavy") -> Callable[[Handler], Handler]:
    def deco(fn: Handler) -> Handler:
        _handlers[kind] = fn
        _stages[kind] = stages
        _lanes[kind] = lane
        return fn

    return deco


def job_to_dict(j: db.Job) -> dict[str, Any]:
    return {
        "id": j.id,
        "kind": j.kind,
        "project_id": j.project_id,
        "clip_id": j.clip_id,
        "status": j.status,
        "stage": j.stage,
        "stages": j.stages,
        "stages_done": j.stages_done,
        "percent": round(j.percent, 1),
        "message": j.message,
        "eta_seconds": j.eta_seconds,
        "log": j.log[-200:],
        "result": j.result,
        "error": j.error,
        "created_at": j.created_at.isoformat() if j.created_at else None,
        "started_at": j.started_at.isoformat() if j.started_at else None,
        "finished_at": j.finished_at.isoformat() if j.finished_at else None,
    }


@dataclass
class JobContext:
    job_id: str
    kind: str
    payload: dict[str, Any]
    checkpoint: dict[str, Any]
    project_id: str | None
    clip_id: str | None
    _manager: "JobManager"
    _procs: list[subprocess.Popen[bytes]] = field(default_factory=list)
    _last_write: float = 0.0
    _state: dict[str, Any] = field(default_factory=dict)

    # --- cancellation -------------------------------------------------
    @property
    def cancelled(self) -> bool:
        return self.job_id in self._manager._cancel_flags

    def check_cancel(self) -> None:
        if self.cancelled:
            raise Cancelled()

    def register_process(self, proc: subprocess.Popen[bytes]) -> None:
        self._procs.append(proc)
        if self.cancelled:
            _kill(proc)

    def unregister_process(self, proc: subprocess.Popen[bytes]) -> None:
        if proc in self._procs:
            self._procs.remove(proc)

    def kill_processes(self) -> None:
        for p in list(self._procs):
            _kill(p)

    # --- progress -----------------------------------------------------
    def stage(self, name: str, message: str = "") -> None:
        self._state["stage"] = name
        self._state["percent"] = 0.0
        self._state["eta"] = None
        if message:
            self._state["message"] = message
        self.log(message or f"Started: {name}")
        self._flush(force=True)

    def progress(self, percent: float, message: str | None = None, eta: float | None = None) -> None:
        self._state["percent"] = max(0.0, min(100.0, percent))
        if message is not None:
            self._state["message"] = message
        self._state["eta"] = eta
        self._flush()

    def stage_done(self, name: str, message: str = "") -> None:
        done = self._state.setdefault("stages_done", [])
        if name not in done:
            done.append(name)
        self._state["percent"] = 100.0
        if message:
            self._state["message"] = message
            self.log(message)
        self._flush(force=True)

    def log(self, message: str) -> None:
        self._state.setdefault("log", []).append({"t": time.time(), "m": message})
        self._state["log"] = self._state["log"][-300:]

    def save_checkpoint(self, data: dict[str, Any]) -> None:
        self.checkpoint.update(data)
        with db.session() as s:
            j = s.get(db.Job, self.job_id)
            if j is not None:
                j.checkpoint = dict(self.checkpoint)

    def emit(self, event: dict[str, Any]) -> None:
        """Push a custom event (for example a newly found highlight)."""
        bus.publish({"type": "job_event", "job_id": self.job_id, "project_id": self.project_id, **event})

    def _flush(self, force: bool = False) -> None:
        nowt = time.monotonic()
        st = self._state
        event = {
            "type": "job",
            "job": {
                "id": self.job_id,
                "kind": self.kind,
                "project_id": self.project_id,
                "clip_id": self.clip_id,
                "status": "running",
                "stage": st.get("stage", ""),
                "stages_done": st.get("stages_done", []),
                "percent": round(st.get("percent", 0.0), 1),
                "message": st.get("message", ""),
                "eta_seconds": st.get("eta"),
            },
        }
        bus.publish(event)
        if not force and nowt - self._last_write < 0.75:
            return
        self._last_write = nowt
        with db.session() as s:
            j = s.get(db.Job, self.job_id)
            if j is None:
                return
            j.stage = st.get("stage", "")
            j.stages_done = list(st.get("stages_done", []))
            j.percent = st.get("percent", 0.0)
            j.message = st.get("message", "")
            j.eta_seconds = st.get("eta")
            j.log = list(st.get("log", []))


def _kill(proc: subprocess.Popen[bytes]) -> None:
    try:
        if proc.poll() is None:
            proc.kill()
    except Exception:
        pass


class JobManager:
    def __init__(self) -> None:
        self._wake = threading.Condition()
        self._threads: list[threading.Thread] = []
        self._stop = False
        self._cancel_flags: set[str] = set()
        self._contexts: dict[str, JobContext] = {}

    # --- lifecycle ----------------------------------------------------
    def start(self) -> None:
        self._stop = False
        with db.session() as s:
            # Jobs that were running when the app stopped resume from their checkpoint.
            for j in s.query(db.Job).filter(db.Job.status == "running").all():
                j.status = "queued"
                j.log = list(j.log) + [{"t": time.time(), "m": "App restarted; resuming from the last saved step."}]
        for lane in ("heavy", "light"):
            t = threading.Thread(target=self._worker, args=(lane,), name=f"jobs-{lane}", daemon=True)
            t.start()
            self._threads.append(t)

    def stop(self, timeout: float = 5.0) -> None:
        self._stop = True
        for ctx in list(self._contexts.values()):
            ctx.kill_processes()
        with self._wake:
            self._wake.notify_all()
        for t in self._threads:
            t.join(timeout)
        self._threads = []

    # --- public API ---------------------------------------------------
    def submit(
        self,
        kind: str,
        payload: dict[str, Any] | None = None,
        project_id: str | None = None,
        clip_id: str | None = None,
    ) -> str:
        if kind not in _handlers:
            raise ValueError(f"unknown job kind {kind}")
        with db.session() as s:
            j = db.Job(
                kind=kind,
                lane=_lanes[kind],
                payload=payload or {},
                project_id=project_id,
                clip_id=clip_id,
                stages=_stages[kind],
                status="queued",
                message="Waiting in the queue",
            )
            s.add(j)
            s.flush()
            jid = j.id
            snapshot = job_to_dict(j)
        bus.publish({"type": "job", "job": snapshot})
        with self._wake:
            self._wake.notify_all()
        return jid

    def cancel(self, job_id: str) -> bool:
        with db.session() as s:
            j = s.get(db.Job, job_id)
            if j is None or j.status in ("done", "error", "cancelled"):
                return False
            j.cancel_requested = True
            if j.status == "queued":
                j.status = "cancelled"
                j.message = "Cancelled before it started"
                j.finished_at = db.now()
                bus.publish({"type": "job", "job": job_to_dict(j)})
                return True
        self._cancel_flags.add(job_id)
        ctx = self._contexts.get(job_id)
        if ctx is not None:
            ctx.kill_processes()
        return True

    def wait(self, job_id: str, timeout: float = 600.0) -> dict[str, Any]:
        """Block until a job finishes (used by tests and scripts)."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            with db.session() as s:
                j = s.get(db.Job, job_id)
                if j is not None and j.status in ("done", "error", "cancelled"):
                    return job_to_dict(j)
            time.sleep(0.1)
        raise TimeoutError(job_id)

    # --- worker -------------------------------------------------------
    def _next(self, lane: str) -> db.Job | None:
        with db.session() as s:
            j = (
                s.query(db.Job)
                .filter(db.Job.status == "queued", db.Job.lane == lane)
                .order_by(db.Job.created_at)
                .first()
            )
            if j is None:
                return None
            j.status = "running"
            j.started_at = j.started_at or db.now()
            j.message = "Starting"
            s.flush()
            s.expunge(j)
            return j

    def _worker(self, lane: str) -> None:
        while not self._stop:
            job = self._next(lane)
            if job is None:
                with self._wake:
                    self._wake.wait(timeout=1.0)
                continue
            self._run(job)

    def _run(self, job: db.Job) -> None:
        ctx = JobContext(
            job_id=job.id,
            kind=job.kind,
            payload=dict(job.payload or {}),
            checkpoint=dict(job.checkpoint or {}),
            project_id=job.project_id,
            clip_id=job.clip_id,
            _manager=self,
        )
        ctx._state = {"stages_done": list(job.stages_done or []), "log": list(job.log or [])}
        self._contexts[job.id] = ctx
        status, result, error = "done", None, None
        try:
            result = _handlers[job.kind](ctx)
            if ctx.cancelled:
                raise Cancelled()
        except Cancelled:
            status = "cancelled"
        except UserError as e:
            status, error = "error", e.to_dict()
        except MemoryError:
            status = "error"
            error = UserError(
                "Ran out of memory",
                "This computer ran out of free memory during this step.",
                "Close other apps, or pick a smaller speech or language model in Settings, then try again.",
                code="low_memory",
            ).to_dict()
        except Exception as e:  # noqa: BLE001 - every failure must reach the user
            status = "error"
            error = UserError(
                "Something went wrong",
                "An unexpected error stopped this job.",
                "Try again. If it keeps happening, open the technical details and check the log.",
                details=f"{type(e).__name__}: {e}\n{traceback.format_exc()[-3000:]}",
                code="internal",
            ).to_dict()
        finally:
            ctx.kill_processes()
            self._contexts.pop(job.id, None)
            self._cancel_flags.discard(job.id)
        if status == "cancelled":
            ctx.log("Cancelled. Temporary files were removed.")
        elif status == "error" and error:
            ctx.log(f"Error: {error['title']}")
        else:
            ctx.log("Finished")
        with db.session() as s:
            j = s.get(db.Job, job.id)
            if j is None:
                return
            if self._stop and status == "cancelled" and not j.cancel_requested:
                # App is shutting down: keep the job so it resumes next start.
                j.status = "queued"
                return
            j.status = status
            j.result = result
            j.error = error
            j.finished_at = db.now()
            j.stage = ctx._state.get("stage", j.stage)
            j.stages_done = list(ctx._state.get("stages_done", []))
            j.log = list(ctx._state.get("log", []))
            if status == "done":
                j.percent = 100.0
                j.message = (result or {}).get("message", "Done")
                j.eta_seconds = None
            elif status == "cancelled":
                j.message = "Cancelled"
            else:
                j.message = error["title"] if error else "Error"
            snapshot = job_to_dict(j)
        bus.publish({"type": "job", "job": snapshot})


manager = JobManager()
