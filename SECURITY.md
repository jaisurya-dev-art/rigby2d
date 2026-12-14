# Security policy

Thank you for helping keep Rigby2D and the people who use it safe.

## Reporting a vulnerability

Please report security problems privately, not in a public issue, pull request or Discord channel.

1. Open the repository's [Security tab](https://github.com/jaisurya-dev-art/rigby2d/security) and
   choose **Report a vulnerability**. Only the maintainer can read the report.
2. If that form isn't available to you, open an issue that says only that you have a security
   report and need a private way to send it. Don't include any details. We'll reply with one.

A good report says:

- what is affected (the editor, a runtime, the MCP server, the website) and which version,
- how to reproduce it, ideally with a small file or steps,
- what an attacker could do with it.

## What happens next

- We confirm we received your report within **3 days**.
- We tell you whether we can reproduce it, and how serious we think it is, within **10 days**.
- We fix confirmed problems as fast as their severity calls for, and keep you posted while we work.
- When the fix ships, we publish an advisory on GitHub and credit you by the name you choose,
  unless you'd rather stay anonymous.

Please give us a reasonable time to release a fix before you talk about the problem publicly. We
won't take legal action against anyone who reports in good faith and follows this policy.

Rigby2D is a small open-source project with no bug bounty. We can't pay for reports, but we're
grateful for every one.

## Supported versions

| Version | Fixed |
| --- | --- |
| The latest release | Yes |
| `develop` | Yes, fixes land here first |
| Older releases | No: please update. The editor updates itself from GitHub Releases. |

## Scope

In scope: anything in this repository, including

- **the editor**: opening project, skeleton, `.skel`, atlas, PSD, SVG and zip files, the
  auto-updater, Python scripting and the Tauri window permissions,
- **the runtimes** (`src/core` and everything in `runtimes/`) when reading skeleton data,
- **the MCP server**, which must never read or write outside the folders given with `--root`,
- **the website** at rigby2d.com and the browser editor.

Out of scope:

- problems in third-party dependencies that are already reported upstream (tell us if Rigby2D
  needs to update one),
- a Python script, plugin or MCP client doing what the person running it asked: scripts and AI
  agents act with the permissions you give them,
- reports from automated scanners with no shown impact,
- denial of service by opening a file that is huge on purpose.

## How Rigby2D protects you

- Updates are signed. The editor checks every update against the project's update key before it
  installs it.
- The editor runs with a strict content security policy, and its native permissions are limited
  to what it needs (see `src-tauri/capabilities/`).
- The MCP server confines every path to its `--root` folders.
