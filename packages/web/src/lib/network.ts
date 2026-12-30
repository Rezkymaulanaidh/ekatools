import type { ServerNetworkInfo } from "@ekatools/shared";

export interface NetworkBadge {
  label: string;
  title: string;
  privateNetwork: boolean;
}

export function networkBadge(
  network?: Pick<ServerNetworkInfo, "host" | "mode"> | null,
): NetworkBadge {
  if (network?.mode === "private") {
    return {
      label: `Private network · ${network.host}`,
      title: `Private network · ${network.host} · trusted Wi-Fi or hotspot only`,
      privateNetwork: true,
    };
  }
  const host = network?.host ?? "127.0.0.1";
  return {
    label: `Loopback · ${host}`,
    title: `Loopback · ${host}`,
    privateNetwork: false,
  };
}
