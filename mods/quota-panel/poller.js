// Poller that drives `quota-cli usage --json` and publishes snapshots through
// Herdr's shared state. Dependency-injected so `node --test` can exercise it.

import {
  DEFAULT_TTL_MS,
  FAILURE_COOLDOWN_MS,
  SNAPSHOT_KEY,
  binaryCandidates,
  collectLowQuotaAlerts,
  emptySnapshot,
  isSnapshotStale,
  mergeSnapshot,
  openAgentsByProvider,
  parseQuotaCliOutput,
} from "./model.js";

function isMissingBinaryError(err) {
  const msg = String(err?.message ?? err ?? "");
  return /no such file|enoent|not found|program not found|cannot find/i.test(msg);
}

function buildExecInvocation(candidate, envMap, platform) {
  const entries = envMap && typeof envMap === "object" ? Object.entries(envMap) : [];
  if (platform !== "windows" && entries.length > 0) {
    return {
      cmd: "/usr/bin/env",
      args: [...entries.map(([k, v]) => `${k}=${v}`), candidate, "usage", "--json"],
      viaEnv: true,
    };
  }
  return { cmd: candidate, args: ["usage", "--json"], viaEnv: false };
}

export class QuotaPoller {
  constructor(deps) {
    this.deps = deps;
    this.busy = false;
    this.pendingForce = false;
    this.lastFailureAt = 0;
    this.configLoaded = false;
    this.resolvedBinary = null;
    this.config = {
      binary: null,
      ttlMs: DEFAULT_TTL_MS,
      env: {},
    };
    this.alertState = {};
    if (deps.sanitizeOnInit !== false) this.sanitizeInitialState();
  }

  sanitizeInitialState() {
    const existing = this.deps.getShared(SNAPSHOT_KEY);
    if (existing && typeof existing === "object" && existing.busy) {
      this.deps.setShared(SNAPSHOT_KEY, { ...existing, busy: false });
    }
  }

  now() {
    return typeof this.deps.now === "function" ? this.deps.now() : Date.now();
  }

  async loadConfig() {
    if (this.configLoaded) return;
    this.configLoaded = true;
    try {
      const appHome = this.deps.appHome?.();
      if (!appHome || !this.deps.readTextFile) return;
      const raw = await this.deps.readTextFile(`${appHome}/mods/quota-panel/local.json`);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed.binary === "string" && parsed.binary.trim()) {
        this.config.binary = parsed.binary.trim();
      }
      if (typeof parsed.ttlMs === "number" && parsed.ttlMs >= 15_000) {
        this.config.ttlMs = parsed.ttlMs;
      }
      if (parsed.env && typeof parsed.env === "object" && !Array.isArray(parsed.env)) {
        const cleanEnv = {};
        for (const [key, value] of Object.entries(parsed.env)) {
          if (typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === "string") {
            cleanEnv[key] = value;
          }
        }
        this.config.env = cleanEnv;
      }
    } catch {
      // Missing or malformed local.json falls back cleanly to defaults.
    }
  }

  getSnapshot() {
    const raw = this.deps.getShared(SNAPSHOT_KEY);
    if (!raw || typeof raw !== "object") return emptySnapshot();
    return {
      records: raw.records && typeof raw.records === "object" ? raw.records : {},
      providerErrors: raw.providerErrors && typeof raw.providerErrors === "object" ? raw.providerErrors : {},
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : null,
      busy: Boolean(raw.busy),
      error: typeof raw.error === "string" ? raw.error : null,
    };
  }

  openProviders() {
    const byProvider = openAgentsByProvider(this.deps.agents?.() ?? [], this.deps.panes?.() ?? []);
    return [...byProvider.keys()];
  }

  shouldFetch(force = false) {
    if (force) return true;
    const nowMs = this.now();
    const open = this.openProviders();
    const panelOpen = Boolean(this.deps.isPanelVisible?.());
    if (open.length === 0 && !panelOpen) return false;

    const snap = this.getSnapshot();
    if (snap.updatedAt === null) {
      if (this.lastFailureAt && nowMs - this.lastFailureAt < FAILURE_COOLDOWN_MS) return false;
      return true;
    }

    // Fetch right away if a newly opened supported provider has no cached entry yet
    // and we haven't already tried/recorded an error for it in this cycle.
    const hasUnseenOpen = open.some(
      (id) => !Object.hasOwn(snap.records, id) && !Object.hasOwn(snap.providerErrors, id),
    );
    if (hasUnseenOpen) {
      if (this.lastFailureAt && nowMs - this.lastFailureAt < FAILURE_COOLDOWN_MS) return false;
      return true;
    }

    return isSnapshotStale(snap, nowMs, this.config.ttlMs);
  }

  async runQuotaCli() {
    const homeDir = this.deps.home?.() ?? "";
    const platform = this.deps.platform?.() ?? "linux";
    const candidates = this.resolvedBinary
      ? [this.resolvedBinary, ...binaryCandidates(this.config.binary, homeDir, platform).filter((c) => c !== this.resolvedBinary)]
      : binaryCandidates(this.config.binary, homeDir, platform);

    let lastErr = null;
    for (const candidate of candidates) {
      const inv = buildExecInvocation(candidate, this.config.env, platform);
      try {
        const result = await this.deps.exec(inv.cmd, inv.args, { timeout: 30_000 });
        if (inv.viaEnv && result?.code === 127 && /no such file|not found/i.test(result?.stderr ?? "")) {
          lastErr = new Error(result.stderr.trim() || `${candidate}: not found`);
          if (this.resolvedBinary === candidate) this.resolvedBinary = null;
          continue;
        }
        this.resolvedBinary = candidate;
        return result;
      } catch (err) {
        lastErr = err;
        if (isMissingBinaryError(err)) {
          if (this.resolvedBinary === candidate) this.resolvedBinary = null;
          continue;
        }
        throw err;
      }
    }

    throw new Error(
      `quota-cli not found (tried: ${candidates.join(", ")}). Install it with: cargo install quota-cli`,
      { cause: lastErr },
    );
  }

  async refresh(options = {}) {
    const force = Boolean(options?.force);
    await this.loadConfig();

    if (!this.shouldFetch(force)) return false;
    if (this.busy) {
      if (force) this.pendingForce = true;
      return false;
    }

    this.busy = true;
    const before = this.getSnapshot();
    this.deps.setShared(SNAPSHOT_KEY, { ...before, busy: true });

    let fetched = false;
    try {
      const res = await this.runQuotaCli();
      const parsed = parseQuotaCliOutput(res?.stdout ?? "", res?.stderr ?? "", res?.code ?? 0);
      const next = mergeSnapshot(this.getSnapshot(), parsed, this.now());
      this.lastFailureAt = parsed.ok ? 0 : this.now();
      this.deps.setShared(SNAPSHOT_KEY, next);
      this.maybeAlert(next);
      fetched = true;
    } catch (err) {
      const nowMs = this.now();
      this.lastFailureAt = nowMs;
      const next = mergeSnapshot(
        this.getSnapshot(),
        {
          ok: false,
          records: [],
          providerErrors: {},
          fatalError: String(err?.message ?? err),
        },
        nowMs,
      );
      this.deps.setShared(SNAPSHOT_KEY, next);
      fetched = true;
    } finally {
      this.busy = false;
    }

    if (this.pendingForce) {
      this.pendingForce = false;
      return this.refresh({ force: true });
    }
    return fetched;
  }

  async tick() {
    if (this.deps.isWindowVisible && !this.deps.isWindowVisible()) return false;
    return this.refresh({ force: false });
  }

  maybeAlert(snapshot) {
    if (!this.deps.notify) return;
    if (this.deps.layoutOptions?.()?.quota_alerts !== true) return;
    const openSet = new Set(this.openProviders());
    if (openSet.size === 0) return;
    const nowSec = Math.floor(this.now() / 1000);
    const { notifications, nextState } = collectLowQuotaAlerts(this.alertState, snapshot, openSet, nowSec);
    this.alertState = nextState;
    for (const note of notifications) {
      this.deps.notify(note);
    }
  }
}
