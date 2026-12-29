// Pure data & formatting logic for Quota in Herdr App.
// Zero herdr / gpui-kit imports so `node --test` can import this directly.

export const PROVIDERS = [
  "claude",
  "codex",
  "cursor",
  "antigravity",
  "grok",
  "kiro",
  "kimi",
  "opencode-go",
];

export const PROVIDER_META = {
  claude: { name: "Claude", icon: "icons/claude.svg", tint: false },
  codex: { name: "Codex", icon: "icons/codex.svg", tint: false },
  cursor: { name: "Cursor", icon: "icons/cursor.svg", tint: true },
  antigravity: { name: "Antigravity", icon: "icons/antigravity.svg", tint: false },
  grok: { name: "Grok", icon: "icons/grok.svg", tint: true },
  kiro: { name: "Kiro", icon: "icons/kiro.svg", tint: false },
  kimi: { name: "Kimi Code", icon: "icons/kimi.svg", tint: false },
  "opencode-go": { name: "OpenCode Go", icon: "icons/opencode.svg", tint: true },
};

export const DEFAULT_TTL_MS = 120_000;
export const DEFAULT_REFRESH_MS = 5_000;
export const FAILURE_COOLDOWN_MS = 15_000;
export const SNAPSHOT_KEY = "quota.snapshot";
export const POLLER_HEARTBEAT_KEY = "quota.pollerOwner";

const ALERT_THRESHOLDS = [20, 10, 5];

const AGENT_KIND_MAP = new Map([
  ["claude", "claude"],
  ["claude-code", "claude"],
  ["anthropic", "claude"],
  ["codex", "codex"],
  ["cursor", "cursor"],
  ["cursor-agent", "cursor"],
  ["agy", "antigravity"],
  ["antigravity", "antigravity"],
  ["antigravity-cli", "antigravity"],
  ["grok", "grok"],
  ["kiro", "kiro"],
  ["kiro-cli", "kiro"],
  ["kimi", "kimi"],
  ["kimi-code", "kimi"],
  ["kimi code", "kimi"],
  ["opencode", "opencode-go"],
  ["opencode-go", "opencode-go"],
]);

const MISSING_CREDENTIAL_PATTERNS = [
  /no\s+.*\s+credentials?\s+found/i,
  /no\s+such\s+file/i,
  /not\s+signed\s+in/i,
  /could\s+not\s+read\s+.*\s+credentials/i,
];

export function providerMeta(provider) {
  if (typeof provider === "string" && Object.hasOwn(PROVIDER_META, provider)) {
    return PROVIDER_META[provider];
  }
  return { name: String(provider ?? "Unknown"), icon: "mods/quota-panel/quota.svg", tint: true };
}

/**
 * Map a Herdr agent kind / program key onto a quota-cli provider id.
 * Deliberately excludes `gemini` (Gemini Code Assist CLI != Antigravity).
 */
export function providerForAgentKind(kind) {
  if (typeof kind !== "string") return null;
  const normalized = kind.trim().toLowerCase();
  if (!normalized) return null;
  return AGENT_KIND_MAP.get(normalized) ?? null;
}

/**
 * Determine the quota provider id for a Herdr agent or pane record.
 */
export function providerForHerdrItem(item) {
  if (!item || typeof item !== "object") return null;
  const candidates = [item.program?.key, item.app, item.program?.name];
  for (const candidate of candidates) {
    const provider = providerForAgentKind(candidate);
    if (provider) return provider;
  }
  return null;
}

/**
 * Group open supported agent panes by provider id.
 * Checks both `agents` and `panes` (deduplicated) so running agents whose
 * OSC 7501 status is still null are still detected and displayed.
 */
export function openAgentsByProvider(agents = [], panes = []) {
  const byProvider = new Map();
  const seenPanes = new Set();
  const seenTerminals = new Set();
  const paneById = new Map();
  for (const p of panes ?? []) {
    if (p?.pane) paneById.set(p.pane, p);
  }

  const pushEntry = (provider, entry) => {
    if (!provider) return;
    if (entry.pane && seenPanes.has(entry.pane)) return;
    if (entry.terminal && seenTerminals.has(entry.terminal)) return;
    if (entry.pane) seenPanes.add(entry.pane);
    if (entry.terminal) seenTerminals.add(entry.terminal);
    if (!byProvider.has(provider)) byProvider.set(provider, []);
    byProvider.get(provider).push(entry);
  };

  for (const a of agents ?? []) {
    if (!a) continue;
    const p = a.pane ? paneById.get(a.pane) : null;
    const provider = providerForHerdrItem(a) ?? providerForHerdrItem(p);
    if (!provider) continue;
    pushEntry(provider, {
      pane: a.pane ?? p?.pane ?? null,
      terminal: a.address ?? p?.terminal ?? null,
      space: a.space ?? null,
      spaceName: a.space_name ?? "",
      tabName: a.tab_name ?? "",
      label: a.pane_name || a.title || a.program?.name || a.app || provider,
      status: a.status ?? null,
    });
  }

  for (const p of panes ?? []) {
    if (!p || !p.terminal) continue;
    const provider = providerForHerdrItem(p);
    if (!provider) continue;
    pushEntry(provider, {
      pane: p.pane ?? null,
      terminal: p.terminal,
      space: null,
      spaceName: "",
      tabName: "",
      label: p.name || p.title || p.program?.name || p.app || provider,
      status: p.status ?? null,
    });
  }

  return byProvider;
}

/**
 * Uniform-workspace rule from quota/herdr-plugin:
 * returns a provider id iff every reportable pane in `space` runs that same
 * provider; returns null for mixed or empty spaces.
 */
export function spaceQuotaProvider(space, panes = [], agents = []) {
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id).filter(Boolean));
  const agentByPane = new Map();
  for (const a of agents ?? []) {
    if (a?.pane) agentByPane.set(a.pane, a);
  }

  let chosen = null;
  const seenPanes = new Set();

  for (const p of panes ?? []) {
    if (!p || !tabIds.has(p.tab)) continue;
    if (p.pane && seenPanes.has(p.pane)) continue;
    if (p.pane) seenPanes.add(p.pane);
    const provider = providerForHerdrItem(p) ?? providerForHerdrItem(agentByPane.get(p.pane));
    if (!provider) continue;
    if (chosen === null) chosen = provider;
    else if (chosen !== provider) return null;
  }

  // Fallback for agents whose pane wasn't included in `panes`.
  for (const a of agents ?? []) {
    if (!a) continue;
    const inSpace = (space.id && a.space === space.id) || (a.tab && tabIds.has(a.tab));
    if (!inSpace) continue;
    if (a.pane && seenPanes.has(a.pane)) continue;
    if (a.pane) seenPanes.add(a.pane);
    const provider = providerForHerdrItem(a);
    if (!provider) continue;
    if (chosen === null) chosen = provider;
    else if (chosen !== provider) return null;
  }

  return chosen;
}

/**
 * Parse stdout/stderr/exitCode from `quota-cli usage --json`.
 * `quota-cli` exits 1 with stdout "[]" when zero providers are signed in;
 * that is treated as a normal empty state with per-provider stderr messages.
 */
export function parseQuotaCliOutput(stdout = "", stderr = "", exitCode = 0) {
  const providerErrors = {};
  const otherErrors = [];

  for (const rawLine of String(stderr ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-z0-9-]+):\s+(.+)$/i.exec(line);
    if (match) {
      const id = match[1].toLowerCase();
      providerErrors[id] = match[2].trim();
    } else {
      otherErrors.push(line);
    }
  }

  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) {
    if (exitCode !== 0) {
      return {
        ok: false,
        records: [],
        providerErrors,
        fatalError: otherErrors.join(" ") || String(stderr ?? "").trim() || `quota-cli exited with code ${exitCode}`,
      };
    }
    return { ok: true, records: [], providerErrors, fatalError: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      records: [],
      providerErrors,
      fatalError: `Invalid JSON from quota-cli: ${err?.message ?? err}`,
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      records: [],
      providerErrors,
      fatalError: "Unexpected quota-cli JSON shape: expected an array.",
    };
  }

  const records = parsed.filter((r) => r && typeof r === "object" && typeof r.provider === "string");
  if (exitCode !== 0 && !(exitCode === 1 && records.length === 0)) {
    return {
      ok: true,
      records,
      providerErrors,
      fatalError: otherErrors.join(" ") || `quota-cli exited with code ${exitCode}`,
    };
  }

  return { ok: true, records, providerErrors, fatalError: null };
}

function isMissingCredentialError(message) {
  if (typeof message !== "string") return false;
  return MISSING_CREDENTIAL_PATTERNS.some((re) => re.test(message));
}

/**
 * Merge a freshly parsed quota-cli result into the previous shared snapshot.
 * Keeps last-good data marked `stale: true` on transient failures, and evicts
 * cached records when stderr clearly reports missing local credentials.
 */
export function mergeSnapshot(previous, parsed, nowMs = Date.now()) {
  const prevRecords = previous?.records && typeof previous.records === "object" ? previous.records : {};
  const nextRecords = {};
  const freshIds = new Set();

  if (parsed?.ok) {
    for (const rec of parsed.records ?? []) {
      const id = rec.provider;
      freshIds.add(id);
      nextRecords[id] = {
        ...rec,
        windows: Array.isArray(rec.windows) ? rec.windows : [],
        fetchedAt: nowMs,
        stale: false,
      };
    }

    const errors = parsed.providerErrors ?? {};
    for (const [id, prevRec] of Object.entries(prevRecords)) {
      if (freshIds.has(id)) continue;
      const errMsg = errors[id];
      if (errMsg && isMissingCredentialError(errMsg)) continue;
      nextRecords[id] = { ...prevRec, stale: true };
    }

    return {
      records: nextRecords,
      providerErrors: { ...errors },
      updatedAt: nowMs,
      busy: false,
      error: parsed.fatalError ?? null,
    };
  }

  // Complete invocation failure (crash / ENOENT / bad JSON): keep previous records marked stale.
  for (const [id, prevRec] of Object.entries(prevRecords)) {
    nextRecords[id] = { ...prevRec, stale: true };
  }

  return {
    records: nextRecords,
    providerErrors: { ...(parsed?.providerErrors ?? previous?.providerErrors ?? {}) },
    updatedAt: previous?.updatedAt ?? null,
    busy: false,
    error: parsed?.fatalError ?? "Failed to read quota usage.",
  };
}

/**
 * Compact sidebar/header token matching quota-core's ProviderUsage::compact_token().
 */
export function compactToken(usage) {
  if (!usage || typeof usage !== "object") return null;
  const parts = [];
  for (const w of usage.windows ?? []) {
    if (typeof w?.remainingPercent !== "number" || !Number.isFinite(w.remainingPercent)) continue;
    const label = w.shortLabel || w.label;
    parts.push(`${label} ${w.remainingPercent}%`);
    if (parts.length === 2) break;
  }
  if (parts.length === 0) {
    return typeof usage.note === "string" && usage.note.trim() ? usage.note.trim() : null;
  }
  return parts.join(" · ");
}

/**
 * Lowest numeric remainingPercent across a provider's windows, or null.
 */
export function lowestPercent(usage) {
  if (!usage || typeof usage !== "object") return null;
  let lowest = null;
  for (const w of usage.windows ?? []) {
    if (typeof w?.remainingPercent !== "number" || !Number.isFinite(w.remainingPercent)) continue;
    if (lowest === null || w.remainingPercent < lowest) lowest = w.remainingPercent;
  }
  return lowest;
}

export function percentBand(percent) {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "neutral";
  if (percent >= 50) return "high";
  if (percent >= 20) return "mid";
  return "low";
}

export function bandColor(theme, band) {
  if (!theme) return "#888888";
  if (band === "high") return theme.ansi2 ?? theme.done ?? theme.foreground;
  if (band === "mid") return theme.ansi3 ?? theme.working ?? theme.foreground;
  if (band === "low") return theme.ansi1 ?? theme.blocked ?? theme.foreground;
  return theme.dim ?? theme.muted ?? theme.foreground;
}

/**
 * Exact port of quota-cli/src/render.rs relative_reset().
 * When `short` is true, omits the leading "resets in " prefix.
 */
export function relativeReset(resetAtSec, nowSec = Math.floor(Date.now() / 1000), options = {}) {
  if (typeof resetAtSec !== "number" || !Number.isFinite(resetAtSec)) return "";
  const short = Boolean(options?.short);
  const seconds = Math.floor(resetAtSec - nowSec);
  if (seconds <= 0) return short ? "now" : "resets now";

  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const prefix = short ? "" : "resets in ";

  if (days > 0) {
    const remHours = hours % 24;
    return remHours > 0 ? `${prefix}${days}d ${remHours}h` : `${prefix}${days}d`;
  }
  if (hours > 0) {
    const remMinutes = minutes % 60;
    return remMinutes > 0 ? `${prefix}${hours}h ${remMinutes}m` : `${prefix}${hours}h`;
  }
  return `${prefix}${Math.max(1, minutes)}m`;
}

/**
 * Exact port of quota-cli/src/render.rs usage_detail().
 */
export function usageDetail(usage, nowSec = Math.floor(Date.now() / 1000)) {
  if (!usage || typeof usage !== "object") return null;
  const parts = [];
  for (const w of usage.windows ?? []) {
    if (typeof w?.remainingPercent !== "number" || !Number.isFinite(w.remainingPercent)) continue;
    if (typeof w.resetAt === "number" && Number.isFinite(w.resetAt)) {
      parts.push(`${w.label} ${w.remainingPercent}% left (${relativeReset(w.resetAt, nowSec)})`);
    } else {
      parts.push(`${w.label} ${w.remainingPercent}% left`);
    }
  }
  if (parts.length === 0) {
    return typeof usage.note === "string" && usage.note.trim() ? usage.note.trim() : null;
  }
  return parts.join(" · ");
}

/**
 * Width in px for aligned monospace window labels inside the detail panel.
 */
export function windowTagWidth(windows) {
  const longest = Math.max(3, ...(windows ?? []).map((w) => String(w?.label ?? "").length));
  return longest <= 3 ? 30 : Math.min(130, longest * 7 + 8);
}

export function isSnapshotStale(snapshot, nowMs = Date.now(), ttlMs = DEFAULT_TTL_MS) {
  const updatedAt = snapshot?.updatedAt;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return true;
  const age = nowMs - updatedAt;
  return age < 0 || age >= ttlMs;
}

export function formatUpdatedClock(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatIntervalLabel(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${Math.round(ms / 1000)}s`;
}

export function binaryCandidates(configuredBinary, homeDir = "", platform = "linux") {
  const out = [];
  const push = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed)) return;
    out.push(trimmed);
  };

  push(configuredBinary);
  const isWin = platform === "windows";
  const exe = isWin ? "quota-cli.exe" : "quota-cli";
  push(exe);
  if (homeDir) {
    const cleanHome = homeDir.replace(/[\\/]+$/, "");
    const sep = isWin && cleanHome.includes("\\") ? "\\" : "/";
    push(`${cleanHome}${sep}.local${sep}bin${sep}${exe}`);
    push(`${cleanHome}${sep}.cargo${sep}bin${sep}${exe}`);
  }
  return out;
}

/**
 * Determine new low-quota notifications for open providers.
 * Mutates nothing; returns `{ notifications, nextState }`.
 */
export function collectLowQuotaAlerts(alertedState = {}, snapshot = null, openProviderSet = new Set(), nowSec = Math.floor(Date.now() / 1000)) {
  const nextState = { ...(alertedState && typeof alertedState === "object" ? alertedState : {}) };
  const notifications = [];
  const records = snapshot?.records ?? {};

  for (const provider of openProviderSet) {
    const usage = records[provider];
    if (!usage || usage.stale) continue;
    const meta = providerMeta(provider);

    for (const w of usage.windows ?? []) {
      const pct = w?.remainingPercent;
      if (typeof pct !== "number" || !Number.isFinite(pct)) continue;
      const key = `${provider}:${w.label}:${w.resetAt ?? "none"}`;

      // Reset memory once quota recovers above the highest threshold.
      if (pct >= ALERT_THRESHOLDS[0]) {
        delete nextState[key];
        continue;
      }

      // Find the tightest crossed threshold (e.g. 5 wins over 10 and 20).
      let crossed = null;
      for (const threshold of ALERT_THRESHOLDS) {
        if (pct < threshold) crossed = threshold;
      }
      if (crossed === null) continue;

      const prev = nextState[key];
      if (typeof prev === "number" && prev <= crossed) continue;

      nextState[key] = crossed;
      const reset = typeof w.resetAt === "number" ? ` · ${relativeReset(w.resetAt, nowSec)}` : "";
      notifications.push({
        title: `${meta.name} quota low`,
        body: `${w.label} ${pct}% remaining${reset}`,
        level: crossed <= 5 ? "error" : "warning",
        icon: meta.icon,
        action: { name: "quota-tabs.open-quota" },
      });
    }
  }

  return { notifications, nextState };
}

/**
 * Safe empty snapshot shape.
 */
export function emptySnapshot() {
  return {
    records: {},
    providerErrors: {},
    updatedAt: null,
    busy: false,
    error: null,
  };
}
