import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkHDRip, checkLineup, hdripURL } from "./check-hdrip-structure.mjs";
import { runSubscriptions } from "./run-subscription-smoke.mjs";

const main = "syncnextPlugin_all_plugin_test_runs";
const hdrip = "syncnextPlugin_hdrip_test_runs";
const entries = JSON.parse(readFileSync(new URL("../plugin_hdrip/sources.json", import.meta.url), "utf8"));

function fixture(t, edit = () => {}) {
  const root = mkdtempSync(path.join(tmpdir(), "syncnext-daily-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  function execute(command, args) {
    const value = key => args.find(arg => arg.startsWith(`--${key}=`)).slice(key.length + 3);
    const structure = path.basename(args[0]) === "check-hdrip-structure.mjs";
    const folder = structure ? path.basename(args[1]) : value("output-folder");
    const source = structure ? hdripURL : value("subscriptions-url");
    calls.push({ folder, source, args });
    const plugins = structure ? entries.map((entry, i) => ({
      pluginFolder: entry.id,
      api: entry.api,
      list: { ok: true, groupCount: 1, count: 1, channelIDs: [String(i)], defaultChannelId: String(i) },
    })) : [{ pluginFolder: "plugin_viutv" }];
    const report = { generatedAt: new Date().toISOString(), subscriptionsSource: source, plugins,
      summary: { pluginsTotal: plugins.length } };
    if (structure) {
      Object.assign(report, { scope: "structure-only", playbackTested: false, errors: [] });
      Object.assign(report.summary, { channels: plugins.length, fail: 0 });
    }
    edit(folder, report);
    report.summary.pluginsTotal = report.plugins.length;
    const dir = structure ? args[1] : path.join(value("output-dir"), folder);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "latest.json"), JSON.stringify(report));
  }
  return { calls, run: () => runSubscriptions(root, execute) };
}

test("daily keeps strict primary probes and sends only HD.Rip to the structure checker", t => {
  const { run, calls } = fixture(t);
  run();
  assert.deepEqual(calls.map(({ folder, source }) => [folder, source]), [
    [main, "https://raw.githubusercontent.com/qoli/syncnext-api/refs/heads/main/sourcesv3.json"],
    [hdrip, "https://raw.githubusercontent.com/qoli/syncnextPlugin/refs/heads/main/plugin_hdrip/sources.json"],
  ]);
  assert.equal(path.basename(calls[1].args[0]), "check-hdrip-structure.mjs");
  assert.equal(calls[1].args.length, 2);
  const { args } = calls[0];
  for (const flag of ["--strict-probe", "--require-managed-challenge", "--discovery=subscriptions",
    "--smoke-fail-exit=soft", "--history-mode=latest-only"]) assert.ok(args.includes(flag), flag);
  assert.ok(!args.some(arg => /^--(only|exclude|max-plugins|live-channel-ids|no-probe)(=|$)/.test(arg)));
});

test("a failed primary discovery still runs HD.Rip and fails the daily task", t => {
  const { run, calls } = fixture(t, folder => {
    if (folder === main) throw new Error("manifest download failed");
  });
  assert.throws(run, /manifest download failed/);
  assert.deepEqual(calls.map(call => call.folder), [main, hdrip]);
});

for (const [name, edit, error] of [
  ["stale report", r => { r.generatedAt = "2020-01-01T00:00:00Z"; }, /timestamp/],
  ["wrong source", r => { r.subscriptionsSource = "wrong"; }, /unexpected subscription source/],
  ["wrong plugin URL", r => { r.plugins[0].api = "wrong"; }, /unexpected subscription API/],
  ["missing entry", r => r.plugins.pop(), /subscription mismatch/],
  ["duplicate entry", r => { r.plugins[1] = r.plugins[0]; }, /subscription mismatch/],
  ["playback report", r => { r.playbackTested = true; }, /unexpected HD.Rip playback report/],
  ["missing channel", r => { r.plugins[0].list.channelIDs = []; }, /incomplete HD.Rip structure/],
  ["duplicate channel", r => { r.plugins[1].list = r.plugins[0].list; }, /duplicate HD.Rip channel/],
]) {
  test(`daily rejects HD.Rip ${name} even with soft exit`, t => {
    const { run } = fixture(t, (folder, report) => { if (folder === hdrip) edit(report); });
    assert.throws(run, error);
  });
}

test("structure check reads only static files and never signs a stream", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "syncnext-structure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const requests = [];
  const local = url => {
    requests.push(url);
    const base = new URL("../", hdripURL).href;
    assert.ok(url.startsWith(base));
    return new Response(readFileSync(new URL("../" + url.slice(base.length), import.meta.url)));
  };
  const report = await checkHDRip(dir, local);
  assert.equal(requests.length, 1 + 3 * entries.length);
  assert.equal(report.summary.channels, 299);
  assert.equal(report.playbackTested, false);
  assert.ok(report.plugins.every(p => p.list.ok && !p.cases));
  const corrupt = url => {
    if (!url.endsWith("/plugin_hdrip/config.json")) return local(url);
    const config = JSON.parse(readFileSync(new URL("../plugin_hdrip/config.json", import.meta.url)));
    config.cache.resources["app.js"].bytes++;
    return Response.json(config);
  };
  await assert.rejects(checkHDRip(dir, corrupt), /app.js cache mismatch/);
  const failed = JSON.parse(readFileSync(path.join(dir, "latest.json")));
  assert.equal(failed.summary.fail, 1);
  assert.equal(failed.plugins.filter(p => p.list.ok).length, 5);
});

test("HD.Rip rejects invalid defaults, groups and duplicated membership", () => {
  const lineup = { channels: [{ id: "1", title: "A" }], defaultChannelId: "1",
    groups: [{ id: "a", title: "G", channelIds: ["1"] }] };
  assert.throws(() => checkLineup({ ...lineup, defaultChannelId: "2" }), /unknown default/);
  assert.throws(() => checkLineup({ ...lineup, groups: [] }), /invalid HD.Rip groups/);
  lineup.groups[0].channelIds.push("1");
  assert.throws(() => checkLineup(lineup), /group.channel mismatch/);
});
