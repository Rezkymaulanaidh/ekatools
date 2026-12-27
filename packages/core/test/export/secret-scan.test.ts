import { describe, expect, it } from "vitest";
import { redactSecrets, scanForSecrets } from "../../src/export/secret-scan";

describe("scanForSecrets", () => {
  it("detects each secret pattern", () => {
    const samples = [
      "key sk-abcdefghijklmnopqrstuvwx",
      "Authorization: Bearer abcdefghijklmnopqrstuvwx",
      "token ghp_abcdefghijklmnopqrstuvwx",
      "-----BEGIN RSA PRIVATE KEY-----\nabc",
    ];
    for (const sample of samples) {
      const findings = scanForSecrets(sample);
      expect(findings.length).toBeGreaterThan(0);
    }
  });

  it("detects known secrets of at least 8 characters and ignores short ones", () => {
    expect(
      scanForSecrets("value my-known-secret-value here", ["my-known-secret-value"]).length,
    ).toBe(1);
    expect(scanForSecrets("value short here", ["short"]).length).toBe(0);
    expect(scanForSecrets("value short here", ["short"])).toEqual([]);
  });

  it("returns no findings for clean text", () => {
    expect(scanForSecrets("This is a clean document about invoices.")).toEqual([]);
  });

  it("redacts the entire PEM private key body and truncated keys", () => {
    const block =
      "before\n-----BEGIN PRIVATE KEY-----\nBODYBODYSECRET\n-----END PRIVATE KEY-----\nafter";
    const redacted = redactSecrets(block);
    expect(redacted).not.toContain("BODYBODYSECRET");
    expect(redacted).toBe("before\n[redacted]\nafter");

    const truncated = "pre\n-----BEGIN RSA PRIVATE KEY-----\nPARTIALSECRET";
    expect(redactSecrets(truncated)).not.toContain("PARTIALSECRET");
    expect(redactSecrets(truncated)).toBe("pre\n[redacted]");
  });

  it("dedupes repeated findings", () => {
    const content = [
      "sk-aaaaaaaaaaaaaaaaaaaa",
      "sk-bbbbbbbbbbbbbbbbbbbb",
      "Bearer aaaaaaaaaaaaaaaaaaaa",
      "Bearer bbbbbbbbbbbbbbbbbbbb",
    ].join("\n");
    const findings = scanForSecrets(content);
    expect(findings).toHaveLength(2);
    expect(new Set(findings.map((finding) => finding.reason)).size).toBe(findings.length);
  });
});
