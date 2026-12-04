import contextlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import struct
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

import gateway


class CookieTests(unittest.TestCase):
    def test_invalid_cookies_cannot_continue_anonymously(self):
        warning = "WARNING: The provided YouTube account cookies are no longer valid."
        with self.assertRaisesRegex(ValueError, "youtube_cookies_invalid"):
            gateway.premium_state(1, warning, False)

    def test_premium_requires_fresh_extractor_evidence_and_cookies(self):
        self.assertTrue(gateway.premium_state(1, "Detected YouTube Premium subscription", True))
        for count, log in [(0, "Detected YouTube Premium subscription"), (1, "Found YouTube account cookies")]:
            with self.assertRaisesRegex(ValueError, "youtube_premium_not_detected"):
                gateway.premium_state(count, log, True)

    def test_scoped_private_working_copy_preserves_input(self):
        with tempfile.TemporaryDirectory() as directory:
            source, target = Path(directory) / "input.txt", Path(directory) / "working.txt"
            original = ("# Netscape HTTP Cookie File\n"
                        "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsession-secret\n"
                        ".youtube.com\tTRUE\t/\tTRUE\t1\texpired\told\n"
                        ".google.com\tTRUE\t/\tTRUE\t0\tSID\tunrelated-secret\n")
            source.write_text(original)
            self.assertEqual(gateway.private_youtube_cookies(source, target), 1)
            self.assertEqual(source.read_text(), original)
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            self.assertIn("session-secret", target.read_text())
            self.assertNotIn("unrelated-secret", target.read_text())
            self.assertNotIn("expired", target.read_text())


class RangeTests(unittest.TestCase):
    def test_open_suffix_and_clamped_ranges(self):
        self.assertEqual(gateway.byte_range("bytes=3-", 10), (3, 9))
        self.assertEqual(gateway.byte_range("bytes=-3", 10), (7, 9))
        self.assertEqual(gateway.byte_range("bytes=3-99", 10), (3, 9))
        self.assertIsNone(gateway.byte_range(None, 10))

    def test_unsatisfiable_and_multirange_are_refused(self):
        for value in ("bytes=10-", "bytes=5-3", "bytes=-0", "bytes=0-1,3-4", "bytes=-"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                gateway.byte_range(value, 10)


class FormatTests(unittest.TestCase):
    def metadata(self, format_id, note, ext="mp4"):
        return {"requested_formats": [
            {"format_id": format_id, "format_note": note, "width": 1920, "height": 1080, "ext": ext},
            {"format_id": "140", "acodec": "mp4a.40.2", "language": "ja"}]}

    def test_enhanced_selection_cannot_silently_use_normal_video(self):
        with self.assertRaisesRegex(ValueError, "selected_video_is_not_enhanced_premium"):
            gateway.selected_tracks(self.metadata("137", "1080p"), "137", True)
        video, audio = gateway.selected_tracks(self.metadata("721", "1080p Premium, TV-S"), "721", True)
        self.assertEqual((video["format_id"], audio["format_id"]), ("721", "140"))

    def test_webm_cannot_be_claimed_as_a_supported_mp4_segmentbase_representation(self):
        with self.assertRaisesRegex(ValueError, "expected_original_1080p_mp4"):
            gateway.selected_tracks(self.metadata("356", "1080p Premium", "webm"), "356", True)


class ProxyTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        ftyp = struct.pack(">I4s", 24, b"ftyp") + bytes(16)
        moov = struct.pack(">I4s", 16, b"moov") + bytes(8)
        media = struct.pack(">I4s", 264, b"mdat") + bytes(range(256))
        sidx = struct.pack(">I4s", 44, b"sidx") + bytes(4)
        sidx += struct.pack(">IIIIHHIII", 1, 1000, 0, 0, 0, 1, len(media), 2000, 0x90000000)
        self.body = ftyp + moov + sidx + media
        owner = self

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                owner.upstream_requests += 1
                start, end = map(int, self.headers["Range"].removeprefix("bytes=").split("-"))
                body = owner.body[start:end + 1]
                self.send_response(206)
                reported_start = start + 1 if owner.misaligned else start
                self.send_header("Content-Range", f"bytes {reported_start}-{end}/{len(owner.body)}")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.upstream_requests = 0
        self.misaligned = False
        self.origin = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        threading.Thread(target=self.origin.serve_forever, daemon=True).start()
        self.track = {"url": f"http://127.0.0.1:{self.origin.server_port}/track.mp4",
                      "http_headers": {}, "filesize": len(self.body), "format_id": "137",
                      "vcodec": "avc1.640028", "acodec": "mp4a.40.2", "width": 1920,
                      "height": 1080, "fps": 24, "tbr": 1000}
        self.track["segmentBase"] = gateway.segment_base(self.track)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), gateway.Handler)
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.server.gateway = gateway.Gateway(
            {"id": gateway.VIDEO_ID, "title": "SEED", "duration": 2,
             "video": self.track, "audio": self.track}, self.base, Path(self.directory.name))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = self.base + self.server.gateway.session_path + "/video.mp4"

    def tearDown(self):
        for server in (self.server, self.origin):
            server.shutdown()
            server.server_close()
        self.directory.cleanup()

    def test_box_metadata_becomes_static_segmentbase_mpd(self):
        segment = self.track["segmentBase"]
        self.assertEqual(segment["initialization"], [0, 39])
        self.assertEqual(segment["index"], [40, 83])
        self.assertEqual(segment["indexedDurationSeconds"], 2)
        root = ET.fromstring(self.server.gateway.mpd)
        ns = {"d": "urn:mpeg:dash:schema:mpd:2011"}
        self.assertEqual(root.attrib["type"], "static")
        self.assertEqual(len(root.findall("d:Period", ns)), 1)
        for representation in root.findall(".//d:Representation", ns):
            self.assertEqual(representation.find("d:SegmentBase", ns).attrib["indexRange"], "40-83")

    def test_premium_av1_descriptor_reaches_the_actual_mpd(self):
        owner = self.server.gateway
        owner.source["video"] = {**self.track, "format_id": "721", "vcodec": "av01.0.08M.08",
                                 "format_note": "1080p Premium", "ext": "mp4"}
        gateway_instance = gateway.Gateway(owner.source, self.base, Path(self.directory.name))
        root = ET.fromstring(gateway_instance.mpd)
        ns = {"d": "urn:mpeg:dash:schema:mpd:2011"}
        video = root.find(".//d:Representation[@id='video-721']", ns)
        self.assertEqual(video.attrib["codecs"], "av01.0.08M.08")
        self.assertTrue(gateway_instance.summary()["enhancedBitrate"])
        self.assertEqual(gateway_instance.summary()["tracks"]["video"]["format_id"], "721")

    def test_mid_file_range_preserves_bytes_and_content_range(self):
        with urlopen(Request(self.url, headers={"Range": "bytes=99-171"})) as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers["Content-Range"], f"bytes 99-171/{len(self.body)}")
            self.assertEqual(response.read(), self.body[99:172])

    def test_suffix_and_head(self):
        with urlopen(Request(self.url, headers={"Range": "bytes=-7"})) as response:
            self.assertEqual(response.read(), self.body[-7:])
        before = self.upstream_requests
        with urlopen(Request(self.url, method="HEAD")) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(int(response.headers["Content-Length"]), len(self.body))
            self.assertEqual(response.read(), b"")
        self.assertEqual(self.upstream_requests, before)

    def test_unsatisfiable_range_has_416_and_total_length(self):
        with self.assertRaises(HTTPError) as error:
            urlopen(Request(self.url, headers={"Range": "bytes=9999-"}))
        with contextlib.closing(error.exception) as response:
            self.assertEqual(response.code, 416)
            self.assertEqual(response.headers["Content-Range"], f"bytes */{len(self.body)}")

    def test_misaligned_upstream_cannot_be_advertised_as_success(self):
        self.misaligned = True
        with self.assertRaises(HTTPError) as error:
            urlopen(Request(self.url, headers={"Range": "bytes=0-15"}))
        with contextlib.closing(error.exception) as response:
            self.assertEqual(response.code, 502)
            self.assertIn("upstream_did_not_honor_exact_range", json.load(response)["error"])

    def test_converted_subtitle_is_delivered_without_credentials_and_survives_new_session(self):
        subtitle_file = Path(self.directory.name) / "captions.srt"
        subtitle_file.write_text("1\n00:00:01,000 --> 00:00:02,000\n測試字幕\n\n", encoding="utf-8")
        owner = self.server.gateway
        owner.source["subtitle"] = gateway.load_subtitle(subtitle_file, "zh-TW")
        owner.source["account"] = {"cookiesUsed": True, "premiumDetected": True}
        # Rebuild exactly as a restart does, preserving the video/language route.
        self.server.gateway = gateway.Gateway(owner.source, self.base, Path(self.directory.name))
        owner = self.server.gateway
        with urlopen(self.base + "/api/play/" + gateway.VIDEO_ID) as response:
            player = json.load(response)
        self.assertEqual(player["headers"], {})
        self.assertEqual(player["subtitle"]["language"], "zh-TW")
        with urlopen(player["subtitle"]["url"]) as response:
            self.assertEqual(response.headers["Content-Type"], "application/x-subrip; charset=utf-8")
            self.assertEqual(response.read(), subtitle_file.read_bytes())
        with urlopen(Request(player["subtitle"]["url"], method="HEAD")) as response:
            self.assertEqual(response.read(), b"")
        restarted = gateway.Gateway(owner.source, self.base, Path(self.directory.name))
        self.assertNotEqual(restarted.session_id, owner.session_id)
        self.assertEqual(restarted.player()["subtitle"], player["subtitle"])
        summary = owner.summary()
        self.assertEqual(summary["subtitle"]["cueCount"], 1)
        self.assertNotIn("body", summary["subtitle"])
        self.assertTrue(summary["account"]["premiumDetected"])

    def test_missing_converted_cues_fail_instead_of_claiming_caption_success(self):
        path = Path(self.directory.name) / "bad.srt"
        path.write_text("WEBVTT\n")
        with self.assertRaisesRegex(ValueError, "converted_srt_has_no_cues"):
            gateway.load_subtitle(path, "zh-TW")


if __name__ == "__main__":
    unittest.main()
