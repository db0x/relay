# circle – Relay chat for Android

Native Android client (Kotlin, Jetpack Compose) for Relay's chat module (circle).
It signs in to a Relay server with a normal Relay account and speaks the same
WebSocket protocol and the same end-to-end encryption as the browser chat
(`backend/public/js/chat/*`).

- Android 15 (API 35) and newer
- Messages: X25519 + ML-KEM-768 hybrid, AES-GCM, key wrapped with PBKDF2 (600k);
  identical to `crypto.js`, checked by test vectors in both directions
- Background notifications via Firebase Cloud Messaging (data messages only:
  chat id, sequence number, sender handle; never text or names)
- APKs are distributed by hand (no Play Store)

## Layout

| Path | What |
|---|---|
| `app/src/main/java/de/db0x/relay/chat/e2e/` | Crypto (`E2e.kt`), mirror of `crypto.js` |
| `.../net/RelayApi.kt` | HTTP: login (CSRF, 2FA), session check, key upload, push fetch |
| `.../data/ChatRepo.kt` | WebSocket, state, decryption, all chat actions |
| `.../data/Files.kt`, `ChatFile.kt` | Files in the chat: camera photos, encrypt, upload, fetch, open, save |
| `.../data/Store.kt` | Settings and secrets, sealed with an Android Keystore key |
| `.../push/` | FCM service, second attempt when offline (`CatchUp.kt`), notifications |
| `.../ui/` | Compose screens; `SendPreview.kt` is the full-screen preview with captions before sending |
| `res/values*/strings_relay.xml` | Generated from Relay's locales, do not edit |
| `res/values*/strings.xml` | App-only texts (de default, en, uk) |
| `tools/strings.py` | Regenerates `strings_relay.xml` |
| `tools/vectors/` | Cross-checks the crypto against the real `crypto.js` |
| `circle.svg`, `tools/icon.py` | App icon source and generator (needs inkscape) |

## Build

Requirements: JDK 21, Android SDK (`local.properties` with `sdk.dir=...`).

```sh
cd android
./gradlew :app:assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:testDebugUnitTest  # crypto tests against JS vectors
```

The debug build allows plain `http://` (for a local Relay, e.g. `http://10.0.2.2:5998`
from the emulator). The release build only talks HTTPS.

### Release APK

Create a signing key once and keep it safe – every update must be signed with
the same key, otherwise Android refuses to install it over the old version:

```sh
keytool -genkeypair -v -keystore relay-chat.jks -alias relay-chat \
        -keyalg RSA -keysize 4096 -validity 36500
```

Then put `android/keystore.properties` next to it (git-ignored):

```properties
storeFile=/absolute/path/relay-chat.jks
storePassword=...
keyAlias=relay-chat
keyPassword=...
```

```sh
./gradlew :app:assembleRelease    # app/build/outputs/apk/release/app-release.apk
```

Without `keystore.properties` the build produces `app-release-unsigned.apk`.
Raise `versionCode` (and `versionName`) in `app/build.gradle.kts` for each release –
Relay and the app compare `versionCode` to tell whether an update is available.

### Offering the APK in Relay

```sh
tools/release.sh                     # build, then hand it to the local Relay
tools/release.sh user@host           # ... or to the Relay on a server (over SSH)
```

Relay serves what lies in `<STATE_DIR>/app/` (`circle.apk` and Gradle's
`output-metadata.json`) at `/app/circle.apk`, for signed-in users, without a restart.
On an Android browser the profile menu offers the download and shows whether the
installed app is up to date. A browser cannot see installed apps, so the app reports
its version itself when it connects; with several devices the one that connected last
counts. The app shows a banner when a newer version is available; tapping it
downloads the APK with the app's own session and opens Android's installer. The first
time, Android asks to allow circle to install apps.

## Push notifications (Firebase)

Without Firebase the app still works, but notifications only arrive while it is
connected (in the foreground, and about 20 seconds after leaving it). The
settings screen says so.

1. Create a project in the [Firebase console](https://console.firebase.google.com/)
   and add an Android app with package name `de.db0x.relay.chat`.
2. **App side:** download `google-services.json` and put it into `android/app/`
   (git-ignored), then rebuild. The build reads the four values it needs itself;
   the google-services Gradle plugin is not used. Alternatively write them to
   `android/firebase.properties` (`apiKey`, `appId`, `projectId`, `senderId`).
3. **Server side:** Project settings → Service accounts → *Generate new private key*.
   Put the JSON file where circle finds it:
   - `<circle data dir>/fcm-service-account.json` (on black:
     `/data/relay/state/circle/fcm-service-account.json`), or
   - any path, named in the environment variable `CIRCLE_FCM_CREDENTIALS`.

   Restart circle. The app learns from the server (`hello.fcm`) that push is
   available and registers its token.

The service account file is a secret: it is never committed.

## Texts and translations

Chat texts come from Relay's locales so both clients say the same thing:

```sh
python3 tools/strings.py   # after changing backend/public/locales/*.json
```

A key that is a plural in any language becomes `<plurals>` in all of them.

## Crypto cross-check

`E2eTest` opens messages and keys made by the browser code
(`app/src/test/resources/js-vectors.json`) and writes its own to
`app/build/kt-vectors.json` for the reverse check:

```sh
node tools/vectors/gen.mjs > app/src/test/resources/js-vectors.json   # only if crypto.js changed
./gradlew :app:testDebugUnitTest
node tools/vectors/check.mjs app/build/kt-vectors.json                # both lines must say true
```

## Limits

- Accounts that still have to set a new password or set up 2FA must do that
  once in the browser; the app says so.
- Name, avatar and password are changed in Relay ("Mein Konto"), not in the app.
