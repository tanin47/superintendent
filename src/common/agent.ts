export type Agent = 'claude-code' | 'codex'

export interface AgentStatus {
  needsPermission: boolean
  installed: boolean
  version: string | null
  loggedIn: boolean
}

export interface AgentModel {
  value: string
  displayName: string
  description: string
  resolvedModel: string | null
  effortLevels: string[]
  supportsFastMode: boolean
  isDefault: boolean
}

export interface AgentUsageLimit {
  kind: string
  label: string | null
  scope: string | null
  percent: number
  severity: string
  resetsAt: string | null
}

export interface AgentAccount {
  email: string | null
  organization: string | null
  authMethod: string | null
}

export interface AgentUsage {
  account: AgentAccount | null
  plan: string | null
  available: boolean
  limits: AgentUsageLimit[]
  extraUsage: {enabled: boolean, used: number | null, currency: string | null} | null
}

export interface AgentChatOptions {
  model: string
  effort: string | null
  fastMode: boolean
}

export type AgentChatEvent =
  | {type: 'message', data: Record<string, unknown>}
  | {type: 'notification', method: string, params: Record<string, unknown>}
  | {type: 'exit', code: number | null, error: string | null}
