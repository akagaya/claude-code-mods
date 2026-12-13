import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Item, Kind, Ledger, Resolver, Warning } from '../types'

const TOOL = 'ledger'
const TOOL_NAME = 'mcp__open-items__ledger'
const SECTION_ID = 'open-items:rules'
const COMMAND = 'q'
const PANE = 'open-items'
const PANE_TITLE = 'Open items'
const PANE_COLUMNS = 44
// 帯に並べる項目数の上限。残りは「+N 件」にまとめる
const BAND_ITEMS = 3
// ペインに残す解決済みの件数
const PANE_RESOLVED = 20
// 帯とペインで ID(Q1 など)に付ける色
const ID_COLOR = 'suggestion'
// /q の出力に並べる解決済みの件数
const COMMAND_RESOLVED = 10

export const KINDS: readonly Kind[] = ['question', 'assumption', 'unverified', 'unclassified']

const LABEL: Record<Kind, string> = {
  question: '質問',
  assumption: '仮定',
  unverified: '未検証',
  unclassified: '分類不可',
}

const RESOLVER_LABEL: Record<Resolver, string> = {
  user: 'ユーザー回答',
  verified: '検証済み',
  manual: '手動',
}

export const EMPTY: Ledger = { next: 1, turn: 0, items: [] }

// 記録の形を変えたらタグも変える: 以前の版が保存した値を読まずに捨てるため
const ledgerAtom = atom({ plugin: 'open-items', key: 'ledger' } as const, EMPTY, {
  shape: 'ledger-1',
})
const warningAtom = atom({ plugin: 'open-items', key: 'warning' } as const, null)

// 台帳は会話と一緒に残す(再開で戻り、巻き戻しではその時点に戻る)
const save = ($: Engine, change: (ledger: Ledger) => Ledger): Promise<Ledger> =>
  update($, ledgerAtom, change, { lasts: 'transcript' })

// ---- 台帳の操作(純粋関数) ----

export type Op =
  | { op: 'add'; kind: Kind; text: string; isBlocking: boolean }
  | { op: 'resolve'; id: string; resolution: string; by: Resolver }
  | { op: 'reopen'; id: string }
  | { op: 'list' }

// ツールの入力を検証して操作に直す。誤りは文字列で返す
export const parseOp = (input: Record<string, unknown>): Op | string => {
  const text = (key: string): string | undefined => {
    const value = input[key]

    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  }

  switch (input.op) {
    case 'add': {
      const kind = input.kind ?? 'unclassified'
      const body = text('text')

      if (!KINDS.includes(kind as Kind)) return `kind は ${KINDS.join(' / ')} のいずれかです`
      if (body === undefined) return 'add には text が必要です'

      return { op: 'add', kind: kind as Kind, text: body, isBlocking: input.blocking === true }
    }
    case 'resolve': {
      const id = text('id')
      const resolution = text('resolution')
      const by = input.by ?? 'user'

      if (id === undefined) return 'resolve には id が必要です'
      if (resolution === undefined) return 'resolve には resolution(どう決着したか)が必要です'
      if (by !== 'user' && by !== 'verified') return 'by は user か verified です'

      return { op: 'resolve', id: normalizeId(id), resolution, by }
    }
    case 'reopen': {
      const id = text('id')

      return id === undefined ? 'reopen には id が必要です' : { op: 'reopen', id: normalizeId(id) }
    }
    case 'list':
      return { op: 'list' }
    default:
      return 'op は add / resolve / reopen / list のいずれかです'
  }
}

export const withAdded = (
  ledger: Ledger,
  kind: Kind,
  text: string,
  isBlocking: boolean,
): { ledger: Ledger; item: Item } => {
  const item: Item = {
    id: `Q${ledger.next}`,
    kind,
    text,
    isBlocking,
    openedTurn: ledger.turn,
    isResolved: false,
  }

  return { ledger: { ...ledger, next: ledger.next + 1, items: [...ledger.items, item] }, item }
}

// ID の表記をそろえる: 大文字にし、数字だけなら Q を補う(3 → Q3)
export const normalizeId = (id: string): string => {
  const upper = id.trim().toUpperCase()

  return /^\d+$/.test(upper) ? `Q${upper}` : upper
}

const find = (ledger: Ledger, id: string): Item | undefined =>
  ledger.items.find(item => item.id === normalizeId(id))

export const withResolved = (
  ledger: Ledger,
  id: string,
  resolution: string,
  by: Resolver,
): Ledger | string => {
  const item = find(ledger, id)

  if (item === undefined) return `${normalizeId(id)} は台帳にありません`
  if (item.isResolved) return `${item.id} はすでに解決済みです`

  return {
    ...ledger,
    items: ledger.items.map(one =>
      one === item ? { ...one, isResolved: true, resolution, resolvedBy: by } : one,
    ),
  }
}

export const withReopened = (ledger: Ledger, id: string): Ledger | string => {
  const item = find(ledger, id)

  if (item === undefined) return `${normalizeId(id)} は台帳にありません`
  if (!item.isResolved) return `${item.id} は開いたままです`

  return {
    ...ledger,
    items: ledger.items.map(one =>
      one === item
        ? { ...one, isResolved: false, resolution: undefined, resolvedBy: undefined }
        : one,
    ),
  }
}

// blocking を先に、その中では古い順
export const openItems = (ledger: Ledger): Item[] =>
  ledger.items
    .filter(item => !item.isResolved)
    .sort((a, b) => Number(b.isBlocking) - Number(a.isBlocking) || a.openedTurn - b.openedTurn)

export const age = (ledger: Ledger, item: Item): string => {
  const turns = ledger.turn - item.openedTurn

  return turns <= 0 ? '今回' : `${turns}ターン前`
}

const line = (ledger: Ledger, item: Item): string =>
  `${item.id} [${LABEL[item.kind]}${item.isBlocking ? '・blocking' : ''}] ${item.text}(${age(ledger, item)})`

// ツールの結果やコマンドの出力に使う、開いている項目の一覧
export const openSummary = (ledger: Ledger): string => {
  const open = openItems(ledger)

  return open.length === 0
    ? '開いている項目はありません。'
    : [`開いている項目 ${open.length} 件:`, ...open.map(item => `- ${line(ledger, item)}`)].join('\n')
}

// 新しく解決したものから。解決の順は記録していないので、記録の新しい順で代える
export const resolvedItems = (ledger: Ledger): Item[] =>
  ledger.items.filter(item => item.isResolved).reverse()

const resolvedLine = (item: Item): string => {
  const by = item.resolvedBy === undefined ? '' : `(${RESOLVER_LABEL[item.resolvedBy]})`
  const how = item.resolution === undefined ? '' : ` → ${item.resolution}`

  return `${item.id} [${LABEL[item.kind]}] ${item.text}${how}${by}`
}

// /q の出力に使う、解決済みの一覧
export const resolvedSummary = (ledger: Ledger, limit: number): string => {
  const resolved = resolvedItems(ledger)

  if (resolved.length === 0) return '解決済みの項目はありません。'

  const shown = resolved.slice(0, limit)
  const more = resolved.length > shown.length ? `(新しい ${shown.length} 件を表示)` : ''

  return [`解決済み ${resolved.length} 件${more}:`, ...shown.map(item => `- ${resolvedLine(item)}`)].join('\n')
}

// ---- /q の入力補完 ----

export type Suggestion = { text: string; label?: string; description?: string }

const SUBCOMMANDS: readonly Suggestion[] = [
  { text: 'add', description: '項目を追加する(分類不可として記録)' },
  { text: 'close', description: '項目を手動で閉じる' },
  { text: 'reopen', description: '閉じた項目を開き直す' },
]

// before はプロンプトのうちトークンより前の部分。/q 以外の入力には何も返さない
export const suggest = (ledger: Ledger, before: string, token: string): Suggestion[] => {
  if (new RegExp(`^\\s*/${COMMAND}\\s+$`).test(before)) {
    const lower = token.toLowerCase()

    return SUBCOMMANDS.filter(sub => sub.text.startsWith(lower) && sub.text !== lower)
  }

  const target = before.match(new RegExp(`^\\s*/${COMMAND}\\s+(close|reopen)\\s+$`, 'i'))?.[1]

  if (target === undefined) return []

  // 数字だけの入力(3)も Q3 として探す。打った文字と候補が違うので、一致しても候補に出す
  const wanted = normalizeId(token)
  const typed = token.toUpperCase()
  const items = target.toLowerCase() === 'close' ? openItems(ledger) : resolvedItems(ledger)

  return items
    .filter(item => item.id.startsWith(wanted) && item.id !== typed)
    .map(item => ({ text: item.id, description: item.text }))
}

// ---- 記録漏れの検出 ----

const PHRASES_JA = [
  '確認が必要',
  '要確認',
  '未確認',
  '未検証',
  '確認してください',
  '確認させてください',
  '進めてよいですか',
  '進めていいですか',
  'よろしいですか',
  'どれにしますか',
  'どちらにしますか',
  'どれで進め',
  'どちらで進め',
  '決めてください',
  '教えてください',
  'と仮定',
  '仮定して',
  '推測で',
]

const PHRASES_EN = [
  'need to confirm',
  'needs confirmation',
  'please confirm',
  'unverified',
  'not verified',
  'assuming',
  'should i ',
  'which would you',
  'which do you',
  'let me know',
]

// コードブロックとインラインコードの中は対象外にする
const prose = (text: string): string =>
  text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ')

// 依頼文の書き出し。この書き出しで始まったターンは、応答が表現に触れるのが当然なので判定しない
const RECORD_HEAD = '直前の応答に、未決事項らしい表現'

// 「記録する」で Claude に送る依頼文。
// 警告には一致した表現しか残っていないため、内容の要約と種類の判断は文脈を持つ Claude に任せる
export const recordRequest = (warning: Warning): string =>
  [
    `${RECORD_HEAD}「${warning.phrases.join('」「')}」がありましたが、台帳に記録されていません。`,
    `その箇所に未回答の質問、確認しないまま置いた仮定、未検証の事実があれば、${TOOL_NAME} の add で記録してください。`,
    '該当するものが無ければ、記録せずにその旨だけ答えてください。',
  ].join('\n')

// 警告を消し、記録を Claude に依頼する。押した操作をユーザーの行為として扱う(consent)
const askToRecord = async ($: Engine, warning: Warning): Promise<void> => {
  await update($, warningAtom, () => null)
  await $.prompt.submit({ text: recordRequest(warning), consent: '記録漏れの警告で「記録する」を押した' })
}

export const detectPhrases = (answer: string): string[] => {
  const body = prose(answer)
  const lower = body.toLowerCase()

  return [
    ...PHRASES_JA.filter(phrase => body.includes(phrase)),
    ...PHRASES_EN.filter(phrase => lower.includes(phrase)).map(phrase => phrase.trim()),
  ]
}

// ---- システムプロンプトに足す規則 ----

export const rules = (ledger: Ledger): string =>
  [
    '# 未決事項の台帳(open-items)',
    '',
    `この会話の未決事項は \`${TOOL_NAME}\` ツールで管理する。開いている項目は、ユーザーの入力欄の上に常に表示される。`,
    '',
    '記録する(op: "add"):',
    '- question: ユーザーに質問や選択を求めたとき(「A〜Dのどれで進めますか」など)',
    '- assumption: 確認しないまま仮定を置いて作業を進めたとき',
    '- unverified: 事実を検証しないまま扱ったとき',
    '- unclassified: 上のどれにも当てはまらない未決事項',
    '- 本文に「確認が必要」「要確認」「未検証」などと書くときは、同じ応答の中で必ず add する',
    '- 未決事項としてではなく、表現そのものに言及するとき(引用や説明)は、その表現をインラインコード(`確認が必要` のようにバッククォート)で囲む。囲んだ部分は記録漏れの検出から外れる',
    '- 回答や検証があるまで関連する作業を進めるべきでないものは blocking: true にする',
    '',
    '解決する(op: "resolve"):',
    '- question は、ユーザーの発言がその質問に実際に答えたときだけ by: "user" で resolve する。ユーザーが別の質問や話題で返した場合は開いたままにする',
    '- assumption と unverified は、ユーザーが認めたとき(by: "user")か、自分で検証して確かめたとき(by: "verified")に resolve する',
    '- resolution には決着の内容を書く。誤って記録した項目も、その旨を resolution に書いて resolve する',
    '',
    'blocking の項目が開いている間は、それに依存する作業を進めない。',
    '',
    '以下はこの指示が組み立てられた時点の一覧で、最新の状態は op: "list" で確かめる。',
    openSummary(ledger),
  ].join('\n')

// ---- フック ----

const openPane = ($: Engine) => $.ui.open({ id: PANE, title: PANE_TITLE, columns: PANE_COLUMNS })

const USAGE = [
  '/q              開いている項目と解決済みの項目を表示し、ペインを開く',
  '/q add <内容>   項目を追加する(分類不可として記録)',
  '/q close <ID> [理由]  項目を手動で閉じる',
  '/q reopen <ID>  閉じた項目を開き直す',
].join('\n')

export const register: Register = on => {
  // このターンに台帳へ add があったか。メインループのターンごとに戻す
  let isAddedThisTurn = false
  // 「記録する」の依頼で始まったターン
  let isRecordTurn = false
  // このセッションで add があったか。最初の add でペインを開き、以降は開かない(閉じた後は /q で開き直す)
  let isAddedThisSession = false

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    await $.tool.register({
      name: TOOL,
      description: [
        'この会話の未決事項(未回答の質問、確認しないまま置いた仮定、未検証の事実など)を記録し、解決する台帳。',
        'op: "add" は kind・text・blocking で記録し、ID(Q1, Q2 ...)を返す。',
        'op: "resolve" は id・resolution・by で閉じる。op: "reopen" は id で開き直す。op: "list" は開いている項目を返す。',
        'どの操作も、開いている項目の一覧を返す。',
      ].join('\n'),
      inputSchema: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'resolve', 'reopen', 'list'] },
          kind: {
            type: 'string',
            enum: [...KINDS],
            description: 'add のとき。question / assumption / unverified / unclassified',
          },
          text: { type: 'string', description: 'add のとき。一行の要約' },
          blocking: {
            type: 'boolean',
            description: 'add のとき。回答や検証があるまで関連する作業を進めるべきでないなら true',
          },
          id: { type: 'string', description: 'resolve / reopen のとき。Q1 などの ID' },
          resolution: { type: 'string', description: 'resolve のとき。どう決着したか' },
          by: {
            type: 'string',
            enum: ['user', 'verified'],
            description: 'resolve のとき。ユーザーの回答なら user、自分で検証したなら verified',
          },
        },
        required: ['op'],
        additionalProperties: false,
      },
      isDeferred: false,
      isConcurrencySafe: true,
      title: 'Open items',
    })
    await $.command.register({
      name: COMMAND,
      description: 'Show or edit the open items ledger (/q, /q add, /q close, /q reopen)',
      argumentHint: '[add <内容> | close <ID> [理由] | reopen <ID>]',
    })
    return started
  })

  // ツールの呼び出しをここで答える。台帳への書き込みだけなので、許可の確認は挟まない
  on('tool.call', { tool: TOOL_NAME }, async ($, e) => {
    const op = parseOp(e as unknown as Record<string, unknown>)

    if (typeof op === 'string') return { deny: op }

    let ledger = await read($, ledgerAtom)
    let head = ''

    if (op.op === 'add') {
      const added = withAdded(ledger, op.kind, op.text, op.isBlocking)
      ledger = await save($, () => added.ledger)
      head = `${added.item.id} を記録しました。`

      if (!isAddedThisSession) {
        isAddedThisSession = true
        void openPane($)
      }

      if (e.agentId === undefined) isAddedThisTurn = true
    } else if (op.op === 'resolve') {
      const resolved = withResolved(ledger, op.id, op.resolution, op.by)

      if (typeof resolved === 'string') return { deny: resolved }

      ledger = await save($, () => resolved)
      head = `${op.id} を閉じました。`
    } else if (op.op === 'reopen') {
      const reopened = withReopened(ledger, op.id)

      if (typeof reopened === 'string') return { deny: reopened }

      ledger = await save($, () => reopened)
      head = `${op.id} を開き直しました。`
    }

    return { result: [head, openSummary(ledger)].filter(part => part !== '').join('\n') }
  }).catch(() => ({ deny: '台帳の操作に失敗しました。もう一度試すか、/q で状態を確かめてください' }))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    // ツールが渡されないリクエスト(ツールを絞ったサブエージェントなど)には足さない
    const isOffered = e.tools.some(name => name === TOOL_NAME || name.endsWith('__open-items__ledger'))

    if (!isOffered) return composed

    const ledger = await read($, ledgerAtom)

    return {
      sections: [...composed.sections, { id: SECTION_ID, text: rules(ledger), scope: 'session' }],
    }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      isAddedThisTurn = false
      isRecordTurn = e.text.includes(RECORD_HEAD)
      await save($, ledger => ({ ...ledger, turn: ledger.turn + 1 }))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const completed = await next(e)

    if (e.agentId === undefined && e.reason === 'answer') {
      const phrases = isAddedThisTurn || isRecordTurn ? [] : detectPhrases(e.answer)
      const warning: Warning | null = phrases.length === 0 ? null : { phrases }

      await update($, warningAtom, () => warning)

      if (warning !== null) {
        $.ui.toast(`未決事項の記録漏れの可能性: 「${phrases[0]}」`)
      }
    }

    return completed
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      isAddedThisSession = false
      await save($, () => EMPTY)
      await update($, warningAtom, () => null)
    }

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [sub = '', ...rest] = e.args.trim().split(/\s+/).filter(word => word !== '')
    const tail = rest.join(' ')
    const ledger = await read($, ledgerAtom)

    if (sub === '') {
      await openPane($)

      return { text: `${openSummary(ledger)}\n\n${resolvedSummary(ledger, COMMAND_RESOLVED)}` }
    }

    if (sub === 'add') {
      if (tail === '') return { text: USAGE }

      const added = withAdded(ledger, 'unclassified', tail, false)
      const saved = await save($, () => added.ledger)

      if (!isAddedThisSession) {
        isAddedThisSession = true
        void openPane($)
      }

      return {
        text: `${added.item.id} を記録しました。\n${openSummary(saved)}`,
        context: [`ユーザーが未決事項 ${added.item.id}「${tail}」を台帳に追加しました。`],
      }
    }

    if (sub === 'close') {
      const [id = '', ...reason] = rest
      const resolution = reason.join(' ') || 'ユーザーが手動で閉じた'
      const resolved = withResolved(ledger, id, resolution, 'manual')

      if (typeof resolved === 'string') return { text: resolved }

      const saved = await save($, () => resolved)
      const shown = normalizeId(id)

      return {
        text: `${shown} を閉じました。\n${openSummary(saved)}`,
        context: [`ユーザーが未決事項 ${shown} を手動で閉じました(${resolution})。`],
      }
    }

    if (sub === 'reopen') {
      const id = rest[0] ?? ''
      const reopened = withReopened(ledger, id)

      if (typeof reopened === 'string') return { text: reopened }

      const saved = await save($, () => reopened)
      const shown = normalizeId(id)

      return {
        text: `${shown} を開き直しました。\n${openSummary(saved)}`,
        context: [`ユーザーが未決事項 ${shown} を開き直しました。`],
      }
    }

    return { text: USAGE }
  }).catch(() => ({ text: '台帳の操作に失敗しました。' }))

  // /q のサブコマンドと ID を入力補完に出す。トークンは空にならないので、最低 1 文字打つと出る
  on('prompt.autocomplete', async ($, e, next) => {
    const offered = await next(e)
    const before = e.text.slice(0, e.start)

    if (!before.trimStart().startsWith(`/${COMMAND} `)) return offered

    const mine = suggest(await read($, ledgerAtom), before, e.token)

    return mine.length === 0 ? offered : { suggestions: [...offered.suggestions, ...mine] }
  })

  // 入力欄の上の帯: 開いている項目と記録漏れの警告
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const ledger = await read($, ledgerAtom)
    const warning = await read($, warningAtom)
    const open = openItems(ledger)

    if (e.props.hasSurvey || (open.length === 0 && warning === null)) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const shown = open.slice(0, BAND_ITEMS)

    return (
      <Box flexDirection="column">
        {open.length > 0 && (
          <Text>
            <Text bold>未決 {open.length}</Text>
            {open.length > BAND_ITEMS && <Text dimColor> (+{open.length - BAND_ITEMS} 件、/q で一覧)</Text>}
          </Text>
        )}
        {shown.map(item => (
          <Text key={item.id} wrap="truncate">
            <Text color={item.isBlocking ? 'warning' : undefined}>{item.isBlocking ? '■' : '□'}</Text>{' '}
            <Text color={ID_COLOR}>{item.id}</Text> {item.text}
            <Text dimColor> ({LABEL[item.kind]}・{age(ledger, item)})</Text>
          </Text>
        ))}
        {warning !== null && (
          <Box flexDirection="row">
            <Text color="warning" wrap="truncate">
              記録漏れの可能性: 「{warning.phrases.join('」「')}」{' '}
            </Text>
            <Button key="record" label="記録する" onPress={() => askToRecord($, warning)} />
            <Button key="dismiss" label="閉じる" onPress={() => update($, warningAtom, () => null)} />
          </Box>
        )}
      </Box>
    )
  })

  // ペイン: 開いている項目と、解決済みの履歴
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const ledger = await read($, ledgerAtom)
    const open = openItems(ledger)
    const allResolved = resolvedItems(ledger)
    const resolved = allResolved.slice(0, PANE_RESOLVED)

    // 見出し: 太字の名前と件数、下に区切り線
    const heading = (name: string, count: number) => (
      <Box flexDirection="column">
        <Text>
          <Text bold>{name}</Text>
          <Text dimColor> {count} 件</Text>
        </Text>
        <Text dimColor wrap="truncate">{'─'.repeat(PANE_COLUMNS)}</Text>
      </Box>
    )

    // 印の後ろに本文を置き、折り返した行も本文の位置に揃える
    const hanging = (mark: string, body: JSX.Element, color?: 'warning' | 'success') => (
      <Box flexDirection="row">
        <Box width={2} flexShrink={0}>
          <Text color={color} dimColor={color === undefined}>{mark}</Text>
        </Box>
        <Box flexShrink={1}>{body}</Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" gap={1}>
          {heading('未決', open.length)}
          {open.length === 0 && <Text dimColor>なし</Text>}
          {open.map(item => (
            <Box key={item.id} flexDirection="column">
              {hanging(
                item.isBlocking ? '■' : '□',
                <Text>
                  <Text bold color={ID_COLOR}>{item.id}</Text>
                  <Text dimColor>
                    {'  '}
                    {LABEL[item.kind]}・{age(ledger, item)}
                  </Text>
                  {item.isBlocking && <Text color="warning"> blocking</Text>}
                </Text>,
                item.isBlocking ? 'warning' : undefined,
              )}
              {hanging('', <Text>{item.text}</Text>)}
            </Box>
          ))}
        </Box>

        <Box flexDirection="column" gap={1}>
          {heading('解決済み', allResolved.length)}
          {resolved.length === 0 && <Text dimColor>なし</Text>}
          {resolved.map(item => (
            <Box key={item.id} flexDirection="column">
              {hanging(
                '✓',
                <Text>
                  <Text bold color={ID_COLOR}>{item.id}</Text>
                  <Text dimColor>
                    {'  '}
                    {LABEL[item.kind]}
                    {item.resolvedBy === undefined ? '' : `・${RESOLVER_LABEL[item.resolvedBy]}`}
                  </Text>
                </Text>,
                'success',
              )}
              {hanging('', <Text dimColor>{item.text}</Text>)}
              {item.resolution !== undefined && hanging('→', <Text>{item.resolution}</Text>)}
            </Box>
          ))}
          {allResolved.length > resolved.length && (
            <Text dimColor>ほか {allResolved.length - resolved.length} 件</Text>
          )}
        </Box>
      </Box>
    )
  })
}
