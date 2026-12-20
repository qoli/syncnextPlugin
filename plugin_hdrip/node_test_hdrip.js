const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const config = require("./config.json");
const script = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const plugins = {
  plugin_hdrip: ["114", 78],
  plugin_hdrip_news: ["181", 41],
  plugin_hdrip_sports: ["136", 51],
  plugin_hdrip_movies: ["84", 48],
  plugin_hdrip_lifestyle: ["48", 39],
  plugin_hdrip_learning: ["58", 42]
};

function fixture(responses = [], plugin = "plugin_hdrip") {
  const directory = path.join(__dirname, "..", plugin);
  const manifest = require(path.join(directory, "config.json"));
  const requests = [];
  let result;
  let now = 0;
  const context = vm.createContext({
    Date: { now: () => now },
    setTimeout(callback, delay) { now += delay; callback(); },
    __syncnextPrimaryHost: manifest.host,
    $http: {
      fetch: async request => {
        requests.push(request);
        return responses.shift();
      }
    },
    $next: {
      toPlayerByJSON: payload => { result = { playback: JSON.parse(payload) }; },
      emptyView: reason => { result = { reason }; }
    }
  });
  for (const file of manifest.files) {
    vm.runInContext(fs.readFileSync(path.join(directory, file), "utf8"), context);
  }
  return {
    manifest,
    names: vm.runInContext("HDRIP_CHANNELS.map(c => c.name ?? c.title)", context),
    requests,
    channels: () => JSON.parse(JSON.stringify(context[manifest.live.javascript]())),
    async select(channelID) {
      result = undefined;
      await context[manifest.player.javascript](channelID);
      return result;
    }
  };
}

test("six independent live entries partition the catalog and retain the flat payload", () => {
  const allIDs = [];
  const names = [];
  for (const [plugin, [defaultID, count]] of Object.entries(plugins)) {
    const { manifest, channels, names: upstream } = fixture([], plugin);
    names.push(...upstream);
    const lineup = channels();
    assert.equal(manifest.type, "live");
    assert.equal(lineup.defaultChannelId, defaultID);
    assert.equal(lineup.channels.length, count);
    assert.ok(lineup.channels.some(channel => channel.id === defaultID));
    const groupIDs = lineup.groups.map(group => group.id);
    assert.equal(new Set(groupIDs).size, groupIDs.length);
    assert.ok(lineup.groups.every(group => group.id && group.title && group.channelIds.length));
    const flatIDs = lineup.channels.map(channel => channel.id);
    assert.deepEqual(lineup.groups.flatMap(group => group.channelIds), flatIDs);
    assert.ok(lineup.channels.every(channel => typeof channel.id === "string" && channel.title));
    assert.equal(new Set(lineup.channels.map(channel => channel.title)).size, count);
    allIDs.push(...flatIDs);
    assert.equal(fs.readFileSync(path.join(__dirname, "..", plugin, "app.js"), "utf8"), script);
  }
  assert.equal(new Set(names).size, allIDs.length);
  assert.equal(allIDs.length, 299);
  assert.equal(new Set(allIDs).size, allIDs.length);
});

const json = value => ({ statusCode: 200, body: JSON.stringify(value) });
const rthk = { name: "RHK 31", id: 957, ok: 1 };
const catalog = json({ channels: [rthk] });
const session = { statusCode: 200, headers: { "set-cookie": "hdrip_s=fixture; Secure" } };
const url = `${config.host}/stream/rthk/playlist.m3u8?e=1&s=fixture`;
const playback = json({ name: rthk.name, url });
const starting = json({ s: "starting" });
const buffering = json({ s: "live", segs: 1 });
const live = json({ s: "live", segs: 4 });
const playlist = { statusCode: 200, body: "#EXTM3U\n#EXTINF:10,\nsegment.ts\n" };

test("saved selections follow renumbering and wait for segments before reading HLS", async () => {
  const setCookie = "hdrip_s=fixture; Expires=Wed, 23 Dec 2026 16:24:58 GMT; Secure; HttpOnly";
  for (const headers of [{ "Set-Cookie": setCookie }, { "set-cookie": ["other=fixture; Path=/", setCookie] }]) {
    const secondURL = url + "2";
    const { requests, select } = fixture([
      catalog, { statusCode: 200, headers }, playback, starting, buffering, live, playlist,
      json({ channels: [{ ...rthk, id: 2026 }], offline_ids: [957] }),
      json({ name: rthk.name, url: secondURL }), live, playlist
    ]);
    for (const [id, stream] of [[957, url], [2026, secondURL]]) {
      const { playback: result } = await select("114");
      const page = `${config.host}/?ch=${id}`;
      assert.equal(requests.shift().url, `${config.host}/api/config.php`);
      if (id === 957) assert.equal(requests.shift().url, page);
      const stateURL = `${config.host}/api/stream-state.php?id=${id}`;
      assert.deepEqual(requests.map(r => r.url), [
        `${config.host}/api/play.php?id=${id}`, ...(id === 957 ? [stateURL, stateURL] : []), stateURL, stream
      ]);
      assert.equal(result.url, stream);
      assert.deepEqual(result.headers, { "User-Agent": "Syncnext", Referer: page, Cookie: "hdrip_s=fixture" });
      for (const request of requests.splice(0)) assert.deepEqual({ ...request.headers }, result.headers);
    }
  }
});

test("current default names resolve a live state without a segment counter", async () => {
  const names = {
    plugin_hdrip: "RHK 31",
    plugin_hdrip_news: "FRANCE 24",
    plugin_hdrip_sports: "緯來體育台",
    plugin_hdrip_movies: "HBO HD",
    plugin_hdrip_lifestyle: "中天娛樂台",
    plugin_hdrip_learning: "探索頻道ASIA"
  };
  for (const [plugin, name] of Object.entries(names)) {
    const { select, requests } = fixture([
      json({ channels: [{ name, id: 2110, ok: 1 }] }), session,
      json({ name, url }), starting, json({ s: "live" }), playlist
    ], plugin);
    assert.equal((await select(plugins[plugin][0])).playback.url, url);
    assert.equal(requests.at(-1).url, url);
  }
});

test("missing, ambiguous or offline channels and invalid streams fail explicitly", async () => {
  const scenarios = [
    ["unknown", [], /未收錄/],
    ["181", [], /未收錄/],
    ["114", [{ statusCode: 503 }], /HTTP 503/],
    ["114", [json({ channels: [{ ...rthk, name: "RHK 32" }] })], /下架/],
    ["114", [json({ channels: [rthk, { ...rthk, id: 999 }] })], /重複/],
    ["114", [json({ channels: [rthk], offline_ids: [957] })], /離線/],
    ["114", [catalog, { statusCode: 403 }], /HTTP 403/],
    ["114", [catalog, { statusCode: 200 }], /未建立/],
    ["114", [catalog, session, { statusCode: 429 }], /HTTP 429/],
    ["114", [catalog, session, json({ name: "RHK 32", url })], /有效的直播播放網址/],
    ["114", [catalog, session, json({ name: rthk.name, url: "https://example.test/stream/rthk/playlist.m3u8?e=1" })], /有效的直播播放網址/],
    ["114", [catalog, session, playback, json({ s: "dead" })], /無法提供直播/],
    ["114", [catalog, session, playback, json({ s: "unsupported" })], /無法提供直播/],
    ["114", [catalog, session, playback, { statusCode: 503 }], /HTTP 503/],
    ["114", [catalog, session, playback, ...Array(10).fill(starting)], /逾時/],
    ["114", [catalog, session, playback, json({ s: "live" }), { statusCode: 503 }], /清單目前無法讀取/],
    ["114", [catalog, session, playback, live, { statusCode: 200, body: "#EXTM3U\n" }], /清單目前無法讀取/]
  ];
  for (const [id, responses, reason] of scenarios) {
    const count = responses.length;
    const { requests, select } = fixture(responses);
    assert.match((await select(id)).reason, reason);
    assert.equal(requests.length, count);
  }
});
