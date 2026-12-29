import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { EMPTY, grouped, normalizeId, parseOp, splitGroup, splitIds, suggest, withAdded, withUpdated } from '../hooks/register'
import type { Backlog } from '../types'

const TOOL = 'mcp__backlog__items'
const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// エンジンが組み立てる入力のうち、テストで変えない部分
const COMPOSE = { model: 'opus', promptModel: 'opus', surfaces: ['terminal'], outputStyle: null, traits: [] } as const
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

const BAND = {
  plugin: 'backlog',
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
  plugin: 'backlog',
  component: 'Pane',
  requestId: 'backlog',
  props: {
    title: 'Backlog',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ITEMS = [
  { group: 'リファクタリング', text: '重複した検証をまとめる', priority: 'low', location: 'src/a.ts:10' },
  { group: '不具合', text: '空配列で落ちる', priority: 'medium', detail: '長さを見ずに先頭を読む' },
  { group: '不具合', text: '認証が抜けている', priority: 'high' },
]

// エンジンの代わりに、プラグインの下で答えるフック
const world = (on: On): { opened: string[] } => {
  const state = { opened: [] as string[] }

  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__backlog__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    state.opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  return state
}

const bandText = async ($: Engine, surface: (typeof SURFACES)[number] = 'terminal') => {
  const ui = await $.ui.mount({ ...BAND, surface })
  const text = (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()

  return text ?? ''
}

const paneText = async ($: Engine, surface: (typeof SURFACES)[number]) => {
  const ui = await $.ui.mount({ ...PANE, surface })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()

  return text
}

test('まとめて登録した項目が、すべての面の帯とペインに出る', async ($, on) => {
  world(on)
  await $.session.start(START)
  expect(await bandText($)).toBe('engine')

  const added = await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })

  expect(String(added.result)).toContain('3 件を登録しました。')
  expect(String(added.result)).toContain('- B3 認証が抜けている')

  for (const surface of SURFACES) {
    const band = await bandText($, surface)
    const pane = await paneText($, surface)

    expect(band).toContain('リスト 3')
    expect(band).toContain('リファクタリング 1・不具合 2')
    expect(pane).toContain('不具合 2 件')
    expect(pane).toContain('src/a.ts:10')
    expect(pane).toContain('長さを見ずに先頭を読む')
    // 見出しの中は重要度順
    expect(pane.indexOf('認証が抜けている')).toBeLessThan(pane.indexOf('空配列で落ちる'))
  }
})

test('並行して登録しても ID が重ならない', async ($, on) => {
  world(on)
  await $.session.start(START)

  await Promise.all(ITEMS.map(item => $.tool.call({ tool: TOOL, op: 'add', items: [item] })))
  const listed = String((await $.tool.call({ tool: TOOL, op: 'list' })).result)

  for (const id of ['B1', 'B2', 'B3']) expect(listed).toContain(`- ${id} [`)
})

test('update で状態を変えると、帯とペインに反映される', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })

  await $.tool.call({ tool: TOOL, op: 'update', ids: ['b3'], status: 'doing' })
  expect(await bandText($)).toContain('対応中 B3')

  await $.tool.call({ tool: TOOL, op: 'update', ids: ['B1', 'B2'], status: 'skipped', note: '影響が小さい' })
  expect(await bandText($)).toContain('リスト 1')

  const pane = await paneText($, 'desktop')

  expect(pane).toContain('完了・見送り 2 件')
  expect(pane).toContain('→ 影響が小さい')

  await $.tool.call({ tool: TOOL, op: 'update', ids: ['B3'], status: 'done' })
  expect(await bandText($)).toBe('engine')
})

test('誤った操作はエラーとして返り、リストは変わらない', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })

  const bad = [
    { op: 'update', ids: ['B1', 'B9'], status: 'done' },
    { op: 'update', ids: ['B1'], status: 'skipped' },
    { op: 'add', items: [{ group: '不具合', text: '正しい' }, { group: '不具合' }] },
  ]

  for (const input of bad) {
    const answer = await $.tool.call({ tool: TOOL, ...input })

    expect(answer.isError === true || answer.deny !== undefined).toBe(true)
  }

  expect(String((await $.tool.call({ tool: TOOL, op: 'list' })).result)).toContain('未着手 3\n')
})

test('/b で一覧とペイン、サブコマンドで操作し、モデルにも伝える', async ($, on) => {
  const state = world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })
  const run = (args: string) => $.command.run({ ...RUN, command: 'b', args })

  expect((await run('')).text).toContain('- B1 [未着手・重要度低] 重複した検証をまとめる (src/a.ts:10)')
  expect(state.opened).toEqual(['backlog'])

  const skipped = await run('skip b1,b2 今回は対象外')

  expect(skipped.text).toBe('B1, B2 を見送りにしました。(今回は対象外)')
  expect(skipped.context).toEqual(['ユーザーがリスト(backlog)の B1, B2 を見送りにしました(今回は対象外)。'])

  expect((await run('add CSV 出力')).text).toBe('B4 を「その他」に追加しました。')
  await run('edit B4 CSV と JSON の出力')
  await run('adopt B4')
  // 状態を戻すと、見送りの理由は消える
  await run('reopen B1')

  const listed = (await run('')).text ?? ''

  expect(listed).toContain('- B4 [採用] CSV と JSON の出力')
  expect(listed).toContain('- B1 [未着手・重要度低] 重複した検証をまとめる (src/a.ts:10)\n')
  expect(listed).toContain('- B2 [見送り・重要度中] 空配列で落ちる → 今回は対象外')

  expect((await run('done B9')).text).toBe('B9 はリストにありません')
  // ID は数字だけでもよい
  expect((await run('done 9')).text).toBe('B9 はリストにありません')
  expect((await run('start 1,4')).text).toBe('B1, B4 を対応中にしました。')
  expect((await run('done')).text).toContain('/b done <ID,...>')
  expect((await run('constructor B1')).text).toContain('/b done <ID,...>')
})

test('/b で見出しと重要度を変え、項目を消す', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })
  const run = (args: string) => $.command.run({ ...RUN, command: 'b', args })

  expect((await run('add #機能案 CSV 出力')).text).toBe('B4 を「機能案」に追加しました。')
  expect((await run('group 1,4 改善 提案')).text).toBe('B1, B4 の見出しを「改善 提案」に変えました。')
  expect((await run('priority 4 高')).context).toEqual(['ユーザーがリスト(backlog)の B4 の重要度を「高」に変えました。'])
  await run('priority 1 なし')

  const listed = (await run('')).text ?? ''

  expect(listed).toContain('改善 提案:\n- B4 [未着手・重要度高] CSV 出力\n- B1 [未着手] 重複した検証をまとめる')

  // 値の誤りや余分な語があれば、何も変えない
  for (const args of ['priority 1 最高', 'group 1', 'delete 1 2', 'delete']) {
    expect((await run(args)).text).toContain('/b delete <ID,...>')
  }
  expect((await run('delete 1,9')).text).toBe('B9 はリストにありません')
  expect((await run('')).text).toBe(listed)

  const deleted = await run('delete 1,4')

  expect(deleted.text).toContain('- B1 [未着手] 重複した検証をまとめる')
  expect(deleted.context).toEqual(['ユーザーがリスト(backlog)から B1, B4 を消しました。'])
  expect(await bandText($)).toContain('リスト 2')

  // 消した ID は使い回さない
  expect((await run('add 次')).text).toContain('B5 を')
})

test('ツールの delete は項目を消し、見つからない ID があれば何も消さない', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })

  const missing = await $.tool.call({ tool: TOOL, op: 'delete', ids: ['B1', 'B9'] })

  expect(missing.isError === true || missing.deny !== undefined).toBe(true)
  expect(await bandText($)).toContain('リスト 3')

  const deleted = String((await $.tool.call({ tool: TOOL, op: 'delete', ids: ['1', 'B2'] })).result)

  expect(deleted).toContain('- B1 [')
  expect(deleted).toContain('- B2 [')
  expect(await bandText($)).toContain('リスト 1')
})

test('/clear でリストが空になり、番号も最初に戻る。ほかの終わり方では残る', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })
  const end = (reason: 'clear' | 'other') => $.session.end({ reason, sessionId: 's1', resume: { id: 's1' } })

  await end('other')
  expect(await bandText($)).toContain('リスト 3')

  await end('clear')
  expect(await bandText($)).toBe('engine')
  expect(String((await $.tool.call({ tool: TOOL, op: 'list' })).result)).toBe('リストは空です。')
  expect(String((await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })).result)).toContain('- B1 重複した')
})

test('システムプロンプトに規則と件数を足し、ツールがなければ足さない', async ($, on) => {
  world(on)
  await $.session.start(START)
  await $.tool.call({ tool: TOOL, op: 'add', items: ITEMS })

  const composed = await $.prompt.compose({ ...COMPOSE, tools: ['Bash', TOOL] })

  expect(composed.sections.at(-1)?.id).toBe('backlog:rules')
  expect(composed.sections.at(-1)?.text).toContain('未着手 3')

  const without = await $.prompt.compose({ ...COMPOSE, tools: ['Bash'] })

  expect(without.sections.map(section => section.id)).toEqual(['intro'])
})

test('純粋関数: 入力の検証、並び順、ID の切り出し', () => {
  expect(parseOp({ op: 'add', items: [{ text: ' x ' }] })).toEqual({
    op: 'add',
    items: [{ group: 'その他', text: 'x' }],
  })
  expect(typeof parseOp({ op: 'add', items: [] })).toBe('string')
  expect(typeof parseOp({ op: 'add', items: [{ text: 'x', priority: '高' }] })).toBe('string')
  expect(typeof parseOp({ op: 'update', ids: ['B1'] })).toBe('string')
  expect(typeof parseOp({ op: 'update', ids: ['B1', 'B2'], text: 'x' })).toBe('string')
  expect(typeof parseOp({ op: 'drop' })).toBe('string')
  expect(typeof parseOp({ op: 'delete', ids: [] })).toBe('string')

  expect(splitGroup(['#機能案', 'CSV', '出力'])).toEqual({ group: '機能案', text: 'CSV 出力' })
  expect(splitGroup(['#12', 'の対応'])).toEqual({ group: 'その他', text: '#12 の対応' })

  // 重要度の指定がないものは最後
  const { added } = withAdded(EMPTY, [
    { group: 'a', text: '1' },
    { group: 'a', text: '2', priority: 'low' },
  ])

  expect(grouped(added)[0]?.entries.map(entry => entry.id)).toEqual(['B2', 'B1'])
  // ID は 1 語目だけ。2 語目以降は ID に見えても理由として扱う
  expect(splitIds(['b1,B2', 'B3', 'と重複'])).toEqual({ ids: ['B1', 'B2'], rest: 'B3 と重複' })
  expect(splitIds(['3,b5', '理由'])).toEqual({ ids: ['B3', 'B5'], rest: '理由' })
  expect(normalizeId(' 3 ')).toBe('B3')
  expect(parseOp({ op: 'update', ids: ['4'], status: 'done' })).toEqual({
    op: 'update',
    ids: ['B4'],
    change: { status: 'done' },
  })
  expect(splitIds(['B1,', 'B2']).ids).toEqual([])
  expect(splitIds(['B1、B2']).ids).toEqual([])
})

test('/b の入力補完: サブコマンドと、状態に合う ID', () => {
  const { backlog } = withAdded(EMPTY, [
    { group: 'a', text: '一つ目' },
    { group: 'a', text: '二つ目' },
    { group: 'a', text: '三つ目' },
  ])
  const list = withUpdated(backlog, ['B1'], { status: 'done' }) as Backlog
  const texts = (before: string, token: string) => suggest(list, before, token).map(s => s.text)

  expect(texts('/b ', 's')).toEqual(['start', 'skip'])
  expect(texts('/b done ', 'b')).toEqual(['B2', 'B3'])
  // 続けて指定するときは、指定済みの ID を除く
  expect(texts('/b done B2 ', 'b')).toEqual([])
  expect(texts('/b done ', 'B2,b')).toEqual(['B2,B3'])
  // 数字だけでも候補に出し、B 付きの ID にそろえる
  expect(texts('/b done ', '3')).toEqual(['B3'])
  expect(texts('/b done ', '2,3')).toEqual(['B2,B3'])
  expect(texts('/b done ', '1')).toEqual([])
  expect(texts('/b edit ', 'B2,b')).toEqual([])
  expect(texts('/b reopen ', 'b')).toEqual(['B1'])
  expect(texts('/b edit ', 'b')).toEqual(['B2', 'B3'])
  expect(texts('/b edit B2 ', 'b')).toEqual([])
  expect(texts('/b add ', 'b')).toEqual([])
  // delete には完了した項目も出す
  expect(texts('/b delete ', 'b')).toEqual(['B1', 'B2', 'B3'])
  expect(texts('/b group ', 'b')).toEqual(['B2', 'B3'])
  // ID の次の語には、既存の見出しと重要度
  expect(suggest({ ...list, entries: [{ id: 'B1', group: '機能案', text: 'x', status: 'todo' }] }, '/b group 1 ', '機')).toEqual([{ text: '機能案' }])
  expect(texts('/b priority 2,3 ', 'な')).toEqual(['なし'])
  expect(texts('/bb ', 'a')).toEqual([])
})
