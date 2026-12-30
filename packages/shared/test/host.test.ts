import { describe, expect, it } from "vitest";
import {
  classifyStudioHost,
  formatUrlHost,
  selectPrivateLanAddress,
  studioUrl,
  whitelistedOrigins,
} from "../src";

describe("classifyStudioHost", () => {
  it("accepts loopback hosts", () => {
    expect(classifyStudioHost("127.0.0.1")).toMatchObject({ host: "127.0.0.1", mode: "loopback" });
    expect(classifyStudioHost("localhost")).toMatchObject({ host: "localhost", mode: "loopback" });
    expect(classifyStudioHost("::1")).toMatchObject({ host: "::1", mode: "loopback" });
    expect(classifyStudioHost("[::1]")).toMatchObject({ host: "::1", mode: "loopback" });
  });

  it("accepts private IPv4 and IPv6 ranges", () => {
    for (const host of [
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.20",
      "169.254.10.2",
      "100.64.0.1",
      "100.127.255.254",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:192.168.1.20",
    ]) {
      expect(classifyStudioHost(host).mode, host).toBe("private");
    }
  });

  it("rejects public, wildcard, multicast, and arbitrary hostnames", () => {
    for (const host of [
      "",
      "0.0.0.0",
      "::",
      "8.8.8.8",
      "172.32.0.1",
      "192.169.1.1",
      "100.128.0.1",
      "2001:db8::1",
      "224.0.0.1",
      "ff02::1",
      "example.com",
      "localhost.localdomain",
    ]) {
      expect(() => classifyStudioHost(host), host).toThrow();
    }
  });
});

describe("studio URL and origin helpers", () => {
  it("formats IPv4 and IPv6 URLs canonically", () => {
    expect(studioUrl("192.168.1.20", 4321)).toBe("http://192.168.1.20:4321");
    expect(studioUrl("::1", 4321)).toBe("http://[::1]:4321");
    expect(formatUrlHost("[::1]")).toBe("[::1]");
  });

  it("allows only the bound origin plus loopback aliases for loopback binds", () => {
    const privateOrigins = whitelistedOrigins(classifyStudioHost("192.168.1.20"), 4321);
    expect(privateOrigins).toEqual(["http://192.168.1.20:4321"]);

    const loopbackOrigins = whitelistedOrigins(classifyStudioHost("127.0.0.1"), 4321);
    expect(loopbackOrigins).toEqual([
      "http://127.0.0.1:4321",
      "http://localhost:4321",
      "http://[::1]:4321",
    ]);
  });
});

describe("selectPrivateLanAddress", () => {
  it("prefers RFC1918 over CGNAT and IPv6 and ignores internal/public addresses", () => {
    const selected = selectPrivateLanAddress([
      { address: "127.0.0.1", family: "IPv4", internal: true },
      { address: "8.8.8.8", family: "IPv4", internal: false },
      { address: "fe80::1", family: "IPv6", internal: false },
      { address: "100.64.5.4", family: "IPv4", internal: false },
      { address: "192.168.1.20", family: "IPv4", internal: false },
      { address: "10.0.0.4", family: "IPv4", internal: false },
    ]);
    expect(selected).toBe("192.168.1.20");

    expect(
      selectPrivateLanAddress([
        { address: "100.64.5.4", family: 4, internal: false },
        { address: "fe80::1", family: 6, internal: false },
      ]),
    ).toBe("100.64.5.4");

    expect(
      selectPrivateLanAddress([{ address: "8.8.8.8", family: "IPv4", internal: false }]),
    ).toBeNull();
  });
});
