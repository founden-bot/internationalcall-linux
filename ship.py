#!/usr/bin/env python3
"""Sends the Linux app to the Snap Store and keeps its store page. Run with the macaroon library the store's sign-in uses:

  uv run --with pymacaroons python linux/ship.py upload <file.snap> [<file.snap> ...]   # each file goes to the stable channel
  uv run --with pymacaroons python linux/ship.py page [<picture.png> ...]                # texts from snapcraft.yaml + every picture (none named: store/pictures)
  uv run --with pymacaroons python linux/ship.py status                                  # channels, revisions, weekly users
  uv run --with pymacaroons python linux/ship.py register <name>                         # a snap name for our account

Signs in as the company's Ubuntu One account (login.ubuntu.com in the company's saved accounts); nothing is stored or printed.
"""
import hashlib, json, mimetypes, os, re, sys, time, urllib.error, urllib.request, uuid
from datetime import date, timedelta
from pathlib import Path
from pymacaroons import Macaroon

HERE = Path(__file__).resolve().parent
STORE, SSO, FILES = "https://dashboard.snapcraft.io", "https://login.ubuntu.com", "https://storage.snapcraftcontent.com"
NAME = "international-call"


def call(url, body=None, headers=None, method=None, raw=False):
    data = body if raw or body is None else json.dumps(body).encode()
    head = {"Accept": "application/json, application/hal+json", "User-Agent": "international-call-publisher/1.0", **({} if raw or body is None else {"Content-Type": "application/json"}), **(headers or {})}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=head, method=method), timeout=600) as r:
            text = r.read().decode()
            return r.status, json.loads(text) if text[:1] in "[{" else text
    except urllib.error.HTTPError as e:
        text = e.read().decode(errors="replace")
        return e.code, json.loads(text) if text[:1] in "[{" else text


def account():
    base, cid, token = (os.environ[k] for k in ("FOUNDEN_BACKEND_URL", "FOUNDEN_COMPANY_ID", "FOUNDEN_API_TOKEN"))
    _, got = call(f"{base}/enterprise/companies/{cid}/accounts?site=ubuntu.com", headers={"Authorization": f"Bearer {token}"})
    for a in got if isinstance(got, list) else got.get("accounts", []):
        login = next((l for l in ([a.get("login")] + list(a.get("logins") or [])) if l and "@" in str(l)), None)
        if a.get("password") and login:
            return login, a["password"]
    sys.exit("no saved Ubuntu One account with a password")


def sign_in():
    email, password = account()
    code, root = call(f"{STORE}/dev/api/acl/", {"permissions": ["package_access", "package_upload", "package_manage"]})
    if code != 200:
        sys.exit(f"the store refused the sign-in request: {code} {root}")
    root = Macaroon.deserialize(root["macaroon"])
    caveat = next(c.caveat_id for c in root.caveats if c.location == "login.ubuntu.com")
    code, got = call(f"{SSO}/api/v2/tokens/discharge", {"email": email, "password": password, "caveat_id": caveat})
    if code != 200:
        sys.exit(f"Ubuntu One refused the sign-in: {code} {got.get('code') if isinstance(got, dict) else ''}")
    bound = root.prepare_for_request(Macaroon.deserialize(got["discharge_macaroon"]))
    return {"Authorization": f'Macaroon root="{root.serialize()}", discharge="{bound.serialize()}"'}


def multipart(parts):
    edge = uuid.uuid4().hex
    out = b""
    for name, filename, content, kind in parts:
        out += f'--{edge}\r\nContent-Disposition: form-data; name="{name}"'.encode()
        out += f'; filename="{filename}"\r\nContent-Type: {kind}\r\n\r\n'.encode() if filename else b"\r\n\r\n"
        out += content + b"\r\n"
    return out + f"--{edge}--\r\n".encode(), {"Content-Type": f"multipart/form-data; boundary={edge}"}


def snap_id(auth):
    _, info = call(f"{STORE}/dev/api/account", headers=auth)
    return info["snaps"]["16"][NAME]["snap-id"]


def upload(files):
    auth = sign_in()
    for f in map(Path, files):
        body, head = multipart([("binary", f.name, f.read_bytes(), "application/octet-stream")])
        code, got = call(f"{FILES}/unscanned-upload/", body, head, "POST", raw=True)
        if code != 200 or not got.get("successful"):
            sys.exit(f"{f.name}: the file did not go up: {code} {got}")
        code, got = call(f"{STORE}/dev/api/snap-push/", {"name": NAME, "updown_id": got["upload_id"], "series": "16", "binary_filesize": f.stat().st_size, "channels": ["stable"]}, auth)
        print(f.name, code, {k: v for k, v in got.items() if k != "status_url"} if isinstance(got, dict) else got)
        url = got.get("status_details_url") if isinstance(got, dict) else None
        for _ in range(60 if url else 0):
            time.sleep(6)
            _, st = call(url, headers=auth)
            if st.get("processed"):
                print(json.dumps(st, indent=1)[:3000])
                break


def listing():
    """The store page's words come from snapcraft.yaml, so the package and the page never say two different things."""
    y = (HERE / "snap/snapcraft.yaml").read_text()
    one = lambda k: re.search(rf"^{k}: *(.+)$", y, re.M).group(1).strip().strip('"')
    text = re.search(r"^description: \|\n((?:  .*\n|\n)+)", y, re.M).group(1)
    return {"title": one("title"), "summary": one("summary"), "description": "\n".join(l[2:] for l in text.split("\n")).strip(), "license": one("license"), "website": one("website"), "contact": "mailto:" + one("contact"), "categories": ["social", "utilities"], "private": False, "unlisted": False}


def page(pictures):
    """Sends the words and ALL the pictures: the store drops every screenshot that is not in this call (24 Dec 2026: a run
    that named none took the four off the page), so with none named it sends linux/store/pictures."""
    pictures = pictures or sorted((HERE / "store/pictures").glob("*.png"))
    if not pictures:
        sys.exit("no pictures in store/pictures: sending the page now would take the screenshots off it")
    auth = sign_in()
    sid = snap_id(auth)
    code, got = call(f"{STORE}/dev/api/snaps/{sid}/metadata", listing(), auth, "PUT")
    print("texts", code, json.dumps(got)[:900])
    files = [("icon", HERE / "snap/gui/international-call.png")] + [("screenshot", Path(p)) for p in pictures]
    info = [{"key": f"f{i}", "type": kind, "filename": f.name, "hash": hashlib.sha256(f.read_bytes()).hexdigest()} for i, (kind, f) in enumerate(files)]
    body, head = multipart([("info", None, json.dumps(info).encode(), "")] + [(f"f{i}", f.name, f.read_bytes(), mimetypes.guess_type(f.name)[0]) for i, (_, f) in enumerate(files)])
    code, got = call(f"{STORE}/dev/api/snaps/{sid}/binary-metadata", body, {**auth, **head}, "PUT", raw=True)
    print("pictures", code, json.dumps(got)[:900])


def status():
    auth = sign_in()
    _, info = call(f"{STORE}/dev/api/account", headers=auth)
    print("publisher:", info.get("username"), "|", info.get("displayname"), "|", {n: {k: s.get(k) for k in ("status", "snap-id", "private")} for n, s in info.get("snaps", {}).get("16", {}).items()})
    sid = info.get("snaps", {}).get("16", {}).get(NAME, {}).get("snap-id")
    if not sid:
        return
    _, st = call(f"{STORE}/dev/api/snaps/{sid}/state", headers=auth)
    print(json.dumps(st)[:1500])
    end = date.today() - timedelta(days=1)
    metrics = [{"metric_name": m, "snap_id": sid, "start": str(end - timedelta(days=30)), "end": str(end)} for m in ("weekly_installed_base_by_country", "weekly_device_change")]
    _, got = call(f"{STORE}/dev/api/snaps/metrics", {"filters": metrics}, auth)
    print(json.dumps(got)[:2500])


if __name__ == "__main__":
    what, rest = (sys.argv[1] if len(sys.argv) > 1 else "status"), sys.argv[2:]
    if what == "upload": upload(rest)
    elif what == "page": page(rest)
    elif what == "register": print(call(f"{STORE}/dev/api/register-name/", {"snap_name": rest[0], "series": "16"}, sign_in()))
    else: status()
