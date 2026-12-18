import { findFavorite, type Favorite } from "../../src/session-manager/favorites"
import { groupSessionsByProject, type ProjectGroup, type ProjectInfo } from "../../src/session-manager/project-groups"
import type { DialogHub } from "./dialog-hub"
import { currentServer, detailKey, updatedDescription } from "./util"

interface ApiSession {
  id: string
  title: string
  projectID: string
  location?: { directory?: string }
  time?: { created?: number; updated?: number }
}

interface Entry {
  id: string
  title: string
  projectID?: string
  directory?: string
  serverID: string
  description: string
}

const PAGE_SIZE = 100

export function setupSessionManager(ctx: WindowContext, hub: DialogHub): void {
  const ui: UiLibrary = require("@opencode/ui")
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Store = ctx.GetService("Store")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Sessions = ctx.GetService("Sessions")

  const favorites = Store.Value<Favorite[]>("favorites", [])
  const changed = ctx.CreateSignal()
  const editor = ctx.CreateEditor("")

  let sessions: ApiSession[] = []
  let projects: Record<string, ProjectInfo[]> = {}
  let details: Record<string, ApiSession> = {}
  let loading = false
  let failed = false
  let clearBusy = false
  let query = ""
  let generation = 0
  const pinBusy: Record<string, boolean> = {}
  const collapsed: Record<string, boolean> = {}
  const expandedRecent: Record<string, boolean> = {}
  const searchCollapsed: Record<string, boolean> = {}

  editor.Changed.Connect((text) => {
    query = text
    clearObject(searchCollapsed)
    changed.Fire()
  })

  function clearObject(target: Record<string, boolean>): void {
    for (const key of Object.keys(target)) delete target[key]
  }

  function favoriteServer(favorite: Favorite): string {
    return favorite.server ?? "local"
  }

  function isPinned(id: string, server: string): boolean {
    return findFavorite(favorites.Get(), id, server, server === "local") >= 0
  }

  function isPinnedCurrent(): boolean {
    const session = Sessions.Routed()
    return !!session && isPinned(session.id, session.serverId ?? currentServer(Servers))
  }

  function togglePin(
    id: string,
    title: string,
    server: string,
    metadata?: { projectID?: string; directory?: string },
  ): void {
    const list = favorites.Get().slice()
    const index = findFavorite(list, id, server, server === "local")
    if (index >= 0) {
      list.splice(index, 1)
      favorites.Set(list)
      Toast.Success(I18n.T("manager.unpinned"))
      changed.Fire()
      return
    }
    const favorite: Favorite = { id, title: title || I18n.T("common.untitled") }
    if (server !== "local") favorite.server = server
    if (metadata?.projectID) favorite.projectID = metadata.projectID
    if (metadata?.directory) favorite.directory = metadata.directory
    list.unshift(favorite)
    favorites.Set(list)
    Toast.Success(I18n.T("manager.pinned"))
    changed.Fire()
  }

  async function toggleSessionPin(
    id: string,
    server: string,
    directory?: string,
    known?: { title?: string; projectID?: string },
  ): Promise<void> {
    const key = detailKey(server, id)
    if (pinBusy[key]) return
    if (isPinned(id, server)) {
      togglePin(id, "", server)
      return
    }
    pinBusy[key] = true
    changed.Fire()
    try {
      const response = await Server.RequestAsync(
        "GET",
        `/api/session/${Server.EncodeUri(id)}`,
        undefined,
        { server },
      )
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`)
      const info = response.json as ApiSession
      if (!isPinned(id, server)) {
        togglePin(id, info.title || known?.title || "", server, {
          projectID: info.projectID ?? known?.projectID,
          directory: info.location?.directory ?? directory,
        })
      }
    } catch {
      // Keep a known session favoritable when its title is temporarily unavailable.
      if (!isPinned(id, server)) {
        togglePin(id, known?.title || "", server, {
          projectID: known?.projectID,
          directory,
        })
      }
    } finally {
      delete pinBusy[key]
      changed.Fire()
    }
  }

  async function listAllSessions(server: string, onlyGeneration?: number): Promise<ApiSession[]> {
    const collected: ApiSession[] = []
    const seen = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    for (;;) {
      let path = `/api/session?parentID=null&archived=false&limit=${PAGE_SIZE}&order=desc`
      if (cursor) path += `&cursor=${Server.EncodeUri(cursor)}`
      const response = await Server.RequestAsync("GET", path, undefined, { server })
      if (onlyGeneration !== undefined && onlyGeneration !== generation) return collected
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`)
      const page = response.json ?? {}
      const data: ApiSession[] = Array.isArray(page.data) ? page.data : []
      for (const item of data) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        collected.push(item)
      }
      const next = page.cursor?.next
      if (!next || seenCursors.has(next)) break
      seenCursors.add(next)
      cursor = next
    }
    return collected
  }

  async function loadProjects(token: number): Promise<void> {
    const keys = new Set<string>()
    keys.add(currentServer(Servers))
    for (const favorite of favorites.Get()) keys.add(favoriteServer(favorite))
    const next: Record<string, ProjectInfo[]> = {}
    for (const key of keys) {
      const response = await Server.RequestAsync("GET", "/api/project", undefined, { server: key })
      if (token !== generation) return
      if (response.ok && Array.isArray(response.json)) next[key] = response.json
      else if (projects[key]) next[key] = projects[key]
    }
    projects = next
  }

  async function loadFavoriteDetails(token: number): Promise<void> {
    const server = currentServer(Servers)
    const pending = favorites.Get().filter((favorite) => {
      const key = favoriteServer(favorite)
      return key !== server || !sessions.some((session) => session.id === favorite.id)
    })
    for (let index = 0; index < pending.length; index += 8) {
      const batch = pending.slice(index, index + 8)
      await Promise.all(
        batch.map(async (favorite) => {
          const key = favoriteServer(favorite)
          const cacheKey = detailKey(key, favorite.id)
          if (details[cacheKey]) return
          const response = await Server.RequestAsync(
            "GET",
            `/api/session/${Server.EncodeUri(favorite.id)}`,
            undefined,
            { server: key },
          )
          if (token !== generation) return
          if (response.ok && response.json) details[cacheKey] = response.json as ApiSession
        }),
      )
    }
  }

  async function load(): Promise<void> {
    const token = ++generation
    const server = currentServer(Servers)
    loading = true
    failed = false
    details = {}
    changed.Fire()
    try {
      const all = await listAllSessions(server, token)
      if (token !== generation) return
      sessions = all
      await loadProjects(token)
      await loadFavoriteDetails(token)
    } catch {
      if (token === generation) failed = true
    } finally {
      if (token === generation) {
        loading = false
        changed.Fire()
      }
    }
  }

  function favoriteEntries(): Entry[] {
    const server = currentServer(Servers)
    return favorites.Get().map((favorite) => {
      const key = favoriteServer(favorite)
      const live = key === server ? sessions.find((session) => session.id === favorite.id) : undefined
      const info = live ?? details[detailKey(key, favorite.id)]
      return {
        id: favorite.id,
        title: info?.title || favorite.title || I18n.T("common.untitled"),
        projectID: info?.projectID ?? favorite.projectID,
        directory: info?.location?.directory ?? favorite.directory,
        serverID: key,
        description: info
          ? updatedDescription(I18n, info.time?.updated)
          : key === server
            ? I18n.T("manager.notLoaded")
            : I18n.T("manager.otherServer"),
      }
    })
  }

  function recentEntries(): Entry[] {
    const server = currentServer(Servers)
    return sessions
      .filter((session) => !isPinned(session.id, server))
      .map((session) => ({
        id: session.id,
        title: session.title || I18n.T("common.untitled"),
        projectID: session.projectID,
        directory: session.location?.directory,
        serverID: server,
        description: updatedDescription(I18n, session.time?.updated),
      }))
  }

  function favoriteGroups(): ProjectGroup<Entry>[] {
    return groupSessionsByProject(
      favoriteEntries(),
      projects,
      I18n.T("manager.unknownProject"),
      query,
    )
  }

  function recentGroups(): ProjectGroup<Entry>[] {
    return groupSessionsByProject(
      recentEntries(),
      projects,
      I18n.T("manager.unknownProject"),
      query,
    )
  }

  function isExpanded(key: string): boolean {
    if (query.trim()) return !searchCollapsed[key]
    if (key.startsWith("recent:")) return !!expandedRecent[key]
    return !collapsed[key]
  }

  function toggleProject(key: string): void {
    if (query.trim()) {
      if (searchCollapsed[key]) delete searchCollapsed[key]
      else searchCollapsed[key] = true
    } else if (key.startsWith("recent:")) {
      if (expandedRecent[key]) delete expandedRecent[key]
      else expandedRecent[key] = true
    } else if (collapsed[key]) {
      delete collapsed[key]
    } else {
      collapsed[key] = true
    }
    changed.Fire()
  }

  function expandAll(): void {
    clearObject(collapsed)
    clearObject(searchCollapsed)
    for (const group of recentGroups()) expandedRecent[`recent:${group.key}`] = true
    changed.Fire()
  }

  function collapseAll(): void {
    clearObject(expandedRecent)
    for (const group of favoriteGroups()) {
      const key = `favorites:${group.key}`
      if (query.trim()) searchCollapsed[key] = true
      else collapsed[key] = true
    }
    for (const group of recentGroups()) {
      const key = `recent:${group.key}`
      if (query.trim()) searchCollapsed[key] = true
      else collapsed[key] = true
    }
    changed.Fire()
  }

  function resetSearch(): void {
    query = ""
    editor.SetText("")
    clearObject(searchCollapsed)
  }

  function closeManager(): void {
    Dialog.Close()
    hub.set(null)
    resetSearch()
    changed.Fire()
  }

  async function openEntry(entry: Entry): Promise<boolean> {
    const response = await Server.RequestAsync(
      "GET",
      `/api/session/${Server.EncodeUri(entry.id)}`,
      undefined,
      { server: entry.serverID },
    )
    if (!response.ok) {
      Toast.Error(I18n.T("manager.openError"))
      return false
    }
    Tabs.Open({ server: entry.serverID, sessionId: entry.id, focus: true })
    return true
  }

  async function deleteEntry(entry: Entry): Promise<void> {
    const confirmed = await Dialog.ConfirmAsync({
      title: I18n.T("manager.deleteTitle"),
      body: I18n.T("manager.deleteBody", { title: entry.title }),
      confirmLabel: I18n.T("manager.deleteConfirm"),
      cancelLabel: I18n.T("common.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    const response = await Server.RequestAsync(
      "DELETE",
      `/api/session/${Server.EncodeUri(entry.id)}`,
      undefined,
      { server: entry.serverID },
    )
    if (!response.ok) {
      Toast.Error(I18n.T("manager.clearFailed"))
      return
    }
    Toast.Success(I18n.T("manager.clearComplete", { count: 1 }))
    void load()
  }

  async function clearUnpinned(): Promise<void> {
    if (clearBusy) return
    clearBusy = true
    changed.Fire()
    let scanning: ReturnType<typeof Toast.Show> | undefined
    let deleting: ReturnType<typeof Toast.Show> | undefined
    try {
      const server = currentServer(Servers)
      scanning = Toast.Show({
        title: I18n.T("manager.clearScanning"),
        variant: "loading",
        persistent: true,
      })
      const all = await listAllSessions(server)
      scanning.Dismiss()
      scanning = undefined
      const keep = new Set(
        favorites
          .Get()
          .filter((favorite) => favoriteServer(favorite) === server)
          .map((favorite) => favorite.id),
      )
      const targets = all.filter((session) => !keep.has(session.id))
      if (targets.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"))
        return
      }
      const confirmed = await Dialog.ConfirmAsync({
        title: I18n.T("manager.clearTitle"),
        body: I18n.T("manager.clearBody", { count: targets.length }),
        confirmLabel: I18n.T("manager.clearConfirm"),
        cancelLabel: I18n.T("common.cancel"),
        destructive: true,
      })
      if (!confirmed) return
      const latest = new Set(
        favorites
          .Get()
          .filter((favorite) => favoriteServer(favorite) === server)
          .map((favorite) => favorite.id),
      )
      const deletions = targets.filter((session) => !latest.has(session.id))
      if (deletions.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"))
        return
      }
      deleting = Toast.Show({
        title: I18n.T("manager.clearDeleting", { count: deletions.length }),
        variant: "loading",
        persistent: true,
      })
      let deleted = 0
      let failedCount = 0
      for (let index = 0; index < deletions.length; index += 8) {
        const batch = deletions.slice(index, index + 8)
        const results = await Promise.all(
          batch.map((session) =>
            Server.RequestAsync(
              "DELETE",
              `/api/session/${Server.EncodeUri(session.id)}`,
              undefined,
              { server },
            ),
          ),
        )
        for (const result of results) {
          if (result.ok) deleted += 1
          else failedCount += 1
        }
      }
      deleting.Dismiss()
      deleting = undefined
      Toast.Show({
        title:
          failedCount > 0
            ? I18n.T("manager.clearPartial", { deleted, failed: failedCount })
            : I18n.T("manager.clearComplete", { count: deleted }),
        variant: failedCount > 0 ? "error" : "success",
      })
      void load()
    } catch {
      scanning?.Dismiss()
      deleting?.Dismiss()
      Toast.Error(I18n.T("manager.clearFailed"))
    } finally {
      clearBusy = false
      changed.Fire()
    }
  }

  function version(view: View): string {
    return [
      changed.Version(),
      favorites.Version(),
      editor.Version(),
      Layout.Narrow() ? "narrow" : "wide",
    ].join("|")
  }

  function sessionCard(view: View, kind: "favorites" | "recent", entry: Entry): UiNode {
    const actions: UiNode[] = [
      ui.button({
        key: `${entry.id}-open`,
        text: I18n.T("manager.openSession"),
        size: "small",
        variant: "neutral",
        onPress: view.Handler(() => {
          void openEntry(entry).then((opened) => {
            if (opened) closeManager()
          })
        }),
      }),
    ]
    if (kind === "favorites") {
      actions.push(
        ui.button({
          key: `${entry.id}-unpin`,
          text: I18n.T("manager.unfavorite"),
          size: "small",
          variant: "neutral",
          onPress: view.Handler(() => togglePin(entry.id, entry.title, entry.serverID)),
        }),
      )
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
              projectID: entry.projectID,
            })
          }),
        }),
        ui.button({
          key: `${entry.id}-delete`,
          text: I18n.T("manager.deleteConfirm"),
          size: "small",
          variant: "danger",
          onPress: view.Handler(() => {
            void deleteEntry(entry)
          }),
        }),
      )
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
        borderWidth: 1,
      },
      [
        ui.col({ key: "copy", w: "full", gap: 3 }, [
          ui.text(entry.title, { size: 13, weight: "semibold", wrap: true, lineHeight: 18 }),
          ui.text(entry.description, { size: 11, color: "text-weak", wrap: true }),
        ]),
        ui.row(
          { key: "actions", w: "full", gap: 6, wrap: true, justify: "end", align: "center" },
          actions,
        ),
      ],
    )
  }

  function groupNode(view: View, kind: "favorites" | "recent", group: ProjectGroup<Entry>): UiNode {
    const key = `${kind}:${group.key}`
    const expanded = isExpanded(key)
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
          onPress: view.Handler(() => toggleProject(key)),
        },
        [
          ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
          ui.col({ key: "group-copy", grow: 1, minW: 0, gap: 1 }, [
            ui.text(group.title, { size: 13, weight: "semibold", truncate: true }),
            group.directory
              ? ui.text(group.directory, { size: 10, color: "text-weaker", truncate: true })
              : null,
          ]),
          ui.text(I18n.T("manager.sessions", { count: group.sessions.length }), {
            size: 11,
            color: "text-weaker",
            noWrap: true,
          }),
        ],
      ),
      expanded
        ? ui.col(
            { key: `body:${key}`, w: "full", gap: 6, pl: 14 },
            group.sessions.map((entry) => sessionCard(view, kind, entry)),
          )
        : null,
    ])
  }

  function section(view: View, kind: "favorites" | "recent"): UiNode {
    const groups = kind === "favorites" ? favoriteGroups() : recentGroups()
    const children: (UiNode | null)[] = [
      ui.text(
        I18n.T(kind === "favorites" ? "manager.favorites" : "manager.recent"),
        { key: `title:${kind}`, size: 12, weight: "semibold", color: "text-weak", px: 8 },
      ),
    ]
    if (kind === "favorites") {
      if (groups.length === 0) {
        children.push(
          ui.text(
            I18n.T(
              favorites.Get().length > 0
                ? "manager.emptyFavoriteMatches"
                : "manager.emptyFavorites",
            ),
            { key: "empty:favorites", size: 12, color: "text-weak", px: 8, py: 4 },
          ),
        )
      }
    } else if (failed) {
      children.push(
        ui.text(I18n.T("manager.loadError"), {
          key: "error:recent",
          size: 12,
          color: "status-danger",
          px: 8,
        }),
      )
    } else if (loading && sessions.length === 0) {
      children.push(
        ui.row({ key: "loading:recent", px: 8, gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("manager.loading"), { size: 12, color: "text-weak" }),
        ]),
      )
    } else if (groups.length === 0) {
      children.push(
        ui.text(I18n.T("manager.emptyRecent"), {
          key: "empty:recent",
          size: 12,
          color: "text-weak",
          px: 8,
        }),
      )
    }
    for (const group of groups) children.push(groupNode(view, kind, group))
    return ui.col({ key: `section:${kind}`, w: "full", gap: 8 }, children)
  }

  function toolbar(view: View): UiNode {
    return ui.row({ key: "toolbar", w: "full", gap: 8, align: "center", wrap: true }, [
      ui.field({
        key: "search",
        editor,
        placeholder: I18n.T("manager.filterPlaceholder"),
        icon: "magnifying-glass",
        size: "large",
        clearable: true,
        grow: 1,
        minW: 180,
      }),
      ui.button({
        key: "expand",
        text: I18n.T("manager.expandAll"),
        variant: "ghost",
        size: "small",
        onPress: view.Handler(expandAll),
      }),
      ui.button({
        key: "collapse",
        text: I18n.T("manager.collapseAll"),
        variant: "ghost",
        size: "small",
        onPress: view.Handler(collapseAll),
      }),
      ui.button({
        key: "refresh",
        text: I18n.T("common.refresh"),
        variant: "ghost",
        size: "small",
        loading,
        disabled: loading,
        onPress: view.Handler(() => {
          void load()
        }),
      }),
      ui.button({
        key: "clear",
        text: I18n.T("manager.clear"),
        variant: "danger",
        size: "small",
        loading: clearBusy,
        disabled: clearBusy,
        onPress: view.Handler(() => {
          void clearUnpinned()
        }),
      }),
    ])
  }

  function managerDialog(view: View): UiNode {
    const favoritesPane = section(view, "favorites")
    const recentPane = section(view, "recent")
    const panes = Layout.Narrow()
      ? ui.col({ key: "narrow-panes", w: "full", grow: 1, minH: 0, scrollY: true, gap: 16 }, [
          favoritesPane,
          recentPane,
        ])
      : ui.row({ key: "wide-panes", w: "full", grow: 1, minH: 0, gap: 12 }, [
          ui.col(
            { key: "favorites-pane", grow: 1, minW: 0, minH: 0, scrollY: true, pr: 4 },
            [favoritesPane],
          ),
          ui.divider({ key: "split", vertical: true }),
          ui.col({ key: "recent-pane", grow: 1, minW: 0, minH: 0, scrollY: true, pl: 4 }, [
            recentPane,
          ]),
        ])
    return ui.col({ key: "manager-dialog", w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({
        key: "header",
        title: I18n.T("manager.title"),
        description: I18n.T("manager.description"),
        closeLabel: I18n.T("manager.close"),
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
          onPress: view.Handler(closeManager),
        }),
      ]),
    ])
  }

  ctx.AddDialog({
    id: "session-manager",
    title: I18n.T("manager.title"),
    size: "x-large",
    render: (view) => view.Memo("manager", version(view), () => managerDialog(view)),
    onDismiss: () => {
      hub.set(null)
      resetSearch()
      changed.Fire()
    },
  })

  ctx.AddTitlebarItem({
    id: "session-manager",
    show: () => ({
      label: I18n.T("manager.title"),
      title: `opencode-desktop-manager: ${I18n.T("manager.open")}`,
      icon: "bullet-list",
      pressed: hub.active() === "session-manager",
    }),
    run: () => {
      if (Dialog.IsOpen("session-manager")) {
        closeManager()
      } else {
        hub.set("session-manager")
        Dialog.Open("session-manager")
        void load()
      }
    },
  })

  ctx.AddCommand({
    id: "open-manager",
    title: I18n.T("manager.open"),
    group: I18n.T("manager.commandGroup"),
    slash: { name: "sessions" },
    run: () => {
      hub.set("session-manager")
      Dialog.Open("session-manager")
      void load()
    },
  })

  ctx.AddCommand({
    id: "pin-current",
    title: I18n.T("manager.pinCurrent"),
    group: I18n.T("manager.commandGroup"),
    enabled: () => !!Sessions.Routed(),
    hidden: () => isPinnedCurrent(),
    run: () => {
      const session = Sessions.Routed()
      if (!session) return
      void toggleSessionPin(
        session.id,
        session.serverId ?? currentServer(Servers),
        session.directory,
        { title: session.title, projectID: session.projectId },
      )
    },
  })

  ctx.AddCommand({
    id: "unpin-current",
    title: I18n.T("manager.unpinCurrent"),
    group: I18n.T("manager.commandGroup"),
    enabled: () => !!Sessions.Routed(),
    hidden: () => !isPinnedCurrent(),
    run: () => {
      const session = Sessions.Routed()
      if (!session) return
      void toggleSessionPin(
        session.id,
        session.serverId ?? currentServer(Servers),
        session.directory,
        { title: session.title, projectID: session.projectId },
      )
    },
  })

  ctx.AddCommand({
    id: "clear-unpinned",
    title: I18n.T("manager.clear"),
    group: I18n.T("manager.commandGroup"),
    enabled: () => !clearBusy,
    run: () => {
      void clearUnpinned()
    },
  })

  ctx.AddSlot({
    id: "favorite",
    at: "session.header",
    render: (view, props) => {
      const id = props.sessionId
      if (!id) return null
      const server = props.server ?? currentServer(Servers)
      const pinned = isPinned(id, server)
      const busy = !!pinBusy[detailKey(server, id)]
      return view.Memo(
        "favorite",
        `${id}|${server}|${props.compact ? "compact" : "full"}|${changed.Version()}|${favorites.Version()}|${busy}|${pinned}`,
        () =>
          ui.button({
            key: "favorite",
            icon: pinned ? "star-filled" : "star",
            text: props.compact
              ? undefined
              : I18n.T(pinned ? "manager.favorited" : "manager.favorite"),
            label: I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession"),
            help: I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession"),
            variant: "ghost",
            size: "small",
            disabled: busy,
            onPress: view.Handler(() => {
              void toggleSessionPin(id, server, props.directory)
            }),
          }),
      )
    },
  })
}
