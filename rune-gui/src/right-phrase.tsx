import type { RightPhraseMode, RightPhraseResult } from "../../src/right-phrase/types"
import type { DialogHub } from "./dialog-hub"
import { addSidebarAction, sidebarActionKey } from "./sidebar-action"
import { currentServer, unwrapResponse } from "./util"

const ID = "right-phrase"
const INPUT = "odm-right-phrase-input"
const LIMIT = 4_000

export function setupRightPhrase(ctx: WindowContext, hub: DialogHub) {
  const { Composer, Dialog, I18n, Layout, Server, Servers, System, Toast } = ctx.services
  const editor = ctx.CreateEditor("")
  const changed = ctx.CreateSignal()
  const t = (key: string, args?: Record<string, number>) => I18n.T(`phrase.${key}`, args)
  editor.Changed.Connect(() => changed.Fire())
  I18n.Changed.Connect(() => changed.Fire())

  let mode: RightPhraseMode = "say"
  let result: RightPhraseResult | undefined
  let error = ""
  let active: { job: string; scope: ServerRequestOptions } | undefined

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
    editor.SetText(prefill?.trim().slice(0, LIMIT) ?? "")
    hub.set(ID)
    Dialog.Open(ID)
    Layout.Focus(INPUT)
    changed.Fire()
  }

  function generate() {
    const input = editor.Text().trim()
    if (active || !input || input.length > LIMIT) return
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
    changed.Fire()
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(ID, "generate", { job, mode: requestMode, input, ...(model ? { model } : {}) }, scope)
        if (active !== request) return
        const reply = unwrapResponse(response) as { status?: string; result?: RightPhraseResult } | undefined
        if (response.ok && reply?.status === "ok" && Array.isArray(reply.result?.options)) result = reply.result
        else {
          const code = reply?.status
          error = t(code === "timeout" || code === "freeModel" || code === "proxy" || code === "cancelled" || code === "busy" ? code : "failed")
        }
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

  function insert(text: string) {
    if (!Composer.Active()) {
      Toast.Info(t("noComposer"))
      return
    }
    close()
    Composer.InsertText(text)
    Composer.Focus()
    Toast.Success(t("inserted"))
  }

  function render(view: View) {
    const length = editor.Text().length
    return (
      <frame direction="col" w="full" h="full" minH={0} focusReturn={sidebarActionKey(ID)}>
        <dialogHeader title={t("title")} description={t("description")} closeLabel={I18n.T("common.close")} />
        <col w="full" grow={1} minH={0} shrink scrollY px={16} pb={16} gap={12}>
          <row gap={8} wrap>
            {(["say", "reply"] as const).map((id) => (
              <button key={id} text={t(id)} variant={mode === id ? "contrast" : "neutral"} disabled={!!active}
                onPress={view.Handler(() => {
                  if (mode === id) return
                  mode = id
                  result = undefined
                  error = ""
                  changed.Fire()
                })} />
            ))}
          </row>
          <field editor={editor} key={INPUT} w="full" minH={110} multiline readOnly={!!active}
            placeholder={t(mode === "say" ? "sayInput" : "replyInput")} label={t(mode === "say" ? "sayInput" : "replyInput")}
            invalid={length > LIMIT} onSubmit={view.Handler(generate)} />
          <text size={12} color={length > LIMIT ? "status-danger" : "text-weak"}>{t("length", { length, limit: LIMIT })}</text>
          <text size={12} color="text-weak" wrap>{t("privacy")}</text>
          <row align="center" gap={8} wrap>
            {active ? (
              <>
                <loader size={14} />
                <text role="status">{t("generating")}</text>
                <button text={t("cancel")} onPress={view.Handler(() => cancel(true))} />
              </>
            ) : <button text={t("generate")} variant="contrast" disabled={!editor.Text().trim() || length > LIMIT} onPress={view.Handler(generate)} />}
          </row>
          {error ? <text role="status" color="status-danger" wrap>{error}</text> : null}
          {result?.translation ? (
            <col w="full" gap={5} pad={12} radius={8} fill="surface-1">
              <text weight="semibold">{t("translation")}</text>
              <text wrap selectable>{result.translation}</text>
            </col>
          ) : null}
          {result?.options.map((option, index) => (
            <col key={`phrase:${index}`} w="full" gap={6} pad={12} radius={8} fill="surface-1">
              <text size={12} color="text-weak" wrap>{option.tone}</text>
              <text weight="semibold" wrap selectable>{option.english}</text>
              {option.meaning ? <text color="text-weak" wrap>{option.meaning}</text> : null}
              <row gap={6} wrap justify="end">
                <button size="small" text={t("copy")} onPress={view.Handler(() => { System.CopyText(option.english); Toast.Success(t("copied")) })} />
                <button size="small" text={t("insert")} onPress={view.Handler(() => insert(option.english))} />
              </row>
            </col>
          ))}
        </col>
        <divider />
        <row justify="end" px={16} py={10}><button text={I18n.T("common.close")} onPress={view.Handler(close)} /></row>
      </frame>
    )
  }

  hub.onReplaced(ID, dismiss)
  ctx.AddDialog({ id: ID, size: "large", title: t("title"), onDismiss: dismiss,
    render: (view) => view.Memo(ID, `${changed.Version()}:${editor.Version()}`, () => render(view)) })
  ctx.AddCommand({ id: "open-right-phrase", title: t("open"), slash: { name: ID, arguments: true }, run: open })
  addSidebarAction(ctx, hub, { id: ID, order: 50, icon: "speech-bubble", label: () => t("title"), run: () => {
    if (Dialog.IsOpen(ID)) close()
    else open()
  } })
  ctx.Disposing.Connect(() => cancel(false))
}
