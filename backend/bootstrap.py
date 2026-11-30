#!/usr/bin/env python3
"""Regenerate the VAPID keypair, config and folder layout from scratch.

Run only if the setup needs rebuilding: it invalidates every existing push
subscription (each phone must press Enable notifications again) and forgets the
Google connection.
"""
import base64, json, os, sys

# Resolved from this file's location so the install can live under any folder name.
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRETS = os.path.expanduser("~/.config/reminders")
sys.path.insert(0, BASE + "/backend/vendor")
from py_vapid import Vapid
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

# VAPID requires a contact address (mailto: or https:) that push services can
# use to reach the operator. Pass it in; it ends up in the repo's config.json
# otherwise, which would tie the clone to you.
SUBJECT = os.environ.get("VAPID_SUBJECT", "mailto:reminders@example.com")
if not SUBJECT.startswith(("mailto:", "https://")):
    sys.exit("Set VAPID_SUBJECT to a mailto: or https: address, e.g. mailto:you@example.com")

for d in ("backend", "bridge/inbox", "bridge/outbox"):
    os.makedirs(os.path.join(BASE, d), exist_ok=True)
os.makedirs(SECRETS, mode=0o700, exist_ok=True)
os.chmod(SECRETS, 0o700)

v = Vapid()
v.generate_keys()
key_path = os.path.join(SECRETS, "vapid_private.pem")
v.save_key(key_path)
os.chmod(key_path, 0o600)
raw = v.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
pub = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

cfg = {
    "vapid": {"public_key": pub,
              "private_key_path": key_path,
              "subject": SUBJECT},
    "google": {"client_id": "", "client_secret": "", "refresh_token": ""},
    "rules": {"lead_minutes": 10, "repeat_interval_minutes": 3, "max_repeats": 6,
              "snooze_options": [5, 10, 20, 40, 60, 120, 180], "skip_all_day": True,
              "quiet_hours": None, "title_match": None},
}
with open(os.path.join(BASE, "backend/config.json"), "w") as f:
    json.dump(cfg, f, indent=2)
os.chmod(os.path.join(BASE, "backend/config.json"), 0o600)

for p in (os.path.join(SECRETS, "state.json"), os.path.join(BASE, "backend", "run.log")):
    if os.path.exists(p):
        os.remove(p)

print("VAPID public key:", pub)
print()
print("Nothing to paste anywhere: the engine publishes this key in")
print("bridge/outbox/status.json on every run, and the web app reads it from there.")
print("Rebuild any existing subscription by pressing Enable notifications again.")
