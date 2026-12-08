const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const detailURL = "https://libviobd.com/detail/fixture.html";
const episodeURL = "https://libviobd.com/play/fixture-1-1.html";
const playableBody = '<div class="stui-vodlist__head"><h3>BD播放</h3></div>' +
  '<ul class="stui-content__playlist"><li>' +
  '<a href="/play/fixture-1-1.html">第1集</a></li></ul>';
const cloudBody = '<title>LIBVIO</title><h3>视频下载 (夸克)</h3>' +
  '<a href="https://pan.quark.cn/s/fixture">网盘下载</a>';

async function episodes(statusCode, body) {
  const calls = [];
  const requests = [];
  const context = vm.createContext({
    console: { log() {} },
    $http: {
      fetch(request) {
        requests.push(request);
        return Promise.resolve({ statusCode, body });
      },
    },
    $next: {
      toEpisodes(value) { calls.push(["episodes", JSON.parse(value)]); },
      emptyView(message) { calls.push(["empty", message]); },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "app.js"), "utf8"), context);
  context.Episodes(detailURL);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, detailURL);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].headers.Referer, "https://libviobd.com/");
  return calls;
}

async function main() {
  for (const [status, body] of [
    [403, "Access denied"],
    [502, "<h1>Bad Gateway</h1>"],
    [403, cloudBody],
    [503, playableBody],
  ]) {
    assert.deepEqual(await episodes(status, body), [
      ["empty", `libvio 分集請求失敗（HTTP ${status}）。`],
    ]);
  }

  assert.deepEqual(await episodes(200, cloudBody), [
    ["empty", "此資源目前僅網盤或無站內可播源，請返回選擇其他資源。"],
    ["episodes", []],
  ]);

  const valid = await episodes(200, playableBody);
  assert.equal(valid.length, 1);
  assert.equal(valid[0][0], "episodes");
  assert.equal(valid[0][1].length, 1);
  const episode = valid[0][1][0];
  assert.equal(episode.id, episodeURL);
  assert.equal(episode.title, "第1集");
  const prefix = "syncnext-libvio://episode-candidates?data=";
  assert.ok(episode.episodeDetailURL.startsWith(prefix));
  assert.deepEqual(JSON.parse(decodeURIComponent(episode.episodeDetailURL.slice(prefix.length))), {
    sources: [{ source: "BD播放", title: "第1集", href: episodeURL }],
  });
  console.log("plugin_libvio episode HTTP status and content contracts passed");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
