# Reminders — setup

Push notifications for Google Calendar on the iPhone Home Screen, with a
repeat-until-acknowledged rule: **every 3 minutes, up to 6 pings**, then it stops.

## How it fits together

```
iPhone (Home Screen app)  ──WebDAV PUT──▶  /rool-drive/Reminder App/bridge/inbox/
        ▲                                             │
        │                                       cron, every minute
        │                                             ▼
        └──────── Web Push (APNs) ◀──── remind.py polls Google Calendar,
                                          fires, repeats, respects snooze
```

* **This Rool machine is the backend.** It runs the engine every minute, holds
  the VAPID keys, polls Calendar and sends the pushes. It wakes from sleep for
  the cron job, so it keeps working while you are not using it.
* **The page is static files** in `docs/`, published by GitHub Pages from this
  repository. It has no server of its own.

## What Rool cannot do

The machine has no public HTTPS address: `udfmoc.rool.cloud` does not resolve,
and `udfmoc.files.rool.cloud` is a WebDAV endpoint behind a login. iOS needs a
public HTTPS page before it will install a Home Screen app and hand out a push
subscription. GitHub Pages supplies exactly that and nothing else.

## Layout

| path | what | in the public repo? |
| --- | --- | --- |
| `docs/` | the PWA — GitHub Pages serves this folder | yes |
| `backend/remind.py` | the engine, cron every minute | yes |
| `backend/bootstrap.py` | regenerate keys and config from scratch | yes |
| `backend/config.json` | rules, VAPID **public** key, mail subject | yes |
| `backend/vendor/` | pinned Python deps for this machine only | no |
| `~/.config/reminders/vapid_private.pem` | push signing key | no — outside the drive |
| `~/.config/reminders/state.json` | Google refresh token, push subscription, chains | no — outside the drive |
| `bridge/inbox/` | commands from the phone, consumed and deleted | not the contents |
| `bridge/outbox/status.json` | what the phone reads back | not the contents |
| `~/.config/reminders/github-token` | fine-grained PAT, pushes commits | no — outside the drive |

Nothing under `~/.config/reminders/` is reachable through Files or WebDAV, and
nothing there is committed. `.gitignore` enforces the second half.

## One-time setup

### 1. The repository and Pages — done

Live at **https://jbj.github.io/calendar-helper/**

* repository `jbj/calendar-helper`, public
* Pages: branch `main`, folder `/docs`
* only `docs/` is published; `/backend/` and `/bridge/` return 404, verified

To redeploy after a change: commit and `git push`; Pages rebuilds in ~30 s.

### 2. Google OAuth client
1. https://console.cloud.google.com → new project, so nothing else is affected.
2. Enable **Google Calendar API**.
3. Credentials → Create credentials → OAuth client ID → **Web application**.
4. **Authorised JavaScript origin**: `https://<user>.github.io`
   (scheme + host only, no path, no trailing slash).
5. Copy the client ID. The secret is not confidential for a browser app; PKCE is
   what protects the flow. Paste it only if Google refuses without it.
6. Publishing status: **Testing** works, but refresh tokens then expire after
   7 days and only listed *Test users* can connect. *In production* gives a
   permanent token plus an "unverified app" warning — normal for personal use,
   and the right choice here.

The app requests `calendar.events.owned.readonly` — "See the events on Google
calendars you own". Read-only, and narrower than `calendar.events.readonly`,
which would also reach calendars merely *shared* with you. The engine reads only
`/calendars/primary/events`, and you own your primary calendar, so this covers
everything it needs. No write scope, no settings, no sharing.

### 2b. A Google Workspace domain

If your account belongs to a Workspace domain (`knef.dk`), two extra points:

* On the OAuth consent screen, choose **User type: Internal**, not External. Only
  accounts inside `knef.dk` can then consent, no verification is needed, and
  there is no 7-day refresh-token expiry. Internal is only offered when the
  Cloud project lives under the Workspace organisation — sign in with the
  `knef.dk` account when creating the project.
* An app can only read *other* people's calendars through **domain-wide
  delegation**, granted by the Workspace super admin in the Admin console. Do not
  grant it. Without it, OAuth consent is strictly per-user: the app sees only
  what the account that clicked *Connect* can see.
* If the Admin console restricts unconfigured third-party apps, an Internal app
  sidesteps that; an External one may need allowlisting.

### 3. The machine
Already done on this machine: keys are in `~/.config/reminders/` at `600`, the
directory at `700`, and `remind.py` reads them from there.

If it ever needs rebuilding: `python3 backend/bootstrap.py`, then copy the
printed public key into `docs/app.js` as `VAPID_PUBLIC` and redeploy, then
re-enable notifications on the phone.

### 4. Re-enable the schedule
Cron is currently **off**. To arm it:

```bash
(crontab -l 2>/dev/null; echo '* * * * * /usr/bin/python3 "/rool-drive/Reminder App/backend/remind.py" >> "/rool-drive/Reminder App/backend/run.log" 2>&1') | crontab -
```

To disarm: `crontab -r`.

### 4b. Publishing changes
The machine holds a fine-grained PAT scoped to this repository with **Contents:
read and write** only. It is used solely to `git push`.

```bash
cd "/rool-drive/Reminder App"
git add -A && git commit -m "..."
git push "https://x-access-token:$(cat ~/.config/reminders/github-token)@github.com/jbj/calendar-helper.git" main
```

That command puts the token in the process list for a moment; prefer a
credential helper if you will run it often. Never commit it, never paste it into
a file in the repo.

### 5. The phone
1. Machine settings → **File Access** → *Create new*. Use a dedicated credential
   for this app and nothing else, so you can revoke it alone.
2. Open the Pages URL in **Safari**. Chrome cannot install PWAs.
3. Share → **Add to Home Screen**.
4. Open it **from the Home Screen icon**, never from a Safari tab.
5. In *Machine*: Rool file-access **user** and **password**, and the Google client
   ID. Save.
6. **Enable notifications** → Allow.
7. **Connect Google Calendar** → pick the account → accept.
8. **Send test notification** — it arrives within a minute.

## Where each credential lives

| credential | location | if it escapes |
| --- | --- | --- |
| VAPID private key | machine, `~/.config/reminders/`, `600` | regenerate pair, update public key, re-subscribe |
| VAPID public key | `docs/app.js`, phone | harmless by design |
| Google client ID / secret | phone (IndexedDB); ID is also fine in the repo | harmless alone; grants nothing |
| Google refresh token | machine only, `~/.config/reminders/state.json`, `600` | revoke at myaccount.google.com/permissions; read-only scope |
| Drive user + password | phone, **IndexedDB** | revoke in machine settings → File Access |
| GitHub PAT | machine, `~/.config/reminders/github-token`, `600` | revoke at github.com/settings/tokens; only pushes stop |

The drive credential is the one to think about: WebDAV has no path scoping, so it
can read and write all of `/rool-drive`. It is stored in IndexedDB rather than
localStorage, never placed in the DOM or a URL, and never written to the repo or
the outbox. Send it nowhere else.

On the phone, *Delete credentials from this phone* wipes it. Revoking it in
machine settings is the real kill switch.

## The repeat rule

| setting | value | where |
| --- | --- | --- |
| first ping | 10 min before the event | `config.json` → `rules.lead_minutes` |
| repeat | every 3 min | `rules.repeat_interval_minutes` |
| maximum pings | 6 (≈18 min of nagging) | `rules.max_repeats` |
| snooze choices | 5 / 10 / 30 min | `rules.snooze_options` |
| all-day events | skipped | `rules.skip_all_day` |
| quiet hours | off, `[startHour, endHour]` to enable | `rules.quiet_hours` |
| only titles containing | off, a string to enable | `rules.title_match` |

Edit `backend/config.json`; the next run picks it up, no restart.

Behaviour worth knowing:

* **Tapping a notification** opens the app with that event pinned at the top and
  *Snooze* / *Dismiss* buttons. Snooze restarts the countdown after the delay;
  dismiss ends the chain.
* **Notifications replace each other.** One slot per event (the `tag`), so the
  lock screen shows a fresh banner every 3 minutes, not a stack of six.
* **A missed slot catches up once**, not as a burst.
* **Six is the end.** Untapped, an event stops nagging; the next event starts its
  own chain.
* **Subscriptions expire** if you delete and re-add the Home Screen app. Press
  *Enable notifications* again.

## Limits to accept

* iOS decides when a push appears. Low Power Mode and Focus can delay or silence
  it; repeats are a mitigation, not a guarantee.
* Polling once a minute means a ping can land up to ~60 s late.
* The machine sleeps; cron wake-ups are the heartbeat, so a ping can drift to the
  next wake.
* A service worker cannot schedule local notifications on iOS, which is why the
  server holds the clock at all.

## Costs

Free. GitHub Pages on a public repo, Google Calendar API at personal volume, Rool
credits only for the tiny cron run.
