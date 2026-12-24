# Test report and known limits

## Tested on 23 December 2026 (server, on PostgreSQL 16 with real WebSockets)
15 automated tests passed: account, token rotation and reuse, password recovery, linking and consent, no access for another account, camera session with signaling and stop from the phone, microphone with the camera off, "needs a tap", no answer, short and long network loss, battery alerts, location rules, unlink from both sides, retention, account deletion, server restart, login limit. A database dump was restored into an empty database.

## NOT tested yet
- **The Android app has not been compiled.** Only its Kotlin syntax was checked. The first build may show errors to fix.
- Everything on real phones, the Docker setup, Nginx, and the TURN relay.

## To do on two phones, on different networks (one Wi-Fi, one mobile data)
- [ ] Install, register, write down the recovery code, sign out and in
- [ ] Parent creates a monitored account (name, email, password)
- [ ] Monitored phone signs in with it and appears under the parent automatically
- [ ] Parent changes the monitored account password; phone must sign in again
- [ ] Camera: back, front, switch, both, each quality, mute, photo, record
- [ ] During any session the monitored phone shows NO custom screen, banner, label or extra notification — only Android's green dot (and the one ongoing foreground-service notice)
- [ ] Microphone alone: Android shows only the microphone dot
- [ ] Start with the other phone locked; restart it: "needs a tap" appears
- [ ] Switch camera access off during a session: it ends. Turn monitoring off with the main switch: the session ends too
- [ ] Revoke the camera permission in Android settings during a session: it ends
- [ ] Change Wi-Fi to mobile data during a session: it returns within 45 seconds
- [ ] Location update, interval, stop; battery with charger in and out
- [ ] Offline, alerts with the app closed, unlink from each side
- [ ] Light and dark theme; server restart; backup and restore on the VPS

## Known limits
- **Remote start needs monitoring switched on from that phone's screen.** While the visible service runs, sessions can start with the screen off. After a restart, or if Android ends the service, one tap on that phone is needed.
- Xiaomi, Oppo, Vivo, Infinix, Tecno and similar brands may close background apps. The app asks for the battery exception; some also need "Autostart" in their own settings.
- Alerts with the parent app closed come from a check about every 15 minutes or later. There is no Google push, by choice. Adding free FCM later is possible.
- A session ends when the parent leaves the camera or microphone screen.
- "Both cameras" works only on phones that support it, in low quality; a recording then holds the first picture only.
- A recording made while muted has no sound.
- Reset without email: recovery code, or the command on the server.
