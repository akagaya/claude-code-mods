export type Line = {
  ctx: string[]
  skills: string[]
  servers: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'context-line': { line: Line }
  }
}
