import ui from "@opencode/ui"
import type { RightPhraseMode, RightPhraseResult } from "../../src/right-phrase/types"
import type { DialogHub } from "./dialog-hub"
import { addSidebarAction, sidebarActionKey } from "./sidebar-action"
import { currentServer, unwrapResponse } from "./util"

const ID = "right-phrase"
const INPUT = "odm-right-phrase-input"
const LIMIT = 4_000
const COPIED_SECONDS = 1.8
const STATUSES = new Set(["timeout", "freeModel", "proxy", "cancelled", "busy"])

export function setupRightPhrase(ctx: WindowContext, hub: DialogHub) {
  const { Composer, Dialog, I18n, Layout, Server, Servers, System, Toast } = ctx.services
  const editor = ctx.CreateEditor("")
  const load = System.RandomId()
  const changed = ctx.CreateSignal()
  const t = (key: string, args?: Record<string, number>) => I18n.T(`phrase.${key}`, args)
  // Legacy accent (rgb 138 130 255) and its tints.
  const ACCENT = ui.hex("#8A82FF")
  const ACCENT_BORDER = ui.hex("#8A82FF73")
  const ACCENT_STRONG = ui.hex("#8A82FFBF")
  const ACCENT_FILL = ui.hex("#8A82FF0B")
  const CARD_BORDER = ui.hex("#8080803D")
  const CARD_FILL = ui.hex("#8080800D")
  const ERROR_BORDER = ui.hex("#E65C5C80")
  const ERROR_FILL = ui.hex("#E65C5C14")
  const WARNING = ui.hex("#D69E2E")
  const WARNING_BORDER = ui.hex("#D69E2E99")
  I18n.Changed.Connect(() => changed.Fire())
  editor.Changed.Connect(() => {
    // The field has no length limit of its own; keep the legacy textarea's maxlength.
    const text = editor.Text()
    if (text.length > LIMIT) editor.SetText(text.slice(0, LIMIT))
    changed.Fire()
  })

  let mode: RightPhraseMode = "say"
  let result: RightPhraseResult | undefined
  let error = ""
  let copied = -1
  let copiedTimer: TaskHandle | undefined
  let active: { job: string; scope: ServerRequestOptions } | undefined

  function clearCopied() {
    if (copiedTimer) task.cancel(copiedTimer)
    copiedTimer = undefined
    copied = -1
  }

  function cancel(showStatus: boolean) {
    const request = active
    if (!request) return
    active = undefined
    error = showStatus ? t("cancelled") : ""
    changed.Fire()
    // Use the captured server and directory even if routing changed while the request was running.
    task.spawn(async () => {
      try { await Server.RpcAsync(ID, "cancel", { job: request.job }, { ...request.scope, timeout: 5 }) }
      catch { /* The server also enforces a finite timeout. */ }
    })
  }

  function dismiss() {
    cancel(false)
    clearCopied()
    editor.SetText("")
    result = undefined
    error = ""
    if (hub.active() === ID) hub.set(null)
  }

  function close() {
    dismiss()
    Dialog.Close()
  }

  function open(prefill?: string) {
    if (Dialog.IsOpen(ID)) return
    mode = "say"
    error = ""
    result = undefined
    clearCopied()
    editor.SetText(prefill?.trim().slice(0, LIMIT) ?? "")
    hub.set(ID)
    Dialog.Open(ID)
    Layout.Focus(INPUT)
    changed.Fire()
  }

  function switchMode(next: RightPhraseMode) {
    if (active || mode === next) return
    mode = next
    result = undefined
    error = ""
    clearCopied()
    changed.Fire()
  }

  function generate() {
    if (active) return
    const input = editor.Text().trim()
    if (!input || input.length > LIMIT) {
      error = input ? t("tooLong", { limit: LIMIT }) : t("empty")
      changed.Fire()
      return
    }
    const inComposer = Composer.Active()
    const current = inComposer ? Composer.Model() : null
    if (inComposer && !current) {
      error = t("noModel")
      changed.Fire()
      return
    }
    const model = current ? { providerID: current.providerId, id: current.modelId, ...(current.variant ? { variant: current.variant } : {}) } : undefined
    const job = System.RandomId()
    const scope = { server: currentServer(Servers), directory: inComposer ? Composer.Directory() || undefined : undefined, timeout: 50 }
    const request = { job, scope }
    active = request
    const requestMode = mode
    result = undefined
    error = ""
    clearCopied()
    changed.Fire()
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(ID, "generate", { job, mode: requestMode, input, ...(model ? { model } : {}) }, scope)
        if (active !== request) return
        const reply = unwrapResponse(response) as { status?: string; result?: RightPhraseResult } | undefined
        if (response.ok && reply?.status === "ok" && Array.isArray(reply.result?.options)) result = reply.result
        else error = t(reply?.status && STATUSES.has(reply.status) ? reply.status : "failed")
      } catch {
        if (active === request) error = t("failed")
      } finally {
        if (active === request) {
          active = undefined
          changed.Fire()
        }
      }
    })
  }

  function copy(text: string, index: number) {
    System.CopyText(text)
    clearCopied()
    copied = index
    copiedTimer = task.delay(COPIED_SECONDS, () => {
      copiedTimer = undefined
      copied = -1
      changed.Fire()
    })
    changed.Fire()
  }

  function insert(text: string) {
    if (!Composer.Active()) {
      Toast.Error(t("noComposer"))
      return
    }
    Composer.InsertText(text)
    Toast.Success(t("inserted"))
  }

  function muted(key: string, text: string, size = 12): UiNode {
    return <text key={key} size={size} lineHeight={Math.round(size * 1.5)} color="text-weak" wrap>{text}</text>
  }

  function inputColumn(view: View, stacked: boolean): UiNode {
    const say = mode === "say"
    const length = editor.Text().length
    return (
      <col key="input-column" w={stacked ? "full" : "40%"} minW={stacked ? 0 : 300} shrink={!stacked} px={28} py={24}>
        <row key="tabs" role="group" label={t("mode")} w="full" gap={6} mb={22}>
          {(["say", "reply"] as const).map((id) => (
            <button key={id} grow={1} w="50%" size="small" text={t(id)} variant={mode === id ? "contrast" : "neutral"}
              disabled={!!active} onPress={view.Handler(() => switchMode(id))} />
          ))}
        </row>
        <text key="label" size={13} weight="semibold" tracking={-0.13} mb={9}>{say ? t("sayLabel") : t("replyLabel")}</text>
        <field editor={editor} key={INPUT} w="full" minH={150} multiline readOnly={!!active}
          placeholder={say ? t("sayInput") : t("replyInput")} label={say ? t("sayLabel") : t("replyLabel")}
          help={say ? t("sayHint") : t("replyHint")} onSubmit={view.Handler(generate)} />
        <row key="meta" w="full" justify="between" gap={10} mt={7}>
          <text size={11} color="text-weak">{say ? t("sayDirection") : t("replyDirection")}</text>
          <text size={11} color="text-weak" tabular>{t("length", { length, limit: LIMIT })}</text>
        </row>
        <col key="hint" w="full" minH={34} mt={3}>{muted("text", say ? t("sayHint") : t("replyHint"))}</col>
        <col key="model-hint" w="full" mt={12}>{muted("text", t("modelHint"), 11)}</col>
        {active ? (
          <button key="generate" w="full" mt={16} text={t("cancel")} variant="neutral" onPress={view.Handler(() => cancel(true))} />
        ) : (
          <button key="generate" w="full" mt={16} text={say ? t("generateSay") : t("generateReply")} variant="contrast"
            disabled={!editor.Text().trim()} onPress={view.Handler(generate)} />
        )}
        <row key="free" w="full" gap={7} align="start" mt={9}>
          <box w={14} h={14} mt={1} center radius={7} border={WARNING_BORDER}>
            <text size={9} weight="bold" color={WARNING} lineHeight={10}>!</text>
          </box>
          <rich size={11} lineHeight={17} color="text-weak" grow={1} shrink minW={0} wrap>
            {[{ text: t("freeTitle"), color: "text-base", weight: "semibold" }, " ", t("freeBody")]}
          </rich>
        </row>
        {error ? (
          <col key="error" role="alert" w="full" mt={12} px={12} py={10} radius={8} border={ERROR_BORDER} fill={ERROR_FILL}>
            <text size={12} lineHeight={18} wrap>{error}</text>
          </col>
        ) : null}
        <col key="privacy" w="full" gap={3} pt={22}>
          <text size={11} weight="semibold" tracking={0.22}>{t("privacyTitle").toUpperCase()}</text>
          {muted("text", t("privacy"), 11)}
        </col>
      </col>
    )
  }

  function optionCard(view: View, option: RightPhraseResult["options"][number], index: number): UiNode {
    const first = index === 0
    return (
      <row key={`option-${index}`} w="full" gap={14} align="center" wrap px={12} py={10} radius={9}
        border={first ? ACCENT_BORDER : CARD_BORDER} fill={first ? ACCENT_FILL : CARD_FILL}>
        <col key="content" grow={1} shrink minW={240} gap={0}>
          <row key="label" gap={8} align="end">
            <text size={11} weight="semibold" tracking={0.22}>{option.tone.toUpperCase()}</text>
            <text size={11} mono color="text-weak">{`/${String(index + 1).padStart(2, "0")}`}</text>
          </row>
          <text key="english" size={14} lineHeight={22} mt={4} mb={2} selectable wrap>{option.english}</text>
          {option.meaning ? <text key="meaning" size={12} lineHeight={18} color="text-weak" selectable wrap>{option.meaning}</text> : null}
        </col>
        <row key="actions" gap={6} ml={0}>
          <button key="copy" text={copied === index ? t("copied") : t("copy")} variant="neutral"
            onPress={view.Handler(() => copy(option.english, index))} />
          <button key="insert" text={t("insert")} variant="ghost" onPress={view.Handler(() => insert(option.english))} />
        </row>
      </row>
    )
  }

  function resultsColumn(view: View, stacked: boolean): UiNode {
    const say = mode === "say"
    return (
      <col key="results-column" role="region" label={say ? t("sayResults") : t("replyResults")}
        w={stacked ? "full" : "60%"} grow={1} shrink minW={0} px={28} py={24}>
        <row key="head" w="full" gap={12} align="start" justify="between" mb={16}>
          <col grow={1} shrink minW={0} gap={5}>
            <text size={16} weight="semibold" tracking={-0.24}>{say ? t("sayResults") : t("replyResults")}</text>
            {muted("subtitle", say ? t("saySubtitle") : t("replySubtitle"))}
          </col>
          {result ? (
            <box key="count" px={9} py={4} radius={999} border={CARD_BORDER}>
              <text size={11} color="text-weak" noWrap>{t("count", { count: result.options.length })}</text>
            </box>
          ) : null}
        </row>
        {active ? (
          <col key="loading" role="status" w="full" grow={1} minH={240} center>
            {muted("text", t("generating"))}
          </col>
        ) : null}
        {result?.translation ? (
          <frame key="translation" direction="col" w="full" pl={14} py={2} mb={16} border={ACCENT_STRONG} borderSides={[0, 0, 0, 2]}>
            <text size={11} weight="semibold" tracking={0.33} color="text-weak">{t("translation").toUpperCase()}</text>
            <text size={14} lineHeight={22} mt={6} selectable wrap>{result.translation}</text>
          </frame>
        ) : null}
        {result ? (
          <col key="cards" w="full" gap={8}>
            {result.options.map((option, index) => optionCard(view, option, index))}
          </col>
        ) : null}
        {!active && !result && !error ? (
          <col key="empty" w="full" grow={1} minH={240} gap={14} center>
            <box w={52} h={52} center radius={12} border={ACCENT_BORDER}>
              <text size={12} weight="bold" mono color={ACCENT}>R/P</text>
            </box>
            <text size={12} lineHeight={19} color="text-weak" textAlign="center" maxW={280} wrap>
              {say ? t("sayEmpty") : t("replyEmpty")}
            </text>
          </col>
        ) : null}
      </col>
    )
  }

  function render(view: View) {
    const stacked = Layout.Narrow()
    return (
      <frame direction="col" w="full" h="full" minH={0} focusReturn={sidebarActionKey(ID)}>
        <dialogHeader title={t("title")} description={t("description")} closeLabel={I18n.T("common.close")} />
        <divider />
        {stacked ? (
          <col key="body" w="full" grow={1} minH={0} shrink scrollY>
            {inputColumn(view, true)}
            <divider />
            {resultsColumn(view, true)}
          </col>
        ) : (
          <col key="body" w="full" grow={1} minH={0} shrink scrollY>
            <row key="columns" w="full" align="stretch">
              {inputColumn(view, false)}
              <divider vertical />
              {resultsColumn(view, false)}
            </row>
          </col>
        )}
        <divider />
        <row justify="end" px={16} py={10}><button text={I18n.T("common.close")} variant="ghost" onPress={view.Handler(close)} /></row>
      </frame>
    )
  }

  hub.onReplaced(ID, dismiss)
  ctx.AddDialog({ id: ID, size: "x-large", title: t("title"), onDismiss: dismiss,
    render: (view) => view.Memo(ID, `${load}:${changed.Version()}:${editor.Version()}:${Layout.Narrow()}`, () => render(view)) })
  ctx.AddCommand({ id: "open-right-phrase", title: t("open"), slash: { name: ID, arguments: true }, run: open })
  addSidebarAction(ctx, hub, { id: ID, order: 50, icon: "speech-bubble", label: () => t("title"), run: () => {
    if (Dialog.IsOpen(ID)) close()
    else open()
  } })
  ctx.Disposing.Connect(() => {
    cancel(false)
    clearCopied()
  })
}
