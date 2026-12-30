import { describe, expect, it } from "vitest";
import { buildOpenOutput, formatOpenHuman, parseOpenHost } from "../src/commands/open";
import { resolveDaemonTarget } from "../src/lib/daemon";

const SERVER = {
  url: "http://192.168.1.20:4321",
  urls: [{ url: "http://192.168.1.20:4321", kind: "private" as const }],
  host: "192.168.1.20",
  mode: "private" as const,
  port: 4321,
  token: "tok+/=",
};

describe("parseOpenHost", () => {
  it("uses flag over env over default", () => {
    expect(parseOpenHost(undefined, {})).toBe("127.0.0.1");
    expect(parseOpenHost(undefined, { EKATOOLS_HOST: "192.168.1.20" })).toBe("192.168.1.20");
    expect(parseOpenHost("localhost", { EKATOOLS_HOST: "192.168.1.20" })).toBe("localhost");
    expect(parseOpenHost("lan", { EKATOOLS_HOST: "192.168.1.20" })).toBe("lan");
  });

  it("rejects public and wildcard hosts", () => {
    for (const host of ["8.8.8.8", "0.0.0.0", "evil.example"]) {
      expect(() => parseOpenHost(host, {})).toThrow(/loopback or private|not a loopback/i);
    }
  });
});

describe("open output", () => {
  it("builds JSON with token-bearing URLs and metadata", () => {
    const output = buildOpenOutput(SERVER);
    expect(output).toEqual({
      url: "http://192.168.1.20:4321/?token=tok%2B%2F%3D",
      urls: [{ url: "http://192.168.1.20:4321/?token=tok%2B%2F%3D", kind: "private" }],
      host: "192.168.1.20",
      mode: "private",
      port: 4321,
      token: "tok+/=",
    });
  });

  it("prints private-network warnings and a daemon URL hint", () => {
    const output = buildOpenOutput(SERVER);
    const human = formatOpenHuman(output);
    expect(human).toContain("eka studio ready at http://192.168.1.20:4321/?token=");
    expect(human).toContain("trusted Wi-Fi or hotspot");
    expect(human).toContain("EKA_DAEMON_URL=http://192.168.1.20:4321");
    expect(human).toContain("Do not port-forward");
  });

  it("does not print private warnings in loopback mode", () => {
    const human = formatOpenHuman(
      buildOpenOutput({
        url: "http://127.0.0.1:4321",
        urls: [{ url: "http://127.0.0.1:4321", kind: "local" }],
        host: "127.0.0.1",
        mode: "loopback",
        port: 4321,
        token: "tok",
      }),
    );
    expect(human).toBe("eka studio ready at http://127.0.0.1:4321/?token=tok");
  });
});

describe("resolveDaemonTarget host support", () => {
  it("uses EKA_DAEMON_URL before host and port", () => {
    const target = resolveDaemonTarget({
      EKA_SESSION_TOKEN: "tok",
      EKA_DAEMON_URL: "http://10.0.0.5:5000/",
      EKA_DAEMON_HOST: "192.168.1.20",
      EKA_DAEMON_PORT: "6000",
    });
    expect(target?.baseUrl).toBe("http://10.0.0.5:5000");
  });

  it("builds IPv4, IPv6 and EKATOOLS_HOST fallback URLs", () => {
    expect(
      resolveDaemonTarget({
        EKA_SESSION_TOKEN: "tok",
        EKA_DAEMON_HOST: "192.168.1.20",
        EKA_DAEMON_PORT: "5000",
      })?.baseUrl,
    ).toBe("http://192.168.1.20:5000");
    expect(
      resolveDaemonTarget({
        EKA_SESSION_TOKEN: "tok",
        EKATOOLS_HOST: "::1",
      })?.baseUrl,
    ).toBe("http://[::1]:4321");
    expect(resolveDaemonTarget({ EKA_SESSION_TOKEN: "tok" })?.baseUrl).toBe(
      "http://127.0.0.1:4321",
    );
  });

  it("rejects public daemon hosts", () => {
    expect(() =>
      resolveDaemonTarget({ EKA_SESSION_TOKEN: "tok", EKA_DAEMON_HOST: "8.8.8.8" }),
    ).toThrow(/loopback or private/i);
  });
});
