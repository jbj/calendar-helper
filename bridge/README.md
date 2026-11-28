# Bridge protocol

The phone cannot reach the machine directly, so they exchange JSON files over
WebDAV (`https://udfmoc.files.rool.cloud`, Basic auth with the Rool account).

## Phone → machine: `inbox/*.json`

Written with `PUT`, named `<epoch-ms>-<random>.json`. `remind.py` consumes and
deletes every file it finds on each run, so any file left over was unreadable.

The `login` command is the only one carrying a secret. The engine moves the
refresh token out of the drive immediately, into
`~/.config/reminders/state.json` (`600`), and never writes it back here.

```json
{ "type": "subscribe", "subscription": { "endpoint": "…", "keys": { "p256dh": "…", "auth": "…" } }, "device": "iPhone" }
{ "type": "login", "refresh_token": "…", "client_id": "…", "client_secret": "" }
{ "type": "snooze", "chain": "<event-id>@<start-iso>", "minutes": 10 }
{ "type": "dismiss", "chain": "<event-id>@<start-iso>" }
{ "type": "test_push" }
```

A **chain** is one event's reminder sequence, identified by its Google event id
plus its start time — so a rescheduled event becomes a new chain, and an event
that already finished never re-fires.

## Machine → phone: `outbox/status.json`

Overwritten every run. The app polls it every 30 s.

```json
{
  "updated": 1793565032,
  "push_enabled": true,
  "google_connected": true,
  "errors": {},
  "upcoming": [
    { "chain": "…", "title": "Dentist", "event_start": "2026-11-02T09:00:00+01:00",
      "status": "active", "repeats": 2, "max_repeats": 6, "next": 1793565300 }
  ],
  "recent_events": [ { "title": "…", "start": "…" } ],
  "rules": { "repeat_interval_minutes": 3, "max_repeats": 6, "snooze_options": [5,10,30] }
}
```

No secrets are ever written to the outbox.
