"""Offline checks for the distributable IPA index, independent of raw downloads."""
import json
import unittest

from scripts.collect_pronunciation import DATA, IPA, MAX_BYTES, candidates, collect, reviewed, verified, vocabulary


class PronunciationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = DATA / 'pronunciation.json'
        cls.bundle = json.loads(cls.path.read_text(encoding='utf-8'))
        cls.entries = cls.bundle['entries']

    def test_source_budget_and_valid_vocabulary_pairs(self):
        files = json.loads((DATA / 'enrichment-sources.lock.json').read_text(encoding='utf-8'))['files']
        source = next(f for f in files if f['id'] == 'evidence:enwiktionary')
        for key in ('license', 'revision', 'sha256'):
            self.assertEqual(self.bundle[key], source[key])
        self.assertLessEqual(self.path.stat().st_size, MAX_BYTES)
        _, pairs = vocabulary()
        pairs.setdefault(('vacancy', 'noun'), 3)  # Legacy vocabulary pack.
        for key, phonetic in self.entries.items():
            self.assertIn(tuple(key.split(':')), pairs)
            self.assertTrue(IPA.fullmatch(phonetic), key)
        self.assertGreaterEqual(sum(':'.join(k) in self.entries for k, rank in pairs.items() if not rank), 400)

    def test_examples_and_heteronyms(self):
        for key, ipa in {'accept:verb': '/əkˈsɛpt/', 'apple:noun': '/ˈæp.əl/',
                         'vacancy:noun': '/ˈveɪ.kən.si/', 'afternoon:noun': '/ˌæf.tɚˈnuːn/',
                         'bias:noun': '/ˈbaɪ.əs/', 'thread:noun': '/ˈθɹɛd/'}.items():
            self.assertEqual(self.entries[key], ipa)
        self.assertNotEqual(self.entries['live:adjective'], self.entries['live:verb'])
        self.assertNotEqual(self.entries['record:noun'], self.entries['record:verb'])
        for word in ('read:verb', 'lead:noun', 'wind:verb', 'tear:noun', 'bass:noun'):
            self.assertNotIn(word, self.entries)

    def test_checked_readings_match_segment_and_stress_evidence(self):
        for key, ipa in reviewed().items():
            self.assertEqual(self.entries[':'.join(key)], ipa)
        self.assertFalse(verified('/ˈæk.sɛpt/', 'AE0 K S EH1 P T'))
        self.assertFalse(verified('/ˈvæ.kən.si/', 'V EY1 K AH0 N S IY0'))
        for word in ('permit', 'use', 'produce', 'project', 'rebel', 'object'):
            self.assertNotEqual(self.entries[word + ':noun'], self.entries[word + ':verb'])
        self.assertEqual(self.entries['close:adjective'], '/kloʊs/')
        self.assertEqual(self.entries['close:verb'], '/kloʊz/')

    def test_preferred_primary_stress_matches_the_sense(self):
        variants = [{'ipa': '/ˈʌp.deɪt/'}, {'ipa': '/ʌpˈdeɪt/'}]
        for pos, ipa in [('verb', '/ʌpˈdeɪt/'), ('noun', '/ˈʌp.deɪt/')]:
            self.assertEqual(candidates(dict(word='update', pos=pos, sounds=variants)), ipa)
            self.assertEqual(self.entries['update:' + pos], ipa)
        self.assertEqual(self.entries['refugee:noun'], '/ˌɹɛf.jʊˈdʒiː/')
        with self.assertRaises(ValueError):
            candidates(dict(word='update', pos='verb', sounds=variants[:1]))
        self.assertIsNone(candidates(dict(pos='verb', sounds=[dict(ipa='/baɪ/', poses=['noun'])])))

    def test_only_unambiguous_same_language_and_part_of_speech(self):
        def row(word, pos, ipa, lang='en'):
            return json.dumps(dict(word=word, pos=pos, lang_code=lang, sounds=[dict(ipa=ipa)])).encode()
        rows = [row('test', 'verb', '/a/'), row('test', 'verb', '/b/'),
                row('test', 'noun', '/c/'), row('test', 'noun', '/d/', 'de'),
                row('test', 'adj', '/e/')]
        self.assertEqual(collect(rows, {'test': {'verb', 'noun'}}), {('test', 'noun'): '/c/'})
        invalid = [{'ipa': '[test]'}, {'ipa': '/test/', 'form': 'plural'},
                   {'ipa': '/test/', 'tags': ['dialectal']}, {'audio': 'test.ogg'}]
        self.assertIsNone(candidates({'sounds': invalid}))
