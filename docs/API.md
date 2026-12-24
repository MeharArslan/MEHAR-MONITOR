# API

JSON over HTTPS. `Authorization: Bearer <access>`. Errors: `{ "code", "message" }`. P = parent, D = monitored phone, – = no login.

| | Path | Who | Purpose |
|---|---|---|---|
| GET | `/health` | – | Server and database are up |
| POST | `/v1/auth/register` `login` `recover` `refresh` | – | Account; 10 tries a minute (refresh: 300) |
| POST | `/v1/auth/logout` `/v1/auth/password` | P | |
| GET, DELETE | `/v1/auth/sessions[/:id]` | P | Signed-in phones |
| GET | `/v1/security-events` | P | |
| GET, PATCH | `/v1/me` | P | Name, `retentionDays` |
| POST | `/v1/me/recovery-code` `/v1/me/delete` | P | Need the password |
| POST | `/v1/devices` | P | Create a monitored account (name, email, password) |
| POST | `/v1/devices/:id/password` | P | Change a monitored account's login password |
| POST | `/v1/auth/device-login` | – | The monitored phone signs in (email, password) |
| GET | `/v1/devices[/:id]` | P | State, permissions, open session |
| PATCH, DELETE | `/v1/devices/:id` | P | Name, location, low battery; unlink |
| GET | `/v1/devices/:id/locations` `battery` | P | History |
| DELETE | `/v1/devices/:id/history` | P | |
| GET | `/v1/activity` | P | `deviceId type from to before limit` |
| GET, POST | `/v1/notifications` `/read` | P | |
| GET | `/v1/sessions` | P | `deviceId kind` |
| GET, POST, DELETE | `/v1/media[/:id]` | P | Details only; files stay on the phone |
| GET | `/v1/device/self` | D | Parent, own session history |
| PUT, POST | `/v1/device/permissions` `locations` `unlink` | D | |

## WebSocket `/v1/ws` (same login)

| From | Messages |
|---|---|
| Parent | `session.start {deviceId, kind: camera\|microphone, facing: front\|back\|both, quality}`, `session.stop`, `session.resume`, `session.control {action: switch\|quality\|restart, value}`, `signal {sessionId, data}`, `location.request` |
| Phone | `status`, `permissions`, `locations`, `session.live`, `session.info`, `session.stop`, `signal` |
| Server to parent | `session.starting {iceServers}`, `session.live`, `session.info`, `session.ended`, `session.error {code}`, `signal`, `device.changed`, `activity`, `notification` |
| Server to phone | `settings`, `session.start`, `session.control`, `session.restart`, `session.ended`, `signal`, `monitor.wanted`, `location.request`, `locations.saved`, `unlinked` |

Error codes: `offline`, `not_allowed`, `needs_tap`, `busy`, `not_found`.
The monitored phone makes the offer; the parent answers and only receives. A side that loses its connection has 45 seconds to return before the session ends.
