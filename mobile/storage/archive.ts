import type { Catalog, ContentPack, Word } from '../../src/types.ts';
import { hash } from '../../src/catalog.ts';

// Only the original dictionary's unlisted, revision-one words live here.
// Variable IDs or newer revisions must stay in the regular catalogue.
export type ArchiveKind = 'word' | 'sense';
export interface ArchivePart { kind: ArchiveKind; start: number; buckets: string[] }
export interface ArchiveInput {
  vocabulary?: { id: string; senses: { id: string }[] }[];
  questions?: { senseIds: string[] }[];
}
const width = 24; // 22 remaining hexadecimal ID digits + 2 for the file number.
const legacyId = /^(word|sense):([a-f0-9]{2})([a-f0-9]{22})$/;

/** Binary search over short strings avoids materializing 117k version maps,
 *  140k sense-owner objects and all of their hashes at every cold start. */
export class ArchiveDirectory {
  private readonly buckets: Record<ArchiveKind, string[]> = { word: [], sense: [] };
  private readonly files: string[];

  constructor(files: string[]) { this.files = files; }
  add(part: ArchivePart) {
    const target = this.buckets[part.kind];
    if (!target || target.length !== part.start || part.buckets.some(b => b.length % width)) {
      throw new Error('Invalid offline dictionary directory.');
    }
    target.push(...part.buckets);
  }
  checkComplete() {
    if (this.buckets.word.length !== 256 || this.buckets.sense.length !== 256) {
      throw new Error('Incomplete offline dictionary directory.');
    }
  }
  file(kind: ArchiveKind, id: string, revision = 1) {
    if (revision !== 1) return undefined;
    const match = legacyId.exec(id);
    if (!match || match[1] !== kind) return undefined;
    const bucket = this.buckets[kind][parseInt(match[2], 16)];
    let first = 0, end = bucket.length / width;
    while (first < end) {
      const mid = (first + end) >>> 1;
      const offset = mid * width;
      const key = bucket.slice(offset, offset + width - 2);
      if (key === match[3]) return this.files[parseInt(bucket.slice(offset + width - 2, offset + width), 16)];
      if (key < match[3]) first = mid + 1;
      else end = mid;
    }
    return undefined;
  }
  hasSense(id: string, revision: number) { return !!this.file('sense', id, revision); }

  /** Populate only referenced legacy entries before the regular import planner
   *  checks entity conflicts, unique sense ownership, and linked questions. */
  async hydrate(catalog: Catalog, input: ArchiveInput | ArchiveInput[], read: (file: string) => Promise<ContentPack>) {
    const requested = new Map<string, Set<string>>();
    const add = (kind: ArchiveKind, id: string) => {
      const file = this.file(kind, id);
      if (!file) return;
      if (!requested.has(file)) requested.set(file, new Set());
      requested.get(file)!.add(id);
    };
    for (const pack of Array.isArray(input) ? input : [input]) {
      for (const word of pack.vocabulary ?? []) {
        add('word', word.id);
        for (const sense of word.senses) add('sense', sense.id);
      }
      for (const question of pack.questions ?? []) for (const sid of question.senseIds) add('sense', sid);
    }
    if (!requested.size) return catalog;
    const vocabulary = { ...catalog.entities.vocabulary };
    for (const [file, ids] of requested) {
      for (const word of (await read(file)).vocabulary ?? []) {
        let needed = ids.delete(word.id);
        for (const sense of word.senses) if (ids.delete(sense.id)) needed = true;
        if (!needed) continue;
        const entry = archivedEntry(word, file);
        const existing = vocabulary[word.id];
        if (existing?.[1] && existing[1].hash !== entry.hash) throw new Error('Conflicting saved dictionary revision: ' + word.id);
        vocabulary[word.id] = { ...existing, 1: entry };
      }
      if (ids.size) throw new Error('An archived dictionary entry is missing from its content file.');
    }
    return { ...catalog, entities: { ...catalog.entities, vocabulary } };
  }
}

function archivedEntry(word: Word, file: string) {
  return { revision: word.revision, hash: hash(word), file, sourceIds: word.sourceIds, senseIds: word.senses.map(s => s.id) };
}
