#!/usr/bin/env python3
"""One-video, live upstream YouTube MPD/Range proof of concept."""

import argparse
import copy
import hashlib
from http.cookiejar import MozillaCookieJar
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from xml.sax.saxutils import escape


VIDEO_ID = "RJ4FLf15XeE"
TITLE = "[繁中字幕] Mobile Suit Gundam SEED HD Remaster"
EPISODE_TITLE = "第 10 集"
PLUGIN = Path(__file__).resolve().parents[2] / "plugin_youtube_poc"


def private_youtube_cookies(original, destination):
    """Give the extractor a mutable, YouTube-only copy, preserving the input jar."""
    if original.resolve() == destination.resolve():
        raise ValueError("cookie_input_must_differ_from_working_copy")
    supplied = MozillaCookieJar(str(original))
    supplied.load(ignore_discard=True, ignore_expires=True)
    working = MozillaCookieJar(str(destination))
    for cookie in supplied:
        domain = cookie.domain.lstrip(".").lower()
        if domain != "youtube.com" and not domain.endswith(".youtube.com"):
            continue
        item = copy.copy(cookie)
        if item.expires == 0:
            item.expires, item.discard = None, True
        if not item.is_expired():
            working.set_cookie(item)
    if not len(working):
        raise ValueError("no_active_youtube_cookies")
    working.save(ignore_discard=True, ignore_expires=True)
    destination.chmod(0o600)
    return len(working)


def load_subtitle(path, language):
    body = path.read_text(encoding="utf-8-sig").replace("\r\n", "\n").encode("utf-8")
    cue_count = len(re.findall(rb"(?m)^\d+\n\d{2}:\d{2}:\d{2},\d{3} --> ", body))
    if not cue_count:
        raise ValueError("converted_srt_has_no_cues")
    return {"body": body, "language": language, "name": "YouTube · 繁體中文（台灣）" if language == "zh-TW" else language,
            "cueCount": cue_count, "sha256": hashlib.sha256(body).hexdigest()}


def premium_state(cookie_count, extractor_log, required):
    # The pinned extractor reports cookie rotation explicitly. Do not let its
    # anonymous continuation become an authenticated proxy result.
    if cookie_count and "provided YouTube account cookies are no longer valid" in extractor_log:
        raise ValueError("youtube_cookies_invalid")
    detected = bool(cookie_count) and "Detected YouTube Premium subscription" in extractor_log
    if required and not detected:
        raise ValueError("youtube_premium_not_detected")
    return detected


def selected_tracks(metadata, video_format, require_enhanced=False):
    formats = {item["format_id"]: item for item in metadata["requested_formats"]}
    video, audio = formats[video_format], formats["140"]
    if (video["width"], video["height"]) != (1920, 1080) or video["ext"] != "mp4":
        raise ValueError("expected_original_1080p_mp4")
    if require_enhanced and "Premium" not in (video.get("format_note") or ""):
        raise ValueError("selected_video_is_not_enhanced_premium")
    if audio["acodec"] != "mp4a.40.2" or audio.get("language") != "ja":
        raise ValueError("expected_original_japanese_aac")
    return video, audio


def byte_range(value, length):
    """Normalize a single inclusive HTTP range, including open and suffix ranges."""
    if value is None:
        return None
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", value)
    if not match or not any(match.groups()):
        raise ValueError("unsupported_range")
    first, last = match.groups()
    if not first:
        count = int(last)
        if count == 0:
            raise ValueError("unsatisfiable_range")
        return max(0, length - count), length - 1
    start = int(first)
    end = min(int(last), length - 1) if last else length - 1
    if start >= length or start > end:
        raise ValueError("unsatisfiable_range")
    return start, end


def upstream(track, span=None):
    headers = dict(track["http_headers"])
    headers["Accept-Encoding"] = "identity"
    if span is not None:
        headers["Range"] = f"bytes={span[0]}-{span[1]}"
    response = urlopen(Request(track["url"], headers=headers))
    if span is not None:
        expected = f"bytes {span[0]}-{span[1]}/{track['filesize']}"
        if response.status != 206 or response.headers.get("Content-Range") != expected:
            detail = f"expected={expected} status={response.status} actual={response.headers.get('Content-Range')}"
            response.close()
            raise ValueError("upstream_did_not_honor_exact_range " + detail)
    return response


def read_span(track, start, end):
    with upstream(track, (start, end)) as response:
        body = response.read()
    if len(body) != end - start + 1:
        raise ValueError("truncated_upstream_range")
    return body


def segment_base(track):
    """Read MP4 box headers, then the declared sidx, without downloading the file."""
    offset = 0
    found_moov = False
    while offset < track["filesize"]:
        header = read_span(track, offset, offset + 15)
        size, kind = struct.unpack_from(">I4s", header)
        if size == 1:
            size = struct.unpack_from(">Q", header, 8)[0]
        elif size == 0:
            size = track["filesize"] - offset
        if size < 8 or offset + size > track["filesize"]:
            raise ValueError("invalid_mp4_box_size")
        found_moov |= kind == b"moov"
        if kind == b"sidx":
            if not found_moov:
                raise ValueError("sidx_precedes_initialization")
            index = read_span(track, offset, offset + size - 1)
            header_bytes = 16 if struct.unpack_from(">I", index)[0] == 1 else 8
            version = index[header_bytes]
            timescale = struct.unpack_from(">I", index, header_bytes + 8)[0]
            cursor = header_bytes + (28 if version == 1 else 20)
            count = struct.unpack_from(">H", index, cursor + 2)[0]
            cursor += 4
            durations = []
            for _ in range(count):
                reference, duration, _sap = struct.unpack_from(">III", index, cursor)
                if reference >> 31:
                    raise ValueError("hierarchical_sidx_not_supported_by_aether")
                durations.append(duration)
                cursor += 12
            if not timescale or not durations:
                raise ValueError("empty_sidx")
            return {
                "initialization": [0, offset - 1],
                "index": [offset, offset + size - 1],
                "references": count,
                "timescale": timescale,
                "indexedDurationSeconds": sum(durations) / timescale,
                "indexSHA256": hashlib.sha256(index).hexdigest(),
            }
        if kind in (b"mdat", b"moof"):
            raise ValueError("media_precedes_sidx")
        offset += size
    raise ValueError("sidx_missing")


def make_mpd(source, session_id):
    sets = []
    for kind in ("video", "audio"):
        track = source[kind]
        base = track["segmentBase"]
        codec = track["vcodec"] if kind == "video" else track["acodec"]
        # yt-dlp rounds this sample's 24000/1001 fps to 24. The MP4 carries the
        # exact cadence; leave the optional MPD frameRate unset rather than lie.
        attributes = f' width="{track["width"]}" height="{track["height"]}"' if kind == "video" else ""
        language = ' lang="ja"' if kind == "audio" else ""
        index = "-".join(map(str, base["index"]))
        initialization = "-".join(map(str, base["initialization"]))
        bandwidth = round(track["tbr"] * 1000)
        sets.append(f'''<AdaptationSet contentType="{kind}" mimeType="{kind}/mp4"{language}>
  <Representation id="{kind}-{escape(track['format_id'])}" codecs="{escape(codec)}" bandwidth="{bandwidth}"{attributes}>
    <BaseURL>{kind}.mp4</BaseURL>
    <SegmentBase indexRange="{index}"><Initialization range="{initialization}"/></SegmentBase>
  </Representation>
</AdaptationSet>''')
    duration = source["duration"]
    return (f'''<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" mediaPresentationDuration="PT{duration:.6f}S" minBufferTime="PT1.5S">
<Period id="{session_id}" duration="PT{duration:.6f}S">
{''.join(sets)}
</Period></MPD>''').encode()


class Gateway:
    def __init__(self, source, origin, artifacts):
        self.source = source
        self.origin = origin
        self.artifacts = artifacts
        self.session_id = str(uuid.uuid4())
        self.session_path = f"/sessions/{self.session_id}"
        self.mpd = make_mpd(source, self.session_id)
        self.lock = threading.Lock()
        self.requests = []
        self.resolves = 0
        self.manifest_requests = 0
        self.subtitle_requests = 0
        self.subtitle_path = f"/api/subtitles/{source['id']}/{source.get('subtitle', {}).get('language', 'und')}.srt"
        self.catalog = [{
            "id": "gundaminfo-seed-tw", "title": TITLE,
            "coverURLString": origin + "/cover.jpg",
            "descriptionText": "1080p" + (" Premium" if "Premium" in (source["video"].get("format_note") or "") else "")
                + " · 日語 · 繁體中文字幕",
            "detailURLString": origin + "/api/episodes",
        }]
        self.episodes = [{
            "id": source["id"], "title": EPISODE_TITLE, "titleNumber": 10,
            "resumeKey": "youtube:" + source["id"],
            "episodeDetailURL": origin + "/api/play/" + source["id"],
        }]

    def summary(self):
        tracks = {}
        for kind in ("video", "audio"):
            track = self.source[kind]
            tracks[kind] = {key: track.get(key) for key in (
                "format_id", "format_note", "filesize", "tbr", "ext", "vcodec", "acodec", "width", "height", "fps", "language", "segmentBase")}
            tracks[kind]["upstreamClient"] = parse_qs(urlsplit(track["url"]).query).get("c", [None])[0]
        with self.lock:
            return {"videoId": self.source["id"], "title": self.source["title"],
                    "duration": self.source["duration"], "tracks": tracks,
                    "account": self.source.get("account", {"cookiesUsed": False, "premiumDetected": False}),
                    "enhancedBitrate": "Premium" in (self.source["video"].get("format_note") or ""),
                    "subtitle": {key: value for key, value in self.source.get("subtitle", {}).items() if key != "body"},
                    "delivery": "live-upstream-range", "resolves": self.resolves,
                    "manifestRequests": self.manifest_requests, "subtitleRequests": self.subtitle_requests,
                    "requests": list(self.requests)}

    def player(self):
        result = {"url": self.origin + self.session_path + "/manifest.mpd", "headers": {}}
        if subtitle := self.source.get("subtitle"):
            result["subtitle"] = {"url": self.origin + self.subtitle_path,
                                  "name": subtitle["name"], "language": subtitle["language"]}
        return result

    def record(self, event):
        with self.lock:
            self.requests.append(event)
            with (self.artifacts / "ranges.jsonl").open("a") as output:
                output.write(json.dumps(event) + "\n")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, _format, *_args):
        pass

    def send(self, status, body, content_type, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, data, status=200):
        self.send(status, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        gateway = self.server.gateway
        parsed = urlsplit(self.path)
        path = parsed.path
        if path in ("/health", "/status"):
            return self.json(gateway.summary())
        if path == "/plugin_youtube_poc/config.json":
            config = json.loads((PLUGIN / "config.json").read_text())
            config["host"] = gateway.origin
            config["pages"][0]["url"] = gateway.origin + "/api/catalog"
            config["search"]["url"] = gateway.origin + "/api/search?keyword=${keyword}"
            return self.json(config)
        if path == "/plugin_youtube_poc/app.js":
            return self.send(200, (PLUGIN / "app.js").read_bytes(), "application/javascript")
        if path == "/api/catalog":
            return self.json(gateway.catalog)
        if path == "/api/search":
            keyword = parse_qs(parsed.query).get("keyword", [""])[0].casefold()
            return self.json(gateway.catalog if keyword in TITLE.casefold() else [])
        if path == "/api/episodes":
            return self.json(gateway.episodes)
        if path == "/api/play/" + gateway.source["id"]:
            with gateway.lock:
                gateway.resolves += 1
            return self.json(gateway.player())
        if path == gateway.subtitle_path and gateway.source.get("subtitle"):
            with gateway.lock:
                gateway.subtitle_requests += 1
            return self.send(200, gateway.source["subtitle"]["body"], "application/x-subrip; charset=utf-8")
        if path == "/cover.jpg":
            with urlopen("https://i.ytimg.com/vi/" + gateway.source["id"] + "/hqdefault.jpg") as response:
                return self.send(200, response.read(), "image/jpeg")
        if path == gateway.session_path + "/manifest.mpd":
            with gateway.lock:
                gateway.manifest_requests += 1
            return self.send(200, gateway.mpd, "application/dash+xml")
        for kind in ("video", "audio"):
            if path == gateway.session_path + f"/{kind}.mp4":
                return self.media(kind)
        return self.json({"error": "not_found"}, 404)

    def media(self, kind):
        gateway = self.server.gateway
        track = gateway.source[kind]
        length = track["filesize"]
        try:
            span = byte_range(self.headers.get("Range"), length)
        except ValueError:
            return self.send(416, b"", "text/plain", {"Content-Range": f"bytes */{length}"})
        status = 206 if span else 200
        headers = {"Accept-Ranges": "bytes"}
        count = span[1] - span[0] + 1 if span else length
        if span:
            headers["Content-Range"] = f"bytes {span[0]}-{span[1]}/{length}"
        event = {"time": time.time(), "sessionID": gateway.session_id, "method": self.command, "track": kind,
                 "range": self.headers.get("Range"), "bytesSent": 0, "status": status}
        started = time.monotonic()
        response = None
        sent_headers = False
        try:
            if self.command != "HEAD":
                response = upstream(track, span)
                event["upstreamStatus"] = response.status
                event["upstreamContentRange"] = response.headers.get("Content-Range")
                if response.headers.get("Content-Length") != str(count):
                    raise ValueError("upstream_length_mismatch")
            self.send_response(status)
            self.send_header("Content-Type", kind + "/mp4")
            self.send_header("Content-Length", str(count))
            for key, value in headers.items():
                self.send_header(key, value)
            self.end_headers()
            sent_headers = True
            if response:
                while chunk := response.read(64 * 1024):
                    self.wfile.write(chunk)
                    event["bytesSent"] += len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            event["clientCancelled"] = True
        except Exception as error:
            event["error"] = ("upstream_http_" + str(error.code)) if isinstance(error, HTTPError) else type(error).__name__ + ":" + str(error)
            if not sent_headers:
                event["status"] = 502
                self.json({"error": event["error"]}, 502)
            self.close_connection = True
        finally:
            if response:
                response.close()
            event["elapsedSeconds"] = round(time.monotonic() - started, 3)
            gateway.record(event)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", required=True, help="Mac LAN address reachable from the Study TV")
    parser.add_argument("--port", type=int, default=18771)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--source-json", type=Path, help="Reuse this run's private yt-dlp metadata")
    parser.add_argument("--subtitle-file", type=Path, help="Converted SRT to accompany --source-json")
    parser.add_argument("--subtitle-language", default="zh-TW")
    parser.add_argument("--cookie-file", type=Path, help="Netscape YouTube cookies; kept on the Mac")
    parser.add_argument("--require-premium", action="store_true", help="Fail unless this fresh extraction detects Premium")
    parser.add_argument("--video-format", default="137", help="Explicit video itag; 721 selects this sample's Premium AV1 MP4")
    parser.add_argument("--require-enhanced-bitrate", action="store_true", help="Require detected Premium and a selected Premium representation")
    parser.add_argument("--extractor", required=True, help="Explicit yt-dlp executable used for this run")
    parser.add_argument("--player-client", required=True, help="Explicit YouTube client, no runtime client switching")
    parser.add_argument("--js-runtime", default="deno", help="yt-dlp runtime name or name:absolute-path")
    args = parser.parse_args()
    os.umask(0o077)
    args.artifacts.mkdir(parents=True, exist_ok=True)
    require_premium = args.require_premium or args.require_enhanced_bitrate
    if args.source_json and (args.cookie_file or require_premium):
        parser.error("authenticated acceptance requires a fresh extraction, not --source-json")
    if require_premium and not args.cookie_file:
        parser.error("Premium acceptance needs --cookie-file")
    source_path = args.source_json or args.artifacts / "source.private.json"
    subtitle_path = args.subtitle_file or args.artifacts / "subtitles" / f"{VIDEO_ID}.{args.subtitle_language}.srt"
    cookie_count = 0
    if args.cookie_file:
        cookie_count = private_youtube_cookies(args.cookie_file, args.artifacts / "youtube-working.cookies.txt")
    if not args.source_json:
        command = [args.extractor, "--ignore-config", "--no-cache-dir", "--no-playlist", "--verbose",
                   "--js-runtimes", args.js_runtime, "--extractor-args", "youtube:player_client=" + args.player_client,
                   "--skip-download", "--no-simulate", "--dump-single-json", "--format", args.video_format + "+140",
                   "--write-subs", "--sub-langs", args.subtitle_language, "--sub-format", "vtt", "--convert-subs", "srt",
                   "--output", str(args.artifacts / "subtitles" / "%(id)s.%(ext)s")]
        if args.cookie_file:
            command += ["--cookies", str(args.artifacts / "youtube-working.cookies.txt")]
        command += ["https://www.youtube.com/watch?v=" + VIDEO_ID]
        with source_path.open("w") as output, (args.artifacts / "extractor.private.log").open("w") as errors:
            subprocess.run(command, stdout=output, stderr=errors, check=True)
    premium = premium_state(cookie_count, (args.artifacts / "extractor.private.log").read_text() if cookie_count else "",
                            require_premium)
    metadata = json.loads(source_path.read_text())
    if metadata["id"] != VIDEO_ID:
        raise ValueError("unexpected_video_id")
    video, audio = selected_tracks(metadata, args.video_format, args.require_enhanced_bitrate)
    for kind, track in (("video", video), ("audio", audio)):
        track["segmentBase"] = segment_base(track)
        print(json.dumps({"event": "upstream_index_verified", "track": kind,
                          "format": track["format_id"], "segmentBase": track["segmentBase"]}), flush=True)
    duration = max(video["segmentBase"]["indexedDurationSeconds"], audio["segmentBase"]["indexedDurationSeconds"])
    source = {"id": metadata["id"], "title": metadata["title"], "duration": duration,
              "video": video, "audio": audio, "subtitle": load_subtitle(subtitle_path, args.subtitle_language),
              "account": {"cookiesUsed": bool(cookie_count), "premiumDetected": premium,
                          "advertisedPremiumFormats": [
                              {key: item.get(key) for key in ("format_id", "vcodec", "height", "format_note")}
                              for item in metadata.get("formats", []) if "Premium" in (item.get("format_note") or "")]}}
    origin = f"http://{args.bind}:{args.port}"
    gateway = Gateway(source, origin, args.artifacts)
    summary = gateway.summary()
    summary["extractor"] = subprocess.check_output([args.extractor, "--version"], text=True).strip()
    summary["playerClient"] = args.player_client
    summary["gatewayPID"] = os.getpid()
    summary["pluginURL"] = origin + "/plugin_youtube_poc/config.json"
    summary["manifestURL"] = origin + gateway.session_path + "/manifest.mpd"
    (args.artifacts / "source-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    (args.artifacts / "manifest.mpd").write_bytes(gateway.mpd)
    server = ThreadingHTTPServer((args.bind, args.port), Handler)
    server.daemon_threads = True
    server.gateway = gateway
    print(json.dumps({"event": "ready", "pluginURL": summary["pluginURL"],
                      "manifestURL": summary["manifestURL"]}), flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
