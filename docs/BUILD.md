# Build a manually-installable APK

This builds a release `.apk` from the generated native project in `android/`
(gitignored — regenerate it with `npx expo prebuild -p android`). No Expo/EAS
account needed, fully local/offline.

> Release builds are signed with a **private upload keystore** that you create
> once (step 2). They are never signed with the React Native template's
> `debug.keystore`: that key and its password (`android`) are identical in
> every RN project, so anyone could sign an "update" that installs over the
> app and reads its data. The `plugins/with-release-signing.js` config plugin
> wires this up and makes release builds fail fast if the key isn't configured.

---

## 1. Prerequisites

- **JDK 17+** (JDK 21 confirmed working)
- **Android SDK** with `platform-tools` and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) set
- Node deps installed: `pnpm install`

Check your env:

```bash
java -version
echo $ANDROID_HOME
```

---

## 2. Create the upload keystore (once per machine/team)

```bash
keytool -genkeypair -v -storetype PKCS12 \
  -keystore ~/keystores/labmatematika-upload.jks \
  -alias labmatematika -keyalg RSA -keysize 4096 -validity 10000
```

Then add the credentials to `~/.gradle/gradle.properties` (your home dir —
**never** commit them, never put them in `android/gradle.properties`):

```properties
LABMATEMATIKA_UPLOAD_STORE_FILE=/home/you/keystores/labmatematika-upload.jks
LABMATEMATIKA_UPLOAD_STORE_PASSWORD=...
LABMATEMATIKA_UPLOAD_KEY_ALIAS=labmatematika
LABMATEMATIKA_UPLOAD_KEY_PASSWORD=...
```

**Back up the `.jks` file and passwords** (password manager + offline copy).
Losing them means existing installs can never be updated — users would have to
uninstall (losing un-synced local progress) and reinstall.

> One-time migration: devices that have an APK signed with the old debug key
> must uninstall it once before installing the first build signed with the
> upload key (Android rejects updates whose signature changed). Progress synced
> to the account is restored on sign-in.

---

## 3. Sync native project (only if `android/` is missing or out of date)

If you ever run `expo prebuild --clean` or pull changes that touch native
config (`app.json` plugins, package name, icons), regenerate native code first:

```bash
npx expo prebuild -p android
```

Skip this if `android/` already exists and builds fine.

---

## 4. Build the release APK

```bash
cd android
./gradlew assembleRelease
```

First run downloads Gradle + dependencies — can take several minutes.

Output APK:

```
android/app/build/outputs/apk/release/app-release.apk
```

---

## 5. Install on device

### Via USB (adb)

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

### Manually on the phone

1. Copy `app-release.apk` to the device (USB transfer, cloud drive, etc).
2. On the phone, open the file with a file manager.
3. If prompted, allow **"Install unknown apps"** for that app (Settings →
   Apps → Special access → Install unknown apps).
4. Tap **Install**.

---

## Troubleshooting

- **`SDK location not found`** — create `android/local.properties` with:
  ```
  sdk.dir=/path/to/Android/Sdk
  ```
- **Build fails after changing `app.json`** — re-run `npx expo prebuild -p android` to regenerate native config, then rebuild.
- **Clean build** — `cd android && ./gradlew clean assembleRelease`.
- **`Release signing not configured`** — the `LABMATEMATIKA_UPLOAD_*` Gradle
  properties are missing; see step 2.
