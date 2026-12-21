export interface ProjectInfo {
  id: string
  canonical: string
  name?: string
  sandboxes: readonly string[]
}

interface ProjectSession {
  id: string
  title: string
  projectID?: string
  directory?: string
  serverID: string
}

export interface ProjectGroup<T> {
  key: string
  title: string
  directory: string
  sessions: T[]
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "")
  return /^[a-z]:\//i.test(normalized) ? normalized.toLocaleLowerCase() : normalized
}

interface Candidate {
  project: ProjectInfo
  roots: string[]
}

function contains(path: string, base: string): boolean {
  return path.startsWith(base) && (path.length === base.length || path.charCodeAt(base.length) === 47)
}

/**
 * The Rune VM caps live strings, so normalize each project root and session directory once per
 * call instead of once per session and project pair: Windows paths allocate on every normalization.
 */
export function groupSessionsByProject<T extends ProjectSession>(
  sessions: readonly T[],
  projects: Readonly<Record<string, readonly ProjectInfo[]>>,
  unknownTitle: string,
  query = "",
): ProjectGroup<T>[] {
  const groups = new Map<string, ProjectGroup<T>>()
  const search = query.trim().toLocaleLowerCase()
  const candidatesByServer = new Map<string, Candidate[]>()
  const normalized = new Map<string, string>()

  function normalizeOnce(path: string): string {
    let value = normalized.get(path)
    if (value === undefined) {
      value = normalizePath(path)
      normalized.set(path, value)
    }
    return value
  }

  function candidates(server: string): Candidate[] {
    let list = candidatesByServer.get(server)
    if (!list) {
      list = (projects[server] ?? [])
        .filter((project) => project.id !== "global")
        .map((project) => ({ project, roots: [project.canonical, ...project.sandboxes].map(normalizeOnce) }))
      candidatesByServer.set(server, list)
    }
    return list
  }

  for (const session of sessions) {
    const list = candidates(session.serverID)

    // Prefer the most specific matching root directory, including registered sandboxes/worktrees.
    let project: ProjectInfo | undefined
    if (session.directory) {
      const path = normalizeOnce(session.directory)
      for (const candidate of list) {
        if (project && candidate.project.canonical.length <= project.canonical.length) continue
        if (candidate.roots.some((root) => contains(path, root))) project = candidate.project
      }
    } else {
      project = list.find((item) => item.project.id === session.projectID)?.project
    }

    const directory = project?.canonical || session.directory || ""
    const title = project?.name || directory.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || unknownTitle
    const key = JSON.stringify([session.serverID, directory ? normalizeOnce(directory) : null])

    if (
      search &&
      ![session.id, session.title, title, directory].some((value) => value.toLocaleLowerCase().includes(search))
    ) {
      continue
    }

    let group = groups.get(key)
    if (!group) {
      group = { key, title, directory, sessions: [] }
      groups.set(key, group)
    }
    group.sessions.push(session)
  }

  return [...groups.values()]
}
