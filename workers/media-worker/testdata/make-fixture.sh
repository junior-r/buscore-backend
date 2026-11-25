#!/usr/bin/env bash
# Builds testdata/minimal.apk: a manifest-only APK signed (v2+v3) with a throwaway TEST key that
# is generated here and discarded (not the app's key). Run inside the mobile Android build image:
#   docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/w -w /w buscore-android-build bash make-fixture.sh
set -euo pipefail
BT=$(ls -d /opt/android-sdk/build-tools/* | sort -V | tail -1)
JAR=$(ls /opt/android-sdk/platforms/*/android.jar | sort -V | tail -1)
T=$(mktemp -d)
cat > "$T/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="dev.juniorz.buscore.fixture" android:versionCode="42" android:versionName="1.2.3">
  <uses-sdk android:minSdkVersion="29" android:targetSdkVersion="37" />
  <application android:label="fixture" android:hasCode="false" />
</manifest>
XML
"$BT/aapt2" link --manifest "$T/AndroidManifest.xml" -I "$JAR" -o "$T/unsigned.apk"
"$BT/zipalign" -f 4 "$T/unsigned.apk" "$T/aligned.apk"
keytool -genkeypair -keystore "$T/test.jks" -storepass testtest -keypass testtest -alias test \
  -keyalg RSA -keysize 2048 -validity 36500 -dname "CN=BusCore test fixture" >/dev/null 2>&1
"$BT/apksigner" sign --ks "$T/test.jks" --ks-pass pass:testtest --out minimal.apk "$T/aligned.apk"
"$BT/apksigner" verify --print-certs minimal.apk | grep -i 'SHA-256' | head -1 | awk '{print $NF}' > minimal.apk.cert-sha256
rm -f minimal.apk.idsig
rm -rf "$T"
echo "built minimal.apk ($(stat -c %s minimal.apk) bytes), cert $(cat minimal.apk.cert-sha256)"
