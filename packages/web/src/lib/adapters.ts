export interface AdapterInfoDto {
  id: string;
  binary: string;
  available: boolean;
  version: string | null;
  installHint: string | null;
}

export interface AdaptersResponse {
  adapters: AdapterInfoDto[];
}

export const BUILTIN_AGENT_ID = "builtin";

export interface SelectedAdapters {
  available: AdapterInfoDto[];
  unavailable: AdapterInfoDto[];
}

export function selectAdapters(adapters: AdapterInfoDto[]): SelectedAdapters {
  const available: AdapterInfoDto[] = [];
  const unavailable: AdapterInfoDto[] = [];
  for (const adapter of adapters) {
    if (adapter.available) {
      available.push(adapter);
    } else {
      unavailable.push(adapter);
    }
  }
  return { available, unavailable };
}

export function shouldShowIsolationWarning(
  ack: boolean | undefined,
  agentId: string | null,
): boolean {
  if (agentId === null || agentId.length === 0 || agentId === BUILTIN_AGENT_ID) return false;
  return ack !== true;
}

export function formatAdapterLabel(adapter: AdapterInfoDto): string {
  if (!adapter.available) return `${adapter.id} (not installed)`;
  return adapter.version !== null
    ? `${adapter.id} (detected, v${adapter.version})`
    : `${adapter.id} (detected)`;
}
