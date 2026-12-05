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

* **A Rool machine is the backend.** It runs the engine every minute, holds the
  VAPID keys, polls Calendar and sends the pushes. It wakes from sleep for the
  cron job, so it keeps working while you are not using it.
* **The page is static files** in `docs/`, published by GitHub Pages from this
  repository. It has no server of its own.

## What Rool cannot do

A Rool machine has no public HTTPS address: its WebDAV endpoint
(`https://<machine>.files.rool.cloud`) sits behind a login. iOS needs a public
HTTPS page before it will install a Home Screen app and hand out a push
subscription. GitHub Pages supplies exactly that and nothing else.

## What you need

* a Rool machine on any plan (the free standard plan is enough),
* a GitHub account, for the public page,
* a Google account with a calendar,
* an iPhone on iOS 16.4 or later, using Safari.

One install serves one phone and one Google account. Two people each run their own
copy: separate repository, separate machine folder, separate VAPID keypair.

## Layout

| path | what | in the public repo? |
| --- | --- | --- |
| `docs/` | the PWA — GitHub Pages serves this folder | yes |
| `backend/remind.py` | the engine, cron every minute | yes |
| `backend/bootstrap.py` | regenerate keys and config from scratch | yes |
| `backend/config.example.json` | template for the file below | yes |
| `backend/config.json` | this install's rules and VAPID **public** key | no — written by `bootstrap.py` |
| `backend/vendor/` | pinned Python deps for this machine only | no |
| `~/.config/reminders/vapid_private.pem` | push signing key | no — outside the drive |
| `~/.config/reminders/state.json` | Google refresh token, push subscription, chains | no — outside the drive |
| `bridge/inbox/` | commands from the phone, consumed and deleted | not the contents |
| `bridge/outbox/status.json` | what the phone reads back | not the contents |
| `~/.config/reminders/github-token` | fine-grained PAT, pushes commits | no — outside the drive |

Nothing under `~/.config/reminders/` is reachable through Files or WebDAV, and
nothing there is committed. `.gitignore` enforces the second half.

The install lives in a folder named **`Reminder App`** in `/rool-drive`. If you
want another name, change `FOLDER` in `docs/app.js` to match — that constant is
the only place the name appears.

## One-time setup

### 1. The repository and Pages

1. Fork this repository, or copy it into a new one of your own. It must be
   **public**: Pages on a private repository needs a paid GitHub plan.
2. Settings → Pages: source **Deploy from a branch**, branch `main`, folder
   `/docs`. Save.
3. Wait about a minute. The app is then at
   `https://<user>.github.io/<repository>/` — for the default names,
   `https://<user>.github.io/calendar-helper/`.

Only `docs/` is published. `/backend/` and `/bridge/` are not served; check that
with `curl` if you like.

To redeploy after a change: commit and `git push`; Pages rebuilds in ~30 s.

### 2. Google OAuth client
1. https://console.cloud.google.com → new project, so nothing else is affected.
2. Enable **Google Calendar API**.
3. Credentials → Create credentials → OAuth client ID → **Web application**.
4. **Authorised JavaScript origins**: `https://<user>.github.io`
   (scheme + host only, no path, no trailing slash).
5. **Authorised redirect URIs**: `https://<user>.github.io/calendar-helper/`
   — with the trailing slash, exactly as written. This is the field that
   produces `redirect_uri_mismatch`, and it is *not* the same field as the
   JavaScript origin. Google compares it as a byte-for-byte string.

   | value | result |
   | --- | --- |
   | `https://<user>.github.io/calendar-helper/` | correct |
   | `https://<user>.github.io` | mismatch — no path |
   | `https://<user>.github.io/calendar-helper` | mismatch — no trailing slash |
   | `http://…` | mismatch — must be https |
   | either one pasted into *JavaScript origins* | mismatch — wrong field |

6. Copy **both** the client ID and the **client secret**. The secret is not
   optional: a *Web application* client is a confidential client and Google
   rejects the token exchange without it. PKCE does not replace it.
7. OAuth consent screen → **User type: Internal** if the project sits under a
   Workspace organisation (see 2b). Otherwise **External**, and press
   *Publish app* on the **Audience** tab — while it stays in *Testing*, refresh
   tokens expire after 7 days. There is no *Publish app* button on an Internal
   app; it is already restricted and its tokens do not expire.

The app requests two read-only scopes: `calendar.events.readonly` — "See the
events on all your calendars", including calendars shared with you — and
`calendar.calendarlist.readonly` — "See your calendar list and its settings",
which is how each calendar's default reminders are read. Both are needed: the
engine watches every calendar the account can see, and it must know whether a
shared calendar has default reminders of its own. No write scope, no sharing
changes. Both scopes are marked *sensitive* by Google, so an External app may
show the "Google hasn't verified this app" warning on the consent screen; press
*Continue*.

If the app was connected before shared-calendar support, the stored token lacks
these scopes. Open the app, press **Connect Google** again, and choose the
account: the new consent replaces the old token, and no reminders are missed in
the meantime (the engine falls back to the primary calendar).

### 2b. A Google Workspace domain

If your account belongs to a Google Workspace domain, two extra points:

* On the OAuth consent screen, choose **User type: Internal**, not External. Only
  accounts inside your domain can then consent, no verification is needed, and
  there is no 7-day refresh-token expiry. Internal is only offered when the
  Cloud project lives under the Workspace organisation — sign in with the
  domain account when creating the project.
* An app can only read *other* people's calendars through **domain-wide
  delegation**, granted by the Workspace super admin in the Admin console. Do not
  grant it. Without it, OAuth consent is strictly per-user: the app sees only
  what the account that clicked *Connect* can see.
* If the Admin console restricts unconfigured third-party apps, an Internal app
  sidesteps that; an External one may need allowlisting.

### 3. The machine

In the Rool app, open **Files** (or the drive) and create a folder named
**`Reminder App`**, then copy this repository's contents into it — at minimum
`backend/` and `docs/`. That path is what the engine and the phone both expect.

In a terminal on the machine (or by asking it to do this):

```bash
cd "/rool-drive/Reminder App"
python3 -m pip install --target backend/vendor -r backend/requirements.txt
VAPID_SUBJECT="mailto:you@example.com" python3 backend/bootstrap.py
```

`bootstrap.py` generates the VAPID keypair, writes `backend/config.json` from
`backend/config.example.json`, creates the bridge folders, and prints the public
key. Set `VAPID_SUBJECT` to a `mailto:` or `https:` address you actually read:
push services use it to contact the operator of an app that misbehaves.

Nothing needs to be copied into the web app. The engine publishes the public key
in `bridge/outbox/status.json` on every run and the app reads it from there, so a
clone of this repo works against any machine and a rotated keypair needs no
redeploy.

Size: the app is about 1 MB of drive, almost all of it `backend/vendor/`.

### 4. The schedule
Arm it yourself — nothing does this for you. Add one line:

```bash
(crontab -l 2>/dev/null; echo '* * * * * cd "/rool-drive/Reminder App" && /usr/bin/python3 backend/remind.py >> backend/run.log 2>&1') | crontab -
```

Verify with `crontab -l`; it should show:

```cron
* * * * * cd "/rool-drive/Reminder App" && /usr/bin/python3 backend/remind.py >> backend/run.log 2>&1
```

To disarm: `crontab -r`. To re-arm, run the line above again.

The `cd` matters: without it the engine cannot find the folder at all.

**Arm cron before testing anything.** The test push is not a special path — it is
a command in the inbox, processed by the same engine. With cron off, *Send test
notification* queues silently and nothing ever happens. That misdiagnosis cost an
hour once; do not repeat it.

To confirm the engine is actually ticking rather than merely installed, watch
`updated` in `bridge/outbox/status.json` move: `jq .updated` twice a minute apart.

### 4b. Publishing changes

The web app is just files, so if you edit `docs/` you have to get them back to
GitHub. Easiest is to keep the repository cloned on the machine and push from
there with a **fine-grained PAT** limited to that one repository and to
*Contents: read and write*.

```bash
cd "/rool-drive/Reminder App"
git add -A && git commit -m "..."
git push "https://x-access-token:$(cat ~/.config/reminders/github-token)@github.com/<user>/<repository>.git" main
```

That command puts the token in the process list for a moment; prefer a
credential helper if you will run it often. Never commit it, never paste it into
a file in the repo. Keep it in `~/.config/reminders/github-token`, `600`, which
is outside the drive and so unreachable over WebDAV.

### 5. The phone
1. Machine settings → **File Access** → *Create new*. Use a dedicated credential
   for this app and nothing else, so you can revoke it alone.
2. Open the Pages URL in **Safari**. Chrome cannot install PWAs.
3. Share → **Add to Home Screen**.
4. Open it **from the Home Screen icon**, never from a Safari tab.
5. In *Machine*: the **machine address** — `https://<machine>.files.rool.cloud`,
   the WebDAV root shown on the File Access page — then the file-access
   **username** and **password**, the Google client ID and the client secret.
   Save.

   The address must be the `files.` host, with no path on the end. The username
   starts with `rooldav_` — it is *not* your Rool account email, whatever an older
   label may have said. Copy it without a trailing space, and give the password no
   autocapitalised first letter.
6. **Enable notifications** → Allow.
7. **Connect Google Calendar** → pick the account → accept.
8. **Send test notification** — it arrives within a minute.

## Where each credential lives

| credential | location | if it escapes |
| --- | --- | --- |
| VAPID private key | machine, `~/.config/reminders/`, `600` | run `bootstrap.py` again, then re-subscribe |
| VAPID public key | `bridge/outbox/status.json`, read by the phone | harmless by design — browsers are given it |
| Google client ID / secret | phone (IndexedDB); ID is also fine in the repo | harmless alone; grants nothing |
| Google refresh token | machine only, `~/.config/reminders/state.json`, `600` | revoke at myaccount.google.com/permissions; read-only scopes |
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
| snooze choices | 5 / 10 / 20 / 40 min, 1 / 2 / 3 h | `rules.snooze_options` |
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
  own chain. A *dismiss* ends it immediately.
* **A snooze resets the counter to 0**, so snoozing twice gives twelve pings, not
  six. The cap is per cycle, not per event — deliberate, and how alarm clocks
  behave.
* **Repeats arrive every 3–4 minutes, not exactly 3.** Cron ticks once a minute,
  so each repeat carries up to 60 s of slack. The interval is measured from the
  actual send, so the error does not accumulate.
* **An event created less than ~1 minute before its lead time can be missed.**
  Google's API indexes new events with a short delay, and the lead point has
  already passed by the time the engine sees it. Create events more than a minute
  ahead and this never bites.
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

Free in credits, with one thing worth understanding.

**Cron wake-ups cost nothing.** Rool credits pay for model tokens, `web-search`
and `read-webpage` — not for compute on your own machine. Measured: the engine
fired roughly 670 times overnight and the spend log recorded zero entries. Run it
every minute forever; the balance will not move.

What does cost credits is talking to the AI — each exchange with the machine, and
the model calls behind tool use. On the standard plan 480 credits refill per day,
and a light research turn measured about 23 credits. GitHub Pages and the Calendar
API are free at this volume. The push itself is a plain HTTPS request to Apple.

## When a reminder fires

The lead time comes from the event, not a single global setting:

1. **The event's own reminder**, if you customised it in Google Calendar
   (*Custom → 1 minute before*). Earliest reminder wins.
2. **The calendar's default reminders**, if the event uses them. Each calendar
   carries its own defaults, including calendars shared with you.
3. **The fallback lead time**, set in the app under **Reminders → Default lead
   time**, stored as `rules.lead_minutes` in `backend/config.json` — but only for
   calendars you *own* and that have no default reminder.

So: events with a custom reminder in Google Calendar use exactly that. An event
using its calendar's default gets that default. On a shared calendar with no
default reminders, events send nothing — that is deliberate, not a missed
reminder. Only your own calendars with no defaults fall back to the lead time,
which you control from the phone:

```bash
cd "/rool-drive/Reminder App"
echo '{"type":"set_lead","minutes":5}' \
  > bridge/inbox/$(date -u +%Y%m%dT%H%M%SZ)-lead.json
```

The engine applies it on its next run (≤60 s) and writes it back into
`config.json`. Values are clamped to 0–1440.

### Once a chain has started it keeps going

Deliberately, a chain is **not** tied to the event time: it keeps nagging every
3 minutes up to 6 times even after the event has started, or after it was due to
finish. Some events are really just reminders; some start late; a notification
that stops caring at the start time is useless precisely when you are late.

Only two things end a chain: reaching `max_repeats`, or a **dismiss**. Left alone,
a chain for an event that started long ago will keep firing its remaining pings —
so dismiss it on the notification when you no longer need it.

To dismiss by hand:

```bash
cd "/rool-drive/Reminder App"
echo '{"type":"dismiss","chain":"<CHAIN-ID>","at":'$(date +%s)'}' \
  > bridge/inbox/$(date -u +%Y%m%dT%H%M%SZ)-dismiss.json
```

The chain ID is in `bridge/outbox/status.json` under `upcoming[].chain`.

## Why reminders aren't marked "urgent" on iPhone

Push requests now carry `Urgency: high` and `TTL: 300`, which affects how fast
Apple's service delivers them and stops a stale reminder being delivered an hour
late. It does **not** make them Time Sensitive or Critical.

That is not something this app can turn on. On iOS, breaking through Focus and
Do Not Disturb requires the `time-sensitive` interruption level, or Critical
Alerts, which need a native app, an entitlement from Apple, and (for Critical
Alerts) a specific approval that is only given to things like medical and safety
apps. Web Push has no API for either level — WebKit does not expose it — so a Home
Screen web app's notifications are always ordinary ones.

What you can do on the device:

- **Settings → Notifications → the web app** — keep *Allow Notifications* on, and
  make sure *Deliver Quietly* is not the mode; that one puts them straight into
  Notification Centre with no sound.
- **Check the current Focus.** A Focus that does not allow this app will silence
  it. iOS keys Focus settings on the manifest `id` plus the Home Screen name, so
  renaming the icon can detach it from settings you made earlier.
- **Don't leave one unanswered for long.** Each chain uses up its 6 pings in 15
  minutes and then stops, so a reminder silenced by Focus is simply lost.

If you need guaranteed interruption, the honest answer is a native app (or a
native app wrapper), which is a much bigger project than this one.

## Troubleshooting, in the order these actually bit us

| symptom | cause | fix |
| --- | --- | --- |
| `redirect_uri_mismatch` | value in *JavaScript origins* instead of *Authorised redirect URIs*, or no trailing slash | section 2, step 5 — exact string |
| `client_secret is missing` | Web application clients are confidential clients | section 2, step 6 — the secret is required |
| toast says connected, page says "not connected" | the app polled `status.json` before the engine ran the `login` command | wait ≤60 s; fixed in `2b7bade` to show "connecting…" |
| test push never arrives | cron off, so the inbox is never read | section 4 |
| save "does nothing" | it did save; there is no spinner | confirm in IndexedDB, not localStorage |
| notification arrives but no event is ever seen | Google not connected, or `google_connected: false` in status | finish section 2 and step 7 |
| push works in Safari tab, not from the icon | iOS only grants push to Home Screen installs | add to Home Screen, open from the icon |

Diagnostics, in order of usefulness:

```bash
cd "/rool-drive/Reminder App"
jq '{updated, push_enabled, google_connected, upcoming, errors}' bridge/outbox/status.json
tail -20 backend/run.log          # commands received, pushes sent, calendar errors
ls bridge/inbox                   # anything stuck here means cron is not running
jq '.chains' ~/.config/reminders/state.json   # per-event counters and timers
```

To exercise the whole chain without waiting for a real event:

```bash
cd "/rool-drive/Reminder App" && python3 backend/remind.py
```

Run it by hand any time; it is idempotent and safe alongside cron.

## Deployment notes

* If you give the machine a PAT, make it fine-grained: one repository,
  *Contents: read and write*, nothing else. Then check the claim rather than
  assuming it — the owner listing, the search API and the org endpoints should
  show no private repositories it can reach.
* `git push` from this machine needs the token inline, because no credential
  helper is configured:

  ```bash
  T=$(cat ~/.config/reminders/github-token)
  git push "https://x-access-token:${T}@github.com/<user>/<repository>.git" main
  ```

* Pages rebuilds in about a minute. Verify what actually deployed rather than
  trusting the push:

  ```bash
  curl -s https://<user>.github.io/<repository>/app.js | grep -n "redirectUri"
  ```

* The Home Screen app caches hard. After a deploy, force-close it from the app
  switcher and reopen, or the old `app.js` keeps running.

## If you want to stop this entirely

Three independent switches, in increasing severity:

1. `crontab -r` — the engine stops; nothing more is sent, nothing is lost.
2. Revoke the file-access credential in machine settings → File Access — the
   phone can no longer read or write the bridge.
3. Revoke the app at <https://myaccount.google.com/permissions> — the refresh
   token dies, so even a running engine can read nothing.
