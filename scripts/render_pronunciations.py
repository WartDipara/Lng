"""Refresh optional US audio after npm run prepare:mobile. No model ships to Android.

Install kokoro-onnx==0.6.1 misaki==0.7.4 lameenc==1.9.0 onnxruntime==1.32.0.
From https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
put kokoro-v1.0.int8.onnx and voices-v1.0.bin under .local/kokoro as
model.onnx and voices.bin. Run from the repo root. No network at runtime.
"""
import argparse
import hashlib
import json
from importlib.resources import files
from pathlib import Path
import re

import lameenc
import numpy as np
import onnxruntime as ort

DEST = Path("modules/offline-speech/native/src/main/assets/words")
CACHE = Path(".local/kokoro")
SAMPLE_RATE = 24000
# Kokoro's US phoneme alphabet, not the IPA displayed in the app.
# Keep overrides specific to the meaning and part of speech that were reviewed.
OVERRIDES = {
    ("abducent", "adjective"): "æbdˈusənt",
    ("noncritical", "adjective"): "nˌɑnkɹˈɪɾɪkᵊl",
    ("scrutinise", "verb"): "skɹˈutənˌIz",
    ("update", "verb"): "ˌʌpdˈAt",
    ("to", "preposition"): "tˈu",
    ("inquiry", "noun"): "ɪnkwˈIɹi",
    ("psychiatrist", "noun"): "sˌIkˈIətɹɪst",
    ("of", "preposition"): "ˈʌv",
    ("if", "conjunction"): "ˈɪf",
}


def load(package, path):
    return json.loads(files(package).joinpath(path).read_text(encoding="utf-8"))


def phrase_overrides():
    # Keep the displayed pronunciation and synthesis linked. Word-level lookup
    # cannot distinguish e.g. noun "use" in "make use of" from the verb.
    entries = json.loads(Path("data/phrase-pronunciation.json").read_text(encoding="utf-8"))
    symbols = {"tʃ": "ʧ", "dʒ": "ʤ", "eɪ": "A", "aɪ": "I", "aʊ": "W",
               "ɝ": "ɜɹ", "ɚ": "əɹ", "ː": ""}
    for key, ipa in entries.items():
        sounds = ipa.strip("/")
        for source, replacement in symbols.items():
            sounds = sounds.replace(source, replacement)
        # This English voice expects a stress token immediately before
        # the vowel. Printed IPA places it before the whole syllable.
        sounds = re.sub(r"([ˌˈ])([bcdfhjklmnprstvwxzʧʤɡɹθðʃʒ]+)", r"\2\1", sounds)
        OVERRIDES[tuple(key.split(":"))] = sounds


def inventory():
    phrase_overrides()
    pool = json.loads(Path("mobile/assets/meaning-pool.json").read_text(encoding="utf-8"))
    pairs = {(row["word"]["headword"].lower(), row["sense"]["partOfSpeech"]) for row in pool}
    pairs.add(("vacancy", "noun"))  # Also exercise incremental packs.
    gold, silver = [load("misaki.data", f"us_{s}.json") for s in ("gold", "silver")]

    def lookup(token, pos):
        entry = gold.get(token) or silver.get(token)
        if isinstance(entry, dict):
            tag = {"adjective": "ADJ", "adverb": "ADV"}.get(pos, pos.upper())
            return entry.get(tag) or entry.get("None") or entry["DEFAULT"]
        if not entry:
            raise KeyError(f"Review pronunciation for {token}.{pos}")
        return entry

    sounds = {}
    for word, pos in sorted(pairs):
        if not re.fullmatch("[a-z '-]+", word) or not re.fullmatch("[a-z]+", pos):
            raise ValueError(word)
        sounds[f"{word}.{pos}"] = OVERRIDES.get((word, pos)) or " ".join(
            lookup(token, pos if " " not in word else "") for token in word.split()
        )
    return sounds


def verified(name, checksum):
    path = CACHE / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"Unexpected {path}")
    return str(path)


def isolate(audio):
    # An isolated short vowel can acquire a spurious onset. Prime the voice with
    # "word.", find the pause after it, and discard the entire lead-in.
    width = SAMPLE_RATE // 200
    frames = audio[:len(audio) // width * width].reshape(-1, width)
    energy = np.sqrt(np.mean(frames**2, axis=1))
    speech = np.flatnonzero(energy > energy.max() * 0.03)
    gaps = [(a, b) for a, b in zip(speech, speech[1:])
            if 43 < a - speech[0] < 111 and b - a >= 13 and b - speech[0] < 180]
    if not gaps:
        raise ValueError("No clear pause after the carrier")
    end, start = max(gaps, key=lambda pair: pair[1] - pair[0])
    cut = (end + start) // 2 * width
    return audio[cut:]


def encode(audio):
    peak = float(np.max(np.abs(audio)))
    if not 0.04 < peak < 10:
        raise ValueError("Invalid audio level")
    nonzero = np.flatnonzero(np.abs(audio) > peak * 0.002)
    start = max(0, nonzero[0] - 1200)
    pcm = np.pad(audio[start:nonzero[-1] + 2400], (600, 1200))
    if not 0.22 < len(pcm) / SAMPLE_RATE < 3.5:
        raise ValueError(f"Check duration {len(pcm) / SAMPLE_RATE:.2f}")
    encoder = lameenc.Encoder()
    encoder.set_bit_rate(40)
    encoder.set_in_sample_rate(SAMPLE_RATE)
    encoder.set_channels(1)
    encoder.set_quality(2)
    return encoder.encode((pcm * (28000 / peak)).astype("<i2").tobytes()) + encoder.flush()


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--only", nargs="+", help="Generate specific headwords only")
    opts = args.parse_args()
    sounds = inventory()
    vocab = load("kokoro_onnx", "config.json")["vocab"]
    tensor = verified("voices.bin", "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d")
    model = verified("model.onnx", "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb")
    voice = np.load(tensor)["af_heart"]
    session = ort.SessionOptions()
    session.intra_op_num_threads = 4
    run = ort.InferenceSession(model, session, providers=["CPUExecutionProvider"])
    DEST.mkdir(parents=True, exist_ok=True)
    failed = []
    for stem, sound in sounds.items():
        if opts.only and stem.split(".")[0] not in opts.only:
            continue
        lead = "wˈɜɹd. " if stem not in {"make up for.verb", "strike a balance.verb"} else "wˈɜɹd. … "
        phones = [vocab[c] for c in lead + sound + "."]
        raw = run.run(None, {
            "tokens": np.array([[0, *phones, 0]], dtype=np.int64),
            "style": voice[len(phones) - 1],
            "speed": np.array([0.90], dtype=np.float32),
        })[0].ravel()
        try:
            mp3 = encode(isolate(raw))
        except ValueError as error:
            failed.append((stem, str(error)))
            continue
        (DEST / (stem + ".mp3")).write_bytes(mp3)
        print(stem, sound, len(mp3), flush=True)
    if failed:
        raise ValueError(failed)


if __name__ == "__main__":
    main()
