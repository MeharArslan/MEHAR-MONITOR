# Audit of the existing My Planning module

Read in full: `Final_Working_my-planning.html`, app-version 9.4, 5,071 lines (23 December 2026).

**That file has no Parent Monitoring code.** It has no WebRTC, `liveview_sessions`, `pm…` functions, geolocation or battery code. The module was added later. So the table below keeps three kinds of evidence apart:

- **File**: read in the 9.4 file
- **Chat**: module code or diagnostics seen in older chats (June and July 2026)
- **Owner**: stated by the owner on 23 December 2026, not tested here

| Feature | How it works in the old app | Evidence | State | In the new app |
|---|---|---|---|---|
| Login | Firebase Auth: email, Google, reset by email | File | Works on Firebase | Own server; reset with a recovery code |
| Admin role | One fixed admin email | File | Works | Every parent has an own account |
| Parent role | `isParentAdmin`, `assignedChildren` on the user | Chat | Works | Linking by code, with consent |
| Linking | The admin makes user accounts; the user logs in on the phone and appears automatically; no code, no QR | Chat | Works | Matched: parent creates a monitored account (email + password); the phone logs in with it and appears automatically. No QR, no pairing code |
| Live camera | WebRTC, signaling in Firestore, opened without asking | Chat | July: failed across networks. Owner now: works across networks | WebRTC over own server and TURN |
| Front / back | Parent sends a switch request | Chat | Works | Kept |
| Both cameras | Split screen where the phone allows it | Chat | Depends on the phone | Kept, needs Android 11+ and a phone that supports it |
| Snapshot | Downloaded on the parent's device | Chat | Not verified | Kept: parent's gallery |
| Recording, speaker mute | Listed in a feature summary | Chat | Not verified | Built new |
| Microphone | Works across networks | Owner | Whether it works without the camera is unknown | Separate audio-only session |
| Location | Browser `watchPosition`, last place only | Chat | While the app is open | History, interval, start/stop, offline queue |
| Battery | Browser battery API: level and charging | Chat | Not in every browser | Adds temperature and health when reported |
| Online / offline | Heartbeat 15 s, limit 75 s | Chat | Stopped in the background | WebSocket plus a visible foreground service |
| Activity log | Finance events in `actlogs` | File | Works; no monitoring events seen | Monitoring events with filters |
| Notifications | Browser notifications while the page is open | File | Not when closed | Android channels, plus a check about every 15 minutes |
| "Monitoring active" sign | Removed in June 2026 (admin-only control, no monitored-side UI) | Chat | Missing | Matched: monitored side shows no custom live-status, banner, label, stop button or extra notification. Live sign is Android's green dot. One Android-mandatory foreground-service notification is unavoidable in native (see limitations) |

## External services in the old app
Firebase Auth and Firestore (free quota ran out once), Google STUN, Open Relay TURN, Groq for AI chat. The new app uses none of them. It uses OpenStreetMap map tiles, which need no key but are meant for light use.

## Security problems found in the 9.4 file
1. The Groq API key is written in the page, so anyone who opens the site can copy it. **Revoke it at Groq.**
2. "Reset password" stores the new password in Firestore only base64-encoded, which anyone with read access can turn back into the password. It does not change the real Firebase password either.
3. Offline login keeps passwords base64-encoded in the browser.
4. Whether another user can read this data depends on the Firestore rules, which were not available.

## Native differences that cannot match the web module exactly (Android limits, not design choices)
The original module ran in a browser/WebView, so these are forced by Android in a native app:
1. **A foreground-service notification is mandatory.** When a native app uses the camera, microphone or location while not in the foreground, Android requires an ongoing notification. The web page needed none. We keep one plain notification and nothing more. It is not suppressed because Android forbids that.
2. **Camera/microphone cannot be started from the background.** Apps targeting Android 14+ cannot begin a camera or microphone foreground service while in the background, and not at all from a BOOT_COMPLETED receiver. So after a phone restart (before the app is opened once), a session cannot start until the app is foregrounded. The web version was not under this rule.

Everything else (live camera, front/back switch, both cameras where supported, microphone alone, snapshot, recording, pairing, location, battery, online/offline, admin-only control, no monitored-side UI) is reproduced as in the original.

## Not verified
The current live version of the module, the Firestore rules, and which TURN server it uses now.
