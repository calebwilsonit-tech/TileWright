export interface ExternalTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  kind: 'read' | 'act';
}

export type BridgeRequest =
  | { method: 'list' }
  | { method: 'call'; name: string; args: Record<string, unknown>; client: string };

export interface BridgeCall {
  id: string;
  request: BridgeRequest;
}

export const MCP_TIMEOUT_MS = 4 * 60_000;
