"""Ensure enrichment retains native meaning boundaries and never uses quotations."""
import gzip
import json
from pathlib import Path
import unittest
from scripts.enrich_learner_vocabulary import accepted_sense, examples_for

ROOT = Path(__file__).resolve().parents[1]


class EnrichmentTests(unittest.TestCase):
    def test_collection_scans_upstream_headwords_beyond_the_old_catalogue(self):
        corpus = json.loads(gzip.decompress((ROOT / 'data/learner-enrichment.json.gz').read_bytes()))
        inventory = corpus['sourceInventory']
        self.assertEqual(inventory['ECDICT']['rows'], 770611)
        self.assertEqual(inventory['DictionaryData']['uniqueHeadwords'], 70162)
        self.assertEqual(inventory['topwords']['tokenRows'], 3080821)
        self.assertGreater(corpus['candidateHeadwords'], 40000)
        for word in ['babysitter', 'livestock', 'meadow', 'octopus', 'psychiatrist']:
            self.assertIn(word, corpus['words'])

    def test_full_archive_is_not_confused_with_complete_english_cards(self):
        report = json.loads((ROOT / 'data/ecdict-full-audit.json').read_text())
        lock = json.loads((ROOT / 'data/enrichment-sources.lock.json').read_text())
        source = next(r for r in lock['files'] if r['localFile'] == 'ecdict-stardict.7z')
        self.assertEqual(report['archiveSha256'], source['sha256'])
        self.assertEqual(report['rows'], 3402564)
        self.assertEqual(report['nonemptyEnglishDefinitions'], 177076)
        self.assertEqual(report['structuredExamplePayloads'], 0)
        self.assertLess(report['nonemptyEnglishDefinitions'], report['rows'])

    def test_quality_expansion_has_aligned_content_and_excludes_known_bad_senses(self):
        pack = json.loads(gzip.decompress((ROOT / 'data/learner-vocabulary.pack.json.gz').read_bytes()))
        audit = json.loads(gzip.decompress((ROOT / 'data/learner-vocabulary-audit.json.gz').read_bytes()))
        expanded = {w['id'] for w in audit['words'] if any(s.get('method') in {'source-native-learning-meaning', 'reviewed-original-meaning'} for s in w['selection'])}
        self.assertGreater(len(expanded), 4000)
        excluded = json.loads((ROOT / 'data/learner-source-corrections.json').read_text())['excludedSenses']
        bad_ids = {s['id'] for s in excluded}
        for word in pack['vocabulary']:
            self.assertFalse(bad_ids & {s['id'] for s in word['senses']}, word['headword'])
            if word['id'] in expanded:
                self.assertTrue(any(s['simpleDefinition'] and s['examples'] for s in word['senses']), word['headword'])
        words = {w['headword']: w for w in pack['vocabulary']}
        self.assertIn('equator', words['bulge']['senses'][0]['examples'][1])
        self.assertIn('mental health', words['psychiatrist']['senses'][0]['definition'])
        self.assertIn('TOPIC:medicine', words['psychiatrist']['tags'])

    def test_filter_rejects_quotes_fragments_and_unrelated_examples(self):
        entry = {'pos': 'noun', 'forms': [{'form': 'banks'}]}
        sense = {'examples': [{'text': 'blood bank'}, {'text': 'I sat on the river bank.', 'ref': 'External book'},
            {'text': 'I put my money in the bank.'}, {'text': 'Two banks opened on this street.'},
            {'text': 'She opened her first savings account.'}]}
        examples, _ = examples_for('bank', entry, sense)
        self.assertEqual(examples, ['I put my money in the bank.', 'Two banks opened on this street.'])
        self.assertFalse(accepted_sense(entry, {'glosses': ['Big Apple is a name for New York City.']}, True))
        self.assertFalse(accepted_sense(entry, {'glosses': ['Old use.'], 'tags': ['obsolete']}, False))
        self.assertFalse(accepted_sense(entry, {'glosses': ['Plural of bank.'], 'form_of': [{'word': 'bank'}]}, False))

    def test_native_meanings_and_provenance_match_snapshots(self):
        corpus = json.loads(gzip.decompress((ROOT / 'data/learner-enrichment.json.gz').read_bytes()))
        senses = {s['id']: s for values in corpus['words'].values() for s in values}
        self.assertEqual(len(senses), len(corpus['audit']))
        for name, source_id, simple in [('simple-extract.jsonl.gz', 'wiktionary:simple', True),
                                        ('english-extract.jsonl.gz', 'wiktionary:english', False)]:
            path = ROOT / 'data/raw/enrichment' / name
            if not path.exists():
                continue
            by_line = {}
            for evidence in corpus['audit']:
                if evidence['sourceId'] == source_id:
                    by_line.setdefault(evidence['sourceLine'], []).append(evidence)
            checked = 0
            with gzip.open(path, 'rt', encoding='utf-8') as f:
                for number, line in enumerate(f, 1):
                    if number not in by_line:
                        continue
                    entry = json.loads(line)
                    for evidence in by_line[number]:
                        native = entry['senses'][evidence['sourceSenseIndex']]
                        imported = senses[evidence['senseId']]
                        self.assertEqual(entry['word'], evidence['headword'])
                        self.assertTrue(accepted_sense(entry, native, simple))
                        self.assertEqual(imported['definition'], ' '.join(' '.join(native['glosses']).split()))
                        self.assertEqual(imported['examples'], examples_for(entry['word'], entry, native)[0])
                        self.assertEqual(imported['simpleDefinition'], imported['definition'] if simple else None)
                        checked += 1
            self.assertEqual(checked, sum(len(v) for v in by_line.values()))

    def test_editorial_examples_are_specific_and_not_reused_templates(self):
        data = json.loads((ROOT / 'data/reviewed-learner-senses.json').read_text(encoding='utf-8'))['senses']
        examples = [e for s in data for e in s['examples']]
        self.assertEqual(len(examples), len(set(examples)))
        for sense in data:
            self.assertGreaterEqual(len(sense['examples']), 2)
            self.assertTrue(all(sense['headword'].lower() in e.lower() for e in sense['examples']))
        by_word = {s['headword']: s for s in data}
        self.assertIn('bacteria', by_word['antibiotic']['definition'])
        self.assertIn('carbon dioxide', by_word['photosynthesis']['definition'])
        self.assertIn('civil court', by_word['plaintiff']['definition'])
        self.assertIn('centre line', by_word['abaxial']['definition'])


if __name__ == '__main__':
    unittest.main()
