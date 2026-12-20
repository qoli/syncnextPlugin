const HDRIP_CHANNELS = HDRIP_GROUPS.flatMap(group => group.channels);
let hdripSessionCookie;

function Channels() {
  return {
    defaultChannelId: HDRIP_DEFAULT_CHANNEL_ID,
    channels: HDRIP_CHANNELS.map(({ id, title }) => ({ id, title })),
    groups: HDRIP_GROUPS.map(({ id, title, channels }) => ({
      id, title, channelIds: channels.map(channel => channel.id)
    }))
  };
}

// Signing starts the stream on demand. A premature playlist request returns HTTP 503.
async function waitForStream(host, id, headers) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const state = await $http.fetch({ url: `${host}/api/stream-state.php?id=${id}`, method: "GET", headers });
    if (state.statusCode !== 200) return `HD.Rip 串流狀態服務回覆 HTTP ${state.statusCode}。`;
    const { s, segs } = JSON.parse(state.body);
    // Some live responses omit the counter. The playlist must still contain media.
    if (s === "live" && (segs === undefined || segs >= 4)) return;
    if (s !== "starting" && s !== "live") return "HD.Rip 此頻道目前無法提供直播。";
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  return "HD.Rip 等待直播串流啟動逾時。";
}

async function Player(channelID) {
  const channel = HDRIP_CHANNELS.find(item => item.id === channelID);
  if (!channel) {
    $next.emptyView("此 HD.Rip 插件未收錄該頻道。");
    return;
  }

  const host = __syncnextPrimaryHost.replace(/\/$/, "");
  const userAgent = "Syncnext";
  try {
    // Saved selections use local IDs. The server renumbers its catalog independently.
    const catalog = await $http.fetch({ url: `${host}/api/config.php`, method: "GET", headers: { "User-Agent": userAgent } });
    if (catalog.statusCode !== 200) {
      $next.emptyView(`HD.Rip 頻道目錄回覆 HTTP ${catalog.statusCode}。`);
      return;
    }
    const { channels, offline_ids } = JSON.parse(catalog.body);
    const name = channel.name ?? channel.title;
    const matches = channels.filter(item => item.name === name);
    if (matches.length !== 1) {
      $next.emptyView("HD.Rip 頻道已下架或名稱重複，無法確認來源。");
      return;
    }
    const { id, ok } = matches[0];
    if (!Number.isSafeInteger(id) || id <= 0 || ok !== 1 || offline_ids?.includes(id)) {
      $next.emptyView("HD.Rip 此頻道目前離線。");
      return;
    }

    const page = `${host}/?ch=${id}`;
    if (!hdripSessionCookie) {
      const session = await $http.fetch({ url: page, method: "GET", headers: { "User-Agent": userAgent } });
      if (session.statusCode !== 200) {
        $next.emptyView(`HD.Rip 建立直播工作階段失敗（HTTP ${session.statusCode}）。`);
        return;
      }

      const setCookie = Object.entries(session.headers ?? {}).find(([key]) => key.toLowerCase() === "set-cookie")?.[1];
      hdripSessionCookie = /(?:^|,\s*)(hdrip_s=[^;,\s]+)/.exec(String(setCookie ?? ""))?.[1];
      if (!hdripSessionCookie) {
        $next.emptyView("HD.Rip 未建立直播工作階段。");
        return;
      }
    }

    const headers = { "User-Agent": userAgent, Referer: page, Cookie: hdripSessionCookie };
    const playback = await $http.fetch({ url: `${host}/api/play.php?id=${id}`, method: "GET", headers });
    if (playback.statusCode !== 200) {
      $next.emptyView(`HD.Rip 取流服務回覆 HTTP ${playback.statusCode}。`);
      return;
    }

    const stream = JSON.parse(playback.body);
    const url = stream.url;
    if (stream.name !== name || typeof url !== "string" || !url.startsWith(`${host}/stream/`) || !/\/playlist\.m3u8\?[^#]+$/.test(url)) {
      $next.emptyView("HD.Rip 未提供有效的直播播放網址。");
      return;
    }

    const error = await waitForStream(host, id, headers);
    if (error) {
      $next.emptyView(error);
      return;
    }
    const playlist = await $http.fetch({ url, method: "GET", headers });
    if (playlist.statusCode !== 200 || !/^#EXTM3U\s/.test(playlist.body.trimStart()) || !/^#EXTINF:/m.test(playlist.body)) {
      $next.emptyView("HD.Rip 直播清單目前無法讀取。");
      return;
    }

    $next.toPlayerByJSON(JSON.stringify({ url, headers }));
  } catch (_) {
    $next.emptyView("無法取得 HD.Rip 直播資料。");
  }
}
