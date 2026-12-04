const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const origin = "http://192.0.2.1:18771";
const fixtures = {
  "/api/catalog": [{id: "gundaminfo-seed-tw", title: "SEED", detailURLString: origin + "/api/episodes"}],
  "/api/search": [{id: "gundaminfo-seed-tw", title: "SEED", detailURLString: origin + "/api/episodes"}],
  "/api/episodes": [{id: "RJ4FLf15XeE", title: "第 10 集", resumeKey: "youtube:RJ4FLf15XeE", episodeDetailURL: origin + "/api/play/RJ4FLf15XeE"}],
  "/api/play/RJ4FLf15XeE": {url: origin + "/sessions/example/manifest.mpd", headers: {},
    subtitle: {url: origin + "/api/subtitles/RJ4FLf15XeE/zh-TW.srt", name: "繁體中文", language: "zh-TW"}},
};

async function invoke(entry, route, expectedCallback) {
  return new Promise((resolve, reject) => {
    const next = {};
    for (const name of ["toMedias", "toSearchMedias", "toEpisodes", "toPlayerByJSON"]) {
      next[name] = function (json, key) {
        try {
          assert.equal(name, expectedCallback);
          if (name === "toSearchMedias") assert.equal(key, "owned-search");
          resolve(JSON.parse(json));
        } catch (error) { reject(error); }
      };
    }
    next.emptyView = reject;
    const context = vm.createContext({
      $next: next,
      $http: {fetch: async request => {
        assert.equal(request.method, "GET");
        assert.ok(request.url.startsWith(origin));
        return {statusCode: 200, body: JSON.stringify(fixtures[new URL(request.url).pathname])};
      }},
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "app.js"), "utf8"), context);
    context[entry](origin + route, "owned-search");
  });
}

(async () => {
  assert.equal((await invoke("Medias", "/api/catalog", "toMedias"))[0].id, "gundaminfo-seed-tw");
  assert.equal((await invoke("Search", "/api/search?keyword=SEED", "toSearchMedias"))[0].id, "gundaminfo-seed-tw");
  const episode = (await invoke("Episodes", "/api/episodes", "toEpisodes"))[0];
  assert.equal(episode.id, "RJ4FLf15XeE");
  assert.equal(episode.resumeKey, "youtube:RJ4FLf15XeE");
  const player = await invoke("Player", "/api/play/RJ4FLf15XeE", "toPlayerByJSON");
  assert.ok(player.url.endsWith("/manifest.mpd"));
  assert.deepEqual(player.headers, {});
  assert.deepEqual(player.subtitle, fixtures["/api/play/RJ4FLf15XeE"].subtitle);
  console.log("YouTube PoC catalog/search/episodes/player fixture passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
