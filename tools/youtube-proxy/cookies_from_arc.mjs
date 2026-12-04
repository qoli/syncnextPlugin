#!/usr/bin/env node
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function netscapeCookies(cookies, now = Date.now() / 1000) {
  const selected = cookies.filter(cookie => {
    const domain = cookie.domain.replace(/^\./, "").toLowerCase();
    return (domain === "youtube.com" || domain.endsWith(".youtube.com"))
      && !cookie.partitionKey && (cookie.session || cookie.expires <= 0 || cookie.expires > now);
  });
  const lines = selected.map(cookie => {
    const domain = (cookie.httpOnly ? "#HttpOnly_" : "") + cookie.domain;
    return [domain, cookie.domain.startsWith(".") ? "TRUE" : "FALSE", cookie.path,
      cookie.secure ? "TRUE" : "FALSE", cookie.session || cookie.expires <= 0 ? "0" : String(Math.floor(cookie.expires)),
      cookie.name, cookie.value].join("\t");
  });
  return { text: "# Netscape HTTP Cookie File\n" + lines.join("\n") + "\n", count: selected.length };
}

async function cookieRequest(socketURL, navigate, Socket) {
  const socket = new Socket(socketURL);
  const pending = new Map();
  let nextID = 0;
  let loaded;
  const fail = code => {
    for (const request of pending.values()) request.reject(new Error(code));
    pending.clear();
    loaded?.reject(new Error(code));
  };
  socket.addEventListener("error", () => fail("arc_cdp_connection_failed"));
  socket.addEventListener("close", () => fail("arc_cdp_connection_closed"));
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Page.loadEventFired") {
      loaded?.resolve();
      loaded = undefined;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(request.errorCode));
    else request.resolve(message.result);
  });
  const command = (method, params, errorCode) => new Promise((resolve, reject) => {
    const id = ++nextID;
    pending.set(id, { resolve, reject, errorCode });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("arc_cdp_connection_failed")), { once: true });
      socket.addEventListener("close", () => reject(new Error("arc_cdp_connection_closed")), { once: true });
    });
    if (navigate) {
      await command("Page.enable", {}, "youtube_tab_navigation_failed");
      const pageLoaded = new Promise((resolve, reject) => { loaded = { resolve, reject }; });
      const navigation = command("Page.navigate", { url: "https://www.youtube.com/" }, "youtube_tab_navigation_failed")
        .then(result => { if (result.errorText || result.isDownload) throw new Error("youtube_tab_navigation_failed"); });
      await Promise.all([navigation, pageLoaded]);
    }
    const result = await command("Network.getCookies", {
      urls: ["https://www.youtube.com/", "https://youtube.com/"],
    }, "youtube_cookie_request_failed");
    return result.cookies;
  } finally { socket.close(); }
}

export async function readYouTubeCookies(endpoint, Socket = WebSocket) {
  const response = await fetch(new URL("/json/list", endpoint));
  if (!response.ok) throw new Error("arc_cdp_inventory_failed");
  const targets = await response.json();
  let target = targets.find(item => {
    try { return item.type === "page" && new URL(item.url).hostname === "www.youtube.com"; }
    catch { return false; }
  });
  const tabCreated = !target;
  if (tabCreated) {
    // Navigate only after enabling load events so a fast page cannot race the
    // listener. Keep this tab for login and reuse on later Cookie refreshes.
    const created = await fetch(new URL("/json/new?about:blank", endpoint), { method: "PUT" });
    if (!created.ok) throw new Error("youtube_tab_creation_failed");
    target = await created.json();
  }
  if (!target?.webSocketDebuggerUrl) {
    throw new Error(tabCreated ? "youtube_tab_creation_failed" : "arc_cdp_connection_failed");
  }
  return { cookies: await cookieRequest(target.webSocketDebuggerUrl, tabCreated, Socket), tabCreated };
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
  if (args.includes("--help")) {
    console.log("Usage: node cookies_from_arc.mjs --output /private/path/youtube.cookies.txt [--cdp-url http://localhost:9222]");
    return;
  }
  const output = value("--output");
  if (!output) throw new Error("missing_private_output_path");
  const endpoint = value("--cdp-url") || "http://localhost:9222";
  const { cookies, tabCreated } = await readYouTubeCookies(endpoint);
  const result = netscapeCookies(cookies);
  if (!result.count) throw new Error("youtube_cookies_unavailable");
  const filename = path.resolve(output);
  await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = filename + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, result.text, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(JSON.stringify({ exported: result.count, domains: "youtube.com only", path: filename, tabCreated }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    const known = new Set(["arc_cdp_inventory_failed", "arc_cdp_connection_failed", "arc_cdp_connection_closed",
      "youtube_cookie_request_failed", "youtube_tab_creation_failed", "youtube_tab_navigation_failed", "youtube_cookies_unavailable"]);
    console.error(JSON.stringify({ error: known.has(error.message) ? error.message : "arc_cdp_connection_failed" }));
    process.exitCode = 1;
  });
}
