"""Tiny Printify API helper. Token from ~/.config/pajamasdog/printify.env (never printed)."""
import json, os, urllib.request
_env = dict(l.strip().split('=', 1) for l in open(os.path.expanduser('~/.config/pajamasdog/printify.env')) if '=' in l)
TOKEN = _env['PRINTIFY_TOKEN'].strip()
SHOP = 29947959
def call(path, data=None, method=None):
    r = urllib.request.Request('https://api.printify.com/v1/' + path, method=method or ('POST' if data is not None else 'GET'),
        data=None if data is None else json.dumps(data).encode(),
        headers={'Authorization': 'Bearer ' + TOKEN, 'User-Agent': 'pajamasdog-shop', 'Content-Type': 'application/json'})
    try:
        return json.load(urllib.request.urlopen(r, timeout=90))
    except urllib.error.HTTPError as e:
        raise SystemExit(f'Printify {e.code}: {e.read().decode()[:600]}')
