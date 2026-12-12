# Syncnext 插件協議

本文件保留插件與 App 的交接契約。可執行真相是 App 的
[JS bridge](../Syncnext/Syncnext%20tvOS/Services/Plugin/JavaScriptCore/)、
[SourcePlugin](../Syncnext/Syncnext%20tvOS/Services/Plugin/SourcePlugin.swift) 與
[PluginModel](../Syncnext/Syncnext%20tvOS/Services/Plugin/PluginModel.swift)。
測試見 [TESTING.md](TESTING.md)，對外生效流程見 [MAINTENANCE.md](MAINTENANCE.md)。

## 內置貓源補丁

[`cat-source-patches.json`](cat-source-patches.json) 是 App 下載的官方清單。
`schemaVersion` 目前為 `1`，`patches` 可為空。每筆使用唯一的 `id`，
`match.subscriptionURL` 經由 App 的 `CatSourceAddress` 正規化，再與完整
來源身份比對。規則與操作都以陣列順序執行。

目前支援對 `index.js` 執行 `replaceLiteral`。來源四檔先照常驗證，宿主再比對
`from` 的完整字面值。有一處命中時以 `to` 替換，零處命中時跳過，多處命中時
回報失敗。修改只存在於本次編譯的程式內容。下載後在訂閱重新載入或 App
重啟時生效，移除規則也沿用這個流程。

## 設定與入口

可複製的最小實作是 [plugin_blueprint](plugin_blueprint/) 的 `config.json` 與
`app.js`，不另抄錄整份範例。

| 欄位 | 語意 |
| --- | --- |
| `name`、`description`、`notification` | 頻道名稱、描述與通知文字 |
| `host` | 插件 JS 使用的主站 |
| `hosts` | bootstrap probe 候選；JS 使用 runtime 選定的單一 host |
| `files` | 唯一腳本清單與載入順序，工具腳本先於使用者腳本 |
| `pages` | 分類的 `key`、`title`、`url`、`javascript`；預設首頁使用 `key: "index"` |
| `search` | `url` 與 `javascript`；URL 支援 `${keyword}` |
| `episodes`、`player` | 入口函式 `javascript` 與可選 `timeout` |
| `timeout` | 操作的 JS 結果等待及 HTTP／SafeLine inactivity timeout，單位為秒 |
| `type` | 預設 `vod`。`live` 開啟原生直播播放器 |

分類 URL 支援 `${pageNumber}`。入口名稱由設定宣告，不預設為 `Home`／`Play`。
分類、劇集與播放器函式接收 `inputURL`；搜尋另接收 `pluginKey`，需原樣交回
`$next.toSearchMedias(json, pluginKey)`。

`AliDrive` permission、`$next.aliLink` 與 `$next.aliPlay` 已移除。宣告該 permission
會初始化失敗；OpenList 不提供替代的插件網盤 API。

### 直播型插件

`type: "live"` 的 manifest 使用 `live.javascript` 和 `player.javascript`。它可省略
`pages`、`episodes` 和 `search`。完整範例見 [ViuTV](plugin_viutv/config.json)。
安裝後，來源列表顯示一個插件入口。這類設定需要支援直播插件的 Syncnext 版本。

`live.javascript` 指定同步函式，直接回傳可序列化的頻道資料：

```js
function Channels() {
  return {
    defaultChannelId: "99",
    channels: [
      { id: "99", title: "ViuTV 99" },
      { id: "96", title: "ViuTVsix 96" }
    ]
  };
}
```

`id` 必須穩定且唯一，預設 ID 必須存在於清單。App 依插件設定地址記住最後選台，
初次進入或上次選台已移出清單時播放宣告的預設台。原生播放控制列的「頻道」選單
顯示清單及當前選取項目。每次選台或重新載入，App 都用選中的 `id` 呼叫
`player.javascript`。切台或離開播放器會取消本次取流、串流和授權工作。

可在同一份回傳資料加入 `groups`，以 `{ id, title, channelIds }` 描述「頻道」下的
父分組。`id` 和 `title` 為非空字串，分組 ID 唯一，每組的 `channelIds` 為非空的
頻道 ID 陣列。所有 `channels` 的 ID 須各自在 `groups` 出現一次。新版 App 按
分組與頻道 ID 陣列的順序顯示兩層選單。省略 `groups` 或傳入空陣列時顯示平面選單。
已支援直播的舊版 App 會讀取原有的 `defaultChannelId` 和 `channels`，以平面選單顯示。

[HD.Rip 綜合](plugin_hdrip/config.json) 示範分組。HD.Rip 依內容拆成六個獨立插件，
各自從 `lineup.js` 的分組目錄產生平面清單和 `groups`。選台記錄使用固定的本地 ID。
`Player` 每次以 `name`（未指定時使用 `title`）精確比對 `/api/config.php` 的公開台名，
只接受唯一且在線的頻道，並用當次的上游 ID 取得播放網址。上游重新編號時不要更改本地 ID。
取址後等待 `/api/stream-state.php` 回報直播就緒及至少四段媒體，再讀取 HLS 清單。
修改共用取流程式時同步六份 `app.js`，並重算各自的資源 Hash。
插件可獨立更新。部分 TS 片段的 PTS／DTS 標記有誤，Syncnext 端的相容性改善可提高這些頻道的播放成功率。
驗收見 [App 直播插件](../Syncnext/Docs/Reference/app_logging.md#直播插件驗收debug)。

直播的 `Player(channelID)` 以 `$next.toPlayerByJSON(JSON.stringify(result))` 交回
單一 `{ url, headers, drm? }`，以 `$next.emptyView(message)` 交回可顯示的來源失敗。
`url` 是 HTTP(S) HLS 播放地址，`headers` 是串流請求的字串字典。一般 HLS 可省略
`drm`。取流使用獨立的 JS 操作及記憶體 HTTP session。短期網址、token 及授權資料
只用於本次播放，錯誤訊息應只含可公開的原因。

FairPlay 描述格式如下：

```json
{
  "type": "fairplay",
  "contentID": "skdSuffix",
  "certificate": { "url": "https://example.com/fairplay.cer", "headers": {} },
  "license": {
    "url": "https://example.com/license",
    "headers": {},
    "jsonBody": {
      "rawLicenseRequestBase64": "${spcBase64}",
      "contentKID": "${contentID}",
      "drmToken": "<本次取流取得的 token>"
    },
    "responseEncoding": "base64"
  }
}
```

憑證和授權使用各自的 HTTPS URL 與 headers。App 取得憑證位元組後，以
`AVContentKeySession` 產生 SPC，並用 `skd://` 後的完整字串（含 path）作 content ID。
授權請求是 JSON POST，`jsonBody` 為字串字典。整個欄位值為 `${spcBase64}` 或
`${contentID}` 時，App 分別填入 SPC Base64 或 content ID。其餘值按字面傳送。
App 解碼 Base64 CKC 並交回系統，也以相同格式處理系統提出的續期授權。

### Host bootstrap 與 managed challenge

多 host 插件可定義 `HostsProbeRequest()`，回傳 request 與 `accept` 條件：

```js
function HostsProbeRequest() {
  return {
    url: HOST + "/movie_bt",
    method: "GET",
    accept: {
      statusCodes: [200],
      bodyIncludesAny: ["bt_img"],
      bodyExcludesAny: ["访问验证", "captcha"],
      titleExcludesAny: ["403 Forbidden"]
    }
  };
}
```

驗收看 redirect 後的最終 response；正式 JS 只依賴 `__syncnextPrimaryHost`。
bootstrap 不代表每次 request 都可切換 host，JS 不自行輪詢候選域名。

需要 App 代管網站驗證時，配置完整 capability：

```json
"challenge": { "schema": 1, "mode": "managed", "scope": "hosts" }
```

權限只涵蓋 `host + hosts` 的 exact HTTP(S) origins，包括 scheme 與非預設 port。
不授權 wildcard、父域名或 redirect 自動擴權，也不提供 Cookie 名稱／solver 設定。
未聲明 capability 時仍可做一般 HTTP；challenge、block 或無法安全分類的驗證頁
會明確失敗。

### 腳本 Hash

`cache` 是 advisory cache manifest，不能取代 `files`：

```json
"cache": {
  "schema": 1,
  "resources": {
    "app.js": { "sha256": "<64 位小寫十六進制>", "bytes": 1234 }
  }
}
```

每個 `files` 項目都記錄公開原始 bytes 的 SHA-256 與 byte 數。修改腳本後用
`node tools/update-plugin-cache.js plugin_<provider>` 更新，並以 `--check` 驗證。
Hash 必須與腳本一起發布。

缺失、無效或不匹配的 manifest 不寫入該 Hash 的持久快取，但可使用本次網絡回應；
網絡失敗仍是載入失敗。若腳本改動卻未更新 Hash，runtime 可繼續使用符合舊 Hash
的本機內容，不額外探測 freshness。

## HTTP 與 JavaScript 環境

`$http.fetch` 與 `$http.head` 接收一個 request object：

```js
$http.fetch({
  url: inputURL,
  method: "GET",
  headers: { Referer: HOST }
}).then(function (response) {
  // response.statusCode、response.headers、response.body
}).catch(function (error) {
  $next.emptyView("來源請求失敗");
});
```

`fetch` request 支援 `url`、`method`、`headers`、`body`；`head` 用於 HEAD 探測。
App 提供自訂 `JSPromise`，不能把 Node／瀏覽器的 `fetch(url, options)`、Promise
或模組能力當作相同接口。實際 headers、cookies、redirect 與取消行為以 `JSHttp`
為準；Node parser 通過不代表 tvOS JavaScriptCore 與真實媒體可播放。

其他公開 bridge：

- `$prefs.getValueForKey(key)`、`$prefs.setValueForKey(value, key)`；實作直接使用
  UserDefaults，不能假設存在插件獨立 namespace 或 `get`／`set`／`remove` aliases。
- `console.log(string)`；其他 console methods 不在 `JSConsoleExports`。
- timer 與 callback 生命週期由 `JSCommunicationHandler` 擁有，取消後的 callback
  不能作為新操作的結果。

## 結果與資料模型

下列 API 的 JSON 參數均為 `JSON.stringify(...)` 後的字串。
欄位增減與 optional 語意以
[StandardMedia.swift](../Syncnext/Syncnext%20tvOS/Services/Plugin/StandardMedia.swift)、
[StandardPlayerData.swift](../Syncnext/Shared/Models/Plugin/StandardPlayerData.swift)
與 `JSNext.swift` 為準。

| API | 輸入 |
| --- | --- |
| `$next.toMedias(json)` | 媒體陣列；分類不傳搜尋 key |
| `$next.toSearchMedias(json, pluginKey)` | 媒體陣列與原樣傳回的搜尋 key |
| `$next.toEpisodes(json)` | 單一劇集列表；`episodeDetailURL` 交給插件 player resolver |
| `$next.toEpisodesCandidates(json)` | `{ source, episodes }` 陣列；候選需提供 App 可直接探測的真實 HTTP(S) 播放地址 |
| `$next.toPlayer(url)` | 一個已解析的播放地址 |
| `$next.toPlayerByJSON(json)` | `{ url, headers, subtitle? }` |
| `$next.toPlayerCandidates(json)` | `[{ url, headers }, ...]`，不包成 `{ candidates: [...] }` |
| `$next.emptyView(text)` | 記錄操作的空結果／錯誤訊息；實際呈現由當前 App 操作決定 |

媒體最小欄位：

```json
{ "id": "media-1", "title": "影片", "detailURLString": "https://example.com/detail/1" }
```

可選的封面與描述為 `coverURLString`、`descriptionText`。

劇集最小欄位：

```json
{ "id": "episode-1", "title": "第 1 集", "episodeDetailURL": "https://example.com/play/1" }
```

其他 metadata 直接查模型，不為它們建立另一份欄位表。播放 JSON 必須包含
`headers`，沒有額外 headers 時傳 `{}`。需要外掛字幕時，可在支援此欄位的 App
版本交付一個 `subtitle` 物件；省略此欄位保留既有播放行為：

```json
{
  "url": "http://mac.local:18771/sessions/example/manifest.mpd",
  "headers": {},
  "subtitle": {
    "url": "http://mac.local:18771/api/subtitles/video-id/zh-TW.vtt",
    "name": "繁體中文（台灣）",
    "language": "zh-TW"
  }
}
```

`subtitle.url` 必須是可直接下載字幕的絕對 HTTP(S) URL；`name` 與 `language`
可省略。字幕透過正式播放器的外掛字幕流程載入並出現在字幕選單；此例由 Mac
直接投遞 YouTube WebVTT，亦可提供 SRT，無須轉錄影音。字幕請求沿用播放 headers，Cookie 或簽章
只留在代理端的來源應傳 `{}`。字幕 URL 應在播放及續播時保持可用。
重新開啟播放時採用當次 resolver 交付的字幕 URL；播放中只更新媒體地址的續期流程
不替換字幕描述。沒有實作的自訂欄位不能當成有效的 App 交接契約。

上述 `subtitle` 擴充目前用於開發分支驗收，不能假設既有 App Store 版本已支援。
需要從正式版「插件開發」測試的 [YouTube 插件](./tools/youtube-proxy/README.md)
AVC 回傳 `{ url, headers }`，字幕由 HLS master 宣告獨立 WebVTT rendition；Premium AV1 使用 MPD 並帶此可選 `subtitle` 欄位，需使用支援該欄位的 App 驗收。

`toEpisodesCandidates` 可以只有一組，但不能交付尚待 resolver 解碼的私有 payload、
中間 key 或包裝頁。這類輸入使用 `toEpisodes`，由插件 `Player()` 解出真實地址後
再回傳 player 結果。普通劇集請求可以是插件擁有的 opaque token；最終 player
輸出仍須為 App 可接受的 HTTP(S) 媒體 URL。

## 本機 OCR

`$vision.recognizeText(base64Image, callback)` 接收原始 Base64 圖片字串，
不接收 URL 或 data URL。未取消的工作異步回調一次：

```js
$vision.recognizeText(base64Image, function (result) {
  if (result.error) {
    $next.emptyView("文字辨識失敗：" + result.error.code);
    return;
  }
  // result.observations: text、confidence、bbox { x, y, w, h }
});
```

成功結果包含原圖尺寸；bbox 是以左上角為原點的原圖像素。
無效輸入、不支援圖片、超限或辨識失敗以 `error.code` 回報。辨識在 App 本機進行，
取消後不回傳晚到結果，也不切換外部 OCR provider。
