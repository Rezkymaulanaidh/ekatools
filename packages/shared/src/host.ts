import { EkaError } from "./errors";

export type StudioHostMode = "loopback" | "private";

export interface StudioHost {
  host: string;
  mode: StudioHostMode;
  loopback: boolean;
}

export interface NetworkInterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function classifyIpv4(octets: [number, number, number, number]): StudioHostMode | null {
  const [a, b] = octets;
  if (a === 127 && b === 0 && octets[2] === 0 && octets[3] === 1) return "loopback";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 169 && b === 254) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  return null;
}

function parseIpv6(raw: string): number[] | null {
  let host = raw;
  if (host.includes(".")) {
    const lastColon = host.lastIndexOf(":");
    if (lastColon === -1) return null;
    const ipv4 = parseIpv4(host.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const doubleIndex = host.indexOf("::");
  if (doubleIndex !== -1 && host.indexOf("::", doubleIndex + 2) !== -1) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part.length === 0) return [];
    const values: number[] = [];
    for (const piece of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
      values.push(Number.parseInt(piece, 16));
    }
    return values;
  };
  if (doubleIndex === -1) {
    const groups = parseGroups(host);
    return groups !== null && groups.length === 8 ? groups : null;
  }
  const left = parseGroups(host.slice(0, doubleIndex));
  const right = parseGroups(host.slice(doubleIndex + 2));
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function classifyIpv6(groups: number[]): StudioHostMode | null {
  const g0 = groups[0] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;
  const allZeroPrefix = groups.slice(0, 5).every((group) => group === 0);
  if (allZeroPrefix && g5 === 0 && g6 === 0 && g7 === 1) return "loopback";
  if (allZeroPrefix && g5 === 0xffff) {
    const ipv4: [number, number, number, number] = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
    return classifyIpv4(ipv4);
  }
  if ((g0 & 0xfe00) === 0xfc00) return "private";
  if ((g0 & 0xffc0) === 0xfe80) return "private";
  return null;
}

function normalizeHost(raw: string): string {
  let host = raw.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  return host;
}

export function classifyStudioHost(raw: string): StudioHost {
  const host = normalizeHost(raw);
  if (host.length === 0 || host.includes("%") || host.includes("/") || host.includes(" ")) {
    throw new EkaError("VALIDATION_ERROR", `Invalid studio host "${raw}"`, {
      details: { host: raw },
      remediation: "Use 127.0.0.1, localhost, or a private LAN IP address.",
    });
  }
  if (host === "localhost") return { host, mode: "loopback", loopback: true };
  const ipv4 = parseIpv4(host);
  const mode = ipv4 ? classifyIpv4(ipv4) : null;
  if (mode) return { host, mode, loopback: mode === "loopback" };
  const ipv6 = parseIpv6(host);
  const ipv6Mode = ipv6 ? classifyIpv6(ipv6) : null;
  if (ipv6Mode) return { host, mode: ipv6Mode, loopback: ipv6Mode === "loopback" };
  throw new EkaError("VALIDATION_ERROR", `Host "${raw}" is not a loopback or private LAN address`, {
    details: { host: raw },
    remediation:
      "Use 127.0.0.1, localhost, ::1, or a private LAN IP (for example 192.168.x.x). Public and wildcard binds are not allowed.",
  });
}

export function formatUrlHost(raw: string): string {
  const host = normalizeHost(raw);
  if (host.startsWith("[") && host.endsWith("]")) return host;
  return host.includes(":") ? `[${host}]` : host;
}

export function studioUrl(host: string, port: number): string {
  return `http://${formatUrlHost(host)}:${port}`;
}

export function whitelistedOrigins(studio: StudioHost, port: number): string[] {
  const origins = [studioUrl(studio.host, port)];
  if (studio.loopback) {
    for (const alias of ["127.0.0.1", "localhost", "::1"]) {
      const origin = studioUrl(alias, port);
      if (!origins.includes(origin)) origins.push(origin);
    }
  }
  return origins;
}

function isPrivateV4ForSelection(octets: [number, number, number, number]): number {
  const [a, b] = octets;
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 1;
  if (a === 100 && b >= 64 && b <= 127) return 2;
  return 0;
}

function selectionRank(iface: NetworkInterfaceAddress): { rank: number; address: string } | null {
  if (iface.internal) return null;
  const address = iface.address.split("%")[0]?.trim() ?? "";
  const ipv4 = parseIpv4(address);
  if (ipv4) {
    const rank = isPrivateV4ForSelection(ipv4);
    return rank > 0 ? { rank, address } : null;
  }
  const ipv6 = parseIpv6(address);
  if (!ipv6) return null;
  const g0 = ipv6[0] ?? 0;
  if ((g0 & 0xfe00) === 0xfc00) return { rank: 3, address };
  if ((g0 & 0xffc0) === 0xfe80) return { rank: 4, address };
  return null;
}

export function selectPrivateLanAddress(ifaces: NetworkInterfaceAddress[]): string | null {
  let best: { rank: number; address: string } | null = null;
  for (const iface of ifaces) {
    const candidate = selectionRank(iface);
    if (!candidate) continue;
    if (!best || candidate.rank < best.rank) best = candidate;
  }
  return best?.address ?? null;
}
