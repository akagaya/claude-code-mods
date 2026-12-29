// 未着手 / 採用(やると決めたが未着手) / 対応中 / 完了 / 見送り
export type Status = 'todo' | 'adopted' | 'doing' | 'done' | 'skipped'

export type Priority = 'high' | 'medium' | 'low'

export type Entry = {
  id: string
  // 自由記述の見出し。同じ見出しの項目をまとめて表示する
  group: string
  text: string
  status: Status
  priority?: Priority
  // file:line など
  location?: string
  // 案の理由や前提などの補足
  detail?: string
  // 見送りの理由、完了時のメモなど、状態を変えたときの補足
  note?: string
}

export type Backlog = {
  // 次に振る番号(B1, B2, ...)
  next: number
  entries: Entry[]
}

declare module 'claude-code' {
  interface PluginState {
    backlog: { backlog: Shaped<Backlog> }
  }
}
