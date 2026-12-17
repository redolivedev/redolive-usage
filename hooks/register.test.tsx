import { expect, test } from 'claude-code/testing'

const HOME = '/home/test'
const DIR = `${HOME}/.claude/burn-ledger`
const PROJECT = `${HOME}/projects/app`
const SCRATCH = `${HOME}/Library/Application Support/Claude/scratch-workspaces/abc/scratch-1`
const DEC_3 = new Date(2026, 11, 3, 12).getTime()
const NOV_20 = new Date(2026, 10, 20, 12).getTime()
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const BAND = {
  plugin: 'redolive-usage',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 200,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

type File = { text: string; mtimeMs: number }

/** Tests run on a Mac, where the engine reads `C:/...` as relative to the mod folder: drop that prefix. */
const disk = (path: string) => path.replace(/^.*\/(?=[A-Za-z]:\/)/, '')

/** An in-memory disk, clock and session beneath the mod. */
function engine(
  on: any,
  files: Map<string, File>,
  now: { ms: number },
  cwd = PROJECT,
  env: Record<string, string | undefined> = { HOME },
  usage?: () => unknown,
) {
  const filled: string[] = []
  on('env.get', (_: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('clock.now', () => ({ value: now.ms }))
  on('session.id', () => ({ value: 'this-session' }))
  on('session.cwd', () => ({ value: cwd }))
  on('session.usage', () => {
    if (usage === undefined) throw new Error('no usage yet')
    return { value: usage() }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.measure', (_: unknown, e: { changed: string[] }) => ({ changed: e.changed }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({
    value: files.has(disk(e.path)) || [...files.keys()].some(p => p.startsWith(`${disk(e.path)}/`)),
  }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: files.get(disk(e.path))!.text }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files.set(disk(e.path), { text: e.text, mtimeMs: now.ms })
    return { value: undefined }
  })
  on('fs.list', (_: unknown, e: { path: string }) => {
    const dir = disk(e.path)
    return {
      value: [...files.entries()]
        .filter(([p]) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
        .map(([p, f]) => ({ name: p.slice(dir.length + 1), kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false })),
    }
  })
  return { filled }
}

type Limit = { kind: string; percentUsed: number; resetsAt?: string }

function measure(usd: number, rateLimits: Limit[] = [], contextPercent?: number) {
  return {
    context: { window: 200_000, percent: contextPercent },
    rateLimits,
    cost: { usd },
    changed: ['cost', 'context', 'rateLimits'],
  } as any
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

async function bandTexts($: any, surface: 'terminal' | 'desktop') {
  const ui = await $.ui.mount({ ...BAND, surface })
  const texts = (await ui.findAll({ type: 'Text' })).map((t: { text: string }) => t.text.trim()).filter(Boolean)
  const button = await ui.find({ type: 'Button' })
  return { ui, texts, button }
}

test('the band waits for the first response', async ($, on) => {
  engine(on, new Map(), { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  const { ui, texts } = await bandTexts($, 'desktop')
  expect(texts).toEqual(['Usage shows after the first response'])
  await ui.unmount()
})

test('limits show reset times and a pace forecast, and no token totals', async ($, on) => {
  const now = { ms: DEC_3 }
  engine(on, new Map(), now)
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })

  // 5h: 90% used two hours into the window, which resets at 3pm: at that pace it runs out ~12:13pm.
  // Week: 31% three days in, four days left: lasts till reset, so only the reset time shows.
  await $.session.measure(
    measure(
      3,
      [
        { kind: 'seven_day', percentUsed: 31, resetsAt: iso(DEC_3 + 4 * 24 * HOUR) },
        { kind: 'five_hour', percentUsed: 90, resetsAt: iso(DEC_3 + 3 * HOUR) },
      ],
      34,
    ),
  )

  for (const surface of ['terminal', 'desktop'] as const) {
    const { ui, texts, button } = await bandTexts($, surface)
    expect(texts[0]).toBe('RO Usage: 5h 90% · ~12:13pm, 2h 47m before reset')
    expect(texts[1]).toMatch(/^Week 31% · resets \w{3} 12pm$/)
    expect(texts[2]).toBe('Context 34%')
    expect(texts.join(' ')).not.toMatch(/Tokens|This session|On credits/)
    expect(button?.props.label).toBe('Start NOTES.md')
    await ui.unmount()
  }
})

test('an early or near-reset forecast does not warn', async ($, on) => {
  // Seen live: 21% an hour into the window "ran out" ~10m before reset, and flickered yellow.
  const reset = DEC_3 + 4 * HOUR
  engine(on, new Map(), { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  await $.session.measure(measure(1, [{ kind: 'five_hour', percentUsed: 21, resetsAt: iso(reset) }], 10))
  let band = await bandTexts($, 'desktop')
  expect(band.texts[0]).toBe('RO Usage: 5h 21% · resets 4pm')
  await band.ui.unmount()

  // 70% an hour in runs out hours before the 4pm reset, but under 75% used it stays quiet.
  await $.session.measure(measure(1, [{ kind: 'five_hour', percentUsed: 70, resetsAt: iso(reset) }], 10))
  band = await bandTexts($, 'desktop')
  expect(band.texts[0]).toBe('RO Usage: 5h 70% · resets 4pm')
  await band.ui.unmount()

  // 63% three hours in runs out ~14m before the 2pm reset: within the 30m margin, so no warning.
  await $.session.measure(measure(1, [{ kind: 'five_hour', percentUsed: 63, resetsAt: iso(DEC_3 + 2 * HOUR) }], 10))
  band = await bandTexts($, 'desktop')
  expect(band.texts[0]).toBe('RO Usage: 5h 63% · resets 2pm')
  await band.ui.unmount()
})

test('a window under an hour from reset counts down', async ($, on) => {
  engine(on, new Map(), { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  await $.session.measure(measure(1, [{ kind: 'five_hour', percentUsed: 40, resetsAt: iso(DEC_3 + 48 * MINUTE) }], 10))
  const { ui, texts } = await bandTexts($, 'desktop')
  expect(texts[0]).toBe('RO Usage: 5h 40% · resets in 48m')
  await ui.unmount()
})

test('spend counts as credits only while a plan limit is used up', async ($, on) => {
  const now = { ms: DEC_3 }
  const files = new Map<string, File>([
    [
      `${DIR}/other.json`,
      { text: JSON.stringify({ lastUsd: 140, byMonth: { '2026-12': 140 }, creditUsd: 10, creditByMonth: { '2026-12': 10 } }), mtimeMs: DEC_3 },
    ],
    [`${DIR}/old.json`, { text: JSON.stringify({ lastUsd: 9, byMonth: { '2026-11': 9 }, creditUsd: 9, creditByMonth: { '2026-11': 9 } }), mtimeMs: NOV_20 }],
    // A ledger file from before 0.6.0, with no credit fields.
    [`${DIR}/legacy.json`, { text: JSON.stringify({ lastUsd: 50, byMonth: { '2026-12': 50 } }), mtimeMs: DEC_3 }],
  ])
  engine(on, files, now)
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })

  const reset = iso(DEC_3 + 2 * HOUR)
  await $.session.measure(measure(2, [{ kind: 'five_hour', percentUsed: 60, resetsAt: reset }], 20))
  let { ui, texts } = await bandTexts($, 'desktop')
  expect(texts).toContain('Credits this month ~$10.00')
  await ui.unmount()

  // The limit runs out: what this session spends from here is on credits.
  await $.session.measure(measure(2, [{ kind: 'five_hour', percentUsed: 100, resetsAt: reset }], 20))
  ;({ ui, texts } = await bandTexts($, 'desktop'))
  expect(texts[0]).toBe('RO Usage: 5h 100% · resets 2pm')
  expect(texts[1]).toBe("Limit reached · more use goes on credits, if they're on")
  await ui.unmount()

  await $.session.measure(measure(3.5, [{ kind: 'five_hour', percentUsed: 100, resetsAt: reset }], 20))
  expect(JSON.parse(files.get(`${DIR}/this-session.json`)!.text)).toEqual({
    lastUsd: 3.5,
    byMonth: { '2026-12': 3.5 },
    creditUsd: 1.5,
    creditByMonth: { '2026-12': 1.5 },
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    ;({ ui, texts } = await bandTexts($, surface))
    expect(texts[1]).toBe('On credits · ~$1.50 this session · ~$11.50 this month')
    await ui.unmount()
  }
})

test('without plan limits the session estimate is the spend', async ($, on) => {
  engine(on, new Map(), { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  await $.session.measure(measure(1234.5, [], 12))
  const { ui, texts } = await bandTexts($, 'desktop')
  expect(texts).toEqual(['This session ~$1,234.50', 'Context 12%'])
  await ui.unmount()
})

test('the notes button is always there in a project, and asks to start fresh as context fills', async ($, on) => {
  const files = new Map<string, File>([[`${PROJECT}/NOTES.md`, { text: '# Notes', mtimeMs: DEC_3 }]])
  const { filled } = engine(on, files, { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })

  // Low context: still offered, so notes can be saved before closing the session.
  await $.session.measure(measure(1, [], 12))
  let { ui, button } = await bandTexts($, 'desktop')
  expect(button?.props.label).toBe('Save to NOTES.md')
  await ui.unmount()

  await $.session.measure(measure(2, [], 72))
  for (const surface of ['terminal', 'desktop'] as const) {
    ;({ ui, button } = await bandTexts($, surface))
    expect(button?.props.label).toBe('Save to NOTES.md')
    await ui.press({ key: 'notes' })
    await ui.unmount()
  }
  expect(filled[0]).toMatch(/^Update NOTES\.md, keeping two sections\. "Where it stands" at the top/)
  // Decisions are only ever added to, so a long run never trims them.
  expect(filled[0]).toContain('Never delete or reword an earlier one')

  await $.session.measure(measure(3, [], 88))
  ;({ ui, button } = await bandTexts($, 'desktop'))
  expect(button?.props.label).toBe('Save notes and start fresh')
  await ui.press({ key: 'notes' })
  await ui.unmount()
  expect(filled[2]).toContain("Then tell me it's safe to start a fresh session.")
  // Last, so the reply is written before the clear lands.
  expect(filled[2]).toMatch(/clear this session by calling the clear_session tool with session_id "self", if you have it\.$/)
  // Only the start-fresh button clears; the plain save button never does.
  expect(filled[0]).not.toContain('clear_session')
})

test('context reads against the compaction window, as the app shows it', async ($, on) => {
  // Opus 5.5: a 1M model window, compacting at 400K. 323,700 tokens is 81% in the app,
  // though Claude Code's own percent over the whole window says 32%.
  const context = { window: 1_000_000, tokens: 323_700, percent: 32 }
  const files = new Map([[`${PROJECT}/NOTES.md`, { text: '# Notes', mtimeMs: DEC_3 }]])
  engine(on, files, { ms: DEC_3 }, PROJECT, { HOME }, () => ({
    startedAt: DEC_3,
    rateLimits: [],
    context: { ...context, breakdown: { rawMaxTokens: 400_000, maxTokens: 400_000, totalTokens: 323_700, percentage: 81 } },
  }))
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  await $.session.measure({ context, rateLimits: [], cost: { usd: 1 }, changed: ['cost', 'context'] } as any)

  for (const surface of ['terminal', 'desktop'] as const) {
    const { ui, texts, button } = await bandTexts($, surface)
    expect(texts).toContain('Context 81%')
    expect(button?.props.label).toBe('Save to NOTES.md')
    await ui.unmount()
  }
})

test('a compaction window missing at session start is asked for again', async ($, on) => {
  // At session start Claude Code may not have the breakdown yet: the band must not keep that empty reading.
  const context = { window: 1_000_000, tokens: 46_800, percent: 5 }
  let isReady = false
  engine(on, new Map(), { ms: DEC_3 }, PROJECT, { HOME }, () => {
    const breakdown = isReady ? { rawMaxTokens: 400_000, maxTokens: 400_000, totalTokens: 46_800, percentage: 12 } : undefined
    return { startedAt: DEC_3, rateLimits: [], context: { ...context, breakdown } }
  })
  await $.session.start({ cwd: PROJECT, surface: 'terminal', isInteractive: true })
  isReady = true
  await $.session.measure({ context, rateLimits: [], cost: { usd: 1 }, changed: ['cost', 'context'] } as any)

  const { ui, texts } = await bandTexts($, 'terminal')
  expect(texts).toContain('Context 12%')
  await ui.unmount()
})

test('a compaction window that changes after session start is followed', async ($, on) => {
  // Seen live: at session start the breakdown says the model's 1M; moments later the account's 400K.
  const context = { window: 1_000_000, tokens: 46_800, percent: 5 }
  let raw = 1_000_000
  engine(on, new Map(), { ms: DEC_3 }, PROJECT, { HOME }, () => ({
    startedAt: DEC_3,
    rateLimits: [],
    context: { ...context, breakdown: { rawMaxTokens: raw, maxTokens: raw, totalTokens: 46_800, percentage: 0 } },
  }))
  await $.session.start({ cwd: PROJECT, surface: 'terminal', isInteractive: true })
  raw = 400_000
  await $.session.measure({ context, rateLimits: [], cost: { usd: 1 }, changed: ['cost', 'context'] } as any)

  const { ui, texts } = await bandTexts($, 'terminal')
  expect(texts).toContain('Context 12%')
  await ui.unmount()
})

test('a folder without notes is offered a new NOTES.md', async ($, on) => {
  const { filled } = engine(on, new Map(), { ms: DEC_3 })
  await $.session.start({ cwd: PROJECT, surface: 'desktop', isInteractive: true })
  await $.session.measure(measure(1, [], 75))
  const { ui, button } = await bandTexts($, 'desktop')
  expect(button?.props.label).toBe('Start NOTES.md')
  await ui.press({ key: 'notes' })
  await ui.unmount()
  expect(filled[0]).toMatch(/^Start notes here: write a NOTES\.md with two sections\./)
})

for (const [name, cwd] of [['scratch', SCRATCH], ['home', HOME]] as const) {
  test(`a ${name} folder gets no notes button`, async ($, on) => {
    engine(on, new Map(), { ms: DEC_3 }, cwd)
    await $.session.start({ cwd, surface: 'desktop', isInteractive: true })
    await $.session.measure(measure(1, [], 90))
    const { ui, texts, button } = await bandTexts($, 'desktop')
    expect(texts).toContain('Context 90%')
    expect(button).toBeUndefined()
    await ui.unmount()
  })
}

// Windows: no HOME, backslash paths. The engine's file calls take forward slashes there too.
const WIN_ENV = { USERPROFILE: 'C:\\Users\\test' }
const WIN_HOME = 'C:/Users/test'

test('on Windows the credit ledger lives under USERPROFILE', async ($, on) => {
  const files = new Map<string, File>()
  engine(on, files, { ms: DEC_3 }, 'C:\\Users\\test\\projects\\app', WIN_ENV)
  await $.session.start({ cwd: 'C:\\Users\\test\\projects\\app', surface: 'desktop', isInteractive: true })
  const reset = iso(DEC_3 + 2 * HOUR)
  await $.session.measure(measure(1, [{ kind: 'five_hour', percentUsed: 60, resetsAt: reset }], 20))
  await $.session.measure(measure(3, [{ kind: 'five_hour', percentUsed: 100, resetsAt: reset }], 20))
  expect(JSON.parse(files.get(`${WIN_HOME}/.claude/burn-ledger/this-session.json`)!.text).creditUsd).toBe(2)
  const { ui, texts } = await bandTexts($, 'desktop')
  expect(texts[1]).toBe('On credits · ~$2.00 this session · ~$2.00 this month')
  await ui.unmount()
})

test('on Windows a project folder with notes gets the button', async ($, on) => {
  const files = new Map<string, File>([[`${WIN_HOME}/projects/app/NOTES.md`, { text: '# Notes', mtimeMs: DEC_3 }]])
  engine(on, files, { ms: DEC_3 }, 'C:\\Users\\test\\projects\\app', WIN_ENV)
  await $.session.start({ cwd: 'C:\\Users\\test\\projects\\app', surface: 'desktop', isInteractive: true })
  await $.session.measure(measure(1, [], 75))
  const { ui, button } = await bandTexts($, 'desktop')
  expect(button?.props.label).toBe('Save to NOTES.md')
  await ui.unmount()
})

for (const [name, cwd] of [
  ['home', 'C:\\Users\\test'],
  ['home with a different case and a trailing slash', 'c:\\users\\test\\'],
  ['temp', 'C:\\Users\\test\\AppData\\Local\\Temp\\job'],
  ['drive root', 'C:\\'],
] as const) {
  test(`on Windows a ${name} folder gets no notes button`, async ($, on) => {
    engine(on, new Map(), { ms: DEC_3 }, cwd, WIN_ENV)
    await $.session.start({ cwd, surface: 'desktop', isInteractive: true })
    await $.session.measure(measure(1, [], 90))
    const { ui, texts, button } = await bandTexts($, 'desktop')
    expect(texts).toContain('Context 90%')
    expect(button).toBeUndefined()
    await ui.unmount()
  })
}
