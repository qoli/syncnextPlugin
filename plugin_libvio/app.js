`user script`;

var FALLBACK_HOST = "https://libviobd.com";
var BASE_URL = normalizeHost(
  typeof __syncnextPrimaryHost === "string" && __syncnextPrimaryHost
    ? __syncnextPrimaryHost
    : FALLBACK_HOST
);
var REFERER_URL = BASE_URL + "/";
var UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
var ENABLE_LIST_PLAYABLE_PROBE = false;
var SOURCE_PROBE_CONCURRENCY = 3;
var SOURCE_PROBE_EPISODE_LIMIT = 3;
var SOURCE_PROBE_MAX_CANDIDATES = 16;
var PLAYER_API_BASE_CACHE = {};
var PLAYER_API_BASE_PENDING = {};
var SMARTPLAY_API_URL =
  "https://hd.ticktockwow.com/smartplay-cache/api/webvideo_ty.php";
var EPISODE_CANDIDATES_PAYLOAD_PREFIX = "syncnext-libvio://episode-candidates?data=";
var SIGNED_URL_MIN_REMAINING_SECONDS = 15 * 60;

function print(params) {
  console.log(JSON.stringify(params));
}

function buildMediaData(
  id,
  coverURLString,
  title,
  descriptionText,
  detailURLString
) {
  var obj = {
    id: id,
    coverURLString: coverURLString,
    title: title,
    descriptionText: descriptionText,
    detailURLString: detailURLString,
  };

  return obj;
}

function buildEpisodeData(id, title, episodeDetailURL) {
  return {
    id: id,
    title: title,
    episodeDetailURL: episodeDetailURL,
  };
}

function buildPlayerCandidate(url) {
  if (isUpstreamPlaybackNoticeURL(url)) {
    return null;
  }

  return {
    url: url,
    headers: {
      "User-Agent": UA,
      Referer: REFERER_URL,
    },
  };
}

function isUpstreamPlaybackNoticeURL(url) {
  return /^https?:\/\/notice\.libvio\.mov(?:[\/:?#]|$)/i.test(
    String(url || "").trim()
  );
}

function queryParameterValue(url, name) {
  var queryIndex = String(url || "").indexOf("?");
  if (queryIndex < 0) {
    return "";
  }

  var fields = String(url).substring(queryIndex + 1).split("&");
  var expected = String(name || "").toLowerCase();
  for (var index = 0; index < fields.length; index++) {
    var separatorIndex = fields[index].indexOf("=");
    var rawKey = separatorIndex >= 0 ? fields[index].substring(0, separatorIndex) : fields[index];
    var decodedKey;
    try {
      decodedKey = decodeURIComponent(rawKey);
    } catch (error) {
      continue;
    }
    if (decodedKey.toLowerCase() !== expected) {
      continue;
    }

    var rawValue = separatorIndex >= 0 ? fields[index].substring(separatorIndex + 1) : "";
    try {
      return decodeURIComponent(rawValue);
    } catch (error) {
      return "";
    }
  }

  return "";
}

function parseAmzDateMilliseconds(value) {
  var matched = String(value || "").match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/
  );
  if (!matched) {
    return null;
  }

  var year = Number(matched[1]);
  var month = Number(matched[2]) - 1;
  var day = Number(matched[3]);
  var hour = Number(matched[4]);
  var minute = Number(matched[5]);
  var second = Number(matched[6]);
  var milliseconds = Date.UTC(year, month, day, hour, minute, second);
  var parsed = new Date(milliseconds);
  if (
    !isFinite(milliseconds) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute ||
    parsed.getUTCSeconds() !== second
  ) {
    return null;
  }
  return milliseconds;
}

function signedURLRemainingSeconds(url, nowMilliseconds) {
  var signedAt = parseAmzDateMilliseconds(queryParameterValue(url, "X-Amz-Date"));
  var validitySeconds = Number(queryParameterValue(url, "X-Amz-Expires"));
  if (signedAt === null || !isFinite(validitySeconds) || validitySeconds <= 0) {
    return null;
  }

  var now = typeof nowMilliseconds === "number" ? nowMilliseconds : Date.now();
  return (signedAt + validitySeconds * 1000 - now) / 1000;
}

function preferCandidatesWithSufficientSignedURLTTL(candidates, nowMilliseconds) {
  var preferred = [];
  var shortLived = [];

  for (var index = 0; index < candidates.length; index++) {
    var candidate = candidates[index];
    var remainingSeconds = signedURLRemainingSeconds(candidate.url, nowMilliseconds);

    if (remainingSeconds === null) {
      preferred.push(candidate);
    } else if (remainingSeconds <= 0) {
      continue;
    } else if (remainingSeconds < SIGNED_URL_MIN_REMAINING_SECONDS) {
      shortLived.push(candidate);
    } else {
      preferred.push(candidate);
    }
  }

  // A short-lived pool remains valid when the provider offers no safer choice.
  return preferred.length ? preferred : shortLived;
}

function normalizeHost(host) {
  return String(host || "").trim().replace(/\/+$/, "");
}

function rebaseLibvioURL(url) {
  var value = String(url || "").trim();
  if (!value) {
    return "";
  }

  if (value.indexOf("//") === 0) {
    value = "https:" + value;
  }

  if (!startsWithHttp(value)) {
    return BASE_URL + "/" + value.replace(/^\/+/, "");
  }

  return value.replace(
    /^https?:\/\/(?:www\.)?(?:(?:libviohd|libvios|libviobd|libhd)\.com|libvio\.host|libvio\.(?:app|art|cam|cc|cloud|com|fun|in|la|life|link|me|mov|pro|pw|run|site|to|vip))(?=\/|$)/i,
    BASE_URL
  );
}

function buildURL(href) {
  return rebaseLibvioURL(href);
}

function buildAbsoluteURL(url) {
  return rebaseLibvioURL(url);
}

function HostsProbeRequest() {
  return {
    url: BASE_URL + "/",
    method: "GET",
    headers: {
      "User-Agent": UA,
      Referer: REFERER_URL,
    },
    accept: {
      statusCodes: [200],
      bodyIncludesAny: ["stui-vodlist__box", "stui-content"],
      bodyExcludesAny: [
        "访问验证",
        "訪問驗證",
        "安全验证",
        "安全驗證",
        "安全检测",
        "安全檢測",
        "Just a moment",
        "403 Forbidden",
        "503 · SERVICE UNAVAILABLE",
        "ERR_SERVICE_UNAVAILABLE",
        "域名停用",
        "停用通知",
        "域名暂时停止使用通知",
        "Domain Suspended",
        "站点导航",
        "Region Restricted",
        "Not Available",
        "cf-browser-verification",
        "captcha",
      ],
      titleExcludesAny: [
        "访问验证",
        "訪問驗證",
        "安全验证",
        "安全驗證",
        "安全检测",
        "安全檢測",
        "Just a moment",
        "403 Forbidden",
        "503",
        "域名停用",
        "停用通知",
        "域名暂时停止使用通知",
        "Domain Suspended",
        "站点导航",
        "發布頁",
        "发布页",
        "Region Restricted",
        "Not Available",
      ],
    },
  };
}

function normalizePlayableURL(rawURL) {
  if (!rawURL) {
    return "";
  }

  var url = rawURL
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .trim();

  if (url.startsWith("//")) {
    url = "https:" + url;
  }

  return url;
}

function extractPlayableURL(body) {
  if (!body) {
    return "";
  }

  var patterns = [
    /["']?urls?["']?\s*:\s*["']([^"']+)["']/,
    /(?:var|let|const)\s+urls?\s*=\s*["']([^"']+)["']/,
    /(?:var|let|const)\s+[a-zA-Z_$][\w$]*\s*=\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/,
    /["']url["']\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/,
    /url\s*=\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/,
  ];

  for (var i = 0; i < patterns.length; i++) {
    var matched = body.match(patterns[i]);
    if (matched && matched[1]) {
      return normalizePlayableURL(matched[1]);
    }
  }

  return "";
}

function nodeHasClass(node, className) {
  if (!node || !node.attributes || !node.attributes.class) {
    return false;
  }
  return node.attributes.class.split(/\s+/).indexOf(className) >= 0;
}

function nodeText(node) {
  if (!node) {
    return "";
  }
  if (typeof node === "string") {
    return node.trim();
  }
  if (!node.children || !node.children.length) {
    return "";
  }

  var text = "";
  for (var i = 0; i < node.children.length; i++) {
    var childText = nodeText(node.children[i]);
    if (childText) {
      text += (text ? " " : "") + childText;
    }
  }

  return text.trim();
}

function findFirstNodeByClass(node, className) {
  if (!node || typeof node !== "object") {
    return null;
  }

  if (nodeHasClass(node, className)) {
    return node;
  }

  if (!node.children || !node.children.length) {
    return null;
  }

  for (var i = 0; i < node.children.length; i++) {
    var child = node.children[i];
    if (typeof child !== "object") {
      continue;
    }

    var found = findFirstNodeByClass(child, className);
    if (found) {
      return found;
    }
  }

  return null;
}

function shouldSkipMediaByDescription(descriptionText) {
  var text = (descriptionText || "").trim();
  return text.indexOf("网盘") >= 0 || text.indexOf("網盤") >= 0;
}

function isUnsupportedSourceTitle(title) {
  var text = String(title || "");
  return (
    text.indexOf("网盘") >= 0 ||
    text.indexOf("網盤") >= 0 ||
    text.indexOf("百度") >= 0 ||
    text.indexOf("夸克") >= 0 ||
    text.indexOf("UC") >= 0
  );
}

function detailHasPlayableSourceTag(body) {
  var text = body || "";
  var keywords = [
    "BD播放",
    "BD5播放",
    "HD5播放",
    "蓝光",
    "藍光",
    "高清线路",
    "高清線路",
  ];
  for (var i = 0; i < keywords.length; i++) {
    if (text.indexOf(keywords[i]) >= 0 && !isUnsupportedSourceTitle(keywords[i])) {
      return true;
    }
  }
  return false;
}

function findAllByKey(obj, keyToFind) {
  return (
    Object.entries(obj).reduce(
      (acc, [key, value]) =>
        key === keyToFind
          ? acc.concat(value)
          : typeof value === "object" && value
          ? acc.concat(findAllByKey(value, keyToFind))
          : acc,
      []
    ) || []
  );
}

function extractPlayerConfig(body) {
  if (!body) {
    return null;
  }

  var patterns = [
    /r player_.*?=\s*(\{[\s\S]*?\})\s*</i,
    /player_[a-z0-9_]+\s*=\s*(\{[\s\S]*?\})\s*;/i,
  ];

  for (var i = 0; i < patterns.length; i++) {
    var matched = body.match(patterns[i]);
    if (!matched || !matched[1]) {
      continue;
    }

    try {
      return JSON.parse(matched[1]);
    } catch (error) {}
  }

  return null;
}

function extractPlayAPIBase(playerJSBody) {
  if (!playerJSBody) {
    return "";
  }

  var matched = playerJSBody.match(/src\s*=\s*["']([^"']+)["']/i);
  if (!matched || !matched[1]) {
    return "";
  }

  return buildAbsoluteURL(matched[1]);
}

function extractQuotedConst(body, name) {
  if (!body || !name) {
    return "";
  }

  var pattern = new RegExp(
    "const\\s+" + name + "\\s*=\\s*([\"'])([\\s\\S]*?)\\1"
  );
  var matched = body.match(pattern);
  return matched && matched[2] ? matched[2] : "";
}

function extractArtplayerScript(body) {
  if (!body) {
    return "";
  }

  var scripts = body.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
  for (var i = scripts.length - 1; i >= 0; i--) {
    if (scripts[i].indexOf("function execB") >= 0) {
      return scripts[i]
        .replace(/^<script\b[^>]*>/i, "")
        .replace(/<\/script>\s*$/i, "");
    }
  }

  return "";
}

function looksLikeResolvedMediaURL(url) {
  return /^https?:\/\/.+(?:\.m3u8|\.mp4|\/tos-|bytetos\.com|byteimg\.com|bytecdntp\.com)/i.test(
    String(url || "")
  );
}

function buildFakeArtplayerElement() {
  return {
    style: {},
    dataset: {},
    classList: {
      add: function () {},
      remove: function () {},
      contains: function () {
        return false;
      },
    },
    addEventListener: function () {},
    removeEventListener: function () {},
    appendChild: function () {},
    remove: function () {},
    setAttribute: function () {},
    getAttribute: function () {
      return "";
    },
    querySelector: function () {
      return buildFakeArtplayerElement();
    },
    querySelectorAll: function () {
      return [];
    },
    innerHTML: "",
    textContent: "",
    value: "",
  };
}

function decryptArtplayerURL(scriptBody, encryptedURL, mediaId) {
  if (
    !scriptBody ||
    !encryptedURL ||
    typeof CryptoJS === "undefined" ||
    !CryptoJS.AES
  ) {
    return "";
  }

  try {
    var fakeElement = buildFakeArtplayerElement;
    var fakeDocument = {
      body: fakeElement(),
      cookie: "",
      addEventListener: function () {},
      createElement: function () {
        return fakeElement();
      },
      getElementById: function () {
        return fakeElement();
      },
      querySelector: function () {
        return fakeElement();
      },
      querySelectorAll: function () {
        return [];
      },
    };
    var fakeStorage = {
      getItem: function () {
        return null;
      },
      setItem: function () {},
      removeItem: function () {},
    };
    var fakePromise = {
      then: function () {
        return fakePromise;
      },
      catch: function () {
        return fakePromise;
      },
    };
    var fetch = function () {
      return fakePromise;
    };
    var setTimeout = function () {
      return 0;
    };
    var clearTimeout = function () {};
    var setInterval = function () {
      return 0;
    };
    var clearInterval = function () {};
    var window = {
      location: {
        protocol: "https:",
        host: BASE_URL.replace(/^https?:\/\//i, ""),
        origin: BASE_URL,
        href: "",
        search: "",
      },
      addEventListener: function () {},
      removeEventListener: function () {},
    };
    var parent = {
      MacPlayer: {
        Id: String(mediaId || ""),
      },
    };
    var document = fakeDocument;
    var localStorage = fakeStorage;
    var location = window.location;
    var navigator = { userAgent: UA };
    var performance = { now: function () { return 0; } };
    var URLSearchParams = function () {
      this.get = function () {
        return "";
      };
    };
    var URL = function (url) {
      this.href = String(url || "");
      this.origin = BASE_URL;
    };
    var Artplayer = function () {
      return {
        controls: { add: function () {} },
        notice: {},
        template: {},
        on: function () {},
        play: function () {},
        pause: function () {},
        switchUrl: function () {},
      };
    };
    var Hls = function () {};
    var mpegts = {};
    var root = null;
    var oldGlobals = {};
    var names = [
      "window",
      "parent",
      "document",
      "localStorage",
      "location",
      "navigator",
      "performance",
      "URLSearchParams",
      "URL",
      "Artplayer",
      "Hls",
      "mpegts",
      "fetch",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ];

    try {
      root = Function("return this")();
      for (var nameIndex = 0; nameIndex < names.length; nameIndex++) {
        oldGlobals[names[nameIndex]] = root[names[nameIndex]];
      }
      root.window = window;
      root.parent = parent;
      root.document = document;
      root.localStorage = localStorage;
      root.location = location;
      root.navigator = navigator;
      root.performance = performance;
      root.URLSearchParams = URLSearchParams;
      root.URL = URL;
      root.Artplayer = Artplayer;
      root.Hls = Hls;
      root.mpegts = mpegts;
      root.fetch = fetch;
      root.setTimeout = setTimeout;
      root.clearTimeout = clearTimeout;
      root.setInterval = setInterval;
      root.clearInterval = clearInterval;
    } catch (error) {}

    eval(scriptBody);

    if (typeof execB !== "function") {
      return "";
    }

    var decrypted = execB(encryptedURL);
    return looksLikeResolvedMediaURL(decrypted) ? decrypted : "";
  } catch (error) {
    return "";
  } finally {
    if (root) {
      for (var restoreIndex = 0; restoreIndex < names.length; restoreIndex++) {
        var restoreName = names[restoreIndex];
        if (typeof oldGlobals[restoreName] === "undefined") {
          try {
            delete root[restoreName];
          } catch (error) {}
        } else {
          root[restoreName] = oldGlobals[restoreName];
        }
      }
    }
  }
}

function resolveArtplayerURL(playAPIBase, config, callback) {
  var next = config.link_next ? buildAbsoluteURL(config.link_next) : "";
  var artplayerURL =
    playAPIBase +
    config.url +
    (next ? "&next=" + encodeURIComponent(next) : "");

  $http
    .fetch({
      url: buildAbsoluteURL(artplayerURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var playPageUrl = extractQuotedConst(res.body, "playPageUrl");
      var secretKeySeed = extractQuotedConst(res.body, "secretKeySeed");
      var scriptBody = extractArtplayerScript(res.body);

      if (!playPageUrl || !secretKeySeed || !scriptBody) {
        callback("");
        return;
      }

      var t = Math.floor(Date.now() / 1000);
      var postBody = JSON.stringify({
        vkey: playPageUrl,
        code: secretKeySeed,
        t: t,
        signature: CryptoJS.MD5(String(t)).toString(),
      });

      $http
        .fetch({
          url: SMARTPLAY_API_URL,
          method: "POST",
          body: postBody,
          headers: {
            "Content-Type": "application/json",
            Origin: BASE_URL,
            Referer: buildAbsoluteURL(artplayerURL),
            "User-Agent": UA,
          },
        })
        .then(function (apiRes) {
          try {
            var data = JSON.parse(apiRes.body);
            var encryptedURL = data && data.url ? normalizePlayableURL(data.url) : "";
            callback(decryptArtplayerURL(scriptBody, encryptedURL, config.id));
          } catch (error) {
            callback("");
          }
        })
        .catch(function () {
          callback("");
        });
    })
    .catch(function () {
      callback("");
    });
}

function fetchPlayableURLByAPI(playAPIURL, callback) {
  if (!playAPIURL) {
    callback("");
    return;
  }

  $http
    .fetch({
      url: playAPIURL,
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      callback(extractPlayableURL(res.body));
    })
    .catch(function () {
      callback("");
    });
}

function extractLibvioPlayerConfig(body) {
  var matched = String(body || "").match(
    /window\.LIBVIO_CFG\s*=\s*(\{[\s\S]*?\})\s*;/i
  );
  if (!matched || !matched[1]) {
    return null;
  }

  try {
    var config = JSON.parse(matched[1]);
    if (!config.parseUrl || !config.rawUrl) {
      return null;
    }
    return config;
  } catch (error) {
    return null;
  }
}

function resolveTYNew1URL(config, callback) {
  var next = config.link_next || "";
  var id = config.id || "";
  var nid = config.nid || "";
  var playerURL = buildAbsoluteURL(
    "/vid/ty4.php?url=" +
      config.url +
      "&next=" +
      next +
      "&id=" +
      id +
      "&nid=" +
      nid
  );

  $http
    .fetch({
      url: playerURL,
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var playerConfig = extractLibvioPlayerConfig(res.body);
      if (!playerConfig) {
        callback("");
        return;
      }

      $http
        .fetch({
          url: buildAbsoluteURL(playerConfig.parseUrl),
          method: "POST",
          body: JSON.stringify({ url: playerConfig.rawUrl }),
          headers: {
            "Content-Type": "application/json",
            Origin: BASE_URL,
            Referer: playerURL,
            "User-Agent": UA,
          },
        })
        .then(function (parseRes) {
          try {
            var data = JSON.parse(parseRes.body);
            callback(data && !data.fatal && data.url ? normalizePlayableURL(data.url) : "");
          } catch (error) {
            callback("");
          }
        })
        .catch(function () {
          callback("");
        });
    })
    .catch(function () {
      callback("");
    });
}

function extractYD189ParseURL(body) {
  if (!body) {
    return "";
  }

  var matched = body.match(/fetch\(["']([^"']*\/vid\/parse_yd\.php[^"']*)["']/);
  return matched && matched[1] ? normalizePlayableURL(matched[1]) : "";
}

function resolveYD189URL(ydPlayerURL, callback) {
  $http
    .fetch({
      url: buildAbsoluteURL(ydPlayerURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var parseURL = extractYD189ParseURL(res.body);
      if (!parseURL) {
        callback("");
        return;
      }

      $http
        .fetch({
          url: buildAbsoluteURL(parseURL),
          method: "GET",
          headers: {
            "User-Agent": UA,
          },
        })
        .then(function (parseRes) {
          try {
            var data = JSON.parse(parseRes.body);
            callback(data && data.url ? normalizePlayableURL(data.url) : "");
          } catch (error) {
            callback("");
          }
        })
        .catch(function () {
          callback("");
        });
    })
    .catch(function () {
      callback("");
    });
}

function getPlayAPIBaseForSource(from, callback) {
  if (!from) {
    callback("");
    return;
  }

  if (PLAYER_API_BASE_CACHE.hasOwnProperty(from)) {
    callback(PLAYER_API_BASE_CACHE[from]);
    return;
  }

  if (PLAYER_API_BASE_PENDING[from]) {
    PLAYER_API_BASE_PENDING[from].push(callback);
    return;
  }

  PLAYER_API_BASE_PENDING[from] = [callback];

  function finish(value) {
    var resolved = value || "";
    PLAYER_API_BASE_CACHE[from] = resolved;

    var pending = PLAYER_API_BASE_PENDING[from] || [];
    delete PLAYER_API_BASE_PENDING[from];

    for (var i = 0; i < pending.length; i++) {
      pending[i](resolved);
    }
  }

  $http
    .fetch({
      url: BASE_URL + "/static/player/" + from + ".js",
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      finish(extractPlayAPIBase(res.body));
    })
    .catch(function () {
      finish("");
    });
}

function resolvePlayableURLByConfig(config, callback) {
  if (!config || !config.url || !config.from) {
    callback("");
    return;
  }

  var url = config.url;
  var from = config.from;
  var next = config.link_next || "";
  var id = config.id || "";
  var nid = config.nid || "";

  if (from === "kuake" || from === "uc") {
    callback("");
    return;
  }

  if (looksLikeResolvedMediaURL(url)) {
    callback(normalizePlayableURL(url));
    return;
  }

  if (from === "ty_new1") {
    resolveTYNew1URL(config, callback);
    return;
  }

  getPlayAPIBaseForSource(from, function (playAPIBase) {
    if (!playAPIBase) {
      callback("");
      return;
    }

    if (playAPIBase.indexOf("/static/player/artplayer/") >= 0) {
      resolveArtplayerURL(playAPIBase, config, callback);
      return;
    }

    if (from === "yd189") {
      resolveYD189URL(
        buildAbsoluteURL(playAPIBase + url + "&next=" + next + "&id=" + id + "&nid=" + nid),
        callback
      );
      return;
    }

    if (from === "tweb") {
      var twebPlayAPIURL = buildAbsoluteURL(playAPIBase + url);
      $http
        .fetch({
          url: twebPlayAPIURL,
          headers: {
            "User-Agent": UA,
            Referer: REFERER_URL,
          },
        })
        .then(function (res) {
          var code = res.body.match(/(?<={).+?(?=})/);
          if (!code || !code[0]) {
            callback("");
            return;
          }

          try {
            var decoded = JSON.parse("{" + code[0] + "}").data;
            if (!decoded) {
              callback("");
              return;
            }
            callback(normalizePlayableURL(decodeStr(htoStr(strRevers(decoded)))));
          } catch (error) {
            callback("");
          }
        })
        .catch(function () {
          callback("");
        });
      return;
    }

    var playAPIURL =
      playAPIBase + url + "&next=" + next + "&id=" + id + "&nid=" + nid;
    fetchPlayableURLByAPI(buildAbsoluteURL(playAPIURL), callback);
  });
}

function extractEpisodeURLsFromDetailBody(body) {
  var playlistGroups = extractPlayablePlaylistGroups(body);
  if (playlistGroups.length) {
    var urls = [];
    for (var groupIndex = 0; groupIndex < playlistGroups.length; groupIndex++) {
      for (var urlIndex = 0; urlIndex < playlistGroups[groupIndex].episodes.length; urlIndex++) {
        urls.push(playlistGroups[groupIndex].episodes[urlIndex].href);
      }
    }
    return urls;
  }

  var urls = [];
  var seen = {};
  var playlists = tXml.getElementsByClassName(body, "stui-content__playlist");

  for (var i = 0; i < playlists.length; i++) {
    var playlist = playlists[i];
    if (!playlist || !playlist.children) {
      continue;
    }

    for (var index = 0; index < playlist.children.length; index++) {
      var listItem = playlist.children[index];
      if (!listItem || !listItem.children || !listItem.children.length) {
        continue;
      }

      var anchor = null;
      for (var childIndex = 0; childIndex < listItem.children.length; childIndex++) {
        var child = listItem.children[childIndex];
        if (child && child.attributes && child.attributes.href) {
          anchor = child;
          break;
        }
      }
      var href = anchor && anchor.attributes ? anchor.attributes.href : "";
      if (!href) {
        continue;
      }

      href = buildURL(href);
      if (seen[href]) {
        continue;
      }

      seen[href] = true;
      urls.push(href);
    }
  }

  return urls;
}

function probePlayableURLFromPlayPage(playPageURL, callback) {
  $http
    .fetch({
      url: buildAbsoluteURL(playPageURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var config = extractPlayerConfig(res.body);
      if (!config) {
        callback("");
        return;
      }
      resolvePlayableURLByConfig(config, callback);
    })
    .catch(function () {
      callback("");
    });
}

function probeEpisodeListForPlayable(episodeURLs, index, callback) {
  if (index >= episodeURLs.length || index >= SOURCE_PROBE_EPISODE_LIMIT) {
    callback("");
    return;
  }

  probePlayableURLFromPlayPage(episodeURLs[index], function (playURL) {
    if (playURL) {
      callback(playURL);
      return;
    }
    probeEpisodeListForPlayable(episodeURLs, index + 1, callback);
  });
}

function mediaHasPlayableSource(detailURL, callback) {
  $http
    .fetch({
      url: buildAbsoluteURL(detailURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      callback(detailHasPlayableSourceTag(res.body));
    })
    .catch(function () {
      callback(false);
    });
}

function stripTags(text) {
  return String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function onlinePlaylistGroups(panel) {
  var groups = [];
  var tabs = tXml.filter([panel], function (node) {
    return nodeHasClass(node, "detail-source-tab");
  });
  var panes = tXml.filter([panel], function (node) {
    return nodeHasClass(node, "detail-source-pane");
  });

  // Keep the site's tab order even when the panes appear in a different order.
  tabs.forEach(function (tab) {
    var sid = tab.attributes["data-sid"];
    var title = nodeText(tab);
    if (!sid || !title || isUnsupportedSourceTitle(title)) return;
    var matches = panes.filter(function (pane) {
      return pane.attributes["data-sid"] === sid;
    });
    if (matches.length !== 1) return;
    var list = findFirstNodeByClass(matches[0], "stui-content__playlist");
    if (!list) return;
    var episodes = [];
    tXml.filter([list], function (node) {
      return node.tagName === "a" && node.attributes.href;
    }).forEach(function (link) {
      var href = buildURL(link.attributes.href);
      if (href.indexOf(BASE_URL + "/w/") !== 0 && href.indexOf(BASE_URL + "/play/") !== 0) return;
      episodes.push({ href: href, title: nodeText(link) || href });
    });
    if (episodes.length) groups.push({ title: title, episodes: episodes });
  });
  return groups;
}

function extractPlayablePlaylistGroups(body) {
  var groups = [];
  var html = String(body || "");
  var panel = tXml.getElementById(html, "js-online-playlist");
  if (panel) return onlinePlaylistGroups(panel);

  var blockPattern =
    /<div\b[^>]*class=["'][^"']*\b(?:stui-vodlist__head|panel-head)\b[^"']*["'][^>]*>[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>[\s\S]*?<\/div>\s*<ul\b[^>]*class=["'][^"']*\bstui-content__playlist\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi;
  var blockMatch;

  while ((blockMatch = blockPattern.exec(html)) !== null) {
    var sourceTitle = stripTags(blockMatch[1]);
    if (!sourceTitle || isUnsupportedSourceTitle(sourceTitle)) {
      continue;
    }

    var episodes = [];
    var linkPattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    var linkMatch;
    while ((linkMatch = linkPattern.exec(blockMatch[2])) !== null) {
      var href = buildURL(linkMatch[1]);
      if (!href) {
        continue;
      }

      episodes.push({
        href: href,
        title: stripTags(linkMatch[2]) || href,
      });
    }

    if (episodes.length) {
      groups.push({
        title: sourceTitle,
        episodes: episodes,
      });
    }
  }

  return groups;
}

function sourcePriority(title) {
  var text = String(title || "").toUpperCase();
  if (text.indexOf("BD") >= 0 || text.indexOf("蓝光") >= 0 || text.indexOf("藍光") >= 0) {
    return 10;
  }
  if (text.indexOf("HD5") >= 0 || text.indexOf("高清") >= 0) {
    return 20;
  }
  return 50;
}

function sortedPlayablePlaylistGroups(groups) {
  var list = [];
  for (var i = 0; i < groups.length; i++) {
    list.push({
      group: groups[i],
      index: i,
      priority: sourcePriority(groups[i].title),
    });
  }

  list.sort(function (left, right) {
    if (left.priority !== right.priority) {
      return left.priority - right.priority;
    }
    return left.index - right.index;
  });

  var sorted = [];
  for (var index = 0; index < list.length; index++) {
    sorted.push(list[index].group);
  }
  return sorted;
}

function normalizedEpisodeKey(title, index) {
  var text = String(title || "")
    .replace(/\s+/g, "")
    .trim();
  return text || "episode-" + index;
}

function encodeEpisodeSourcesPayload(sources) {
  return (
    EPISODE_CANDIDATES_PAYLOAD_PREFIX +
    encodeURIComponent(
      JSON.stringify({
        sources: sources,
      })
    )
  );
}

function parseEpisodeSourcesPayload(inputURL) {
  var value = String(inputURL || "");
  if (value.indexOf(EPISODE_CANDIDATES_PAYLOAD_PREFIX) !== 0) {
    return null;
  }

  var json = decodeURIComponent(value.substring(EPISODE_CANDIDATES_PAYLOAD_PREFIX.length));
  var payload = JSON.parse(json);
  if (!payload || !payload.sources || !payload.sources.length) {
    throw new Error("empty episode candidates payload");
  }

  return payload.sources;
}

function buildAggregatedEpisodes(playlistGroups) {
  var groups = sortedPlayablePlaylistGroups(playlistGroups);
  var buckets = [];
  var bucketByKey = {};

  for (var groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    var group = groups[groupIndex];
    for (var episodeIndex = 0; episodeIndex < group.episodes.length; episodeIndex++) {
      var episode = group.episodes[episodeIndex];
      var key = normalizedEpisodeKey(episode.title, episodeIndex);
      var bucket = bucketByKey[key];

      if (!bucket) {
        bucket = {
          key: key,
          title: episode.title || key,
          sources: [],
        };
        bucketByKey[key] = bucket;
        buckets.push(bucket);
      }

      bucket.sources.push({
        source: group.title,
        title: episode.title,
        href: episode.href,
      });
    }
  }

  var episodes = [];
  for (var index = 0; index < buckets.length; index++) {
    var item = buckets[index];
    if (!item.sources.length) {
      continue;
    }

    episodes.push(
      buildEpisodeData(
        item.sources[0].href,
        item.title,
        encodeEpisodeSourcesPayload(item.sources)
      )
    );
  }

  return episodes;
}

function mapWithConcurrency(items, limit, worker, callback) {
  limit = Math.max(1, limit || 1);

  if (!items || !items.length) {
    callback([]);
    return;
  }

  var results = new Array(items.length);
  var nextIndex = 0;
  var active = 0;
  var completed = 0;

  function checkDone() {
    if (completed >= items.length) {
      callback(results);
    }
  }

  function schedule() {
    while (active < limit && nextIndex < items.length) {
      (function (currentIndex) {
        active += 1;

        worker(items[currentIndex], currentIndex, function (result) {
          results[currentIndex] = result || null;
          active -= 1;
          completed += 1;
          checkDone();
          schedule();
        });
      })(nextIndex);

      nextIndex += 1;
    }
  }

  schedule();
}

function parseMediaCandidates(body) {
  var datas = [];
  var seen = {};
  var content = tXml.getElementsByClassName(body, "stui-vodlist__box");

  for (var index = 0; index < content.length; index++) {
    var dom = content[index];
    var title = findAllByKey(dom, "title")[0];
    var href = findAllByKey(dom, "href")[0];
    var coverURLString = findAllByKey(dom, "data-original")[0];
    var picTextNode = findFirstNodeByClass(dom, "pic-text");
    var descriptionText = nodeText(picTextNode);

    if (shouldSkipMediaByDescription(descriptionText)) {
      continue;
    }

    if (!title || !href) {
      continue;
    }

    href = buildURL(href);
    if (seen[href]) {
      continue;
    }

    seen[href] = true;
    datas.push(buildMediaData(href, coverURLString, title, descriptionText, href));
  }

  return datas;
}

function buildMediasWithPlayableProbe(inputURL, callback) {
  $http
    .fetch({
      url: buildAbsoluteURL(inputURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var candidates = parseMediaCandidates(res.body);
      if (!ENABLE_LIST_PLAYABLE_PROBE) {
        callback(candidates);
        return;
      }

      if (
        SOURCE_PROBE_MAX_CANDIDATES > 0 &&
        candidates.length > SOURCE_PROBE_MAX_CANDIDATES
      ) {
        candidates = candidates.slice(0, SOURCE_PROBE_MAX_CANDIDATES);
      }
      mapWithConcurrency(
        candidates,
        SOURCE_PROBE_CONCURRENCY,
        function (media, index, done) {
          mediaHasPlayableSource(media.detailURLString, function (ok) {
            done(ok ? media : null);
          });
        },
        function (results) {
          var datas = [];
          for (var i = 0; i < results.length; i++) {
            if (results[i]) {
              datas.push(results[i]);
            }
          }
          callback(datas);
        }
      );
    })
    .catch(function () {
      callback([]);
    });
}

// Main

function buildMedias(inputURL) {
  buildMediasWithPlayableProbe(inputURL, function (datas) {
    $next.toMedias(JSON.stringify(datas));
  });
}

function resolvePlayableCandidateFromPlayPage(playPageURL, callback) {
  $http
    .fetch({
      url: buildAbsoluteURL(playPageURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var config = extractPlayerConfig(res.body);
      if (!config || config.from === "kuake" || config.from === "uc") {
        callback(null);
        return;
      }

      resolvePlayableURLByConfig(config, function (playURL) {
        callback(playURL ? buildPlayerCandidate(playURL) : null);
      });
    })
    .catch(function () {
      callback(null);
    });
}

function resolvePlayerCandidatesFromSources(sources, index, candidates, seen, callback) {
  if (index >= sources.length) {
    callback(candidates);
    return;
  }

  var source = sources[index] || {};
  resolvePlayableCandidateFromPlayPage(source.href, function (candidate) {
    if (candidate && candidate.url && !seen[candidate.url]) {
      seen[candidate.url] = true;
      candidates.push(candidate);
    }

    resolvePlayerCandidatesFromSources(sources, index + 1, candidates, seen, callback);
  });
}

function gotoPlayCandidates(candidates) {
  var playableCandidates = (candidates || []).filter(function (candidate) {
    return candidate && candidate.url && !isUpstreamPlaybackNoticeURL(candidate.url);
  });
  var eligibleCandidates = preferCandidatesWithSufficientSignedURLTTL(playableCandidates);
  if (!eligibleCandidates.length) {
    reportPlayerUnavailable(
      playableCandidates.length
        ? "libvio: 播放地址已過期"
        : "libvio: 找不到可用的播放地址"
    );
    return;
  }

  if (typeof $next.toPlayerCandidates !== "function") {
    reportPlayerUnavailable("libvio: 需要支持候选播放地址的 Syncnext 版本");
    return;
  }

  $next.toPlayerCandidates(JSON.stringify(eligibleCandidates));
}

function Episodes(inputURL) {
  var req = {
    url: buildAbsoluteURL(inputURL),
    method: "GET",
    headers: {
      "User-Agent": UA,
      Referer: REFERER_URL,
    },
  };

  let datas = [];

  $http.fetch(req).then(function (res) {
    const status = res.statusCode;
    if (status < 200 || status >= 300) {
      $next.emptyView("libvio 分集請求失敗（HTTP " + status + "）。");
      return;
    }

    if (!detailHasPlayableSourceTag(res.body)) {
      if ($next.emptyView) {
        $next.emptyView("此資源目前僅網盤或無站內可播源，請返回選擇其他資源。");
      }
      $next.toEpisodes(JSON.stringify(datas));
      return;
    }

    var playlistGroups = extractPlayablePlaylistGroups(res.body);
    datas = buildAggregatedEpisodes(playlistGroups);

    $next.toEpisodes(JSON.stringify(datas));
  });
}

function Player(inputURL) {
  var sources = null;
  try {
    sources = parseEpisodeSourcesPayload(inputURL);
  } catch (error) {
    reportPlayerUnavailable("libvio: 播放候选资料无效");
    return;
  }

  if (sources) {
    resolvePlayerCandidatesFromSources(sources, 0, [], {}, function (candidates) {
      gotoPlayCandidates(candidates);
    });
    return;
  }

  $http
    .fetch({
      url: buildAbsoluteURL(inputURL),
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: REFERER_URL,
      },
    })
    .then(function (res) {
      var config = extractPlayerConfig(res.body);
      if (!config) {
        reportPlayerUnavailable("libvio: 读取播放器配置失败");
        return;
      }

      if (config.from === "kuake" || config.from === "uc") {
        reportPlayerUnavailable("未能支持網盤播放，請按返回");
        return;
      }

      resolvePlayableURLByConfig(config, function (playURL) {
        if (!playURL) {
          reportPlayerUnavailable("libvio: 解析播放地址失败(" + config.from + ")");
          return;
        }

        gotoPlay(playURL);
      });
    })
    .catch(function () {
      reportPlayerUnavailable("libvio: 播放页请求失败");
    });
}

function reportPlayerUnavailable(message) {
  if ($next.emptyView) {
    $next.emptyView(message);
  }
  print(message);
}

function gotoPlay(url) {
  if (isUpstreamPlaybackNoticeURL(url)) {
    reportPlayerUnavailable("libvio: 找不到可用的播放地址");
    return;
  }

  try {
    let json = {
      url: url,
      headers: {
        "User-Agent":
          UA,
        Referer: REFERER_URL,
      },
    };

    $next.toPlayerByJSON(JSON.stringify(json));
  } catch (error) {
    print("請 Syncnext 更新到 1.116 或以上版本");
    $next.toPlayer(url);
  }
}

function Search(inputURL, key) {
  buildMediasWithPlayableProbe(inputURL, function (datas) {
    $next.toSearchMedias(JSON.stringify(datas), key);
  });
}
function htoStr(_0x335e0c) {
  var _0x19492b = "";
  for (
    var _0x53a455 = 0;
    _0x53a455 < _0x335e0c.length;
    _0x53a455 = _0x53a455 + 2
  ) {
    var _0x4091f2 = _0x335e0c[_0x53a455] + _0x335e0c[_0x53a455 + 1];
    _0x4091f2 = parseInt(_0x4091f2, 16);
    _0x19492b += String.fromCharCode(_0x4091f2);
  }
  return _0x19492b;
}
function strRevers(_0x5d6b71) {
  return _0x5d6b71.split("").reverse();
}
function decodeStr(_0x267828) {
  var _0x5cd2b5 = (_0x267828.length - 7) / 2,
    _0x2191ed = _0x267828.substring(0, _0x5cd2b5),
    _0x35a256 = _0x267828.substring(_0x5cd2b5 + 7);
  return _0x2191ed + _0x35a256;
}

function startsWithHttp(str) {
  return str.startsWith("http");
}
