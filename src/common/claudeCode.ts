export interface ClaudeCodeStatus {
  supported: boolean
  installed: boolean
  version: string | null
  loggedIn: boolean
}

export type ClaudeChatMessage = {type: 'message', data: Record<string, unknown>}

export type ClaudeChatExit = {type: 'exit', code: number | null, error: string | null}

export type ClaudeChatEvent = ClaudeChatMessage | ClaudeChatExit
