#!/usr/bin/env python3
"""Build an isolated, read-only visual review from the actual discovery source.

No live API calls, credentials, checkout, subscriber sends, or server files are
included. Product media remain on the existing authorized PajamasDog origin.
"""
from pathlib import Path
import argparse
import json
import shutil

ROOT = Path(__file__).resolve().parents[1]
FILES = [
    'discover.css', 'discover.mjs', 'style-core.mjs', 'shop.js',
    'products/feed.json', 'products/prices.json', 'products/colorimgs.json',
    'products/style-config.json', 'products/orders.json',
]

def build(destination):
    destination.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        source = ROOT / name
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.exists():
            shutil.copyfile(source, target)
        elif name == 'products/orders.json':
            target.write_text('{"count":0}\n', encoding='utf-8')
        else:
            raise FileNotFoundError(source)
    html = (ROOT / 'discover.html').read_text(encoding='utf-8')
    html = html.replace('<html ', '<html data-preview="true" ', 1)
    html = '\n'.join(line for line in html.splitlines() if 'src="track.js' not in line)
    # Existing service policies are read on their real origin, without duplicating
    # old submission forms into the private preview.
    script = (destination / 'discover.mjs').read_text(encoding='utf-8')
    for page in ('returns.html', 'privacy.html', 'help.html', 'sizeguide.html', 'partners.html'):
        html = html.replace(f'href="{page}"', f'href="https://pajamasdog.com/{page}" target="_blank" rel="noopener noreferrer"')
        script = script.replace(f'href="{page}"', f'href="https://pajamasdog.com/{page}" target="_blank" rel="noopener noreferrer"')
    (destination / 'discover.mjs').write_text(script, encoding='utf-8')
    for name in ('index.html', 'discover.html'):
        (destination / name).write_text(html + '\n', encoding='utf-8')
    (destination / 'robots.txt').write_text('User-agent: *\nDisallow: /\n', encoding='utf-8')
    print(json.dumps({'output': str(destination), 'mode': 'read-only-preview', 'files': len(FILES) + 3}))

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    build(parser.parse_args().output.resolve())
