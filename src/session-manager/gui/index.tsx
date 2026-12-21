import { belongsToServer, findFavorite, type Favorite } from "./favorites"
import {
  groupSessionsByProject,
  type ProjectGroup,
  type ProjectInfo,
} from "./project-groups"
import { appendSessions, readPage, summarize, type SessionSummary } from "./session-pages"
import type { DialogHub } from "../../shared/gui/dialog-hub"
import { addSidebarAction } from "../../shared/gui/sidebar-action"
import { createStyle } from "../../shared/gui/style"
import { BUILTIN_SERVER, currentServer, detailKey, updatedDescription } from "../../shared/gui/util"
import { addWideDialog, type DialogControls } from "../../shared/gui/wide-dialog"

interface Entry {
  id: string
  title: string
  projectID?: string
  directory?: string
  serverID: string
  description: string
}

type Section = "favorites" | "recent"

const PAGE_SIZE = 100
const MIN_RECENT_CARD_WIDTH = 280
const SEARCH_FIELD = "odm-manager-search"

export function setupSessionManager(ctx: WindowContext, hub: DialogHub): void {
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
  const style = createStyle(ctx, changed)
  const editor = ctx.CreateEditor("")

  // The manager lists one page at a time: grouping every session at once can exhaust the plugin VM on Windows.
  let sessions: SessionSummary[] = []
  let sessionsServer: string | undefined
  let nextCursor: string | undefined
  let seenCursors = new Set<string>()
  let projects: Record<string, ProjectInfo[]> = {}
  let details: Record<string, SessionSummary> = {}
  let loading = false
  let loadingMore = false
  let failed = false
  let moreFailed = false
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
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") closeManager()
  })

  function refreshAfterServerChange(): void {
    if (hub.active() === "session-manager" && currentServer(Servers) !== sessionsServer) void load()
  }
  Servers.Changed.Connect(refreshAfterServerChange)
  Sessions.RoutedChanged.Connect(refreshAfterServerChange)

  function clearObject(target: Record<string, boolean>): void {
    for (const key of Object.keys(target)) delete target[key]
  }

  function favoriteServer(favorite: Favorite): string {
    return favorite.server ?? BUILTIN_SERVER
  }

  function isPinned(id: string, server: string): boolean {
    return findFavorite(favorites.Get(), id, server, server === BUILTIN_SERVER) >= 0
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
    const index = findFavorite(list, id, server, server === BUILTIN_SERVER)
    if (index >= 0) {
      list.splice(index, 1)
      favorites.Set(list)
      Toast.Success(I18n.T("manager.unpinned"))
      changed.Fire()
      return
    }
    const favorite: Favorite = { id, title: title || I18n.T("common.untitled") }
    if (server !== BUILTIN_SERVER) favorite.server = server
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
      const response = await Server.RequestAsync("GET", `/api/session/${Server.EncodeUri(id)}`, undefined, {
        server,
      })
      if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`)
      const info = summarize(response.json)
      if (!isPinned(id, server)) {
        togglePin(id, info?.title || known?.title || "", server, {
          projectID: info?.projectID ?? known?.projectID,
          directory: info?.directory ?? directory,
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

  async function fetchPage(server: string, cursor: string | undefined, seen: ReadonlySet<string>) {
    let path = `/api/session?parentID=null&archived=false&limit=${PAGE_SIZE}&order=desc`
    if (cursor) path += `&cursor=${Server.EncodeUri(cursor)}`
    const response = await Server.RequestAsync("GET", path, undefined, { server })
    if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`)
    return readPage(response.json, seen)
  }

  /** Walks every page; used by bulk cleanup and the sidebar count, which need all root sessions. */
  async function listAllSessions(server: string): Promise<SessionSummary[]> {
    let collected: SessionSummary[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    for (;;) {
      const page = await fetchPage(server, cursor, seen)
      collected = appendSessions(collected, page.sessions)
      if (!page.next) break
      seen.add(page.next)
      cursor = page.next
    }
    return collected
  }

  async function loadProjects(token: number, server: string): Promise<void> {
    const keys = new Set([server])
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

  async function loadFavoriteDetails(token: number, server: string): Promise<void> {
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
          const info = response.ok ? summarize(response.json) : undefined
          if (info) details[cacheKey] = info
        }),
      )
    }
  }

  async function load(): Promise<void> {
    const token = ++generation
    const server = currentServer(Servers)
    if (sessionsServer !== server) sessions = []
    sessionsServer = server
    nextCursor = undefined
    seenCursors = new Set()
    loading = true
    loadingMore = false
    failed = false
    moreFailed = false
    details = {}
    changed.Fire()
    try {
      const page = await fetchPage(server, undefined, seenCursors)
      if (token !== generation) return
      sessions = page.sessions
      setNext(page.next)
      await loadProjects(token, server)
      await loadFavoriteDetails(token, server)
    } catch {
      if (token === generation) failed = true
    } finally {
      if (token === generation) {
        loading = false
        changed.Fire()
      }
    }
  }

  function setNext(next: string | undefined): void {
    nextCursor = next
    if (next) seenCursors.add(next)
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor
    const server = sessionsServer
    if (!cursor || !server || loading || loadingMore) return
    const token = generation
    loadingMore = true
    moreFailed = false
    changed.Fire()
    try {
      const page = await fetchPage(server, cursor, seenCursors)
      if (token !== generation) return
      sessions = appendSessions(sessions, page.sessions)
      setNext(page.next)
    } catch {
      if (token === generation) moreFailed = true
    } finally {
      if (token === generation) {
        loadingMore = false
        changed.Fire()
      }
    }
  }

  function favoriteEntries(): Entry[] {
    const server = currentServer(Servers)
    return favorites.Get().map((favorite) => {
      const key = favoriteServer(favorite)
      const live = key === sessionsServer ? sessions.find((session) => session.id === favorite.id) : undefined
      const info = live ?? details[detailKey(key, favorite.id)]
      return {
        id: favorite.id,
        title: info?.title || favorite.title || I18n.T("common.untitled"),
        projectID: info?.projectID ?? favorite.projectID,
        directory: info?.directory ?? favorite.directory,
        serverID: key,
        description: info
          ? updatedDescription(I18n, info.updated)
          : key === server
            ? I18n.T("manager.notLoaded")
            : I18n.T("manager.otherServer"),
      }
    })
  }

  function recentEntries(): Entry[] {
    const server = currentServer(Servers)
    if (server !== sessionsServer) return []
    return sessions
      .filter((session) => !isPinned(session.id, server))
      .map((session) => ({
        id: session.id,
        title: session.title || I18n.T("common.untitled"),
        projectID: session.projectID,
        directory: session.directory,
        serverID: server,
        description: updatedDescription(I18n, session.updated),
      }))
  }

  function favoriteGroups(): ProjectGroup<Entry>[] {
    return groupSessionsByProject(favoriteEntries(), projects, I18n.T("manager.unknownProject"), query)
  }

  function recentGroups(): ProjectGroup<Entry>[] {
    return groupSessionsByProject(recentEntries(), projects, I18n.T("manager.unknownProject"), query)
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

  function resetManager(): void {
    editor.Blur()
    resetSearch()
    changed.Fire()
  }

  function closeManager(): void {
    if (hub.active() !== "session-manager") return
    hub.set(null)
    resetManager()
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
    const server =
      entry.serverID === BUILTIN_SERVER
        ? I18n.T("manager.builtInServer")
        : (Servers.List().find((item) => item.key === entry.serverID)?.name ?? entry.serverID)
    const confirmed = await confirmInManager(
      {
        title: I18n.T("manager.deleteTitle"),
        body: I18n.T("manager.deleteBody", { title: entry.title, server }),
        confirmLabel: I18n.T("manager.deleteConfirm"),
        cancelLabel: I18n.T("common.cancel"),
        destructive: true,
      },
      `${entry.id}-delete`,
    )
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

  function canClearUnpinned(): boolean {
    changed.Version()
    return !clearBusy && currentServer(Servers) === BUILTIN_SERVER
  }

  /** Deleting a root also deletes its descendants. Protect roots of favorited child sessions. */
  async function localFavoriteRoots(roots: ReadonlySet<string>): Promise<Set<string>> {
    const protectedIds = new Set<string>()
    for (const favorite of favorites.Get()) {
      if (!belongsToServer(favorite, BUILTIN_SERVER, true)) continue
      let id: string | undefined = favorite.id
      const chain = new Set<string>()
      while (id !== undefined && !protectedIds.has(id)) {
        if (chain.has(id)) throw new Error("Circular session ancestry")
        chain.add(id)
        if (roots.has(id)) break
        const response = await Server.RequestAsync("GET", `/api/session/${Server.EncodeUri(id)}`, undefined, {
          server: BUILTIN_SERVER,
        })
        if (response.status === 404) break
        const parent: unknown = response.json?.parentID
        if (
          !response.ok ||
          response.json?.id !== id ||
          (parent != null && (typeof parent !== "string" || !parent))
        ) {
          throw new Error("Could not verify favorite ancestry")
        }
        id = parent ?? undefined
      }
      for (const ancestor of chain) protectedIds.add(ancestor)
    }
    return protectedIds
  }

  async function clearUnpinned(): Promise<void> {
    if (!canClearUnpinned()) return
    clearBusy = true
    changed.Fire()
    let scanning: ReturnType<typeof Toast.Show> | undefined
    let deleting: ReturnType<typeof Toast.Show> | undefined
    try {
      scanning = Toast.Show({
        title: I18n.T("manager.clearScanning"),
        variant: "loading",
        persistent: true,
      })
      const all = await listAllSessions(BUILTIN_SERVER)
      const rootIDs = new Set(all.map((session) => session.id))
      const keep = await localFavoriteRoots(rootIDs)
      scanning.Dismiss()
      scanning = undefined
      if (currentServer(Servers) !== BUILTIN_SERVER) return

      const targets = all.filter((session) => !keep.has(session.id))
      if (targets.length === 0) {
        Toast.Success(I18n.T("manager.clearNone"))
        return
      }
      const confirmed = await confirmInManager(
        {
          title: I18n.T("manager.clearTitle"),
          body: I18n.T("manager.clearBody", { count: targets.length }),
          confirmLabel: I18n.T("manager.clearConfirm"),
          cancelLabel: I18n.T("common.cancel"),
          destructive: true,
        },
        "clear",
      )
      if (!confirmed || currentServer(Servers) !== BUILTIN_SERVER) return

      // Re-read favorites after confirmation, and again if they change between batches.
      let version: number | undefined
      let protectedIds = new Set<string>()
      async function refreshProtectedIds(): Promise<void> {
        while (version !== favorites.Version()) {
          version = favorites.Version()
          protectedIds = await localFavoriteRoots(rootIDs)
        }
      }
      await refreshProtectedIds()
      if (currentServer(Servers) !== BUILTIN_SERVER) return
      const deletions = targets.filter((session) => !protectedIds.has(session.id))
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
        while (version !== favorites.Version()) await refreshProtectedIds()
        if (currentServer(Servers) !== BUILTIN_SERVER) break
        const batch = deletions.slice(index, index + 8).filter((session) => !protectedIds.has(session.id))
        const results = await Promise.all(
          batch.map(async (session) => {
            try {
              const response = await Server.RequestAsync(
                "DELETE",
                `/api/session/${Server.EncodeUri(session.id)}`,
                undefined,
                { server: BUILTIN_SERVER },
              )
              return response.ok
            } catch {
              return false
            }
          }),
        )
        for (const succeeded of results) {
          if (succeeded) deleted += 1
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

  async function confirmInManager(spec: DialogConfirmSpec, returnTo: string): Promise<boolean> {
    const confirmed = await Dialog.ConfirmAsync(spec)
    if (hub.active() === "session-manager") {
      Layout.Focus(confirmed ? SEARCH_FIELD : returnTo)
    }
    return confirmed
  }

  function sessionCard(view: View, kind: Section, entry: Entry, tiled: boolean): UiNode {
    const actions: UiNode[] = [
      <button
        key={`${entry.id}-open`}
        text={I18n.T("manager.openSession")}
        size="small"
        variant="neutral"
        onPress={view.Handler(() => {
          void openEntry(entry).then((opened) => {
            if (opened) closeManager()
          })
        })}
      />,
    ]
    if (kind === "favorites") {
      actions.push(
        <button
          key={`${entry.id}-unpin`}
          text={I18n.T("manager.unfavorite")}
          size="small"
          variant="neutral"
          onPress={view.Handler(() => togglePin(entry.id, entry.title, entry.serverID))}
        />,
      )
    } else {
      actions.push(
        <button
          key={`${entry.id}-pin`}
          text={I18n.T("manager.favorite")}
          size="small"
          variant="neutral"
          disabled={!!pinBusy[detailKey(entry.serverID, entry.id)]}
          onPress={view.Handler(() => {
            void toggleSessionPin(entry.id, entry.serverID, entry.directory, {
              title: entry.title,
              projectID: entry.projectID,
            })
          })}
        />,
        style.button(view, {
          key: `${entry.id}-delete`,
          text: I18n.T("manager.deleteConfirm"),
          accent: "danger",
          small: true,
          onPress: () => {
            void deleteEntry(entry)
          },
        }),
      )
    }
    return (
      <col
        key={`${kind}:${entry.serverID}:${entry.id}`}
        w={tiled ? MIN_RECENT_CARD_WIDTH : "full"}
        minW={tiled ? MIN_RECENT_CARD_WIDTH : 0}
        grow={tiled ? 1 : undefined}
        justify="between"
        gap={8}
        pad={10}
        radius={8}
        fill="bg-base"
        border="border-weak"
      >
        <col key="copy" w="full" minW={0} gap={3}>
          <text size={13} weight="semibold" wrap lineHeight={18} dir="auto">
            {entry.title}
          </text>
          <text size={11} color="text-weak" wrap>
            {entry.description}
          </text>
        </col>
        <row key="actions" w="full" gap={6} wrap justify="end" align="center">
          {actions}
        </row>
      </col>
    )
  }

  function groupCards(view: View, kind: Section, entries: Entry[], narrow: boolean): UiNode {
    const tiled = kind === "recent" && !narrow && entries.length > 1
    const cards: UiNode[] = []
    if (tiled) {
      // Give each pair a minimum card width. A pair stacks when its pane is too small.
      for (let i = 0; i < entries.length; i += 2) {
        const pair = entries.slice(i, i + 2)
        cards.push(
          <row key={`pair:${pair[0].id}`} w="full" wrap align="stretch" gap={8}>
            {pair.map((entry) => sessionCard(view, kind, entry, true))}
          </row>,
        )
      }
    } else {
      for (const entry of entries) cards.push(sessionCard(view, kind, entry, false))
    }
    return (
      <col key="cards" w="full" gap={8} pad={10}>
        {cards}
      </col>
    )
  }

  function groupNode(view: View, kind: Section, group: ProjectGroup<Entry>, narrow: boolean): UiNode {
    const key = `${kind}:${group.key}`
    const expanded = isExpanded(key)
    const count = group.sessions.length
    return (
      <col key={`group:${key}`} w="full" radius={9} border="border-weak" clip={9}>
        <row
          key={`head:${key}`}
          w="full"
          align="center"
          gap={8}
          px={12}
          py={8}
          fill="surface-1"
          hover="surface-hover"
          cursor="pointer"
          role="button"
          focusable
          label={`${group.title}, ${I18n.T("manager.sessions", { count })}`}
          help={group.directory || undefined}
          onPress={view.Handler(() => toggleProject(key))}
        >
          <icon size={12} color="icon-weak">
            {expanded ? "chevron-down" : "chevron-right"}
          </icon>
          <icon size={14} color={style.color(kind === "favorites" ? "gold" : "slate")}>folder</icon>
          <col key="group-copy" grow={1} shrink minW={0} gap={2}>
            <text size={13} weight="semibold" truncate>
              {group.title}
            </text>
            {group.directory ? (
              <text size={11} color="text-weak" truncate>
                {group.directory}
              </text>
            ) : null}
          </col>
          <box key="count" px={7} py={2} radius={4} fill="bg-base">
            <text size={11} color="text-weak" tabular>
              {I18n.Number(count)}
            </text>
          </box>
        </row>
        {expanded ? (
          <col key={`body:${key}`} w="full">
            <divider color="border-weak" />
            {groupCards(view, kind, group.sessions, narrow)}
          </col>
        ) : null}
      </col>
    )
  }

  function section(view: View, kind: Section, narrow: boolean): UiNode {
    const groups = kind === "favorites" ? favoriteGroups() : recentGroups()
    const title = I18n.T(kind === "favorites" ? "manager.favorites" : "manager.recent")
    const total = groups.reduce((sum, group) => sum + group.sessions.length, 0)
    const accent = kind === "favorites" ? "gold" : "slate"
    const children: (UiNode | null)[] = [
      <row key="title" w="full" gap={8} align="center" px={12} py={9} radius={9}
        fill={style.tint(accent)} border={style.edge(accent)}>
        <icon size={15} color={style.color(accent)}>{kind === "favorites" ? "odm-star-solid" : "bullet-list"}</icon>
        <text role="heading" size={13} weight="semibold" grow={1} shrink minW={0} truncate>
          {title}
        </text>
        <text size={15} weight="semibold" tabular>{I18n.Number(total)}</text>
      </row>,
    ]
    if (kind === "favorites") {
      if (groups.length === 0) {
        children.push(
          <text key="empty:favorites" size={12} color="text-weak" py={6} wrap>
            {I18n.T(favorites.Get().length > 0 ? "manager.emptyFavoriteMatches" : "manager.emptyFavorites")}
          </text>,
        )
      }
    } else if (failed) {
      children.push(
        <text key="error:recent" size={12} color="status-danger" wrap>
          {I18n.T("manager.loadError")}
        </text>,
      )
    } else if (loading && sessions.length === 0) {
      children.push(
        <row key="loading:recent" gap={8} align="center">
          <loader size={14} />
          <text size={12} color="text-weak">
            {I18n.T("manager.loading")}
          </text>
        </row>,
      )
    } else if (groups.length === 0) {
      children.push(
        <text key="empty:recent" size={12} color="text-weak" py={6} wrap>
          {I18n.T(nextCursor ? "manager.emptyRecentLoaded" : "manager.emptyRecent")}
        </text>,
      )
    }
    for (const group of groups) children.push(groupNode(view, kind, group, narrow))
    if (kind === "recent" && !failed && !(loading && sessions.length === 0)) children.push(moreRow(view))
    return (
      <col key={`section:${kind}`} role="region" label={title} w="full" gap={8}>
        {children}
      </col>
    )
  }

  function moreRow(view: View): UiNode | null {
    if (!nextCursor && !moreFailed) return null
    const searching = !!query.trim()
    return (
      <col key="more:recent" w="full" gap={6} align="center" py={4}>
        <text key="more-note" size={11} color={moreFailed ? "status-danger" : "text-weak"} wrap>
          {moreFailed
            ? I18n.T("manager.loadMoreError")
            : I18n.T(searching ? "manager.searchLoadedOnly" : "manager.loadedCount", { count: sessions.length })}
        </text>
        <button
          key="load-more"
          text={I18n.T("manager.loadMore")}
          variant="neutral"
          size="small"
          loading={loadingMore}
          disabled={loading || loadingMore || !nextCursor}
          onPress={view.Handler(() => {
            void loadMore()
          })}
        />
      </col>
    )
  }

  function toolbar(view: View, narrow: boolean): UiNode {
    const builtIn = currentServer(Servers) === BUILTIN_SERVER
    const search = (
      <field
        key={SEARCH_FIELD}
        editor={editor}
        label={I18n.T("manager.filter")}
        placeholder={I18n.T("manager.filterPlaceholder")}
        icon="magnifying-glass"
        keys={["Escape"]}
        size="large"
        clearable
        w={narrow ? "full" : 360}
        minW={narrow ? 0 : 220}
        shrink
      />
    )
    const actions = (
      <row key="toolbar-actions" minW={0} shrink gap={8} align="center" wrap>
        <button
          key="expand"
          text={I18n.T("manager.expandAll")}
          variant="neutral"
          onPress={view.Handler(expandAll)}
        />
        <button
          key="collapse"
          text={I18n.T("manager.collapseAll")}
          variant="neutral"
          onPress={view.Handler(collapseAll)}
        />
        <button
          key="refresh"
          text={I18n.T("common.refresh")}
          variant="neutral"
          loading={loading}
          disabled={loading}
          onPress={view.Handler(() => {
            void load()
          })}
        />
        <row key="clear-help" help={builtIn ? undefined : I18n.T("manager.clearLocalOnly")}>
          {style.button(view, {
            key: "clear",
            text: I18n.T("manager.clear"),
            accent: "danger",
            loading: clearBusy,
            disabled: clearBusy || !builtIn,
            onPress: () => {
              void clearUnpinned()
            },
          })}
        </row>
      </row>
    )
    const frame: UiBoxProps = { key: "toolbar", w: "full", gap: 10, px: 16, py: 10 }
    return narrow ? (
      <col {...frame}>
        {search}
        {actions}
      </col>
    ) : (
      <row {...frame} align="center" justify="between" wrap>
        {search}
        {actions}
      </row>
    )
  }

  function managerDialog(view: View, narrow: boolean, controls: DialogControls): UiNode {
    const favoritesPane = section(view, "favorites", narrow)
    const recentPane = section(view, "recent", narrow)
    const panes: UiBoxProps = { key: "panes", w: "full", grow: 1, minH: 0, shrink: true, px: 16, py: 12 }
    const scrollPane: UiBoxProps = { h: "full", minH: 0, scrollY: true, pr: 4, pb: 4 }
    return (
      <col key="manager-dialog" w="full" h="full" minH={0}>
        {controls.headerClose()}
        <col key="header" w="full" pr={24}>
          <dialogHeader
            title={I18n.T("manager.title")}
            description={I18n.T("manager.description")}
            hideClose
          />
        </col>
        {toolbar(view, narrow)}
        <divider key="toolbar-divider" />
        {narrow ? (
          <col {...panes} scrollY gap={16}>
            {favoritesPane}
            {recentPane}
          </col>
        ) : (
          <row {...panes} gap={12}>
            <col {...scrollPane} key="favorites-pane" w="36%" minW={240}>
              {favoritesPane}
            </col>
            <divider key="split" vertical />
            <col {...scrollPane} key="recent-pane" grow={1} minW={0} shrink>
              {recentPane}
            </col>
          </row>
        )}
        <divider key="footer-divider" />
        <row key="footer" w="full" px={16} py={10} justify="end">
          {controls.footerClose()}
        </row>
      </col>
    )
  }

  const showManager = addWideDialog(ctx, hub, {
    id: "session-manager",
    title: () => I18n.T("manager.title"),
    closeLabel: () => I18n.T("manager.close"),
    initialFocus: SEARCH_FIELD,
    close: closeManager,
    render: (view, controls) => {
      const narrow = Layout.Narrow()
      const version = `${changed.Version()}|${favorites.Version()}|${editor.Version()}|${narrow}|${currentServer(Servers)}|${style.version()}`
      return view.Memo("manager", version, () => managerDialog(view, narrow, controls))
    },
  })

  hub.onReplaced("session-manager", resetManager)

  function openManager(): void {
    showManager()
    void load()
  }

  // Root, unarchived sessions on the current server, as the manager lists them.
  let sessionTotal: { server: string; count: number } | undefined
  let counting = false
  let recount = false
  async function countSessions(): Promise<void> {
    if (counting) { recount = true; return }
    counting = true
    try {
      do {
        recount = false
        const server = currentServer(Servers)
        try {
          const all = await listAllSessions(server)
          if (server === currentServer(Servers)) sessionTotal = { server, count: all.length }
        } catch {
          // Keep the last count; the manager reports its own load errors.
        }
        changed.Fire()
      } while (recount)
    } finally {
      counting = false
    }
  }
  let countTimer: TaskHandle | undefined
  function scheduleCount(): void {
    if (countTimer) task.cancel(countTimer)
    countTimer = task.delay(2, () => {
      countTimer = undefined
      void countSessions()
    })
  }
  Server.OnEvent("session.", { server: "*" }).Connect((event) => {
    // Ignore the frequent updates of a running session; only additions and removals change the count.
    if (/created|deleted|removed|archiv/.test(event.type)) scheduleCount()
  })
  Servers.Changed.Connect(scheduleCount)
  ctx.Disposing.Connect(() => { if (countTimer) task.cancel(countTimer) })
  task.defer(() => void countSessions())

  addSidebarAction(ctx, hub, {
    id: "session-manager",
    order: 30,
    label: () => I18n.T("manager.title"),
    summary: () => {
      changed.Version()
      const total = sessionTotal
      return total && total.server === currentServer(Servers) ? I18n.T("manager.sessionCount", { count: total.count }) : undefined
    },
    icon: "bullet-list", accent: "slate",
    run: () => {
      if (hub.active() === "session-manager") closeManager()
      else openManager()
    },
  })

  ctx.AddCommand({
    id: "open-manager",
    title: I18n.T("manager.open"),
    group: I18n.T("manager.commandGroup"),
    slash: { name: "sessions" },
    run: openManager,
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
      void toggleSessionPin(session.id, session.serverId ?? currentServer(Servers), session.directory, {
        title: session.title,
        projectID: session.projectId,
      })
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
      void toggleSessionPin(session.id, session.serverId ?? currentServer(Servers), session.directory, {
        title: session.title,
        projectID: session.projectId,
      })
    },
  })

  ctx.AddCommand({
    id: "clear-unpinned",
    title: I18n.T("manager.clear"),
    group: I18n.T("manager.commandGroup"),
    enabled: canClearUnpinned,
    run: clearUnpinned,
  })

  ctx.AddSlot({
    id: "favorite",
    at: "session.header",
    order: 11,
    render: (view, props) => {
      const id = props.sessionId
      if (!id) return null
      const server = props.server ?? currentServer(Servers)
      const pinned = isPinned(id, server)
      const busy = !!pinBusy[detailKey(server, id)]
      const hint = I18n.T(pinned ? "manager.unfavorite" : "manager.favoriteSession")
      const label = I18n.T(pinned ? "manager.favorited" : "manager.favorite")
      return view.Memo(
        "favorite",
        `${id}|${server}|${props.directory ?? ""}|${props.compact}|${changed.Version()}|${favorites.Version()}|${busy}|${pinned}`,
        () => (
          <row
            key="favorite"
            role="button"
            label={pinned ? `${label}: ${hint}` : hint}
            help={hint}
            minH={28}
            align="center"
            gap={6}
            px={8}
            radius={6}
            fill={pinned ? "status-warning-bg" : "bg-base"}
            border={pinned ? "status-warning" : "border-base"}
            hover={pinned ? "status-warning-bg" : "surface-hover"}
            press="surface-press"
            focusable={!busy}
            disabled={busy}
            opacity={busy ? 0.6 : 1}
            onPress={view.Handler(() => {
              void toggleSessionPin(id, server, props.directory)
            })}
          >
            <icon size={16} color={pinned ? "status-warning" : "icon-base"}>
              {pinned ? "odm-star-solid" : "odm-star-outline"}
            </icon>
            {props.compact ? null : (
              <text size={12} weight="medium" noWrap>
                {label}
              </text>
            )}
          </row>
        ),
      )
    },
  })
}
