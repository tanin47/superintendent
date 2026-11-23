import type { McpStatus } from '../common/mcp';

export const mcp = $state<{ status: McpStatus | null }>({ status: null });

export async function refreshMcpStatus(): Promise<void> {
  mcp.status = await window.electron.getMcpStatus();
}

export async function setMcpEnabled(enabled: boolean): Promise<void> {
  try {
    mcp.status = await window.electron.setMcpEnabled(enabled);
  } catch (error) {
    await refreshMcpStatus();
    throw error;
  }
}
