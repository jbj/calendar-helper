#!/usr/bin/env python3
"""Reminder engine: runs on the Rool machine from cron, once a minute.

Reads commands the phone drops into  bridge/inbox/  (via WebDAV),
polls Google Calendar, and sends Web Push notifications that repeat
every N minutes until the user snoozes/dismisses or max_repeats is hit.
"""
import json, os, sys, time, datetime as dt, traceback, urllib.parse, urllib.request, urllib.error

# The drive folder may be named anything and each install may sit elsewhere, so
# resolve the root from this file's own location: <root>/backend/remind.py.
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# bundled dependencies (pip --target) so the job survives reboots
sys.path.insert(0, BASE + "/backend/vendor")
BACKEND = BASE + "/backend"
INBOX = BASE + "/bridge/inbox"
OUTBOX = BASE + "/bridge/outbox"
# Non-secret settings live on the drive; anything that grants access lives
# outside it, readable only by this user.
CONFIG = BACKEND + "/config.json"
SECRETS = os.path.expanduser("~/.config/reminders")
STATE = SECRETS + "/state.json"
VAPID_KEY = SECRETS + "/vapid_private.pem"

def log(*a):
    ts = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(ts, *a, flush=True)

def load(p, default):
    try:
        with open(p) as f: return json.load(f)
    except Exception: return default

def save(p, obj, private=False):
    tmp = p + ".tmp"
    with open(tmp, "w") as f: json.dump(obj, f, indent=2)
    if private: os.chmod(tmp, 0o600)
    os.replace(tmp, p)

# ---------- google ----------
def access_token(state):
    g = state.get("google") or {}
    if not g.get("refresh_token") or not g.get("client_id"):
        raise RuntimeError("google_not_connected")
    data = {"client_id": g["client_id"], "refresh_token": g["refresh_token"],
            "grant_type": "refresh_token"}
    if g.get("client_secret"):
        data["client_secret"] = g["client_secret"]
    req = urllib.request.Request("https://oauth2.googleapis.com/token",
        data=urllib.parse.urlencode(data).encode(),
        headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)["access_token"]

def calendar_list(tok):
    """Every calendar this account can see, with its default reminders.

    Each entry: id, summary, primary, owner (accessRole == owner), hidden,
    default_minutes (possibly empty: the calendar has no default reminder).
    """
    url = "https://www.googleapis.com/calendar/v3/users/me/calendarList?" + \
        urllib.parse.urlencode({"maxResults": "250"})
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + tok})
    with urllib.request.urlopen(req, timeout=20) as r:
        items = json.load(r).get("items", [])
    cals = []
    for c in items:
        dr = c.get("defaultReminders") or []
        cals.append({
            "id": c.get("id"),
            "summary": c.get("summary") or c.get("id"),
            "primary": bool(c.get("primary")),
            "owner": c.get("accessRole") == "owner",
            "hidden": bool(c.get("hidden")),
            "default_minutes": [int(d["minutes"]) for d in dr
                                if d.get("minutes") is not None],
        })
    return cals


def event_lead_minutes(e, default_mins, fallback):
    """Minutes before the event to fire, or None if the event has no reminder.

    An event with explicit overrides uses the earliest one. An event that uses
    the calendar default gets the calendar default. `fallback` (the lead time
    set in the app) applies only when the calendar has no defaults but a
    fallback is allowed: Jonas's own calendars. A shared calendar with no
    default reminder passes fallback=None, so those events get no reminder.
    An event with reminders switched off -- including "no notifications" --
    gets None and is skipped.
    """
    rem = e.get("reminders") or {}
    if not rem.get("useDefault", True):
        mins = [int(o["minutes"]) for o in (rem.get("overrides") or [])
                if o.get("minutes") is not None]
        return min(mins) if mins else None
    if default_mins:
        return min(default_mins)
    return fallback


def calendar_events(tok, rules, horizon_min=180):
    now = dt.datetime.now(dt.timezone.utc)
    q = {"timeMin": (now - dt.timedelta(minutes=5)).isoformat().replace("+00:00", "Z"),
         "timeMax": (now + dt.timedelta(minutes=horizon_min)).isoformat().replace("+00:00", "Z"),
         "singleEvents": "true", "orderBy": "startTime", "maxResults": "50"}
    try:
        cals = calendar_list(tok)
    except urllib.error.HTTPError as err:
        # A token granted before shared-calendar support carries event access
        # but not calendar-list access. Fall back to the previous behaviour
        # (primary only, configured lead time) rather than fail every minute.
        if err.code not in (401, 403):
            raise
        log("calendar list unavailable (reconnect Google to include shared calendars)")
        cals = [{"id": "primary", "summary": "Primary", "primary": True,
                 "owner": True, "hidden": False, "default_minutes": []}]

    out, seen = [], set()
    for cal in cals:
        if cal["hidden"]: continue                  # deselected in Google Calendar
        url = ("https://www.googleapis.com/calendar/v3/calendars/"
               + urllib.parse.quote(cal["id"], safe="") + "/events?"
               + urllib.parse.urlencode(q))
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + tok})
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                items = json.load(r).get("items", [])
        except urllib.error.HTTPError as err:
            # One unreadable calendar (revoked share, deleted calendar) must
            # not stop the others.
            log("calendar", cal["summary"], "unavailable:", err.code)
            continue
        # Owned calendars keep the configured lead time when Google reports no
        # defaults; shared calendars without defaults send no reminders.
        fallback = rules.get("lead_minutes", 10) if cal["owner"] else None
        for e in items:
            if e.get("status") == "cancelled": continue
            if rules.get("skip_all_day", True) and "date" in (e.get("start") or {}): continue
            if rules.get("title_match") and rules["title_match"].lower() not in (e.get("summary") or "").lower():
                continue
            st = (e.get("start") or {}).get("dateTime")
            if not st: continue
            lead = event_lead_minutes(e, cal["default_minutes"], fallback)
            if lead is None: continue              # no reminder set on this event
            if e.get("id") in seen: continue       # same event on two calendars
            seen.add(e.get("id"))
            out.append({"id": e.get("id"), "title": e.get("summary") or "(no title)",
                        "start": st, "location": e.get("location") or "",
                        "lead": lead, "calendar": cal["summary"]})
    out.sort(key=lambda x: x["start"])
    return out


def parse_iso(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))

# ---------- push ----------
def send_push(cfg, sub, payload):
    from pywebpush import webpush, WebPushException
    v = cfg["vapid"]
    try:
        webpush(subscription_info=sub, data=json.dumps(payload),
                vapid_private_key=VAPID_KEY, vapid_claims={"sub": v["subject"]},
                headers={"Urgency": "high", "TTL": "300"},
                timeout=20)
        return "ok"
    except WebPushException as e:
        code = getattr(getattr(e, "response", None), "status_code", None)
        if code in (404, 410): return "gone"
        log("push failed:", e)
        return "error:" + str(code)

# ---------- chains ----------
def chain_id(ev):
    return ev["id"] + "@" + ev["start"]

def new_chain(ev, rules, start_ts):
    return {"id": chain_id(ev), "event_id": ev["id"], "title": ev["title"],
            "event_start": ev["start"], "location": ev.get("location", ""),
            "repeats": 0, "next": start_ts, "status": "active", "last_sent": None,
            "interval": rules["repeat_interval_minutes"] * 60,
            "max_repeats": rules["max_repeats"]}

def minute_of_day(ts):
    d = dt.datetime.fromtimestamp(ts)
    return d.hour * 60 + d.minute

def in_quiet_hours(rules, ts):
    qh = rules.get("quiet_hours")
    if not qh: return False
    start, end = qh
    m = minute_of_day(ts)
    return (start * 60 <= m < end * 60) if start < end else (m >= start * 60 or m < end * 60)

# ---------- main ----------
def main():
    cfg = load(CONFIG, None)
    if not cfg: log("no config"); return
    rules = cfg["rules"]
    os.makedirs(SECRETS, exist_ok=True)
    state = load(STATE, {"subscription": None, "google": {}, "chains": {}, "errors": {}})
    if not state.get("chains"): state["chains"] = {}
    now = time.time()

    # one-off migration: earlier versions kept the refresh token in config.json
    legacy = (cfg.get("google") or {}).get("refresh_token")
    if legacy and not (state.get("google") or {}).get("refresh_token"):
        state["google"] = dict(cfg["google"])
        cfg["google"] = {"client_id": "", "client_secret": "", "refresh_token": ""}
        save(CONFIG, cfg)
        log("migrated legacy google credentials out of config.json")

    # 1. inbox commands
    os.makedirs(INBOX, exist_ok=True)
    files = sorted(f for f in os.listdir(INBOX) if f.endswith(".json"))
    for fn in files:
        p = os.path.join(INBOX, fn)
        cmd = load(p, None)
        if cmd is None: continue
        t = cmd.get("type")
        log("cmd", t, fn)
        if t == "login":
            state.setdefault("google", {})
            state["google"]["refresh_token"] = cmd.get("refresh_token", "")
            state["google"]["client_id"] = cmd.get("client_id", "")
            state["google"]["client_secret"] = cmd.get("client_secret", "")
            state["google"]["connected_at"] = int(now)
            state["errors"].pop("google", None)
        elif t == "subscribe":
            state["subscription"] = cmd.get("subscription")
            state["device"] = cmd.get("device")
        elif t == "snooze":
            c = state["chains"].get(cmd.get("chain"))
            if c:
                mins = int(cmd.get("minutes") or 10)
                c["status"] = "active"
                c["repeats"] = 0
                c["next"] = now + mins * 60
                c["last_sent"] = None
        elif t == "dismiss":
            c = state["chains"].get(cmd.get("chain"))
            if c:
                c["status"] = "done"
        elif t == "set_lead":
            try:
                mins = int(cmd.get("minutes"))
            except (TypeError, ValueError):
                log("set_lead ignored: bad minutes")
            else:
                mins = max(0, min(1440, mins))
                rules["lead_minutes"] = mins
                save(CONFIG, cfg)
                log("lead_minutes set to", mins)
        elif t == "test_push":
            if state.get("subscription"):
                send_push(cfg, state["subscription"], {
                    "title": "Test reminder", "body": "If you can read this, push works.",
                    "chain": "test", "tag": "test-" + str(int(now))})
        try: os.remove(p)
        except OSError: pass

    # 2. calendar -> chains
    events = []
    if state.get("google", {}).get("refresh_token"):
        try:
            events = calendar_events(access_token(state), rules)
            state["errors"].pop("google", None)
        except Exception as e:
            state["errors"]["google"] = str(e)[:300]
            log("calendar error:", e)
    for ev in events:
        cid = chain_id(ev)
        if cid in state["chains"]: continue
        lead = int(ev.get("lead", rules["lead_minutes"]))
        remind_at = parse_iso(ev["start"]).timestamp() - lead * 60
        if remind_at > now + 60: continue          # not yet
        if remind_at < now - 900: continue         # already stale
        state["chains"][cid] = new_chain(ev, rules, max(remind_at, now))

    # 3. fire
    fired = False
    for cid, c in list(state["chains"].items()):
        if c["status"] != "active": continue
        if c["repeats"] >= c["max_repeats"]:
            c["status"] = "done"; continue
        if c["next"] > now: continue
        if in_quiet_hours(rules, now): continue
        if not state.get("subscription"):
            c["next"] = now + 60; continue
        if c["next"] < now - c["interval"]:        # machine slept: one ping, not a burst
            c["next"] = now
        mins = int(round((parse_iso(c["event_start"]).timestamp() - now) / 60))
        when = "now" if mins <= 0 else f"in {mins} min"
        body = f"{when}"
        if c.get("location"): body += " · " + c["location"]
        body += f"  ({c['repeats'] + 1}/{c['max_repeats']})"
        r = send_push(cfg, state["subscription"], {
            "title": c["title"], "body": body, "chain": cid, "tag": cid,
            "event_start": c["event_start"], "url": "./"})
        if r == "gone":
            log("subscription gone, clearing")
            state["subscription"] = None
            break
        c["repeats"] += 1
        c["last_sent"] = int(now)
        c["next"] = now + c["interval"]
        if c["repeats"] >= c["max_repeats"]: c["status"] = "done"
        fired = True
        log("pushed", c["title"], c["repeats"])

    # 4. prune old chains
    for cid, c in list(state["chains"].items()):
        try:
            if parse_iso(c["event_start"]).timestamp() < now - 3600:
                del state["chains"][cid]
        except Exception:
            del state["chains"][cid]

    # 5. status snapshot for the app
    sub = state.get("subscription") or {}
    status = {
        "updated": int(now),
        "push_enabled": bool(sub),
        "google_connected": bool(state.get("google", {}).get("refresh_token")),
        "errors": state.get("errors", {}),
        "upcoming": sorted([
            {"chain": cid, "title": c["title"], "event_start": c["event_start"],
             "status": c["status"], "repeats": c["repeats"], "max_repeats": c["max_repeats"],
             "next": c["next"]}
            for cid, c in state["chains"].items()],
            key=lambda x: x["event_start"])[:10],
        "recent_events": [
            {"title": e["title"], "start": e["start"],
             "calendar": e.get("calendar", "")} for e in events[:5]],
        "rules": rules,
        # Published so the web app can subscribe without having the key compiled
        # in. A VAPID public key is not a secret: it is handed to every browser
        # that subscribes. The private half stays on the machine.
        "vapid_public_key": (cfg.get("vapid") or {}).get("public_key", ""),
    }
    os.makedirs(OUTBOX, exist_ok=True)
    save(os.path.join(OUTBOX, "status.json"), status)
    save(STATE, state, private=True)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        log("FATAL\n" + traceback.format_exc())
        sys.exit(1)
