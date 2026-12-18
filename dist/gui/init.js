"use strict";

// rune-gui/src/dialog-hub.ts
function createDialogHub(ctx) {
  const changed = ctx.CreateSignal();
  let active = null;
  return {
    active: () => active,
    set(id) {
      if (active === id) return;
      active = id;
      changed.Fire();
    },
    changed
  };
}

// rune-gui/src/util.ts
function currentServer(Servers) {
  var _a;
  return (_a = Servers.Current()) != null ? _a : "local";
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
  function titlebarLabel() {
    var _a;
    const percent = usedPercentage((_a = result == null ? void 0 : result.data) == null ? void 0 : _a.quotas.premiumInteractions);
    if (typeof percent === "number") {
      return `${I18n.T("usage.title")} (${I18n.Number(percent, { maxFraction: 1 })}%)`;
    }
    return I18n.T("usage.title");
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
    return ui.box({ key: "meter", w: "full", h: 6, radius: 3, fill: "surface-3", clip: true }, [
      ui.box({ key: "meter-fill", h: 6, w: `${value}%`, radius: 3, fill: "accent" })
    ]);
  }
  function stat(key, label, value) {
    return ui.col(
      { key, grow: 1, minW: 0, gap: 2, px: 12, py: 8, radius: 8, fill: "surface-1" },
      [
        ui.text(label, { size: 11, color: "text-weak" }),
        ui.text(value, { size: 16, weight: "semibold", truncate: true })
      ]
    );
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
    if (!quota) return I18n.T("usage.unavailable");
    if (quota.unlimited === true) return I18n.T("usage.unlimited");
    if (quota.hasQuota === false) return I18n.T("usage.noQuota");
    if (quota.tokenBasedBilling === false) return I18n.T("usage.notTokenBilled");
    if (quota.tokenBasedBilling !== true) return I18n.T("usage.unknownBilling");
    return I18n.T("usage.unavailable");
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
    const body = [];
    if (data) {
      body.push(
        ui.row({ key: "account", w: "full", gap: 8, align: "center" }, [
          ui.icon("github", { size: 20, color: "icon-base" }),
          ui.col({ key: "account-copy", grow: 1, minW: 0, gap: 2 }, [
            ui.text((_a = data.login) != null ? _a : I18n.T("usage.usernameUnavailable"), {
              size: 14,
              weight: "semibold",
              truncate: true
            }),
            ui.text((_b = data.plan) != null ? _b : I18n.T("common.unavailable"), {
              size: 12,
              color: "text-weak",
              truncate: true
            }),
            data.login ? null : ui.text(profileError(data), {
              size: 11,
              color: "status-warning",
              wrap: true
            })
          ]),
          ui.button({
            key: "refresh",
            text: I18n.T("common.refresh"),
            variant: "ghost",
            size: "small",
            loading,
            disabled: loading,
            onPress: view.Handler(() => {
              task.spawn(() => load(true));
            })
          })
        ])
      );
    }
    if (loading && !result) {
      body.push(
        ui.row({ key: "loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("usage.loading"), { size: 12, color: "text-weak" })
        ])
      );
    }
    const error = errorText();
    if (error) {
      body.push(ui.text(error, { key: "error", size: 12, color: "status-danger", role: "status" }));
    }
    if ((result == null ? void 0 : result.stale) || failed && result) {
      body.push(
        ui.text(I18n.T("usage.stale"), {
          key: "stale",
          size: 12,
          color: "status-warning",
          role: "status"
        })
      );
    }
    if (data) {
      if (typeof percent === "number") {
        body.push(
          ui.col({ key: "hero", w: "full", gap: 6 }, [
            ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
            ui.row({ key: "hero-value", w: "full", gap: 12, align: "end" }, [
              ui.text(`${I18n.Number(percent, { maxFraction: 1 })}%`, {
                size: 32,
                weight: "bold",
                lineHeight: 36
              }),
              ui.text(`${number(quota == null ? void 0 : quota.remaining)} ${I18n.T("usage.remaining")}`, {
                size: 12,
                color: "text-weak",
                pb: 4
              })
            ]),
            meter(percent)
          ])
        );
      } else {
        body.push(
          ui.col({ key: "hero", w: "full", gap: 4 }, [
            ui.text(I18n.T("usage.usedPercent"), { size: 12, color: "text-weak" }),
            ui.text(quotaStatus(quota), { size: 14, weight: "medium", color: "text-weak" })
          ])
        );
      }
      body.push(
        ui.row({ key: "stats", w: "full", gap: 8 }, [
          stat("used", I18n.T("usage.used"), number(creditMode ? quota == null ? void 0 : quota.creditsUsed : null)),
          stat("remaining", I18n.T("usage.remaining"), number(creditMode ? quota == null ? void 0 : quota.remaining : null)),
          stat("total", I18n.T("usage.total"), number(creditMode ? quota == null ? void 0 : quota.entitlement : null))
        ])
      );
      body.push(
        ui.row({ key: "times", w: "full", gap: 8 }, [
          stat("reset", I18n.T("usage.reset"), date(data.resetDate)),
          stat("updated", I18n.T("usage.updated"), date(quota == null ? void 0 : quota.timestampUtc))
        ])
      );
      body.push(
        ui.text(I18n.T("usage.note"), {
          key: "note",
          size: 11,
          color: "text-weaker",
          wrap: true
        })
      );
    }
    return ui.col({ key: "usage-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("usage.title"),
        description: I18n.T("usage.description"),
        closeLabel: I18n.T("common.close")
      }),
      ui.divider({ key: "header-divider" }),
      ui.col({ key: "body", w: "full", grow: 1, minH: 0, scrollY: true, px: 16, py: 12, gap: 12 }, body),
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
    size: "large",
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
  ctx.AddTitlebarItem({
    id: "copilot-usage",
    show: () => ({
      label: titlebarLabel(),
      title: `opencode-desktop-manager: ${I18n.T("usage.open")}`,
      icon: "github",
      pressed: hub.active() === "copilot-usage"
    }),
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

// rune-gui/src/session-manager.ts
var PAGE_SIZE = 100;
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
  function clearObject(target) {
    for (const key of Object.keys(target)) delete target[key];
  }
  function favoriteServer(favorite) {
    var _a;
    return (_a = favorite.server) != null ? _a : "local";
  }
  function isPinned(id, server) {
    return findFavorite(favorites.Get(), id, server, server === "local") >= 0;
  }
  function isPinnedCurrent() {
    var _a;
    const session = Sessions.Routed();
    return !!session && isPinned(session.id, (_a = session.serverId) != null ? _a : currentServer(Servers));
  }
  function togglePin(id, title, server, metadata) {
    const list = favorites.Get().slice();
    const index = findFavorite(list, id, server, server === "local");
    if (index >= 0) {
      list.splice(index, 1);
      favorites.Set(list);
      Toast.Success(I18n.T("manager.unpinned"));
      changed.Fire();
      return;
    }
    const favorite = { id, title: title || I18n.T("common.untitled") };
    if (server !== "local") favorite.server = server;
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
  async function loadProjects(token) {
    const keys = /* @__PURE__ */ new Set();
    keys.add(currentServer(Servers));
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
  async function loadFavoriteDetails(token) {
    const server = currentServer(Servers);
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
    loading = true;
    failed = false;
    details = {};
    changed.Fire();
    try {
      const all = await listAllSessions(server, token);
      if (token !== generation) return;
      sessions = all;
      await loadProjects(token);
      await loadFavoriteDetails(token);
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
      const live = key === server ? sessions.find((session) => session.id === favorite.id) : void 0;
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
  function closeManager() {
    Dialog.Close();
    hub.set(null);
    resetSearch();
    changed.Fire();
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
    const confirmed = await Dialog.ConfirmAsync({
      title: I18n.T("manager.deleteTitle"),
      body: I18n.T("manager.deleteBody", { title: entry.title }),
      confirmLabel: I18n.T("manager.deleteConfirm"),
      cancelLabel: I18n.T("common.cancel"),
      destructive: true
    });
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
  async function clearUnpinned() {
    if (clearBusy) return;
    clearBusy = true;
    changed.Fire();
    let scanning;
    let deleting;
    try {
      const server = currentServer(Servers);
      scanning = Toast.Show({
        title: I18n.T("manager.clearScanning"),
        variant: "loading",
        persistent: true
      });
      const all = await listAllSessions(server);
      scanning.Dismiss();
      scanning = void 0;
      const keep = new Set(
        favorites.Get().filter((favorite) => favoriteServer(favorite) === server).map((favorite) => favorite.id)
      );
      const targets = all.filter((session) => !keep.has(session.id));
      if (targets.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"));
        return;
      }
      const confirmed = await Dialog.ConfirmAsync({
        title: I18n.T("manager.clearTitle"),
        body: I18n.T("manager.clearBody", { count: targets.length }),
        confirmLabel: I18n.T("manager.clearConfirm"),
        cancelLabel: I18n.T("common.cancel"),
        destructive: true
      });
      if (!confirmed) return;
      const latest = new Set(
        favorites.Get().filter((favorite) => favoriteServer(favorite) === server).map((favorite) => favorite.id)
      );
      const deletions = targets.filter((session) => !latest.has(session.id));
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
        const batch = deletions.slice(index, index + 8);
        const results = await Promise.all(
          batch.map(
            (session) => Server.RequestAsync(
              "DELETE",
              `/api/session/${Server.EncodeUri(session.id)}`,
              void 0,
              { server }
            )
          )
        );
        for (const result of results) {
          if (result.ok) deleted += 1;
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
  function version(view) {
    return [
      changed.Version(),
      favorites.Version(),
      editor.Version(),
      Layout.Narrow() ? "narrow" : "wide"
    ].join("|");
  }
  function sessionCard(view, kind, entry) {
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
        w: "full",
        gap: 8,
        pad: 10,
        radius: 6,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1
      },
      [
        ui.col({ key: "copy", w: "full", gap: 3 }, [
          ui.text(entry.title, { size: 13, weight: "semibold", wrap: true, lineHeight: 18 }),
          ui.text(entry.description, { size: 11, color: "text-weak", wrap: true })
        ]),
        ui.row(
          { key: "actions", w: "full", gap: 6, wrap: true, justify: "end", align: "center" },
          actions
        )
      ]
    );
  }
  function groupNode(view, kind, group) {
    const key = `${kind}:${group.key}`;
    const expanded = isExpanded(key);
    return ui.col({ key: `group:${key}`, w: "full", gap: 6, pt: 4 }, [
      ui.row(
        {
          key: `head:${key}`,
          w: "full",
          align: "center",
          gap: 8,
          px: 10,
          py: 6,
          radius: 6,
          fill: "surface-1",
          hover: "surface-hover",
          cursor: "pointer",
          role: "button",
          label: group.title,
          onPress: view.Handler(() => toggleProject(key))
        },
        [
          ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
          ui.col({ key: "group-copy", grow: 1, minW: 0, gap: 1 }, [
            ui.text(group.title, { size: 13, weight: "semibold", truncate: true }),
            group.directory ? ui.text(group.directory, { size: 10, color: "text-weaker", truncate: true }) : null
          ]),
          ui.text(I18n.T("manager.sessions", { count: group.sessions.length }), {
            size: 11,
            color: "text-weaker",
            noWrap: true
          })
        ]
      ),
      expanded ? ui.col(
        { key: `body:${key}`, w: "full", gap: 6, pl: 14 },
        group.sessions.map((entry) => sessionCard(view, kind, entry))
      ) : null
    ]);
  }
  function section(view, kind) {
    const groups = kind === "favorites" ? favoriteGroups() : recentGroups();
    const children = [
      ui.text(
        I18n.T(kind === "favorites" ? "manager.favorites" : "manager.recent"),
        { key: `title:${kind}`, size: 12, weight: "semibold", color: "text-weak", px: 8 }
      )
    ];
    if (kind === "favorites") {
      if (groups.length === 0) {
        children.push(
          ui.text(
            I18n.T(
              favorites.Get().length > 0 ? "manager.emptyFavoriteMatches" : "manager.emptyFavorites"
            ),
            { key: "empty:favorites", size: 12, color: "text-weak", px: 8, py: 4 }
          )
        );
      }
    } else if (failed) {
      children.push(
        ui.text(I18n.T("manager.loadError"), {
          key: "error:recent",
          size: 12,
          color: "status-danger",
          px: 8
        })
      );
    } else if (loading && sessions.length === 0) {
      children.push(
        ui.row({ key: "loading:recent", px: 8, gap: 8, align: "center" }, [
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
          px: 8
        })
      );
    }
    for (const group of groups) children.push(groupNode(view, kind, group));
    return ui.col({ key: `section:${kind}`, w: "full", gap: 8 }, children);
  }
  function toolbar(view) {
    return ui.row({ key: "toolbar", w: "full", gap: 8, align: "center", wrap: true }, [
      ui.field({
        key: "search",
        editor,
        placeholder: I18n.T("manager.filterPlaceholder"),
        icon: "magnifying-glass",
        size: "large",
        clearable: true,
        grow: 1,
        minW: 180
      }),
      ui.button({
        key: "expand",
        text: I18n.T("manager.expandAll"),
        variant: "ghost",
        size: "small",
        onPress: view.Handler(expandAll)
      }),
      ui.button({
        key: "collapse",
        text: I18n.T("manager.collapseAll"),
        variant: "ghost",
        size: "small",
        onPress: view.Handler(collapseAll)
      }),
      ui.button({
        key: "refresh",
        text: I18n.T("common.refresh"),
        variant: "ghost",
        size: "small",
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
        size: "small",
        loading: clearBusy,
        disabled: clearBusy,
        onPress: view.Handler(() => {
          void clearUnpinned();
        })
      })
    ]);
  }
  function managerDialog(view) {
    const favoritesPane = section(view, "favorites");
    const recentPane = section(view, "recent");
    const panes = Layout.Narrow() ? ui.col({ key: "narrow-panes", w: "full", grow: 1, minH: 0, scrollY: true, gap: 16 }, [
      favoritesPane,
      recentPane
    ]) : ui.row({ key: "wide-panes", w: "full", grow: 1, minH: 0, gap: 12 }, [
      ui.col(
        { key: "favorites-pane", grow: 1, minW: 0, minH: 0, scrollY: true, pr: 4 },
        [favoritesPane]
      ),
      ui.divider({ key: "split", vertical: true }),
      ui.col({ key: "recent-pane", grow: 1, minW: 0, minH: 0, scrollY: true, pl: 4 }, [
        recentPane
      ])
    ]);
    return ui.col({ key: "manager-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("manager.title"),
        description: I18n.T("manager.description"),
        closeLabel: I18n.T("manager.close")
      }),
      ui.divider({ key: "header-divider" }),
      ui.col({ key: "toolbar-wrap", w: "full", px: 16, py: 10 }, [toolbar(view)]),
      ui.divider({ key: "toolbar-divider" }),
      ui.box({ key: "panes", w: "full", grow: 1, minH: 0, px: 16, py: 10 }, [panes]),
      ui.divider({ key: "footer-divider" }),
      ui.row({ key: "footer", w: "full", px: 16, py: 12, justify: "end" }, [
        ui.button({
          key: "close",
          text: I18n.T("manager.close"),
          variant: "neutral",
          onPress: view.Handler(closeManager)
        })
      ])
    ]);
  }
  ctx.AddDialog({
    id: "session-manager",
    title: I18n.T("manager.title"),
    size: "x-large",
    render: (view) => view.Memo("manager", version(view), () => managerDialog(view)),
    onDismiss: () => {
      hub.set(null);
      resetSearch();
      changed.Fire();
    }
  });
  ctx.AddTitlebarItem({
    id: "session-manager",
    show: () => ({
      label: I18n.T("manager.title"),
      title: `opencode-desktop-manager: ${I18n.T("manager.open")}`,
      icon: "bullet-list",
      pressed: hub.active() === "session-manager"
    }),
    run: () => {
      if (Dialog.IsOpen("session-manager")) {
        closeManager();
      } else {
        hub.set("session-manager");
        Dialog.Open("session-manager");
        void load();
      }
    }
  });
  ctx.AddCommand({
    id: "open-manager",
    title: I18n.T("manager.open"),
    group: I18n.T("manager.commandGroup"),
    slash: { name: "sessions" },
    run: () => {
      hub.set("session-manager");
      Dialog.Open("session-manager");
      void load();
    }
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
    enabled: () => !clearBusy,
    run: () => {
      void clearUnpinned();
    }
  });
  ctx.AddSlot({
    id: "favorite",
    at: "session.header",
    render: (view, props) => {
      var _a;
      const id = props.sessionId;
      if (!id) return null;
      const server = (_a = props.server) != null ? _a : currentServer(Servers);
      const pinned = isPinned(id, server);
      const busy = !!pinBusy[detailKey(server, id)];
      return view.Memo(
        "favorite",
        `${id}|${server}|${props.compact ? "compact" : "full"}|${changed.Version()}|${favorites.Version()}|${busy}|${pinned}`,
        () => ui.button({
          key: "favorite",
          icon: pinned ? "star-filled" : "star",
          text: props.compact ? void 0 : I18n.T(pinned ? "manager.favorited" : "manager.favorite"),
          label: I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession"),
          help: I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession"),
          variant: "ghost",
          size: "small",
          disabled: busy,
          onPress: view.Handler(() => {
            void toggleSessionPin(id, server, props.directory);
          })
        })
      );
    }
  });
}

// rune-gui/src/workbuddy.ts
function setupWorkBuddy(ctx, hub) {
  const ui = require("@opencode/ui");
  const I18n = ctx.GetService("I18n");
  const Server = ctx.GetService("Server");
  const Dialog = ctx.GetService("Dialog");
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
    hub.set("workbuddy-usage");
    Dialog.Open("workbuddy-usage");
    task.spawn(() => load(false));
  }
  function closeWorkBuddy() {
    Dialog.Close();
    hub.set(null);
  }
  function meter(percent) {
    const value = Math.max(0, Math.min(100, percent));
    return ui.box({ key: "meter", w: "full", h: 6, radius: 3, fill: "surface-3", clip: true }, [
      ui.box({ key: "meter-fill", h: 6, w: `${value}%`, radius: 3, fill: "accent" })
    ]);
  }
  function stat(key, label, value) {
    return ui.col(
      { key, grow: 1, minW: 0, gap: 2, px: 12, py: 8, radius: 8, fill: "surface-2" },
      [
        ui.text(label, { size: 11, color: "text-weak" }),
        ui.text(`${value} ${I18n.T("workbuddy.credits")}`, {
          size: 15,
          weight: "semibold",
          truncate: true
        })
      ]
    );
  }
  function rewardRow(packageInfo, selected, index) {
    return ui.col(
      {
        key: `reward-row:${index}`,
        w: "full",
        gap: 2,
        px: 8,
        py: 6,
        radius: 6,
        fill: "surface-3"
      },
      [
        ui.text(I18n.T("workbuddy.rewardName"), { size: 11, weight: "medium" }),
        ui.text(
          `${selected === "expired" ? I18n.T("workbuddy.unusedAtExpiry") : I18n.T("workbuddy.remaining")} ${credits(packageInfo.remaining)}`,
          { size: 12, weight: "semibold" }
        ),
        ui.text(
          I18n.T("workbuddy.rewardMeta", {
            used: credits(packageInfo.used),
            expires: packageInfo.expiresAt ? expiry(packageInfo.expiresAt) : I18n.T("workbuddy.expiresUnavailable"),
            source: packageInfo.source
          }),
          { size: 10, color: "text-weak", wrap: true }
        )
      ]
    );
  }
  function rewardDetails(view, account) {
    var _a;
    const selected = (_a = rewardTab[account.providerId]) != null ? _a : "valid";
    const packages = account.rewardCreditPackages;
    const list = packages ? packages[selected] : null;
    const items = [
      { id: "valid", icon: "check", label: I18n.T("workbuddy.valid") },
      { id: "expired", icon: "clock", label: I18n.T("workbuddy.expired") }
    ];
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
        { key: `reward-list:${account.providerId}`, w: "full", gap: 6 },
        list.map((packageInfo, index) => rewardRow(packageInfo, selected, index))
      );
    }
    return ui.col(
      {
        key: `reward:${account.providerId}`,
        w: "full",
        gap: 6,
        mt: 4,
        pad: 10,
        radius: 8,
        fill: "surface-2"
      },
      [
        ui.text(I18n.T("workbuddy.rewardDetails"), { size: 12, weight: "semibold" }),
        ui.text(I18n.T("workbuddy.rewardDetailsDescription"), {
          size: 11,
          color: "text-weak",
          wrap: true
        }),
        ui.segmented({
          key: `reward-tabs:${account.providerId}`,
          items,
          value: selected,
          onChange: view.Handler((event) => {
            rewardTab[account.providerId] = event.value === "expired" ? "expired" : "valid";
            changed.Fire();
          })
        }),
        content
      ]
    );
  }
  function category(view, account, kind, label, summary) {
    const percent = percentRemaining(summary == null ? void 0 : summary.remaining, summary == null ? void 0 : summary.total);
    const timing = kind === "base" ? (summary == null ? void 0 : summary.nextRefresh) ? I18n.T("workbuddy.nextRefresh", { date: expiry(summary.nextRefresh) }) : I18n.T("workbuddy.nextRefreshUnavailable") : (summary == null ? void 0 : summary.earliestExpiry) ? I18n.T("workbuddy.nearestExpiry", { date: expiry(summary.earliestExpiry) }) : I18n.T("workbuddy.nearestExpiryUnavailable");
    return ui.col({ key: `category:${kind}:${account.providerId}`, w: "full", gap: 4 }, [
      ui.text(label, { size: 12, weight: "medium" }),
      ui.text(timing, { size: 11, color: "text-weak", wrap: true }),
      ui.text(
        `${I18n.T("workbuddy.usedOf", {
          used: credits(summary == null ? void 0 : summary.used),
          total: credits(summary == null ? void 0 : summary.total)
        })}${percent !== null ? ` \xB7 ${I18n.T("workbuddy.percentRemaining", { percent })}` : ` \xB7 ${I18n.T("workbuddy.remainingUnavailable")}`}`,
        { size: 11, color: "text-weak", wrap: true }
      ),
      percent !== null ? meter(percent) : ui.text(I18n.T("workbuddy.usageUnavailable"), {
        size: 11,
        color: "text-weaker",
        wrap: true
      }),
      kind === "reward" ? rewardDetails(view, account) : null
    ]);
  }
  function accountCard(view, account) {
    var _a, _b, _c, _d;
    const status = account.checkedInToday === null ? I18n.T("workbuddy.statusUnavailable") : account.checkedInToday ? I18n.T("workbuddy.claimedToday") : I18n.T("workbuddy.readyToClaim");
    return ui.col(
      {
        key: account.providerId,
        w: "full",
        gap: 10,
        pad: 12,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1
      },
      [
        ui.row({ key: "account-head", w: "full", gap: 10, align: "start" }, [
          ui.box(
            {
              key: "avatar",
              w: 32,
              h: 32,
              radius: 16,
              fill: "accent-subtle",
              center: true
            },
            [ui.icon("brain", { size: 16, color: "accent" })]
          ),
          ui.col({ key: "account-copy", grow: 1, minW: 0, gap: 3 }, [
            ui.row({ key: "name-row", gap: 8, align: "center", wrap: true }, [
              ui.text(accountName(account), { size: 14, weight: "semibold", truncate: true }),
              account.modelsCount !== null ? ui.pill({
                key: "models",
                text: I18n.T("workbuddy.modelsReady", { count: account.modelsCount }),
                tone: "accent"
              }) : null
            ]),
            ui.row({ key: "gas-row", gap: 8, align: "center", wrap: true }, [
              ui.text(I18n.T("workbuddy.buddyGas"), { size: 11, color: "text-weak" }),
              account.streakDays !== null ? ui.text(I18n.T("workbuddy.streak", { days: account.streakDays }), {
                size: 11,
                color: "status-warning"
              }) : null,
              ui.text(status, {
                size: 11,
                color: account.checkedInToday === false ? "status-warning" : account.checkedInToday === null ? "text-weaker" : "status-success"
              })
            ])
          ])
        ]),
        ui.col({ key: "hero", w: "full", gap: 2 }, [
          ui.text(credits(account.totalCredits), { size: 28, weight: "bold", lineHeight: 32 }),
          ui.text(I18n.T("workbuddy.totalRemaining"), { size: 11, color: "text-weak" })
        ]),
        ui.row({ key: "stats", w: "full", gap: 8 }, [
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
        ui.col({ key: "overview", w: "full", gap: 8 }, [
          ui.text(I18n.T("workbuddy.creditOverview"), { size: 12, weight: "semibold" }),
          category(view, account, "base", I18n.T("workbuddy.planBase"), account.baseCredits),
          category(view, account, "reward", I18n.T("workbuddy.reward"), account.rewardCredits)
        ])
      ]
    );
  }
  function workBuddyDialog(view) {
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
    body.push(
      ui.row(
        {
          key: "checkin",
          w: "full",
          gap: 12,
          align: "center",
          pad: 12,
          radius: 10,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
          wrap: true
        },
        [
          ui.col({ key: "checkin-copy", grow: 1, minW: 160, gap: 2 }, [
            ui.text(I18n.T("workbuddy.checkinTitle"), { size: 13, weight: "semibold" }),
            ui.text(batchStatus, {
              size: 11,
              color: "text-weak",
              role: "status",
              wrap: true
            })
          ]),
          ui.row({ key: "checkin-actions", gap: 8, align: "center" }, [
            ui.button({
              key: "checkin-all",
              text: checkingIn ? I18n.T("workbuddy.checkingIn") : allCheckedIn ? I18n.T("workbuddy.allCheckedIn") : I18n.T("workbuddy.checkinAll"),
              variant: "primary",
              size: "small",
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
              size: "small",
              loading,
              disabled: loading || checkingIn,
              onPress: view.Handler(() => {
                task.spawn(() => load(true));
              })
            })
          ])
        ]
      )
    );
    if (result && accounts.length === 0 && !loading && !failed) {
      body.push(
        ui.text(I18n.T("workbuddy.empty"), {
          key: "empty",
          size: 12,
          color: "text-weak",
          wrap: true
        })
      );
    }
    for (const account of accounts) body.push(accountCard(view, account));
    return ui.col({ key: "workbuddy-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("workbuddy.title"),
        description: I18n.T("workbuddy.description"),
        closeLabel: I18n.T("common.close")
      }),
      ui.divider({ key: "header-divider" }),
      ui.col(
        { key: "body", w: "full", grow: 1, minH: 0, scrollY: true, px: 16, py: 12, gap: 12 },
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
            { size: 11, color: "text-weak", truncate: true }
          ),
          ui.button({
            key: "close",
            text: I18n.T("common.close"),
            variant: "neutral",
            onPress: view.Handler(closeWorkBuddy)
          })
        ]
      )
    ]);
  }
  ctx.AddDialog({
    id: "workbuddy-usage",
    title: I18n.T("workbuddy.title"),
    size: "x-large",
    render: (view) => {
      var _a;
      return view.Memo(
        "workbuddy",
        `${changed.Version()}|${(_a = result == null ? void 0 : result.lastUpdated) != null ? _a : 0}|${loading}|${failed}|${checkingIn}`,
        () => workBuddyDialog(view)
      );
    },
    onDismiss: () => {
      hub.set(null);
    }
  });
  ctx.AddTitlebarItem({
    id: "workbuddy-usage",
    show: () => ({
      label: (result == null ? void 0 : result.combinedBalanceText) ? `${I18n.T("workbuddy.shortTitle")} (${result.combinedBalanceText})` : I18n.T("workbuddy.shortTitle"),
      title: `opencode-desktop-manager: ${I18n.T("workbuddy.open")}`,
      icon: "brain",
      pressed: hub.active() === "workbuddy-usage"
    }),
    run: () => {
      if (Dialog.IsOpen("workbuddy-usage")) closeWorkBuddy();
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
