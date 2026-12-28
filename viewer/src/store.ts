import {create} from 'zustand'
import {
  DEFAULT_LEADER_KEY, KEYBINDINGS_STORAGE_KEY, LEADER_STORAGE_KEY,
  parseLeaderKey, parseStoredKeybindings,
  type ShortcutSettings, type KeybindingOverrides, type LeaderKey,
} from './commands.ts'
import type {FindDirection} from './noteFind.ts'
import {parsePalette, type Palette, type Theme} from './palettes.ts'

/** Primary workspace mode in the Agent-First Command Center architecture. */
export type WorkspaceMode = 'command' | 'canvas' | 'agents' | 'projects' | 'workflows' | 'knowledge' | 'settings'
export type Sidebar = 'views' | 'workflows' | 'terminal' | 'settings'
export type SettingsTab = 'vault' | 'writing' | 'appearance' | 'shortcuts' | 'machines' | 'agent' | 'mcp' | 'skill' | 'agent-rules' | 'auxiliary'
type CanvasOption = 'graph' | 'labels' | 'grid' | 'minimap' | 'typewriter'

export interface NoteFindState {
  path: string
  direction: FindDirection
  seq: number
  step?: {delta: 1 | -1; seq: number}
}

export type NoteMotionKind =
  | 'scrollDown'
  | 'scrollUp'
  | 'halfPageDown'
  | 'halfPageUp'
  | 'scrollTop'
  | 'scrollBottom'
  | 'prevHeading'
  | 'nextHeading'
  | 'toggleSource'

export interface NoteMotionState {
  path: string
  kind: NoteMotionKind
  seq: number
}

interface ViewState extends Record<CanvasOption, boolean> {
  setCanvasOption: (key: CanvasOption, enabled: boolean) => void
  /** Active top-level workspace mode (defaults to 'command' — Agent-First Command Center). */
  mode: WorkspaceMode
  setMode: (mode: WorkspaceMode) => void
  /** Left navigation sidebar collapsed to icon rail. */
  navCollapsed: boolean
  setNavCollapsed: (collapsed: boolean) => void
  toggleNavCollapsed: () => void
  /** Right live operations rail in Command Center mode. */
  opsRailOpen: boolean
  setOpsRailOpen: (open: boolean) => void
  /** Collapsible explorer panel inside Canvas mode. */
  canvasExplorer: boolean
  setCanvasExplorer: (open: boolean) => void
  /** Collapsible right AI assistant drawer inside Canvas mode. */
  canvasDrawer: boolean
  setCanvasDrawer: (open: boolean) => void
  /** Active panel/sidebar slot mapped cleanly onto workspace modes. */
  sidebar: Sidebar | null
  setSidebar: (sidebar: Sidebar | null) => void
  toggleSidebar: (mode: Sidebar) => void
  closeDrawer: () => void
  sidebarWidth?: number
  setSidebarWidth: (width?: number) => void
  theme: Theme
  setTheme: (theme: Theme) => void
  palette: Palette
  setPalette: (palette: Palette) => void
  leaderKey: LeaderKey
  keybindings: KeybindingOverrides
  previousShortcuts?: ShortcutSettings
  applyShortcuts: (next: ShortcutSettings, undo?: boolean) => void
  noteFind: NoteFindState | null
  openNoteFind: (path: string, direction: FindDirection) => void
  stepNoteFind: (delta: 1 | -1) => void
  closeNoteFind: () => void
  noteMotion: NoteMotionState | null
  dispatchNoteMotion: (path: string, kind: NoteMotionKind) => void
}

const wideLayout = typeof matchMedia === 'function' ? matchMedia('(min-width:800px)') : {matches: true}
const {theme, palette} = typeof document !== 'undefined' ? document.documentElement.dataset : {}

function readBool(key: string, fallback: boolean) {
  try {
    const saved = localStorage.getItem(key)
    return saved == null ? fallback : saved === 'true'
  } catch { return fallback }
}

function saveBool(key: string, value: boolean) {
  try { localStorage.setItem(key, String(value)) } catch {}
}

function canvasOption(key: CanvasOption, fallback = true) {
  return readBool('wuwei.canvas.' + key, fallback)
}

function readLeaderKey(): LeaderKey {
  try { return parseLeaderKey(localStorage.getItem(LEADER_STORAGE_KEY)) } catch { return DEFAULT_LEADER_KEY }
}

function saveLeaderKey(leader: LeaderKey) {
  try { localStorage.setItem(LEADER_STORAGE_KEY, leader) } catch {}
}

function readKeybindings(): KeybindingOverrides {
  try { return parseStoredKeybindings(localStorage.getItem(KEYBINDINGS_STORAGE_KEY)) } catch { return {} }
}

function saveKeybindings(next: KeybindingOverrides) {
  try { localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(next)) } catch {}
}

function modeForSidebar(s: Sidebar | null, current: WorkspaceMode): WorkspaceMode {
  if (s === 'workflows') return 'workflows'
  if (s === 'terminal') return 'agents'
  if (s === 'settings') return 'settings'
  if (s === 'views') return 'canvas'
  return current
}

export const useView = create<ViewState>(set => ({
  graph: canvasOption('graph'),
  labels: canvasOption('labels'),
  grid: canvasOption('grid', false),
  minimap: canvasOption('minimap'),
  typewriter: canvasOption('typewriter', false),
  setCanvasOption: (key, enabled) => {
    saveBool('wuwei.canvas.' + key, enabled)
    set({[key]: enabled})
  },
  mode: 'command',
  setMode: mode => set(state => ({
    mode,
    sidebar: mode === 'settings' ? 'settings'
      : mode === 'workflows' ? 'workflows'
      : mode === 'agents' ? 'terminal'
      : mode === 'canvas' && state.canvasExplorer ? 'views' : null,
  })),
  navCollapsed: readBool('wuwei.nav.collapsed', false),
  setNavCollapsed: navCollapsed => {
    saveBool('wuwei.nav.collapsed', navCollapsed)
    set({navCollapsed})
  },
  toggleNavCollapsed: () => set(state => {
    const next = !state.navCollapsed
    saveBool('wuwei.nav.collapsed', next)
    return {navCollapsed: next}
  }),
  opsRailOpen: readBool('wuwei.ops.open', true),
  setOpsRailOpen: opsRailOpen => {
    saveBool('wuwei.ops.open', opsRailOpen)
    set({opsRailOpen})
  },
  canvasExplorer: readBool('wuwei.canvas.explorer', false),
  setCanvasExplorer: canvasExplorer => {
    saveBool('wuwei.canvas.explorer', canvasExplorer)
    set(state => ({canvasExplorer, sidebar: state.mode === 'canvas' && canvasExplorer ? 'views' : null}))
  },
  canvasDrawer: false,
  setCanvasDrawer: canvasDrawer => set({canvasDrawer}),
  sidebar: null,
  setSidebar: sidebar => set(state => ({
    sidebar,
    mode: modeForSidebar(sidebar, state.mode),
    canvasExplorer: sidebar === 'views' ? true : sidebar === null && state.mode === 'canvas' ? false : state.canvasExplorer,
  })),
  toggleSidebar: target => set(state => {
    if (target === 'views') {
      if (state.mode !== 'canvas') return {mode: 'canvas', canvasExplorer: true, sidebar: 'views'}
      const next = !state.canvasExplorer
      saveBool('wuwei.canvas.explorer', next)
      return {canvasExplorer: next, sidebar: next ? 'views' : null}
    }
    const nextMode = modeForSidebar(target, state.mode)
    if (state.sidebar === target) return {mode: 'command', sidebar: null}
    return {mode: nextMode, sidebar: target}
  }),
  closeDrawer: () => { if (!wideLayout.matches) set({sidebar: null, canvasExplorer: false, canvasDrawer: false}) },
  setSidebarWidth: sidebarWidth => set({sidebarWidth}),
  theme: theme === 'light' || theme === 'dark' ? theme : 'system',
  setTheme: theme => set({theme}),
  palette: parsePalette(palette),
  setPalette: palette => set({palette}),
  leaderKey: readLeaderKey(),
  keybindings: readKeybindings(),
  applyShortcuts: (next, undo) => set(({leaderKey, keybindings}) => {
    saveKeybindings(next.keybindings)
    saveLeaderKey(next.leaderKey)
    return {...next, previousShortcuts: undo ? undefined : {leaderKey, keybindings}}
  }),
  noteFind: null,
  openNoteFind: (path, direction) => set(state => ({
    noteFind: {path, direction, seq: (state.noteFind?.seq || 0) + 1},
  })),
  stepNoteFind: delta => set(state => (state.noteFind ? {
    noteFind: {
      ...state.noteFind,
      step: {delta, seq: (state.noteFind.step?.seq || 0) + 1},
    },
  } : state)),
  closeNoteFind: () => set({noteFind: null}),
  noteMotion: null,
  dispatchNoteMotion: (path, kind) => set(state => ({
    noteMotion: {path, kind, seq: (state.noteMotion?.seq || 0) + 1},
  })),
}))
