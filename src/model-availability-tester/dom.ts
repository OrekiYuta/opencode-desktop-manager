import type { SetupContext } from "@opencode/plugin/gui"
import {
  computeSummary,
  findModelForElement,
  findModelForPresetRow,
  formatDateTime,
  formatLatency,
  modelKey,
  testMultipleModels,
  testSingleModel,
  type MatchProviderItem,
  type ModelTarget,
  type ModelTestResult,
} from "./tester"

export let triggerModelTest: (() => Promise<void>) | null = null

// v1 keyed aliases by upstream modelID and may contain results from the
// incompatible stateless WorkBuddy probe. Do not reuse those results.
const STORAGE_KEY = "opencode:model-test-results:v2"
const RESULT_MAX_AGE_MS = 24 * 60 * 60 * 1000
const TEST_TIMEOUT_MS = 45_000
const SELECTOR_CONTENT = '[data-slot="dialog-content"].model-dialog'
const SELECTOR_CONTAINER_CLASS = "odm-model-selector-container"
const PRESETS_POPOVER = '[data-component="menu-v2-content"][data-slot="model-presets"]'
const PRESETS_CLASS = "odm-model-presets"
const PRESETS_ROW = '[data-slot="model-presets-row"]'
const PRESETS_HEADING = '[data-slot="model-presets-heading"]'
const PRESETS_FIELD = '[data-slot="model-presets-field"]'
const PRESETS_NAME = '[data-slot="model-presets-name"] bdi'
const PRESETS_STAR = '[data-slot="model-presets-star"]'
const PROVIDER_GROUP = '[data-component="settings-models-provider"], [data-component="provider-model-group"]'

function loadStoredResults(): Map<string, ModelTestResult> {
  const map = new Map<string, ModelTestResult>()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as [string, ModelTestResult][]
      for (const [key, result] of parsed) {
        // A request cannot still be running after the window or plugin was reloaded.
        if ((result.status === "success" || result.status === "error") &&
          typeof result.testedAt === "number" && result.testedAt <= Date.now() &&
          Date.now() - result.testedAt <= RESULT_MAX_AGE_MS) map.set(key, result)
      }
    }
  } catch {
    // Non-blocking
  }
  return map
}

function saveStoredResults(map: Map<string, ModelTestResult>) {
  try {
    const stored = loadStoredResults()
    for (const [key, result] of map) {
      if ((result.testedAt ?? 0) >= (stored.get(key)?.testedAt ?? 0)) stored.set(key, result)
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...stored.entries()]))
  } catch {
    // Non-blocking
  }
}

export function setupModelTester(ctx: SetupContext<any>): () => void {
  const results = loadStoredResults()
  const lifetime = new AbortController()
  let disposed = false
  let isTesting = false
  let testedCount = 0
  let totalCount = 0
  let abortController: AbortController | null = null
  let scheduledFrame: number | undefined

  let cachedModels: (ModelTarget & { enabled?: boolean; type?: string })[] = []
  let cachedProviders: MatchProviderItem[] = []
  let metadataGeneration = 0
  const singleTests = new Set<string>()
  const testingKeys = new Set<string>()
  const injected = new Set<HTMLElement>()
  const sizedContainers = new Set<HTMLElement>()
  const enhancedPopovers = new Set<HTMLElement>()
  const bars = new WeakMap<HTMLElement, HTMLElement>()
  const badges = new WeakMap<HTMLElement, HTMLElement>()
  const rendered = new WeakMap<HTMLElement, string>()

  async function refreshModelMetadata(cancel?: AbortSignal): Promise<boolean> {
    const generation = ++metadataGeneration
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000), ...(cancel ? [cancel] : [])])
    try {
      // Some clients do not honor abort, so bound the wait as well as the request.
      const request = Promise.all([
        (ctx.client as any).model.list({}, { signal }),
        (ctx.client as any).provider.list({}, { signal }).catch(() => undefined),
      ])
      const [modelsRes, providersRes] = await new Promise<any[]>((resolve, reject) => {
        const abort = () => {
          signal.removeEventListener("abort", abort)
          reject(new Error("Metadata request cancelled"))
        }
        if (signal.aborted) return abort()
        signal.addEventListener("abort", abort, { once: true })
        request.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
      })
      if (disposed || generation !== metadataGeneration || signal.aborted) return false
      const models = Array.isArray(modelsRes) ? modelsRes : modelsRes?.data
      if (!Array.isArray(models) || models.some((model) => typeof model?.enabled !== "boolean")) return false
      cachedModels = models
      const providers = Array.isArray(providersRes) ? providersRes : providersRes?.data
      if (Array.isArray(providers)) cachedProviders = providers
      scheduleUpdate()
      return true
    } catch {
      // Keep the last successful metadata if the service is temporarily unavailable.
      return false
    }
  }

  function findModelRows(): HTMLElement[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        '.settings-models [data-component="settings-row"], .settings-manage-models-dialog .manage-models-rows > .search-list-row',
      ),
    )
  }

  function resolveModelForRow(row: HTMLElement): ModelTarget | undefined {
    const title = row.querySelector('[data-slot="settings-row-title"], .search-list-title')?.textContent?.trim()
    const group = row.closest<HTMLElement>(PROVIDER_GROUP)
    if (!title || !group) return undefined

    const providerID = group.dataset.provider
    const providerTitle = group.querySelector(".settings-models-group-title, .provider-model-group-title")?.textContent || ""
    const models = providerID ? cachedModels.filter((model) => model.providerID === providerID) : cachedModels
    return findModelForElement(title, providerTitle, models, cachedProviders, { providerID })
  }

  function findModelSelectorDialogs(): HTMLElement[] {
    // OpenCode 2.3: dialog-v2 (positioning) > dialog-container (size) > model-dialog.
    // The settings search field is a sibling of .settings-models, so its placeholder
    // cannot distinguish the settings page from a model selector.
    return Array.from(document.querySelectorAll<HTMLElement>(SELECTOR_CONTENT)).filter(
      (dialog) => dialog.parentElement?.matches('[data-slot="dialog-container"]') &&
        dialog.parentElement.parentElement?.matches('[data-component="dialog-v2"]'),
    )
  }

  function findModelPresetsPopovers(): HTMLElement[] {
    // Model favorites (OpenCode 2.5+) replaces the model dialog with a
    // menu-v2 popover. It keeps model identity in each row's id.
    return Array.from(document.querySelectorAll<HTMLElement>(PRESETS_POPOVER))
  }

  function presetGroupLabel(row: HTMLElement): string {
    // Headings are siblings of rows inside #model-presets-list.
    let node = row.previousElementSibling
    while (node) {
      if (node.matches(PRESETS_HEADING)) {
        const label = node.firstElementChild?.textContent ?? node.textContent ?? ""
        return label.replace(/\s+/g, " ").trim()
      }
      node = node.previousElementSibling
    }
    return ""
  }

  function resolvePresetRowModel(row: HTMLElement): ModelTarget | undefined {
    const name = row.querySelector(PRESETS_NAME)?.textContent?.trim() ?? ""
    return findModelForPresetRow(row.id, name, presetGroupLabel(row), cachedModels, cachedProviders)
  }

  function badgeContent(result: ModelTestResult, model: ModelTarget) {
    let text = ""
    let detail = ""
    if (result.status === "testing") {
      text = ctx.t("modelTest.status.testing")
      detail = text
    } else if (result.status === "success") {
      text = formatLatency(result.latency)
      detail = ctx.t("modelTest.tooltip.success", { latency: text, time: formatDateTime(result.testedAt) })
    } else if (result.status === "error") {
      const latency = result.latency ? formatLatency(result.latency) : ""
      text = [ctx.t("modelTest.status.unavailable"), latency].filter(Boolean).join(" ")
      detail = ctx.t("modelTest.tooltip.error", {
        error: result.error || "Unknown error",
        latency: latency || "N/A",
        time: formatDateTime(result.testedAt),
      })
    } else if (result.status === "cancelled") {
      text = ctx.t("modelTest.status.cancelled")
      detail = text
    }
    return { text, title: `${model.name} (${model.providerID})\n${detail}` }
  }

  function renderBadge(
    row: HTMLElement,
    host: HTMLElement,
    model: ModelTarget,
    selector: boolean,
    active: Set<HTMLElement>,
  ) {
    const key = modelKey(model.providerID, model.id)
    const stored = results.get(key)
    const result: ModelTestResult | undefined = testingKeys.has(key)
      ? { key, providerID: model.providerID, modelID: model.id, modelName: model.name, status: "testing" }
      : stored && stored.testedAt && Date.now() - stored.testedAt <= RESULT_MAX_AGE_MS ? stored : undefined
    if (!result || result.status === "idle") return

    let badge = badges.get(row)
    if (!badge) {
      // Selector rows are already buttons. Their badges remain part of model selection.
      badge = document.createElement(selector ? "span" : "button")
      if (badge instanceof HTMLButtonElement) badge.type = "button"
      badges.set(row, badge)
    }
    injected.add(badge)
    active.add(badge)

    if (selector) {
      const anchor = host.querySelector<HTMLElement>(
        ':scope > [data-slot="model-dialog-variant"], :scope > [data-slot="model-presets-star"]',
      )
      if (badge.parentElement !== host || (anchor && badge.nextElementSibling !== anchor)) {
        host.insertBefore(badge, anchor)
      }
    } else if (badge.parentElement !== host) {
      // Insert alongside the switch wrapper, never inside its label/input structure.
      host.prepend(badge)
    }

    const { text, title } = badgeContent(result, model)
    const signature = JSON.stringify([model.id, result.key, result.status, text, title])
    if (rendered.get(badge) === signature) return
    rendered.set(badge, signature)
    badge.dataset.modelKey = result.key
    badge.className = `odm-model-status odm-model-status--${selector ? "selector" : "interactive"} odm-model-status--${result.status}`
    badge.title = title
    if (!selector) {
      badge.setAttribute("aria-label", `${text} — ${ctx.t("modelTest.retestModel", { model: model.name })}`)
      badge.setAttribute("aria-description", title)
    }

    const dot = document.createElement("span")
    dot.className = `odm-model-dot odm-model-dot--${result.status}`
    dot.setAttribute("aria-hidden", "true")
    const label = document.createElement("span")
    label.className = "odm-model-latency"
    label.textContent = text
    badge.replaceChildren(dot, label)

    if (!selector) {
      badge.onclick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        void retestSingleModel(model)
      }
    }
  }

  function renderBarContent(bar: HTMLElement) {
    const enabledKeys = new Set(cachedModels.filter((model) => model.enabled && (!model.type || model.type === "chat"))
      .map((model) => modelKey(model.providerID, model.id)))
    const summary = computeSummary([...results.values()].filter((result) => enabledKeys.has(result.key) &&
      result.testedAt && Date.now() - result.testedAt <= RESULT_MAX_AGE_MS))
    const disabled = isTesting || singleTests.size > 0
    const label = isTesting
      ? ctx.t("modelTest.testing", { current: testedCount, total: totalCount })
      : ctx.t(summary.total > 0 ? "modelTest.retest" : "modelTest.button")
    const time = summary.testedAt ? formatDateTime(summary.testedAt) : ""
    const summaryText = summary.total > 0 ? `✓ ${summary.success} · ✗ ${summary.failed}${time ? ` · ${time}` : ""}` : ""
    const cancelLabel = ctx.t("modelTest.cancel")
    const signature = JSON.stringify([isTesting, disabled, label, summaryText, cancelLabel])
    if (rendered.get(bar) === signature) return
    rendered.set(bar, signature)

    let button = bar.querySelector<HTMLButtonElement>(".odm-test-btn")
    if (!button) {
      button = document.createElement("button")
      button.type = "button"
      button.onclick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        void testAllEnabledModels()
      }
      bar.append(button)
    }
    button.disabled = disabled
    button.className = `odm-test-btn ${isTesting ? "odm-test-btn--testing" : "odm-test-btn--primary"}`
    button.title = [label, summaryText].filter(Boolean).join("\n")
    button.setAttribute("aria-label", label)
    const icon = document.createElement("span")
    icon.setAttribute("aria-hidden", "true")
    if (isTesting) icon.className = "odm-spinner"
    else icon.textContent = "⚡"
    const text = document.createElement("span")
    text.className = "odm-test-btn-label"
    text.textContent = label
    button.replaceChildren(icon, text)

    let cancel = bar.querySelector<HTMLButtonElement>(".odm-cancel-btn")
    if (isTesting) {
      if (!cancel) {
        cancel = document.createElement("button")
        cancel.type = "button"
        cancel.className = "odm-cancel-btn"
        cancel.onclick = (event) => {
          event.preventDefault()
          event.stopPropagation()
          abortController?.abort()
        }
        bar.append(cancel)
      }
      cancel.textContent = bar.classList.contains("odm-models-test-bar--selector") ? "×" : cancelLabel
      cancel.title = cancelLabel
      cancel.setAttribute("aria-label", cancelLabel)
    } else {
      cancel?.remove()
    }

    let summaryElement = bar.querySelector<HTMLElement>(".odm-test-summary")
    if (!isTesting && summary.total > 0) {
      if (!summaryElement) {
        summaryElement = document.createElement("span")
        summaryElement.className = "odm-test-summary"
        bar.append(summaryElement)
      }
      summaryElement.title = ctx.t("modelTest.summary", { success: summary.success, failed: summary.failed, time })
      summaryElement.setAttribute("aria-label", summaryElement.title)
      const success = document.createElement("span")
      success.className = "odm-test-summary-dot--success"
      success.textContent = `✓ ${summary.success}`
      const failed = document.createElement("span")
      failed.className = "odm-test-summary-dot--failed"
      failed.textContent = `✗ ${summary.failed}`
      summaryElement.replaceChildren(
        success,
        document.createTextNode(" · "),
        failed,
        document.createTextNode(time ? ` · ${time}` : ""),
      )
    } else {
      summaryElement?.remove()
    }
  }

  function ensureBar(host: HTMLElement | null, kind: "settings" | "selector" | "manage", active: Set<HTMLElement>) {
    if (!host) return
    let bar = bars.get(host)
    if (!bar) {
      bar = document.createElement("div")
      bar.className = `odm-models-test-bar odm-models-test-bar--${kind}`
      bars.set(host, bar)
    }
    injected.add(bar)
    active.add(bar)
    if (bar.parentElement !== host) host.append(bar)
    renderBarContent(bar)
  }

  function updateUI() {
    if (disposed) return
    if (scheduledFrame !== undefined) cancelAnimationFrame(scheduledFrame)
    scheduledFrame = undefined

    // Our own DOM writes must not start another observer/frame cycle.
    observer.disconnect()
    try {
      const active = new Set<HTMLElement>()
      const containers = new Set<HTMLElement>()
      const popovers = new Set<HTMLElement>()

      for (const body of document.querySelectorAll<HTMLElement>(".settings-tab-body.settings-models")) {
        const header = body.previousElementSibling
        if (header instanceof HTMLElement && header.matches(".settings-tab-header")) {
          ensureBar(header, "settings", active)
        }
      }
      for (const dialog of document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"].settings-manage-models-dialog')) {
        ensureBar(dialog.querySelector(".manage-models-search"), "manage", active)
      }
      for (const row of findModelRows()) {
        const model = resolveModelForRow(row)
        const control = row.querySelector<HTMLElement>('[data-slot="settings-row-control"], .search-list-trailing')
        if (model && control) renderBadge(row, control, model, false, active)
      }

      const modelsByOption = new Map(cachedModels.map((model) => [modelKey(model.providerID, model.id), model]))
      for (const dialog of findModelSelectorDialogs()) {
        const container = dialog.parentElement!
        containers.add(container)
        if (!container.classList.contains(SELECTOR_CONTAINER_CLASS)) container.classList.add(SELECTOR_CONTAINER_CLASS)
        sizedContainers.add(container)

        // Native model dialogs keep keyboard focus in the search field except for
        // its trailing actions. Use that existing slot for compact test controls.
        ensureBar(
          dialog.querySelector('[data-slot="search-list-search"] [data-slot="text-input-v2-trailing"]'),
          "selector",
          active,
        )
        for (const row of dialog.querySelectorAll<HTMLElement>('[data-slot="search-list-row"][data-option-key]')) {
          const model = modelsByOption.get(row.dataset.optionKey!)
          if (model) renderBadge(row, row, model, true, active)
        }
      }

      // Model favorites (OpenCode 2.5+) opens a compact menu instead of the
      // model dialog. Its rows carry an exact model key in the id, and favorite
      // presets fall back to the group heading plus the visible name.
      for (const popover of findModelPresetsPopovers()) {
        // Plugin styles use this class to raise the list's native height cap.
        if (!popover.classList.contains(PRESETS_CLASS)) popover.classList.add(PRESETS_CLASS)
        enhancedPopovers.add(popover)
        popovers.add(popover)
        // The search field keeps the menu's keyboard focus and is present in
        // every view, so its row is the stable place for compact controls.
        ensureBar(popover.querySelector(PRESETS_FIELD), "selector", active)
        for (const row of popover.querySelectorAll<HTMLElement>(PRESETS_ROW)) {
          const model = resolvePresetRowModel(row)
          if (model) renderBadge(row, row, model, true, active)
        }
      }

      for (const element of injected) {
        if (active.has(element)) continue
        element.remove()
        injected.delete(element)
      }
      for (const container of sizedContainers) {
        if (containers.has(container)) continue
        container.classList.remove(SELECTOR_CONTAINER_CLASS)
        sizedContainers.delete(container)
      }
      for (const popover of enhancedPopovers) {
        if (popovers.has(popover)) continue
        popover.classList.remove(PRESETS_CLASS)
        enhancedPopovers.delete(popover)
      }
    } finally {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "id", "data-option-key", "aria-checked", "data-checked", "data-state"],
      })
    }
  }

  function scheduleUpdate() {
    if (disposed || scheduledFrame !== undefined) return
    scheduledFrame = requestAnimationFrame(updateUI)
  }

  async function retestSingleModel(model: ModelTarget) {
    const key = modelKey(model.providerID, model.id)
    if (disposed || isTesting || singleTests.has(key)) return
    singleTests.add(key)
    testingKeys.add(key)
    updateUI()
    try {
      const result = await testSingleModel(ctx.client, model, { timeoutMs: TEST_TIMEOUT_MS, signal: lifetime.signal })
      if (!disposed && result.status !== "cancelled") results.set(key, result)
    } finally {
      singleTests.delete(key)
      testingKeys.delete(key)
      if (!disposed) {
        saveStoredResults(results)
        updateUI()
      }
    }
  }

  async function testAllEnabledModels() {
    if (disposed || isTesting || singleTests.size > 0) return
    isTesting = true
    testedCount = 0
    totalCount = 0
    const controller = new AbortController()
    abortController = controller
    updateUI()

    const loadingToast = ctx.toast.show({
      variant: "loading",
      title: ctx.t("modelTest.toast.scanning"),
      persistent: true,
    })

    try {
      const metadataLoaded = await refreshModelMetadata(controller.signal)
      if (disposed || controller.signal.aborted) return
      if (!metadataLoaded) {
        ctx.toast.show({ variant: "error", title: ctx.t("modelTest.toast.scanFailed") })
        return
      }

      const enabledTargets: ModelTarget[] = []
      const seenKeys = new Set<string>()
      function include(model: ModelTarget) {
        const key = modelKey(model.providerID, model.id)
        if (seenKeys.has(key)) return
        seenKeys.add(key)
        enabledTargets.push(model)
      }
      const skipped = cachedModels.filter((model) => model.enabled && model.type && model.type !== "chat").length
      for (const model of cachedModels) if (model.enabled && (!model.type || model.type === "chat")) include(model)

      if (!enabledTargets.length) {
        ctx.toast.show({ variant: "default", title: skipped ? ctx.t("modelTest.toast.skipped", { count: skipped }) : ctx.t("modelTest.toast.noneEnabled") })
        return
      }
      totalCount = enabledTargets.length
      for (const model of enabledTargets) {
        testingKeys.add(modelKey(model.providerID, model.id))
      }
      updateUI()

      await testMultipleModels(ctx.client, enabledTargets, {
        concurrency: 3,
        timeoutMs: TEST_TIMEOUT_MS,
        signal: controller.signal,
        onModelResult(result) {
          if (disposed) return
          testingKeys.delete(result.key)
          if (result.status !== "cancelled") results.set(result.key, result)
          saveStoredResults(results)
          testedCount++
          updateUI()
        },
      })
      if (disposed || controller.signal.aborted) return

      const summary = computeSummary(
        enabledTargets.map((model) => results.get(modelKey(model.providerID, model.id))!),
      )
      ctx.toast.show(summary.failed === 0
        ? { variant: "success", title: ctx.t("modelTest.toast.allSuccess", { total: summary.total }) }
        : {
          variant: "error",
          title: ctx.t("modelTest.toast.complete", { success: summary.success, failed: summary.failed }),
        })
      if (skipped) ctx.toast.show({ variant: "default", title: ctx.t("modelTest.toast.skipped", { count: skipped }) })
    } catch (error: unknown) {
      if (!disposed && !controller.signal.aborted) {
        ctx.toast.show({
          variant: "error",
          title: error instanceof Error ? error.message : "An error occurred during model testing",
        })
      }
    } finally {
      loadingToast.dismiss()
      isTesting = false
      abortController = null
      if (!disposed) {
        testingKeys.clear()
        saveStoredResults(results)
        updateUI()
      }
    }
  }

  const runModelTest = () => testAllEnabledModels()
  const observer = new MutationObserver(scheduleUpdate)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return
    for (const [key, result] of loadStoredResults()) {
      if ((result.testedAt ?? 0) > (results.get(key)?.testedAt ?? 0)) results.set(key, result)
    }
    scheduleUpdate()
  }

  function cleanup() {
    if (disposed) return
    disposed = true
    if (triggerModelTest === runModelTest) triggerModelTest = null
    ctx.signal.removeEventListener("abort", cleanup)
    observer.disconnect()
    if (scheduledFrame !== undefined) cancelAnimationFrame(scheduledFrame)
    lifetime.abort()
    abortController?.abort()
    window.removeEventListener("storage", onStorage)
    for (const element of injected) element.remove()
    for (const container of sizedContainers) container.classList.remove(SELECTOR_CONTAINER_CLASS)
    for (const popover of enhancedPopovers) popover.classList.remove(PRESETS_CLASS)
    injected.clear()
    sizedContainers.clear()
    enhancedPopovers.clear()
  }

  if (ctx.signal.aborted) {
    cleanup()
  } else {
    triggerModelTest = runModelTest
    ctx.signal.addEventListener("abort", cleanup, { once: true })
    window.addEventListener("storage", onStorage)
    updateUI()
    void refreshModelMetadata()
  }
  return cleanup
}
