import { readFile, stat } from 'node:fs/promises'

export type ParsedObsidianP0 = {
  id: string
  tag: string
  text: string
  checked: boolean
}

export type ParsedObsidianStageRow = {
  trackName: string
  stage: string
  milestone: string
  statusText: string
}

export type ParsedObsidianBlocker = {
  title: string
  track: string
  detail: string
  date: string
}

export type ParsedObsidianTrack = {
  id: string
  index: number
  name: string
  pathHint: string
  summaryLines: string[]
  todos: string[]
  stage?: string
  statusText?: string
  blockers: string[]
}

export type ParsedObsidianPlan = {
  ok: boolean
  filePath: string
  mtimeMs: number | null
  error: string | null
  p0Items: ParsedObsidianP0[]
  tracks: ParsedObsidianTrack[]
  blockers: ParsedObsidianBlocker[]
  archivedCount: number
}

function cleanMarkdownInline(raw: string): string {
  return raw
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeTrackMatchKey(name: string): string {
  const withoutParens = name.replace(/[（(][^）)]*[）)]/g, ' ')
  return withoutParens.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
}

function isTrackKeyMatch(trackName: string, refName: string): boolean {
  const tk = normalizeTrackMatchKey(trackName)
  const rk = normalizeTrackMatchKey(refName)
  if (!tk || !rk) return false
  if (tk === rk) return true
  return rk.length >= 2 && tk.length >= 2 && (tk.includes(rk) || rk.includes(tk))
}

function parseMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null
  const cells = trimmed
    .slice(1, -1)
    .split('|')
    .map((c) => cleanMarkdownInline(c))
  if (cells.length === 0) return null
  // Skip separator rows like | :--- | :---: |
  if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return null
  return cells
}

export function parseObsidianMasterPlanMarkdown(
  markdown: string,
  filePath = ''
): ParsedObsidianPlan {
  const lines = markdown.split(/\r?\n/)
  const p0Items: ParsedObsidianP0[] = []
  const tracks: ParsedObsidianTrack[] = []
  const stageRows: ParsedObsidianStageRow[] = []
  const blockers: ParsedObsidianBlocker[] = []
  let archivedCount = 0

  let section: 'none' | 'p0' | 'tracks' | 'stages' | 'blockers' | 'archive' = 'none'
  let currentTrack: ParsedObsidianTrack | null = null
  let trackSubSection: 'none' | 'status' | 'todo' = 'none'
  let skippedStageHeader = false
  let skippedBlockerHeader = false

  for (const rawLine of lines) {
    const line = rawLine.trimEnd()
    const trimmed = line.trim()

    // Top-level H2 section detection (resilient to emoji & punctuation tweaks)
    if (/^##\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^##\s+/, '')
      currentTrack = null
      trackSubSection = 'none'
      if (/本周聚焦|P0/i.test(heading)) {
        section = 'p0'
      } else if (/项目主线|主线规划|业务主线/.test(heading)) {
        section = 'tracks'
      } else if (/阶段进度|进度总览/.test(heading)) {
        section = 'stages'
        skippedStageHeader = false
      } else if (/等待外部|阻塞项/.test(heading)) {
        section = 'blockers'
        skippedBlockerHeader = false
      } else if (/已完成归档|归档/.test(heading)) {
        section = 'archive'
      } else {
        section = 'none'
      }
      continue
    }

    if (section === 'p0') {
      const cbMatch = trimmed.match(/^-\s+\[([ xX])\]\s+(.+)$/)
      if (cbMatch) {
        const checked = cbMatch[1].toLowerCase() === 'x'
        const body = cbMatch[2].trim()
        const tagMatch = body.match(/^\*\*([^*]+)\*\*\s*[：:]\s*(.+)$/) || body.match(/^([^：:]{1,12})[：:]\s*(.+)$/)
        const tag = tagMatch ? cleanMarkdownInline(tagMatch[1]) : 'P0'
        const text = tagMatch ? cleanMarkdownInline(tagMatch[2]) : cleanMarkdownInline(body)
        p0Items.push({
          id: `obs-p0-${p0Items.length + 1}`,
          tag,
          text,
          checked
        })
      }
      continue
    }

    if (section === 'tracks') {
      const h3Match = trimmed.match(/^###\s+(?:(\d+)\.\s*)?(.+)$/)
      if (h3Match) {
        const idx = h3Match[1] ? Number(h3Match[1]) : tracks.length + 1
        const rawTitle = h3Match[2].trim()
        const pathMatch = rawTitle.match(/[（(]([^）)]+)[）)]/)
        const pathHint = pathMatch ? cleanMarkdownInline(pathMatch[1]) : ''
        const cleanName = cleanMarkdownInline(rawTitle.replace(/[（(][^）)]+[）)]/, ''))
        currentTrack = {
          id: `obs-track-${normalizeTrackMatchKey(cleanName) || idx}`,
          index: idx,
          name: cleanName,
          pathHint,
          summaryLines: [],
          todos: [],
          blockers: []
        }
        tracks.push(currentTrack)
        trackSubSection = 'none'
        continue
      }

      if (!currentTrack) continue

      if (/^-\s+\*\*当前.*状态/.test(trimmed) || /^-\s+\*\*现状/.test(trimmed)) {
        trackSubSection = 'status'
        continue
      }
      if (/^-\s+\*\*待办/.test(trimmed)) {
        trackSubSection = 'todo'
        continue
      }

      const todoMatch = trimmed.match(/^-\s+\[([ xX])\]\s+(.+)$/)
      if (todoMatch) {
        const checked = todoMatch[1].toLowerCase() === 'x'
        if (!checked) {
          currentTrack.todos.push(cleanMarkdownInline(todoMatch[2]))
        }
        continue
      }

      if (trackSubSection === 'status' && /^-\s+/.test(trimmed)) {
        const cleaned = cleanMarkdownInline(trimmed.replace(/^-\s+/, ''))
        if (cleaned) currentTrack.summaryLines.push(cleaned)
      }
      continue
    }

    if (section === 'stages') {
      const cells = parseMarkdownTableRow(trimmed)
      if (!cells) continue
      if (!skippedStageHeader) {
        skippedStageHeader = true
        if (/主线|项目/.test(cells[0])) continue
      }
      if (cells.length >= 4) {
        stageRows.push({
          trackName: cells[0],
          stage: cells[1],
          milestone: cells[2],
          statusText: cells[3]
        })
      }
      continue
    }

    if (section === 'blockers') {
      const cells = parseMarkdownTableRow(trimmed)
      if (!cells) continue
      if (!skippedBlockerHeader) {
        skippedBlockerHeader = true
        if (/事项|项目/.test(cells[0])) continue
      }
      if (cells.length >= 3) {
        blockers.push({
          title: cells[0],
          track: cells[1],
          detail: cells[2],
          date: cells[3] || ''
        })
      }
      continue
    }

    if (section === 'archive') {
      if (/^-\s+\[[xX]\]\s+/.test(trimmed)) {
        archivedCount += 1
      }
    }
  }

  // Merge stage table & blockers into matching tracks
  for (const row of stageRows) {
    const matched =
      tracks.find((t) => t.name === row.trackName) ??
      tracks.find((t) => isTrackKeyMatch(t.name, row.trackName))
    if (matched) {
      matched.stage = row.stage
      matched.statusText = row.statusText
    }
  }

  for (const b of blockers) {
    const matched =
      tracks.find((t) => t.name === b.track) ??
      tracks.find((t) => isTrackKeyMatch(t.name, b.track))
    if (matched) {
      matched.blockers.push(`${b.title}：${b.detail}`)
    }
  }

  return {
    ok: true,
    filePath,
    mtimeMs: null,
    error: null,
    p0Items,
    tracks,
    blockers,
    archivedCount
  }
}

export class ObsidianReadOnlyReader {
  private cachedPath = ''
  private cachedMtimeMs = -1
  private cachedSize = -1
  private cachedPlan: ParsedObsidianPlan | null = null

  async readPlan(filePath: string): Promise<ParsedObsidianPlan> {
    const trimmed = filePath.trim()
    if (!trimmed) {
      return {
        ok: false,
        filePath: '',
        mtimeMs: null,
        error: '未配置 Obsidian 总控计划路径',
        p0Items: [],
        tracks: [],
        blockers: [],
        archivedCount: 0
      }
    }

    try {
      const st = await stat(trimmed)
      if (!st.isFile()) {
        return {
          ok: false,
          filePath: trimmed,
          mtimeMs: null,
          error: '配置路径不是有效文件',
          p0Items: [],
          tracks: [],
          blockers: [],
          archivedCount: 0
        }
      }

      if (
        this.cachedPlan &&
        this.cachedPath === trimmed &&
        this.cachedMtimeMs === st.mtimeMs &&
        this.cachedSize === st.size
      ) {
        return this.cachedPlan
      }

      // Strictly read-only: only fs.promises.readFile, never writes or mutates files.
      const content = await readFile(trimmed, 'utf8')
      const parsed = parseObsidianMasterPlanMarkdown(content, trimmed)
      parsed.mtimeMs = st.mtimeMs

      this.cachedPath = trimmed
      this.cachedMtimeMs = st.mtimeMs
      this.cachedSize = st.size
      this.cachedPlan = parsed
      return parsed
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      const msg =
        code === 'ENOENT'
          ? 'Obsidian 总控计划文件不存在'
          : code === 'EACCES'
            ? '无权只读访问 Obsidian 总控计划文件'
            : error instanceof Error
              ? error.message
              : String(error)
      return {
        ok: false,
        filePath: trimmed,
        mtimeMs: null,
        error: msg,
        p0Items: [],
        tracks: [],
        blockers: [],
        archivedCount: 0
      }
    }
  }
}
