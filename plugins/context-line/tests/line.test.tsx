import { expect, test } from 'claude-code/testing'
import type { On, SessionContextBreakdown } from 'claude-code'

import { shownPath } from '../hooks/register'

const CWD = 'D:\\Git\\ConsoleProfiles'
const HOME = 'C:\\Users\\me'
const START = { cwd: CWD, surface: 'terminal', isInteractive: true } as const

const STATUS = (text: string | null) =>
  ({
    plugin: 'context-line',
    surface: 'terminal',
    component: 'StatusLine',
    props: { text, isManaged: false, isWorking: false, maxRows: 5, columns: 200 },
  }) as const

const BREAKDOWN: SessionContextBreakdown = {
  categories: [],
  totalTokens: 84_000,
  maxTokens: 200_000,
  rawMaxTokens: 200_000,
  autocompactSource: 'auto',
  percentage: 42,
  gridRows: [],
  model: 'opus',
  memoryFiles: [
    { path: `${HOME}\\.claude\\CLAUDE.md`, type: 'User', tokens: 800 },
    { path: `${CWD}\\CLAUDE.md`, type: 'Project', tokens: 1200 },
  ],
  mcpTools: [
    { name: 'mcp__docs__read', serverName: 'docs', tokens: 100, isLoaded: true },
    { name: 'mcp__docs__write', serverName: 'docs', tokens: 100, isLoaded: true },
    { name: 'mcp__slack__send', serverName: 'slack', tokens: 100, isLoaded: false },
  ],
  agents: [],
  isAutoCompactEnabled: true,
  apiUsage: null,
}

const world = (on: On, breakdown: SessionContextBreakdown = BREAKDOWN): void => {
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('env.get', (_$, e) => ({ value: e.name === 'USERPROFILE' ? HOME : undefined }))
  on('skill.prompt', (_$, e) => ({ text: e.text }))
  // statusLine コマンドの出力を描く、エンジン側の描画の代わり
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text ?? ''}</Text>
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, tokens: 84_000, percent: 42, breakdown },
      rateLimits: [],
    },
  }))
}

test('paths are shown from the working folder or the home folder', () => {
  expect(shownPath(`${CWD}\\Claude\\CLAUDE.md`, CWD, HOME)).toBe('Claude/CLAUDE.md')
  expect(shownPath(`${HOME}\\.claude\\CLAUDE.md`, CWD, HOME)).toBe('~/.claude/CLAUDE.md')
  expect(shownPath('E:\\other\\AGENTS.md', CWD, HOME)).toBe('E:/other/AGENTS.md')
})

test('memory files, skills and loaded MCP servers make one line', async ($, on) => {
  world(on)

  await $.session.start(START)
  await $.skill.prompt({ skill: 'alpha', text: '' })
  await $.skill.prompt({ skill: 'beta', text: '' })
  await $.skill.prompt({ skill: 'alpha', text: '' })

  const ui = await $.ui.mount(STATUS(null))
  const text = (await ui.find({ type: 'Box' }))?.text

  expect(text).toContain(
    'ctx:[~/.claude/CLAUDE.md, CLAUDE.md], skill:[alpha, beta], mcp:[docs]',
  )
  expect(text).not.toContain('slack')
  await ui.unmount()
})

test('empty groups are left out', async ($, on) => {
  world(on, { ...BREAKDOWN, mcpTools: [] })

  await $.session.start(START)

  const ui = await $.ui.mount(STATUS(null))
  const text = (await ui.find({ type: 'Box' }))?.text

  expect(text).toContain('ctx:[~/.claude/CLAUDE.md, CLAUDE.md]')
  expect(text).not.toContain('skill:')
  expect(text).not.toContain('mcp:')
  await ui.unmount()
})

test('a status line command keeps its output above the line', async ($, on) => {
  world(on)

  await $.session.start(START)

  const ui = await $.ui.mount(STATUS('my status'))
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''

  expect(text).toMatch(/my status[\s\S]*ctx:\[/)
  await ui.unmount()
})
