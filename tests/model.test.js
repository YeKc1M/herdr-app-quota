import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TTL_MS,
  PROVIDERS,
  binaryCandidates,
  collectLowQuotaAlerts,
  compactToken,
  isSnapshotStale,
  lowestPercent,
  mergeSnapshot,
  openAgentsByProvider,
  parseQuotaCliOutput,
  percentBand,
  providerForAgentKind,
  providerForHerdrItem,
  relativeReset,
  spaceQuotaProvider,
  usageDetail,
  windowTagWidth,
} from "../mods/quota-tabs/model.js";

test("providerForAgentKind maps all supported kinds and excludes gemini", () => {
  assert.equal(providerForAgentKind("claude"), "claude");
  assert.equal(providerForAgentKind("claude-code"), "claude");
  assert.equal(providerForAgentKind("Anthropic"), "claude");
  assert.equal(providerForAgentKind("codex"), "codex");
  assert.equal(providerForAgentKind("cursor"), "cursor");
  assert.equal(providerForAgentKind("cursor-agent"), "cursor");
  assert.equal(providerForAgentKind("agy"), "antigravity");
  assert.equal(providerForAgentKind("antigravity"), "antigravity");
  assert.equal(providerForAgentKind("antigravity-cli"), "antigravity");
  assert.equal(providerForAgentKind("grok"), "grok");
  assert.equal(providerForAgentKind("kiro"), "kiro");
  assert.equal(providerForAgentKind("kiro-cli"), "kiro");
  assert.equal(providerForAgentKind("kimi"), "kimi");
  assert.equal(providerForAgentKind("kimi-code"), "kimi");
  assert.equal(providerForAgentKind("Kimi Code"), "kimi");
  assert.equal(providerForAgentKind("opencode"), "opencode-go");
  assert.equal(providerForAgentKind("opencode-go"), "opencode-go");

  assert.equal(providerForAgentKind("gemini"), null);
  assert.equal(providerForAgentKind("bash"), null);
  assert.equal(providerForAgentKind(""), null);
  assert.equal(providerForAgentKind(null), null);
});

test("providerForHerdrItem checks program.key, app, then program.name", () => {
  assert.equal(providerForHerdrItem({ program: { key: "kimi-code", name: "Kimi" }, app: null }), "kimi");
  assert.equal(providerForHerdrItem({ program: { key: "agent", name: "Agent" }, app: "claude-code" }), "claude");
  assert.equal(providerForHerdrItem({ program: { key: "unknown", name: "Codex" }, app: null }), "codex");
  assert.equal(providerForHerdrItem({ program: { key: "shell", name: "zsh" }, app: null }), null);
});

test("openAgentsByProvider merges agents and status-null panes without duplicates", () => {
  const agents = [
    { address: "t1", pane: "p1", space: "s1", space_name: "app", tab_name: "1", status: "working", program: { key: "codex" } },
  ];
  const panes = [
    { terminal: "t1", pane: "p1", status: "working", program: { key: "codex" } },
    { terminal: "t2", pane: "p2", status: null, program: { key: "kimi-code" }, title: "kimi" },
    { terminal: "t3", pane: "p3", status: null, program: { key: "antigravity" }, title: "agy" },
    { terminal: "t4", pane: "p4", status: null, program: { key: "shell" }, title: "bash" },
  ];

  const grouped = openAgentsByProvider(agents, panes);
  assert.deepEqual([...grouped.keys()].sort(), ["antigravity", "codex", "kimi"]);
  assert.equal(grouped.get("codex").length, 1);
  assert.equal(grouped.get("kimi").length, 1);
  assert.equal(grouped.get("antigravity").length, 1);
  assert.equal(grouped.get("kimi")[0].status, null);
});

test("spaceQuotaProvider returns provider only when uniform across reportable panes", () => {
  const space = { id: "s1", tabs: [{ id: "tab1" }, { id: "tab2" }] };
  const uniformPanes = [
    { pane: "p1", tab: "tab1", program: { key: "claude" } },
    { pane: "p2", tab: "tab2", program: { key: "shell" } },
    { pane: "p3", tab: "tab2", program: { key: "claude-code" } },
  ];
  assert.equal(spaceQuotaProvider(space, uniformPanes, []), "claude");

  const mixedPanes = [
    { pane: "p1", tab: "tab1", program: { key: "claude" } },
    { pane: "p2", tab: "tab2", program: { key: "codex" } },
  ];
  assert.equal(spaceQuotaProvider(space, mixedPanes, []), null);

  const shellOnly = [{ pane: "p1", tab: "tab1", program: { key: "shell" } }];
  assert.equal(spaceQuotaProvider(space, shellOnly, []), null);
});

test("parseQuotaCliOutput handles normal JSON, exit 1 with empty array, and partial errors", () => {
  const ok = parseQuotaCliOutput(
    JSON.stringify([{ provider: "codex", accountLabel: "free", windows: [{ label: "30d", remainingPercent: 100, resetAt: 1801124736 }] }]),
    "claude: No Claude credentials found.\nopencode-go: Could not read OpenCode credentials: No such file or directory (os error 2)\n",
    0,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.fatalError, null);
  assert.equal(ok.records.length, 1);
  assert.equal(ok.records[0].provider, "codex");
  assert.equal(ok.providerErrors.claude, "No Claude credentials found.");
  assert.ok(ok.providerErrors["opencode-go"].includes("No such file"));

  const noneSignedIn = parseQuotaCliOutput("[]", "codex: No Codex credentials found.\n", 1);
  assert.equal(noneSignedIn.ok, true);
  assert.equal(noneSignedIn.fatalError, null);
  assert.deepEqual(noneSignedIn.records, []);
  assert.equal(noneSignedIn.providerErrors.codex, "No Codex credentials found.");

  const badJson = parseQuotaCliOutput("{oops", "", 0);
  assert.equal(badJson.ok, false);
  assert.match(badJson.fatalError, /Invalid JSON/);

  const crash = parseQuotaCliOutput("", "boom", 2);
  assert.equal(crash.ok, false);
  assert.equal(crash.fatalError, "boom");
});

test("mergeSnapshot preserves stale cache on transient errors and evicts missing credentials", () => {
  const prev = {
    records: {
      codex: { provider: "codex", windows: [{ label: "5h", remainingPercent: 80 }], fetchedAt: 1000, stale: false },
      claude: { provider: "claude", windows: [{ label: "5h", remainingPercent: 50 }], fetchedAt: 1000, stale: false },
    },
    providerErrors: {},
    updatedAt: 1000,
    busy: true,
    error: null,
  };

  const parsed = parseQuotaCliOutput(
    "[]",
    "codex: request timed out\nclaude: No Claude credentials found. Sign in first.\n",
    1,
  );
  const next = mergeSnapshot(prev, parsed, 5000);
  assert.equal(next.busy, false);
  assert.equal(next.updatedAt, 5000);
  assert.equal(next.records.codex.stale, true);
  assert.equal(next.records.codex.windows[0].remainingPercent, 80);
  assert.equal(next.records.claude, undefined);
});

test("compactToken, lowestPercent, percentBand, and windowTagWidth match quota-core rules", () => {
  const usage = {
    provider: "antigravity",
    windows: [
      { label: "Gemini 5h", shortLabel: "5h", remainingPercent: 100, resetAt: 1000 },
      { label: "Claude/GPT 5h", shortLabel: null, remainingPercent: 45, resetAt: 2000 },
      { label: "Argon Wk", shortLabel: "Wk", remainingPercent: 12, resetAt: 3000 },
    ],
  };
  assert.equal(compactToken(usage), "5h 100% · Claude/GPT 5h 45%");
  assert.equal(lowestPercent(usage), 12);
  assert.equal(percentBand(100), "high");
  assert.equal(percentBand(45), "mid");
  assert.equal(percentBand(12), "low");
  assert.equal(percentBand(null), "neutral");
  assert.ok(windowTagWidth(usage.windows) > windowTagWidth([{ label: "5h" }]));

  assert.equal(compactToken({ provider: "grok", windows: [], note: "no credit allocation" }), "no credit allocation");
  assert.equal(compactToken({ provider: "codex", windows: [{ label: "Wk", remainingPercent: null }] }), null);
});

test("relativeReset and usageDetail match quota-cli/src/render.rs", () => {
  const now = 1_700_000_000;
  assert.equal(relativeReset(now - 5, now), "resets now");
  assert.equal(relativeReset(now - 5, now, { short: true }), "now");
  assert.equal(relativeReset(now + 10, now), "resets in 1m");
  assert.equal(relativeReset(now + 3 * 3600 + 25 * 60, now), "resets in 3h 25m");
  assert.equal(relativeReset(now + 2 * 86400 + 4 * 3600, now), "resets in 2d 4h");
  assert.equal(relativeReset(now + 2 * 86400, now, { short: true }), "2d");

  const detail = usageDetail(
    {
      provider: "claude",
      windows: [
        { label: "5h", remainingPercent: 98, resetAt: now + 4 * 3600 + 58 * 60 },
        { label: "Wk", remainingPercent: 35, resetAt: null },
      ],
    },
    now,
  );
  assert.equal(detail, "5h 98% left (resets in 4h 58m) · Wk 35% left");
});

test("isSnapshotStale, binaryCandidates, and collectLowQuotaAlerts behave properly", () => {
  assert.equal(isSnapshotStale({ updatedAt: null }, 5000, DEFAULT_TTL_MS), true);
  assert.equal(isSnapshotStale({ updatedAt: 5000 }, 5000 + DEFAULT_TTL_MS - 1, DEFAULT_TTL_MS), false);
  assert.equal(isSnapshotStale({ updatedAt: 5000 }, 5000 + DEFAULT_TTL_MS, DEFAULT_TTL_MS), true);
  assert.equal(isSnapshotStale({ updatedAt: 9000 }, 5000, DEFAULT_TTL_MS), true);

  assert.deepEqual(binaryCandidates("/opt/quota-cli", "/home/u", "linux"), [
    "/opt/quota-cli",
    "quota-cli",
    "/home/u/.local/bin/quota-cli",
    "/home/u/.cargo/bin/quota-cli",
  ]);
  assert.deepEqual(binaryCandidates(null, "C:\\Users\\u", "windows"), [
    "quota-cli.exe",
    "C:\\Users\\u\\.local\\bin\\quota-cli.exe",
    "C:\\Users\\u\\.cargo\\bin\\quota-cli.exe",
  ]);

  const snap = {
    records: {
      claude: {
        provider: "claude",
        stale: false,
        windows: [{ label: "5h", remainingPercent: 18, resetAt: 10_000 }],
      },
    },
  };
  const first = collectLowQuotaAlerts({}, snap, new Set(["claude"]), 9_000);
  assert.equal(first.notifications.length, 1);
  assert.equal(first.notifications[0].level, "warning");
  assert.equal(first.notifications[0].action.name, "quota-tabs.open-quota");

  const dup = collectLowQuotaAlerts(first.nextState, snap, new Set(["claude"]), 9_050);
  assert.equal(dup.notifications.length, 0);

  const deeper = {
    records: {
      claude: {
        provider: "claude",
        stale: false,
        windows: [{ label: "5h", remainingPercent: 4, resetAt: 10_000 }],
      },
    },
  };
  const escalated = collectLowQuotaAlerts(first.nextState, deeper, new Set(["claude"]), 9_100);
  assert.equal(escalated.notifications.length, 1);
  assert.equal(escalated.notifications[0].level, "error");

  const recovered = {
    records: {
      claude: {
        provider: "claude",
        stale: false,
        windows: [{ label: "5h", remainingPercent: 95, resetAt: 10_000 }],
      },
    },
  };
  const cleared = collectLowQuotaAlerts(escalated.nextState, recovered, new Set(["claude"]), 9_200);
  assert.equal(cleared.notifications.length, 0);
  assert.deepEqual(cleared.nextState, {});
  assert.equal(PROVIDERS.length, 8);
});
