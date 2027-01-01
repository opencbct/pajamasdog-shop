#!/usr/bin/env python3
"""Package reviewed Lambda sources and exact installed dependencies; never deploy."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]

def build(output):
    required = [
        'package.json', 'package-lock.json', 'style-core.mjs',
        'products/feed.json', 'products/prices.json', 'products/colorimgs.json',
        'products/style-config.json', 'marketing/weekly-campaign.json',
    ]
    sources = [ROOT / path for path in required]
    sources += sorted(path for path in (ROOT / 'server').rglob('*')
                      if path.is_file() and path.suffix in ('.mjs', '.json'))
    for path in sources:
        if not path.is_file():
            raise SystemExit('Required deployment input missing: ' + str(path.relative_to(ROOT)))
    modules = ROOT / 'node_modules'
    if not (modules / '@aws-sdk/client-dynamodb/package.json').is_file():
        raise SystemExit('Run npm ci --ignore-scripts --no-audit --no-fund first.')
    sources += sorted(path for path in modules.rglob('*') if path.is_file() and not path.is_symlink())
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest = {}
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sources:
            name = path.relative_to(ROOT).as_posix()
            contents = path.read_bytes()
            manifest[name] = hashlib.sha256(contents).hexdigest()
            record = zipfile.ZipInfo(name, (2027, 1, 1, 0, 0, 0))
            record.compress_type = zipfile.ZIP_DEFLATED
            record.external_attr = 0o644 << 16
            archive.writestr(record, contents)
        record = zipfile.ZipInfo('BUILD_MANIFEST.json', (2027, 1, 1, 0, 0, 0))
        record.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(record, json.dumps({'schema': 1, 'files': manifest}, sort_keys=True))
    print(json.dumps({'archive': str(output), 'fileCount': len(manifest),
                      'bytes': output.stat().st_size,
                      'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
                      'deployed': False}))

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'build/pajamasdog-lambda.zip')
    build(parser.parse_args().output)
