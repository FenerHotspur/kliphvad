# Architecture — KlipHvad (abandoned)
> Project: **KlipHvad (abandoned)** · Repository: https://github.com/FenerHotspur/kliphvad · Default branch: `main` · Docs written 2026-12-17 during the GitHub migration.

## Stack
JavaScript web app (web/src, esbuild), Android WebView wrapper (Java, apktool), Go desktop wrapper.

## Components / folders
- web/src — app.js, engine.js, importer.js, render.js, music.js, asr-worker.js; web/www — UI
- native/ — Android MainActivity; apk/ — apktool files
- desktop/ — Go wrapper
- build.sh

## Key decisions
- Abandoned by owner Dec 2026

## Sensitive areas
- Signing key not in repo
