#!/usr/bin/env python3
# Firm reason: 2 (protocol schema & compatibility oracle moved under protocols/proto/)
"""Fail a Nostr mirror build if its schema/source inventory or pins drift."""
import hashlib
import json
from pathlib import Path
import re
import sys

HEX64 = re.compile(r'^[0-9a-f]{64}$')


def check(root):
    proto = root / 'protocols/proto'
    manifest = json.loads((proto / 'nostr/MANIFEST.json').read_text())
    upstream_file = root / 'protocols/nostr/nips/manifest.json'
    if upstream_file.is_file():
        upstream = json.loads(upstream_file.read_text())
        commits = {row['name']: row['commit'] for row in upstream['sources']}
        verify_files = True
    else:
        commits = dict(manifest.get('upstream_pins') or {})
        if not commits:
            raise ValueError('Missing Nostr upstream_pins in protocols/proto/nostr/MANIFEST.json')
        verify_files = False
    schemas = {p.relative_to(proto).as_posix() for p in (proto / 'nostr').rglob('*.proto')}
    packages = manifest['packages']
    if manifest['schema'] != 1 or {p['proto'] for p in packages} != schemas or len(packages) != len(schemas):
        raise ValueError('Nostr mirror inventory drift')
    names = set()
    for row in packages:
        expected = '.'.join(Path(row['proto']).parts[:-1])
        if row['package'] != expected or expected in names or row['status'] != 'alpha' or not row['sources']:
            raise ValueError('Invalid mirror registration: ' + expected)
        names.add(expected)
        for source in row['sources']:
            path = Path(source['path'])
            if len(path.parts) < 5 or path.parts[:3] != ('protocols', 'nostr', 'nips') or path.parts[3] not in commits or '..' in path.parts:
                raise ValueError('Invalid NIP source path')
            if source['commit'] != commits[path.parts[3]] or not HEX64.match(source.get('sha256', '')):
                raise ValueError('Stale Nostr mirror: ' + expected + '; review source ' + str(path))
            if verify_files and hashlib.sha256((root / path).read_bytes()).hexdigest() != source['sha256']:
                raise ValueError('Stale Nostr mirror: ' + expected + '; review source ' + str(path))
    print(f'Nostr source pins/hashes: {len(packages)} alpha packages checked')


if __name__ == '__main__':
    try:
        check(Path(__file__).resolve().parents[3])
    except (ValueError, OSError, KeyError) as error:
        sys.exit(str(error))
