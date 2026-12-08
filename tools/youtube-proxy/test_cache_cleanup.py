"""Real run leases, legacy process ownership, and selective startup reclamation."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from cache_cleanup import cleanup_stale_runs, run_cache_lease


class StartupCleanupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="youtube cache ")
        self.root = Path(self.temp.name) / "runs"
        self.current = self.make_run("current")
        self.previous = self.make_run("previous")
        self.events = []

    def tearDown(self):
        self.temp.cleanup()

    def make_run(self, name):
        directory = self.root / name
        session = directory / "sessions/abc"
        cache = session / "media-cache"
        cache.mkdir(parents=True)
        for name in ("video.mp4", "audio.mp4"):
            (cache / name).write_bytes(b"original bytes" * 1024)
        (session / "summary.json").write_text('{"title":"kept"}')
        (session / "source.private.json").write_text('{"fixture":true}')
        (directory / "events.jsonl").write_text('{"event":"kept"}\n')
        return directory

    def clean(self, commands=""):
        with patch("cache_cleanup.subprocess.check_output", return_value=commands):
            return cleanup_stale_runs(self.current, self.events.append)

    def cache(self, directory):
        return directory / "sessions/abc/media-cache"

    def test_removes_only_stale_media_and_keeps_metadata_and_current_run(self):
        (self.previous / "service.json").write_text(json.dumps({"gatewayPID": os.getpid()}))
        released = sum(path.stat().st_blocks * 512 for path in self.cache(self.previous).iterdir())
        with run_cache_lease(self.current):
            result = self.clean()
        self.assertEqual(result, {"filesRemoved": 2, "reclaimedBytes": released, "errors": []})
        self.assertFalse((self.cache(self.previous) / "video.mp4").exists())
        self.assertFalse((self.cache(self.previous) / "audio.mp4").exists())
        self.assertTrue((self.cache(self.current) / "video.mp4").exists())
        self.assertEqual((self.previous / "sessions/abc/summary.json").read_text(), '{"title":"kept"}')
        self.assertTrue((self.previous / "sessions/abc/source.private.json").exists())
        self.assertEqual((self.previous / "events.jsonl").read_text(), '{"event":"kept"}\n')
        self.assertEqual(self.clean()["filesRemoved"], 0)

    def test_live_run_lease_blocks_reclamation(self):
        with run_cache_lease(self.previous):
            result = self.clean()
        self.assertEqual(result["filesRemoved"], 0)
        self.assertTrue((self.cache(self.previous) / "video.mp4").exists())
        self.assertEqual(self.events[-1]["reason"], "active_run")

    def test_legacy_process_with_space_in_artifact_path_is_preserved(self):
        command = f"python /private/bundle/gateway.py --artifacts {self.previous} --extractor /private/yt-dlp\n"
        self.assertEqual(self.clean(command)["filesRemoved"], 0)
        self.assertTrue((self.cache(self.previous) / "audio.mp4").exists())
        self.assertEqual(self.clean(command.replace('--artifacts ', '--artifacts='))["filesRemoved"], 0)
        self.assertEqual(self.clean(command.replace(str(self.previous), str(self.previous) + "-other"))["filesRemoved"], 2)

    def test_process_inventory_failure_preserves_all_files_and_is_reported(self):
        with patch("cache_cleanup.subprocess.check_output", side_effect=PermissionError(1, "fixture")):
            result = cleanup_stale_runs(self.current, self.events.append)
        self.assertEqual(result["filesRemoved"], 0)
        self.assertEqual(result["errors"][0]["stage"], "process_inventory")
        self.assertTrue((self.cache(self.previous) / "video.mp4").exists())

    def test_crashed_process_releases_its_run_lease(self):
        code = ("import sys; from pathlib import Path; from cache_cleanup import run_cache_lease; "
                "lease=run_cache_lease(Path(sys.argv[1])); lease.__enter__(); "
                "print('locked', flush=True); sys.stdin.read()")
        child = subprocess.Popen([sys.executable, "-c", code, str(self.previous)],
                                 cwd=Path(__file__).parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            self.assertEqual(self.clean()["filesRemoved"], 0)
        finally:
            child.terminate()
            child.communicate(timeout=5)
        self.assertEqual(self.clean()["filesRemoved"], 2)

    def test_symlinked_session_directory_does_not_delete_the_target(self):
        outside = Path(self.temp.name) / "outside"
        outside.mkdir()
        cache = outside / "media-cache"
        cache.mkdir()
        (cache / "video.mp4").write_bytes(b"keep")
        (self.previous / "sessions/linked").symlink_to(outside, target_is_directory=True)
        result = self.clean()
        self.assertEqual((cache / "video.mp4").read_bytes(), b"keep")
        self.assertEqual(result["errors"][0]["error"], "symlinked_media_cache")


if __name__ == "__main__":
    unittest.main()
