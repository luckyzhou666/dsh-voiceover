# Attribution and licensing notice

This repository is a community derivative of **dsh-narrator 0.1.0**:

- Original work: <https://github.com/Chasterccj/dsh-narrator>
- Original author and copyright holder: Chasterccj
- Original license: MIT License, Copyright (c) 2026 Chasterccj

## Upstream MIT portion

The original upstream code and documentation remain under the MIT License.
The original `LICENSE` text and copyright notice are preserved verbatim as
[`LICENSE-UPSTREAM-MIT`](LICENSE-UPSTREAM-MIT). That license permits use,
modification, redistribution, sublicensing, and sale of the original work,
provided its copyright and permission notice are included. Nothing in the
derivative license below narrows the rights granted under MIT to the upstream
work itself.

## Derivative portion

The derivative is maintained by luckyzhou666. Starting with 0.4.0 it is
published under the independent name **dsh-voiceover** at
<https://github.com/luckyzhou666/dsh-voiceover> and on npm as `dsh-voiceover`.
Earlier 0.2.0 and 0.3.0 snapshots used the repository name `dsh-narrator`; that
npm package name belongs to the original project and is not published by this
derivative. The 0.2.0–0.4.1 changes — including the enforced visible-narration
contract, compact process narration presentation, stopped-turn folding, and the
accompanying tests and documentation — were authored for this derivative. They
do not imply endorsement by the original author or imply that upstream has
reviewed or released them.

Starting with 0.4.2, luckyzhou666 licenses the derivative portions of this
repository (the changes authored for this derivative, including code, tests
and documentation) under the **MIT + NO CLAUDE License (MITNC-1.0)**, full text
in [`LICENSE`](LICENSE) (`SPDX-License-Identifier: LicenseRef-MITNC-1.0`).
MITNC-1.0 is a source-available license, not an OSI- or FSF-approved open
source license; it excludes Anthropic, PBC, its affiliates, and related
automated systems from the granted rights. The license text follows the
template at <https://github.com/the-shop/mitnc> (commit
`c60939f0d38bcd3368c16680de33d2cf96adb87a`) with the copyright line adapted to
this project. The upstream MIT license is not replaced or revoked by this
change.

Versions published before 0.4.2, including 0.4.1, were distributed under the
MIT License; recipients of those releases retain their MIT rights. Because this
repository combines upstream MIT code with MITNC-1.0 derivative work, comply
with both licenses: MIT for the upstream portions and MITNC-1.0 for the
derivative portions.

Original upstream tags, source history, and releases are not altered by this
project. Upstream-related issues belong at the original repository; issues and
release artifacts for this derivative belong under `luckyzhou666/dsh-voiceover`.

The package has no bundled third-party runtime dependencies. DSH itself is a
separate project and is not redistributed here.
