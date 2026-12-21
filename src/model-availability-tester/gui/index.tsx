import type { ModelProbeResult, ModelTarget } from "../server/types"
import type { DialogHub } from "../../shared/gui/dialog-hub"
import { addSidebarAction, sidebarActionKey } from "../../shared/gui/sidebar-action"
import { createStyle } from "../../shared/gui/style"
import { currentServer, unwrapResponse } from "../../shared/gui/util"

const ID = "model-availability-tester"
const SEARCH = "odm-model-tester-search"
const CONCURRENCY = 3
const RESULT_AGE = 24 * 60 * 60_000
const MAX_RESULTS = 500
type Target = ServerRequestOptions & { server: string }
type Saved = ModelProbeResult & { server: string; providerID: string; modelID: string }
type Run = { target: Target; total: number; done: number; pending: Set<string>; jobs: Set<string> }
type ProviderGroup = { id: string; name: string; models: ModelTarget[] }

const modelKey = (model: ModelTarget) => JSON.stringify([model.providerID, model.id])
const resultKey = (server: string, provider: string, model: string) => JSON.stringify([server, provider, model])

export function setupModelTester(ctx: WindowContext, hub: DialogHub) {
  const { App, Composer, Dialog, I18n, Layout, Models, Server, Servers, Store, System } = ctx.services
  const changed = ctx.CreateSignal()
  const editor = ctx.CreateEditor("")
  const load = System.RandomId()
  const history = Store.Value<Saved[]>("model-test-results", [])
  const style = createStyle(ctx, changed)
  const t = (key: string, args?: Record<string, number>) => I18n.T(`tester.${key}`, args)

  let target: Target | undefined
  let models: ModelTarget[] = []
  let selected = ""
  let loading = false
  let error = ""
  let notice = ""
  let run: Run | undefined
  let generation = 0
  // Provider groups start collapsed; a search shows every matching group.
  const expanded = new Set<string>()

  function providerNames() {
    const names = new Map<string, string>()
    for (const entry of Models.List()) {
      if (entry.providerName && !names.has(entry.providerId)) names.set(entry.providerId, entry.providerName)
    }
    return names
  }

  function liveResults() {
    const now = System.Now()
    return history.Get().filter((item) => item.testedAt <= now && now - item.testedAt < RESULT_AGE)
  }

  function duration(ms: number) {
    return ms < 1_000 ? `${I18n.Number(ms)} ms` : `${I18n.Number(ms / 1_000, { maxFraction: 2 })} s`
  }

  function badges() {
    const server = currentServer(Servers)
    Models.SetBadges(liveResults().filter((item) => item.server === server).map((item) => ({
      providerId: item.providerID,
      modelId: item.modelID,
      label: item.status === "success" ? duration(item.latency) : t("failed"),
      critical: item.status === "error",
    })))
  }

  function remember(server: string, model: ModelTarget, result: ModelProbeResult) {
    if (result.status === "cancelled") return
    const key = resultKey(server, model.providerID, model.id)
    const prior = liveResults().filter((item) => resultKey(item.server, item.providerID, item.modelID) !== key)
    history.Set([{ ...result, server, providerID: model.providerID, modelID: model.id }, ...prior].slice(0, MAX_RESULTS))
  }

  function cancel(showStatus: boolean) {
    const active = run
    if (!active) return
    run = undefined
    if (showStatus) notice = t("cancelled")
    changed.Fire()
    for (const job of active.jobs) task.spawn(async () => {
      try { await Server.RpcAsync(ID, "cancel", { job }, { ...active.target, timeout: 5 }) }
      catch { /* Each probe also has a server-side timeout. */ }
    })
  }

  function dismiss() {
    cancel(false)
    generation++
    target = undefined
    if (hub.active() === ID) hub.set(null)
  }

  function close() {
    dismiss()
    Dialog.Close()
  }

  function refresh() {
    const scope = target
    if (loading || run || !scope) return
    const version = ++generation
    loading = true
    error = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(ID, "list", {}, { ...scope, timeout: 10 })
        if (version !== generation) return
        const catalog: ModelTarget[] | undefined = unwrapResponse(response)
        if (!response.ok || !Array.isArray(catalog)) throw new Error("Model catalog unavailable")
        models = catalog.slice().sort((a, b) => a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name))
        if (!models.some((item) => modelKey(item) === selected)) selected = ""
      } catch {
        if (version === generation) error = t("loadError")
      } finally {
        if (version === generation) { loading = false; changed.Fire() }
      }
    })
  }

  function open() {
    if (Dialog.IsOpen(ID)) return
    const route = App.Route()
    target = { server: currentServer(Servers), directory: route.directory || undefined }
    models = []
    selected = ""
    notice = ""
    loading = false
    expanded.clear()
    editor.SetText("")
    hub.set(ID)
    Dialog.Open(ID)
    Layout.Focus(SEARCH)
    refresh()
  }

  function start(queue: ModelTarget[]) {
    if (run || loading || !target || !queue.length) return
    const current: Run = { target, total: queue.length, done: 0, pending: new Set(queue.map(modelKey)), jobs: new Set() }
    run = current
    notice = ""
    error = ""
    changed.Fire()
    task.spawn(async () => {
      let next = 0
      let passed = 0
      async function worker() {
        while (run === current && next < queue.length) {
          const model = queue[next++]
          const job = System.RandomId()
          current.jobs.add(job)
          try {
            const response = await Server.RpcAsync(ID, "probe", { job, providerID: model.providerID, modelID: model.id }, { ...current.target, timeout: 60 })
            if (run !== current) return
            const data: (Omit<ModelProbeResult, "status"> & { status: ModelProbeResult["status"] | "busy" }) | undefined = unwrapResponse(response)
            if (!response.ok || !data) throw new Error("Probe unavailable")
            if (data.status === "cancelled") continue
            if (data.status === "busy") {
              error = t("busy")
              continue
            }
            if (data.status === "success") passed++
            remember(current.target.server, model, { ...data, status: data.status, latency: data.latency ?? 0, testedAt: System.Now() })
          } catch {
            if (run === current) error = t("probeError")
          } finally {
            current.jobs.delete(job)
            current.pending.delete(modelKey(model))
            current.done++
            if (run === current) changed.Fire()
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()))
      if (run !== current) return
      run = undefined
      notice = t("finished", { passed, total: current.total })
      changed.Fire()
    })
  }

  function modelRow(view: View, model: ModelTarget, entries: Map<string, Saved>, server: string, first: boolean): UiNode {
    const id = modelKey(model)
    const saved = entries.get(resultKey(server, model.providerID, model.id))
    const pending = !!run?.pending.has(id)
    const status = pending ? t("pending") : saved?.status === "success" ? duration(saved.latency) : saved ? t("failed") : "—"
    const color = pending ? "text-weak" : saved?.status === "success" ? "status-success" : saved ? "status-danger" : "text-weak"
    const active = selected === id
    return (
      <frame key={id} direction="row" w="full" role="button" focusable label={`${model.name}, ${status}`}
        selected={active} hover="surface-hover" press="surface-press"
        px={12} py={7} gap={10} align="center"
        minW={0} border="border-weak" borderSides={[first ? 0 : 1, 0, 0, 0]}
        onPress={view.Handler(() => {
          selected = id
          changed.Fire()
        })}>
        <col grow={1} shrink minW={0} gap={1}>
          <text size={13} weight={active ? "medium" : "regular"} wrap>{model.name}</text>
          {model.id !== model.name ? <text size={11} color="text-weak" wrap>{model.id}</text> : null}
        </col>
        <text size={12} color={color} tabular noWrap>{status}</text>
      </frame>
    )
  }

  function providerGroup(view: View, group: ProviderGroup, entries: Map<string, Saved>, server: string, searching: boolean, columns: number): UiNode {
    const open = searching || expanded.has(group.id)
    const count = t("modelCount", { count: group.models.length })
    return (
      <col key={`group-${group.id}`} w="full" gap={4}>
        <row w="full" role="button" focusable label={`${group.name}, ${count}`}
          hover="surface-hover" press="surface-press"
          px={6} py={5} gap={8} align="center" radius={7}
          disabled={searching}
          onPress={view.Handler(() => {
            if (expanded.has(group.id)) expanded.delete(group.id)
            else expanded.add(group.id)
            changed.Fire()
          })}>
          <icon size={14} color="icon-weak">{open ? "chevron-down" : "chevron-right"}</icon>
          <icon size={15} color={style.color("blue")}>cube</icon>
          <text size={13} weight="semibold" grow={1} wrap>{group.name}</text>
          <text size={11} color="text-weak" tabular noWrap>{count}</text>
        </row>
        {open ? (
          <box w="full" cols={columns} gap={0} radius={9} border="border-base" fill="surface-1" clip={9}>
            {group.models.map((model, index) => modelRow(view, model, entries, server, index < columns))}
          </box>
        ) : null}
      </col>
    )
  }

  function summary(list: ModelTarget[], entries: Map<string, Saved>, server: string): UiNode {
    let passed = 0
    let failed = 0
    for (const model of list) {
      const saved = entries.get(resultKey(server, model.providerID, model.id))
      if (saved?.status === "success") passed++
      else if (saved) failed++
    }
    const untested = list.length - passed - failed
    const latencies = list.map((model) => entries.get(resultKey(server, model.providerID, model.id)))
      .filter((saved): saved is Saved => saved?.status === "success").map((saved) => saved.latency).sort((a, b) => a - b)
    const median = latencies.length ? latencies[Math.floor((latencies.length - 1) / 2)] : undefined
    return (
      <col key="summary" w="full" gap={6} pt={2}>
        <row key="hero" w="full" gap={8} align="end" wrap>
          <text size={24} weight="semibold" lineHeight={28} tabular>{t("passedOf", { passed, total: list.length })}</text>
          <text size={13} color="text-weak" pb={3}>{t("passedLabel")}</text>
          {median !== undefined ? <text size={13} color="text-weak" tabular pb={3}>{`· ${duration(median)}`}</text> : null}
        </row>
        {style.split("split", [{ accent: "success", value: passed }, { accent: "danger", value: failed }, { accent: "none", value: untested }])}
        {style.legend("legend", [
          { accent: "success", text: t("summaryPassed", { count: passed }) },
          { accent: "danger", text: t("summaryFailed", { count: failed }) },
          { accent: "none", text: t("summaryUntested", { count: untested }) },
        ])}
      </col>
    )
  }

  function render(view: View) {
    const query = editor.Text().trim().toLowerCase()
    const names = providerNames()
    const visible = models.filter((model) => {
      if (!query) return true
      const provider = names.get(model.providerID) ?? model.providerID
      return `${model.providerID} ${provider} ${model.name} ${model.id}`.toLowerCase().includes(query)
    })
    const groups: ProviderGroup[] = []
    const byProvider = new Map<string, ProviderGroup>()
    for (const model of visible) {
      let group = byProvider.get(model.providerID)
      if (!group) {
        group = { id: model.providerID, name: names.get(model.providerID) ?? model.providerID, models: [] }
        byProvider.set(model.providerID, group)
        groups.push(group)
      }
      group.models.push(model)
    }
    groups.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const entries = new Map(liveResults().map((item) => [resultKey(item.server, item.providerID, item.modelID), item]))
    const server = target?.server ?? ""
    const choice = visible.find((model) => modelKey(model) === selected)
    const result = choice ? entries.get(resultKey(server, choice.providerID, choice.id)) : undefined
    return (
      <frame direction="col" w="full" h="full" minH={0} focusReturn={sidebarActionKey(ID)}>
        <dialogHeader title={t("title")} description={t("description")} closeLabel={I18n.T("common.close")} />
        <col w="full" grow={1} minH={0} shrink gap={8} px={16} pb={12}>
          <row w="full" gap={8} wrap align="center">
            <field key={SEARCH} editor={editor} grow={1} minW={160} shrink icon="magnifying-glass" clearable label={t("search")} placeholder={t("search")} />
            <button text={I18n.T("common.refresh")} disabled={loading || !!run} onPress={view.Handler(refresh)} />
          </row>
          {models.length ? summary(visible, entries, server) : null}
          {loading ? <loader size={16} /> : null}
          {error ? <text role="alert" color="status-danger" wrap>{error}</text> : null}
          {run ? <text role="status" wrap>{t("progress", { done: run.done, total: run.total })}</text>
            : notice ? <text role="status" wrap>{notice}</text> : null}
          {!visible.length && !loading ? <text color="text-weak" wrap>{t("empty")}</text> : null}
          {visible.length ? (
            <col key="odm-model-tester-groups" w="full" grow={1} minH={100} shrink gap={10} scrollY px={1}>
              {groups.map((group) => providerGroup(view, group, entries, server, !!query, Layout.Narrow() ? 1 : 2))}
            </col>
          ) : null}
          <row key="usage" w="full" gap={8} align="start" px={10} py={8} radius={8} fill={style.tint("blue")} border={style.edge("blue")}>
            <icon size={14} color={style.color("blue")}>info</icon>
            <text size={12} grow={1} shrink minW={0} wrap>{t("usage")}</text>
          </row>
          {result ? (
            <text color={result.error ? "status-danger" : "text-weak"} wrap selectable>
              {`${I18n.Date(result.testedAt, "dateTime")} · ${result.error ?? duration(result.latency)}`}
            </text>
          ) : null}
        </col>
        <divider />
        <row justify="end" gap={8} px={16} py={10} wrap>
          {run ? <button text={t("cancel")} onPress={view.Handler(() => cancel(true))} /> : (
            <>
              <button text={t("testSelected")} disabled={loading || !choice} onPress={view.Handler(() => { if (choice) start([choice]) })} />
              {style.button(view, { key: "test-all", accent: "blue", text: query ? t("testShown", { count: visible.length }) : t("testAll"),
                disabled: loading || !visible.length, onPress: () => start(query ? visible : models) })}
            </>
          )}
          <button text={I18n.T("common.close")} onPress={view.Handler(close)} />
        </row>
      </frame>
    )
  }

  editor.Changed.Connect(() => changed.Fire())
  history.Changed.Connect(badges)
  I18n.Changed.Connect(() => { badges(); changed.Fire() })
  Models.Changed.Connect(() => changed.Fire())
  Servers.Changed.Connect(badges)
  App.RouteChanged.Connect(badges)
  // Opening the model picker wakes a dormant plugin through this signal.
  Composer.PickerChanged.Connect((kind) => { if (kind === "model") badges() })
  const badgeTimer = setInterval(badges, 60_000)
  task.defer(badges)
  hub.onReplaced(ID, dismiss)
  ctx.AddDialog({ id: ID, title: t("title"), size: "x-large", onDismiss: dismiss,
    render: (view) => view.Memo(ID, `${load}:${changed.Version()}:${editor.Version()}:${history.Version()}:${Layout.Narrow()}:${style.version()}`, () => render(view)) })
  ctx.AddCommand({ id: "open-model-tester", title: t("open"), keywords: "test enabled models latency", slash: { name: "test-models" }, run: open })
  // Enabled chat models across providers; the same model id offered by several providers counts once.
  let modelTotal: { server: string; count: number } | undefined
  let countVersion = 0
  function countModels() {
    const server = currentServer(Servers)
    const version = ++countVersion
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(ID, "list", {}, { server, timeout: 10 })
        const catalog: ModelTarget[] | undefined = unwrapResponse(response)
        if (version !== countVersion || !response.ok || !Array.isArray(catalog)) return
        modelTotal = { server, count: new Set(catalog.map((model) => model.id.toLowerCase())).size }
        changed.Fire()
      } catch {
        // Keep the last count.
      }
    })
  }
  let countTimer: TaskHandle | undefined
  function scheduleCount() {
    if (countTimer) task.cancel(countTimer)
    countTimer = task.delay(1, () => {
      countTimer = undefined
      countModels()
    })
  }
  Models.Changed.Connect(scheduleCount)
  Servers.Changed.Connect(scheduleCount)
  task.defer(countModels)

  addSidebarAction(ctx, hub, { id: ID, order: 10, icon: "flask", accent: "blue", label: () => t("shortTitle"),
    summary: () => {
      changed.Version()
      return modelTotal && modelTotal.server === currentServer(Servers) ? t("modelCount", { count: modelTotal.count }) : undefined
    },
    run: () => {
    if (Dialog.IsOpen(ID)) close()
    else open()
  } })
  ctx.Disposing.Connect(() => { clearInterval(badgeTimer); if (countTimer) task.cancel(countTimer); cancel(false) })
}
