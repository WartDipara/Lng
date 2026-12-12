# English in Practice

An offline Android app for vocabulary, spelling and Use of English.
**Practice → Lessons** connects reading, cloze and phrase practice.
**Words → Phrases** lets you build expressions and recall them from memory.
Includes a notebook, progress charts and incremental JSON imports. No account required.

## Download & update

Check **Profile → App updates** or download **English-in-Practice.apk** from [GitHub Releases](https://github.com/WartDipara/Lng/releases).
Install newer versions over the existing app **without uninstalling or clearing data**.
Use **Profile → Library & backups** to export your records before changing phones.

## Build & release

```sh
npm ci
npm run build
```

Requires Windows, Node.js 24+, Python 3, JDK 17 and the Android SDK.
Restore the existing signing key to `android/app/debug.keystore` before building.
The ARM64 + ARM32 APK is written to `output/English-in-Practice.apk`.
Use `npm run build -- -EmulatorTest` for a separate x86_64 test APK.

For a release, update the versions in `package.json` and `app.json`, increase
Android `versionCode`, then push the matching `v*` tag. GitHub Actions builds
and attaches the APK to the Release. Manual runs provide an Actions artifact.
Keep the existing signing key and `ANDROID_KEYSTORE_BASE64` repository secret.

Content schemas and example JSON packs are in `schemas/` and `examples/`.
Practice questions are original exercises, not official IELTS past papers.

## Vocabulary sources

`npm run collect` downloads and verifies official NGSL/NAWL/BSL, spoken,
fitness and medical word lists, then joins source-attributed WordNet meanings.
`npm run build:data` rebuilds from verified local snapshots without a network.
`npm run collect:enrichment` collects pinned public dictionaries and word lists,
then extracts source-aligned Wiktionary meanings and examples. Run `build:data`
afterward. Downloads are development-only; the app uses the compact offline data.
Use `npm run collect -- --refresh` only after reviewing publisher changes.
The importable result is `data/learner-vocabulary.pack.json`; source hashes,
topic rules and coverage gaps are recorded in `data/learner-collection-report.json`
and the accompanying source lock/audit. Dataset attribution is in `data/notices/`.
