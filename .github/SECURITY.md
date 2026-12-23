# Security Policy

ekatools is a local-first, loopback-only tool. Its threat model, denied
commands, secret handling, and limitations are documented in
[docs/security.md](../docs/security.md); read that first.

## Supported versions

Security fixes land on the latest `0.1.x` beta and `main`. Older development
builds are not supported.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Use GitHub's
private vulnerability reporting on the repository's **Security** tab
("Report a vulnerability"), which opens a private advisory with the
maintainers. Include:

- affected version or commit,
- reproduction steps or proof of concept,
- impact and the trust boundary you believe is crossed.

If private reporting is unavailable, open a minimal public issue asking for a
private channel without disclosing details, and a maintainer will follow up.

This is a single-maintainer project, so responses are best-effort; we aim to
acknowledge reports within 7 days. Please allow time for a fix before public
disclosure.

## Scope

In scope: the path jail, tool policy, secret redaction and export blocking,
loopback server auth/CSRF/origin guards, preview proxy, adapters, the CLI and
web studio. Out of scope: multi-tenant hosting, remote access, adversarial
users on the same machine, and vulnerabilities in third-party model or deploy
providers.
