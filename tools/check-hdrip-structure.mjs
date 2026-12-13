import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const hdripURL = "https://raw.githubusercontent.com/qoli/syncnextPlugin/refs/heads/main/plugin_hdrip/sources.json";

function localManifest() {
  const entries = JSON.parse(readFileSync(new URL("../plugin_hdrip/sources.json", import.meta.url), "utf8"));
  const ids = entries.map(entry => entry.id).sort();
  assert.ok(ids.length === 6 && new Set(ids).size === 6, "invalid local HD.Rip manifest");
  return { entries, ids };
}

const validText = value => typeof value === "string" && value.trim().length > 0;

async function asset(url, get) {
  const response = await get(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
  assert.equal(response.status, 200, `${url} HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export function checkLineup({ channels, defaultChannelId, groups }) {
  assert.ok(Array.isArray(channels) && channels.length && channels.every(c => validText(c.id) && validText(c.title)),
    "invalid HD.Rip channels");
  const channelIDs = channels.map(c => c.id);
  assert.equal(new Set(channelIDs).size, channelIDs.length, "duplicate HD.Rip channel");
  assert.ok(channelIDs.includes(defaultChannelId), "unknown default channel");
  assert.ok(Array.isArray(groups) && groups.length && groups.every(g =>
    validText(g.id) && validText(g.title) && Array.isArray(g.channelIds) && g.channelIds.length),
    "invalid HD.Rip groups");
  assert.equal(new Set(groups.map(g => g.id)).size, groups.length, "duplicate HD.Rip group");
  assert.deepEqual(groups.flatMap(g => g.channelIds), channelIDs, "group/channel mismatch");
  return { count: channels.length, groupCount: groups.length, defaultChannelId, channelIDs };
}

async function inspect(entry, get) {
  const configURL = new URL(`../${entry.id}/config.json`, hdripURL).href;
  assert.equal(entry.api, "syncnextPlugin://" + configURL);
  const config = JSON.parse(await asset(configURL, get));
  assert.equal(config.type, "live");
  assert.equal(config.host, "https://hd.rip");
  assert.equal(config.live?.javascript, "Channels");
  assert.equal(config.player?.javascript, "Player");
  assert.deepEqual(config.files, ["lineup.js", "app.js"]);
  assert.equal(config.cache?.schema, 1);
  // Check the published bytes before running the local, trusted code without any HTTP bridge.
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  for (const file of config.files) {
    const bytes = await asset(new URL(file, configURL).href, get);
    const local = readFileSync(new URL(`../${entry.id}/${file}`, import.meta.url));
    assert.ok(local.equals(bytes), `${file} differs from checkout`);
    assert.deepEqual(config.cache.resources[file], {
      sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
    }, `${file} cache mismatch`);
    vm.runInContext(local.toString("utf8"), context, { filename: file, timeout: 1000 });
  }
  assert.equal(typeof context.Channels, "function");
  assert.equal(typeof context.Player, "function");
  const lineup = JSON.parse(vm.runInContext("JSON.stringify(Channels())", context, { timeout: 1000 }));
  return checkLineup(lineup);
}

export function verifyStructure(report) {
  const { entries, ids } = localManifest();
  assert.equal(report.scope, "structure-only");
  assert.equal(report.playbackTested, false, "unexpected HD.Rip playback report");
  assert.deepEqual(report.plugins.map(p => p.pluginFolder).sort(), ids, "HD.Rip subscription mismatch");
  const seen = new Set();
  for (const plugin of report.plugins) {
    assert.equal(plugin.api, entries.find(e => e.id === plugin.pluginFolder).api, "unexpected subscription API");
    const list = plugin.list;
    assert.ok(list?.ok && list.count > 0 && list.groupCount > 0 && Array.isArray(list.channelIDs) &&
      list.channelIDs.length === list.count && list.channelIDs.includes(list.defaultChannelId), `${plugin.pluginFolder} incomplete HD.Rip structure`);
    for (const id of list.channelIDs) {
      assert.ok(validText(id) && !seen.has(id), "invalid or duplicate HD.Rip channel ID");
      seen.add(id);
    }
  }
  assert.equal(report.summary.channels, seen.size);
  assert.deepEqual(report.errors, []);
  assert.equal(report.summary.fail, 0);
}

export async function checkHDRip(output, get = fetch) {
  const plugins = [];
  const errors = [];
  try {
    const { entries, ids } = localManifest();
    const remote = JSON.parse(await asset(hdripURL, get));
    assert.deepEqual(remote.map(e => e.id).sort(), ids, "HD.Rip subscription mismatch");
    for (const entry of entries) {
      const plugin = { pluginFolder: entry.id, api: entry.api, list: { ok: false } };
      plugins.push(plugin);
      try {
        const row = remote.find(e => e.id === entry.id);
        assert.equal(row.api, entry.api, "unexpected subscription API");
        assert.equal(row.name, entry.name, "unexpected subscription name");
        plugin.list = { ok: true, ...await inspect(entry, get) };
      } catch (error) {
        errors.push(`${entry.id}: ${error.message}`);
      }
    }
  } catch (error) {
    errors.push(error.message);
  }
  const summary = {
    pluginsTotal: plugins.length,
    channels: plugins.reduce((n, p) => n + (p.list.count || 0), 0),
    fail: errors.length,
  };
  const report = {
    generatedAt: new Date().toISOString(),
    subscriptionsSource: hdripURL,
    scope: "structure-only",
    playbackTested: false,
    summary, plugins, errors,
  };
  if (!errors.length) {
    try {
      verifyStructure(report);
    } catch (error) {
      errors.push(error.message);
      summary.fail = errors.length;
    }
  }
  const lines = [`${report.generatedAt} HD.Rip structure only (playback not tested)`,
    ...plugins.map(p => `${p.pluginFolder} ${p.list.ok ? p.list.count + " channels, " + p.list.groupCount + " groups" : "failed"}`),
    ...errors, JSON.stringify(summary)].join("\n") + "\n";
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "latest.json"), JSON.stringify(report, null, 2) + "\n");
  for (const file of ["latest.log", "latest.summary.log"]) writeFileSync(path.join(output, file), lines);
  if (errors.length) throw new Error(errors.join("\n"));
  return report;
}

if (import.meta.main) {
  const [output] = process.argv.slice(2);
  assert.ok(output, "HD.Rip structure report directory required");
  console.log((await checkHDRip(output)).summary);
}
