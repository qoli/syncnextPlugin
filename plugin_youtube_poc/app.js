"user script";

function requestJSON(url, receive) {
  $http.fetch({url: url, method: "GET", headers: {}}).then(function (response) {
    if (response.statusCode !== 200) {
      $next.emptyView("YouTube Mac 代理回應 HTTP " + response.statusCode);
      return;
    }
    receive(JSON.parse(response.body));
  }).catch(function () {
    $next.emptyView("YouTube Mac 代理請求失敗");
  });
}

function Medias(inputURL) {
  requestJSON(inputURL, function (result) {
    $next.toMedias(JSON.stringify(result));
  });
}

function Search(inputURL, pluginKey) {
  requestJSON(inputURL, function (result) {
    $next.toSearchMedias(JSON.stringify(result), pluginKey);
  });
}

function Episodes(inputURL) {
  requestJSON(inputURL, function (result) {
    $next.toEpisodes(JSON.stringify(result));
  });
}

function Player(inputURL) {
  requestJSON(inputURL, function (result) {
    $next.toPlayerByJSON(JSON.stringify(result));
  });
}
