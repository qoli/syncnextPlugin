#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const harnessRoot = path.resolve(process.env.SYNCNEXT_CHALLENGE_HARNESS || path.join(repositoryRoot, "../Syncnext"));
const outputRoot = path.join(homedir(), "Library/Logs/SyncnextPluginSmoke");
const cacheRoot = path.join(homedir(), "Library/Caches/SyncnextPluginSmoke");
const coreRoot = path.join(cacheRoot, "challenge-core");
const targetsPath = path.join(harnessRoot, "Tests/ChallengeCanary/targets.json");
const swift = process.env.SYNCNEXT_CHALLENGE_SWIFT || path.join(
  homedir(), "Library/Developer/Toolchains/swift-6.4.1-RELEASE.xctoolchain/usr/bin/swift"
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repositoryRoot, stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal || result.status})`);
}

const primaryURL = "https://raw.githubusercontent.com/qoli/syncnext-api/refs/heads/main/sourcesv3.json";
const hdripURL = "https://raw.githubusercontent.com/qoli/syncnextPlugin/refs/heads/main/plugin_hdrip/sources.json";

const smokeArgs = [
  path.join(repositoryRoot, "node_test_all_plugins.js"),
  "--discovery=subscriptions",
  "--history-mode=latest-only",
  "--strict-probe",
  `--media-probe-x25519-origins=${[
    "https://cdn.yzzy31-play.com",
    "https://cdn.yzzy30-play.com",
    "https://cdn.vvvip-plays33.cc",
    "https://svip.yzzy33-play.vip",
    "https://player.yzzy37-play.vip",
    "https://cdn.yzzyvip-29.com",
    "https://akua.girigirilove.com",
    "https://vip.dytt-network.com",
    "https://vip.dytt-tvs.com",
    "https://vip.dytt-kan.com",
    "https://svip.ryiplay18.com",
    "https://play.dyttzyv.com",
    "https://v.lzcdn31.com",
  ].join(",")}`,
  "--plugin-http-x25519-origins=https://bg.girigirilove.com,https://m3u8.girigirilove.com",
  "--smoke-fail-exit=soft",
  `--challenge-adapter-module=${path.join(harnessRoot, "Tools/challenge-smoke/adapter.mjs")}`,
  `--challenge-core-wasm=${path.join(coreRoot, "plugin-challenge-core-cli.wasm")}`,
  `--challenge-calculator-wasm=${path.join(coreRoot, "safeline-calculator.wasm")}`,
  `--challenge-targets-file=${targetsPath}`,
  "--require-managed-challenge",
];

function checkHDRip(report) {
  const expected = JSON.parse(readFileSync(path.join(repositoryRoot, "plugin_hdrip/sources.json"), "utf8"));
  const folders = expected.map(entry => entry.id).sort();
  assert.ok(folders.length && new Set(folders).size === folders.length, "invalid local HD.Rip manifest");
  assert.deepEqual(report.plugins.map(plugin => plugin.pluginFolder).sort(), folders, "HD.Rip subscription mismatch");
  for (const plugin of report.plugins) {
    assert.equal(plugin.api, expected.find(entry => entry.id === plugin.pluginFolder).api,
      `${plugin.pluginFolder} unexpected subscription API`);
    const players = plugin.cases.filter(item => item.stage === "player");
    const ids = new Set(players.map(item => item.channelID).filter(Boolean));
    assert.ok(plugin.list.ok && plugin.list.count > 0 && players.length === plugin.list.count &&
      ids.size === players.length, `${plugin.pluginFolder} incomplete live channel coverage`);
  }
}

export function runSubscriptions(outputDir, execute = run) {
  const failures = [];
  for (const [url, folder] of [
    [primaryURL, "syncnextPlugin_all_plugin_test_runs"],
    [hdripURL, "syncnextPlugin_hdrip_test_runs"],
  ]) {
    try {
      const started = Date.now();
      execute(process.execPath, [...smokeArgs, `--subscriptions-url=${url}`,
        `--output-dir=${outputDir}`, `--output-folder=${folder}`]);
      const report = JSON.parse(readFileSync(path.join(outputDir, folder, "latest.json"), "utf8"));
      const generated = Date.parse(report.generatedAt);
      assert.ok(generated >= started && generated <= Date.now(), "stale or invalid report timestamp");
      assert.equal(report.subscriptionsSource, url, "unexpected subscription source");
      assert.ok(report.plugins.length > 0 && report.summary.pluginsTotal === report.plugins.length,
        "missing or incomplete plugin report");
      if (url === hdripURL) checkHDRip(report);
    } catch (error) {
      // A broken manifest must not suppress the other subscription run.
      failures.push(`${folder}: ${error.message}`);
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

if (import.meta.main) {
  mkdirSync(outputRoot, { recursive: true });
  mkdirSync(cacheRoot, { recursive: true });
  console.log(`[local-smoke] node=${process.version} harness=${harnessRoot}`);

  run("/bin/bash", [path.join(harnessRoot, "Scripts/build_challenge_canary_core.sh"), coreRoot], {
    env: {
      ...process.env,
      SYNCNEXT_CHALLENGE_NODE: process.execPath,
      SYNCNEXT_CHALLENGE_SWIFT: swift,
      SYNCNEXT_CHALLENGE_SWIFT_SDK: process.env.SYNCNEXT_CHALLENGE_SWIFT_SDK || "swift-6.4.1-RELEASE_wasm",
      SYNCNEXT_CHALLENGE_BUILD_ROOT: path.join(cacheRoot, "build"),
    },
  });
  run(process.execPath, [
    path.join(harnessRoot, "Tools/challenge-canary/discover.mjs"),
    repositoryRoot,
    targetsPath,
    path.join(outputRoot, "managed-targets.json"),
  ]);
  runSubscriptions(outputRoot);
}
