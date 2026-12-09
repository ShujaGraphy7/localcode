# Code signing policy

**Status:** LocalCode is applying to [SignPath Foundation](https://signpath.org) for free code signing of its Windows downloads. Until the project is accepted, Windows downloads are unsigned, so Windows SmartScreen warns the first time you run them (click **More info → Run anyway**). Once accepted, this line becomes:

> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What is signed

- The Windows installer (`LocalCode-…-windows-x64-setup.exe`), built from this repository's source by the [release workflow](../.github/workflows/release.yml) on GitHub-hosted runners.
- Third-party programs included with LocalCode (Electron, ripgrep, Node.js modules and other open-source components) keep their own publishers' signatures or are unsigned; LocalCode does not sign them as its own.
- macOS downloads are not signed with an Apple Developer ID.

## Team and roles

| Role | Who |
|---|---|
| Committers and reviewers | [Repository owner](https://github.com/ShujaGraphy7) |
| Approvers (approve each signing request) | [Repository owner](https://github.com/ShujaGraphy7) |

Every team member uses multi-factor authentication for GitHub and SignPath. Changes from people outside the team are reviewed before they are merged. Each release is signed only after a manual approval.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. The one exception is the update check, which downloads a small file from LocalCode's GitHub releases and can be turned off. See [Privacy](privacy.md) for everything LocalCode sends and when.
