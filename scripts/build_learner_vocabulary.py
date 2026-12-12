"""Build a source-traceable learner dictionary; never expand numeric/inflected lists.

Only publisher headwords, explicitly selected topic terms and WordNet senses with
an explicit subject-domain relation are candidates. All require an actual gloss.
Publisher glosses stay in their own senses: they are NOT blindly joined to the
first WordNet meaning. Missing examples/synonyms are reported, not manufactured.
"""
import argparse
from collections import Counter, defaultdict
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

try:
    from .collect_learner_sources import collect, ROOT, RAW
    from .learner_quality import prepare_enrichment, quality_report, refine_word, validate_editorial
except ImportError:
    from collect_learner_sources import collect, ROOT, RAW
    from learner_quality import prepare_enrichment, quality_report, refine_word, validate_editorial

NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
AFFIXES = {"anti", "non", "neo", "multi", "micro", "mid", "pre", "un"}
PARTS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb", "adj": "adjective", "adv": "adverb", "prep": "preposition", "pron": "pronoun", "conj": "conjunction"}


def normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).replace("’", "'").strip().split())


def rejection_reason(word):
    if not word:
        return "empty"
    if any(c.isdigit() for c in word):
        return "numeric-expression-or-ordinal"
    if len(word) > 70 or len(word.split()) > 7:
        return "not-a-headword"
    if not re.fullmatch(r"[A-Za-zÀ-ÖØ-öø-ÿ]+(?:[ '\-][A-Za-zÀ-ÖØ-öø-ÿ]+)*", word):
        return "malformed-headword"
    if word.lower() in AFFIXES:
        return "bound-affix"
    if len(word) == 1 and word not in {"a", "I"}:
        return "isolated-letter"
    return None


def xlsx_rows(path):
    """Read cells by column, not position: missing cells must never shift a gloss."""
    with zipfile.ZipFile(path) as archive:
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ["".join(t.text or "" for t in e.findall(".//s:t", NS))
                       for e in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
        sheet = ET.fromstring(archive.read("xl/worksheets/sheet1.xml"))
        for row in sheet.findall(".//s:row", NS):
            cells = {}
            for cell in row.findall("s:c", NS):
                column = re.sub(r"\d", "", cell.attrib["r"])
                text = cell.findtext("s:v", "", NS)
                if cell.get("t") == "s":
                    text = strings[int(text)] if text else ""
                elif cell.get("t") == "inlineStr":
                    text = "".join(t.text or "" for t in cell.findall(".//s:t", NS))
                cells[column] = normalize(text)
            yield int(row.attrib["r"]), cells


def csv_rows(path, header):
    text = path.read_text(encoding="utf-8-sig")
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if line.startswith(header)), None)
    if start is None:
        raise ValueError(f"Publisher CSV format changed: {path.name}")
    for row_number, row in enumerate(csv.DictReader(io.StringIO("\n".join(lines[start:]))), start + 2):
        yield row_number, row


def parse_terms(record):
    path = RAW / record["localFile"]
    name = record["list"]
    if name == "moel":
        rows = ((number, cells.get("A", ""), None) for number, cells in xlsx_rows(path))
    elif name == "nawl":
        lines = path.read_text(encoding="utf-8-sig").splitlines()
        # The official file has a corpus description and references before a blank line.
        reference_end = max(i for i, line in enumerate(lines) if "Retrieved from" in line)
        start = next(i for i in range(reference_end + 1, len(lines)) if lines[i].strip())
        rows = ((i + 1, line, None) for i, line in enumerate(lines) if i >= start)
    else:
        header, column, rank_key = {"ngsl": ("Lemma,", "Lemma", "SFI Rank"), "spoken": ("Lemma,", "Lemma", "Rank"),
                                "bsl": ("Word,", "Word", "BSL Rank"), "fel": ("Word,", "Word", "FEL Rank")}[name]
        rows = ((number, row.get(column, ""), int(row[rank_key]) if row.get(rank_key, "").isdigit() else None)
                for number, row in csv_rows(path, header))
    for line, raw, rank in rows:
        raw = normalize(raw or "")
        if not raw:
            continue
        # MOEL supplies parenthetical abbreviations; retain the full term only.
        word = re.sub(r"\s*\([^)]*\)\s*", " ", raw)
        # Spreadsheet boolean conversion in the publisher CSV is not casing evidence.
        if word in {"TRUE", "FALSE"}:
            word = word.lower()
        # FEL explicitly supplies alternatives separated by '/'; do not invent forms.
        for alternative in word.split("/"):
            yield {"headword": normalize(alternative), "sourceId": record["id"], "line": line, "raw": raw, "rank": rank}


def parse_definitions(record):
    path = RAW / record["localFile"]
    if record["list"] == "ngsl":
        rows = ((line, cells.get("A", ""), cells.get("B", ""), "word")
                for line, cells in xlsx_rows(path) if line > 1)
    else:
        rows = ((line, row.get("Meanings", ""), row.get("English Definition", ""), row.get("POS", "word"))
                for line, row in csv_rows(path, "Meanings,"))
    for line, word, gloss, pos in rows:
        if not word:
            continue
        yield {"headword": normalize(word), "definition": normalize(gloss), "partOfSpeech": PARTS.get(pos, pos or "word"),
               "sourceId": record["id"], "line": line}


def digest_id(prefix, text):
    return prefix + hashlib.sha256(text.encode()).hexdigest()[:24]


def build(manifest):
    topics_file = ROOT / "data/vocabulary-topics.json"
    topic_config = json.loads(topics_file.read_text(encoding="utf-8"))
    topics = topic_config["topics"]
    preferred_senses = topic_config.get("preferredSenses", {})
    definition_aliases = topic_config.get("definitionAliases", {})
    candidates = defaultdict(lambda: {"topics": set(), "provenance": [], "definitions": []})
    rejected, stats = [], []
    list_topics = {name: topic["id"] for topic in topics for name in topic["publisherLists"]}
    for record in manifest["files"]:
        if record["role"] != "terms":
            continue
        accepted = set(); total = 0
        for term in parse_terms(record):
            total += 1; word = term["headword"]
            reason = rejection_reason(word)
            if reason:
                rejected.append(dict(term, reason=reason)); continue
            item = candidates[word]
            item["topics"].add(list_topics[record["list"]])
            item["provenance"].append(term)
            accepted.add(word)
        if not accepted:
            raise ValueError(f"No headwords parsed: {record['id']}")
        stats.append({"sourceId": record["id"], "parsedRows": total, "uniqueAcceptedHeadwords": len(accepted)})
    for record in manifest["files"]:
        if record["role"] == "definitions":
            for definition in parse_definitions(record):
                word = definition["headword"]
                alias = definition_aliases.get(record["id"], {}).get(word)
                if alias:
                    definition = dict(definition, sourceHeadword=word, headword=alias)
                    word = alias
                if word in candidates and definition["definition"] and "\ufffd" not in definition["definition"]:
                    candidates[word]["definitions"].append(definition)

    lexicon = ET.fromstring(gzip.decompress((RAW / "english-wordnet-2025.xml.gz").read_bytes())).find("Lexicon")
    synsets = {s.attrib["id"]: s for s in lexicon.findall("Synset")}
    entries = defaultdict(list); members = defaultdict(set)
    for entry in lexicon.findall("LexicalEntry"):
        word = entry.find("Lemma").attrib["writtenForm"]
        entries[word].append(entry)
        for sense in entry.findall("Sense"):
            members[sense.attrib["synset"]].add(word)

    domain_roots = {root: topic["id"] for topic in topics for root in topic.get("domainSynsets", [])}
    if not set(domain_roots) <= set(synsets):
        raise ValueError("A configured topic synset no longer exists")
    domain_cache = {}

    def domains(synset_id, visited=None):
        if synset_id in domain_cache:
            return domain_cache[synset_id]
        visited = (visited or set()) | {synset_id}
        result = {domain_roots[synset_id]} if synset_id in domain_roots else set()
        for relation in synsets[synset_id].findall("SynsetRelation"):
            target = relation.get("target")
            if relation.get("relType") == "hypernym" and target not in visited:
                result |= domains(target, visited)
        domain_cache[synset_id] = result
        return result

    def sense_topics(synset):
        result = set()
        for relation in synset.findall("SynsetRelation"):
            if relation.get("relType") == "domain_topic":
                result |= domains(relation.attrib["target"])
        for topic in topics:
            if synset.get("lexfile") in topic.get("lexfiles", []):
                result.add(topic["id"])
        return result

    def usable(synset):
        if any(r.get("relType") == "instance_hypernym" for r in synset.findall("SynsetRelation")):
            return False
        for relation in synset.findall("SynsetRelation"):
            if relation.get("relType") == "domain_usage":
                labels = members[relation.attrib["target"]]
                if labels & {"archaism", "archaicism", "obscenity", "vulgarism", "slang", "ethnic slur", "derogation"}:
                    return False
        return bool(synset.findtext("Definition", "").strip())

    enrichment_path = ROOT / 'data/learner-enrichment.json.gz'
    if not enrichment_path.exists():
        raise ValueError('Run collect:enrichment to build the source-native enrichment corpus first')
    enrichment = json.loads(gzip.decompress(enrichment_path.read_bytes()))
    corrections = json.loads((ROOT / 'data/learner-source-corrections.json').read_text())['excludedSenses']
    forms_by_sense, source_topics, remaining_corrections = prepare_enrichment(enrichment, corrections)
    changes = Counter()
    reviewed_path = ROOT / 'data/reviewed-learner-senses.json'
    reviewed = json.loads(reviewed_path.read_text(encoding='utf-8'))['senses']
    validate_editorial(reviewed)
    reviewed_words = {s['headword'] for s in reviewed}
    expanded = []
    for word, meanings in enrichment['words'].items():
        if word in candidates or rejection_reason(word) or word != word.lower():
            continue
        # Expanding the catalogue must add actual teaching content, not thousands
        # of empty reference cards. Existing incomplete entries remain visible.
        complete = [s for s in meanings if s['simpleDefinition'] and s['examples']]
        native = [synsets[s.attrib['synset']] for entry in entries.get(word, []) for s in entry.findall('Sense')]
        if (not complete and word not in reviewed_words) or not any(usable(s) for s in native):
            continue
        candidate = candidates[word]
        subjects = set().union(*(sense_topics(s) for s in native if usable(s))) | source_topics[word]
        candidate['topics'].update(subjects or {'general'})
        candidate['provenance'].append({'sourceId': 'wiktionary:simple' if complete else 'learner:reviewed-explanations', 'method': 'source-native-learning-meaning' if complete else 'reviewed-original-meaning',
            'senseIds': [s['id'] for s in complete], 'corroboration': 'oewn:2025'})
        expanded.append(word)

    for word, candidate in candidates.items():
        candidate['topics'].update(source_topics[word])

    # Source-supported specialist senses, not a dump of all WordNet headwords.
    for word, lexical_entries in entries.items():
        if rejection_reason(word) or word != word.lower():
            continue
        evidence = []
        for entry in lexical_entries:
            for sense in entry.findall("Sense"):
                synset = synsets[sense.attrib["synset"]]
                subjects = sense_topics(synset)
                explicit = subjects - {"food", "medicine"} if not any(r.get("relType") == "domain_topic" for r in synset.findall("SynsetRelation")) else subjects
                if explicit and usable(synset):
                    evidence.append((sense, explicit))
        for sense, subjects in evidence:
            candidates[word]["topics"].update(subjects)
            candidates[word]["provenance"].append({"sourceId": "oewn:2025", "senseId": sense.attrib["id"], "synsetId": sense.attrib["synset"], "method": "explicit-domain"})
    for topic in topics:
        for word in filter(None, topic["seeds"].split("|")):
            if word not in entries:
                rejected.append({"headword": word, "topic": topic["id"], "reason": "topic-term-not-in-dictionary"}); continue
            candidates[word]["topics"].add(topic["id"])
            candidates[word]["provenance"].append({"sourceId": "learner:topic-selection", "method": "editorial-topic-selection", "topic": topic["id"]})

    # Keep stable legacy word/sense identities and every old revision in the app.
    legacy = json.loads(gzip.decompress((ROOT / "data/vocabulary.json.gz").read_bytes()))
    legacy_words = {w["id"]: w for w in legacy["vocabulary"]}
    oewn_source = next(s for s in legacy["sources"] if s["id"] == "oewn:2025")
    sources = [oewn_source, {"id": "learner:topic-selection", "revision": 1, "title": "English in Practice topic selection and classification",
        "url": "https://github.com/WartDipara/Lng", "license": "CC-BY-SA-4.0", "usage": "original", "retrievedAt": manifest["retrievedAt"],
        "sha256": hashlib.sha256(topics_file.read_bytes()).hexdigest()}]
    for record in manifest["files"]:
        if record["role"] in {"terms", "definitions"}:
            sources.append({"id": record["id"], "revision": 1, "title": f"NGSL Project / {record['list'].upper()} {record['version']} / {record['role']}",
                "url": record["url"], "license": record["license"], "usage": "attributed-content", "retrievedAt": manifest["retrievedAt"],
                "sourceRevision": record["version"], "sha256": record["sha256"]})
    words, audit = [], []
    for word, candidate in sorted(candidates.items()):
        wid = digest_id("word:", word)
        old = legacy_words.get(wid)
        senses = []
        for definition in candidate["definitions"]:
            # A publisher's learner gloss is a separate meaning until reviewed alignment.
            senses.append({"id": digest_id("learner:sense-", definition["sourceId"] + ":" + word + ":" + definition["definition"]),
                "partOfSpeech": definition["partOfSpeech"], "sourceIds": [definition["sourceId"]],
                "definition": definition["definition"], "simpleDefinition": definition["definition"],
                "examples": [], "synonyms": [], "synonymNote": None, "collocations": [], "status": "reference"})
        sense_evidence = []
        for entry in entries.get(word, []) if word not in {"I", "a"} else []:
            spellings = [word] + [f.attrib["writtenForm"] for f in entry.findall("Form")]
            pattern = re.compile(r"(?<!\w)(?:" + "|".join(re.escape(s) for s in spellings) + r")(?!\w)", re.IGNORECASE)
            for sense in entry.findall("Sense"):
                synset = synsets[sense.attrib["synset"]]
                if not usable(synset):
                    continue
                sid = digest_id("sense:", sense.attrib["id"])
                subjects = sense_topics(synset)
                candidate["topics"].update(subjects)
                # WordNet examples belong to a synonym set, not necessarily this
                # headword. A sentence about "a pass" is not a passport example.
                forms_by_sense[sid] = spellings
                examples = [normalize(e.text) for e in synset.findall("Example")
                            if e.text and len(normalize(e.text).split()) >= 4 and pattern.search(normalize(e.text))]
                synonyms = sorted(s for s in members[sense.attrib["synset"]] - {word} if not rejection_reason(s) and s == s.lower())
                senses.append({"id": sid, "partOfSpeech": PARTS[entry.find("Lemma").attrib["partOfSpeech"]], "sourceIds": ["oewn:2025"],
                    "definition": synset.findtext("Definition"), "simpleDefinition": None, "examples": examples,
                    "synonyms": synonyms, "synonymNote": None, "collocations": [], "status": "reference"})
                sense_evidence.append({"senseId": sid, "sourceSenseId": sense.attrib["id"], "synsetId": sense.attrib["synset"], "topics": sorted(subjects)})
        if not senses:
            rejected.append({"headword": word, "reason": "no-supported-definition", "provenance": candidate["provenance"]}); continue
        # Deduplicate repeated source senses without merging different meanings.
        senses = list({s["id"]: s for s in senses}.values())
        preferred = preferred_senses.get(word)
        if preferred:
            selected = next((s["senseId"] for s in sense_evidence if s["synsetId"] == preferred), None)
            if not selected:
                raise ValueError(f"Reviewed default meaning missing: {word} / {preferred}")
            senses.sort(key=lambda sense: (not bool(sense["simpleDefinition"]), sense["id"] != selected))
        source_ids = {s for sense in senses for s in sense["sourceIds"]} | {p["sourceId"] for p in candidate["provenance"]}
        source_ids.add("learner:topic-selection")
        tags = ["COLLECTION:learner"] + ["TOPIC:" + t for t in sorted(candidate["topics"])]
        tags += sorted({"LIST:" + p["sourceId"].split(":")[1].split("-")[0].upper() for p in candidate["provenance"] if p["sourceId"].startswith("publisher:")})
        words.append({"id": wid, "revision": old["revision"] + 1 if old else 1, "sourceIds": sorted(source_ids), "headword": word,
                      "variants": [], "tags": tags, "cefr": None, "senses": senses, "status": "reference"})
        audit.append({"id": wid, "headword": word, "topics": sorted(candidate["topics"]), "selection": candidate["provenance"],
                      "publisherDefinitions": candidate["definitions"], "dictionarySenses": sense_evidence,
                      **({"preferredSynset": preferred} if preferred else {})})

    sources.extend(enrichment['sources'])
    editorial_id = 'learner:reviewed-explanations'
    sources.append({'id': editorial_id, 'revision': 1, 'title': 'English in Practice: sense-specific explanations and original examples',
        'url': 'https://github.com/WartDipara/Lng', 'license': 'CC-BY-SA-4.0', 'usage': 'original',
        'retrievedAt': manifest['retrievedAt'], 'sha256': hashlib.sha256(reviewed_path.read_bytes()).hexdigest()})
    by_word = {w['headword']: w for w in words}
    for word in words:
        additions = enrichment['words'].get(word['headword'], [])
        # Prefer usable simple meanings, while retaining all historical sense IDs.
        word['senses'] = additions + word['senses']
        word['sourceIds'] = sorted(set(word['sourceIds']) | {sid for s in additions for sid in s['sourceIds']})
    for item in reviewed:
        word = by_word[item['headword']]
        sense = {'id': digest_id('reviewed:sense-', item['headword'] + ':' + item['key']),
            'partOfSpeech': item['partOfSpeech'], 'sourceIds': [editorial_id], 'definition': item['definition'],
            'simpleDefinition': item['definition'], 'examples': item['examples'], 'synonyms': item['synonyms'],
            'synonymNote': item.get('synonymNote'), 'collocations': [], 'status': 'ready'}
        word['senses'].insert(0, sense)
        word['status'] = 'ready'
        word['sourceIds'] = sorted(set(word['sourceIds']) | {editorial_id})
        for topic in item.get('topics', []):
            if topic not in {t['id'] for t in topics}:
                raise ValueError('Unknown reviewed topic: ' + topic)
            if 'TOPIC:' + topic not in word['tags']:
                word['tags'].append('TOPIC:' + topic)
    for word in words:
        for sense in list(word['senses']):
            if sense['id'] in remaining_corrections:
                if not any(c['headword'] == word['headword'] and c['id'] == sense['id'] for c in corrections):
                    raise ValueError('Correction assigned to the wrong word: ' + word['headword'])
                remaining_corrections.remove(sense['id'])
                word['senses'].remove(sense)
        refine_word(word, forms_by_sense, changes)
    if remaining_corrections:
        raise ValueError('Recheck corrections for changed source senses: ' + str(sorted(remaining_corrections)))
    enrichment_evidence = defaultdict(list)
    reviewed_keys = defaultdict(list)
    for item in reviewed:
        reviewed_keys[item['headword']].append(item['key'])
    for evidence in enrichment['audit']:
        enrichment_evidence[evidence['headword']].append(evidence)
    for item in audit:
        item['enrichmentSenses'] = enrichment_evidence[item['headword']]
        item['lexicalEvidence'] = enrichment.get('lexicalEvidence', {}).get(item['headword'], {})
        item['reviewedSenseKeys'] = reviewed_keys[item['headword']]
        item['excludedSourceSenses'] = [s for s in corrections if s['headword'] == item['headword']]
        item['topics'] = sorted(t.removeprefix('TOPIC:') for t in by_word[item['headword']]['tags'] if t.startswith('TOPIC:'))

    pack = {"schemaVersion": 1, "packId": "vocab:learner", "packVersion": 1, "createdAt": manifest["retrievedAt"], "requires": [],
            "sources": sources, "vocabulary": words, "passages": [], "questions": []}
    destination = ROOT / "data/learner-vocabulary.pack.json.gz"
    # Rebuilds are deterministic. When source content changes, increment changed
    # entity revisions and the pack version; old IDs and source senses stay stable.
    if destination.exists():
        previous = json.loads(gzip.decompress(destination.read_bytes()))
        changed = False
        for kind in ["sources", "vocabulary"]:
            old_by_id = {e["id"]: e for e in previous[kind]}
            for entity in pack[kind]:
                prior = old_by_id.get(entity["id"])
                if prior:
                    entity["revision"] = prior["revision"]
                    if entity != prior:
                        entity["revision"] += 1; changed = True
                else:
                    changed = True
            # Source snapshots are additive. Do not silently discard old content.
            removed = set(old_by_id) - {e["id"] for e in pack[kind]}
            if removed:
                raise ValueError(f"Collection would remove {len(removed)} {kind}; review migration explicitly")
        pack["packVersion"] = previous["packVersion"] + int(changed)
        if not changed:
            pack["createdAt"] = previous["createdAt"]
        else:
            history = ROOT / "data/learner-history"
            history.mkdir(exist_ok=True)
            historical = history / f"v{previous['packVersion']}.pack.json.gz"
            if historical.exists() and historical.read_bytes() != destination.read_bytes():
                raise ValueError("Historical learner package conflict")
            historical.write_bytes(destination.read_bytes())
    raw = (json.dumps(pack, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
    destination.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
    (ROOT / "data/learner-vocabulary.pack.json").write_bytes(raw)
    audit_bytes = json.dumps({"schemaVersion": 1, "words": audit, "rejected": rejected}, ensure_ascii=False, separators=(",", ":")).encode()
    (ROOT / "data/learner-vocabulary-audit.json.gz").write_bytes(gzip.compress(audit_bytes, mtime=0))
    legacy_numeric = [w["headword"] for w in legacy["vocabulary"] if any(c.isdigit() for c in w["headword"])]
    report = {"sourceLockSha256": hashlib.sha256((ROOT / "data/learner-sources.lock.json").read_bytes()).hexdigest(),
        "packSha256": hashlib.sha256(raw).hexdigest(), "auditSha256": hashlib.sha256(audit_bytes).hexdigest(),
        "packVersion": pack["packVersion"], "headwords": len(words), "senses": sum(len(w["senses"]) for w in words),
        "withSimpleDefinitions": sum(any(s["simpleDefinition"] for s in w["senses"]) for w in words),
        "withExamples": sum(any(s["examples"] for s in w["senses"]) for w in words),
        "withSynonyms": sum(any(s["synonyms"] for s in w["senses"]) for w in words),
        "readySenses": sum(s['status'] == 'ready' for w in words for s in w['senses']),
        "withSimpleDefinitionAndExamplesInSameSense": sum(any(s['simpleDefinition'] and s['examples'] for s in w['senses']) for w in words),
        "enrichmentSha256": hashlib.sha256(enrichment_path.read_bytes()).hexdigest(),
        "enrichmentSourceLockSha256": enrichment['sourceLockSha256'],
        "enrichmentRejected": enrichment['rejected'],
        "sourceInventory": enrichment.get('sourceInventory', {}),
        "sourceCandidateHeadwords": enrichment.get('candidateHeadwords', 0),
        "sourceNativeSelectionHeadwords": len(expanded),
        "sourceCorrections": corrections,
        "quality": quality_report(words, changes),
        "sourceAssessment": enrichment.get('sourceAssessment', {}),
        "topics": {t["id"]: sum("TOPIC:" + t["id"] in w["tags"] for w in words) for t in topics},
        "publisherLists": stats, "rejected": dict(Counter(r["reason"] for r in rejected)),
        "legacyNumericEntriesExcluded": len(legacy_numeric), "legacyNumericExamples": legacy_numeric[:20],
        "missingSimpleDefinition": sum(not any(s["simpleDefinition"] for s in w["senses"]) for w in words),
        "missingExamples": sum(not any(s["examples"] for s in w["senses"]) for w in words),
        "missingSynonyms": sum(not any(s["synonyms"] for s in w["senses"]) for w in words),
        "limitations": ["Publisher list membership identifies a study domain, not every sense of a word.",
                         "Topic seeds are editorial selections verified against WordNet; specialist expansion uses explicit dictionary domain relations.",
                         "Publisher simple definitions are not automatically aligned to WordNet senses or examples.",
                         "Reference entries with missing examples or synonyms are not counted as complete learning cards.",
                         "No CEFR level is inferred from list membership. No minimum headword-count target is used."]}
    (ROOT / "data/learner-collection-report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    backlog = []
    for word in words:
        gaps = []
        if not any(s['simpleDefinition'] for s in word['senses']):
            gaps.append('simple-definition')
        if not any(s['examples'] for s in word['senses']):
            gaps.append('example')
        if not any(s['simpleDefinition'] and s['examples'] for s in word['senses']):
            gaps.append('aligned-simple-definition-and-example')
        if gaps:
            evidence = enrichment.get('lexicalEvidence', {}).get(word['headword'], {})
            backlog.append({'headword': word['headword'], 'id': word['id'], 'gaps': gaps,
                'topics': [t for t in word['tags'] if t.startswith('TOPIC:')],
                'frequencyEvidence': evidence})
    backlog.sort(key=lambda w: (w['frequencyEvidence'].get('googleBooksRank', 1000000), w['headword']))
    (ROOT / 'data/learner-quality-backlog.json.gz').write_bytes(gzip.compress(json.dumps(backlog, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0))
    source_coverage = []
    for headword in enrichment.get('candidateHeadwordList', []):
        meanings = enrichment['words'].get(headword, [])
        selected = by_word.get(headword)
        source_coverage.append({'headword': headword, 'selected': selected is not None,
            'sourceSimpleDefinition': any(s['simpleDefinition'] for s in meanings),
            'sourceExample': any(s['examples'] for s in meanings),
            'sourceAlignedMeaning': any(s['simpleDefinition'] and s['examples'] for s in meanings),
            'selectionStatus': 'selected' if selected else 'needs-editorial-content-or-selection-review',
            'frequencyEvidence': enrichment.get('lexicalEvidence', {}).get(headword, {})})
    (ROOT / 'data/learner-source-coverage.json.gz').write_bytes(gzip.compress(json.dumps(source_coverage, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0))
    notice = """Learner vocabulary data — attribution and license

NGSL, NAWL: Charles Browne, Brent Culligan and Joseph Phillips.
BSL, NGSL-Spoken, FEL: Charles Browne and Brent Culligan.
MOEL: Chartrand, R. and Dilenschneider, R. (2025).
Official publisher: https://www.newgeneralservicelist.com/word-lists
These lists and the NGSL/NAWL easy-English definitions are CC BY-SA 4.0.
License: https://creativecommons.org/licenses/by-sa/4.0/

Open English WordNet 2025: Open English WordNet Community, CC BY 4.0,
with Princeton WordNet attribution retained in the accompanying notices.
https://en-word.net/ — https://creativecommons.org/licenses/by/4.0/

English Wiktionary and Simple English Wiktionary contributors, CC BY-SA 4.0.
https://en.wiktionary.org/ — https://simple.wiktionary.org/
Extracted by Kaikki / Wiktextract: https://kaikki.org/dictionary/rawdata.html
Per-page attribution links, snapshot hashes and original sense positions are
retained in the audit and data/enrichment-sources.lock.json. External quotations
are excluded. Source-native meanings stay separate across dictionaries.
Original reviewed explanations and examples: English in Practice, CC BY-SA 4.0.

Lexical corroboration and frequency ranks in the audit:
ECDICT / skywind3000, MIT: https://github.com/skywind3000/ECDICT
DictionaryData / LinXueyuanStdio, Apache 2.0:
https://github.com/LinXueyuanStdio/DictionaryData
topwords / ScriptSmith, CC BY-SA 4.0:
https://github.com/ScriptSmith/topwords
top-english-wordlists / david47k, CC BY 3.0:
https://github.com/david47k/top-english-wordlists
Frequency ranks are supporting evidence, not statements of learner level.

Changes by English in Practice: headword normalization, removal of numbers,
affixes and unsupported terms, topic selection, source-sense preservation,
short-example filtering, and packaging. No endorsement is implied.
The combined learner dataset and topic selection are distributed under
CC BY-SA 4.0. This data license does not relicense the application code.
Every source file is identified in data/learner-sources.lock.json; the audit
records original rows, definitions, WordNet sense IDs and classification evidence.
"""
    (ROOT / "data/notices/learner-LICENSE.txt").write_text(notice, encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return pack, report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    build(collect(args.offline, args.refresh))
