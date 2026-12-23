# License FAQ

Short answers about the ekatools license. The authoritative text is [LICENSE](../LICENSE).

## What license does ekatools use?

The MIT License, an OSI-approved permissive open-source license. You can use,
copy, modify, merge, publish, distribute, sublicense, and sell copies of the
software.

## Can I use ekatools for free?

Yes. Use it for personal or commercial projects at no cost, including inside a
company or agency.

## Can I sell ekatools or a hosted version of it?

Yes. MIT permits selling copies, modified versions, and hosted or managed
services. Keep the copyright notice and the MIT permission notice with any copy
or substantial portion of the software.

## Can I modify the source?

Yes. Fork it, patch it, and run your modified copy. Redistributed copies and
binaries must include the MIT license text and copyright notice.

## Who owns the code ekatools generates?

You do. Project plans, generated code, diffs, and exports are yours, with no
additional terms from ekatools.

## Where does my data go?

Nowhere, except the model requests you configure yourself (BYOK). State lives in
`.ekatools/` in your project directory. There is no cloud component, no
telemetry, and no account.

## Where are my provider keys stored?

In `.ekatools/.env.local` (mode `0600`, gitignored) in the project, or in
`~/.config/ekatools/.env` globally, or taken from the process environment. They
are never sent to any ekatools service.

## Does MIT affect the license of my generated output?

No. The MIT license applies to ekatools itself. Output you generate with it is
not required to carry the ekatools license.

## Can I use the ekatools name for my fork or service?

The MIT license does not grant trademark rights. If you distribute a modified
version or host a service, make it clear that it is not the official ekatools
project.

## Where do I report security issues?

See [docs/security.md](security.md) for the security model and reporting guidance.
