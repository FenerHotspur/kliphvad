#!/bin/bash
# Builds KlipHvad APK: Java -> dex, JS bundle -> assets, apktool pack, sign.
set -e
V=${1:-1.0}; VC=${2:-1}
cd ~/kh/native && rm -rf cls && mkdir cls
javac --release 8 -nowarn -cp ~/tools/android.jar -d cls $(find src -name '*.java') 2>&1 | grep -v "Picked up\|Note:" || true
(cd cls && jar cf ../app.jar .)
sh ~/tools/d2j/*/d2j-jar2dex.sh -f -o ~/kh/apk/classes.dex app.jar 2>&1 | grep -iv "picked up\|jar2dex\|call com" || true
cd ~/kh/web
npx esbuild src/app.js --bundle --format=esm --target=chrome100 --minify --outfile=www/app.js --log-level=warning
npx esbuild src/asr-worker.js --bundle --format=esm --target=chrome100 --minify --outfile=www/asr-worker.js --log-level=warning
rm -rf ~/kh/apk/assets/www && cp -r www ~/kh/apk/assets/www
sed -i "s/versionCode: .*/versionCode: '$VC'/; s/versionName: .*/versionName: '$V'/" ~/kh/apk/apktool.yml
cd ~/kh && rm -rf apk/build && java -jar ~/tools/apktool.jar b apk -o unsigned.apk 2>&1 | grep -v "Picked up" | tail -3
cp unsigned.apk KlipHvad-v$V.apk
jarsigner -keystore ~/kh/kliphvad.jks -storepass kliphvad123 -sigalg SHA256withRSA -digestalg SHA-256 KlipHvad-v$V.apk kliphvad 2>&1 | grep -v "Picked up" | tail -2
ls -la KlipHvad-v$V.apk
