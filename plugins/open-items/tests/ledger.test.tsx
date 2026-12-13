import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PromptAutocompleteInput, PromptAutocompleteResult } from 'claude-code'

import { detectPhrases, EMPTY, normalizeId, parseOp, suggest, withAdded, withResolved } from '../hooks/register'

const TOOL = 'mcp__open-items__ledger'
const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// エンジンが組み立てる入力のうち、テストで変えない部分
const COMPOSE = { model: 'opus', promptModel: 'opus', surfaces: ['terminal'], outputStyle: null, traits: [] } as const
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

const BAND = {
  plugin: 'open-items',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'open-items',
  component: 'Pane',
  requestId: 'open-items',
  props: {
    title: 'Open items',
    isFocused: false,
    bodyColumns: 44,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

// エンジンの代わりに、プラグインの下で答えるフック
const world = (on: On): { opened: string[] } => {
  const state = { opened: [] as string[] }

  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 'test' }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__open-items__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    state.opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  on('prompt.autocomplete', () => ({ suggestions: [{ text: 'engine' }] }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  return state
}

let turns = 0

const turn = async (
  $: Engine,
  answer: string,
  during?: () => Promise<unknown>,
  prompt = '',
): Promise<void> => {
  turns += 1
  const turnId = `t${turns}`

  await $.turn.start({ text: prompt, turnId })
  await during?.()
  await $.turn.complete({ answer, durationMs: 0, isAborted: false, turnId, reason: 'answer' })
}

const bandText = async ($: Engine, surface: (typeof SURFACES)[number]) => {
  const ui = await $.ui.mount({ ...BAND, surface })
  const text = (await ui.find({ type: 'Box' }))?.text ?? (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()

  return text ?? ''
}

test('add で記録した項目が、すべての面の帯に出る', async ($, on) => {
  world(on)
  await $.session.start(START)

  await turn($, '', async () => {
    const added = await $.tool.call({
      tool: TOOL,
      op: 'add',
      kind: 'question',
      text: 'A〜Dのどれで進めるか',
      blocking: true,
    })

    expect(String(added.result)).toContain('Q1 を記録しました。')
    expect(String(added.result)).toContain('Q1 [質問・blocking] A〜Dのどれで進めるか')
  })

  for (const surface of SURFACES) {
    const text = await bandText($, surface)

    expect(text).toContain('未決 1')
    expect(text).toContain('Q1 A〜Dのどれで進めるか')
  }
})

test('別の質問で返されて resolve されなければ、次のターンも残る', async ($, on) => {
  world(on)
  await $.session.start(START)

  await turn($, 'A〜Dのどれにしますか', () =>
    $.tool.call({ tool: TOOL, op: 'add', kind: 'question', text: 'A〜Dのどれで進めるか', blocking: true }),
  )
  // ユーザーがピンポイントの質問で返し、Claude はそれに答えただけ
  await turn($, 'Bの場合、キャッシュは共有されます。')

  const text = await bandText($, 'terminal')

  expect(text).toContain('Q1 A〜Dのどれで進めるか')
  expect(text).toContain('1ターン前')
})

test('resolve すると帯から消え、ペインの解決済みに移る', async ($, on) => {
  world(on)
  await $.session.start(START)

  await $.tool.call({ tool: TOOL, op: 'add', kind: 'assumption', text: '出力先を /tmp と仮定' })
  const resolved = await $.tool.call({
    tool: TOOL,
    op: 'resolve',
    id: 'q1',
    resolution: 'ユーザーが /var/log を指定',
    by: 'user',
  })

  expect(String(resolved.result)).toContain('Q1 を閉じました。')
  expect(await bandText($, 'terminal')).toBe('engine')

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''

  expect(text).toContain('未決 0 件')
  expect(text).toContain('解決済み 1 件')
  expect(text).toContain('Q1  仮定・ユーザー回答')
  expect(text).toContain('ユーザーが /var/log を指定')
  await ui.unmount()
})

test('誤った操作はエラーとして返る', async ($, on) => {
  world(on)
  await $.session.start(START)

  const missing = await $.tool.call({ tool: TOOL, op: 'resolve', id: 'Q9', resolution: 'x' })
  const noText = await $.tool.call({ tool: TOOL, op: 'add', kind: 'question' })

  expect(missing.isError === true || missing.deny !== undefined).toBe(true)
  expect(noText.isError === true || noText.deny !== undefined).toBe(true)
})

test('「確認が必要」と書いて add しなかったターンは警告を出し、add したターンは出さない', async ($, on) => {
  world(on)
  await $.session.start(START)

  await turn($, '出力先は確認が必要ですが、/tmp で進めます。')
  expect(await bandText($, 'mobile')).toContain('記録漏れの可能性: 「確認が必要」')

  await turn($, '出力先は確認が必要ですが、/tmp で進めます。', () =>
    $.tool.call({ tool: TOOL, op: 'add', kind: 'assumption', text: '出力先を /tmp と仮定' }),
  )
  expect(await bandText($, 'mobile')).not.toContain('記録漏れの可能性')
})

test('警告の「記録する」で警告を消し、記録の依頼を Claude に送る', async ($, on) => {
  world(on)
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })
  await $.session.start(START)

  await turn($, '出力先は確認が必要ですが、推測で /tmp にします。')

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'record' })
  await ui.unmount()

  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('「確認が必要」「推測で」')
  expect(submitted[0]).toContain(`${TOOL} の add で記録してください`)
  expect(await bandText($, 'desktop')).not.toContain('記録漏れの可能性')
})

test('「記録する」の依頼で始まったターンは、表現に触れても警告を出さない', async ($, on) => {
  world(on)
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })
  await $.session.start(START)

  await turn($, '表示が変わらなければ教えてください。')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'record' })
  await ui.unmount()

  // エンジンが付ける前置きがあっても依頼と分かる
  await turn($, '「教えてください」は回答済みの質問なので、記録しません。', undefined, `The open-items plugin sent a message:\n${submitted[0]}`)
  expect(await bandText($, 'desktop')).not.toContain('記録漏れの可能性')

  // 次の普通のターンでは、また判定する
  await turn($, '残りは教えてください。')
  expect(await bandText($, 'desktop')).toContain('記録漏れの可能性: 「教えてください」')
})

test('システムプロンプトの末尾に規則と開いている項目を足す', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', kind: 'unverified', text: 'API が冪等かは未確認' })

  const composed = await $.prompt.compose({ ...COMPOSE, tools: ['Bash', TOOL] })
  const last = composed.sections.at(-1)

  expect(last?.id).toBe('open-items:rules')
  expect(last?.scope).toBe('session')
  expect(last?.text).toContain('Q1 [未検証] API が冪等かは未確認')
  expect(last?.text).toContain('インラインコード')

  // ツールが渡されないリクエストには足さない
  const without = await $.prompt.compose({ ...COMPOSE, tools: ['Bash'] })

  expect(without.sections.map(section => section.id)).toEqual(['intro'])
})

test('最初の add でペインを開き、2 件目以降では開かない。/clear の後は再び最初の add で開く', async ($, on) => {
  const state = world(on)
  await $.session.start(START)

  expect(state.opened).toEqual([])

  await $.tool.call({ tool: TOOL, op: 'add', kind: 'question', text: 'A〜Dのどれで進めるか' })

  expect(state.opened).toEqual(['open-items'])

  await $.tool.call({ tool: TOOL, op: 'add', kind: 'assumption', text: '出力先を /tmp と仮定' })
  await $.command.run({ ...RUN, command: 'q', args: 'add 手動の項目' })

  expect(state.opened).toEqual(['open-items'])

  await $.session.end({ reason: 'clear' })
  await $.command.run({ ...RUN, command: 'q', args: 'add 手動の項目' })

  expect(state.opened).toEqual(['open-items', 'open-items'])
})

test('/q で一覧とペイン、/q close で手動で閉じ、モデルにも伝える', async ($, on) => {
  const state = world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', kind: 'assumption', text: '出力先を /tmp と仮定' })

  state.opened.length = 0
  const listed = await $.command.run({ ...RUN, command: 'q', args: '' })

  expect(state.opened).toEqual(['open-items'])
  expect(listed.text).toContain('Q1 [仮定] 出力先を /tmp と仮定')

  const closed = await $.command.run({ ...RUN, command: 'q', args: 'close q1 もう不要' })

  expect(closed.text).toContain('Q1 を閉じました。')
  expect(closed.context).toEqual(['ユーザーが未決事項 Q1 を手動で閉じました(もう不要)。'])
  expect(await bandText($, 'terminal')).toBe('engine')

  // /q は解決済みも新しい順に出す
  const relisted = await $.command.run({ ...RUN, command: 'q', args: '' })

  expect(relisted.text).toContain('開いている項目はありません。')
  expect(relisted.text).toContain('解決済み 1 件:')
  expect(relisted.text).toContain('- Q1 [仮定] 出力先を /tmp と仮定 → もう不要(手動)')

  const added = await $.command.run({ ...RUN, command: 'q', args: 'add 命名規則を決める' })

  expect(added.text).toContain('Q2 [分類不可] 命名規則を決める')

  // ID は数字だけでもよい
  const byNumber = await $.command.run({ ...RUN, command: 'q', args: 'close 2 決めた' })

  expect(byNumber.text).toContain('Q2 を閉じました。')

  const reopened = await $.command.run({ ...RUN, command: 'q', args: 'reopen 2' })

  expect(reopened.text).toContain('Q2 を開き直しました。')

  const missing = await $.command.run({ ...RUN, command: 'q', args: 'close 9' })

  expect(missing.text).toBe('Q9 は台帳にありません')
})

test('純粋関数: 入力の検証と記録漏れの検出', () => {
  expect(parseOp({ op: 'add', text: 'x' })).toEqual({
    op: 'add',
    kind: 'unclassified',
    text: 'x',
    isBlocking: false,
  })
  expect(typeof parseOp({ op: 'add', kind: 'other', text: 'x' })).toBe('string')
  expect(typeof parseOp({ op: 'drop' })).toBe('string')

  const { ledger } = withAdded(EMPTY, 'question', 'x', false)

  expect(typeof withResolved(ledger, 'Q1', 'done', 'user')).toBe('object')
  expect(typeof withResolved(ledger, 'Q2', 'done', 'user')).toBe('string')
  expect(typeof withResolved(ledger, '1', 'done', 'user')).toBe('object')
  expect(normalizeId(' 3 ')).toBe('Q3')
  expect(normalizeId('q12')).toBe('Q12')
  expect(parseOp({ op: 'reopen', id: '4' })).toEqual({ op: 'reopen', id: 'Q4' })

  // コードの中の表現は数えない
  expect(detectPhrases('```\n// 要確認\n```\n`未検証` は無関係')).toEqual([])
  expect(detectPhrases('A〜Dのどれで進めますか? Let me know.')).toEqual(['どれで進め', 'let me know'])
  // 「」の引用は数え、インラインコードの引用は数えない
  expect(detectPhrases('「教えてください」に反応しました')).toEqual(['教えてください'])
  expect(detectPhrases('`教えてください` に反応しました')).toEqual([])
})

test('/q の入力補完: サブコマンドと、close / reopen の後の ID', () => {
  const two = withAdded(withAdded(EMPTY, 'question', '一つ目', false).ledger, 'assumption', '二つ目', false).ledger
  const ledger = withResolved(two, 'Q1', 'done', 'user') as typeof two

  expect(suggest(ledger, '/q ', 'c').map(s => s.text)).toEqual(['close'])
  expect(suggest(ledger, '/q ', 'R').map(s => s.text)).toEqual(['reopen'])
  // 打ち切ったサブコマンドは出さない
  expect(suggest(ledger, '/q ', 'add')).toEqual([])
  // close には開いている項目、reopen には解決済みの項目
  expect(suggest(ledger, '/q close ', 'q')).toEqual([{ text: 'Q2', description: '二つ目' }])
  expect(suggest(ledger, '/q reopen ', 'Q')).toEqual([{ text: 'Q1', description: '一つ目' }])
  // 数字だけでも ID の候補に出す
  expect(suggest(ledger, '/q close ', '2')).toEqual([{ text: 'Q2', description: '二つ目' }])
  expect(suggest(ledger, '/q close ', '1')).toEqual([])
  // /q 以外や、3 語目以降には出さない
  expect(suggest(ledger, '/qq ', 'a')).toEqual([])
  expect(suggest(ledger, '/q add ', 'a')).toEqual([])
  expect(suggest(ledger, '/q close Q2 ', 'm')).toEqual([])
})

test('/q の入力補完はエンジンの候補の後ろに足し、ほかの入力では触らない', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', kind: 'question', text: 'A〜Dのどれで進めるか' })

  // テスト用 $ の型に prompt.autocomplete が載っていない(実行時にはある)ので、ここだけ型を足す
  type Autocomplete = (input: PromptAutocompleteInput) => Promise<PromptAutocompleteResult>
  const autocomplete = ($.prompt as unknown as { autocomplete: Autocomplete }).autocomplete

  const ids = await autocomplete({ text: '/q close Q', cursor: 10, token: 'Q', start: 9 })

  expect(ids.suggestions).toEqual([{ text: 'engine' }, { text: 'Q1', description: 'A〜Dのどれで進めるか' }])

  const other = await autocomplete({ text: 'hello c', cursor: 7, token: 'c', start: 6 })

  expect(other.suggestions).toEqual([{ text: 'engine' }])
})
