from __future__ import annotations

import subprocess
import threading
from dataclasses import dataclass, field


@dataclass
class JobState:
    cancel_requested: bool = False
    process: subprocess.Popen[str] | None = None
    thread: threading.Thread | None = field(default=None, repr=False)


_lock = threading.Lock()
_jobs: dict[str, JobState] = {}


def register(run_id: str) -> JobState:
    state = JobState()
    with _lock:
        _jobs[run_id] = state
    return state


def get(run_id: str) -> JobState | None:
    with _lock:
        return _jobs.get(run_id)


def set_process(run_id: str, process: subprocess.Popen[str] | None) -> None:
    with _lock:
        state = _jobs.get(run_id)
        if state:
            state.process = process


def request_cancel(run_id: str) -> bool:
    with _lock:
        state = _jobs.get(run_id)
        if not state:
            return False
        state.cancel_requested = True
        proc = state.process
    if proc and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
    return True


def is_cancelled(run_id: str) -> bool:
    with _lock:
        state = _jobs.get(run_id)
        return bool(state and state.cancel_requested)


def cleanup(run_id: str) -> None:
    with _lock:
        _jobs.pop(run_id, None)
