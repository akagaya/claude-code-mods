import { atom, read, update } from 'claude-code'
import type { ContextMcpTool, EngineInterface as Engine, Register } from 'claude-code'

import type { Line } from '../types'

const EMPTY: Line = { ctx: [], skills: [], servers: [] }

const line = atom({ plugin: 'context-line', key: 'line' } as const, EMPTY)

let cwd = ''
let home = ''

const slashed = (path: string): string => path.replace(/\\/g, '/').replace(/\/$/, '')

const isUnder = (path: string, base: string): boolean =>
  base !== '' && path.toLowerCase().startsWith(`${base.toLowerCase()}/`)

// 作業フォルダ内は相対、ホーム配下は ~/ 始まり、それ以外は絶対パスで表示する
export const shownPath = (path: string, root: string, homeDir: string): string => {
  const full = slashed(path)
  const base = slashed(root)
  const user = slashed(homeDir)

  if (isUnder(full, base)) return full.slice(base.length + 1)
  if (isUnder(full, user)) return `~/${full.slice(user.length + 1)}`

  return full
}

// スキーマがコンテキストに入っている MCP サーバーを、重複なく出現順に並べる
export const serversOf = (tools: readonly ContextMcpTool[]): string[] => [
  ...new Set(tools.filter(tool => tool.isLoaded).map(tool => tool.serverName)),
]

// 空のグループは省く
export const groupsOf = ({ ctx, skills, servers }: Line): { label: string; items: string[] }[] =>
  [
    { label: 'ctx', items: ctx },
    { label: 'skill', items: skills },
    { label: 'mcp', items: servers },
  ].filter(group => group.items.length > 0)

const load = async ($: Engine): Promise<void> => {
  try {
    // `summary` はローカルで見積もるため、トークン計数のリクエストは送られない
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const ctx = (context.breakdown?.memoryFiles ?? []).map(file => shownPath(file.path, cwd, home))
    const servers = serversOf(context.breakdown?.mcpTools ?? [])

    await update($, line, shown => ({ ...shown, ctx, servers }))
  } catch {
    // 最後に読めた内容を表示し続ける
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)

    cwd = e.cwd
    home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
    await load($)

    return started
  })

  on('skill.prompt', async ($, e, next) => {
    const prompted = await next(e)

    // 新しい順・重複排除
    await update($, line, shown => ({
      ...shown,
      skills: [e.skill, ...shown.skills.filter(skill => skill !== e.skill)],
    }))

    return prompted
  })

  on('turn.complete', async ($, e, next) => {
    const completed = await next(e)
    // そのターンで入ったフォルダの CLAUDE.md や、検索で読み込まれた MCP ツールを反映する
    await load($)

    return completed
  })

  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)

    // 要約がスキルの内容を置き換える
    if (e.agentId === undefined && e.trigger !== 'precompute' && 'messages' in compacted) {
      await update($, line, shown => ({ ...shown, skills: [] }))
      await load($)
    }

    return compacted
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, line, shown => ({ ...shown, skills: [] }))
    }

    return next(e)
  })

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const groups = groupsOf(await read($, line))

    if (groups.length === 0 || e.props.maxRows === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    // statusLine コマンドの出力や下位の mod の描画を残し、その下に 1 行足す
    const beneath = await next(e)

    return (
      <Box flexDirection="column">
        {beneath}
        <Text wrap="truncate">
          {groups.map((group, index) => (
            <Text key={group.label}>
              {index === 0 ? '' : <Text dimColor>, </Text>}
              <Text dimColor>{group.label}:[</Text>
              <Text color={group.label === 'ctx' ? 'cyan' : undefined}>{group.items.join(', ')}</Text>
              <Text dimColor>]</Text>
            </Text>
          ))}
        </Text>
      </Box>
    )
  })
}
