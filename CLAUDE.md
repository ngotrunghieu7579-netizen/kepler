# Notes for AI coding agents working on Kepler

## Changelog: required for every change

The owner tracks every feature, change and fix through [CHANGELOG.md](CHANGELOG.md). A change that
is merged without a changelog entry is a problem: it can't be tracked and it is missing from the
release notes.

- **Every PR that changes what a user sees or gets must add its entry to CHANGELOG.md in the same
  PR,** under `## Unreleased`. This covers new features, changes, bug fixes and removals. Don't
  leave it for later or for another PR.
- Put each entry under the right heading: `### New`, `### Changed`, `### Fixed` (or `### Removed`,
  `### Known issues`). Create the heading under Unreleased if it isn't there yet.
- Write it in plain language for users, in the style of the existing entries: a bold one-line
  summary, then what it means for the user. No code jargon unless the user needs it.
- Purely internal work (tests, CI, refactors, docs for developers) needs no entry. When unsure,
  add one.
- Before merging any PR, check its entry is in CHANGELOG.md. If it is missing, add it first.
- At release time, the Unreleased section is renamed to the version and date (see
  [docs/development.md](docs/development.md)). The release workflow copies that section into the
  GitHub release notes, and the website shows it on its changelog page.
