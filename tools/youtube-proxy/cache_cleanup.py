"""Reclaim media files without removing playback metadata or a live run's cache."""

from contextlib import contextmanager
import fcntl
import math
import re
import subprocess


DEFAULT_CACHE_IDLE_SECONDS = 30 * 60
CACHE_SWEEP_SECONDS = 60
MEDIA_FILES = ("video.mp4", "audio.mp4")


def positive_seconds(value):
    seconds = float(value)
    if not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("cache_idle_seconds_must_be_positive")
    return seconds


def cleanup_result():
    return {"filesRemoved": 0, "reclaimedBytes": 0, "errors": []}


def remove_cache_file(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return 0, 0
    path.unlink()
    return 1, info.st_blocks * 512


def cleanup_error(path, error):
    return {"file": path.name, "error": type(error).__name__, "errno": error.errno}


@contextmanager
def run_cache_lease(directory):
    """Held for the entire process, including initialization before service.json."""
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / ".media-cache.lock").open("a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def cleanup_stale_runs(current_run, record):
    """The caller explicitly supplies a run in the managed private runs directory."""
    total = cleanup_result()
    directories = sorted(current_run.parent.iterdir())
    # Legacy proxies have no lease. Inspect their actual --artifacts argument,
    # rather than trusting a historical PID which may already have been reused.
    try:
        commands = subprocess.check_output(["/bin/ps", "-ww", "-axo", "command="], text=True)
    except (OSError, subprocess.CalledProcessError) as error:
        total["errors"].append({"error": type(error).__name__, "stage": "process_inventory"})
        record({"event": "media_cache_cleanup", "reason": "startup", **total})
        return total
    for directory in directories:
        if directory == current_run or directory.is_symlink() or not directory.is_dir():
            continue
        try:
            with run_cache_lease(directory):
                argument = re.compile(r"(?:^|\s)--artifacts(?:=|\s+)" + re.escape(str(directory)) + r"(?=\s+--|$)", re.MULTILINE)
                if argument.search(commands):
                    record({"event": "media_cache_cleanup_skipped", "reason": "active_run", "run": directory.name})
                    continue
                sessions = directory / "sessions"
                if sessions.is_symlink():
                    raise OSError("symlinked_sessions_directory")
                result = cleanup_result()
                for session in sessions.glob("*"):
                    cache = session / "media-cache"
                    if session.is_symlink() or cache.is_symlink():
                        result["errors"].append({"error": "symlinked_media_cache", "sessionID": session.name})
                        continue
                    for name in MEDIA_FILES:
                        path = cache / name
                        try:
                            files, released = remove_cache_file(path)
                            result["filesRemoved"] += files
                            result["reclaimedBytes"] += released
                        except OSError as error:
                            result["errors"].append({"sessionID": session.name, **cleanup_error(path, error)})
                total["filesRemoved"] += result["filesRemoved"]
                total["reclaimedBytes"] += result["reclaimedBytes"]
                total["errors"].extend(result["errors"])
                if result["filesRemoved"] or result["errors"]:
                    record({"event": "media_cache_cleanup", "reason": "startup", "run": directory.name, **result})
        except BlockingIOError:
            record({"event": "media_cache_cleanup_skipped", "reason": "active_run", "run": directory.name})
        except OSError as error:
            failure = {"run": directory.name, "error": type(error).__name__, "errno": error.errno}
            total["errors"].append(failure)
            record({"event": "media_cache_cleanup", "reason": "startup", **cleanup_result(), "errors": [failure]})
    return total
