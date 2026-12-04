# GundamInfo YouTube PoC

Unpublished single-episode plugin served by the local [Mac gateway](../tools/youtube-proxy-poc/README.md). Its on-disk loopback URLs are templates; the running gateway renders the Mac LAN origin in `config.json`.

The plugin exposes the Traditional Chinese SEED listing and episode 10 (`RJ4FLf15XeE`), uses a stable video resume key, and hands a single MPD URL, headers and an external Traditional Chinese SRT descriptor to Syncnext. Cookie import and Premium detection run on the Mac. The plugin does not contain YouTube signature logic or upstream credentials.

The gateway explicitly selects normal AVC (`137`) or enhanced Premium AV1 (`721`). Use `--video-format 721 --require-enhanced-bitrate` for Premium playback; account detection alone does not select an enhanced representation.

Run `node plugin_youtube_poc/node_test_youtube_poc.js` for the deterministic bridge fixture. Live smoke and the `YouTubeProxyPoC` Study TV case are described in the gateway documentation.
