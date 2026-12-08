// 未決事項の種類
// question: ユーザーへの未回答の質問 / assumption: 確認しないまま置いた仮定
// unverified: 未検証の事実 / unclassified: どれにも当てはまらないもの
export type Kind = 'question' | 'assumption' | 'unverified' | 'unclassified'

// 誰が閉じたか: ユーザーの回答、Claude 自身の検証、/q close による手動
export type Resolver = 'user' | 'verified' | 'manual'

export type Item = {
  id: string
  kind: Kind
  text: string
  isBlocking: boolean
  // 記録したときのターン番号
  openedTurn: number
  isResolved: boolean
  resolution?: string
  resolvedBy?: Resolver
}

export type Ledger = {
  // 次に振る番号(Q1, Q2, ...)
  next: number
  // メインループのターン数
  turn: number
  items: Item[]
}

// 応答文に未決事項らしい表現があるのに、そのターンで記録されなかったとき
export type Warning = {
  phrases: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'open-items': { ledger: Shaped<Ledger>; warning: Warning | null }
  }
}
