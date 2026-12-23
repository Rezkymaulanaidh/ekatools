# License FAQ

Short answers about the ekatools license. The authoritative text is [LICENSE](../LICENSE).

## What license does ekatools use?

A source-available license. It is not an OSI-approved open-source license, and it is not a permissive license like MIT or Apache-2.0.

## Can I use ekatools for free?

Yes. Use it for any project, personal or commercial, at no cost.

## Can I sell ekatools or a hosted version of it?

No. Selling ekatools itself, or offering it as a paid hosted service, is not permitted.

## Can I modify the source?

Yes, for your own use. Fork it, patch it, run your modified copy.

## Who owns the code ekatools generates?

You do. Project plans, generated code, diffs, and exports are yours, with no additional terms from ekatools.

## Where does my data go?

Nowhere, except the model requests you configure yourself (BYOK). State lives in `.ekatools/` in your project directory. There is no cloud component, no telemetry, and no account.

## Where are my provider keys stored?

In `.ekatools/.env.local` (mode `0600`, gitignored) in the project, or in `~/.config/ekatools/.env` globally, or taken from the process environment. They are never sent to any ekatools service.

## Can I use ekatools in a company?

Yes. The free-use grant covers commercial use by teams on their own machines.

## Can I redistribute ekatools?

Redistribution is not covered by the free-use grant. Point users at the canonical repository instead.

## Where do I report security issues?

See [docs/security.md](security.md) for the security model and reporting guidance.
