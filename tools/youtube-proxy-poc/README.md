> Historical single-episode acceptance tool. For the current HLS + raw WebVTT package, use [youtube-proxy](../youtube-proxy/README.md). This PoC is not included in that package.

# GundamInfo SEED single-episode PoC

This is an unpublished, task-owned gateway for `[TW Sub] Mobile Suit Gundam SEED HD Remaster - Episode10`, video ID `RJ4FLf15XeE`. It serves the adjacent `plugin_youtube_poc` through the existing Syncnext Plugin contract.

The Mac resolves an explicitly selected 1920×1080 MP4 video track and Japanese AAC audio (`140`). The default video is AVC (`137`); the Premium command below selects enhanced AV1 (`721`). It reads their real MP4 initialization and `sidx` boxes, creates one static `SegmentBase` MPD, and forwards media bytes from YouTube as the player requests them. The media is not downloaded to a cache, transcoded, or remuxed on the Mac. Aether's existing DASH path combines the tracks.

## Run

Use Python 3.11 or newer, the pinned extractor, an installed Deno runtime and FFmpeg (for VTT → SRT conversion). The Mac's address must be reachable from **書房電視**. Do not use a loopback address for the Apple TV subscription.

```sh
run_dir="$(mktemp -d /tmp/syncnext-youtube-poc.XXXXXX)"
python3 -m venv "$run_dir/venv"
"$run_dir/venv/bin/python" -m pip install -r tools/youtube-proxy-poc/requirements.txt
python3 tools/youtube-proxy-poc/gateway.py \
  --bind <MAC_LAN_IP> \
  --artifacts "$run_dir" \
  --extractor "$run_dir/venv/bin/yt-dlp" \
  --player-client visionos \
  --js-runtime deno:/opt/homebrew/bin/deno
```

The startup output supplies the subscription and MPD URLs. The subscription is `http://<MAC_LAN_IP>:18771/plugin_youtube_poc/config.json`. Keep the foreground process alive while playing; Ctrl-C stops it.

Only the selected video is exposed. There is no arbitrary-URL proxy, automatic client switching, resolution downgrade, token renewal, or background installer. Signed YouTube addresses expire; restart with a fresh extraction when explicitly running another acceptance. `--source-json` with `--subtitle-file` can reuse private metadata and converted SRT during an anonymous diagnostic run. Authenticated acceptance always requires fresh extraction.

## YouTube Premium and captions

With an existing signed-in YouTube tab in Arc's CDP session, export only the active, unpartitioned `youtube.com` cookies. The helper does not read Google or other sites' cookies and prints no cookie values:

```sh
node tools/youtube-proxy-poc/cookies_from_arc.mjs --output "$run_dir/youtube.cookies.txt"
python3 tools/youtube-proxy-poc/gateway.py \
  --bind <MAC_LAN_IP> --artifacts "$run_dir/authenticated" \
  --extractor "$run_dir/venv/bin/yt-dlp" \
  --player-client tv_samsung --js-runtime deno:/opt/homebrew/bin/deno \
  --cookie-file "$run_dir/youtube.cookies.txt" \
  --video-format 721 --require-enhanced-bitrate
```

An externally exported Netscape cookie file also works with `--cookie-file`. The gateway creates a private YouTube-only working copy for yt-dlp, preserving the supplied file. `--require-premium` fails if the pinned extractor does not actually detect the subscription; it does not continue anonymously. Cookies, signed URLs and extractor logs stay in the private Mac artifacts directory. The unauthenticated LAN HTTP listener exposes this single video's playback to reachable clients, so run it only on the intended LAN; it does not provide pairing or TLS.

`--require-premium` checks account detection. `--require-enhanced-bitrate` additionally requires the selected video itself to be marked Premium; it implies the account check. A failed selection never switches to normal AVC or another client. `--video-format 721` selects this sample's 1080p Premium AV1 MP4. `enhancedBitrate` and `tracks.video` describe the selected representation; `account.advertisedPremiumFormats` remains only the upstream catalog.

This sample also offers normal AV1 (`399`) and enhanced VP9/WebM (`356`). The MPD gateway carries MP4 `SegmentBase` representations; it explicitly rejects WebM. Compare the enhanced AV1 with normal AV1, rather than comparing bitrate across AVC and AV1 codecs. On the Study TV, AV1 uses Aether's dav1d software decoder and AVKit proxy route, so native playback acceptance must check the loaded source codec, decoder, rendered picture and advancing clocks.

Each fresh extraction downloads the manually authored `zh-TW` VTT captions and converts them to UTF-8 SRT with FFmpeg. `--skip-download --no-simulate` performs subtitle postprocessing without downloading the media. Missing or empty converted captions fail startup. The Plugin player payload includes the optional `subtitle: {url, name, language}` described in [`doc.md`](../../doc.md). No YouTube cookies or upstream subtitle URLs reach the TV.

The stable `/api/subtitles/RJ4FLf15XeE/zh-TW.srt` route survives MPD session changes and supports GET/HEAD. The app uses the existing external-subtitle renderer and menu, retains the caption URL in playback history, and uses a fresh resolver's descriptor when reopening. Cookie expiry and upstream 403 remain explicit errors; importing fresh cookies and restarting are operator actions.

`source.private.json` and extractor logs contain temporary upstream addresses. Keep the artifacts directory private and outside Git. `source-summary.json`, `manifest.mpd`, `ranges.jsonl`, and `live-verification.json` retain the relevant metadata and verification without publishing those upstream addresses.

## Verify the Mac gateway

From the repository root:

```sh
python3 -m unittest discover -s tools/youtube-proxy-poc -p 'test_*.py' -v
node --check plugin_youtube_poc/app.js
python3 -m json.tool plugin_youtube_poc/config.json >/dev/null
node tools/update-plugin-cache.js --check plugin_youtube_poc
node plugin_youtube_poc/node_test_youtube_poc.js
node --test tools/youtube-proxy-poc/cookies_from_arc.test.mjs
python3 tools/youtube-proxy-poc/verify_live.py --artifacts "$run_dir"
```

The live verification compares start, index, middle and tail ranges of both explicitly selected tracks with fresh YouTube reads, including exact HTTP 206/Content-Range and byte equality. It also checks the delivered SRT against its converted SHA-256. It parses the MPD and uses `ffprobe` on its individual proxied MP4 representations to verify the selected 1080p H.264 or AV1 plus AAC. This Mac's ffprobe has no MPEG-DASH demuxer; combined MPD playback is verified by the actual Aether device case. A passing manifest fetch alone is insufficient. For the authenticated command above, pass `--artifacts "$run_dir/authenticated"`.

For the repository smoke runner, create a private one-item subscription array with `api: "syncnextplugin://http://<MAC_LAN_IP>:18771/plugin_youtube_poc/config.json"`, `Search: true`, and run:

```sh
node node_test_all_plugins.js \
  --discovery=subscriptions --subscriptions-file="$run_dir/subscriptions.json" \
  --only=plugin_youtube_poc --search-keyword=SEED \
  --output-dir="$run_dir/smoke" --history-mode=latest-only
```

## Study TV acceptance

The independent Debug case is `YouTubeProxyPoC` in the adjacent Syncnext checkout. Build that checkout's signed Debug app, then use the repository-owned Study TV helper:

```sh
python3 /Volumes/Data/Github/SyncnextProjects/.agents/skills/syncnext-study-tv-acceptance/scripts/study_tv.py \
  --app-repo /Volumes/Data/Github/SyncnextProjects/Syncnext launch \
  --app-path <SIGNED_SYNCNEXT_APP> -- \
  --syncnext-acceptance-case=YouTubeProxyPoC \
  --syncnext-acceptance-run-id=<UUID> \
  --youtube-proxy-origin=http://<MAC_LAN_IP>:18771 \
  --youtube-proxy-require-premium=1 \
  --youtube-proxy-require-subtitle=1 \
  --youtube-proxy-video-format=721 \
  --youtube-proxy-video-codec=av1 \
  --youtube-proxy-require-enhanced-bitrate=1 \
  --youtube-proxy-seek-targets=301.0090416666667,87.75433333333334,900.6080416666666 \
  --youtube-proxy-hold=1
```

The case uses the real plugin search, episodes, resolver, production episode context, PlayerHelper, and playback history. It checks loaded 1920×1080 video, the explicit source codec and selected AAC, jumps forward/back/forward, verifies progression after every seek, closes the player, then reopens from saved history. The enhanced flags require selected format `721`, a Premium representation, and a loaded AV1 source decoded by dav1d on the Study TV. The Premium/subtitle flags require detected Premium, a Mac-only SRT URL with no Cookie header, selected external zh-TW with decoded text cues initially, after each seek and after resume, and a persisted subtitle URL. Reports are stored under `Library/Caches/YouTubeProxyPoC/<UUID>.json` in the app container.

AV1 ordinary navigation snaps to indexed keyframes. The three enhanced-run targets above are the sample's actual `sidx` SAP points nearest 300, 90 and 900 seconds; both renderer and AVPlayer must land within the existing one-second allowance. Recompute those points if YouTube changes the encoding. Omitting the codec/format/seek arguments retains the original AVC case at 300/90/900. For that AVC case, `--youtube-proxy-caption-observation=918.8` optionally pauses a specific subtitle frame; without it, `--youtube-proxy-hold=1` leaves the resumed player running.

Audio-gate timestamp alignment is reported separately from HDMI observation. Its allowance is one 24 fps video frame plus one 1024-sample AAC access unit at 44.1 kHz. The case cannot hear the TV or certify lip sync; `audibleOutputVerified` stays false unless a separate observation confirms it. `--youtube-proxy-hold=1` leaves the resumed player running for that observation.

For AV1, keep the AVKit timeline carrier muted: the software host owns the audible audio. The case only unmutes a native player. `--youtube-proxy-engine-diagnostics=1` additionally records the software renderer's existing frame/clock/audio diagnostics in the case log, excluding URL-bearing lines; it does not alter transport or decoder policy.

Playback history saves `HybridPlaybackSession.resumePosition`. For software video this is the actual renderer position; its silent AVKit carrier may already be ahead while decoded video waits to restart after a seek. The same history check requires the persisted position to stay within one second of the paused picture, then reopens and verifies continued playback with captions.

Captions use the external SRT path because Aether's current DASH path does not carry text adaptation sets. This PoC selects one authored Traditional Chinese track; automatic captions, translated captions, multi-language catalog browsing and a packaged Mac app are outside this implementation.
