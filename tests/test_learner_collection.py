"""Quality and provenance gates for the actual publisher-derived learner corpus."""
import gzip
import hashlib
import json
import re
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET
from scripts.build_learner_vocabulary import rejection_reason, parse_terms, parse_definitions
from scripts.learner_quality import validate_editorial

ROOT = Path(__file__).resolve().parents[1]


class LearnerCollectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pack = json.loads(gzip.decompress((ROOT / "data/learner-vocabulary.pack.json.gz").read_bytes()))
        cls.audit = json.loads(gzip.decompress((ROOT / "data/learner-vocabulary-audit.json.gz").read_bytes()))
        cls.words = {w["headword"]: w for w in cls.pack["vocabulary"]}
        cls.manifest = json.loads((ROOT / "data/learner-sources.lock.json").read_text())

    def test_rejects_number_padding_but_keeps_real_terms(self):
        for word in ["100 ml", "101st", "120th", "1st", "999th", "10 mg", "2026", "COVID-19", "word [noun]", "non", "A", ""]:
            self.assertIsNotNone(rejection_reason(word), word)
        for word in ["first", "second", "millilitre", "passport", "check-in", "don't", "machine learning", "I", "a", "post", "ex"]:
            self.assertIsNone(rejection_reason(word), word)
        self.assertTrue(all(rejection_reason(w) is None for w in self.words))

    def test_every_entry_has_traceable_selection_and_definition(self):
        words = self.pack["vocabulary"]
        self.assertEqual(len(self.words), len(words))
        self.assertEqual(len({w["id"] for w in words}), len(words))
        evidence = {e["id"]: e for e in self.audit["words"]}
        sources = {s["id"] for s in self.pack["sources"]}
        senses = []
        for word in words:
            self.assertTrue(word["senses"], word["headword"])
            self.assertTrue(evidence[word["id"]]["selection"], word["headword"])
            self.assertTrue(set(word["sourceIds"]) <= sources)
            self.assertIn("COLLECTION:learner", word["tags"])
            self.assertTrue(any(t.startswith("TOPIC:") for t in word["tags"]))
            for sense in word["senses"]:
                senses.append(sense["id"])
                self.assertTrue(sense["definition"].strip())
                self.assertTrue(set(sense["sourceIds"]) <= sources)
                self.assertNotIn("\ufffd", sense["definition"])
                self.assertNotIn(word["headword"], sense["synonyms"])
                if sense['status'] == 'ready':
                    self.assertEqual(sense['sourceIds'], ['learner:reviewed-explanations'])
                    self.assertTrue(sense['simpleDefinition'])
                    self.assertGreaterEqual(len(sense['examples']), 2)
        self.assertEqual(len(senses), len(set(senses)))

    def test_useful_topic_examples_are_present(self):
        cases = {"passport": "travel", "hotel": "travel", "apple": "food", "post": "daily", "true": "daily", "false": "daily",
                 "hypothesis": "academic", "dividend": "finance", "plaintiff": "law", "antibiotic": "medicine",
                 "algorithm": "technology", "turbine": "engineering", "ecosystem": "science", "treadmill": "fitness"}
        for word, topic in cases.items():
            self.assertIn("TOPIC:" + topic, self.words[word]["tags"], word)
        for bad in ["101st", "120th", "100 ml", "References", "TRUE", "FALSE"]:
            self.assertNotIn(bad, self.words)
        # A travel course must not become a dump of specialist sailing terminology.
        for technical in ['ratlin', 'deadeye', 'stokehole', 'chandelle']:
            self.assertNotIn('TOPIC:travel', self.words.get(technical, {}).get('tags', []))

    def test_coverage_report_does_not_claim_complete_cards(self):
        report = json.loads((ROOT / "data/learner-collection-report.json").read_text())
        words = list(self.words.values())
        self.assertEqual(report["headwords"], len(words))
        for field, value in [("SimpleDefinition", "simpleDefinition"), ("Examples", "examples"), ("Synonyms", "synonyms")]:
            self.assertEqual(report["missing" + field], sum(not any(s[value] for s in w["senses"]) for w in words))
        self.assertEqual(report["readySenses"], sum(s['status'] == 'ready' for w in words for s in w['senses']))
        for topic, count in report["topics"].items():
            self.assertEqual(count, sum("TOPIC:" + topic in w["tags"] for w in words))
        self.assertEqual(report["sourceLockSha256"], hashlib.sha256((ROOT / "data/learner-sources.lock.json").read_bytes()).hexdigest())
        self.assertEqual(report["packSha256"], hashlib.sha256(gzip.decompress((ROOT / "data/learner-vocabulary.pack.json.gz").read_bytes())).hexdigest())
        self.assertEqual(report["auditSha256"], hashlib.sha256(gzip.decompress((ROOT / "data/learner-vocabulary-audit.json.gz").read_bytes())).hexdigest())

    def test_first_meaning_covers_the_core_courses_and_teaches_the_intended_use(self):
        for word in self.words.values():
            if not {'TOPIC:daily', 'TOPIC:spoken', 'TOPIC:travel'}.intersection(word['tags']):
                continue
            meaning = word['senses'][0]
            self.assertTrue(meaning['simpleDefinition'] and meaning['examples'], word['headword'])
            self.assertNotIn('REGISTER:strong-language', word['tags'])
        for word, term in {'customs': 'border', 'coach': 'bus', 'platform': 'railway', 'reception': 'hotel',
                           'better': 'higher quality', 'bacteria': 'single cell', 'fungus': 'mushroom',
                           'shingles': 'chickenpox', 'be': 'identity', 'to': 'moves', 'not': 'negative'}.items():
            self.assertIn(term, self.words[word]['senses'][0]['simpleDefinition'], word)
        for word in ['metal', 'plate']:
            self.assertNotIn('TOPIC:travel', self.words[word]['tags'])
        self.assertNotIn('REGISTER:strong-language', self.words['bastardy proceeding']['tags'])
        self.assertIn('REGISTER:strong-language', self.words['bullshit']['tags'])

    def test_example_inflections_never_change_the_spelling_answer(self):
        for headword, inflection in [('go', 'went'), ('have', 'had'), ('swim', 'swum'), ('eat', 'ate')]:
            word = self.words[headword]
            self.assertNotIn(inflection, word['variants'])
            self.assertTrue(any(inflection in s.get('exampleForms', []) for s in word['senses']), headword)
        self.assertIn('colour', self.words['color']['variants'])
        self.assertIn('e-mail', self.words['email']['variants'])
        for word in self.words.values():
            for sense in word['senses']:
                forms = sense.get('exampleForms', [])
                self.assertFalse({'-', 'no-table-tags', 'glossary'}.intersection(forms))
                self.assertFalse(set(word['variants']).intersection(forms))
                tokens = [word['headword']] + word['variants'] + forms
                for sentence in sense['examples']:
                    self.assertTrue(any(re.search(r'(?<!\w)' + re.escape(t) + r'(?!\w)', sentence, re.I)
                                        for t in tokens), (word['headword'], sentence))
                self.assertNotRegex(sense['definition'], r'^ordinal:?\s+[a-z-]+\)')
                self.assertNotRegex(sense['definition'], r'^(?:The comparative|The superlative) form of \w+; (?:more|most) \w+\.')

    def test_editorial_guards_reject_missing_targets_and_reused_frames(self):
        card = {'key': 'fruit', 'headword': 'apple', 'definition': 'A round fruit.',
                'examples': ['She cut an apple in half.', 'An apple fell from the tree.']}
        with self.assertRaisesRegex(ValueError, 'whole term'):
            validate_editorial([{**card, 'examples': ['A pineapple fell.', 'The apple was red.']}])
        with self.assertRaisesRegex(ValueError, 'Repeated example frame'):
            validate_editorial([card, {**card, 'headword': 'orange',
                'examples': ['She cut an orange in half.', 'An orange has thick skin.']}])

    def test_source_snapshots_and_parsers_when_cache_is_available(self):
        # CI builds use committed, audited packages and do not need external downloads.
        raw = ROOT / "data/raw/learner"
        if not all((raw / r["localFile"]).exists() for r in self.manifest["files"]):
            self.skipTest("Raw publisher snapshots are not present in this checkout")
        for record in self.manifest["files"]:
            self.assertEqual(hashlib.sha256((raw / record["localFile"]).read_bytes()).hexdigest(), record["sha256"])
            if record["role"] == "terms":
                terms = list(parse_terms(record))
                self.assertTrue(terms)
                self.assertFalse(any(t["headword"] == "References" for t in terms))
                if record["list"] == "ngsl":
                    ranks = {t["headword"]: t["rank"] for t in terms}
                    self.assertEqual(ranks["the"], 1)
                    self.assertEqual(ranks["be"], 2)
                if record["list"] == "nawl":
                    self.assertTrue(all("http" not in t["headword"] for t in terms))
            if record["role"] == "definitions":
                definitions = {(d["headword"], d["definition"]) for d in parse_definitions(record)}
                for word in self.words.values():
                    for sense in word["senses"]:
                        if record["id"] in sense["sourceIds"]:
                            self.assertTrue(any((spelling, sense['simpleDefinition']) in definitions for spelling in [word['headword']] + word['variants']))

    def test_senses_are_not_joined_by_spelling_alone(self):
        bank = self.words["bank"]
        simple = [s for s in bank["senses"] if any(i.startswith('publisher:') for i in s['sourceIds'])]
        self.assertTrue(simple)
        self.assertTrue(all(not s["synonyms"] and not s["examples"] for s in simple))
        river = [s for s in bank["senses"] if "sloping land" in s["definition"]]
        self.assertTrue(river)
        self.assertTrue(all(s["simpleDefinition"] is None for s in river))
        # The pronoun I must not silently become the chemical symbol for iodine.
        self.assertFalse(any("halogen" in s["definition"] for s in self.words["I"]["senses"]))
        self.assertIn("official document", self.words['passport']['senses'][0]['definition'])
        self.assertTrue(all(any(s['simpleDefinition'] for s in w['senses']) for w in self.words.values() if 'LIST:NGSL' in w['tags']))
        self.assertIn('e-mail', self.words['email']['variants'])

    def test_every_dictionary_gloss_example_and_synonym_matches_its_source_sense(self):
        from collections import defaultdict
        from scripts.build_learner_vocabulary import normalize
        path = ROOT / "data/raw/learner/english-wordnet-2025.xml.gz"
        if not path.exists():
            self.skipTest("Raw WordNet snapshot is not present in this checkout")
        lexicon = ET.fromstring(gzip.decompress(path.read_bytes())).find('Lexicon')
        synsets = {s.attrib['id']: s for s in lexicon.findall('Synset')}
        members = defaultdict(set); meanings = {}
        for lexical in lexicon.findall('LexicalEntry'):
            word = lexical.find('Lemma').attrib['writtenForm']
            for sense in lexical.findall('Sense'):
                sid = 'sense:' + hashlib.sha256(sense.attrib['id'].encode()).hexdigest()[:24]
                meanings[sid] = sense.attrib['synset']
                members[sense.attrib['synset']].add(word)
        for word in self.words.values():
            for sense in word['senses']:
                if sense['sourceIds'] != ['oewn:2025']:
                    continue
                synset_id = meanings[sense['id']]
                source = synsets[synset_id]
                self.assertEqual(sense['definition'], source.findtext('Definition'))
                self.assertTrue(set(sense['synonyms']) <= members[synset_id] - {word['headword']})
                self.assertTrue(set(sense['examples']) <= {normalize(e.text) for e in source.findall('Example') if e.text})
                import re
                for example in sense['examples']:
                    self.assertTrue(any(re.search(r'(?<!\w)' + re.escape(term) + r'(?!\w)', example, re.IGNORECASE)
                                        for term in [word['headword']] + word['variants'] + sense.get('exampleForms', [])),
                                    (word['headword'], example))


if __name__ == "__main__":
    unittest.main()
