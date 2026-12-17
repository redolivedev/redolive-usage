export type Limit = {
  kind: string
  percentUsed: number
  /** When the window resets, as an ISO 8601 timestamp, where the engine has it. */
  resetsAt?: string
}

export type Snapshot = {
  usd: number | null
  hasUnknownPrice: boolean
  limits: Limit[]
  /** How full the context window is, 0 to 100; null before the first response. */
  contextPercent: number | null
}

/** Estimated credit spend: cost that arrived while a 5-hour or weekly limit was used up. */
export type Credits = {
  /** `YYYY-MM` */
  month: string
  /** This calendar month (local time), across every session on this computer. */
  monthUsd: number
  /** This session. */
  sessionUsd: number
}

/**
 * The window the app measures context against: the compaction window, which can
 * be smaller than the model's own (400K of Opus 5.5's 1M). The last reading,
 * kept for a measure where Claude Code gives none; until the first, the model's
 * own percent is used.
 */
export type CompactWindow = {
  /** The model's window this reading was taken under; a new model means a new reading. */
  modelWindow: number
  tokens: number
}

/** Whether the session sits in a real folder where a NOTES.md belongs. */
export type Folder = {
  canKeepNotes: boolean
  hasNotes: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'matt-token-burn-rate': { snapshot: Snapshot | null; credits: Credits | null; folder: Folder | null; compactWindow: CompactWindow | null }
  }
}
