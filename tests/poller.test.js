import test from "node:test";
import assert from "node:assert/strict";
import { QuotaPoller } from "../mods/quota-tabs/poller.js";
import { DEFAULT_TTL_MS, SNAPSHOT_KEY } from "../mods/quota-tabs/model.js";

function makeHarness(overrides = {}) {
  const store = new Map();
  const notifications = [];
  const calls = [];
  let nowMs = 1_000_000;
  let visible = true;
  let panelOpen = false;
  let openAgents = [];
  let openPanes = [];
  let options = { quota_alerts: false };

  const poller = new QuotaPoller({
    agents: () => openAgents,
    panes: () => openPanes,
    home: () => "/home/test",
    appHome: () => "/home/test/.config/herdr-app",
    platform: () => "linux",
    readTextFile: async () => null,
    getShared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    notify: (n) => notifications.push(n),
    layoutOptions: () => options,
    isWindowVisible: () => visible,
    isPanelVisible: () => panelOpen,
    now: () => nowMs,
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      if (overrides.exec) return overrides.exec(cmd, args, calls.length);
      return {
        code: 0,
        stdout: JSON.stringify([
          { provider: "codex", windows: [{ label: "5h", remainingPercent: 80, resetAt: 100_000 }] },
        ]),
        stderr: "",
      };
    },
  });

  return {
    poller,
    store,
    calls,
    notifications,
    advance: (ms) => { nowMs += ms; },
    setVisible: (v) => { visible = v; },
    setPanelOpen: (v) => { panelOpen = v; },
    setAgents: (a) => { openAgents = a; },
    setPanes: (p) => { openPanes = p; },
    setOptions: (o) => { options = o; },
  };
}

test("poller skips fetch when no supported agent is open and panel is closed", async () => {
  const h = makeHarness();
  h.setPanes([{ pane: "p1", terminal: "t1", program: { key: "shell" } }]);
  const didFetch = await h.poller.tick();
  assert.equal(didFetch, false);
  assert.equal(h.calls.length, 0);
});

test("poller fetches when supported agent opens and respects TTL", async () => {
  const h = makeHarness();
  h.setPanes([{ pane: "p1", terminal: "t1", program: { key: "codex" } }]);

  assert.equal(await h.poller.tick(), true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.store.get(SNAPSHOT_KEY).records.codex.windows[0].remainingPercent, 80);

  // Within TTL: skipped.
  h.advance(DEFAULT_TTL_MS - 10_000);
  assert.equal(await h.poller.tick(), false);
  assert.equal(h.calls.length, 1);

  // Hidden window: skipped even past TTL.
  h.advance(20_000);
  h.setVisible(false);
  assert.equal(await h.poller.tick(), false);
  assert.equal(h.calls.length, 1);

  // Visible again past TTL: fetches.
  h.setVisible(true);
  assert.equal(await h.poller.tick(), true);
  assert.equal(h.calls.length, 2);
});

test("poller triggers immediate fetch for newly opened provider without cached entry", async () => {
  const h = makeHarness();
  h.setPanes([{ pane: "p1", terminal: "t1", program: { key: "codex" } }]);
  await h.poller.tick();
  assert.equal(h.calls.length, 1);

  h.setPanes([
    { pane: "p1", terminal: "t1", program: { key: "codex" } },
    { pane: "p2", terminal: "t2", program: { key: "claude" } },
  ]);
  assert.equal(await h.poller.tick(), true);
  assert.equal(h.calls.length, 2);
});

test("poller falls back across binary candidates on ENOENT", async () => {
  const h = makeHarness({
    exec: async (cmd) => {
      if (cmd === "quota-cli") throw new Error("ENOENT: No such file or directory");
      return {
        code: 0,
        stdout: JSON.stringify([{ provider: "codex", windows: [{ label: "5h", remainingPercent: 90, resetAt: null }] }]),
        stderr: "",
      };
    },
  });
  h.setPanelOpen(true);

  assert.equal(await h.poller.refresh({ force: true }), true);
  assert.equal(h.calls[0][0], "quota-cli");
  assert.equal(h.calls[1][0], "/home/test/.local/bin/quota-cli");
  assert.equal(h.store.get(SNAPSHOT_KEY).records.codex.windows[0].remainingPercent, 90);

  // Second fetch uses cached resolved binary directly.
  await h.poller.refresh({ force: true });
  assert.equal(h.calls[2][0], "/home/test/.local/bin/quota-cli");
});

test("poller emits low-quota alerts only when quota_alerts option is enabled", async () => {
  const h = makeHarness({
    exec: async () => ({
      code: 0,
      stdout: JSON.stringify([{ provider: "codex", windows: [{ label: "5h", remainingPercent: 15, resetAt: 2000 }] }]),
      stderr: "",
    }),
  });
  h.setPanes([{ pane: "p1", terminal: "t1", program: { key: "codex" } }]);

  await h.poller.refresh({ force: true });
  assert.equal(h.notifications.length, 0);

  h.setOptions({ quota_alerts: true });
  await h.poller.refresh({ force: true });
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].level, "warning");

  // Duplicate alert suppressed.
  await h.poller.refresh({ force: true });
  assert.equal(h.notifications.length, 1);
});

test("poller queues single rerun when forced while busy and sanitizes stale busy flag", async () => {
  let release;
  let count = 0;
  const h = makeHarness({
    exec: async () => {
      count += 1;
      if (count === 1) {
        await new Promise((r) => { release = r; });
      }
      return { code: 0, stdout: "[]", stderr: "" };
    },
  });

  h.store.set(SNAPSHOT_KEY, { records: {}, providerErrors: {}, updatedAt: null, busy: true, error: null });
  h.poller.sanitizeInitialState();
  assert.equal(h.store.get(SNAPSHOT_KEY).busy, false);

  const first = h.poller.refresh({ force: true });
  await new Promise((r) => setTimeout(r, 10));
  const second = h.poller.refresh({ force: true });
  assert.equal(await second, false);
  release();
  await first;
  assert.equal(count, 2);
  assert.equal(h.store.get(SNAPSHOT_KEY).busy, false);
});

test("poller passes local.json env via /usr/bin/env and falls back on code 127", async () => {
  const store = new Map();
  const calls = [];
  const poller = new QuotaPoller({
    agents: () => [],
    panes: () => [{ pane: "p1", terminal: "t1", program: { key: "codex" } }],
    home: () => "/home/test",
    appHome: () => "/home/test/.config/herdr-app",
    platform: () => "linux",
    readTextFile: async () => JSON.stringify({
      env: {
        http_proxy: "http://127.0.0.1:12450",
        "bad-key": "ignored",
      },
    }),
    getShared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    isWindowVisible: () => true,
    isPanelVisible: () => false,
    now: () => 2_000_000,
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      if (args.includes("quota-cli")) {
        return { code: 127, stdout: "", stderr: "env: 'quota-cli': No such file or directory" };
      }
      return {
        code: 0,
        stdout: JSON.stringify([{ provider: "codex", windows: [{ label: "5h", remainingPercent: 77, resetAt: null }] }]),
        stderr: "",
      };
    },
  });

  assert.equal(await poller.refresh({ force: true }), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "/usr/bin/env");
  assert.deepEqual(calls[0][1], ["http_proxy=http://127.0.0.1:12450", "quota-cli", "usage", "--json"]);
  assert.equal(calls[1][0], "/usr/bin/env");
  assert.deepEqual(calls[1][1], ["http_proxy=http://127.0.0.1:12450", "/home/test/.local/bin/quota-cli", "usage", "--json"]);
  assert.equal(store.get(SNAPSHOT_KEY).records.codex.windows[0].remainingPercent, 77);
});

test("poller respects sanitizeOnInit: false so fallback panel does not clobber active busy flag", () => {
  const store = new Map([
    [SNAPSHOT_KEY, { records: {}, providerErrors: {}, updatedAt: null, busy: true, error: null }],
  ]);
  new QuotaPoller({
    agents: () => [],
    panes: () => [],
    getShared: (k) => store.get(k),
    setShared: (k, v) => store.set(k, v),
    sanitizeOnInit: false,
  });
  assert.equal(store.get(SNAPSHOT_KEY).busy, true);
});
