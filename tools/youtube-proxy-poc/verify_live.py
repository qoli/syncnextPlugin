#!/usr/bin/env python3
"""Compare live proxy ranges with YouTube, then probe the proxied MP4 tracks."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

from gateway import read_span


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", required=True, type=Path)
    args = parser.parse_args()
    summary = json.loads((args.artifacts / "source-summary.json").read_text())
    metadata = json.loads((args.artifacts / "source.private.json").read_text())
    formats = {item["format_id"]: item for item in metadata["requested_formats"]}
    manifest = summary["manifestURL"]
    base = manifest.rsplit("/", 1)[0]
    with urlopen(manifest) as response:
        root = ET.fromstring(response.read())
        assert response.headers["Content-Type"] == "application/dash+xml"
    assert root.attrib["type"] == "static"
    results = []
    for kind in ("video", "audio"):
        format_id = summary["tracks"][kind]["format_id"]
        track = formats[format_id]
        size = track["filesize"]
        index = summary["tracks"][kind]["segmentBase"]["index"]
        spans = [(0, 15), tuple(index), (size // 2, size // 2 + 32767), (size - 1024, size - 1)]
        for start, end in spans:
            with urlopen(Request(base + f"/{kind}.mp4", headers={"Range": f"bytes={start}-{end}"})) as response:
                assert response.status == 206
                assert response.headers["Content-Range"] == f"bytes {start}-{end}/{size}"
                body = response.read()
            direct = read_span(track, start, end)
            assert body == direct
            results.append({"track": kind, "start": start, "end": end, "status": 206,
                            "sameAsYouTube": True, "sha256": hashlib.sha256(body).hexdigest()})
        with urlopen(Request(base + f"/{kind}.mp4", method="HEAD")) as response:
            assert response.status == 200 and int(response.headers["Content-Length"]) == size
    # This Mac's ffprobe has no MPEG-DASH demuxer. Inspect the MP4 representations;
    # consumption of the combined MPD belongs to the actual Aether acceptance.
    probes = {}
    for kind in ("video", "audio"):
        probe = subprocess.run([
            "ffprobe", "-v", "error", "-show_entries",
            "stream=codec_name,codec_type,width,height,avg_frame_rate,sample_rate,channels,start_time:format=duration",
            "-of", "json", base + f"/{kind}.mp4",
        ], capture_output=True, text=True)
        (args.artifacts / f"ffprobe-{kind}.log").write_text(probe.stderr)
        probe.check_returncode()
        probes[kind] = json.loads(probe.stdout)
    video = next(item for item in probes["video"]["streams"] if item["codec_type"] == "video")
    audio = next(item for item in probes["audio"]["streams"] if item["codec_type"] == "audio")
    source_codec = summary["tracks"]["video"]["vcodec"]
    expected_codec = "av1" if source_codec.startswith("av01") else "h264" if source_codec.startswith("avc1") else None
    assert expected_codec is not None
    assert (video["codec_name"], video["width"], video["height"]) == (expected_codec, 1920, 1080)
    assert audio["codec_name"] == "aac" and int(audio["sample_rate"]) == 44100
    origin = summary["pluginURL"].split("/plugin_youtube_poc/")[0]
    with urlopen(origin + "/api/play/" + metadata["id"]) as response:
        player = json.load(response)
    assert player["headers"] == {} and player["subtitle"]["language"] == "zh-TW"
    with urlopen(player["subtitle"]["url"]) as response:
        subtitle = response.read()
        assert response.headers["Content-Type"] == "application/x-subrip; charset=utf-8"
    assert hashlib.sha256(subtitle).hexdigest() == summary["subtitle"]["sha256"]
    report = {"passed": True, "videoId": metadata["id"], "liveRangeComparisons": results,
              "selectedVideoFormat": summary["tracks"]["video"]["format_id"], "enhancedBitrate": summary["enhancedBitrate"],
              "account": summary["account"], "subtitle": summary["subtitle"], "subtitleDeliveryVerified": True,
              "representationProbes": probes, "mpdStructureVerified": True,
              "combinedMPDPlayback": "requires Aether device acceptance", "mediaCacheUsed": False}
    (args.artifacts / "live-verification.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
