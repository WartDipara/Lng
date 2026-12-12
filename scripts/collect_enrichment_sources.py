"""Collect pinned public evidence for vocabulary enrichment, with bounded downloads.

Frequency/Chinese-only sources are evidence, never English learning-card content.
The Wiktionary extract is used with its native sense/example grouping intact.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw/enrichment'
LOCK = ROOT / 'data/enrichment-sources.lock.json'
REPOS = [
    ('ecdict', 'skywind3000/ECDICT', '39cfb9672c0906b63569e0453c2e6abfb9ab182a', 'MIT', ['ecdict.csv', 'stardict.7z', 'README.md', 'LICENSE']),
    ('dictionarydata', 'LinXueyuanStdio/DictionaryData', '032c3cd60cf97ac7e0211a37af152aebb8bf6984', 'Apache-2.0', ['word.csv', 'book.csv', 'README.md', 'LICENSE']),
    ('topwords', 'ScriptSmith/topwords', '9bb693ca6bd69ec396a8d8a6cfacfac90b3643c2', 'CC-BY-SA-4.0', ['counts.txt', 'README.md', 'LICENSE.txt']),
    ('topenglish', 'david47k/top-english-wordlists', 'b7585f32cee8e140001054ad5b0bbf373245c360', 'CC-BY-3.0', ['top_english_words_lower_100000.txt', 'README.md']),
    ('simpledictionary', 'larryschirmer/simple-dictionary', '859a7c0880d18e51c697e3ad513c52df564817b6', 'MIT', ['dictionary.csv', 'README.md', 'LICENSE']),
]


def inventory():
    records = []
    for name, repo, revision, license_name, paths in REPOS:
        for path in paths:
            records.append({'id': f'evidence:{name}-{path.replace(".", "-")}', 'provider': name,
                'revision': revision, 'license': license_name, 'path': path, 'localFile': name + '-' + path,
                'url': f'https://raw.githubusercontent.com/{repo}/{revision}/{path}', 'homepage': f'https://github.com/{repo}'})
    records.append({'id': 'evidence:simplewiktionary', 'provider': 'simplewiktionary', 'revision': 'snapshot-2026-11-15',
        'license': 'CC-BY-SA-4.0', 'path': 'simple-extract.jsonl.gz', 'localFile': 'simple-extract.jsonl.gz',
        'url': 'https://kaikki.org/dictionary/downloads/simple/simple-extract.jsonl.gz',
        'homepage': 'https://kaikki.org/dictionary/rawdata.html'})
    records.append({'id': 'evidence:enwiktionary', 'provider': 'enwiktionary', 'revision': '2026-10-01-extracted-2026-10-30',
        'license': 'CC-BY-SA-4.0', 'path': 'kaikki.org-dictionary-English.jsonl.gz', 'localFile': 'english-extract.jsonl.gz',
        'url': 'https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl.gz',
        'homepage': 'https://kaikki.org/dictionary/English/index.html'})
    return records


def collect(offline=False):
    RAW.mkdir(parents=True, exist_ok=True)
    previous = json.loads(LOCK.read_text()) if LOCK.exists() else None
    if offline and not previous:
        raise ValueError('Collect sources online before building offline')
    records = list(previous['files']) if previous else []
    known = {r['id'] for r in records}
    records += [r for r in inventory() if r['id'] not in known]
    with tempfile.TemporaryDirectory(dir=RAW) as staging:
        def download(record):
            target = RAW / record['localFile']
            if target.exists() and record.get('sha256'):
                with target.open('rb') as file:
                    digest = hashlib.file_digest(file, 'sha256').hexdigest()
                if digest != record['sha256']:
                    raise ValueError('Cached source checksum mismatch: ' + record['id'])
                return record
            if offline:
                raise FileNotFoundError(target)
            request = urllib.request.Request(record['url'], headers={'User-Agent': 'English-in-Practice-vocabulary/2.0'})
            staged = Path(staging) / record['localFile']
            digest = hashlib.sha256(); size = 0
            with urllib.request.urlopen(request, timeout=120) as response, staged.open('wb') as output:
                resolved = response.url
                while chunk := response.read(1024 * 1024):
                    output.write(chunk); digest.update(chunk); size += len(chunk)
                    if size % (64 * 1024 * 1024) == 0:
                        print(f"Downloading {record['provider']}: {size // (1024 * 1024)} MiB", flush=True)
            if record.get('sha256') and digest.hexdigest() != record['sha256']:
                raise ValueError('Remote source changed: ' + record['id'])
            print(f"Downloaded {record['id']}: {size} bytes", flush=True)
            return dict(record, sha256=digest.hexdigest(), bytes=size, resolvedUrl=resolved)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(download, records))
        for record in results:
            staged = Path(staging) / record['localFile']
            if staged.exists(): staged.replace(RAW / record['localFile'])
    manifest = {'schemaVersion': 1, 'retrievedAt': previous['retrievedAt'] if previous else datetime.now(timezone.utc).isoformat(), 'files': results}
    if not offline:
        temp = LOCK.with_suffix('.tmp')
        temp.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8'); temp.replace(LOCK)
    print(json.dumps({'verifiedSources': len(results), 'bytes': sum(r['bytes'] for r in results)}))
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true')
    collect(parser.parse_args().offline)
