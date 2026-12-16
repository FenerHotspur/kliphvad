# Development guide — KlipHvad (abandoned)
> Project: **KlipHvad (abandoned)** · Repository: https://github.com/FenerHotspur/kliphvad · Default branch: `main` · Docs written 2026-12-17 during the GitHub migration.

## Workflow
1. `git clone https://github.com/FenerHotspur/kliphvad.git` and create a branch: `git checkout -b feature/<short-name>` from `main`.
2. Read AI_HANDOVER.md §8 before touching the listed files.
3. Make one focused change, build (BUILD_INSTRUCTIONS.md) and test (TESTING.md).
4. Update PROJECT_STATUS.md and CHANGELOG.md in the same branch.
5. Push and open a pull request using the template; the owner merges.

## Conventions
- Language of code comments: English or Turkish (both appear in the project); user-facing texts follow the project's language files.
- Keep generated files out of git (see .gitignore).
- Large binaries (> 50 MB) never go into git; describe where they are instead.
