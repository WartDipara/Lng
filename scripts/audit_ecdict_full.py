"""Verify and inspect ECDICT's full archive separately from its base CSV."""
import csv
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw/enrichment'
DESTINATION = ROOT / 'data/ecdict-full-audit.json'


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def audit():
    lock = json.loads((ROOT / 'data/enrichment-sources.lock.json').read_text())
    source = next(r for r in lock['files'] if r['localFile'] == 'ecdict-stardict.7z')
    archive = RAW / source['localFile']
    if sha(archive) != source['sha256']:
        raise ValueError('ECDICT archive checksum mismatch')
    destination = RAW / 'ecdict-full/stardict.csv'
    previous = json.loads(DESTINATION.read_text()) if DESTINATION.exists() else {}
    if not (destination.exists() and previous.get('archiveSha256') == source['sha256']
            and previous.get('csvSha256') == sha(destination)):
        with tempfile.TemporaryDirectory(dir=RAW) as directory:
            tool = shutil.which('bsdtar') or shutil.which('tar')
            listing = subprocess.run([tool, '-tf', str(archive)], capture_output=True, text=True) if tool else None
            if listing and listing.returncode == 0 and listing.stdout.strip() == 'stardict.csv':
                subprocess.run([tool, '-xf', str(archive), '-C', directory, 'stardict.csv'], check=True)
            else:
                sys.path.insert(0, str(ROOT / '.local/python'))
                try:
                    import py7zr
                except ImportError as error:
                    raise RuntimeError('Install bsdtar or run: python -m pip install --target .local/python py7zr') from error
                with py7zr.SevenZipFile(archive) as compressed:
                    if compressed.getnames() != ['stardict.csv']:
                        raise ValueError('Unexpected ECDICT archive members')
                    compressed.extract(path=directory, targets=['stardict.csv'])
            destination.parent.mkdir(exist_ok=True)
            (Path(directory) / 'stardict.csv').replace(destination)
    base_words = set()
    with (RAW / 'ecdict-ecdict.csv').open(encoding='utf-8-sig', newline='') as f:
        for row in csv.DictReader(f):
            base_words.add(row['word'])
    legacy = json.loads(gzip.decompress((ROOT / 'data/vocabulary.json.gz').read_bytes()))
    lemmas = {w['headword'] for w in legacy['vocabulary']}
    count = english = chinese = detail = example_payloads = 0
    all_words = set(); common = set(); corroborated = set()
    with destination.open(encoding='utf-8-sig', newline='') as f:
        for row in csv.DictReader(f):
            count += 1; all_words.add(row['word'])
            english += bool(row.get('definition')); chinese += bool(row.get('translation'))
            detail += bool(row.get('detail'))
            if row.get('detail'):
                try:
                    payload = json.loads(row['detail'])
                except ValueError:
                    payload = None
                example_payloads += bool(isinstance(payload, dict) and (payload.get('examples') or payload.get('example')))
            if row['word'] in lemmas:
                corroborated.add(row['word'])
            if row.get('oxford') == '1' or int(row.get('collins') or 0) > 0:
                common.add(row['word'])
    report = {'sourceUrl': source['url'], 'sourceRevision': source['revision'],
        'archiveSha256': source['sha256'], 'csvSha256': sha(destination),
        'rows': count, 'uniqueHeadwords': len(all_words), 'additionalHeadwordsBeyondBaseCsv': len(all_words - base_words),
        'nonemptyEnglishDefinitions': english, 'nonemptyChineseTranslations': chinese,
        'nonemptyDetailFields': detail, 'structuredExamplePayloads': example_payloads,
        'wordNetCorroborated': len(corroborated), 'learnerMarked': len(common),
        'scope': 'Full stardict.7z, not the smaller ecdict.csv. Tokens, phrases and inflections are not counted as complete learning cards.'}
    DESTINATION.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report))


if __name__ == '__main__':
    audit()
