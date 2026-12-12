"""Build the small offline IPA index from the pinned English Wiktionary extract."""
import gzip
import hashlib
import json
from pathlib import Path
import re
from collections import defaultdict

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
MAX_BYTES = 250_000
POS = {
    'adj': 'adjective', 'adv': 'adverb', 'noun': 'noun', 'verb': 'verb',
    'det': 'determiner', 'prep': 'preposition', 'pron': 'pronoun',
    'conj': 'conjunction', 'intj': 'interjection', 'num': 'numeral',
    'article': 'article',
}
# Even the part of speech does not establish which sound or tense is intended.
AMBIGUOUS = set(('bass bow close content desert dove does entrance excuse lead '
                 'minute polish read refuse row sewer sow tear wind wound').split())
FORM = re.compile(rb'"word":\s*"([^"\\]{1,100})"')
IPA = re.compile(r"/[a-zæɑɒɐβçðəɚɛɜɝɞɡɦɪɫɱŋɔœøɹɾʃʊʌʍʒʔθˈˌː.() ̩̯̃͡-]{1,58}/")


# Both POS entries in the English extract can list variants in the same order.
# Pick the source reading that matches the sense and our recorded US stress.
# Rows in english-extract.jsonl.gz: 4288, 4289 and 22001. The verb/noun split
# also occurs in simple-extract.jsonl.gz rows 7141–7142 with explicit poses.
# Cross-checks: https://dictionary.cambridge.org/pronunciation/english/update
# and https://dictionary.cambridge.org/pronunciation/english/refugee
PREFERRED = {
    ('update', 'noun'): ('/ˈʌp.deɪt/', '/ˈʌp.deɪt/'),
    ('update', 'verb'): ('/ʌpˈdeɪt/', '/ʌpˈdeɪt/'),
    ('refugee', 'noun'): ('/ɹɛfjʊˈd͡ʒiː/', '/ˌɹɛf.jʊˈdʒiː/'),
}


def candidates(entry):
    """Select one primary broad transcription per entry, never a sound file."""
    ranked = []
    for sound in entry.get('sounds', []):
        ipa = sound.get('ipa', '')
        if not IPA.fullmatch(ipa) or not any(c.isalpha() for c in ipa):
            continue
        if sound.get('poses') and entry.get('pos') not in sound['poses']:
            continue
        if any(sound.get(k) for k in ('form', 'note', 'sense', 'topics', 'raw_tags')):
            continue
        tags = set(sound.get('tags', []))
        if tags.intersection({'rare', 'dialectal', 'dated', 'weak-form', 'obsolete',
                              'unstressed', 'nonstandard', 'informal', 'archaic'}):
            continue
        if 'General-American' in tags or 'US' in tags:
            priority = 0
        elif not tags:
            priority = 1
        elif 'Received-Pronunciation' in tags or 'UK' in tags:
            priority = 2
        else:
            continue
        ranked.append((priority, ipa))
    preferred = PREFERRED.get((entry.get('word'), entry.get('pos')))
    if preferred:
        original, display = preferred
        # Syllable dots, optional tie bars and secondary stress may be added
        # for clarity. Keep all phones and the primary stress unchanged.
        if original not in {ipa for _, ipa in ranked} or (
                re.sub('[.͡ˌ]', '', original) != re.sub('[.͡ˌ]', '', display)):
            raise ValueError('Recheck Wiktionary reading for ' + entry['word'])
        return display
    return min(ranked, key=lambda pair: pair[0])[1] if ranked else None


def collect(lines, words):
    wanted = {word.encode('utf-8') for word in words}
    found = defaultdict(set)
    for line in lines:
        # Matches can also appear in examples and forms. Only use the top-level
        # headword and language of the decoded Wiktextract record.
        if b'"ipa"' not in line or not any(m[1] in wanted for m in FORM.finditer(line)):
            continue
        entry = json.loads(line)
        word, pos = entry.get('word'), POS.get(entry.get('pos'))
        if word not in words or word.lower() in AMBIGUOUS or entry.get('lang_code') != 'en':
            continue
        if not pos or pos not in words[word]:
            continue
        ipa = candidates(entry)
        if ipa:
            found[word, pos].add(ipa)
    # Distinct entries for the same spelling and POS may be heteronyms.
    return {key: next(iter(result)) for key, result in found.items() if len(result) == 1}


def vocabulary():
    vocab = json.loads(gzip.decompress((DATA / 'learner-vocabulary.pack.json.gz').read_bytes()))['vocabulary']
    vocab.extend(json.loads((DATA / 'starter.pack.json').read_text(encoding='utf-8'))['vocabulary'])
    words, priority = defaultdict(set), {}
    for word in vocab:
        head = word['headword']
        tags = set(word['tags'])
        common = bool(tags.intersection({'TOPIC:daily', 'TOPIC:spoken', 'TOPIC:travel'}))
        for sense in word['senses']:
            pos = sense['partOfSpeech']
            words[head].add(pos)
            rank = (0 if sense['status'] == 'ready' else 1 if common else
                    2 if sense.get('simpleDefinition') and sense.get('examples') else 3)
            priority[head, pos] = min(priority.get((head, pos), 3), rank)
    return words, priority


def checked_path(source):
    path = DATA / 'raw/enrichment' / source['localFile']
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != source['sha256']:
            raise ValueError(source['id'] + ' differs from source lock')
    return path


PHONES = dict(zip(
    'AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH'.split(),
    'ɑ æ ʌ ɔ aʊ aɪ b tʃ d ð ɛ ɝ eɪ f ɡ h ɪ i dʒ k l m n ŋ oʊ ɔɪ p ɹ s ʃ t θ ʊ u v w j z ʒ'.split(),
    strict=True,
))


def verified(ipa, arpabet):
    """Check both the phones and lexical stress, allowing length and syllable notation."""
    syllables = []
    for phone in arpabet.split():
        unit = phone.rstrip('012')
        if unit != phone:
            syllables.append(phone[-1])
    pieces = ipa.strip('/').replace('ː', '').split('.')
    stress = [('1' if 'ˈ' in s else '2' if 'ˌ' in s else '0')
              for piece in pieces for s in re.split(r'(?=[ˈˌ])', piece) if s]
    if stress == ['0']:
        stress = ['1']
    actual = ''.join({'AH0': 'ə', 'ER0': 'ɚ'}.get(p, PHONES[p.rstrip('012')]) for p in arpabet.split())
    return actual == re.sub(r'[ˈˌ.ː/]', '', ipa) and stress == syllables


def reviewed():
    """Editorial US readings checked against a pinned CMUdict source excerpt."""
    data = json.loads((DATA / 'pronunciation-reviewed.json').read_text(encoding='utf-8'))
    path = DATA / 'raw/enrichment/cmudict.dict'
    available = defaultdict(set)
    if path.exists():
        if hashlib.sha256(path.read_bytes()).hexdigest() != data['sha256']:
            raise ValueError('CMUdict snapshot differs from pinned data')
        with path.open(encoding='utf-8') as stream:
            for line in stream:
                head, *phones = line.split('#')[0].split()
                available[head.split('(')[0]].add(' '.join(phones))
    result = {}
    for key, (ipa, phones) in data['entries'].items():
        word, pos = key.split(':')
        if available and phones not in available[word]:
            raise ValueError('Missing CMUdict source reading for ' + key)
        if not IPA.fullmatch(ipa) or not verified(ipa, phones):
            raise ValueError('Transcription mismatch for ' + key)
        result[word, pos] = ipa
    return result


def main():
    files = json.loads((DATA / 'enrichment-sources.lock.json').read_text(encoding='utf-8'))['files']
    source = next(f for f in files if f['id'] == 'evidence:enwiktionary')
    path = checked_path(source)
    ranked = next(f for f in files if f['id'] == 'evidence:topwords-counts-txt')
    frequencies = {}
    with checked_path(ranked).open(encoding='utf-8') as stream:
        for i, line in enumerate(stream):
            if i == 100_000:
                break
            _, _, term = line.strip().partition(' ')
            frequencies.setdefault(term, i)
    words, priority = vocabulary()
    with gzip.open(path) as lines:
        found = collect(lines, words)
    # A few homographs have an unambiguous pronunciation for just one POS.
    # Do not use a whole-word fallback. Vacancy is also in the legacy n/v pack.
    confirmed = reviewed()
    found.update(confirmed)
    entries = {}
    size = 0
    # Rank common words regardless of subject. Keep every ready pair first.
    def order(key):
        rank = frequencies.get(key[0], 100_000)
        group = 0 if key in confirmed else min(priority[key], 1 if rank < 4500 else 3)
        return group, rank, key

    for key in sorted(found, key=order):
        row = json.dumps(':'.join(key), ensure_ascii=False) + ':' + json.dumps(found[key], ensure_ascii=False)
        size += len(row.encode('utf-8')) + 1
        if size > MAX_BYTES - 512:
            break
        entries[':'.join(key)] = found[key]
    result = dict(source='English Wiktionary contributors via Kaikki / Wiktextract and CMUdict',
                  license='CC-BY-SA-4.0', revision=source['revision'], sha256=source['sha256'],
                  entries=entries)
    payload = (json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    assert len(payload) <= MAX_BYTES
    (DATA / 'pronunciation.json').write_bytes(payload)
    print(len(payload), 'bytes,', len(entries), 'entries,',
          sum(':'.join(key) in entries for key in priority if priority[key] == 0), 'ready pairs')


if __name__ == '__main__':
    main()
