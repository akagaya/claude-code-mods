import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Backlog, Entry, Priority, Status } from '../types'

const TOOL = 'items'
const TOOL_NAME = 'mcp__backlog__items'
const SECTION_ID = 'backlog:rules'
const COMMAND = 'b'
const PANE = 'backlog'
const PANE_TITLE = 'Backlog'
const PANE_COLUMNS = 48
const ID_COLOR = 'suggestion'
// 見出しを省いて追加したときの見出し
const DEFAULT_GROUP = 'その他'
// 帯に件数を並べる見出しの上限
const BAND_GROUPS = 3
// 帯に並べる対応中の ID の上限
const BAND_DOING = 3

export const STATUSES: readonly Status[] = ['todo', 'adopted', 'doing', 'done', 'skipped']
export const PRIORITIES: readonly Priority[] = ['high', 'medium', 'low']

const STATUS_LABEL: Record<Status, string> = {
  todo: '未着手',
  adopted: '採用',
  doing: '対応中',
  done: '完了',
  skipped: '見送り',
}

const STATUS_MARK: Record<Status, string> = {
  todo: '□',
  adopted: '◎',
  doing: '▶',
  done: '✓',
  skipped: '−',
}

const PRIORITY_LABEL: Record<Priority, string> = { high: '高', medium: '中', low: '低' }

export const EMPTY: Backlog = { next: 1, entries: [] }

// 記録の形を変えたらタグも変える: 以前の版が保存した値を読まずに捨てるため
const backlogAtom = atom({ plugin: 'backlog', key: 'backlog' } as const, EMPTY, {
  shape: 'backlog-1',
})

// リストは会話と一緒に残す(再開で戻り、巻き戻しではその時点に戻る)
const save = ($: Engine, change: (backlog: Backlog) => Backlog): Promise<Backlog> =>
  update($, backlogAtom, change, { lasts: 'transcript' })

// ---- リストの操作(純粋関数) ----

export type Draft = Pick<Entry, 'group' | 'text' | 'priority' | 'location' | 'detail'>
export type Change = Partial<Omit<Entry, 'id'>>

export type Op =
  | { op: 'add'; items: Draft[] }
  | { op: 'update'; ids: string[]; change: Change }
  | { op: 'delete'; ids: string[] }
  | { op: 'list' }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOf = (from: Record<string, unknown>, key: string): string | undefined => {
  const value = from[key]

  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

// 指定のある欄だけを取り出す。誤りは文字列で返す
const fieldsOf = (from: Record<string, unknown>): Omit<Change, 'status' | 'note'> | string => {
  const { priority } = from

  if (priority !== undefined && !PRIORITIES.includes(priority as Priority)) {
    return `priority は ${PRIORITIES.join(' / ')} のいずれかです`
  }

  const group = textOf(from, 'group')
  const text = textOf(from, 'text')
  const location = textOf(from, 'location')
  const detail = textOf(from, 'detail')

  return {
    ...(group !== undefined && { group }),
    ...(text !== undefined && { text }),
    ...(priority !== undefined && { priority: priority as Priority }),
    ...(location !== undefined && { location }),
    ...(detail !== undefined && { detail }),
  }
}

// ID の表記をそろえる: 大文字にし、数字だけなら B を補う(3 → B3)
export const normalizeId = (id: string): string => {
  const upper = id.trim().toUpperCase()

  return /^\d+$/.test(upper) ? `B${upper}` : upper
}

const idsOf = (from: Record<string, unknown>): string[] =>
  Array.isArray(from.ids)
    ? from.ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map(normalizeId)
    : []

// ツールの入力を検証して操作に直す。誤りは文字列で返す
export const parseOp = (input: Record<string, unknown>): Op | string => {
  switch (input.op) {
    case 'add': {
      if (!Array.isArray(input.items) || input.items.length === 0) return 'add には items(1 件以上の配列)が必要です'

      const items: Draft[] = []

      for (const [index, item] of input.items.entries()) {
        const fields = isObject(item) ? fieldsOf(item) : 'オブジェクトではありません'

        if (typeof fields === 'string') return `items[${index}]: ${fields}`
        if (fields.text === undefined) return `items[${index}]: text が必要です`

        items.push({ ...fields, text: fields.text, group: fields.group ?? DEFAULT_GROUP })
      }

      return { op: 'add', items }
    }
    case 'update': {
      const ids = idsOf(input)

      if (ids.length === 0) return 'update には ids(1 件以上の配列)が必要です'
      if (input.status !== undefined && !STATUSES.includes(input.status as Status)) {
        return `status は ${STATUSES.join(' / ')} のいずれかです`
      }

      const fields = fieldsOf(input)

      if (typeof fields === 'string') return fields

      const note = textOf(input, 'note')

      if (input.status === 'skipped' && note === undefined) return '見送りには note(理由)が必要です'
      if (ids.length > 1 && fields.text !== undefined) return 'text の変更は 1 件ずつ行ってください'

      const change: Change = {
        ...fields,
        ...(input.status !== undefined && { status: input.status as Status }),
        ...(note !== undefined && { note }),
      }

      if (Object.keys(change).length === 0) return 'update には変更する欄が必要です'

      return { op: 'update', ids, change }
    }
    case 'delete': {
      const ids = idsOf(input)

      return ids.length === 0 ? 'delete には ids(1 件以上の配列)が必要です' : { op: 'delete', ids }
    }
    case 'list':
      return { op: 'list' }
    default:
      return 'op は add / update / delete / list のいずれかです'
  }
}

export const withAdded = (backlog: Backlog, items: readonly Draft[]): { backlog: Backlog; added: Entry[] } => {
  const added = items.map(
    (item, index): Entry => ({ ...item, id: `B${backlog.next + index}`, status: 'todo' }),
  )

  return {
    backlog: { next: backlog.next + added.length, entries: [...backlog.entries, ...added] },
    added,
  }
}

const missingOf = (backlog: Backlog, ids: readonly string[]): string | undefined => {
  const missing = ids.filter(id => !backlog.entries.some(entry => entry.id === id))

  return missing.length === 0 ? undefined : `${missing.join(', ')} はリストにありません`
}

// 消した項目の ID は使い回さない。1 件でも見つからなければ、どれも消さずにエラーを返す
export const withDeleted = (
  backlog: Backlog,
  ids: readonly string[],
): { backlog: Backlog; deleted: Entry[] } | string =>
  missingOf(backlog, ids) ?? {
    backlog: { ...backlog, entries: backlog.entries.filter(entry => !ids.includes(entry.id)) },
    deleted: backlog.entries.filter(entry => ids.includes(entry.id)),
  }

// 1 件でも見つからなければ、どれも変えずにエラーを返す
export const withUpdated = (backlog: Backlog, ids: readonly string[], change: Change): Backlog | string => {
  const missing = missingOf(backlog, ids)

  if (missing !== undefined) return missing

  return {
    ...backlog,
    entries: backlog.entries.map(entry => {
      if (!ids.includes(entry.id)) return entry

      // 状態が変わったら、前の状態に付いた補足は残さない
      const isMoved = change.status !== undefined && change.status !== entry.status

      return { ...entry, ...(isMoved && { note: undefined }), ...change }
    }),
  }
}

export const isClosed = (entry: Entry): boolean => entry.status === 'done' || entry.status === 'skipped'

export const openEntries = (backlog: Backlog): Entry[] => backlog.entries.filter(entry => !isClosed(entry))
export const closedEntries = (backlog: Backlog): Entry[] => backlog.entries.filter(isClosed)

const rank = (entry: Entry): number =>
  entry.priority === undefined ? PRIORITIES.length : PRIORITIES.indexOf(entry.priority)

// 見出しは登場順、見出しの中は重要度順(指定なしは最後)、同じなら登録順
export const grouped = (entries: readonly Entry[]): { group: string; entries: Entry[] }[] => {
  const groups = new Map<string, Entry[]>()

  for (const entry of entries) {
    groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry])
  }

  return [...groups].map(([group, members]) => ({
    group,
    entries: members.sort((a, b) => rank(a) - rank(b)),
  }))
}

// ---- 文字での一覧 ----

const line = (entry: Entry): string => {
  const tags = [STATUS_LABEL[entry.status], entry.priority && `重要度${PRIORITY_LABEL[entry.priority]}`]
    .filter(tag => tag !== undefined)
    .join('・')

  return [
    `- ${entry.id} [${tags}] ${entry.text}`,
    entry.location && ` (${entry.location})`,
    entry.note && ` → ${entry.note}`,
    entry.detail && `\n  ${entry.detail}`,
  ]
    .filter(part => part !== undefined)
    .join('')
}

export const counts = (backlog: Backlog): string => {
  const parts = STATUSES.map(status => ({
    status,
    count: backlog.entries.filter(entry => entry.status === status).length,
  })).filter(({ count }) => count > 0)

  return parts.length === 0
    ? 'リストは空です。'
    : parts.map(({ status, count }) => `${STATUS_LABEL[status]} ${count}`).join(' / ')
}

export const listing = (backlog: Backlog): string => {
  const closed = closedEntries(backlog)

  return [
    counts(backlog),
    ...grouped(openEntries(backlog)).map(({ group, entries }) => [`\n${group}:`, ...entries.map(line)].join('\n')),
    ...(closed.length === 0 ? [] : [['\n完了・見送り:', ...closed.map(line)].join('\n')]),
  ].join('\n')
}

// ---- /b の引数 ----

// サブコマンドと、それが移す先の状態
const MOVES: Record<string, Status> = {
  done: 'done',
  skip: 'skipped',
  adopt: 'adopted',
  start: 'doing',
  reopen: 'todo',
}

const USAGE = [
  '/b                                一覧を表示し、ペインを開く',
  '/b add [#見出し] <内容>           項目を追加する',
  '/b edit <ID> <内容>               本文を書き換える',
  '/b group <ID,...> <見出し>        見出しを変える',
  '/b priority <ID,...> <高|中|低|なし>  重要度を変える',
  '/b adopt <ID,...>                 採用にする',
  '/b start <ID,...>                 対応中にする',
  '/b done <ID,...> [メモ]           完了にする',
  '/b skip <ID,...> [理由]           見送りにする',
  '/b reopen <ID,...>                未着手に戻す',
  '/b delete <ID,...>                リストから消す',
].join('\n')

// 1 語目の ID(B3,B5 や 3,5 のように半角カンマ区切り、空白なし)と、残りの文に分ける
export const splitIds = ([first = '', ...rest]: readonly string[]): { ids: string[]; rest: string } => ({
  ids: /^b?\d+(,b?\d+)*$/i.test(first) ? first.split(',').map(normalizeId) : [],
  rest: rest.join(' '),
})

// /b priority に書ける重要度。「なし」は指定を外す
const PRIORITY_WORDS: readonly { word: string; priority: Priority | undefined }[] = [
  ...PRIORITIES.map(priority => ({ word: PRIORITY_LABEL[priority], priority })),
  { word: 'なし', priority: undefined },
]

// 1 語目が #見出し なら、見出しと内容に分ける。#12 のような番号は内容として扱う
export const splitGroup = ([first = '', ...rest]: readonly string[]): { group: string; text: string } =>
  /^#(?!\d+$)./.test(first)
    ? { group: first.slice(1), text: rest.join(' ') }
    : { group: DEFAULT_GROUP, text: [first, ...rest].join(' ') }

export type Suggestion = { text: string; label?: string; description?: string }

const SUBCOMMANDS: readonly Suggestion[] = [
  { text: 'add', description: '項目を追加する' },
  { text: 'edit', description: '本文を書き換える' },
  { text: 'group', description: '見出しを変える' },
  { text: 'priority', description: '重要度を変える' },
  { text: 'adopt', description: '採用にする' },
  { text: 'start', description: '対応中にする' },
  { text: 'done', description: '完了にする' },
  { text: 'skip', description: '見送りにする' },
  { text: 'reopen', description: '未着手に戻す' },
  { text: 'delete', description: 'リストから消す' },
]

// before はプロンプトのうちトークンより前の部分。/b 以外の入力には何も返さない
export const suggest = (backlog: Backlog, before: string, token: string): Suggestion[] => {
  if (new RegExp(`^\\s*/${COMMAND}\\s+$`).test(before)) {
    const lower = token.toLowerCase()

    return SUBCOMMANDS.filter(sub => sub.text.startsWith(lower) && sub.text !== lower)
  }

  // ID の次の語: group には既存の見出し、priority には重要度を出す
  const value = before.match(new RegExp(`^\\s*/${COMMAND}\\s+(group|priority)\\s+\\S+\\s+$`, 'i'))?.[1]?.toLowerCase()

  if (value !== undefined) {
    const words =
      value === 'group' ? [...new Set(backlog.entries.map(entry => entry.group))] : PRIORITY_WORDS.map(({ word }) => word)

    return words.filter(word => word.startsWith(token) && word !== token).map(text => ({ text }))
  }

  const match = before.match(new RegExp(`^\\s*/${COMMAND}\\s+(\\w+)\\s+$`))
  const sub = match?.[1]?.toLowerCase() ?? ''
  // 「B3,b」のように、打ちかけのトークンにも確定した ID が入る
  const typed = token.match(/^(?:b?\d+,)+/i)?.[0] ?? ''
  const given = typed.split(',').filter(id => id !== '').map(normalizeId)
  const status = Object.hasOwn(MOVES, sub) ? MOVES[sub] : undefined

  // edit は 1 件だけを取る
  if (sub === 'edit' ? given.length > 0 : status === undefined && !['group', 'priority', 'delete'].includes(sub)) return []

  // 数字だけの入力(3)も B3 として探す。打った文字と候補が違うので、一致しても候補に出す
  const last = token.slice(typed.length)
  const wanted = normalizeId(last)

  return backlog.entries
    .filter(entry => {
      if (sub === 'delete') return true
      if (sub === 'reopen') return entry.status !== 'todo'

      return !isClosed(entry) && entry.status !== status
    })
    .filter(entry => entry.id.startsWith(wanted) && entry.id !== last.toUpperCase() && !given.includes(entry.id))
    .map(entry => ({ text: [...given, entry.id].join(','), description: entry.text }))
}

// ---- システムプロンプトに足す規則 ----

export const rules = (backlog: Backlog): string =>
  [
    '# 項目リスト(backlog)',
    '',
    `洗い出した指摘や、壁打ちで出た案は \`${TOOL_NAME}\` ツールのリストに残す。ユーザーは一覧をサイドペインで見て、B1 などの ID で指示する。`,
    '',
    '登録する(op: "add")のは、次の場合だけ:',
    '- 洗い出し、レビュー、案出しを頼まれ、結果を一覧で返すとき。結果の全件を 1 回の呼び出しでまとめて登録する',
    '- ユーザーが「リストに入れて」などと頼んだとき',
    '会話の中で軽く触れただけの提案は登録しない。自分の作業手順の管理にも使わない。',
    '',
    '書き方:',
    '- group は内容に合わせた短い見出し(「不具合」「リファクタリング」「機能案」など)。既存の見出しに合うものがあれば揃える',
    '- text は一行の要約。根拠や前提は detail、コードの場所は location(file:line)に書く',
    '- priority は判断の根拠があるときだけ付ける',
    '- 登録した項目に本文で触れるときは ID を添える。すでにある項目は登録し直さず、update で直す',
    '',
    '更新する(op: "update"):',
    '- 着手したら doing、終えて確かめたら done にする',
    '- adopted(採用)と skipped(見送り)は、ユーザーが決めたときだけ付ける。見送りには note に理由を書く',
    '- 案の内容が変わったら text や detail を書き換える',
    '',
    '消す(op: "delete")のは、ユーザーが頼んだときか、自分が誤って重複登録したときだけ。やらないと決めた項目は消さずに skipped にする。',
    '',
    '未回答の質問や未検証の仮定は項目ではないので、ここには入れない。それらを扱う別の台帳があれば、そちらに記録する。項目を採用するかどうかは status で表し、別の台帳に重ねて記録しない。',
    '',
    `この指示が組み立てられた時点の件数: ${counts(backlog)} 内容と最新の状態は op: "list" で確かめる。`,
  ].join('\n')

// ---- フック ----

const ITEM_FIELDS = {
  group: { type: 'string', description: '見出し。同じ見出しの項目はまとめて表示される' },
  text: { type: 'string', description: '一行の要約' },
  priority: { type: 'string', enum: [...PRIORITIES], description: '重要度(任意)' },
  location: { type: 'string', description: 'file:line など、対象の場所(任意)' },
  detail: { type: 'string', description: '理由や前提などの補足(任意)' },
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)

    await $.tool.register({
      name: TOOL,
      description: [
        '洗い出した指摘や、壁打ちで出た案を残す項目リスト。',
        'op: "add" は items の全件を登録し、ID(B1, B2 ...)を返す。',
        'op: "update" は ids の項目の状態や内容を変える。指定した欄だけが変わる。',
        'op: "delete" は ids の項目をリストから消す。',
        'op: "list" は全項目を返す。',
      ].join('\n'),
      inputSchema: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'update', 'delete', 'list'] },
          items: {
            type: 'array',
            description: 'add のとき。登録する項目',
            items: {
              type: 'object',
              properties: ITEM_FIELDS,
              required: ['group', 'text'],
              additionalProperties: false,
            },
          },
          ids: { type: 'array', items: { type: 'string' }, description: 'update / delete のとき。B1 などの ID' },
          status: {
            type: 'string',
            enum: [...STATUSES],
            description: 'update のとき。todo=未着手、adopted=採用、doing=対応中、done=完了、skipped=見送り',
          },
          note: { type: 'string', description: 'update のとき。見送りの理由(必須)や完了のメモ' },
          ...ITEM_FIELDS,
        },
        required: ['op'],
        additionalProperties: false,
      },
      isDeferred: false,
      isConcurrencySafe: true,
      title: 'Backlog',
    })
    await $.command.register({
      name: COMMAND,
      description: 'Show or edit the backlog (/b, /b add, /b done, /b skip, ...)',
      argumentHint: '[add <内容> | edit|group|priority|adopt|start|done|skip|reopen|delete <ID,...>]',
    })

    return started
  })

  // ツールの呼び出しをここで答える。リストへの書き込みだけなので、許可の確認は挟まない。
  // 並行した呼び出しで ID が重ならないよう、変更は save の中で最新の値から組み立てる
  on('tool.call', { tool: TOOL_NAME }, async ($, e) => {
    const op = parseOp(e as unknown as Record<string, unknown>)

    if (typeof op === 'string') return { deny: op }
    if (op.op === 'list') return { result: listing(await read($, backlogAtom)) }

    if (op.op === 'add') {
      let added: Entry[] = []
      const saved = await save($, backlog => {
        const grown = withAdded(backlog, op.items)
        added = grown.added

        return grown.backlog
      })

      return {
        result: [
          `${added.length} 件を登録しました。`,
          ...added.map(entry => `- ${entry.id} ${entry.text}`),
          counts(saved),
        ].join('\n'),
      }
    }

    if (op.op === 'delete') {
      let outcome: ReturnType<typeof withDeleted> = ''
      const saved = await save($, backlog => {
        outcome = withDeleted(backlog, op.ids)

        return typeof outcome === 'string' ? backlog : outcome.backlog
      })
      // save の中での代入は型の絞り込みに反映されない
      const settled = outcome as ReturnType<typeof withDeleted>

      if (typeof settled === 'string') return { deny: settled }

      return { result: ['消しました。', ...settled.deleted.map(line), counts(saved)].join('\n') }
    }

    let error: string | undefined
    const saved = await save($, backlog => {
      const changed = withUpdated(backlog, op.ids, op.change)
      error = typeof changed === 'string' ? changed : undefined

      return typeof changed === 'string' ? backlog : changed
    })

    if (error !== undefined) return { deny: error }

    return {
      result: ['更新しました。', ...saved.entries.filter(entry => op.ids.includes(entry.id)).map(line), counts(saved)].join(
        '\n',
      ),
    }
  }).catch(() => ({ deny: 'リストの操作に失敗しました。もう一度試すか、/b で状態を確かめてください' }))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    // ツールが渡されないリクエスト(ツールを絞ったサブエージェントなど)には足さない
    const isOffered = e.tools.some(name => name === TOOL_NAME || name.endsWith('__backlog__items'))

    if (!isOffered) return composed

    const backlog = await read($, backlogAtom)

    return {
      sections: [...composed.sections, { id: SECTION_ID, text: rules(backlog), scope: 'session' }],
    }
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await save($, () => EMPTY)

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [first = '', ...words] = e.args.trim().split(/\s+/).filter(word => word !== '')
    const sub = first.toLowerCase()
    const backlog = await read($, backlogAtom)

    if (sub === '') {
      await $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS })

      return { text: listing(backlog) }
    }

    if (sub === 'add') {
      const { group, text } = splitGroup(words)

      if (text === '') return { text: USAGE }

      const grown = withAdded(backlog, [{ group, text }])
      const id = grown.added[0]?.id
      await save($, () => grown.backlog)

      return {
        text: `${id} を「${group}」に追加しました。`,
        context: [`ユーザーが項目 ${id}「${text}」をリスト(backlog)の見出し「${group}」に追加しました。`],
      }
    }

    const { ids, rest } = splitIds(words)
    const status = Object.hasOwn(MOVES, sub) ? MOVES[sub] : undefined

    if (ids.length === 0) return { text: USAGE }

    if (sub === 'edit') {
      if (ids.length > 1 || rest === '') return { text: USAGE }

      const changed = withUpdated(backlog, ids, { text: rest })

      if (typeof changed === 'string') return { text: changed }

      await save($, () => changed)

      return {
        text: `${ids[0]} を書き換えました。`,
        context: [`ユーザーがリスト(backlog)の ${ids[0]} の本文を「${rest}」に書き換えました。`],
      }
    }

    if (sub === 'delete') {
      // 余分な語があるときは、ID の書き間違いとみなして消さない
      if (rest !== '') return { text: USAGE }

      const outcome = withDeleted(backlog, ids)

      if (typeof outcome === 'string') return { text: outcome }

      await save($, () => outcome.backlog)

      return {
        text: ['消しました。', ...outcome.deleted.map(line)].join('\n'),
        context: [`ユーザーがリスト(backlog)から ${ids.join(', ')} を消しました。`],
      }
    }

    if (sub === 'group' || sub === 'priority') {
      const picked = PRIORITY_WORDS.find(({ word }) => word === rest)

      if (sub === 'group' ? rest === '' : picked === undefined) return { text: USAGE }

      const changed = withUpdated(backlog, ids, sub === 'group' ? { group: rest } : { priority: picked?.priority })

      if (typeof changed === 'string') return { text: changed }

      await save($, () => changed)
      const what = `${ids.join(', ')} の${sub === 'group' ? '見出し' : '重要度'}を「${rest}」に変えました`

      return { text: `${what}。`, context: [`ユーザーがリスト(backlog)の ${what}。`] }
    }

    if (status === undefined) return { text: USAGE }

    const changed = withUpdated(backlog, ids, { status, ...(rest !== '' && { note: rest }) })

    if (typeof changed === 'string') return { text: changed }

    await save($, () => changed)
    const names = ids.join(', ')
    const why = rest === '' ? '' : `(${rest})`

    return {
      text: `${names} を${STATUS_LABEL[status]}にしました。${why}`,
      context: [`ユーザーがリスト(backlog)の ${names} を${STATUS_LABEL[status]}にしました${why}。`],
    }
  }).catch(() => ({ text: 'リストの操作に失敗しました。' }))

  // /b のサブコマンドと ID を入力補完に出す。トークンは空にならないので、最低 1 文字打つと出る
  on('prompt.autocomplete', async ($, e, next) => {
    const offered = await next(e)
    const before = e.text.slice(0, e.start)

    if (!before.trimStart().startsWith(`/${COMMAND} `)) return offered

    const mine = suggest(await read($, backlogAtom), before, e.token)

    return mine.length === 0 ? offered : { suggestions: [...offered.suggestions, ...mine] }
  })

  // 入力欄の上の帯: 残りの件数と対応中の項目を 1 行で
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const open = openEntries(await read($, backlogAtom))

    if (e.props.hasSurvey || open.length === 0) return next(e)

    const { Text } = $.ui.resolve(e)
    const groups = grouped(open)
    const doing = open.filter(entry => entry.status === 'doing')
    const shown = groups.slice(0, BAND_GROUPS).map(({ group, entries }) => `${group} ${entries.length}`)
    const more = groups.length > BAND_GROUPS ? '・ほか' : ''

    return (
      <Text wrap="truncate">
        <Text bold>リスト {open.length}</Text>
        {doing.length > 0 && (
          <Text>
            {' '}
            対応中 <Text color={ID_COLOR}>{doing.slice(0, BAND_DOING).map(entry => entry.id).join(' ')}</Text>
            {doing.length > BAND_DOING ? ` +${doing.length - BAND_DOING}` : ''}
          </Text>
        )}
        <Text dimColor>
          {' '}
          ({shown.join('・')}
          {more}) /b で一覧
        </Text>
      </Text>
    )
  })

  // ペイン: 見出しごとの項目と、完了・見送りの履歴
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const backlog = await read($, backlogAtom)
    const closed = closedEntries(backlog).reverse()

    const heading = (name: string, count: number) => (
      <Box flexDirection="column">
        <Text>
          <Text bold>{name}</Text>
          <Text dimColor> {count} 件</Text>
        </Text>
        <Text dimColor wrap="truncate">{'─'.repeat(PANE_COLUMNS)}</Text>
      </Box>
    )

    const row = (entry: Entry) => {
      const isDim = isClosed(entry)
      const color = entry.status === 'done' ? 'success' : entry.status === 'doing' ? 'warning' : undefined
      const tags = [STATUS_LABEL[entry.status], entry.priority && `重要度${PRIORITY_LABEL[entry.priority]}`]
        .filter(tag => tag !== undefined)
        .join('・')

      return (
        <Box key={entry.id} flexDirection="row">
          <Box width={2} flexShrink={0}>
            <Text color={color} dimColor={isDim && color === undefined}>{STATUS_MARK[entry.status]}</Text>
          </Box>
          <Box flexDirection="column" flexShrink={1}>
            <Text>
              <Text bold color={ID_COLOR}>{entry.id}</Text>
              <Text dimColor>{'  '}{tags}</Text>
            </Text>
            <Text dimColor={isDim}>{entry.text}</Text>
            {entry.location !== undefined && <Text dimColor wrap="truncate-start">{entry.location}</Text>}
            {!isDim && entry.detail !== undefined && <Text dimColor>{entry.detail}</Text>}
            {entry.note !== undefined && <Text>→ {entry.note}</Text>}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {backlog.entries.length === 0 && <Text dimColor>リストは空です</Text>}
        {grouped(openEntries(backlog)).map(({ group, entries }) => (
          <Box key={`group:${group}`} flexDirection="column" gap={1}>
            {heading(group, entries.length)}
            {entries.map(row)}
          </Box>
        ))}
        {closed.length > 0 && (
          <Box key="closed" flexDirection="column" gap={1}>
            {heading('完了・見送り', closed.length)}
            {closed.map(row)}
          </Box>
        )}
      </Box>
    )
  })
}
