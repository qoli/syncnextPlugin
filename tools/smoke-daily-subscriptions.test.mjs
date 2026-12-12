import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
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
    const folder = value("output-folder");
    const source = value("subscriptions-url");
    calls.push({ folder, source, args });
    const plugins = folder === hdrip ? entries.map(entry => ({
      pluginFolder: entry.id,
      api: entry.api,
      list: { ok: true, count: 2 },
      cases: [
        { stage: "list", ok: true },
        { stage: "player", channelID: "1", ok: true },
        { stage: "player", channelID: "2", ok: false },
      ],
    })) : [{ pluginFolder: "plugin_viutv" }];
    const report = { generatedAt: new Date().toISOString(), subscriptionsSource: source, plugins };
    edit(folder, report);
    report.summary = { pluginsTotal: report.plugins.length };
    const dir = path.join(value("output-dir"), folder);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "latest.json"), JSON.stringify(report));
  }
  return { calls, run: () => runSubscriptions(root, execute) };
}

test("daily runs both public manifests without filters and retains failed player cases", t => {
  const { run, calls } = fixture(t);
  run();
  assert.deepEqual(calls.map(({ folder, source }) => [folder, source]), [
    [main, "https://raw.githubusercontent.com/qoli/syncnext-api/refs/heads/main/sourcesv3.json"],
    [hdrip, "https://raw.githubusercontent.com/qoli/syncnextPlugin/refs/heads/main/plugin_hdrip/sources.json"],
  ]);
  for (const { args } of calls) {
    for (const flag of ["--strict-probe", "--require-managed-challenge", "--discovery=subscriptions",
      "--smoke-fail-exit=soft", "--history-mode=latest-only"]) assert.ok(args.includes(flag), flag);
    assert.ok(!args.some(arg => /^--(only|exclude|max-plugins|live-channel-ids|no-probe)(=|$)/.test(arg)));
  }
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
  ["missing player", r => r.plugins[0].cases.pop(), /incomplete live channel/],
  ["duplicate channel", r => { r.plugins[0].cases[2].channelID = "1"; }, /incomplete live channel/],
]) {
  test(`daily rejects HD.Rip ${name} even with soft exit`, t => {
    const { run } = fixture(t, (folder, report) => { if (folder === hdrip) edit(report); });
    assert.throws(run, error);
  });
}
