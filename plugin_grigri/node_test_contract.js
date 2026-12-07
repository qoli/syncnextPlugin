const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const listHTML = `
  <div class="public-list-div">
    <a href="/GV100/" title="測試動畫">
      <img data-src="/upload/cover.webp">
      <span class="public-list-prb">更新至01集</span>
    </a>
  </div>`;
const detailHTML = `
  <ul class="anthology-list-play">
    <li><a href="/playGV100-1-1/">01</a></li>
    <li><a href="/playGV100-1-2/">02</a></li>
  </ul>`;
const mediaURL = 'https://media.example/video/playlist.m3u8';
const encodedMediaURL = Buffer.from(encodeURIComponent(mediaURL)).toString('base64');
const playerHTML = `<script>var player_aaaa={"url":"${encodedMediaURL}"}</script>`;
const transportFailureURL = 'https://bg.girigirilove.com/playGV100-1-6/';
const episodesTransportFailureURL = 'https://bg.girigirilove.com/GV100-transport-failure/';
const episodesHTTPFailureURL = 'https://bg.girigirilove.com/GV502/';
const episodesMissingListURL = 'https://bg.girigirilove.com/GV100-no-list/';
const episodesEmptyListURL = 'https://bg.girigirilove.com/GV100-empty-list/';
const episodesMalformedListURL = 'https://bg.girigirilove.com/GV100-malformed-list/';
const playerHTTPFailureURL = 'https://bg.girigirilove.com/playGV502-1-1/';
const searchBase = 'https://m3u8.girigirilove.com/api.php/Vod/get_list?offset=0&limit=24&vod_name=';
const searchJSON = JSON.stringify({
  code: 1,
  msg: '获取成功',
  info: { total: 1, rows: [
    {
      vod_id: 100,
      vod_name: '搜尋動畫',
      vod_pic: 'https://img.example/search.webp',
      vod_remarks: '已完結',
    },
  ] },
});
const responses = {
  'https://bg.girigirilove.com/show/2--------1---/': listHTML,
  'https://bg.girigirilove.com/GV100/': detailHTML,
  'https://bg.girigirilove.com/playGV100-1-1/': playerHTML,
  'https://bg.girigirilove.com/playGV100-1-2/': '<html><h1>暫時無法提供影片</h1></html>',
  'https://bg.girigirilove.com/playGV100-1-3/': '<script>var player_aaaa={"url":</script>',
  'https://bg.girigirilove.com/playGV100-1-4/': '<script>var player_aaaa={"url":"' +
    Buffer.from('%E0%A4%A').toString('base64') + '"}</script>',
  'https://bg.girigirilove.com/playGV100-1-5/': '<script>var player_aaaa={"url":"' +
    Buffer.from('not-a-media-url').toString('base64') + '"}</script>',
  [episodesHTTPFailureURL]: '<html><h1>502 Bad Gateway</h1></html>',
  [episodesMissingListURL]: '<html><h1>暫時無法提供分集</h1></html>',
  [episodesEmptyListURL]: '<ul class="anthology-list-play"></ul>',
  [episodesMalformedListURL]: '<ul class="anthology-list-play"><li><span>01</span></li></ul>',
  [playerHTTPFailureURL]: playerHTML,
  [searchBase + 'test']: searchJSON,
  [searchBase + 'closed']: 'closed',
  [searchBase + 'malformed']: JSON.stringify({ code: 1, info: { rows: null } }),
  [searchBase + 'unavailable']: JSON.stringify({ code: 0, msg: 'closed' }),
  [searchBase + 'empty']: JSON.stringify({ code: 1, info: { total: 0, rows: [] } }),
};
const calls = [];
const requests = [];
const sandbox = {
  console: { log: function () {}, error: function () {} },
  JSON: JSON,
  String: String,
  Number: Number,
  RegExp: RegExp,
  Object: Object,
  Array: Array,
  TypeError: TypeError,
  decodeURIComponent: decodeURIComponent,
  __syncnextPrimaryHost: 'https://bg.girigirilove.com',
  $http: {
    fetch: function (request) {
      requests.push(request);
      if (request.url === transportFailureURL || request.url === episodesTransportFailureURL ||
          request.url === searchBase + 'transport-failure') {
        return Promise.reject(new Error('fixture transport failure with private request details'));
      }
      assert.ok(responses[request.url], 'Unexpected request: ' + request.url);
      return Promise.resolve({
        statusCode: [episodesHTTPFailureURL, playerHTTPFailureURL].includes(request.url) ? 502 : 200,
        body: responses[request.url] || '',
      });
    },
  },
  $next: {
    toMedias: function (data) { calls.push(['medias', JSON.parse(data)]); },
    toSearchMedias: function (data, key) { calls.push(['search', JSON.parse(data), key]); },
    toEpisodes: function (data) { calls.push(['episodes', JSON.parse(data)]); },
    toPlayer: function (url) { calls.push(['player', url]); },
    emptyView: function (message) { calls.push(['empty', message]); },
  },
};

vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/txml.js', 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/base64.js', 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(__dirname + '/app.js', 'utf8'), sandbox);

function settle() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

(async function () {
  const config = JSON.parse(fs.readFileSync(__dirname + '/config.json', 'utf8'));
  assert.equal(config.host, 'https://bg.girigirilove.com');
  assert.equal(config.search.url, searchBase + '${keyword}');
  assert.equal(
    sandbox.buildSearchAPIURL('https://m3u8.girigirilove.com/api.php/provide/vod/?ac=detail&wd=%E5%86%B0%E5%89%91'),
    searchBase + '%E5%86%B0%E5%89%91'
  );
  assert.ok(config.pages.every(function (page) {
    return page.url.startsWith(config.host + '/show/');
  }));
  assert.equal(
    sandbox.HostsProbeRequest().url,
    'https://bg.girigirilove.com/show/2--------1---/'
  );
  assert.equal(
    sandbox.rebaseSiteURL('https://bgm.girigirilove.com/GV100/'),
    'https://bg.girigirilove.com/GV100/'
  );
  assert.equal(
    sandbox.rebaseSiteURL('https://ani.girigirilove.com/GV100/'),
    'https://bg.girigirilove.com/GV100/'
  );
  assert.equal(
    sandbox.buildURL('//jpg.girigirilove.com/cover.webp'),
    'https://jpg.girigirilove.com/cover.webp'
  );

  // Existing page, favourite and playback inputs can still carry the SPA host.
  sandbox.buildMedias('https://ani.girigirilove.com/show/2--------1---/');
  await settle();
  assert.equal(calls[0][0], 'medias');
  assert.equal(calls[0][1][0].title, '測試動畫');
  assert.equal(calls[0][1][0].detailURLString, 'https://bg.girigirilove.com/GV100/');
  assert.equal(
    calls[0][1][0].coverURLString,
    'https://bg.girigirilove.com/upload/cover.webp'
  );

  sandbox.Search(
    'https://m3u8.girigirilove.com/api.php/provide/vod/?ac=detail&wd=test',
    'plugin-key'
  );
  await settle();
  assert.equal(calls[1][0], 'search');
  assert.equal(calls[1][1][0].title, '搜尋動畫');
  assert.equal(calls[1][1][0].detailURLString, 'https://bg.girigirilove.com/GV100/');
  assert.equal(calls[1][2], 'plugin-key');

  sandbox.Episodes('https://ani.girigirilove.com/GV100/');
  await settle();
  assert.equal(calls[2][0], 'episodes');
  assert.equal(calls[2][1].length, 2);
  assert.equal(
    calls[2][1][0].episodeDetailURL,
    'https://bg.girigirilove.com/playGV100-1-1/'
  );

  sandbox.Player('https://ani.girigirilove.com/playGV100-1-1/');
  await settle();
  assert.equal(calls[3][0], 'player');
  assert.equal(calls[3][1], mediaURL);

  for (const [url, message] of [
    [episodesHTTPFailureURL, '分集頁面回覆 HTTP 502，請稍後再試。'],
    [episodesMissingListURL, '分集頁面未提供有效分集資料，請稍後再試。'],
    [episodesEmptyListURL, '分集頁面未提供有效分集資料，請稍後再試。'],
    [episodesMalformedListURL, '分集回應格式有誤，請稍後再試。'],
    [episodesTransportFailureURL, '分集頁面請求失敗，請稍後再試。'],
  ]) {
    const first = calls.length;
    sandbox.Episodes(url);
    await settle();
    assert.deepEqual(calls.slice(first), [['empty', message]]);
  }
  const httpFailureFirst = calls.length;
  sandbox.Player(playerHTTPFailureURL);
  await settle();
  assert.deepEqual(calls.slice(httpFailureFirst), [
    ['empty', '播放頁面回覆 HTTP 502，請稍後再試。'],
  ]);

  for (const episode of [2, 3, 4, 5]) {
    const first = calls.length;
    sandbox.Player('https://bg.girigirilove.com/playGV100-1-' + episode + '/');
    await settle();
    assert.deepEqual(calls.slice(first), [
      ['empty', '播放頁面未提供有效影片資料，請稍後再試。'],
    ]);
  }
  const first = calls.length;
  sandbox.Player(transportFailureURL);
  await settle();
  assert.deepEqual(calls.slice(first), [
    ['empty', '播放頁面請求失敗，請稍後再試。'],
  ]);
  assert.ok(requests.filter(function (request) {
    return !request.url.startsWith('https://m3u8.girigirilove.com/');
  }).every(function (request) {
    return request.url.startsWith(config.host + '/') &&
      request.headers.Referer === config.host + '/';
  }));

  const searchRequest = requests.find(function (request) { return request.url === searchBase + 'test'; });
  assert.equal(searchRequest.headers.Referer, 'https://ani.girigirilove.com/');
  assert.equal(searchRequest.headers.Origin, 'https://ani.girigirilove.com');
  assert.equal(searchRequest.headers.Accept, 'application/json');

  for (const keyword of ['closed', 'malformed', 'unavailable']) {
    const first = calls.length;
    sandbox.Search(searchBase + keyword, 'plugin-key');
    await settle();
    assert.deepEqual(calls.slice(first), [['empty', '搜尋回應格式有誤，請稍後再試。']]);
  }
  let searchFirst = calls.length;
  sandbox.Search(searchBase + 'empty', 'plugin-key');
  await settle();
  assert.deepEqual(calls.slice(searchFirst), [['search', [], 'plugin-key']]);
  searchFirst = calls.length;
  sandbox.Search(searchBase + 'transport-failure', 'plugin-key');
  await settle();
  assert.deepEqual(calls.slice(searchFirst), [['empty', '搜尋請求失敗，請稍後再試。']]);

  console.log('plugin_grigri contract tests passed');
})().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
