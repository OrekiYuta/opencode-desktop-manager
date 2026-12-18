"use strict";

// rune-gui/src/dialog-hub.ts
function createDialogHub(ctx) {
  const changed = ctx.CreateSignal();
  let active = null;
  return {
    active() {
      changed.Version();
      return active;
    },
    set(id) {
      if (active === id) return;
      active = id;
      changed.Fire();
    }
  };
}

// rune-gui/src/sidebar-action.ts
function sidebarActionKey(id) {
  return `odm-action-${id}`;
}
function addSidebarAction(ctx, hub, action) {
  const ui = require("@opencode/ui");
  const key = sidebarActionKey(action.id);
  ctx.AddSlot({
    id: key,
    at: "sidebar.footer",
    order: action.order,
    render(view) {
      var _a;
      const label = action.label();
      const summary = (_a = action.summary) == null ? void 0 : _a.call(action);
      const active = hub.active() === action.id;
      return view.Memo(
        key,
        `${label}|${summary != null ? summary : ""}|${active}`,
        () => ui.row({
          key,
          role: "button",
          label: summary ? `${label}: ${summary}` : label,
          focusable: true,
          w: "full",
          minH: 30,
          px: 10,
          py: 5,
          gap: 8,
          align: "center",
          radius: 7,
          fill: active ? "surface-selected" : "surface-1",
          hover: "surface-hover",
          press: "surface-press",
          onPress: view.Handler(action.run)
        }, [
          ui.icon(action.icon, { size: 16, color: "icon-base" }),
          ui.col({ grow: 1, minW: 0, shrink: true, gap: 1 }, [
            ui.text(label, { size: 12, weight: "medium", wrap: true }),
            summary ? ui.text(summary, { size: 11, color: "text-weak", tabular: true, wrap: true }) : null
          ])
        ])
      );
    }
  });
}

// rune-gui/src/util.ts
var BUILTIN_SERVER = "local";
function currentServer(Servers) {
  var _a;
  return (_a = Servers.Current()) != null ? _a : BUILTIN_SERVER;
}
function unwrapResponse(response) {
  const json = response.json;
  if (json && typeof json === "object" && "output" in json) return json.output;
  return json;
}
function detailKey(server, id) {
  return `${server}
${id}`;
}
function formatNumber(I18n, value, maxFraction = 2) {
  return typeof value === "number" && Number.isFinite(value) ? I18n.Number(value, { maxFraction }) : I18n.T("common.unavailable");
}
function formatDate(I18n, value, style = "dateTime") {
  return typeof value === "number" && Number.isFinite(value) ? I18n.Date(value, style) : I18n.T("common.unavailable");
}
function parseDate(I18n, value) {
  if (value === null || value === void 0 || value === "") return void 0;
  const ms = typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : void 0;
}
function updatedDescription(I18n, timestamp) {
  if (!timestamp || !Number.isFinite(timestamp)) return I18n.T("manager.notLoaded");
  return I18n.T("manager.updated", { date: I18n.Date(timestamp, "dateTime") });
}

// rune-gui/src/copilot-usage.ts
function isCreditQuota(quota) {
  return (quota == null ? void 0 : quota.tokenBasedBilling) === true && quota.unlimited === false && quota.hasQuota === true;
}
function usedPercentage(quota) {
  const remaining = quota == null ? void 0 : quota.percentRemaining;
  return isCreditQuota(quota) && typeof remaining === "number" && Number.isFinite(remaining) && remaining >= 0 && remaining <= 100 ? 100 - remaining : void 0;
}
function setupCopilotUsage(ctx, hub) {
  const ui = require("@opencode/ui");
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Dialog = ctx.GetService("Dialog");
  const changed = ctx.CreateSignal();
  let result;
  let loading = false;
  let failed = false;
  async function load(refresh) {
    if (loading) return;
    loading = true;
    failed = false;
    changed.Fire();
    try {
      const response = await Server.RpcAsync("copilot-usage", "get", { refresh });
      const payload = unwrapResponse(response);
      if (response.ok && payload) result = payload;
      else failed = true;
    } catch {
      failed = true;
    } finally {
      loading = false;
      changed.Fire();
    }
  }
  const timer = setInterval(() => {
    task.spawn(() => load(false));
  }, 5 * 6e4);
  ctx.Disposing.Connect(() => clearInterval(timer));
  task.spawn(() => load(false));
  function usageSummary() {
    var _a;
    changed.Version();
    const percent = usedPercentage((_a = result == null ? void 0 : result.data) == null ? void 0 : _a.quotas.premiumInteractions);
    if (typeof percent === "number") {
      return `${I18n.Number(percent, { maxFraction: 1 })}%`;
    }
  }
  function openUsage() {
    hub.set("copilot-usage");
    Dialog.Open("copilot-usage");
    task.spawn(() => load(false));
  }
  function closeUsage() {
    Dialog.Close();
    hub.set(null);
  }
  function meter(percent) {
    const value = Math.max(0, Math.min(100, percent));
    return ui.box({ key: "meter", w: "full", h: 10, radius: 5, fill: "surface-3" }, [
      ui.box({ key: "meter-fill", h: 10, w: `${value}%`, radius: 5, fill: "accent" })
    ]);
  }
  function stat(key, label, value) {
    return ui.col({ key, grow: 1, w: "30%", minW: 96, gap: 4 }, [
      ui.text(label, { size: 12, color: "text-weak", wrap: true }),
      ui.text(value, { size: 16, weight: "semibold", tabular: true, wrap: true })
    ]);
  }
  function timeRow(key, label, value) {
    return ui.row({ key, w: "full", justify: "between", align: "center", wrap: true, gap: 6 }, [
      ui.text(label, { size: 12, color: "text-weak" }),
      ui.text(value, { size: 12, tabular: true, shrink: true, minW: 0, wrap: true })
    ]);
  }
  function profileError(data) {
    switch (data.loginStatus) {
      case "unauthorized":
        return I18n.T("usage.profile.unauthorized");
      case "forbidden":
        return I18n.T("usage.profile.forbidden");
      case "rate_limited":
        return I18n.T("usage.profile.rateLimited");
      case "network_error":
        return I18n.T("usage.profile.network");
      case "invalid_response":
        return I18n.T("usage.profile.invalid");
      default:
        return "";
    }
  }
  function errorText() {
    if (failed) return I18n.T("usage.error.generic");
    switch (result == null ? void 0 : result.status) {
      case "not_authenticated":
        return I18n.T("usage.error.connection");
      case "unauthorized":
        return I18n.T("usage.error.unauthorized");
      case "forbidden":
        return I18n.T("usage.error.forbidden");
      case "network_error":
        return I18n.T("usage.error.network");
      case "invalid_response":
        return I18n.T("usage.error.response");
      case "rate_limited":
        return I18n.T("usage.error.rateLimited");
      default:
        return "";
    }
  }
  function quotaStatus(quota) {
    if (!quota) return I18n.T("common.unavailable");
    if (quota.unlimited === true) return I18n.T("usage.unlimited");
    if (quota.hasQuota === false) return I18n.T("usage.noQuota");
    if (quota.tokenBasedBilling === false) return I18n.T("usage.notTokenBilled");
    if (quota.tokenBasedBilling !== true) return I18n.T("usage.unknownBilling");
    return I18n.T("common.unavailable");
  }
  function usageDialog(view) {
    var _a, _b;
    const data = result == null ? void 0 : result.data;
    const quota = data == null ? void 0 : data.quotas.premiumInteractions;
    const creditMode = isCreditQuota(quota);
    const percent = usedPercentage(quota);
    const number = (value) => formatNumber(I18n, value, 2);
    const date = (value) => {
      const ms = parseDate(I18n, value);
      return ms === void 0 ? I18n.T("common.unavailable") : formatDate(I18n, ms);
    };
    const profileStatus = data && !data.login ? profileError(data) : "";
    const body = [
      ui.row({ key: "account", w: "full", gap: 12, align: "center", justify: "end", wrap: true }, [
        data ? ui.row({ key: "identity", grow: 1, shrink: true, minW: 160, gap: 12, align: "center" }, [
          ui.box({ key: "avatar", w: 36, h: 36, center: true, radius: 9, fill: "bg-base", border: "border-base" }, [
            ui.icon("github", { size: 18, color: "icon-base" })
          ]),
          ui.col({ key: "account-copy", grow: 1, shrink: true, minW: 0, gap: 2 }, [
            ui.text((_a = data.login) != null ? _a : I18n.T("usage.usernameUnavailable"), { size: 14, weight: "semibold", wrap: true }),
            ui.text((_b = data.plan) != null ? _b : I18n.T("common.unavailable"), { size: 12, color: "text-weak", wrap: true }),
            profileStatus ? ui.text(profileStatus, { size: 11, color: "text-weak", wrap: true }) : null
          ])
        ]) : null,
        ui.button({
          key: "refresh",
          text: I18n.T("common.refresh"),
          variant: "ghost",
          loading,
          disabled: loading,
          onPress: view.Handler(() => {
            task.spawn(() => load(true));
          })
        })
      ])
    ];
    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("usage.loading"), { size: 12, color: "text-weak" })
        ])
      );
    }
    const error = errorText();
    const stale = (result == null ? void 0 : result.stale) || failed && (result == null ? void 0 : result.data);
    if (error || stale) {
      body.push(
        ui.col({ key: "feedback", role: "status", gap: 4, pad: 10, radius: 6, border: "border-base", fill: "bg-base" }, [
          error ? ui.text(error, { size: 12, color: "status-danger-strong", wrap: true }) : null,
          stale ? ui.text(I18n.T("usage.stale"), { size: 12, color: "text-weak", wrap: true }) : null
        ])
      );
    }
    if (data) {
      body.push(
        ui.col({ key: "hero", w: "full", gap: 8 }, [
          ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
          typeof percent === "number" ? ui.text(`${I18n.Number(percent, { maxFraction: 1 })}%`, {
            size: 32,
            weight: "semibold",
            lineHeight: 36,
            tabular: true
          }) : ui.text(quotaStatus(quota), { size: 13, color: "text-weak", wrap: true }),
          typeof percent === "number" ? meter(percent) : null
        ]),
        ui.row({ key: "stats", w: "full", gap: 12, wrap: true }, [
          stat("used", I18n.T("usage.used"), number(creditMode ? quota == null ? void 0 : quota.creditsUsed : null)),
          stat("remaining", I18n.T("usage.remaining"), number(creditMode ? quota == null ? void 0 : quota.remaining : null)),
          stat("total", I18n.T("usage.total"), number(creditMode ? quota == null ? void 0 : quota.entitlement : null))
        ]),
        ui.col({ key: "times", w: "full", gap: 12 }, [
          ui.divider(),
          ui.col({ key: "rows", w: "full", gap: 8 }, [
            timeRow("reset", I18n.T("usage.reset"), date(data.resetDate)),
            timeRow("updated", I18n.T("usage.updated"), date(quota == null ? void 0 : quota.timestampUtc))
          ])
        ]),
        ui.text(I18n.T("usage.note"), {
          key: "note",
          size: 12,
          color: "text-weak",
          wrap: true
        })
      );
    }
    return ui.col({ key: "usage-dialog", w: "full" }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("usage.title"),
        description: I18n.T("usage.description"),
        closeLabel: I18n.T("common.close")
      }),
      ui.col({ key: "body", w: "full", px: 16, pb: 16, gap: 16 }, body),
      ui.divider({ key: "footer-divider" }),
      ui.row({ key: "footer", w: "full", px: 16, py: 12, justify: "end" }, [
        ui.button({
          key: "close",
          text: I18n.T("common.close"),
          variant: "neutral",
          onPress: view.Handler(closeUsage)
        })
      ])
    ]);
  }
  ctx.AddDialog({
    id: "copilot-usage",
    title: I18n.T("usage.title"),
    size: "normal",
    render: (view) => {
      var _a;
      return view.Memo(
        "usage",
        `${changed.Version()}|${(_a = result == null ? void 0 : result.fetchedAt) != null ? _a : 0}|${loading}|${failed}`,
        () => usageDialog(view)
      );
    },
    onDismiss: () => {
      hub.set(null);
    }
  });
  addSidebarAction(ctx, hub, {
    id: "copilot-usage",
    order: 20,
    icon: "github",
    label: () => I18n.T("usage.title"),
    summary: usageSummary,
    run: () => {
      if (Dialog.IsOpen("copilot-usage")) closeUsage();
      else openUsage();
    }
  });
  ctx.AddCommand({
    id: "open-copilot-usage",
    title: I18n.T("usage.open"),
    group: I18n.T("usage.title"),
    slash: { name: "copilot-usage" },
    run: openUsage
  });
}

// src/session-manager/favorites.ts
function belongsToServer(favorite, server, builtin) {
  return favorite.server === void 0 ? builtin : favorite.server === server;
}
function findFavorite(favorites, id, server, builtin) {
  return favorites.findIndex((favorite) => favorite.id === id && belongsToServer(favorite, server, builtin));
}

// src/session-manager/project-groups.ts
function normalizePath(path) {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:\//i.test(normalized) ? normalized.toLocaleLowerCase() : normalized;
}
function contains(directory, root) {
  const path = normalizePath(directory);
  const base = normalizePath(root);
  return path === base || path.startsWith(`${base}/`);
}
function groupSessionsByProject(sessions, projects, unknownTitle, query = "") {
  var _a;
  const groups = /* @__PURE__ */ new Map();
  const search = query.trim().toLocaleLowerCase();
  for (const session of sessions) {
    const candidates = ((_a = projects[session.serverID]) != null ? _a : []).filter((project2) => project2.id !== "global");
    const project = session.directory ? candidates.filter((item) => [item.canonical, ...item.sandboxes].some((root) => contains(session.directory, root))).sort((a, b) => b.canonical.length - a.canonical.length)[0] : candidates.find((item) => item.id === session.projectID);
    const directory = (project == null ? void 0 : project.canonical) || session.directory || "";
    const title = (project == null ? void 0 : project.name) || directory.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || unknownTitle;
    const key = JSON.stringify([session.serverID, directory ? normalizePath(directory) : null]);
    if (search && ![session.id, session.title, title, directory].some((value) => value.toLocaleLowerCase().includes(search))) {
      continue;
    }
    let group = groups.get(key);
    if (!group) {
      group = { key, title, directory, sessions: [] };
      groups.set(key, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}

// rune-gui/src/wide-dialog.ts
function addWideDialog(ctx, hub, spec) {
  const ui = require("@opencode/ui");
  const Dialog = ctx.GetService("Dialog");
  const Layout = ctx.GetService("Layout");
  const prefix = `odm-dialog-${spec.id}`;
  const first = `${prefix}-top-close`;
  const last = `${prefix}-bottom-close`;
  ctx.AddSlot({
    id: prefix,
    at: "window.overlay",
    render(view) {
      if (hub.active() !== spec.id || Dialog.AnyOpen()) return null;
      const content = spec.render(view, {
        headerClose: () => ui.frame({
          key: `${first}-edge`,
          pin: { right: 16, top: 16 },
          raise: true,
          keys: ["shift+Tab"],
          onKey: view.Handler(() => Layout.Focus(last))
        }, [ui.iconButton({
          key: first,
          icon: "close-small",
          label: spec.closeLabel(),
          size: "small",
          onPress: view.Handler(spec.close)
        })]),
        footerClose: () => ui.frame({
          key: `${last}-edge`,
          keys: ["Tab"],
          onKey: view.Handler(() => Layout.Focus(first))
        }, [ui.button({
          key: last,
          text: spec.closeLabel(),
          variant: "neutral",
          onPress: view.Handler(spec.close)
        })])
      });
      const close = view.Handler(spec.close);
      return ui.col({ key: `${prefix}-layer`, w: "full", h: "full", center: true }, [
        ui.box({
          key: `${prefix}-backdrop`,
          pin: { top: 0, right: 0, bottom: 0, left: 0 },
          fill: ui.hex("#00000055"),
          onPress: close
        }),
        ui.frame({
          key: `${prefix}-card`,
          // The runtime supports the dialog role; the 2.6.3 declaration omits it.
          role: "dialog",
          label: spec.title(),
          w: "90%",
          h: "90%",
          minH: 0,
          radius: 12,
          clip: true,
          fill: "bg-base",
          shadow: "overlay",
          focusReturn: sidebarActionKey(spec.id),
          keys: ["Escape"],
          onKey: close,
          // A press on the card's empty space should not reach the backdrop.
          onPress: () => {
          }
        }, [content])
      ]);
    }
  });
  return () => {
    var _a;
    if (Dialog.IsOpen("copilot-usage")) Dialog.Close();
    hub.set(spec.id);
    Layout.Focus((_a = spec.initialFocus) != null ? _a : first);
  };
}

// rune-gui/src/session-manager.ts
var PAGE_SIZE = 100;
var MIN_RECENT_CARD_WIDTH = 280;
var SEARCH_FIELD = "odm-manager-search";
function setupSessionManager(ctx, hub) {
  const ui = require("@opencode/ui");
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const Store = ctx.GetService("Store");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Sessions = ctx.GetService("Sessions");
  const favorites = Store.Value("favorites", []);
  const changed = ctx.CreateSignal();
  const editor = ctx.CreateEditor("");
  let sessions = [];
  let sessionsServer;
  let projects = {};
  let details = {};
  let loading = false;
  let failed = false;
  let clearBusy = false;
  let query = "";
  let generation = 0;
  const pinBusy = {};
  const collapsed = {};
  const expandedRecent = {};
  const searchCollapsed = {};
  editor.Changed.Connect((text) => {
    query = text;
    clearObject(searchCollapsed);
    changed.Fire();
  });
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") closeManager();
  });
  function refreshAfterServerChange() {
    if (hub.active() === "session-manager" && currentServer(Servers) !== sessionsServer) void load();
  }
  Servers.Changed.Connect(refreshAfterServerChange);
  Sessions.RoutedChanged.Connect(refreshAfterServerChange);
  function clearObject(target) {
    for (const key of Object.keys(target)) delete target[key];
  }
  function favoriteServer(favorite) {
    var _a;
    return (_a = favorite.server) != null ? _a : BUILTIN_SERVER;
  }
  function isPinned(id, server) {
    return findFavorite(favorites.Get(), id, server, server === BUILTIN_SERVER) >= 0;
  }
  function isPinnedCurrent() {
    var _a;
    const session = Sessions.Routed();
    return !!session && isPinned(session.id, (_a = session.serverId) != null ? _a : currentServer(Servers));
  }
  function togglePin(id, title, server, metadata) {
    const list = favorites.Get().slice();
    const index = findFavorite(list, id, server, server === BUILTIN_SERVER);
    if (index >= 0) {
      list.splice(index, 1);
      favorites.Set(list);
      Toast.Success(I18n.T("manager.unpinned"));
      changed.Fire();
      return;
    }
    const favorite = { id, title: title || I18n.T("common.untitled") };
    if (server !== BUILTIN_SERVER) favorite.server = server;
    if (metadata == null ? void 0 : metadata.projectID) favorite.projectID = metadata.projectID;
    if (metadata == null ? void 0 : metadata.directory) favorite.directory = metadata.directory;
    list.unshift(favorite);
    favorites.Set(list);
    Toast.Success(I18n.T("manager.pinned"));
    changed.Fire();
  }
  async function toggleSessionPin(id, server, directory, known) {
    var _a, _b, _c;
    const key = detailKey(server, id);
    if (pinBusy[key]) return;
    if (isPinned(id, server)) {
      togglePin(id, "", server);
      return;
    }
    pinBusy[key] = true;
    changed.Fire();
    try {
      const response = await Server.RequestAsync(
        "GET",
        `/api/session/${Server.EncodeUri(id)}`,
        void 0,
        { server }
      );
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
      const info = response.json;
      if (!isPinned(id, server)) {
        togglePin(id, info.title || (known == null ? void 0 : known.title) || "", server, {
          projectID: (_a = info.projectID) != null ? _a : known == null ? void 0 : known.projectID,
          directory: (_c = (_b = info.location) == null ? void 0 : _b.directory) != null ? _c : directory
        });
      }
    } catch {
      if (!isPinned(id, server)) {
        togglePin(id, (known == null ? void 0 : known.title) || "", server, {
          projectID: known == null ? void 0 : known.projectID,
          directory
        });
      }
    } finally {
      delete pinBusy[key];
      changed.Fire();
    }
  }
  async function listAllSessions(server, onlyGeneration) {
    var _a, _b;
    const collected = [];
    const seen = /* @__PURE__ */ new Set();
    const seenCursors = /* @__PURE__ */ new Set();
    let cursor;
    for (; ; ) {
      let path = `/api/session?parentID=null&archived=false&limit=${PAGE_SIZE}&order=desc`;
      if (cursor) path += `&cursor=${Server.EncodeUri(cursor)}`;
      const response = await Server.RequestAsync("GET", path, void 0, { server });
      if (onlyGeneration !== void 0 && onlyGeneration !== generation) return collected;
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
      const page = (_a = response.json) != null ? _a : {};
      const data = Array.isArray(page.data) ? page.data : [];
      for (const item of data) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push(item);
      }
      const next = (_b = page.cursor) == null ? void 0 : _b.next;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return collected;
  }
  async function loadProjects(token, server) {
    const keys = /* @__PURE__ */ new Set([server]);
    for (const favorite of favorites.Get()) keys.add(favoriteServer(favorite));
    const next = {};
    for (const key of keys) {
      const response = await Server.RequestAsync("GET", "/api/project", void 0, { server: key });
      if (token !== generation) return;
      if (response.ok && Array.isArray(response.json)) next[key] = response.json;
      else if (projects[key]) next[key] = projects[key];
    }
    projects = next;
  }
  async function loadFavoriteDetails(token, server) {
    const pending = favorites.Get().filter((favorite) => {
      const key = favoriteServer(favorite);
      return key !== server || !sessions.some((session) => session.id === favorite.id);
    });
    for (let index = 0; index < pending.length; index += 8) {
      const batch = pending.slice(index, index + 8);
      await Promise.all(
        batch.map(async (favorite) => {
          const key = favoriteServer(favorite);
          const cacheKey = detailKey(key, favorite.id);
          if (details[cacheKey]) return;
          const response = await Server.RequestAsync(
            "GET",
            `/api/session/${Server.EncodeUri(favorite.id)}`,
            void 0,
            { server: key }
          );
          if (token !== generation) return;
          if (response.ok && response.json) details[cacheKey] = response.json;
        })
      );
    }
  }
  async function load() {
    const token = ++generation;
    const server = currentServer(Servers);
    if (sessionsServer !== server) sessions = [];
    sessionsServer = server;
    loading = true;
    failed = false;
    details = {};
    changed.Fire();
    try {
      const all = await listAllSessions(server, token);
      if (token !== generation) return;
      sessions = all;
      await loadProjects(token, server);
      await loadFavoriteDetails(token, server);
    } catch {
      if (token === generation) failed = true;
    } finally {
      if (token === generation) {
        loading = false;
        changed.Fire();
      }
    }
  }
  function favoriteEntries() {
    const server = currentServer(Servers);
    return favorites.Get().map((favorite) => {
      var _a, _b, _c, _d;
      const key = favoriteServer(favorite);
      const live = key === sessionsServer ? sessions.find((session) => session.id === favorite.id) : void 0;
      const info = live != null ? live : details[detailKey(key, favorite.id)];
      return {
        id: favorite.id,
        title: (info == null ? void 0 : info.title) || favorite.title || I18n.T("common.untitled"),
        projectID: (_a = info == null ? void 0 : info.projectID) != null ? _a : favorite.projectID,
        directory: (_c = (_b = info == null ? void 0 : info.location) == null ? void 0 : _b.directory) != null ? _c : favorite.directory,
        serverID: key,
        description: info ? updatedDescription(I18n, (_d = info.time) == null ? void 0 : _d.updated) : key === server ? I18n.T("manager.notLoaded") : I18n.T("manager.otherServer")
      };
    });
  }
  function recentEntries() {
    const server = currentServer(Servers);
    if (server !== sessionsServer) return [];
    return sessions.filter((session) => !isPinned(session.id, server)).map((session) => {
      var _a, _b;
      return {
        id: session.id,
        title: session.title || I18n.T("common.untitled"),
        projectID: session.projectID,
        directory: (_a = session.location) == null ? void 0 : _a.directory,
        serverID: server,
        description: updatedDescription(I18n, (_b = session.time) == null ? void 0 : _b.updated)
      };
    });
  }
  function favoriteGroups() {
    return groupSessionsByProject(
      favoriteEntries(),
      projects,
      I18n.T("manager.unknownProject"),
      query
    );
  }
  function recentGroups() {
    return groupSessionsByProject(
      recentEntries(),
      projects,
      I18n.T("manager.unknownProject"),
      query
    );
  }
  function isExpanded(key) {
    if (query.trim()) return !searchCollapsed[key];
    if (key.startsWith("recent:")) return !!expandedRecent[key];
    return !collapsed[key];
  }
  function toggleProject(key) {
    if (query.trim()) {
      if (searchCollapsed[key]) delete searchCollapsed[key];
      else searchCollapsed[key] = true;
    } else if (key.startsWith("recent:")) {
      if (expandedRecent[key]) delete expandedRecent[key];
      else expandedRecent[key] = true;
    } else if (collapsed[key]) {
      delete collapsed[key];
    } else {
      collapsed[key] = true;
    }
    changed.Fire();
  }
  function expandAll() {
    clearObject(collapsed);
    clearObject(searchCollapsed);
    for (const group of recentGroups()) expandedRecent[`recent:${group.key}`] = true;
    changed.Fire();
  }
  function collapseAll() {
    clearObject(expandedRecent);
    for (const group of favoriteGroups()) {
      const key = `favorites:${group.key}`;
      if (query.trim()) searchCollapsed[key] = true;
      else collapsed[key] = true;
    }
    for (const group of recentGroups()) {
      const key = `recent:${group.key}`;
      if (query.trim()) searchCollapsed[key] = true;
      else collapsed[key] = true;
    }
    changed.Fire();
  }
  function resetSearch() {
    query = "";
    editor.SetText("");
    clearObject(searchCollapsed);
  }
  function resetManager() {
    editor.Blur();
    resetSearch();
    changed.Fire();
  }
  function closeManager() {
    if (hub.active() !== "session-manager") return;
    hub.set(null);
    resetManager();
  }
  async function openEntry(entry) {
    const response = await Server.RequestAsync(
      "GET",
      `/api/session/${Server.EncodeUri(entry.id)}`,
      void 0,
      { server: entry.serverID }
    );
    if (!response.ok) {
      Toast.Error(I18n.T("manager.openError"));
      return false;
    }
    Tabs.Open({ server: entry.serverID, sessionId: entry.id, focus: true });
    return true;
  }
  async function deleteEntry(entry) {
    var _a, _b;
    const server = entry.serverID === BUILTIN_SERVER ? I18n.T("manager.builtInServer") : (_b = (_a = Servers.List().find((item) => item.key === entry.serverID)) == null ? void 0 : _a.name) != null ? _b : entry.serverID;
    const confirmed = await confirmInManager({
      title: I18n.T("manager.deleteTitle"),
      body: I18n.T("manager.deleteBody", { title: entry.title, server }),
      confirmLabel: I18n.T("manager.deleteConfirm"),
      cancelLabel: I18n.T("common.cancel"),
      destructive: true
    }, `${entry.id}-delete`);
    if (!confirmed) return;
    const response = await Server.RequestAsync(
      "DELETE",
      `/api/session/${Server.EncodeUri(entry.id)}`,
      void 0,
      { server: entry.serverID }
    );
    if (!response.ok) {
      Toast.Error(I18n.T("manager.clearFailed"));
      return;
    }
    Toast.Success(I18n.T("manager.clearComplete", { count: 1 }));
    void load();
  }
  function canClearUnpinned() {
    changed.Version();
    return !clearBusy && currentServer(Servers) === BUILTIN_SERVER;
  }
  async function localFavoriteRoots(roots) {
    var _a, _b;
    const protectedIds = /* @__PURE__ */ new Set();
    for (const favorite of favorites.Get()) {
      if (!belongsToServer(favorite, BUILTIN_SERVER, true)) continue;
      let id = favorite.id;
      const chain = /* @__PURE__ */ new Set();
      while (id !== void 0 && !protectedIds.has(id)) {
        if (chain.has(id)) throw new Error("Circular session ancestry");
        chain.add(id);
        if (roots.has(id)) break;
        const response = await Server.RequestAsync(
          "GET",
          `/api/session/${Server.EncodeUri(id)}`,
          void 0,
          { server: BUILTIN_SERVER }
        );
        if (response.status === 404) break;
        const parent = (_a = response.json) == null ? void 0 : _a.parentID;
        if (!response.ok || ((_b = response.json) == null ? void 0 : _b.id) !== id || parent != null && (typeof parent !== "string" || !parent)) {
          throw new Error("Could not verify favorite ancestry");
        }
        id = parent != null ? parent : void 0;
      }
      for (const ancestor of chain) protectedIds.add(ancestor);
    }
    return protectedIds;
  }
  async function clearUnpinned() {
    if (!canClearUnpinned()) return;
    clearBusy = true;
    changed.Fire();
    let scanning;
    let deleting;
    try {
      scanning = Toast.Show({
        title: I18n.T("manager.clearScanning"),
        variant: "loading",
        persistent: true
      });
      const all = await listAllSessions(BUILTIN_SERVER);
      const rootIDs = new Set(all.map((session) => session.id));
      const keep = await localFavoriteRoots(rootIDs);
      scanning.Dismiss();
      scanning = void 0;
      if (currentServer(Servers) !== BUILTIN_SERVER) return;
      const targets = all.filter((session) => !keep.has(session.id));
      if (targets.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"));
        return;
      }
      const confirmed = await confirmInManager({
        title: I18n.T("manager.clearTitle"),
        body: I18n.T("manager.clearBody", { count: targets.length }),
        confirmLabel: I18n.T("manager.clearConfirm"),
        cancelLabel: I18n.T("common.cancel"),
        destructive: true
      }, "clear");
      if (!confirmed || currentServer(Servers) !== BUILTIN_SERVER) return;
      let version;
      let protectedIds = /* @__PURE__ */ new Set();
      async function refreshProtectedIds() {
        while (version !== favorites.Version()) {
          version = favorites.Version();
          protectedIds = await localFavoriteRoots(rootIDs);
        }
      }
      await refreshProtectedIds();
      if (currentServer(Servers) !== BUILTIN_SERVER) return;
      const deletions = targets.filter((session) => !protectedIds.has(session.id));
      if (deletions.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"));
        return;
      }
      deleting = Toast.Show({
        title: I18n.T("manager.clearDeleting", { count: deletions.length }),
        variant: "loading",
        persistent: true
      });
      let deleted = 0;
      let failedCount = 0;
      for (let index = 0; index < deletions.length; index += 8) {
        while (version !== favorites.Version()) await refreshProtectedIds();
        if (currentServer(Servers) !== BUILTIN_SERVER) break;
        const batch = deletions.slice(index, index + 8).filter((session) => !protectedIds.has(session.id));
        const results = await Promise.all(batch.map(async (session) => {
          try {
            const response = await Server.RequestAsync(
              "DELETE",
              `/api/session/${Server.EncodeUri(session.id)}`,
              void 0,
              { server: BUILTIN_SERVER }
            );
            return response.ok;
          } catch {
            return false;
          }
        }));
        for (const succeeded of results) {
          if (succeeded) deleted += 1;
          else failedCount += 1;
        }
      }
      deleting.Dismiss();
      deleting = void 0;
      Toast.Show({
        title: failedCount > 0 ? I18n.T("manager.clearPartial", { deleted, failed: failedCount }) : I18n.T("manager.clearComplete", { count: deleted }),
        variant: failedCount > 0 ? "error" : "success"
      });
      void load();
    } catch {
      scanning == null ? void 0 : scanning.Dismiss();
      deleting == null ? void 0 : deleting.Dismiss();
      Toast.Error(I18n.T("manager.clearFailed"));
    } finally {
      clearBusy = false;
      changed.Fire();
    }
  }
  async function confirmInManager(spec, returnTo) {
    const confirmed = await Dialog.ConfirmAsync(spec);
    if (hub.active() === "session-manager") {
      Layout.Focus(confirmed ? SEARCH_FIELD : returnTo);
    }
    return confirmed;
  }
  function sessionCard(view, kind, entry, tiled) {
    const actions = [
      ui.button({
        key: `${entry.id}-open`,
        text: I18n.T("manager.openSession"),
        size: "small",
        variant: "neutral",
        onPress: view.Handler(() => {
          void openEntry(entry).then((opened) => {
            if (opened) closeManager();
          });
        })
      })
    ];
    if (kind === "favorites") {
      actions.push(
        ui.button({
          key: `${entry.id}-unpin`,
          text: I18n.T("manager.unfavorite"),
          size: "small",
          variant: "neutral",
          onPress: view.Handler(() => togglePin(entry.id, entry.title, entry.serverID))
        })
      );
    } else {
      actions.push(
        ui.button({
          key: `${entry.id}-pin`,
          text: I18n.T("manager.favorite"),
          size: "small",
          variant: "neutral",
          disabled: !!pinBusy[detailKey(entry.serverID, entry.id)],
          onPress: view.Handler(() => {
            void toggleSessionPin(entry.id, entry.serverID, entry.directory, {
              title: entry.title,
              projectID: entry.projectID
            });
          })
        }),
        ui.button({
          key: `${entry.id}-delete`,
          text: I18n.T("manager.deleteConfirm"),
          size: "small",
          variant: "danger",
          onPress: view.Handler(() => {
            void deleteEntry(entry);
          })
        })
      );
    }
    return ui.col(
      {
        key: `${kind}:${entry.serverID}:${entry.id}`,
        w: tiled ? MIN_RECENT_CARD_WIDTH : "full",
        minW: tiled ? MIN_RECENT_CARD_WIDTH : 0,
        grow: tiled ? 1 : void 0,
        justify: "between",
        gap: 8,
        pad: 10,
        radius: 6,
        fill: "bg-base",
        border: "border-base"
      },
      [
        ui.col({ key: "copy", w: "full", minW: 0, gap: 3 }, [
          ui.text(entry.title, { size: 13, weight: "semibold", wrap: true, lineHeight: 18, dir: "auto" }),
          ui.text(entry.description, { size: 11, color: "text-weak", wrap: true })
        ]),
        ui.row(
          { key: "actions", w: "full", gap: 6, wrap: true, justify: "end", align: "center" },
          actions
        )
      ]
    );
  }
  function groupCards(view, kind, entries, narrow) {
    const tiled = kind === "recent" && !narrow && entries.length > 1;
    const cards = [];
    if (tiled) {
      for (let i = 0; i < entries.length; i += 2) {
        const pair = entries.slice(i, i + 2);
        cards.push(ui.row(
          { key: `pair:${pair[0].id}`, w: "full", wrap: true, align: "stretch", gap: 8 },
          pair.map((entry) => sessionCard(view, kind, entry, true))
        ));
      }
    } else {
      for (const entry of entries) cards.push(sessionCard(view, kind, entry, false));
    }
    return ui.col({ key: "cards", w: "full", gap: 8, pad: 10 }, cards);
  }
  function groupNode(view, kind, group, narrow) {
    const key = `${kind}:${group.key}`;
    const expanded = isExpanded(key);
    const count = group.sessions.length;
    return ui.col({ key: `group:${key}`, w: "full", radius: 8, border: "border-base" }, [
      ui.row(
        {
          key: `head:${key}`,
          w: "full",
          align: "center",
          gap: 8,
          px: 12,
          py: 8,
          corners: expanded ? [8, 8, 0, 0] : [8, 8, 8, 8],
          fill: "surface-1",
          hover: "surface-hover",
          cursor: "pointer",
          role: "button",
          focusable: true,
          label: `${group.title}, ${I18n.T("manager.sessions", { count })}`,
          help: group.directory || void 0,
          onPress: view.Handler(() => toggleProject(key))
        },
        [
          ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
          ui.col({ key: "group-copy", grow: 1, shrink: true, minW: 0, gap: 2 }, [
            ui.text(group.title, { size: 13, weight: "semibold", truncate: true }),
            group.directory ? ui.text(group.directory, { size: 11, color: "text-weak", truncate: true }) : null
          ]),
          ui.box({ key: "count", px: 7, py: 2, radius: 4, fill: "bg-base" }, [
            ui.text(I18n.Number(count), { size: 11, color: "text-weak", tabular: true })
          ])
        ]
      ),
      expanded ? ui.col({ key: `body:${key}`, w: "full" }, [
        ui.divider({ color: "border-base" }),
        groupCards(view, kind, group.sessions, narrow)
      ]) : null
    ]);
  }
  function section(view, kind, narrow) {
    const groups = kind === "favorites" ? favoriteGroups() : recentGroups();
    const title = I18n.T(kind === "favorites" ? "manager.favorites" : "manager.recent");
    const children = [
      ui.text(title, { key: "title", role: "heading", size: 14, weight: "semibold", pb: 2 })
    ];
    if (kind === "favorites") {
      if (groups.length === 0) {
        children.push(
          ui.text(
            I18n.T(
              favorites.Get().length > 0 ? "manager.emptyFavoriteMatches" : "manager.emptyFavorites"
            ),
            { key: "empty:favorites", size: 12, color: "text-weak", py: 6, wrap: true }
          )
        );
      }
    } else if (failed) {
      children.push(
        ui.text(I18n.T("manager.loadError"), {
          key: "error:recent",
          size: 12,
          color: "status-danger",
          wrap: true
        })
      );
    } else if (loading && sessions.length === 0) {
      children.push(
        ui.row({ key: "loading:recent", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("manager.loading"), { size: 12, color: "text-weak" })
        ])
      );
    } else if (groups.length === 0) {
      children.push(
        ui.text(I18n.T("manager.emptyRecent"), {
          key: "empty:recent",
          size: 12,
          color: "text-weak",
          py: 6,
          wrap: true
        })
      );
    }
    for (const group of groups) children.push(groupNode(view, kind, group, narrow));
    return ui.col({ key: `section:${kind}`, role: "region", label: title, w: "full", gap: 8 }, children);
  }
  function toolbar(view, narrow) {
    const builtIn = currentServer(Servers) === BUILTIN_SERVER;
    const search = ui.field({
      key: SEARCH_FIELD,
      editor,
      label: I18n.T("manager.filter"),
      placeholder: I18n.T("manager.filterPlaceholder"),
      icon: "magnifying-glass",
      keys: ["Escape"],
      size: "large",
      clearable: true,
      w: narrow ? "full" : 360,
      minW: narrow ? 0 : 220,
      shrink: true
    });
    const actions = ui.row({ key: "toolbar-actions", minW: 0, shrink: true, gap: 8, align: "center", wrap: true }, [
      ui.button({
        key: "expand",
        text: I18n.T("manager.expandAll"),
        variant: "neutral",
        onPress: view.Handler(expandAll)
      }),
      ui.button({
        key: "collapse",
        text: I18n.T("manager.collapseAll"),
        variant: "neutral",
        onPress: view.Handler(collapseAll)
      }),
      ui.button({
        key: "refresh",
        text: I18n.T("common.refresh"),
        variant: "neutral",
        loading,
        disabled: loading,
        onPress: view.Handler(() => {
          void load();
        })
      }),
      ui.button({
        key: "clear",
        text: I18n.T("manager.clear"),
        variant: "danger",
        loading: clearBusy,
        disabled: clearBusy || !builtIn,
        help: builtIn ? void 0 : I18n.T("manager.clearLocalOnly"),
        onPress: view.Handler(() => {
          void clearUnpinned();
        })
      })
    ]);
    const frame = { key: "toolbar", w: "full", gap: 10, px: 16, py: 10 };
    return narrow ? ui.col(frame, [search, actions]) : ui.row({ ...frame, align: "center", justify: "between", wrap: true }, [search, actions]);
  }
  function managerDialog(view, narrow, controls) {
    const favoritesPane = section(view, "favorites", narrow);
    const recentPane = section(view, "recent", narrow);
    const panes = { key: "panes", w: "full", grow: 1, minH: 0, shrink: true, px: 16, py: 12 };
    const scrollPane = { h: "full", minH: 0, scrollY: true, pr: 4, pb: 4 };
    return ui.col({ key: "manager-dialog", w: "full", h: "full", minH: 0 }, [
      controls.headerClose(),
      ui.col({ key: "header", w: "full", pr: 24 }, [
        ui.dialogHeader({
          title: I18n.T("manager.title"),
          description: I18n.T("manager.description"),
          hideClose: true
        })
      ]),
      toolbar(view, narrow),
      ui.divider({ key: "toolbar-divider" }),
      narrow ? ui.col({ ...panes, scrollY: true, gap: 16 }, [favoritesPane, recentPane]) : ui.row({ ...panes, gap: 12 }, [
        ui.col({ ...scrollPane, key: "favorites-pane", w: "36%", minW: 240 }, [favoritesPane]),
        ui.divider({ key: "split", vertical: true }),
        ui.col({ ...scrollPane, key: "recent-pane", grow: 1, minW: 0, shrink: true }, [recentPane])
      ]),
      ui.divider({ key: "footer-divider" }),
      ui.row({ key: "footer", w: "full", px: 16, py: 10, justify: "end" }, [
        controls.footerClose()
      ])
    ]);
  }
  const showManager = addWideDialog(ctx, hub, {
    id: "session-manager",
    title: () => I18n.T("manager.title"),
    closeLabel: () => I18n.T("manager.close"),
    initialFocus: SEARCH_FIELD,
    close: closeManager,
    render: (view, controls) => {
      const narrow = Layout.Narrow();
      const version = `${changed.Version()}|${favorites.Version()}|${editor.Version()}|${narrow}|${currentServer(Servers)}`;
      return view.Memo("manager", version, () => managerDialog(view, narrow, controls));
    }
  });
  function openManager() {
    showManager();
    void load();
  }
  addSidebarAction(ctx, hub, {
    id: "session-manager",
    order: 10,
    label: () => I18n.T("manager.title"),
    icon: "bullet-list",
    run: () => {
      if (hub.active() === "session-manager") closeManager();
      else openManager();
    }
  });
  ctx.AddCommand({
    id: "open-manager",
    title: I18n.T("manager.open"),
    group: I18n.T("manager.commandGroup"),
    slash: { name: "sessions" },
    run: openManager
  });
  ctx.AddCommand({
    id: "pin-current",
    title: I18n.T("manager.pinCurrent"),
    group: I18n.T("manager.commandGroup"),
    enabled: () => !!Sessions.Routed(),
    hidden: () => isPinnedCurrent(),
    run: () => {
      var _a;
      const session = Sessions.Routed();
      if (!session) return;
      void toggleSessionPin(
        session.id,
        (_a = session.serverId) != null ? _a : currentServer(Servers),
        session.directory,
        { title: session.title, projectID: session.projectId }
      );
    }
  });
  ctx.AddCommand({
    id: "unpin-current",
    title: I18n.T("manager.unpinCurrent"),
    group: I18n.T("manager.commandGroup"),
    enabled: () => !!Sessions.Routed(),
    hidden: () => !isPinnedCurrent(),
    run: () => {
      var _a;
      const session = Sessions.Routed();
      if (!session) return;
      void toggleSessionPin(
        session.id,
        (_a = session.serverId) != null ? _a : currentServer(Servers),
        session.directory,
        { title: session.title, projectID: session.projectId }
      );
    }
  });
  ctx.AddCommand({
    id: "clear-unpinned",
    title: I18n.T("manager.clear"),
    group: I18n.T("manager.commandGroup"),
    enabled: canClearUnpinned,
    run: clearUnpinned
  });
  ctx.AddSlot({
    id: "favorite",
    at: "session.header",
    render: (view, props) => {
      var _a, _b;
      const id = props.sessionId;
      if (!id) return null;
      const server = (_a = props.server) != null ? _a : currentServer(Servers);
      const pinned = isPinned(id, server);
      const busy = !!pinBusy[detailKey(server, id)];
      const hint = I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession");
      const label = I18n.T(pinned ? "manager.favorited" : "manager.favorite");
      return view.Memo(
        "favorite",
        `${id}|${server}|${(_b = props.directory) != null ? _b : ""}|${props.compact}|${changed.Version()}|${favorites.Version()}|${busy}|${pinned}`,
        () => ui.row({
          key: "favorite",
          role: "button",
          label: pinned ? `${label}: ${hint}` : hint,
          help: hint,
          minH: 28,
          align: "center",
          gap: 6,
          px: 8,
          radius: 6,
          fill: pinned ? "status-warning-bg" : "bg-base",
          border: pinned ? "status-warning" : "border-base",
          hover: pinned ? "status-warning-bg" : "surface-hover",
          press: "surface-press",
          focusable: !busy,
          disabled: busy,
          opacity: busy ? 0.6 : 1,
          onPress: view.Handler(() => {
            void toggleSessionPin(id, server, props.directory);
          })
        }, [
          ui.icon(pinned ? "odm-star-solid" : "odm-star-outline", {
            size: 16,
            color: pinned ? "status-warning" : "icon-base"
          }),
          props.compact ? null : ui.text(label, { size: 12, weight: "medium", noWrap: true })
        ])
      );
    }
  });
}

// rune-gui/src/workbuddy.ts
var MIN_ACCOUNT_CARD_WIDTH = 390;
function setupWorkBuddy(ctx, hub) {
  const ui = require("@opencode/ui");
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Layout = ctx.GetService("Layout");
  const changed = ctx.CreateSignal();
  let result;
  let loading = false;
  let failed = false;
  let checkingIn = false;
  let batchStatus = "";
  let disposed = false;
  const rewardTab = {};
  function credits(value) {
    return typeof value === "number" && Number.isFinite(value) ? I18n.Number(value, { maxFraction: 6 }) : "\u2014";
  }
  function expiry(value) {
    const ms = parseDate(I18n, value);
    return ms === void 0 ? I18n.T("workbuddy.expiresUnavailable") : I18n.Date(ms, "dateTime");
  }
  function accountName(account) {
    var _a, _b;
    const nick = (_a = account.nick) == null ? void 0 : _a.trim();
    const phone = (_b = account.phone) == null ? void 0 : _b.trim();
    if (nick && phone && !nick.includes(phone)) return `${nick} \xB7 ${phone}`;
    return nick || phone || I18n.T("workbuddy.accountUnavailable");
  }
  function percentRemaining(remaining, total) {
    return typeof remaining === "number" && typeof total === "number" && Number.isFinite(remaining) && Number.isFinite(total) && total > 0 ? Math.min(100, Math.max(0, Math.round(remaining / total * 100))) : null;
  }
  function updateBatchStatus(accounts) {
    if (!accounts || accounts.length === 0) {
      batchStatus = I18n.T("workbuddy.noAccounts");
      return;
    }
    const ready = accounts.filter((account) => account.checkedInToday === false).length;
    const unknown = accounts.filter((account) => account.checkedInToday === null).length;
    if (unknown > 0) {
      batchStatus = I18n.T("workbuddy.readyUnknown", { ready, unknown });
    } else if (ready === 0) {
      batchStatus = I18n.T("workbuddy.allClaimed");
    } else {
      batchStatus = I18n.T("workbuddy.readyCount", { ready, total: accounts.length });
    }
  }
  async function load(refresh) {
    if (loading || checkingIn) return;
    loading = true;
    failed = false;
    changed.Fire();
    try {
      const response = await Server.RpcAsync("workbuddy-usage", "get", { refresh });
      const payload = unwrapResponse(response);
      if (disposed) return;
      if (response.ok && payload) {
        result = payload;
        updateBatchStatus(payload.accounts);
      } else {
        failed = true;
      }
    } catch {
      if (!disposed) {
        failed = true;
        if (result) result = { ...result, stale: true };
      }
    } finally {
      if (!disposed) {
        loading = false;
        changed.Fire();
      }
    }
  }
  async function checkinAll() {
    var _a, _b;
    if (checkingIn || loading || disposed) return;
    checkingIn = true;
    changed.Fire();
    let summary;
    try {
      const response = await Server.RpcAsync("workbuddy-usage", "checkinAll", {});
      const payload = unwrapResponse(response);
      if (disposed) return;
      if (response.ok && payload) {
        if (result) {
          result = {
            ...result,
            accounts: payload.accounts,
            combinedBalanceText: payload.combinedBalanceText,
            lastUpdated: Date.now(),
            stale: payload.claimedCount > 0
          };
        }
        const failures = (payload.results || []).filter((item) => !item.success).length;
        summary = I18n.T("workbuddy.claimSummary", {
          claimed: (_a = payload.claimedCount) != null ? _a : 0,
          failed: failures,
          added: (_b = payload.totalAdded) != null ? _b : 0
        });
        batchStatus = summary;
      }
    } catch {
      if (!disposed) batchStatus = I18n.T("workbuddy.checkinFailed");
    } finally {
      if (!disposed) {
        checkingIn = false;
        changed.Fire();
      }
    }
    if (summary && !disposed) {
      await load(true);
      if (!disposed) {
        batchStatus = summary;
        changed.Fire();
      }
    }
  }
  const timer = setInterval(() => {
    task.spawn(() => load(false));
  }, 5 * 6e4);
  ctx.Disposing.Connect(() => {
    disposed = true;
    clearInterval(timer);
  });
  task.spawn(() => load(false));
  function openWorkBuddy() {
    showWorkBuddy();
    task.spawn(() => load(false));
  }
  function closeWorkBuddy() {
    if (hub.active() === "workbuddy-usage") hub.set(null);
  }
  function meter(percent) {
    const value = Math.max(0, Math.min(100, percent));
    return ui.box({ key: "meter", w: "full", h: 8, radius: 4, fill: "surface-3" }, [
      ui.box({ key: "meter-fill", h: 8, w: `${value}%`, radius: 4, fill: "accent" })
    ]);
  }
  function stat(key, label, value) {
    return ui.col({ key, grow: 1, w: 140, minW: 120, gap: 4 }, [
      ui.text(label, { size: 12, color: "text-weak", wrap: true }),
      ui.row({ key: "value", gap: 4, align: "end", wrap: true }, [
        ui.text(value, { size: 18, weight: "semibold", tabular: true, wrap: true, minW: 0 }),
        ui.text(I18n.T("workbuddy.credits"), { size: 11, color: "text-weak", pb: 2 })
      ])
    ]);
  }
  function rewardRow(packageInfo, selected, index) {
    return ui.col({ key: `reward-row:${index}`, w: "full" }, [
      index > 0 ? ui.divider() : null,
      ui.row({ w: "full", py: 9, gap: 8, wrap: true, justify: "between", align: "center" }, [
        ui.col({ key: "copy", minW: 180, grow: 1, shrink: true, gap: 3 }, [
          ui.text(I18n.T("workbuddy.rewardName"), { size: 12, weight: "semibold", wrap: true }),
          ui.text(
            I18n.T("workbuddy.rewardMeta", {
              used: credits(packageInfo.used),
              expires: expiry(packageInfo.expiresAt),
              source: packageInfo.source
            }),
            { size: 11, color: "text-weak", wrap: true }
          )
        ]),
        ui.row({ key: "remaining", gap: 5, align: "center", wrap: true }, [
          ui.text(I18n.T(selected === "expired" ? "workbuddy.unusedAtExpiry" : "workbuddy.remaining"), {
            size: 11,
            color: "text-weak"
          }),
          ui.text(credits(packageInfo.remaining), { size: 14, weight: "semibold", tabular: true })
        ])
      ])
    ]);
  }
  function rewardDetails(view, account) {
    var _a, _b, _c;
    const selected = (_a = rewardTab[account.providerId]) != null ? _a : "valid";
    const list = (_c = (_b = account.rewardCreditPackages) == null ? void 0 : _b[selected]) != null ? _c : null;
    let content;
    if (list === null) {
      content = ui.text(I18n.T("workbuddy.rewardUnavailable"), {
        size: 11,
        color: "text-weak"
      });
    } else if (list.length === 0) {
      content = ui.text(
        I18n.T("workbuddy.noRewards", {
          kind: (selected === "valid" ? I18n.T("workbuddy.valid") : I18n.T("workbuddy.expired")).toLowerCase()
        }),
        { size: 11, color: "text-weak" }
      );
    } else {
      content = ui.col(
        { key: "reward-list", w: "full" },
        list.map((packageInfo, index) => rewardRow(packageInfo, selected, index))
      );
    }
    return ui.col(
      {
        key: `reward:${account.providerId}`,
        w: "full",
        gap: 8,
        mt: 4,
        px: 12,
        py: 10,
        radius: 8,
        fill: "bg-base",
        border: "border-base"
      },
      [
        ui.col({ key: "heading", gap: 3 }, [
          ui.text(I18n.T("workbuddy.rewardDetails"), { size: 13, weight: "semibold", role: "heading" }),
          ui.text(I18n.T("workbuddy.rewardDetailsDescription"), { size: 11, color: "text-weak", wrap: true })
        ]),
        ui.row({
          key: `reward-tabs:${account.providerId}`,
          role: "group",
          label: I18n.T("workbuddy.creditValidity"),
          gap: 4,
          wrap: true,
          align: "center"
        }, ["valid", "expired"].map(
          (kind) => ui.button({
            key: kind,
            text: I18n.T(kind === "valid" ? "workbuddy.valid" : "workbuddy.expired"),
            size: "small",
            variant: selected === kind ? "neutral" : "ghost",
            pressed: selected === kind,
            onPress: view.Handler(() => {
              if (selected === kind) return;
              rewardTab[account.providerId] = kind;
              changed.Fire();
            })
          })
        )),
        content
      ]
    );
  }
  function category(view, account, kind, label, summary) {
    const percent = percentRemaining(summary == null ? void 0 : summary.remaining, summary == null ? void 0 : summary.total);
    const timing = kind === "base" ? (summary == null ? void 0 : summary.nextRefresh) ? I18n.T("workbuddy.nextRefresh", { date: expiry(summary.nextRefresh) }) : I18n.T("workbuddy.nextRefreshUnavailable") : (summary == null ? void 0 : summary.earliestExpiry) ? I18n.T("workbuddy.nearestExpiry", { date: expiry(summary.earliestExpiry) }) : I18n.T("workbuddy.nearestExpiryUnavailable");
    const usage = I18n.T("workbuddy.usedOf", { used: credits(summary == null ? void 0 : summary.used), total: credits(summary == null ? void 0 : summary.total) });
    const balance = percent !== null ? I18n.T("workbuddy.percentRemaining", { percent }) : I18n.T("workbuddy.remainingUnavailable");
    return ui.col({ key: `category:${kind}`, w: "full", gap: 6 }, [
      ui.text(label, { size: 13, weight: "medium" }),
      ui.row({ key: "meta", w: "full", justify: "between", align: "center", gap: 6, wrap: true }, [
        ui.text(timing, { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true }),
        ui.text(`${usage} \xB7 ${balance}`, { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true })
      ]),
      percent !== null ? meter(percent) : ui.text(I18n.T("workbuddy.usageUnavailable"), {
        size: 11,
        color: "text-weaker",
        wrap: true
      }),
      kind === "reward" ? rewardDetails(view, account) : null
    ]);
  }
  function accountCard(view, account, tiled) {
    var _a, _b, _c, _d;
    const name = accountName(account);
    const status = account.checkedInToday === null ? I18n.T("workbuddy.statusUnavailable") : account.checkedInToday ? I18n.T("workbuddy.claimedToday") : I18n.T("workbuddy.readyToClaim");
    return ui.col(
      {
        key: account.providerId,
        w: tiled ? MIN_ACCOUNT_CARD_WIDTH : "full",
        minW: tiled ? MIN_ACCOUNT_CARD_WIDTH : 0,
        grow: tiled ? 1 : void 0,
        gap: 12,
        pad: 16,
        radius: 10,
        fill: "surface-1",
        border: "border-base",
        role: "group",
        label: name
      },
      [
        ui.row({ key: "account-head", w: "full", gap: 10, align: "center", justify: "between", wrap: true }, [
          ui.row({ key: "identity", grow: 1, shrink: true, minW: 180, gap: 10, align: "center" }, [
            ui.box({ key: "avatar", w: 40, h: 40, radius: 10, fill: "bg-base", border: "border-base", center: true }, [
              ui.icon("brain", { size: 19, color: "accent" })
            ]),
            ui.col({ key: "account-copy", grow: 1, minW: 0, shrink: true, gap: 3, align: "start" }, [
              ui.text(name, { size: 14, weight: "semibold", role: "heading", dir: "auto", wrap: true }),
              account.modelsCount === null ? null : ui.badge({
                key: "models",
                text: I18n.T("workbuddy.modelsReady", { count: account.modelsCount })
              })
            ])
          ]),
          ui.row({ key: "gas", role: "group", label: I18n.T("workbuddy.status"), gap: 7, align: "center", wrap: true }, [
            ui.text(I18n.T("workbuddy.buddyGas"), { size: 12, weight: "medium" }),
            account.streakDays === null ? null : ui.badge({
              key: "streak",
              text: I18n.T("workbuddy.streak", { days: account.streakDays })
            }),
            ui.text(status, {
              size: 12,
              color: account.checkedInToday === null ? "text-weak" : account.checkedInToday ? "status-success" : "status-warning"
            })
          ])
        ]),
        ui.divider({ key: "heading-divider" }),
        ui.row({ key: "hero", w: "full", gap: 8, align: "end", wrap: true }, [
          ui.text(credits(account.totalCredits), { size: 26, weight: "bold", lineHeight: 30, tabular: true }),
          ui.text(I18n.T("workbuddy.totalRemaining"), { size: 13, color: "text-weak", pb: 3 })
        ]),
        ui.row({ key: "stats", w: "full", gap: 12, wrap: true }, [
          stat(
            "base",
            I18n.T("workbuddy.planBase"),
            credits((_b = (_a = account.baseCredits) == null ? void 0 : _a.remaining) != null ? _b : account.monthlyGrant)
          ),
          stat(
            "reward",
            I18n.T("workbuddy.reward"),
            credits((_d = (_c = account.rewardCredits) == null ? void 0 : _c.remaining) != null ? _d : account.bonusRewards)
          )
        ]),
        ui.divider({ key: "overview-divider" }),
        ui.col({ key: "overview", w: "full", gap: 12 }, [
          ui.text(I18n.T("workbuddy.creditOverview"), { size: 14, weight: "semibold", role: "heading" }),
          category(view, account, "base", I18n.T("workbuddy.planBase"), account.baseCredits),
          category(view, account, "reward", I18n.T("workbuddy.reward"), account.rewardCredits)
        ])
      ]
    );
  }
  function workBuddyDialog(view, narrow, controls) {
    var _a, _b;
    const accounts = (_a = result == null ? void 0 : result.accounts) != null ? _a : [];
    const allCheckedIn = accounts.length > 0 && accounts.every((account) => account.checkedInToday === true);
    const partial = (_b = result == null ? void 0 : result.accounts.some(
      (account) => account.totalCredits === null || account.checkedInToday === null
    )) != null ? _b : false;
    const body = [];
    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("workbuddy.loading"), { size: 12, color: "text-weak" })
        ])
      );
    }
    if (failed) {
      body.push(
        ui.text(I18n.T("workbuddy.failed"), {
          key: "error",
          size: 12,
          color: "status-danger",
          role: "status"
        })
      );
    }
    if (result == null ? void 0 : result.stale) {
      body.push(
        ui.text(I18n.T("workbuddy.stale"), {
          key: "stale",
          size: 12,
          color: "status-warning",
          role: "status"
        })
      );
    }
    if (partial) {
      body.push(
        ui.text(I18n.T("workbuddy.partial"), {
          key: "partial",
          size: 12,
          color: "status-warning",
          role: "status"
        })
      );
    }
    if (result && accounts.length === 0 && !loading && !failed) {
      body.push(
        ui.col({ key: "empty", w: "full", pad: 20, radius: 8, border: "border-base", fill: "surface-1" }, [
          ui.text(I18n.T("workbuddy.empty"), { size: 13, color: "text-weak", textAlign: "center", wrap: true })
        ])
      );
    }
    if (narrow || accounts.length < 2) {
      for (const account of accounts) body.push(accountCard(view, account, false));
    } else {
      for (let i = 0; i < accounts.length; i += 2) {
        const pair = accounts.slice(i, i + 2);
        body.push(ui.row(
          { key: `pair:${pair[0].providerId}`, w: "full", gap: 16, wrap: true, align: "stretch" },
          pair.map((account) => accountCard(view, account, true))
        ));
      }
    }
    const checkin = ui.row({ key: "checkin", minW: 0, shrink: true, gap: 10, wrap: true, align: "center" }, [
      ui.col({ key: "checkin-copy", maxW: 280, minW: 0, shrink: true, gap: 2 }, [
        ui.text(I18n.T("workbuddy.checkinTitle"), { size: 13, weight: "semibold" }),
        batchStatus ? ui.text(batchStatus, { size: 12, color: "text-weak", role: "status", wrap: true }) : null
      ]),
      ui.button({
        key: "checkin-all",
        text: checkingIn ? I18n.T("workbuddy.checkingIn") : allCheckedIn ? I18n.T("workbuddy.allCheckedIn") : I18n.T("workbuddy.checkinAll"),
        variant: "neutral",
        loading: checkingIn,
        disabled: checkingIn || loading || allCheckedIn || !accounts.some((account) => account.checkedInToday === false),
        onPress: view.Handler(() => {
          task.spawn(checkinAll);
        })
      }),
      ui.button({
        key: "refresh",
        text: I18n.T("common.refresh"),
        variant: "ghost",
        loading,
        disabled: loading || checkingIn,
        onPress: view.Handler(() => {
          task.spawn(() => load(true));
        })
      })
    ]);
    return ui.col({ key: "workbuddy-dialog", w: "full", h: "full", minH: 0 }, [
      controls.headerClose(),
      ui.row({ key: "header", w: "full", pl: 16, pr: 52, py: 16, gap: 12, wrap: true, align: "center" }, [
        ui.col({ key: "title-group", w: narrow ? "full" : void 0, grow: 1, shrink: true, minW: narrow ? 0 : 245, gap: 4 }, [
          ui.text(I18n.T("workbuddy.title"), { size: 15, weight: "semibold", lineHeight: 20, role: "heading", wrap: true }),
          ui.text(I18n.T("workbuddy.description"), { size: 13, color: "text-weak", wrap: true })
        ]),
        checkin
      ]),
      ui.divider({ key: "header-divider" }),
      ui.col(
        { key: "body", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, pad: 16, gap: 16 },
        body
      ),
      ui.divider({ key: "footer-divider" }),
      ui.row(
        {
          key: "footer",
          w: "full",
          px: 16,
          py: 12,
          gap: 12,
          align: "center",
          justify: "between"
        },
        [
          ui.text(
            result ? I18n.T("workbuddy.lastChecked", {
              date: I18n.Date(result.lastUpdated, "dateTime")
            }) : I18n.T("workbuddy.waiting"),
            { size: 12, color: "text-weak", shrink: true, minW: 0, wrap: true }
          ),
          controls.footerClose()
        ]
      )
    ]);
  }
  const showWorkBuddy = addWideDialog(ctx, hub, {
    id: "workbuddy-usage",
    title: () => I18n.T("workbuddy.title"),
    closeLabel: () => I18n.T("common.close"),
    close: closeWorkBuddy,
    render: (view, controls) => {
      const narrow = Layout.Narrow();
      return view.Memo("workbuddy", `${changed.Version()}|${narrow}`, () => workBuddyDialog(view, narrow, controls));
    }
  });
  addSidebarAction(ctx, hub, {
    id: "workbuddy-usage",
    order: 30,
    icon: "brain",
    label: () => I18n.T("workbuddy.shortTitle"),
    summary: () => {
      changed.Version();
      return result == null ? void 0 : result.combinedBalanceText;
    },
    run: () => {
      if (hub.active() === "workbuddy-usage") closeWorkBuddy();
      else openWorkBuddy();
    }
  });
  ctx.AddCommand({
    id: "open-workbuddy-usage",
    title: I18n.T("workbuddy.open"),
    group: I18n.T("workbuddy.shortTitle"),
    slash: { name: "workbuddy" },
    run: openWorkBuddy
  });
}

// rune-gui/src/init.ts
var plugin = require("@opencode/plugin");
module.exports = plugin.defineWindow((ctx) => {
  const hub = createDialogHub(ctx);
  setupSessionManager(ctx, hub);
  setupCopilotUsage(ctx, hub);
  setupWorkBuddy(ctx, hub);
});
