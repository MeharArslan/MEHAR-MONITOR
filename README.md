# Mehar Monitor

Open family monitoring as a native Android app with its own server. One APK, two roles: Parent, and Monitored phone. Separate from MEHAR FINANCE and My Planning: no shared code, database or login.

| Folder | Content |
|---|---|
| `android/` | Kotlin, Jetpack Compose, Material 3, Room, WebRTC |
| `backend/` | Node.js, Fastify, PostgreSQL, WebSocket signaling, migrations, tests |
| `deploy/` | Docker Compose (database, API, TURN), Nginx, setup, backup, restore |
| `docs/` | [Audit](docs/AUDIT.md) · [Server setup](docs/DEPLOY.md) · [API](docs/API.md) · [Tests and limits](docs/TESTING.md) |

## Build the APK
Push to GitHub: the workflow **Build** tests the server and makes the APKs (Actions → last run → `mehar-monitor-apks`). Install the `universal` debug APK for testing.

With Android Studio (JDK 17): open `android/`, or run `./gradlew -PserverUrl=https://YOUR_DOMAIN :app:assembleDebug`.

Release signing: make a key once with `keytool -genkeypair -keystore release.jks -alias monitor -keyalg RSA -keysize 3072 -validity 12000`, then set the repository secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`. Keep the key safe: without it, updates cannot be installed over the old app. Without these secrets the release APK is unsigned and cannot be installed.

## Rule that must stay
The monitored phone always shows when monitoring is on and when camera or microphone is live, and its user can always stop it.
