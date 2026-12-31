#!/usr/bin/env bash
# Builds public/SmashBoard.apk (the app for Android tablets, phones and TVs). Needs, on Ubuntu:
#   apt install aapt zipalign apksigner dalvik-exchange libandroid-23-java openjdk-21-jdk-headless
# The app is signed with KEYSTORE. Android installs an update over the old app only if both have the same key; otherwise remove the old app first.
# The key is never stored in this repository. Without KEYSTORE a new one is made.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(dirname "$here"); sdk=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; mkdir -p "$work/gen" "$work/classes" "$work/stubs" "$work/assets"
key=${KEYSTORE:-$work/key.p12}; export KEYPASS=${KEYSTORE_PASSWORD:-smashboard}

node "$here/source-hash.js" > "$work/assets/source.txt"      # test/android.test.js checks that the packed app was built from the present source
aapt package -f -M "$here/AndroidManifest.xml" -S "$here/res" -A "$work/assets" -I "$sdk" -J "$work/gen" -F "$work/app.apk"
javac -nowarn --release 8 -Xlint:-options -cp "$sdk" -d "$work/stubs" $(find "$here/stubs" -name '*.java')
javac -nowarn --release 8 -Xlint:-options -cp "$sdk:$work/stubs" -d "$work/classes" $(find "$here/src" "$work/gen" -name '*.java')
dalvik-exchange --dex --min-sdk-version=21 --output="$work/classes.dex" "$work/classes"
(cd "$work" && aapt add app.apk classes.dex > /dev/null)
zipalign -f 4 "$work/app.apk" "$work/aligned.apk"
[ -f "$key" ] || keytool -genkeypair -keystore "$key" -storetype PKCS12 -storepass:env KEYPASS -alias app -keyalg RSA -keysize 3072 -validity 10950 -dname "CN=Smash Board"
apksigner sign --ks "$key" --ks-pass env:KEYPASS --min-sdk-version 21 --out "$root/public/SmashBoard.apk" "$work/aligned.apk"
rm -f "$root/public/SmashBoard.apk.idsig"
apksigner verify --min-sdk-version 21 "$root/public/SmashBoard.apk" && ls -l "$root/public/SmashBoard.apk"
