export interface ClaudeCodeStatus {
  supported: boolean
  installed: boolean
  version: string | null
  loggedIn: boolean
}

export interface ClaudeModel {
  value: string
  displayName: string
  description: string
  resolvedModel: string | null
  effortLevels: string[]
  supportsFastMode: boolean
}

export interface ClaudeUsageLimit {
  kind: string
  scope: string | null
  percent: number
  severity: string
  resetsAt: string | null
}

export interface ClaudeAccount {
  email: string | null
  organization: string | null
  authMethod: string | null
}

export interface ClaudeUsage {
  account: ClaudeAccount | null
  plan: string | null
  available: boolean
  limits: ClaudeUsageLimit[]
  extraUsage: {enabled: boolean, used: number | null, currency: string | null} | null
}

export interface ClaudeChatOptions {
  model: string
  effort: string | null
  fastMode: boolean
}

export type ClaudeChatMessage = {type: 'message', data: Record<string, unknown>}

export type ClaudeChatExit = {type: 'exit', code: number | null, error: string | null}

export type ClaudeChatEvent = ClaudeChatMessage | ClaudeChatExit
