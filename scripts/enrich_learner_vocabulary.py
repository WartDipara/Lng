"""Import source-native Wiktionary meanings without cross-dictionary sense joins.

Downloads remain outside git. The compact accepted corpus and its provenance are
committed so normal app builds neither download nor parse multi-GB dictionaries.
"""
import gzip
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path
import re
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw/enrichment'
OUTPUT = ROOT / 'data/learner-enrichment.json.gz'
BAD = {'archaic', 'obsolete', 'historical', 'offensive', 'vulgar', 'derogatory',
       'slur', 'rare', 'nonstandard', 'dated', 'form-of', 'alt-of'}
TOPIC_MAP = {
    'medicine': 'medicine', 'anatomy': 'medicine', 'pathology': 'medicine', 'pharmacology': 'medicine',
    'physiology': 'medicine', 'dentistry': 'medicine', 'surgery': 'medicine',
    'computing': 'technology', 'programming': 'technology', 'computer-science': 'technology',
    'law': 'law', 'legal': 'law', 'finance': 'finance', 'banking': 'finance', 'accounting': 'finance',
    'engineering': 'engineering', 'electronics': 'engineering', 'construction': 'engineering',
    'mathematics': 'science', 'statistics': 'science', 'physics': 'science', 'chemistry': 'science',
    'biology': 'science', 'botany': 'science', 'zoology': 'science', 'geology': 'science',
    'astronomy': 'science', 'ecology': 'science', 'genetics': 'science',
    'cooking': 'food', 'food': 'food', 'nutrition': 'food', 'tourism': 'travel',
    'business': 'business', 'commerce': 'business', 'economics': 'business',
    'sports': 'fitness', 'exercise': 'fitness',
}


def text(value):
    return re.sub(r'\s+', ' ', value or '').strip()


def accepted_sense(entry, sense, simple):
    if entry.get('pos') not in {'noun', 'verb', 'adj', 'adv', 'pron', 'prep', 'conj', 'det', 'intj', 'num', 'article'}:
        return False
    if sense.get('form_of') or sense.get('alt_of') or BAD.intersection(sense.get('tags', [])):
        return False
    gloss = ' '.join(sense.get('glosses', []))
    if not gloss or len(gloss.split()) > 75 or re.search(r'is a name for|alternative (?:form|spelling)|plural of|past (?:tense|participle) of|surname|given name', gloss, re.I):
        return False
    return not any(c in gloss for c in ['\ufffd', '{', '}'])


def examples_for(word, entry, sense):
    forms = {word} | {f['form'] for f in entry.get('forms', []) if f.get('form') and not BAD.intersection(f.get('tags', []))}
    pattern = re.compile(r'(?<!\w)(?:' + '|'.join(re.escape(f) for f in forms) + r')(?!\w)', re.I)
    result = []
    for example in sense.get('examples', []):
        sentence = text(example.get('text'))
        # Quotations have separate authorship; fragments do not teach usage.
        if example.get('ref') or example.get('type') not in {None, 'example'}:
            continue
        if not (5 <= len(sentence.split()) <= 35) or not re.search(r'[.!?][”"\']?$', sentence):
            continue
        if not pattern.search(sentence) or any(c in sentence for c in ['\ufffd', '[', ']', '{', '}', '→']):
            continue
        if sentence not in result:
            result.append(sentence)
    return result[:4], sorted(forms)


def build():
    lock = json.loads((ROOT / 'data/enrichment-sources.lock.json').read_text())
    pack = json.loads(gzip.decompress((ROOT / 'data/learner-vocabulary.pack.json.gz').read_bytes()))
    wanted = {w['headword'] for w in pack['vocabulary']}
    # Audit whole upstream lists, not merely the words already in the app.
    legacy = json.loads(gzip.decompress((ROOT / 'data/vocabulary.json.gz').read_bytes()))
    lexical = {w['headword'] for w in legacy['vocabulary']
               if re.fullmatch(r'[a-z]+(?:[ -][a-z]+)*', w['headword'])}
    inventory = {'ECDICT full archive': json.loads((ROOT / 'data/ecdict-full-audit.json').read_text())}
    full_source = next(r for r in lock['files'] if r['localFile'] == 'ecdict-stardict.7z')
    if inventory['ECDICT full archive']['archiveSha256'] != full_source['sha256']:
        raise ValueError('Re-run audit_ecdict_full.py for the current source snapshot')
    with (RAW / 'dictionarydata-word.csv').open(encoding='utf-8-sig') as f:
        rows = list(csv.DictReader(f, delimiter='>'))
    headwords = {r['vc_vocabulary'] for r in rows}
    inventory['DictionaryData'] = {'rows': len(rows), 'uniqueHeadwords': len(headwords),
        'wordNetCorroborated': len(headwords & lexical)}
    wanted.update(headwords & lexical)
    with (RAW / 'ecdict-ecdict.csv').open(encoding='utf-8-sig') as f:
        count = 0; common = set(); all_words = set()
        for row in csv.DictReader(f):
            count += 1; all_words.add(row['word'])
            if row.get('oxford') == '1' or int(row.get('collins') or 0) > 0:
                common.add(row['word'])
    inventory['ECDICT'] = {'rows': count, 'uniqueHeadwords': len(all_words),
        'wordNetCorroborated': len(all_words & lexical), 'learnerMarked': len(common), 'edition': 'base ecdict.csv'}
    wanted.update(common & lexical)
    simple_words = set(); simple_rows = 0
    with gzip.open(RAW / 'simple-extract.jsonl.gz', 'rt', encoding='utf-8') as f:
        for line in f:
            row = json.loads(line); simple_rows += 1
            if row.get('lang_code') == 'en' and row.get('word'):
                simple_words.add(row['word'])
    inventory['Simple English Wiktionary'] = {'rowsIncludingRedirects': simple_rows,
        'uniqueEnglishHeadwords': len(simple_words), 'wordNetCorroborated': len(simple_words & lexical)}
    wanted.update(simple_words & lexical)
    topics = json.loads((ROOT / 'data/vocabulary-topics.json').read_text())
    wanted.update(w for topic in topics['topics'] for w in topic['seeds'].split('|'))
    output = {'sources': [], 'words': {}, 'audit': [], 'rejected': {}, 'sourceInventory': inventory}
    rejected = Counter()
    for filename, simple in [('simple-extract.jsonl.gz', True), ('english-extract.jsonl.gz', False)]:
        record = next(r for r in lock['files'] if r['localFile'] == filename)
        path = RAW / filename
        with path.open('rb') as f:
            if hashlib.file_digest(f, 'sha256').hexdigest() != record['sha256']:
                raise ValueError('Source checksum mismatch: ' + filename)
        source_id = 'wiktionary:simple' if simple else 'wiktionary:english'
        output['sources'].append({'id': source_id, 'revision': 1, 'title': ('Simple English' if simple else 'English') + ' Wiktionary contributors / Kaikki extract',
            'url': 'https://' + ('simple' if simple else 'en') + '.wiktionary.org/', 'license': 'CC-BY-SA-4.0',
            'usage': 'attributed-content', 'retrievedAt': lock['retrievedAt'], 'sourceRevision': record['revision'], 'sha256': record['sha256']})
        with gzip.open(path, 'rt', encoding='utf-8') as f:
            for line_number, line in enumerate(f, 1):
                entry = json.loads(line)
                word = entry.get('word')
                if word not in wanted or entry.get('lang_code') != 'en':
                    continue
                for index, sense in enumerate(entry.get('senses', [])):
                    if not accepted_sense(entry, sense, simple):
                        rejected['unsupported-meaning'] += 1
                        continue
                    examples, forms = examples_for(word, entry, sense)
                    # General dictionary senses without usable examples add no
                    # learning benefit over the existing reference dictionary.
                    if not simple and not examples:
                        rejected['general-sense-without-teaching-example'] += 1
                        continue
                    gloss = text(' '.join(sense['glosses']))
                    sid = 'wiki:sense-' + hashlib.sha256((source_id + ':' + word + ':' + entry['pos'] + ':' + gloss).encode()).hexdigest()[:24]
                    synonyms = sorted({s['word'] for s in sense.get('synonyms', []) if s.get('word') and s['word'] != word and re.fullmatch(r'[a-z]+(?:[ -][a-z]+)*', s['word'])})
                    item = {'id': sid, 'partOfSpeech': {'adj': 'adjective', 'adv': 'adverb', 'pron': 'pronoun', 'prep': 'preposition', 'conj': 'conjunction', 'det': 'determiner', 'intj': 'interjection', 'num': 'numeral'}.get(entry['pos'], entry['pos']),
                        'sourceIds': [source_id], 'definition': gloss, 'simpleDefinition': gloss if simple else None,
                        'examples': examples, 'synonyms': synonyms, 'synonymNote': None, 'collocations': [], 'status': 'reference'}
                    bucket = output['words'].setdefault(word, {})
                    if sid in bucket:
                        continue
                    bucket[sid] = item
                    output['audit'].append({'headword': word, 'senseId': sid, 'sourceId': source_id, 'sourceLine': line_number,
                        'sourceSenseIndex': index, 'sourceSenseId': sense.get('id'), 'forms': forms,
                        'sourceTopics': sense.get('topics', []),
                        'topics': sorted({TOPIC_MAP[t] for t in sense.get('topics', []) if t in TOPIC_MAP}),
                        'url': 'https://' + ('simple' if simple else 'en') + '.wiktionary.org/wiki/' + quote(word),
                        'review': 'source-native; automatically filtered; not individually reviewed'})
        print(filename + ': ' + str(len(output['audit'])) + ' accepted senses', flush=True)
    output['words'] = {w: list(s.values()) for w, s in sorted(output['words'].items())}
    output['rejected'] = dict(rejected)
    output['sourceLockSha256'] = hashlib.sha256((ROOT / 'data/enrichment-sources.lock.json').read_bytes()).hexdigest()
    # Independent lexical/frequency evidence never supplies invented meanings.
    evidence = {w: {} for w in wanted}
    for filename in ['ecdict-ecdict.csv', 'dictionarydata-word.csv', 'topwords-counts.txt', 'topenglish-top_english_words_lower_100000.txt']:
        record = next(r for r in lock['files'] if r['localFile'] == filename)
        with (RAW / filename).open('rb') as f:
            if hashlib.file_digest(f, 'sha256').hexdigest() != record['sha256']:
                raise ValueError('Source checksum mismatch: ' + filename)
        with (RAW / filename).open(encoding='utf-8-sig', newline='') as f:
            if filename.startswith('ecdict'):
                for row in csv.DictReader(f):
                    if row['word'] in evidence:
                        evidence[row['word']]['ecdict'] = {k: row[k] for k in ['bnc', 'frq', 'oxford', 'collins']}
            elif filename.startswith('dictionarydata'):
                for row in csv.DictReader(f, delimiter='>'):
                    if row['vc_vocabulary'] in evidence:
                        evidence[row['vc_vocabulary']]['dictionaryDataId'] = row['vc_id']
            else:
                rank = 0
                for rank, line in enumerate(f, 1):
                    parts = line.strip().split(maxsplit=1)
                    word = parts[-1]
                    if word in evidence:
                        evidence[word]['gutenbergRank' if filename.startswith('topwords') else 'googleBooksRank'] = rank
                inventory['topwords' if filename.startswith('topwords') else 'top-english-wordlists'] = {
                    'tokenRows': rank, 'role': 'frequency evidence, not unique dictionary lemmas'}
    output['lexicalEvidence'] = {w: e for w, e in sorted(evidence.items()) if e}
    output['candidateHeadwords'] = len(wanted)
    output['candidateHeadwordList'] = sorted(wanted)
    output['sourceAssessment'] = {
        'ECDICT': 'Used for independent lexical and frequency evidence; not a source of sense-aligned example sentences.',
        'DictionaryData': 'Used for lexical corroboration; the word table does not provide English explanations or examples.',
        'topwords': 'Gutenberg token frequencies; not a curated dictionary. Never imported as new headwords.',
        'top-english-wordlists': 'Google Books token ranking; not a curated dictionary. Never imported as new headwords.',
        'simple-dictionary': 'Rejected for automatic enrichment: informal joke-like and unreliable definitions found during source review.'}
    OUTPUT.write_bytes(gzip.compress(json.dumps(output, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0))
    print(json.dumps({'headwords': len(output['words']), 'senses': len(output['audit']), 'rejected': dict(rejected)}))


if __name__ == '__main__':
    build()
