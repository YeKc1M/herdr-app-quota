import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  home,
  layout,
  layoutOptions,
  nextCommand,
  notify,
  panes,
  props as viewProps,
  readTextFile,
  run,
  setShared,
  settings,
  shared,
  theme,
  window,
} from "herdr";
import {
  DEFAULT_REFRESH_MS,
  POLLER_HEARTBEAT_KEY,
  PROVIDERS,
  SNAPSHOT_KEY,
  bandColor,
  compactToken,
  emptySnapshot,
  formatUpdatedClock,
  lowestPercent,
  openAgentsByProvider,
  percentBand,
  providerMeta,
  relativeReset,
  windowTagWidth,
} from "./model.js";
import { QuotaPoller } from "./poller.js";

const monoFont = () => settings().font_family ?? "JetBrains Mono";
const HEARTBEAT_STALE_MS = 15_000;

function hasTabsBlock(node) {
  if (!node || typeof node !== "object") return false;
  if (node.content?.mod === "quota-tabs") return true;
  for (const child of node.children ?? []) {
    if (hasTabsBlock(child)) return true;
  }
  return false;
}

function fillWidth(percent) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return `${Math.round(clamped * 10) / 10}%`;
}

export default class QuotaPanel extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.all = localStorage.getItem("quota.filter") === "all";
    this.compact = localStorage.getItem("quota.view") === "compact";
    this.errorsOpen = localStorage.getItem("quota.errorsOpen") === "true";

    if (!checking()) {
      this.poller = new QuotaPoller({
        agents,
        panes,
        exec,
        home,
        appHome,
        readTextFile,
        notify,
        layoutOptions,
        getShared: shared,
        setShared,
        platform: () => window()?.platform ?? "linux",
        isWindowVisible: () => window()?.visible !== false,
        isPanelVisible: () => true,
        sanitizeOnInit: false,
      });

      // Fallback polling when `quota-panel` is mounted without `quota-tabs`.
      const maybeStandalonePoll = () => {
        if (hasTabsBlock(layout())) return false;
        const owner = shared(POLLER_HEARTBEAT_KEY);
        if (owner?.at && Date.now() - owner.at < HEARTBEAT_STALE_MS) return false;
        return true;
      };
      if (maybeStandalonePoll()) {
        cx.spawn(async (cx) => {
          await this.poller.refresh({ force: false });
          cx.notify();
        });
      }
      cx.timer.every(DEFAULT_REFRESH_MS, (cx) => {
        if (window()?.visible === false) return;
        if (!maybeStandalonePoll()) return;
        cx.spawn(async (cx) => {
          const updated = await this.poller.tick();
          if (updated) cx.notify();
        });
      });

      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "focus") {
            this.handle.focus();
          } else if (cmd === "refresh") {
            await this.triggerRefresh(cx);
          }
          cx.notify();
        }
      });
    }
  }

  getSnapshot() {
    const raw = shared(SNAPSHOT_KEY);
    if (!raw || typeof raw !== "object") return emptySnapshot();
    return {
      records: raw.records && typeof raw.records === "object" ? raw.records : {},
      providerErrors: raw.providerErrors && typeof raw.providerErrors === "object" ? raw.providerErrors : {},
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : null,
      busy: Boolean(raw.busy),
      error: typeof raw.error === "string" ? raw.error : null,
    };
  }

  triggerRefresh(cx) {
    if (checking()) return;
    if (hasTabsBlock(layout())) {
      run("quota-tabs.refresh-quota");
      return;
    }
    cx.spawn(async (cx) => {
      await this.poller?.refresh({ force: true });
      cx.notify();
    });
  }

  setFilter(all, cx) {
    if (this.all === all) return;
    this.all = all;
    if (!checking()) localStorage.setItem("quota.filter", all ? "all" : "open");
    cx.notify();
  }

  setCompact(compact, cx) {
    if (this.compact === compact) return;
    this.compact = compact;
    if (!checking()) localStorage.setItem("quota.view", compact ? "compact" : "full");
    cx.notify();
  }

  icon(provider, t, size = 16) {
    const meta = providerMeta(provider);
    return meta.tint
      ? svg(meta.icon).size(size).flex_none().text_color(t.foreground)
      : image(meta.icon).size(size).flex_none();
  }

  header(t, count, bare) {
    const seg = (id, label, on, action) =>
      div()
        .id(id)
        .h(20)
        .px(7)
        .flex()
        .items_center()
        .rounded(5)
        .text_size(11.5)
        .cursor_pointer()
        .bg(on ? t.raised : t.background)
        .border_1()
        .border_color(on ? t.border : t.background)
        .text_color(on ? t.foreground : t.muted)
        .on_click(action)
        .child(label);

    return h_flex()
      .h(bare ? 32 : 42)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .when(!bare, (el) => el.border_b(1).border_color(t.border))
      .child(div().font_semibold().child("Quota"))
      .when(count > 0, (el) =>
        el.child(
          div()
            .px(5)
            .py(1)
            .rounded(4)
            .border_1()
            .border_color(t.border)
            .text_size(10)
            .text_color(t.muted)
            .child(String(count)),
        ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .p(2)
          .gap(2)
          .rounded(7)
          .bg(t.chrome)
          .child(seg("quota-filter-open", "Open", !this.all, (_e, cx) => this.setFilter(false, cx)))
          .child(seg("quota-filter-all", "All", this.all, (_e, cx) => this.setFilter(true, cx))),
      );
  }

  providerCard(id, usage, errorMsg, openCount, index, t, nowSec) {
    const meta = providerMeta(id);
    const stale = Boolean(usage?.stale);
    const windows = (usage?.windows ?? []).filter(
      (w) => typeof w?.remainingPercent === "number" && Number.isFinite(w.remainingPercent),
    );
    const tagW = windowTagWidth(windows);

    return v_flex()
      .id(`quota-card-${id}`)
      .px(14)
      .pt(8)
      .pb(10)
      .gap(4)
      .when(index > 0, (el) => el.border_t(1).border_color(t.border))
      .child(
        h_flex()
          .h(26)
          .gap(8)
          .items_center()
          .child(this.icon(id, t, 16))
          .child(div().font_semibold().child(meta.name))
          .when(Boolean(usage?.accountLabel), (el) =>
            el.child(div().text_size(11.5).text_color(t.muted).child(`· ${usage.accountLabel}`)),
          )
          .child(div().flex_1())
          .when(openCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.hover)
                .text_size(10.5)
                .text_color(t.muted)
                .child(`${openCount} ${openCount === 1 ? "pane" : "panes"}`),
            ),
          ),
      )
      .when(windows.length > 0, (el) =>
        el.child(
          v_flex()
            .pl(24)
            .gap(3)
            .when(stale, (wEl) => wEl.opacity(0.6))
            .children(
              windows.map((w) => {
                const band = percentBand(w.remainingPercent);
                const color = bandColor(t, band);
                const reset = typeof w.resetAt === "number" ? relativeReset(w.resetAt, nowSec, { short: true }) : "";
                return h_flex()
                  .h(22)
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .w(tagW)
                      .flex_none()
                      .font_family(monoFont())
                      .text_size(11.5)
                      .text_color(t.muted)
                      .truncate()
                      .child(w.label),
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .h(6)
                      .rounded(3)
                      .bg(color + "26")
                      .child(div().h_full().rounded(3).bg(color).w(fillWidth(w.remainingPercent))),
                  )
                  .child(
                    div()
                      .w(54)
                      .flex_none()
                      .text_right()
                      .text_size(11.5)
                      .text_color(color)
                      .child(`${w.remainingPercent}% left`),
                  )
                  .when(Boolean(reset), (rEl) =>
                    rEl.child(div().w(50).flex_none().text_right().text_size(11).text_color(t.dim).child(reset)),
                  );
              }),
            ),
        ),
      )
      .when(Boolean(usage?.note) && windows.length === 0, (el) =>
        el.child(div().pl(24).text_size(11.5).text_color(t.muted).child(usage.note)),
      )
      .when(stale, (el) =>
        el.child(
          div()
            .pl(24)
            .text_size(11)
            .text_color(t.ansi3)
            .child(errorMsg ? `Cached · ${errorMsg}` : "Cached value (last refresh failed)"),
        ),
      )
      .when(!usage && Boolean(errorMsg), (el) =>
        el.child(
          div()
            .ml(24)
            .mt(2)
            .px(9)
            .py(6)
            .rounded(6)
            .border_1()
            .border_color(t.border)
            .bg(t.hover)
            .text_size(11.5)
            .text_color(t.muted)
            .child(errorMsg),
        ),
      );
  }

  compactRow(id, usage, errorMsg, openCount, t) {
    const meta = providerMeta(id);
    const token = compactToken(usage);
    const band = percentBand(lowestPercent(usage));
    const color = token ? bandColor(t, band) : t.dim;

    return h_flex()
      .id(`quota-compact-${id}`)
      .h(30)
      .px(14)
      .gap(8)
      .items_center()
      .when(Boolean(usage?.stale), (el) => el.opacity(0.6))
      .child(this.icon(id, t, 14))
      .child(div().font_medium().text_color(t.foreground).child(meta.name))
      .when(openCount > 0, (el) =>
        el.child(div().text_size(10.5).text_color(t.dim).child(`(${openCount})`)),
      )
      .child(div().flex_1())
      .child(
        div()
          .min_w(0)
          .truncate()
          .font_family(monoFont())
          .text_size(11.5)
          .text_color(color)
          .tooltip(errorMsg || token || "No data")
          .child(token || (errorMsg ? "unavailable" : "—")),
      );
  }

  emptyState(t, snapshot) {
    const title = this.all
      ? snapshot.busy
        ? "Loading quota…"
        : snapshot.updatedAt === null
          ? "No quota data yet"
          : "No signed-in providers"
      : "No supported agent panes open";
    const body = this.all
      ? "Sign in with a supported agent CLI or click Refresh to query quota-cli."
      : "Open Claude, Codex, Cursor, Antigravity, Grok, Kiro, Kimi Code, or OpenCode Go — or switch to All.";
    return v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .px(24)
      .gap(6)
      .child(svg("mods/quota-panel/quota.svg").size(22).text_color(t.dim))
      .child(div().font_medium().text_color(t.foreground).child(title))
      .child(div().text_size(12).text_color(t.dim).child(body));
  }

  unavailableSection(t, errorEntries) {
    if (!errorEntries.length) return null;
    return v_flex()
      .border_t(1)
      .border_color(t.border)
      .px(14)
      .py(6)
      .gap(4)
      .child(
        h_flex()
          .id("quota-errors-toggle")
          .h(26)
          .gap(6)
          .items_center()
          .cursor_pointer()
          .rounded(6)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.errorsOpen = !this.errorsOpen;
            if (!checking()) localStorage.setItem("quota.errorsOpen", String(this.errorsOpen));
            cx.notify();
          })
          .child(
            svg(`mods/workspace-chrome/chevron-${this.errorsOpen ? "down" : "right"}.svg`)
              .size(12)
              .text_color(t.dim),
          )
          .child(
            div()
              .text_size(11.5)
              .font_medium()
              .text_color(t.dim)
              .child(`Unavailable / not signed in (${errorEntries.length})`),
          ),
      )
      .when(this.errorsOpen, (el) =>
        el.children(
          errorEntries.map(([id, message]) => {
            const meta = providerMeta(id);
            return h_flex()
              .pl(18)
              .py(2)
              .gap(8)
              .items_start()
              .text_size(11.5)
              .child(this.icon(id, t, 13))
              .child(div().w(82).flex_none().font_medium().text_color(t.muted).child(meta.name))
              .child(div().flex_1().min_w(0).text_color(t.dim).child(message));
          }),
        ),
      );
  }

  footer(t, snapshot) {
    const status = snapshot.busy
      ? "Refreshing…"
      : snapshot.updatedAt
        ? `Updated ${formatUpdatedClock(snapshot.updatedAt)}`
        : "Not fetched yet";

    const viewBtn = (id, label, on, action) =>
      div()
        .id(id)
        .h(22)
        .px(7)
        .flex()
        .items_center()
        .rounded(5)
        .text_size(11.5)
        .cursor_pointer()
        .bg(on ? t.raised : t.background)
        .border_1()
        .border_color(on ? t.border : t.background)
        .text_color(on ? t.foreground : t.muted)
        .on_click(action)
        .child(label);

    return h_flex()
      .h(40)
      .flex_none()
      .px(12)
      .gap(8)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .child(div().flex_1().truncate().text_size(11.5).text_color(t.dim).child(status))
      .child(
        h_flex()
          .p(2)
          .gap(2)
          .rounded(7)
          .bg(t.chrome)
          .child(viewBtn("quota-view-full", "Full", !this.compact, (_e, cx) => this.setCompact(false, cx)))
          .child(viewBtn("quota-view-compact", "Compact", this.compact, (_e, cx) => this.setCompact(true, cx))),
      )
      .child(
        h_flex()
          .id("quota-refresh")
          .h(24)
          .px(8)
          .gap(5)
          .items_center()
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .text_size(11.5)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Refresh quota (r)")
          .on_click((_e, cx) => this.triggerRefresh(cx))
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).when(snapshot.busy, (s) => s.spin(900)).text_color(t.dim))
          .child("Refresh"),
      );
  }

  render() {
    const t = theme();
    const bare = Boolean(viewProps()?.bare);
    const snapshot = this.getSnapshot();
    const openByProvider = openAgentsByProvider(agents(), panes());
    const openIds = [...openByProvider.keys()];
    const records = snapshot.records ?? {};
    const errors = snapshot.providerErrors ?? {};
    const nowSec = Math.floor(Date.now() / 1000);

    const orderedKnown = [
      ...PROVIDERS,
      ...Object.keys(records).filter((k) => !PROVIDERS.includes(k)),
    ];

    const primaryIds = this.all
      ? orderedKnown.filter((id) => Boolean(records[id]))
      : orderedKnown.filter((id) => openByProvider.has(id));

    const unavailableEntries = this.all
      ? orderedKnown
          .filter((id) => !records[id] && Boolean(errors[id]))
          .map((id) => [id, errors[id]])
      : [];

    const hasRows = primaryIds.length > 0 || unavailableEntries.length > 0;

    return v_flex()
      .id("quota-panel")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, (el) => el.rounded(10).overflow_hidden().border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        if (e.key === "r") {
          this.triggerRefresh(cx);
          cx.stop_propagation();
        }
      })
      .child(this.header(t, primaryIds.length, bare))
      .when(Boolean(snapshot.error), (el) =>
        el.child(
          div()
            .px(14)
            .py(7)
            .text_size(11.5)
            .text_color(t.ansi1)
            .border_b(1)
            .border_color(t.border)
            .child(snapshot.error),
        ),
      )
      .child(
        !hasRows
          ? this.emptyState(t, snapshot)
          : v_flex()
              .id("quota-panel-list")
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .when(this.compact, (el) =>
                el.py(4).children(
                  primaryIds.map((id) =>
                    this.compactRow(id, records[id], errors[id], openByProvider.get(id)?.length ?? 0, t),
                  ),
                ),
              )
              .when(!this.compact, (el) =>
                el.children(
                  primaryIds.map((id, i) =>
                    this.providerCard(
                      id,
                      records[id],
                      errors[id],
                      openByProvider.get(id)?.length ?? 0,
                      i,
                      t,
                      nowSec,
                    ),
                  ),
                ),
              )
              .when(this.all && unavailableEntries.length > 0, (el) =>
                el.child(this.unavailableSection(t, unavailableEntries)),
              ),
      )
      .child(this.footer(t, snapshot));
  }
}
