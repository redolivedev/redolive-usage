import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCost, SessionContextUsage, SessionRateLimit } from 'claude-code'

import type { CompactWindow, Credits, Folder, Limit, Snapshot } from '../types'

const snapshot = atom({ plugin: 'redolive-usage', key: 'snapshot' } as const, null as Snapshot | null)
const credits = atom({ plugin: 'redolive-usage', key: 'credits' } as const, null as Credits | null)
const folder = atom({ plugin: 'redolive-usage', key: 'folder' } as const, null as Folder | null)
const compactWindow = atom({ plugin: 'redolive-usage', key: 'compactWindow' } as const, null as CompactWindow | null)

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5h',
  seven_day: 'Week',
  spend_limit: 'Spend',
}
const LIMIT_ORDER = ['five_hour', 'seven_day', 'spend_limit']

/** How long each plan window lasts, so its start (and so the pace) follows from its reset time. */
const WINDOW_MS: Record<string, number> = {
  five_hour: 5 * 60 * 60 * 1000,
  seven_day: 7 * 24 * 60 * 60 * 1000,
}
/** Too early in a window to forecast from its average pace. */
const MIN_ELAPSED_MS = 15 * 60 * 1000
/** Below three quarters used there is still room to slow down, and the forecast often lands after the working day. */
const WARN_FROM_PERCENT = 75
/** The forecast must run out this long before the reset, so it doesn't flicker between warning and not. */
const WARN_MARGIN_MS = 30 * 60 * 1000

/** Context fill at which the band turns yellow, and red with the button asking to save notes and start fresh. */
const NOTES_AT = 70
const FRESH_AT = 85

const MINUTE = 60 * 1000
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/**
 * How full the context is, as the app shows it: against the compaction window,
 * not the model's whole window. Claude Code's own `percent` is over the model's
 * window (323K of 1M reads 32% where the app reads 81% of 400K), which kept the
 * notes button from ever showing before a compaction.
 */
function contextPercent(c: SessionContextUsage | undefined, w: CompactWindow | null): number | null {
  if (c === undefined) return null
  if (w !== null && w.tokens > 0 && w.modelWindow === c.window && typeof c.tokens === 'number') {
    return Math.round((c.tokens / w.tokens) * 100)
  }
  return c.percent ?? null
}

function toSnapshot(
  m: { rateLimits: readonly SessionRateLimit[]; cost?: SessionCost; context?: SessionContextUsage },
  w: CompactWindow | null,
): Snapshot {
  return {
    usd: m.cost?.usd ?? null,
    hasUnknownPrice: m.cost?.hasUnknownPrice === true,
    limits: m.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
    contextPercent: contextPercent(m.context, w),
  }
}

/**
 * Reads the compaction window from a `summary` breakdown, which Claude Code
 * works out locally. Read on every measure, never kept for good: at session
 * start it can still say the model's 1M, and only moments later the account's
 * 400K (its `autocompactSource` going from `model-default` to `experiment`).
 */
async function readCompactWindow($: EngineInterface): Promise<CompactWindow | null> {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const raw = usage.context.breakdown?.rawMaxTokens
  if (typeof raw !== 'number' || raw <= 0) return null
  const w = { modelWindow: usage.context.window, tokens: raw }
  await update($, compactWindow, () => w)
  return w
}

/** The window now, or the last one read where Claude Code gives none this time. */
async function windowFor($: EngineInterface, c: SessionContextUsage | undefined): Promise<CompactWindow | null> {
  const known = await read($, compactWindow)
  if (c === undefined) return known
  try {
    return (await readCompactWindow($)) ?? known
  } catch {
    return known
  }
}

/** A plan window (5-hour or weekly) is used up: anything more this window goes on usage credits, if they're on. */
function isOverPlan(limits: readonly Pick<Limit, 'kind' | 'percentUsed'>[]): boolean {
  return limits.some(l => l.kind in WINDOW_MS && l.percentUsed >= 100)
}

/** `$1,234.56` */
function dollars(usd: number): string {
  const fixed = usd.toFixed(2)
  const whole = fixed.slice(0, -3)
  const cents = fixed.slice(-2)
  let grouped = ''
  for (let i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 === 0) grouped += ','
    grouped += whole[i]
  }
  return `$${grouped}.${cents}`
}

/** `3:40pm`, `9am` (local time) */
function clockTime(ms: number): string {
  const d = new Date(ms)
  const hours = d.getHours()
  const minutes = d.getMinutes()
  const h = hours % 12 || 12
  const ap = hours < 12 ? 'am' : 'pm'
  return minutes === 0 ? `${h}${ap}` : `${h}:${String(minutes).padStart(2, '0')}${ap}`
}

/** `48m`, `2h 5m` */
function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE))
  if (minutes < 60) return `${minutes}m`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

function resetText(kind: string, resetMs: number, now: number): string {
  const left = resetMs - now
  if (left <= 0) return 'resetting now'
  if (left < 60 * MINUTE) return `resets in ${duration(left)}`
  const sameDay = new Date(resetMs).toDateString() === new Date(now).toDateString()
  if (kind === 'five_hour' || sameDay) return `resets ${clockTime(resetMs)}`
  return `resets ${DAYS[new Date(resetMs).getDay()]} ${clockTime(resetMs)}`
}

/**
 * When the limit runs out, if it will before it resets; otherwise null.
 * Forecasts from the window's average pace so far: the window started one
 * window-length before it resets, and usage so far over time so far is the rate.
 */
function runsOutAt(limit: Limit, now: number): number | null {
  const length = WINDOW_MS[limit.kind]
  const resetMs = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)
  if (length === undefined || Number.isNaN(resetMs)) return null
  const elapsed = now - (resetMs - length)
  if (elapsed < MIN_ELAPSED_MS || limit.percentUsed < WARN_FROM_PERCENT) return null
  const atMs = now + ((100 - limit.percentUsed) / limit.percentUsed) * elapsed
  // Only a clear shortfall: a forecast near the reset flips with every reading.
  return atMs < resetMs - WARN_MARGIN_MS ? atMs : null
}

type Segment = { text: string; color?: 'warning' | 'error'; dim?: boolean }

function limitSegment(l: Limit, now: number): Segment {
  const label = `${LIMIT_LABELS[l.kind] ?? l.kind} ${l.percentUsed}%`
  if (!(l.kind in WINDOW_MS)) {
    return { text: label, color: l.percentUsed >= 100 ? 'error' : l.percentUsed >= 90 ? 'warning' : undefined }
  }
  const resetMs = l.resetsAt === undefined ? NaN : Date.parse(l.resetsAt)
  const reset = Number.isNaN(resetMs) ? '' : ` · ${resetText(l.kind, resetMs, now)}`
  if (l.percentUsed >= 100) return { text: `${label}${reset}`, color: 'error' }
  const atMs = runsOutAt(l, now)
  if (atMs !== null) {
    return { text: `${label} · ~${clockTime(atMs)}, ${duration(resetMs - atMs)} before reset`, color: 'warning' }
  }
  return { text: `${label}${reset}` }
}

// ---- Credit ledger --------------------------------------------------------
// One small JSON file per session under ~/.claude/burn-ledger/, written only by
// that session, so sessions open side by side never overwrite each other. The
// session's estimated cost is recorded as it grows; the part that arrived while
// a 5-hour or weekly limit was used up is credit spend, kept per calendar month
// (local time). Usage credits are billed at API rates, the same rates the
// estimate uses, so that part is close to what credits cost.

type LedgerFile = {
  lastUsd: number
  byMonth: Record<string, number>
  creditUsd?: number
  creditByMonth?: Record<string, number>
}

function monthOf(ms: number): { key: string; startMs: number } {
  const d = new Date(ms)
  return {
    key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    startMs: new Date(d.getFullYear(), d.getMonth(), 1).getTime(),
  }
}

/** Windows paths use backslashes; everything here builds and compares paths with `/`. */
function slashes(path: string): string {
  return path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')
}

/** The home folder: HOME on macOS and Linux, USERPROFILE on Windows where HOME is often unset. */
async function homeDir($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  return home ? slashes(home) : null
}

async function ledgerDir($: EngineInterface): Promise<string | null> {
  const home = await homeDir($)
  return home ? `${home}/.claude/burn-ledger` : null
}

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_')
}

async function ownLedgerPath($: EngineInterface): Promise<string | null> {
  const dir = await ledgerDir($)
  return dir === null ? null : `${dir}/${safeName(await $.session.id())}.json`
}

async function readLedger($: EngineInterface, path: string): Promise<LedgerFile | null> {
  try {
    if (!(await $.fs.exists(path))) return null
    const v = JSON.parse(await $.fs.read(path)) as Partial<LedgerFile>
    if (typeof v.lastUsd !== 'number' || typeof v.byMonth !== 'object' || v.byMonth === null) return null
    return {
      lastUsd: v.lastUsd,
      byMonth: v.byMonth,
      creditUsd: typeof v.creditUsd === 'number' ? v.creditUsd : 0,
      creditByMonth: typeof v.creditByMonth === 'object' && v.creditByMonth !== null ? v.creditByMonth : {},
    }
  } catch {
    return null
  }
}

/** Adds this session's new spend since its last write to the month, and to credits when over a plan limit. */
async function recordCost($: EngineInterface, usd: number, isOnCredits: boolean, now: number): Promise<void> {
  const path = await ownLedgerPath($)
  if (path === null) return
  const file = (await readLedger($, path)) ?? { lastUsd: 0, byMonth: {}, creditUsd: 0, creditByMonth: {} }
  // The engine's cost only grows; if it went down the session's count restarted, so all of it is new.
  const delta = usd >= file.lastUsd ? usd - file.lastUsd : usd
  if (delta <= 0) return
  const { key } = monthOf(now)
  file.byMonth[key] = (file.byMonth[key] ?? 0) + delta
  if (isOnCredits) {
    file.creditUsd = (file.creditUsd ?? 0) + delta
    file.creditByMonth = { ...file.creditByMonth, [key]: (file.creditByMonth?.[key] ?? 0) + delta }
  }
  file.lastUsd = usd
  await $.fs.write(path, JSON.stringify(file))
}

/** Sums this month's credit spend across every session's file, and reads this session's. */
async function creditTotals($: EngineInterface, now: number): Promise<Credits | null> {
  const dir = await ledgerDir($)
  if (dir === null) return null
  const { key, startMs } = monthOf(now)
  const own = `${safeName(await $.session.id())}.json`
  let monthUsd = 0
  let sessionUsd = 0
  try {
    if (!(await $.fs.exists(dir))) return { month: key, monthUsd: 0, sessionUsd: 0 }
    for (const entry of await $.fs.list(dir)) {
      // A file untouched since the month began can hold nothing for it.
      if (entry.kind !== 'file' || !entry.name.endsWith('.json') || entry.mtimeMs < startMs) continue
      const file = await readLedger($, `${dir}/${entry.name}`)
      monthUsd += file?.creditByMonth?.[key] ?? 0
      if (entry.name === own) sessionUsd = file?.creditUsd ?? 0
    }
  } catch {
    return null
  }
  return { month: key, monthUsd, sessionUsd }
}

async function refreshCredits($: EngineInterface): Promise<void> {
  const total = await creditTotals($, await $.clock.now())
  if (total !== null) await update($, credits, () => total)
}

// ---- Notes ----------------------------------------------------------------

/** A scratch or home folder has no project to keep notes for. */
async function readFolder($: EngineInterface): Promise<Folder> {
  const cwd = slashes(await $.session.cwd())
  const home = await homeDir($)
  const canKeepNotes =
    !/^([A-Za-z]:)?\/?$/.test(cwd) && // a filesystem or drive root
    cwd.toLowerCase() !== home?.toLowerCase() &&
    !cwd.includes('/scratch-workspaces/') &&
    !/^(\/private)?\/(tmp|var)\//.test(`${cwd}/`) &&
    !/\/AppData\/Local\/Temp\/|^[A-Za-z]:\/(Windows\/)?Temp\//i.test(`${cwd}/`)
  const hasNotes = canKeepNotes && (await $.fs.exists(`${cwd}/NOTES.md`))
  return { canKeepNotes, hasNotes }
}

async function refreshFolder($: EngineInterface): Promise<void> {
  const f = await readFolder($)
  await update($, folder, () => f)
}

/**
 * Two parts, so a long run never trims its decisions: the state is rewritten
 * and kept short, the decisions are only ever added to.
 */
const NOTES_BODY =
  "two sections. \"Where it stands\" at the top: today's date, what's done and what's next. Rewrite it each time and keep it under half a page. " +
  '"Decisions" below it: add each new decision as a dated line with the reason. Never delete or reword an earlier one; if a decision is reversed, add a new dated line that says so.'

function notesPrompt(hasNotes: boolean, isFresh: boolean): { label: string; text: string } {
  const ask = hasNotes ? `Update NOTES.md, keeping ${NOTES_BODY}` : `Start notes here: write a NOTES.md with ${NOTES_BODY}`
  if (isFresh) {
    return {
      label: 'Save notes and start fresh',
      // The tool clears the session once the turn ends, so the reply comes first. Where it
      // isn't there (a terminal session), the reply alone tells the person to start fresh.
      text: `${ask} Then tell me it's safe to start a fresh session. After that, as the very last thing you do, clear this session by calling the clear_session tool with session_id "self", if you have it.`,
    }
  }
  return { label: hasNotes ? 'Save to NOTES.md' : 'Start NOTES.md', text: ask }
}

// ---- Hooks ----------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      const usage = await $.session.usage()
      const w = await windowFor($, usage.context)
      await update($, snapshot, () => toSnapshot(usage, w))
    } catch {
      // No usage yet (fresh session): the band draws its placeholder until session.measure.
    }
    try {
      await refreshCredits($)
    } catch {
      // The credit figures are extra: the band draws without them.
    }
    try {
      await refreshFolder($)
    } catch {
      // Without a folder reading the band offers no notes button.
    }
    return result
  })

  on('session.measure', async ($, e, next) => {
    const w = await windowFor($, e.context)
    await update($, snapshot, () => toSnapshot(e, w))
    if (e.cost !== undefined && e.changed.includes('cost')) {
      try {
        await recordCost($, e.cost.usd, isOverPlan(e.rateLimits), await $.clock.now())
        await refreshCredits($)
      } catch {
        // The credit figures are extra: the band draws without them.
      }
    }
    if (e.changed.includes('context')) {
      try {
        // NOTES.md may have been written since the last look.
        await refreshFolder($)
      } catch {
        // Keep the last reading.
      }
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const s = await read($, snapshot)
    const c = await read($, credits)
    const f = await read($, folder)
    const { Box, Button, Text } = $.ui.resolve(e)

    if (s === null) {
      return (
        <Box flexDirection="row" flexWrap="wrap">
          <Text dimColor>Usage shows after the first response</Text>
        </Box>
      )
    }

    const now = await $.clock.now()
    const segments: Segment[] = []
    const limits = [...s.limits].sort((a, b) => rank(a.kind) - rank(b.kind))
    for (const l of limits) segments.push(limitSegment(l, now))
    const first = segments[0]
    if (first !== undefined) segments[0] = { ...first, text: `RO Usage: ${first.text}` }

    const isOnCredits = isOverPlan(s.limits)
    if (isOnCredits) {
      if (c !== null && c.sessionUsd > 0) {
        segments.push({
          text: `On credits · ~${dollars(c.sessionUsd)} this session · ~${dollars(c.monthUsd)} this month`,
          color: 'error',
        })
      } else {
        segments.push({ text: "Limit reached · more use goes on credits, if they're on", color: 'error' })
      }
    } else if (c !== null && c.monthUsd >= 0.01) {
      segments.push({ text: `Credits this month ~${dollars(c.monthUsd)}`, dim: true })
    }

    // No plan windows: an API key or a cloud provider, where the estimate is the spend.
    if (limits.length === 0 && s.usd !== null) {
      segments.push({ text: `This session ~${dollars(s.usd)}${s.hasUnknownPrice ? '*' : ''}` })
    }

    // A snapshot saved by 0.5.0 before a reload has no context reading.
    const ctx = typeof s.contextPercent === 'number' ? s.contextPercent : null
    if (ctx !== null) {
      segments.push({ text: `Context ${ctx}%`, color: ctx >= FRESH_AT ? 'error' : ctx >= NOTES_AT ? 'warning' : undefined })
    }
    // Always offered in a project folder, so notes can be saved before closing a session, not only as context fills.
    const notes = f?.canKeepNotes ? notesPrompt(f.hasNotes, ctx !== null && ctx >= FRESH_AT) : null

    return (
      <Box flexDirection="row" flexWrap="wrap">
        {segments.map((seg, i) => (
          <Text key={`s${i}`} color={seg.color} dimColor={seg.dim}>
            {i > 0 ? '   ' : ''}
            {seg.text}
          </Text>
        ))}
        {notes === null ? null : (
          <Text key="gap">{'  '}</Text>
        )}
        {notes === null ? null : (
          <Button
            key="notes"
            label={notes.label}
            onPress={async () => {
              const r = await $.prompt.fill({ text: notes.text })
              if (!r.isFilled) $.ui.toast("Couldn't put the notes request in the message box")
            }}
          />
        )}
      </Box>
    )
  })
}

function rank(kind: string): number {
  const i = LIMIT_ORDER.indexOf(kind)
  return i === -1 ? LIMIT_ORDER.length : i
}
