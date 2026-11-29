# Reminders

Calendar reminders that keep nagging: a push every 3 minutes, up to 6 times,
until you snooze or dismiss on the notification. Installable on the iPhone Home
Screen as a PWA.

- `docs/` — the web app. GitHub Pages serves this folder.
- `backend/` — the engine, run once a minute by cron on a Rool machine.
- `bridge/` — the file protocol between them.

Live at **https://jbj.github.io/calendar-helper/**. The engine is armed; see the
setup guide for how to tell it is running and how to switch it off.

## Security

This repository is public and contains **no secrets**. The VAPID private key and
the Google refresh token live outside the repository, on the machine that runs
the engine. Neither is ever committed, logged or served.

The phone holds a Rool file-access credential in IndexedDB; see
[Setup Guide.md](Setup%20Guide.md) for what each credential can do and how to
revoke it.

## Setup

Read [Setup Guide.md](Setup%20Guide.md).
