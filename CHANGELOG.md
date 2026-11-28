# Changelog

All notable changes to this project are listed here.
This project follows [Semantic Versioning](https://semver.org).

## [0.4.3] - 2026-11-28

### Fixed

- Works with OpenCode 2.2.6 and newer. From 2.2.6 OpenCode gives plugins no way to make a new message through an existing one, so lodestar added nothing to the request: no restoration, no reminders, and no error. It now makes its message in each of the shapes OpenCode 2.1 to 2.4 use. Tested with OpenCode 2.2.5, 2.2.6, 2.3.0, 2.3.2 and 2.4.2.
- A reminder or a changed-file notice no longer lands between the checkpoint and the restoration when the checkpoint is the only message in the request.

## [0.4.2] - 2026-11-01

### Fixed

- When the code the agent was reading didn't all fit, none of it came back, and those files weren't listed either. Now the files used most recently come back and the rest are listed by path.
- The restoration stays within its budget, the text around its sections included. A request too long for a small budget keeps its start and end instead of being left out.
- The evaluation harness no longer counts time the host spends asleep in a run's minutes.

## [0.4.1] - 2026-11-01

### Changed

- Follows how OpenCode 2.2 sizes compaction, and was tested with OpenCode 2.2.5. OpenCode 2.1 still works.
- The restoration is sized to the room a compaction frees: the prompt OpenCode compacted, as OpenCode measures it, less what the request right after already holds. Before, it was sized to the conversation alone, counted by characters.
- The compaction request gets the restoration only when the request before it had it too. OpenCode 2.2 sizes that request by the provider's count of the one before, so a restoration missing from that count could push it past the window.
- Files listed only by path are no longer described as files to read again; the agent opens one when its next step needs it.
- lodestar listens only to the OpenCode events it uses.

## [0.4.0] - 2026-10-24

### Added

- `/lodestar off` turns lodestar off, `/lodestar on` turns it on again, and `/lodestar status` says which it is. The choice is saved and lasts across restarts.
- `enabled: false` in the plugin's options starts lodestar off. A choice made with `/lodestar` wins over it.

### Changed

- Needs OpenCode 2.1 or newer for the `/lodestar` command, and was tested with OpenCode 2.1.2.

## [0.3.1] - 2026-10-21

### Fixed

- When lodestar is configured twice, for example once from `main` and once pinned to a tag, only the newest copy works. Before, both copies put their restoration into every request. This takes effect once every copy is 0.3.1 or later.

## [0.3.0] - 2026-10-21

### Added

- After a compaction, the agent also gets its latest steps word for word: what its recent commands and searches returned, and what it last wrote. They take up to a tenth of the conversation that was compacted.
- The evaluation harness can run two versions of lodestar side by side (`--c-plugin`), and `compare.ts --pair` compares any two configurations.

### Changed

- The restoration is sized to the conversation it replaces, up to a fifth of it, so it no longer crowds a small context window.
- When a compaction comes right after the previous one, only your request, the latest steps, and the list of files come back.
- The list of other files is grouped by folder and marks each file as read or changed.
- The agent is told to say so when the work is already done, instead of inventing more.

## [0.2.0] - 2026-10-20

### Added

- After a compaction, the agent also gets your request word for word, its last five tool calls, and its latest test run with the end of its output.
- The files the agent changed come back whole, the most recently changed first. Files too large for that come back as their `git diff`, along with `git status`.
- From files the agent only read, the lines it read last come back.
- Two lines ask the agent to check its changes against your request, and to run the tests that cover them, before it finishes.
- The evaluation harness can compact sessions itself with `--compact-at`, and `eval/tasks-hard.json` holds a harder task set.

### Changed

- The changed-file notice no longer reports changes made while one of the agent's own shell commands ran, such as a formatter's or a test run's.
- The recap request asks the agent to carry on in the same response.

### Fixed

- Every compaction after the first billed the whole conversation as uncached input. What lodestar restores is now part of OpenCode's compaction request too, so the request matches the ones before it and the provider's prompt cache keeps working.

## [0.1.0] - 2026-10-17

### Added

- Right after a compaction, the agent gets fresh copies of up to five recently changed files it was working with, its plan, its latest progress notes, and the skills it had loaded.
- When a file the agent read changes on disk, the agent is told before its next step.
- After eight tool calls in a row with no message to the user, the agent is asked for a one-line recap.
- An evaluation harness that runs SWE-bench Pro tasks with and without lodestar, inside each task's own container.

[0.4.2]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.4.2
[0.4.1]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.4.1
[0.4.0]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.4.0
[0.3.1]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.3.1
[0.3.0]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.3.0
[0.2.0]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.2.0
[0.1.0]: https://github.com/dhkimxx/opencode-lodestar/releases/tag/v0.1.0
