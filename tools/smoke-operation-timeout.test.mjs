import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const runner = path.resolve(import.meta.dirname, "../node_test_all_plugins.js");

async function runFixture(t, scenarios, requestTimeoutMs) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, method: request.method, headers: request.headers });
    const [, name, operation] = new URL(request.url, "http://fixture").pathname.split("/");
    if (operation === "ready") {
      response.setHeader("Set-Cookie", "fixture_session=ok; Path=/");
      response.end("ready");
      return;
    }
    if (operation === "media.mp4") {
      response.setHeader("Content-Type", "video/mp4");
      response.end("fixture-media");
      return;
    }
    if (request.headers.cookie !== "fixture_session=ok" || request.headers["x-fixture"] !== "operation") {
      response.writeHead(401);
      response.end("session and headers required");
      return;
    }
    const scenario = scenarios.find((item) => item.name === name);
    if (scenario?.slowBody === operation) response.write("partial");
    const delay = scenario?.delays[operation] || 0;
    const timer = setTimeout(() => response.end("operation-ready"), delay);
    response.once("close", () => clearTimeout(timer));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const root = await mkdtemp(path.join(tmpdir(), "syncnext-operation-timeout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pluginRoot = path.join(root, "plugins");
  for (const scenario of scenarios) {
    const dir = path.join(pluginRoot, "plugin_" + scenario.name);
    await mkdir(dir, { recursive: true });
    const base = origin + "/" + scenario.name;
    const timeouts = scenario.timeouts;
    await writeFile(path.join(dir, "config.json"), JSON.stringify({
      name: scenario.name,
      host: origin,
      files: ["app.js"],
      pages: [{ key: "index", url: base + "/list", javascript: "List", timeout: timeouts.list }],
      search: { url: base + "/search?q=${keyword}", javascript: "Search", timeout: timeouts.search },
      episodes: { javascript: "Episodes", timeout: timeouts.episodes },
      player: { javascript: "Player", timeout: timeouts.player },
    }));
    await writeFile(path.join(dir, "app.js"), `
function HostsProbeRequest() {
  return { url: ${JSON.stringify(base + "/ready")}, method: "GET", accept: { statusCodes: [200] } };
}
function request(url, method, callback) {
  return $http[method === "HEAD" ? "head" : "fetch"]({
    url: url, method: method, headers: { "X-Fixture": "operation" }
  }).then(function (response) {
    if (response.statusCode !== 200) throw new Error("HTTP " + response.statusCode);
    callback();
  }).catch(function (error) {
    $next.emptyView("request rejected: " + error.message);
  });
}
function media() {
  return { id: "one", title: "One", detailURLString: ${JSON.stringify(base + "/detail")} };
}
function List(url) { return request(url, "GET", function () { $next.toMedias(JSON.stringify([media()])); }); }
function Search(url, key) {
  return request(url, "GET", function () { $next.toSearchMedias(JSON.stringify([media()]), key); });
}
function Episodes(url) {
  return request(url, "GET", function () {
    $next.toEpisodes(JSON.stringify([{ title: "One", episodeDetailURL: ${JSON.stringify(base + "/media.mp4")} }]));
  });
}
function Player(url) {
  return request(${JSON.stringify(base + "/resolve")}, "HEAD", function () { $next.toPlayer(url); });
}
`);
  }
  const outputDir = path.join(root, "output");
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runner, `--plugin-root=${pluginRoot}`,
      `--output-dir=${outputDir}`, "--history-mode=latest-only", "--strict-probe",
      "--require-managed-challenge", "--smoke-fail-exit=availability",
      `--request-timeout-ms=${requestTimeoutMs}`, "--invoke-timeout-ms=5000"]);
    let log = "";
    child.stdout.on("data", (data) => { log += data; });
    child.stderr.on("data", (data) => { log += data; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, log }));
  });
  const report = JSON.parse(await readFile(path.join(outputDir, "syncnextPlugin_all_plugin_test_runs/latest.json"), "utf8"));
  return { ...result, report, requests };
}

test("declared list, search, episodes and player HTTP timeouts apply without leaking into an unconfigured operation", async (t) => {
  const timeouts = { list: 3, search: 3, episodes: 3, player: 3 };
  const result = await runFixture(t, [
    ...["list", "search", "detail", "resolve"].map((operation) => ({
      name: operation, timeouts, delays: { [operation]: 1100 },
    })),
    { name: "reset", timeouts: { ...timeouts, search: undefined }, delays: { list: 1100, search: 1100 } },
    { name: "default", timeouts: {}, delays: { list: 1100 } },
  ], 500);
  assert.equal(result.code, 1, result.log);
  for (const name of ["list", "search", "detail", "resolve"]) {
    const plugin = result.report.plugins.find((item) => item.pluginFolder === "plugin_" + name);
    assert.equal(plugin.summary.fail, 0, JSON.stringify(plugin));
    assert.equal(plugin.availability, "usable");
  }
  const reset = result.report.plugins.find((item) => item.pluginFolder === "plugin_reset");
  assert.equal(reset.cases.find((item) => item.stage === "list").ok, true);
  assert.equal(reset.cases.find((item) => item.stage === "player").ok, true);
  const failedSearch = reset.cases.find((item) => item.stage === "search");
  assert.equal(failedSearch.ok, false);
  assert.match(failedSearch.error, /request rejected:.*aborted/i);
  assert.equal(failedSearch.httpDiagnostics[0].status, 0);
  const unconfigured = result.report.plugins.find((item) => item.pluginFolder === "plugin_default");
  assert.equal(unconfigured.availability, "unavailable");
  assert.equal(unconfigured.cases.find((item) => item.stage === "list").ok, false);
  const head = result.requests.find((request) => request.url === "/resolve/resolve");
  assert.equal(head.method, "HEAD");
  assert.equal(head.headers.cookie, "fixture_session=ok");
  assert.equal(head.headers["x-fixture"], "operation");
});

test("a shorter declared HTTP timeout still fails instead of inheriting a longer global request limit", async (t) => {
  const result = await runFixture(t, [{
    name: "short", timeouts: { list: 1 }, delays: { list: 1400 },
  }], 2500);
  assert.equal(result.code, 1, result.log);
  const plugin = result.report.plugins[0];
  assert.equal(plugin.availability, "unavailable");
  const failure = plugin.cases.find((item) => item.stage === "list");
  assert.equal(failure.ok, false);
  assert.match(failure.error, /request rejected:.*aborted/i);
  assert.equal(failure.httpDiagnostics[0].status, 0);
  assert.deepEqual(result.requests.map((request) => request.url), ["/short/ready", "/short/list"]);
});

test("HTTP timeout covers the response body even after headers and partial data arrive", async (t) => {
  const result = await runFixture(t, [{
    name: "body", timeouts: { list: 1 }, slowBody: "list", delays: { list: 1600 },
  }], 3000);
  assert.equal(result.code, 1, result.log);
  const failure = result.report.plugins[0].cases.find((item) => item.stage === "list");
  assert.equal(failure.ok, false);
  assert.match(failure.error, /request rejected:.*abort/i);
  assert.equal(failure.httpDiagnostics[0].status, 0);
  assert.deepEqual(result.requests.map((request) => request.url), ["/body/ready", "/body/list"]);
});

test("the managed adapter receives the declared operation timeout and restores the default after failure", async (t) => {
  const source = await readFile(runner, "utf8");
  const entry = source.lastIndexOf("\nmain().catch(");
  assert.ok(entry > 0);
  const sandbox = { require: createRequire(runner), module: { exports: {} }, process, console,
    Buffer, URL, URLSearchParams, fetch, Headers, Request, Response, AbortController,
    setTimeout, clearTimeout, setInterval, clearInterval,
    __dirname: path.dirname(runner), __filename: runner };
  vm.runInNewContext(source.slice(0, entry) + "\nmodule.exports = { createPluginRuntime };", sandbox);
  const requests = [];
  const managed = {
    handles: () => true,
    request: async (request) => {
      requests.push(request);
      return { status: 200, body: "ready", headers: {} };
    },
    snapshot: () => ({ managed: true, status: "exercised", observed: 1, exercised: 1, failed: 0 }),
  };
  const runtime = sandbox.module.exports.createPluginRuntime({
    config: { name: "operation-timeout", host: "https://fixture.example" },
    files: [{ name: "app.js", content: `
function Read() {
  return $http.fetch({ url: "https://fixture.example/read", method: "GET" }).then(function () {
    $next.toMedias("[]");
  });
}
function Fail() { $next.emptyView("expected failure"); }
` }],
  }, { requestTimeoutMs: 500, vmLoadTimeoutMs: 1000, failOnEmptyView: true },
  { log() {}, error() {} }, managed);
  t.after(() => runtime.dispose());
  await runtime.invoke("Read", [], "medias", 2000, { timeout: 60 });
  await runtime.invoke("Read", [], "medias", 2000, { timeout: 1 });
  await runtime.invoke("Read", [], "medias", 2000);
  await assert.rejects(runtime.invoke("Fail", [], "medias", 2000, { timeout: 3 }), /expected failure/);
  await runtime.requestHTTP({ url: "https://fixture.example/bootstrap", method: "GET" });
  assert.deepEqual(requests.map((request) => request.timeoutMs), [60000, 1000, 500, 500]);
});
