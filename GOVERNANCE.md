# Governance

This page says who runs Rigby2D, how decisions are made and how you can take part.

## Roles

**Maintainer.** Rigby2D was started by, and is led by, its maintainer,
[@jaisurya-dev-art](https://github.com/jaisurya-dev-art). The maintainer:

- sets the direction and keeps the [roadmap](https://rigby2d.com/roadmap) current,
- reviews and merges pull requests,
- makes releases and signs the updates,
- handles security reports (see [SECURITY.md](SECURITY.md)),
- looks after the Rigby2D name and brand (see [TRADEMARKS.md](TRADEMARKS.md)).

**Runtime and port maintainers.** Contributors who build a runtime or an engine integration can
look after it: they review changes to it and are asked before it changes in ways that affect
their users. The maintainer still merges, and the shared parts (`src/core` and the shared C#
core) are reviewed by the maintainer.

**Contributors.** Anyone who reports a bug, suggests a feature, translates the interface, writes
docs, shares art or sends a pull request. Contributors with a history of careful work may be asked
to review others' pull requests or to look after a part of the project.

**Community.** Everyone who uses Rigby2D, on GitHub and on [Discord](https://discord.gg/VQZ875eq6s).
Preview builds go to testers on Discord before each release, and their feedback shapes it.

## How decisions are made

- **Small changes** (bug fixes, docs, translations): open a pull request.
- **Big changes** (a new feature, a new runtime, a change to how something works): open an issue
  first, so we agree on the approach before you spend time on it.
- **File format changes**: always discussed in an issue first. Skeleton JSON import and export
  must stay lossless, and every runtime must keep reading what the editor writes.
- **The roadmap** is shaped by what the community asks for in issues and on Discord. The
  maintainer decides what goes into each release and when it ships.

We try to reach agreement in the open, in the issue or pull request. When we can't, the
maintainer makes the final call and explains why.

## Pull requests

- Pull requests target `develop`, not `main`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the setup
  and the checklist.
- Keep each pull request small and about one thing. Large pull requests that change several areas
  at once will be asked to split into separate ones, so each can be reviewed properly.
- Every contributor signs the [Contributor License Agreement](CLA.md) once: a bot asks on your
  first pull request. You keep the copyright to your work.
- A runtime must play animations the way `src/core` does. Changes to a runtime with golden tests
  must keep them passing.

## Releases

The maintainer makes every release. A release goes to preview testers on Discord first, then is
built by CI and published on GitHub Releases, where the editor's auto-updater finds it. Release
notes credit the people whose work is in it.

## Funding

Rigby2D is free and open source, under MIT or Apache 2.0. Sponsorships through
[GitHub Sponsors](https://github.com/sponsors/jaisurya-dev-art), [Ko-fi](https://ko-fi.com/rigby2d)
and [rigby2d.com/fund](https://rigby2d.com/fund/) pay for development time on the project.
Sponsoring doesn't buy a say in decisions or priority for a feature request.

## Changes to this page

As the project grows, this page will change with it: for example, when more people share the
maintainer's role. Changes to it are made by pull request, like any other change, so they are
public.
