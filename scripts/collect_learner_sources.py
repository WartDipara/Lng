"""Download publisher-owned vocabulary sources, with a reproducible SHA-256 lock.

Only the first run and explicit --refresh update the lock. A changed upstream
file fails closed on ordinary runs. --offline verifies every cached byte.
No tokens, generated headwords, third-party mirrors, or scraped dictionary pages.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import time
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/learner"
LOCK = ROOT / "data/learner-sources.lock.json"
BASE = "https://www.newgeneralservicelist.com"
# Publisher download links, checked on the corresponding official list pages.
LISTS = [
    ("ngsl", "1.2", "new-general-service-list", "NGSL_12_stats.csv", "NGSL_12_with_English_definitions.xlsx"),
    ("nawl", "1.2", "new-academic-word-list", "NAWL_12_alphabetized_description.txt", "NAWL_12_with_en_definitions.csv"),
    ("bsl", "1.2", "business-service-list", "BSL_120_stats.csv", None),
    ("spoken", "1.2", "ngsl-spoken", "NGSL-Spoken_12_stats.csv", None),
    ("fel", "1.2", "fitness-english-list", "FEL_12_stats.csv", None),
    ("moel", "1.0", "medical-oral-english-list", "Oral-English-Medical-Corpus.xlsx", None),
]


def inventory():
    records = []
    for name, version, page, terms, definitions in LISTS:
        for role, file in [("terms", terms), ("definitions", definitions), ("license-page", page)]:
            if not file:
                continue
            records.append({"id": f"publisher:{name}-{role}", "list": name,
                            "version": version, "role": role,
                            "url": f"{BASE}/{file}" if role == "license-page" else f"{BASE}/s/{file}",
                            "homepage": f"{BASE}/{page}", "license": "CC-BY-SA-4.0",
                            "localFile": f"{name}-{role}" + (".html" if role == "license-page" else Path(file).suffix)})
    old = json.loads((ROOT / "data/sources.lock.json").read_text(encoding="utf-8"))
    for item in old["files"]:
        if item["provider"] == "oewn":
            records.append({"id": item["id"], "list": "oewn", "version": item["revision"],
                            "role": "dictionary" if item["path"].endswith(".gz") else "license",
                            "url": item["url"], "homepage": "https://en-word.net/", "license": "CC-BY-4.0 / WordNet license",
                            "localFile": item["localFile"], "sha256": item["sha256"]})
    return records


def fetch(url):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "English-in-Practice-vocabulary/2.0 (source collection)"})
            with urllib.request.urlopen(request, timeout=90) as response:
                return response.read(), response.url
        except (OSError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def collect(offline=False, refresh=False, workers=4):
    if offline and refresh:
        raise ValueError("--offline and --refresh cannot be combined")
    RAW.mkdir(parents=True, exist_ok=True)
    previous = json.loads(LOCK.read_text(encoding="utf-8")) if LOCK.exists() else None
    if offline and not previous:
        raise ValueError("No source lock. Run collection online first.")
    records = inventory() if refresh or not previous else previous["files"]

    def download(record):
        path = RAW / record["localFile"]
        if offline or (path.exists() and record.get("sha256") and not refresh):
            data = path.read_bytes()
            final_url = record.get("resolvedUrl", record["url"])
        else:
            data, final_url = fetch(record["url"])
        digest = hashlib.sha256(data).hexdigest()
        # HTML publisher pages can change decoration; content snapshots are pinned.
        if record.get("sha256") and digest != record["sha256"]:
            raise ValueError(f"Source changed: {record['id']}; inspect before using --refresh")
        if not data or (record["role"] not in ("license-page", "license") and b"<html" in data[:1000].lower()):
            raise ValueError(f"Expected a data file, received an empty file or HTML: {record['id']}")
        if record["role"] == "license-page":
            if b"Attribution-ShareAlike 4.0" not in data:
                raise ValueError(f"Publisher license needs review: {record['id']}")
        return dict(record, sha256=digest, bytes=len(data), resolvedUrl=final_url), data

    # Fail the whole collection if any source or license is unavailable or changed.
    with ThreadPoolExecutor(max_workers=workers) as pool:
        downloaded = list(pool.map(download, records))
    results = [record for record, _ in downloaded]
    manifest = {"schemaVersion": 1, "retrievedAt": previous["retrievedAt"] if previous and not refresh else datetime.now(timezone.utc).isoformat(),
                "files": results}
    if not offline:
        # Stage only after ALL downloads and checks succeed. A failed refresh must
        # not overwrite the cache that belongs to the previous source lock.
        with tempfile.TemporaryDirectory(dir=RAW) as folder:
            for record, data in downloaded:
                staged = Path(folder) / record["localFile"]
                staged.write_bytes(data)
            for record, _ in downloaded:
                (Path(folder) / record["localFile"]).replace(RAW / record["localFile"])
        temp = LOCK.with_suffix(".tmp")
        temp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temp.replace(LOCK)
    print(json.dumps({"verifiedSources": len(results), "bytes": sum(r["bytes"] for r in results), "offline": offline}))
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--refresh", action="store_true", help="Explicitly replace source snapshots after reviewing publisher changes")
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=4)
    args = parser.parse_args()
    collect(args.offline, args.refresh, args.workers)
