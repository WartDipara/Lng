"""Quality checks applied after extraction. Raw dictionary snapshots stay immutable."""
from collections import defaultdict
import re


# These pairs are accepted in spelling tests. Past tenses, plurals and other
# inflections belong to a meaning's examples, never to the headword's answer key.
SPELLINGS = [
    ('color', 'colour'), ('neighbor', 'neighbour'), ('honor', 'honour'),
    ('favor', 'favour'), ('favorite', 'favourite'), ('flavor', 'flavour'),
    ('center', 'centre'), ('liter', 'litre'), ('centimeter', 'centimetre'),
    ('kilometer', 'kilometre'), ('theater', 'theatre'), ('catalog', 'catalogue'),
    ('harbor', 'harbour'), ('behavior', 'behaviour'), ('organize', 'organise'),
    ('organization', 'organisation'), ('analyze', 'analyse'), ('specialize', 'specialise'),
    ('characterize', 'characterise'), ('realize', 'realise'), ('defense', 'defence'),
    ('labor', 'labour'), ('airplane', 'aeroplane'), ('email', 'e-mail'),
    ('adviser', 'advisor'), ('aging', 'ageing'), ('traveling', 'travelling'),
    ('gray', 'grey'), ('aluminum', 'aluminium'), ('jewelry', 'jewellery'),
    ('judgment', 'judgement'), ('humor', 'humour'), ('dialog', 'dialogue'),
    ('apologize', 'apologise'), ('emphasize', 'emphasise'), ('recognize', 'recognise'),
]
EQUIVALENTS = {word: other for pair in SPELLINGS for word, other in (pair, pair[::-1])}

INFLECTION = re.compile(
    r"^The (?:plural form|third-person singular form|present participle|past participle|"
    r"comparative form|superlative form) of [\w'-]+(?:[.;]|$)", re.I)
COMPARISON = re.compile(
    r"^(The (?:comparative|superlative) form of [\w'-]+); (?:more|most) [\w'-]+\.", re.I)
ORDINAL = re.compile(r"^ordinal:?\s+[\w-]+\)\s*", re.I)
BAD_FORM = {'glossary', 'no-table-tags', 'table-tags', 'inflection-template'}
VALID_FORM = re.compile(r"[a-zA-Z]+(?:[ '-][a-zA-Z]+)*")
STRONG_LANGUAGE = re.compile(
    r"\b(?:asshole|bastard|bitch|bullshit|cunt|dick|fuck|shit|whore|faggot|nigger|"
    r"motherfuck|piss|twat|arsehole|bollocks|wanker|clit)(?:s|es|ing|ed|er|ers)?\b", re.I)
POS_LABELS = {'n pl.': 'noun', 'det': 'determiner'}
POS_CORRECTIONS = {
    'if': 'conjunction', 'because': 'conjunction', 'now': 'adverb', 'then': 'adverb',
    'where': 'adverb', 'when': 'adverb',
}


def word_pattern(terms):
    return re.compile(r"(?<!\w)(?:" + "|".join(re.escape(t) for t in sorted(terms, key=lambda t: (-len(t), t))) + r")(?!\w)", re.I)


def validate_editorial(records):
    identities = set()
    sentences = {}
    for record in records:
        word = record['headword']
        key = word, record['key']
        if key in identities:
            raise ValueError(f'Duplicate reviewed identity: {key}')
        identities.add(key)
        definition = record['definition']
        if not definition.strip() or len(record['examples']) < 2:
            raise ValueError(f'Incomplete reviewed meaning: {key}')
        for sentence in record['examples']:
            if not word_pattern([word]).search(sentence) or not re.search(r'[.!?]["”]?$', sentence):
                raise ValueError(f'Reviewed sentence must use {word} as a whole term: {sentence}')
            # Catch repeated generic examples even if the headword was swapped.
            normalized = word_pattern([word]).sub('_', ' '.join(sentence.casefold().split()))
            if normalized in sentences:
                raise ValueError(f'Repeated example frame: {sentences[normalized]} / {key}')
            sentences[normalized] = key


def prepare_enrichment(enrichment, corrections):
    """Keep provenance of excluded meanings while omitting them from study material."""
    by_id = {s['id']: s['headword'] for s in corrections}
    if len(by_id) != len(corrections):
        raise ValueError('Duplicate sense in source corrections')
    found = set()
    forms = {}
    topics = defaultdict(set)
    for evidence in enrichment['audit']:
        key, word = evidence['senseId'], evidence['headword']
        if key in by_id:
            if by_id[key] != word:
                raise ValueError(f'Source correction belongs to another headword: {key}')
            found.add(key)
            continue
        forms[key] = evidence['forms']
        # Broad inherited travel metadata marks airplane parts such as plate
        # and metal. Only explicitly selected travel terms should carry this tag.
        topics[word].update(t for t in evidence.get('topics', []) if t != 'travel')
    for word, items in enrichment['words'].items():
        enrichment['words'][word] = [s for s in items if s['id'] not in by_id]
    return forms, topics, set(by_id) - found


def refine_word(word, forms_by_sense, changes):
    headword = word['headword']
    if headword in EQUIVALENTS:
        word['variants'] = [EQUIVALENTS[headword]]
    else:
        word['variants'] = []
    literals = {headword, *word['variants']}
    pattern = word_pattern(literals)
    for sense in word['senses']:
        pos, gloss = sense['partOfSpeech'], sense['definition']
        source = sense['sourceIds'][0]
        sense['partOfSpeech'] = POS_LABELS.get(pos, pos)
        if source == 'wiktionary:simple':
            if pos == 'preposition' and headword in POS_CORRECTIONS:
                sense['partOfSpeech'] = POS_CORRECTIONS[headword]
                changes['partOfSpeechCorrections'] += 1
            # Known extract artifacts include "ordinal: twenty-eightth)" and
            # automated comparisons such as "more good". Keep only the gloss.
            cleaned = COMPARISON.sub(r'\1.', ORDINAL.sub('', gloss))
            cleaned = re.sub(r'^usually (?:clubbing|to fan out)\)\s*', '', cleaned)
            if headword == 'illustrator' and cleaned.endswith('magazines)'):
                cleaned = cleaned[:-1] + '.'
            if cleaned != gloss:
                changes['definitionRepairs'] += 1
                sense['definition'] = sense['simpleDefinition'] = cleaned
        # A punctuation token (notably "-" in Wiktextract tables) can match
        # an unrelated sentence. Preserve only source-declared lexical forms.
        forms = {f for f in forms_by_sense.get(sense['id'], ()) if f not in literals
                 and f not in BAD_FORM and len(f) > 1 and VALID_FORM.fullmatch(f)}
        form_pattern = word_pattern(forms) if forms else None
        kept = []
        matches = set()
        for example in sense['examples']:
            if STRONG_LANGUAGE.search(example) and not STRONG_LANGUAGE.search(headword):
                changes['strongLanguageExamplesRemoved'] += 1
                continue
            if re.match(r'^\d{4},\s', example):
                changes['quotedExamplesRemoved'] += 1
                continue
            hits = form_pattern.findall(example) if form_pattern else []
            if not hits and not pattern.search(example):
                changes['nonLexicalExampleMatchesRemoved'] += 1
                continue
            matches.update(v.lower() for v in hits)
            kept.append(example)
        sense['examples'] = kept
        if matches:
            sense['exampleForms'] = sorted(matches)
            changes['sensesWithIllustratedForms'] += 1
        if not STRONG_LANGUAGE.search(headword):
            sense['synonyms'] = [term for term in sense['synonyms'] if not STRONG_LANGUAGE.search(term)]
    if STRONG_LANGUAGE.search(headword):
        # An anatomical synonym alone does not make an insult a medical term.
        word['tags'] = [t for t in word['tags'] if t != 'TOPIC:medicine']
        if not any(t.startswith('TOPIC:') for t in word['tags']):
            word['tags'].append('TOPIC:general')
        word['tags'].append('REGISTER:strong-language')
    # Promotion is stable within a tier, retaining dictionary order. An entry
    # that explains a grammatical form should not displace a usable lexical sense.
    def rank(sense):
        return (sense['status'] != 'ready', not bool(sense['simpleDefinition']),
                not bool(sense['examples']), bool(INFLECTION.match(sense['definition'])))
    before = word['senses'][0]['id']
    word['senses'].sort(key=rank)
    if before != word['senses'][0]['id']:
        changes['defaultsReordered'] += 1


def quality_report(words, changes):
    def coverage(tag):
        selected = [w for w in words if tag in w['tags']]
        return {
            'headwords': len(selected),
            'firstMeaningWithSimpleDefinitionAndExample': sum(
                bool(w['senses'][0]['simpleDefinition'] and w['senses'][0]['examples']) for w in selected),
            'firstMeaningReady': sum(w['senses'][0]['status'] == 'ready' for w in selected),
        }
    return {'adjustments': dict(changes),
            'topicCoverage': {tag[6:]: coverage(tag) for tag in sorted({t for w in words for t in w['tags'] if t.startswith('TOPIC:')})},
            'registeredStrongLanguage': sum('REGISTER:strong-language' in w['tags'] for w in words),
            'editorialSentences': sum(len(s['examples']) for w in words for s in w['senses'] if s['status'] == 'ready')}
