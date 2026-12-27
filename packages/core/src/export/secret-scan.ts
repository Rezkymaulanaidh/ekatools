export interface SecretFinding {
  reason: string;
  pattern?: string;
}

const SECRET_PATTERNS: ReadonlyArray<{ reason: string; pattern: RegExp }> = [
  { reason: "api-key", pattern: /sk-[A-Za-z0-9_-]{16,}/g },
  { reason: "bearer-token", pattern: /Bearer\s+[A-Za-z0-9._-]{16,}/g },
  { reason: "github-token", pattern: /ghp_[A-Za-z0-9]{20,}/g },
  {
    reason: "private-key",
    pattern: /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g,
  },
];

export function scanForSecrets(content: string, knownSecrets: string[] = []): SecretFinding[] {
  const findings = new Map<string, SecretFinding>();

  for (const known of knownSecrets) {
    if (known.length >= 8 && content.includes(known)) {
      findings.set("known-secret", { reason: "known-secret", pattern: "known secret value" });
    }
  }

  for (const { reason, pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(content)) {
      findings.set(reason, { reason, pattern: pattern.source });
    }
  }

  return [...findings.values()];
}

const REDACTED = "[redacted]";

export function redactSecrets(content: string, knownSecrets: string[] = []): string {
  let redacted = content;
  for (const known of knownSecrets) {
    if (known.length >= 8 && redacted.includes(known)) {
      redacted = redacted.split(known).join(REDACTED);
    }
  }
  for (const { pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    redacted = redacted.replace(pattern, REDACTED);
    pattern.lastIndex = 0;
  }
  return redacted;
}
