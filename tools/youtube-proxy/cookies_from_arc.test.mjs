import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { netscapeCookies, readYouTubeCookies } from "./cookies_from_arc.mjs";

test("export only active, unpartitioned YouTube cookies and preserve HttpOnly", () => {
  const base = { path: "/", secure: true, expires: 200, session: false, httpOnly: false };
  const result = netscapeCookies([
    { ...base, domain: ".youtube.com", name: "SID", value: "fictional-youtube-session", httpOnly: true },
    { ...base, domain: "www.youtube.com", name: "PREF", value: "fictional-preference", session: true },
    { ...base, domain: ".google.com", name: "SID", value: "must-not-export" },
    { ...base, domain: "notyoutube.com", name: "SID", value: "must-not-export" },
    { ...base, domain: ".youtube.com", name: "expired", value: "must-not-export", expires: 50 },
    { ...base, domain: ".youtube.com", name: "partitioned", value: "must-not-export", partitionKey: {} },
  ], 100);
  assert.equal(result.count, 2);
  assert.ok(result.text.startsWith("# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t200\tSID\tfictional-youtube-session"));
  assert.ok(result.text.includes("www.youtube.com\tFALSE\t/\tTRUE\t0\tPREF"));
  assert.ok(!result.text.includes("must-not-export"));
});

async function cdpFixture(t, { existing = false, creationStatus = 200, navigationError = false, holdLoad = false,
  inventoryStatus = 200, closeOnNavigate = false } = {}) {
  const state = {
    targets: [{ type: "page", url: "https://example.com/", webSocketDebuggerUrl: "ws://fixture/other" }],
    requests: [], commands: [], cookiesRead: false, loadFinished: false,
  };
  const youtube = { type: "page", url: "https://www.youtube.com/", webSocketDebuggerUrl: "ws://fixture/youtube" };
  if (existing) state.targets.push(youtube);
  const server = createServer((request, response) => {
    state.requests.push({ method: request.method, url: request.url });
    if (request.url === "/json/list") {
      response.writeHead(inventoryStatus, { "Content-Type": "application/json" });
      response.end(JSON.stringify(state.targets));
    } else if (request.method === "PUT" && request.url === "/json/new?about:blank") {
      response.writeHead(creationStatus, { "Content-Type": "application/json" });
      const target = { ...youtube, url: "about:blank" };
      if (creationStatus === 200) state.targets.push(target);
      response.end(JSON.stringify(target));
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }));
  let navigated;
  state.navigationStarted = new Promise(resolve => { navigated = resolve; });
  class Socket extends EventTarget {
    constructor(url) {
      super();
      assert.equal(url, youtube.webSocketDebuggerUrl);
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(raw) {
      const { id, method, params } = JSON.parse(raw);
      state.commands.push({ method, params });
      queueMicrotask(() => {
        const reply = result => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }));
        if (method === "Page.enable") reply({});
        else if (method === "Page.navigate") {
          assert.equal(params.url, "https://www.youtube.com/");
          navigated();
          if (closeOnNavigate) { this.close(); return; }
          reply(navigationError ? { errorText: "net::ERR_FAILED" } : { frameId: "fixture-frame", loaderId: "fixture-loader" });
          if (navigationError) return;
          state.targets.at(-1).url = params.url;
          state.finishLoad = () => {
            state.loadFinished = true;
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ method: "Page.loadEventFired", params: {} }) }));
          };
          if (!holdLoad) state.finishLoad();
        } else if (method === "Network.getCookies") {
          assert.deepEqual(params.urls, ["https://www.youtube.com/", "https://youtube.com/"]);
          state.cookiesRead = true;
          reply({ cookies: [{ domain: ".youtube.com", name: "LOGIN_INFO", value: "fictional-fresh-login" }] });
        } else assert.fail("Unexpected CDP command: " + method);
      });
    }
    close() { this.dispatchEvent(new Event("close")); }
  }
  return { state, Socket, endpoint: "http://127.0.0.1:" + server.address().port };
}

test("reuse an existing YouTube page without opening or navigating any tab", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { existing: true });
  const result = await readYouTubeCookies(endpoint, Socket);
  assert.equal(result.tabCreated, false);
  assert.equal(result.cookies[0].value, "fictional-fresh-login");
  assert.deepEqual(state.requests, [{ method: "GET", url: "/json/list" }]);
  assert.deepEqual(state.commands.map(c => c.method), ["Network.getCookies"]);
});

test("a missing YouTube tab is opened once and cookies wait for its page load", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { holdLoad: true });
  const pending = readYouTubeCookies(endpoint, Socket);
  await state.navigationStarted;
  assert.equal(state.cookiesRead, false);
  assert.equal(state.loadFinished, false);
  state.finishLoad();
  const result = await pending;
  assert.equal(result.tabCreated, true);
  assert.equal(state.cookiesRead, true);
  assert.equal(state.targets[0].url, "https://example.com/");
  assert.deepEqual(state.requests, [{ method: "GET", url: "/json/list" }, { method: "PUT", url: "/json/new?about:blank" }]);
  assert.deepEqual(state.commands.map(c => c.method), ["Page.enable", "Page.navigate", "Network.getCookies"]);
  const again = await readYouTubeCookies(endpoint, Socket);
  assert.equal(again.tabCreated, false);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 1);
});

test("a fast load event arriving before navigation acknowledgement is retained", async t => {
  const { Socket, endpoint } = await cdpFixture(t);
  class FastSocket extends Socket {
    dispatchEvent(event) {
      if (event.type === "message") {
        const data = JSON.parse(event.data);
        if (data.result?.loaderId) {
          super.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ method: "Page.loadEventFired" }) }));
        }
      }
      return super.dispatchEvent(event);
    }
  }
  const result = await readYouTubeCookies(endpoint, FastSocket);
  assert.equal(result.tabCreated, true);
});

test("creation failure reports the cause without trying another API or tab", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { creationStatus: 403 });
  await assert.rejects(readYouTubeCookies(endpoint, Socket), /youtube_tab_creation_failed/);
  assert.equal(state.requests.length, 2);
  assert.equal(state.commands.length, 0);
  assert.equal(state.targets.length, 1);
});

test("navigation failure does not read stale cookies or create another tab", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { navigationError: true });
  await assert.rejects(readYouTubeCookies(endpoint, Socket), /youtube_tab_navigation_failed/);
  assert.equal(state.cookiesRead, false);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 1);
});

test("a CDP disconnect during navigation rejects the pending page load", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { closeOnNavigate: true });
  await assert.rejects(readYouTubeCookies(endpoint, Socket), /arc_cdp_connection_closed/);
  assert.equal(state.cookiesRead, false);
});

test("an unavailable CDP inventory does not open a browser or substitute cookies", async t => {
  const { state, Socket, endpoint } = await cdpFixture(t, { inventoryStatus: 503 });
  await assert.rejects(readYouTubeCookies(endpoint, Socket), /arc_cdp_inventory_failed/);
  assert.deepEqual(state.requests, [{ method: "GET", url: "/json/list" }]);
  assert.equal(state.commands.length, 0);
});
