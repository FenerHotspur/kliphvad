# AI_HANDOVER — KlipHvad (abandoned)

> Project: **KlipHvad (abandoned)** · Repository: https://github.com/FenerHotspur/kliphvad · Default branch: `main` · Docs written 2026-12-17 during the GitHub migration.

This file is written for any AI assistant (ChatGPT, Gemini, Claude, …) or human developer taking over. It is self-contained: you do not need previous chat history.

## 1. What the project does
App that turned Danish Instagram Reels into ~3-minute YouTube Shorts automatically (Edits/Quik-like): import, speech recognition (transformers.js), music, rendering (mediabunny). Android APK + Windows desktop wrapper. Abandoned Dec 2026; kept as an archive.

## 2. Technology and architecture (short; details in ARCHITECTURE.md)
JavaScript web app (web/src, esbuild), Android WebView wrapper (Java, apktool), Go desktop wrapper.

Repository layout:
- web/src — app.js, engine.js, importer.js, render.js, music.js, asr-worker.js; web/www — UI
- native/ — Android MainActivity; apk/ — apktool files
- desktop/ — Go wrapper
- build.sh

## 3. Current status
**Works (as recorded by the project files; re-verify before relying on it):**
- v1.7 APK existed (not in repo)

**Does not work / known problems:**
- Abandoned

## 4. Install, build, run
1. `cd web && npm install && npx esbuild …` (see build.sh).

## 5. Test
- —

CI: No CI (engine needs a licensed desktop install); see TESTING.md.

## 6. Next tasks (in order)
1. None (archive)

## 7. Important decisions already taken
- Abandoned by owner Dec 2026

## 8. Do not change without understanding the dependencies
- Signing key not in repo

## 9. What is NOT in this repository (and why)
- APKs, EXEs, kliphvad.jks

## 10. History
One snapshot commit from KlipHvad-kaynak.zip.

## 11. Rules for whoever continues
- The owner (GitHub: FenerHotspur) makes product decisions; ask before purchases, publishing, deleting, or changing visibility.
- Work on a branch, open a pull request, describe what you tested. Never force-push the default branch.
- Never commit secrets: keystores, passwords, API keys, Plex tokens, `.env` files, `local.properties`.
- Keep this file, PROJECT_STATUS.md and CHANGELOG.md updated in the same pull request as the change.
- A successful command is not proof: re-read/re-run to verify, and write down what was not tested.
