import { For, Show, createMemo, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { FavoriteButton } from "../src/session-manager/favorites-ui"
import "../src/session-manager/favorites.css"
import { groupSessionsByProject } from "../src/session-manager/project-groups"
import { ProjectGroupSection } from "../src/session-manager/project-group-ui"
import { SessionCardGrid } from "../src/session-manager/session-card-grid"
import { IcaUsageDialog } from "../src/ibm-ica-usage/dialog"
import { translateIcaUsage } from "../src/ibm-ica-usage/i18n"
import "../src/ibm-ica-usage/usage.css"

const styles = document.createElement("style")
styles.textContent = `
  body { margin: 0; padding: 40px 24px; color: #293546; background: #f2f5fa; font-family: 'Segoe UI', system-ui, sans-serif; }
  main { max-width: 840px; margin: auto; } h1 { font-size: 24px; } p { color: #738095; line-height: 1.8; font-size: 13px; }
  section { background: white; border: 1px solid #dce3ec; border-radius: 10px; padding: 24px; margin: 20px 0; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  h2 { font-size: 15px; margin: 0; } .controls { display: flex; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
  .controls button { padding: 6px 10px; border: 1px solid #dce3ec; border-radius: 5px; background: white; cursor: pointer; }
  output { display: block; margin-top: 15px; font-size: 12px; color: #738095; }
  .fixture-titlebar { display: flex; align-items: center; gap: 14px; padding: 12px; margin-bottom: 20px; background: white; border: 1px solid #dce3ec; border-radius: 8px; }
  .fixture-host-pill { width: 28px; height: 28px; flex-shrink: 0; border-radius: 9999px; }
  .fixture-host-pill:hover { width: max-content; }
  .fixture-host-pill > button { display: flex; align-items: center; width: 100%; height: 100%; overflow: hidden; border: 0; border-radius: 9999px; background: #f2f5fa; color: #293546; cursor: pointer; }
  .fixture-host-pill .fixture-host-label { white-space: nowrap; opacity: 0; translate: 8px; flex-shrink: 0; margin-inline: 8px; font-size: 11px; }
  .fixture-host-pill:hover .fixture-host-label { opacity: 1; translate: none; }
  .fixture-host-icon { display: grid; place-items: center; flex-shrink: 0; width: 20px; height: 20px; }
  .fixture-session-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px; }
  .fixture-session-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .fixture-session-title { font-size: 13px; }
  .fixture-session-description { font-size: 11px; color: #738095; }
  .fixture-action { padding: 4px 10px; border: 1px solid #dce3ec; border-radius: 5px; background: white; color: #293546; font: inherit; font-size: 12px; cursor: pointer; }
  .fixture-layout-preview { width: min(100%, 1100px); margin: 12px auto; padding: 14px; border: 1px solid #dce3ec; border-radius: 8px; background: white; }
  .fixture-layout-preview h3 { margin: 0 0 10px; font-size: 13px; }
  @media(max-width: 500px) { body { padding: 20px 12px; } section { padding: 16px; } }
`
document.head.append(styles)

const ICA_WEEK = { start: Date.UTC(2026, 11, 14), nextReset: Date.UTC(2026, 11, 21) }
const icaFixtureResult = {
  fetchedAt: Date.UTC(2026, 11, 19, 6),
  providers: [
    {
      providerID: "ibm-ica-cpa-ctl", name: "IBM ICA 2.0 CPA CTL", label: "CPA CTL", instance: "REMEA", host: "api.remea.ica.ibm.com",
      status: "ok", keySpend: 215.2471, observedAt: Date.UTC(2026, 11, 19, 5, 58), observedVia: "request",
      week: { ...ICA_WEEK, used: 61.4, baselineAt: Date.UTC(2026, 11, 13, 22), basis: "carried" },
      weeklyLimit: 500, freeModels: ["OpenAI GPT-6 Luna", "Granite 4 Small", "OpenAI GPT-5.6 Luna", "Gemma 4 26B Preview", "Llama 4 Maverick 17b Instruct", "Mistral Small"], stale: false, retryAfter: null, notice: null,
    },
    {
      providerID: "IBM-ICA 2.0", name: "IBM ICA 2.0 Elias", label: "Elias", instance: "Global", host: "api.servicesessentials.ibm.com",
      status: "server_error", keySpend: 14.21, observedAt: Date.UTC(2026, 11, 19, 5, 30), observedVia: "probe",
      week: { ...ICA_WEEK, used: null, baselineAt: null, basis: "unknown" },
      weeklyLimit: 500, freeModels: ["Granite 4 Small"], stale: true, retryAfter: null, notice: "probe_model_billed",
    },
  ],
} as const

const fixtureUi = {
  Dialog: (props: any) => (
    <div class="fixture-layout-preview" role="dialog" aria-label={props.title}>
      <h3>{props.title}</h3>
      <p>{props.description}</p>
      {props.children}
      <div style={{ "margin-top": "12px", "text-align": "end" }}>{props.footer}</div>
    </div>
  ),
  Button: (props: any) => <button class="fixture-action" disabled={props.disabled} onClick={props.onClick}>{props.children}</button>,
}

function IcaUsageFixture() {
  const [width, setWidth] = createSignal("640px")
  const client = { rpc: () => ({ get: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return icaFixtureResult } }) }
  return (
    <section id="fixture-ica-usage">
      <h2>ICA Usage</h2>
      <div class="controls">
        <button onClick={() => setWidth("640px")}>Dialog width (640px)</button>
        <button onClick={() => setWidth("360px")}>Narrow (360px)</button>
      </div>
      <div style={{ width: width(), "max-width": "100%" }}>
        <IcaUsageDialog dialog={{ close: () => undefined } as any} ui={fixtureUi} client={client as any} t={translateIcaUsage} />
      </div>
    </section>
  )
}

type FixtureSession = { id: string; title: string; description: string }

function FixtureCards(props: {
  sessions: readonly FixtureSession[]
  onOpen: (session: FixtureSession) => void
  onRemove: (session: FixtureSession) => void
}) {
  return (
    <SessionCardGrid
      sessions={props.sessions}
      renderCard={(session) => (
        <div class="odm-session-card">
          <div class="odm-session-card-content">
            <div class="odm-session-card-copy">
              <div class="odm-session-card-title">{session.title}</div>
              <div class="odm-session-card-description">{session.description}</div>
            </div>
            <div class="odm-session-actions">
              <button class="fixture-action" onClick={() => props.onOpen(session)}>Open</button>
              <button class="fixture-action" onClick={() => props.onRemove(session)}>Unfavorite</button>
            </div>
          </div>
        </div>
      )}
    />
  )
}

function Fixture() {
  const initial = [
    { id: "session-a", title: "API Integration and Setup", description: "Updated Nov 8, 2026, 4:30 PM" },
    { id: "session-b", title: "OpenCode Desktop Plugin Exploration", description: "Updated Nov 8, 2026, 3:10 PM" },
  ]
  const [favorites, setFavorites] = createSignal(initial)
  const [current, setCurrent] = createSignal(initial[0])
  const [compact, setCompact] = createSignal(false)
  const [opened, setOpened] = createSignal("none")
  const [openCount, setOpenCount] = createSignal(0)
  const [managerVisible, setManagerVisible] = createSignal(false)
  const [groupQuery, setGroupQuery] = createSignal("")
  const [folded, setFolded] = createSignal<string[]>([])

  const [openedInNewWindow, setOpenedInNewWindow] = createSignal("none")
  const isFavorite = () => favorites().some((item) => item.id === current().id)

  function toggle() {
    const session = current()
    setFavorites((items) =>
      items.some((item) => item.id === session.id)
        ? items.filter((item) => item.id !== session.id)
        : [session, ...items],
    )
  }

  const groups = createMemo(() =>
    groupSessionsByProject(
      favorites().map((session) => ({
        ...session,
        serverID: "sidecar",
        directory: session.id === "session-a" ? "C:/projects/workspace" : "C:/projects/desktop-plugin",
      })),
      {
        sidecar: [
          { id: "workspace", canonical: "C:/projects/workspace", name: "workspace", sandboxes: [] },
          { id: "desktop", canonical: "C:/projects/desktop-plugin", name: "Desktop Plugin", sandboxes: [] },
        ],
      },
      "Unknown project",
      groupQuery(),
    ),
  )

  return (
    <main>
      <h1>OpenCode Desktop Manager · Component Test</h1>
      <p>Interactive fixture testing favorites, titlebar button, and collapsible project grouping.</p>

      <div class="fixture-titlebar">
        <span style={{ "font-size": "12px" }}>Titlebar Pill</span>
        <div data-slot="titlebar-update" class="fixture-host-pill">
          <button
            type="button"
            aria-label="opencode-desktop-manager: Open Session Manager"
            aria-pressed={managerVisible()}
            onClick={() => setManagerVisible((value) => !value)}
          >
            <span data-slot="titlebar-update-label" class="fixture-host-label">
              Session Manager
            </span>
            <span class="fixture-host-icon" aria-hidden="true">
              ☷
            </span>
          </button>
        </div>
      </div>
      <output id="fixture-titlebar-result">Manager Dialog State: {managerVisible() ? "Open" : "Closed"}</output>

      <section>
        <header>
          <h2>{current().title}</h2>
          <div class="odm-session-header-actions">
            <button
              type="button"
              class="odm-favorite-button odm-new-window-button"
              aria-label="Open this session in a new window"
              title="Open this session in a new window"
              onClick={() => setOpenedInNewWindow(current().id)}
            >
              <span aria-hidden="true">↗</span>
              <Show when={!compact()}>
                <span>Open in new window</span>
              </Show>
            </button>
            <FavoriteButton
              favorite={isFavorite()}
              busy={false}
              compact={compact()}
              label={isFavorite() ? "Favorited" : "Favorite this session"}
              hint={isFavorite() ? "Unfavorite" : "Favorite this session"}
              onToggle={toggle}
            />
          </div>
        </header>
        <div class="controls">
          <button onClick={() => setCurrent(initial[0])}>Switch to Session A</button>
          <button onClick={() => setCurrent(initial[1])}>Switch to Session B</button>
          <button onClick={() => setCompact((value) => !value)}>Toggle Compact Title</button>
        </div>
        <output id="fixture-new-window-result">Opened in new window: {openedInNewWindow()}</output>
      </section>

      <section>
        <h2>Favorite Sessions</h2>
        <p>Two-column cards with explicit Open and Unfavorite actions.</p>
        <FixtureCards
          sessions={favorites()}
          onOpen={(session) => {
            setOpened(session.id)
            setOpenCount((count) => count + 1)
            setCurrent(session)
          }}
          onRemove={(session) => setFavorites((items) => items.filter((item) => item.id !== session.id))}
        />
        <output id="fixture-result">
          Last Opened: {opened()} · Open Count: {openCount()} · Total Favorites: {favorites().length}
        </output>
      </section>

      <section>
        <h2>Responsive Split Layout</h2>
        <p>Resize the browser to check the actual two-pane and stacked container-query breakpoints.</p>
        <div class="fixture-layout-preview">
          <h3>Session Manager</h3>
          <div class="odm-manager-dialog">
            <div class="odm-manager-layout">
              <div class="odm-manager-pane odm-favorites-pane" role="region" aria-label="Favorite sessions" tabIndex={0}>
                <h3>Favorite sessions</h3>
                <FixtureCards
                  sessions={favorites()}
                  onOpen={(session) => setOpened(session.id)}
                  onRemove={(session) => setFavorites((items) => items.filter((item) => item.id !== session.id))}
                />
              </div>
              <div class="odm-manager-pane odm-recent-pane" role="region" aria-label="Recent sessions" tabIndex={0}>
                <h3>Recent sessions</h3>
                <FixtureCards
                  sessions={initial}
                  onOpen={(session) => setOpened(session.id)}
                  onRemove={() => undefined}
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <IcaUsageFixture />

      <section id="fixture-project-groups">
        <h2>Collapsible Project Groups</h2>
        <p>Collapse and expand project sections without modifying saved favorites.</p>
        <input
          aria-label="Search sessions or projects"
          placeholder="Search sessions or projects"
          value={groupQuery()}
          onInput={(event) => {
            setGroupQuery(event.currentTarget.value)
            setFolded([])
          }}
        />
        <div class="controls">
          <button onClick={() => setFolded(groups().map((group) => group.key))}>Collapse All</button>
          <button onClick={() => setFolded([])}>Expand All</button>
        </div>
        <For each={groups()}>
          {(group) => (
            <ProjectGroupSection
              title={group.title}
              directory={group.directory}
              count={group.sessions.length}
              expanded={!folded().includes(group.key)}
              onToggle={() =>
                setFolded((keys) =>
                  keys.includes(group.key) ? keys.filter((key) => key !== group.key) : [...keys, group.key],
                )
              }
            >
              <FixtureCards
                sessions={group.sessions}
                onOpen={(session) => {
                  setOpened(session.id)
                  setOpenCount((count) => count + 1)
                }}
                onRemove={(session) => setFavorites((items) => items.filter((item) => item.id !== session.id))}
              />
            </ProjectGroupSection>
          )}
        </For>
      </section>
    </main>
  )
}

render(() => <Fixture />, document.getElementById("root")!)
