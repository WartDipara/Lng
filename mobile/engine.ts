import { questionTitle } from '../src/question-display.ts';
import { submitPractice } from '../src/practice-session.ts';
import { retryItems } from './passage-model.ts';
import type { ArchiveDirectory, ArchiveInput } from './storage/archive.ts';
import { isLearningHeadword } from '../src/vocabulary-topics.ts';
import { searchWords } from './word-search.ts';
import { recordQuestionTest } from '../src/question-progress.ts';
import { recordMeaningTest, recordWordTest } from '../src/word-progress.ts';
import { emptyCatalog, hash, kinds, latest, planImport } from '../src/catalog.ts';
import { emptyUserState, recordAttempt, saveNote, markMastered } from '../src/notebook.ts';
import { invariant, validatePack, validateUserState } from '../src/validation.ts';
import { scheduleReview, type Rating } from '../src/learning.ts';
import type { Catalog, ContentPack, ContentEntity, Word, Question, Passage, Target, Note, Attempt, UserState, Kind, PracticeSession } from '../src/types.ts';

export interface JsonIO { read(path: string): Promise<string | null>; write(path: string, text: string): Promise<void> }
export interface WordRow { id: string; headword: string; tags: string[]; ready: string[]; hidden?: boolean }
export interface QuestionRow { id: string; title: string; type: string; tags: string[]; passageId?: string; passageTitle?: string }
export interface BootProgress { phase: string; completed: number; total: number }
export interface BundleIndex {
  catalog: Catalog; words: WordRow[]; questions: QuestionRow[]; wordsSorted?: boolean;
  notices?: { title: string; text: string }[]; archive?: ArchiveDirectory;
  lookupWord?: (id: string, revision: number) => Promise<Word | null>;
}
export interface BundleAccess { index(onProgress?: (progress: BootProgress) => void): Promise<BundleIndex>; pack(file: string): Promise<ContentPack | null> }
interface Overlay { catalog: Catalog; words: WordRow[]; questions: QuestionRow[] }
interface DraftAnswers { sessionId: string; checkpoint: string; answers: unknown[] }
interface Envelope<T> { sequence: number; checksum: string; data: T }
export interface Backup { format: 'engdictionary-backup'; version: 1; createdAt: string; user: UserState; packs: ContentPack[] }

export function id(prefix: string) { return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; }
const wordRow = (word: Word): WordRow => ({ id: word.id, headword: word.headword, tags: word.tags, ready: word.senses.filter(s => s.status === 'ready').map(s => s.id) });
const questionRow = (q: Question): QuestionRow => ({ id: q.id, title: questionTitle(q), type: q.type, tags: q.tags, ...(q.passageId && { passageId: q.passageId }) });
const wordCollator = new Intl.Collator('en');
const compareWords = (a: WordRow, b: WordRow) => Number(b.ready.length > 0) - Number(a.ready.length > 0) || wordCollator.compare(a.headword, b.headword);
// Yield a JS turn so React Native can paint progress. This is cooperative work,
// not another thread: JSON.parse and object construction still run on the JS thread.
const yieldToUI = () => new Promise<void>(resolve => setTimeout(resolve, 0));
async function overlayCatalog(base: Catalog, overlay: Catalog): Promise<Catalog> {
  if (!Object.keys(overlay.packs).length) return base;
  const result: Catalog = { schemaVersion: 1, packs: { ...base.packs, ...overlay.packs }, entities: { sources: {}, vocabulary: {}, passages: {}, questions: {} } };
  for (const [packId, saved] of Object.entries(overlay.packs)) {
    const shipped = base.packs[packId];
    if (shipped) result.packs[packId] = { version: Math.max(shipped.version, saved.version), versions: { ...shipped.versions, ...saved.versions } };
  }
  for (const kind of kinds) {
    const changes = overlay.entities[kind];
    if (!Object.keys(changes).length) { result.entities[kind] = base.entities[kind]; continue; }
    let copied = 0;
    // Avoid allocating a second 131k-entry Object.entries/tuple array.
    for (const entityId in base.entities[kind]) {
      result.entities[kind][entityId] = base.entities[kind][entityId];
      if (++copied % 2000 === 0) await yieldToUI();
    }
    for (const entityId in changes) {
      const versions = { ...base.entities[kind][entityId] };
      for (const [revision, entry] of Object.entries(changes[entityId])) {
        // A prior APK may have shipped identical content in different shards.
        // Retain its logical revision but use the file present on this device.
        if (versions[revision]?.hash !== entry.hash) versions[revision] = entry;
      }
      result.entities[kind][entityId] = versions;
    }
  }
  return result;
}

/** Platform-independent mobile repository. All data commits use two checksummed slots. */
export class StudyEngine {
  catalog = emptyCatalog();
  words: WordRow[] = [];
  questions: QuestionRow[] = [];
  user = emptyUserState();
  recovered = false;
  private base!: BundleIndex;
  private overlay: Overlay = { catalog: emptyCatalog(), words: [], questions: [] };
  private sequences: Record<string, number> = {};
  private userCheckpoint = '';
  private queue: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, ContentPack>();
  private loading = new Map<string, Promise<ContentPack>>();
  private senseOwners = new Map<string, { wordId: string; revision: number }>();
  private io: JsonIO;
  private bundled: BundleAccess;
  constructor(io: JsonIO, bundled: BundleAccess) { this.io = io; this.bundled = bundled; }

  private async readSlots<T>(name: string, fallback: T, validate?: (value: unknown) => void, matches?: (value: T) => boolean): Promise<T> {
    const results: Envelope<T>[] = []; let present = 0;
    for (const slot of [0, 1]) {
      const text = await this.io.read(`${name}-${slot}.json`);
      if (text !== null) {
        present++;
        try {
          const item = JSON.parse(text) as Envelope<T>;
          invariant(Number.isSafeInteger(item.sequence) && item.sequence > 0 && item.sequence % 2 === slot && hash(item.data) === item.checksum, 'Invalid snapshot');
          validate?.(item.data); results.push(item);
        } catch { this.recovered = true; }
      }
    }
    // A draft journal is supplemental. The checksummed user snapshot still
    // contains the last checkpoint, including the unsubmitted set itself.
    invariant(name === 'answers' || !present || results.length, `Both ${name} snapshots are damaged. Restore a backup; existing files were not overwritten.`);
    results.sort((a, b) => b.sequence - a.sequence);
    this.sequences[name] = results[0]?.sequence ?? 0;
    if (name === 'user' && results[0]) this.userCheckpoint = results[0].sequence + '-' + results[0].checksum;
    return results.find(item => !matches || matches(item.data))?.data ?? fallback;
  }
  private async commit(name: string, data: unknown) {
    const sequence = (this.sequences[name] ?? 0) + 1;
    const checksum = hash(data);
    await this.io.write(`${name}-${sequence % 2}.json`, JSON.stringify({ sequence, checksum, data }));
    this.sequences[name] = sequence;
    if (name === 'user') this.userCheckpoint = sequence + '-' + checksum;
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue.then(action); this.queue = task.catch(() => {}); return task;
  }
  async initialize(onProgress?: (progress: BootProgress) => void) {
    this.base = await this.bundled.index(onProgress);
    onProgress?.({ phase: 'Opening saved progress', completed: 0, total: 2 });
    await yieldToUI();
    this.overlay = await this.readSlots('content', this.overlay);
    onProgress?.({ phase: 'Opening saved progress', completed: 1, total: 2 });
    this.user = await this.readSlots('user', emptyUserState(), validateUserState);
    const draft = await this.readSlots<DraftAnswers | null>('answers', null, value => {
      const data = value as DraftAnswers;
      invariant(typeof data.sessionId === 'string' && typeof data.checkpoint === 'string' && Array.isArray(data.answers), 'Invalid draft');
    }, data => data?.checkpoint === this.userCheckpoint);
    if (draft) {
      const pending = this.user.practiceSessions?.find(s => s.id === draft.sessionId && !s.submittedAt);
      if (pending && pending.items.length === draft.answers.length) {
        pending.items.forEach((item, i) => { item.answer = draft.answers[i]; });
      }
    }
    if (!this.user.profile) await this.updateUser(user => ({ ...user, profile: { id: id('learner'), name: 'My learning', createdAt: new Date().toISOString() } }));
    onProgress?.({ phase: 'Opening saved progress', completed: 2, total: 2 });
    const publish = await this.prepareIndex(this.overlay, onProgress);
    publish();
    onProgress?.({ phase: 'Ready', completed: 1, total: 1 });
  }
  notices() { return this.base.notices ?? []; }
  private async prepareIndex(overlay: Overlay, onProgress?: (progress: BootProgress) => void) {
    onProgress?.({ phase: 'Preparing library', completed: 0, total: 1 });
    await yieldToUI();
    const shipped = await this.withArchive(this.base.catalog, {
      vocabulary: Object.keys(overlay.catalog.entities.vocabulary).map(id => ({ id, senses: [] })),
    });
    const catalog = await overlayCatalog(shipped, overlay.catalog);
    const overlayWords = overlay.words.filter(word =>
      (latest(overlay.catalog.entities.vocabulary[word.id])?.revision ?? 0) >= (latest(shipped.entities.vocabulary[word.id])?.revision ?? 0));
    let words: WordRow[];
    if (this.base.wordsSorted && !overlayWords.length) {
      // The shipped word index is sorted at build time; no cold-start map or sort.
      words = this.base.words;
    } else if (this.base.wordsSorted) {
      const changedIds = new Set(overlayWords.map(word => word.id));
      const changed = [...overlayWords].sort(compareWords);
      words = [];
      let changedAt = 0; let completed = 0;
      for (const word of this.base.words) {
        if (!changedIds.has(word.id)) {
          while (changedAt < changed.length && compareWords(changed[changedAt], word) < 0) words.push(changed[changedAt++]);
          words.push(word);
        }
        if (++completed % 2000 === 0) {
          onProgress?.({ phase: 'Preparing words', completed, total: this.base.words.length });
          await yieldToUI();
        }
      }
      while (changedAt < changed.length) words.push(changed[changedAt++]);
    } else {
      // Compatibility path for older indexes and small test bundles.
      const wordMap = new Map<string, WordRow>();
      let completed = 0;
      for (const word of this.base.words) {
        wordMap.set(word.id, word);
        if (++completed % 2000 === 0) await yieldToUI();
      }
      for (const word of overlayWords) wordMap.set(word.id, word);
      words = [...wordMap.values()].sort(compareWords);
    }
    onProgress?.({ phase: 'Preparing words', completed: words.length, total: words.length });
    await yieldToUI();
    const questionMap = new Map(this.base.questions.map(q => [q.id, q]));
    for (const q of overlay.questions) {
      if ((latest(overlay.catalog.entities.questions[q.id])?.revision ?? 0) >=
          (latest(shipped.entities.questions[q.id])?.revision ?? 0)) questionMap.set(q.id, q);
    }
    const senseOwners = catalog.entities.vocabulary === this.catalog.entities.vocabulary
      ? this.senseOwners : new Map<string, { wordId: string; revision: number }>();
    const wordIds = senseOwners === this.senseOwners ? [] : Object.keys(catalog.entities.vocabulary);
    let completed = 0;
    for (const wordId of wordIds) {
      const revisions = catalog.entities.vocabulary[wordId];
      for (const revision in revisions) {
        const version = revisions[revision];
        const owner = { wordId, revision: version.revision };
        for (const senseId of version.senseIds ?? []) {
          const old = senseOwners.get(senseId);
          if (!old || version.revision > old.revision) senseOwners.set(senseId, owner);
        }
      }
      if (++completed % 2000 === 0) {
        onProgress?.({ phase: 'Preparing meanings', completed, total: wordIds.length });
        await yieldToUI();
      }
    }
    onProgress?.({ phase: 'Preparing meanings', completed, total: wordIds.length });
    // Prepare all fallible work before the catalog commit. After a successful
    // write, switch all views together without awaiting another asset read.
    const visible = (word: WordRow) => !word.hidden && isLearningHeadword(word.headword);
    const active = words.every(visible) ? words : words.filter(visible);
    const questions = [...questionMap.values()];
    return () => {
      this.overlay = overlay;
      this.catalog = catalog;
      this.words = active;
      this.questions = questions;
      this.senseOwners = senseOwners;
    };
  }
  async pack(file: string): Promise<ContentPack> {
    const cached = this.cache.get(file);
    if (cached) return cached;
    const inFlight = this.loading.get(file);
    if (inFlight) return inFlight;
    const load = this.loadPack(file);
    this.loading.set(file, load);
    try { return await load; }
    finally { this.loading.delete(file); }
  }
  private async loadPack(file: string): Promise<ContentPack> {
    // A newer APK can include a previously imported pack. Prefer its immutable
    // copy and only touch the document store if the bundled copy is unavailable.
    let pack: ContentPack | null = null;
    let bundleError: unknown;
    try { pack = await this.bundled.pack(file); }
    catch (error) { bundleError = error; }
    if (!pack) {
      const text = await this.io.read(`packs/${file}`);
      if (text === null && bundleError) throw bundleError;
      invariant(text !== null, 'This content is unavailable. Import its original package.');
      const damaged = 'The saved content package is damaged. Import its original package.';
      try { pack = JSON.parse(text) as ContentPack; }
      catch { throw new Error(damaged); }
      invariant(pack && hash(pack) + '.json' === file, damaged);
    }
    this.cache.set(file, pack);
    if (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value!);
    return pack;
  }
  private async withArchive(catalog: Catalog, input: ArchiveInput | ArchiveInput[]) {
    return this.base.archive ? this.base.archive.hydrate(catalog, input, file => this.pack(file)) : catalog;
  }
  async entity<T extends ContentEntity>(kind: Kind, entityId: string, revision?: number): Promise<T | null> {
    const versions = this.catalog.entities[kind][entityId];
    const entry = revision ? versions?.[revision] : latest(versions);
    if (kind === 'vocabulary' && entry && this.base.lookupWord
      && this.base.catalog.entities.vocabulary[entityId]?.[entry.revision]?.file === entry.file) {
      const word = await this.base.lookupWord(entityId, entry.revision);
      if (word) return word as T;
    }
    const file = entry?.file ?? (kind === 'vocabulary' ? this.base.archive?.file('word', entityId, revision) : undefined);
    if (!file) return null;
    const pack = await this.pack(file);
    return ((pack[kind] ?? []) as ContentEntity[]).find(e => e.id === entityId && e.revision === (entry?.revision ?? 1)) as T ?? null;
  }
  async word(wordId: string, revision?: number) { return this.entity<Word>('vocabulary', wordId, revision); }
  async question(qid: string, revision?: number) { return this.entity<Question>('questions', qid, revision); }
  async passage(pid: string, revision: number) { return this.entity<Passage>('passages', pid, revision); }
  async sense(sid: string, revision?: number) {
    const owner = this.senseOwners.get(sid);
    const archive = !owner && this.base.archive?.file('sense', sid, revision);
    const word = owner ? await this.word(owner.wordId, revision ?? owner.revision)
      : archive ? (await this.pack(archive)).vocabulary?.find(w => w.senses.some(s => s.id === sid)) : null;
    const sense = word?.senses.find(s => s.id === sid);
    return word && sense ? { word, sense } : null;
  }
  targetExists(target: Target) {
    if (target.kind === 'question') return Boolean(this.catalog.entities.questions[target.id]?.[target.revision]);
    const owner = this.senseOwners.get(target.id);
    return Boolean(owner && this.catalog.entities.vocabulary[owner.wordId]?.[target.revision]?.senseIds?.includes(target.id))
      || !!this.base.archive?.hasSense(target.id, target.revision);
  }
  searchWords(query: string, tag = '', readyOnly = false, limit = 100, topic = '') {
    return searchWords(this.words, query, tag, readyOnly, limit, topic);
  }
  async previewCatalog(packs: ContentPack[]) {
    return this.withArchive(this.catalog, packs);
  }
  async preview(pack: unknown) {
    validatePack(pack);
    return planImport(await this.previewCatalog([pack]), pack).counts;
  }
  private async stageContent(packs: ContentPack[], restoreHistory: boolean) {
    let catalog = await this.previewCatalog(packs);
    const remaining = [...packs];
    const overlay: Overlay = {
      catalog: { ...this.overlay.catalog, packs: { ...this.overlay.catalog.packs }, entities: { ...this.overlay.catalog.entities } },
      words: this.overlay.words, questions: this.overlay.questions,
    };
    const files = new Map<string, ContentPack>();
    const repairs = new Map<string, ContentPack>();
    const words = new Map(overlay.words.map(w => [w.id, w]));
    const questions = new Map(overlay.questions.map(q => [q.id, q]));
    const counts = { added: 0, updated: 0, skipped: 0 };
    while (remaining.length) {
      const position = restoreHistory ? remaining.findIndex(pack =>
        pack.requires.every(r => (catalog.packs[r.packId]?.version ?? 0) >= r.minVersion)
        && !remaining.some(p => p.packId === pack.packId && p.packVersion < pack.packVersion)) : 0;
      invariant(position >= 0, 'This backup is missing an earlier required content package.');
      const pack = remaining.splice(position, 1)[0];
      const result = planImport(catalog, pack, { restoreHistory });
      if (!result.changed) {
        // A package may still be registered after its physical file is lost.
        // Reimporting the exact same digest repairs it without changing history.
        if (!files.has(result.digest) && this.base.catalog.packs[pack.packId]?.versions[pack.packVersion] !== result.digest) {
          const raw = await this.io.read(`packs/${result.digest}.json`);
          let intact = false;
          try { intact = !!raw && hash(JSON.parse(raw)) === result.digest; }
          catch { /* Reinstall the validated copy after preflight. */ }
          if (!intact) repairs.set(result.digest, pack);
        }
        continue;
      }
      catalog = result.catalog;
      counts.added += result.counts.added;
      counts.updated += result.counts.updated;
      counts.skipped += result.counts.skipped;
      files.set(result.digest, pack);
      const previous = overlay.catalog.packs[pack.packId];
      overlay.catalog.packs[pack.packId] = {
        version: Math.max(previous?.version ?? 0, pack.packVersion),
        versions: { ...previous?.versions, [pack.packVersion]: result.digest },
      };
      for (const kind of kinds) {
        if (!pack[kind]?.length) continue;
        if (overlay.catalog.entities[kind] === this.overlay.catalog.entities[kind]) {
          overlay.catalog.entities[kind] = { ...this.overlay.catalog.entities[kind] };
        }
        for (const entity of (pack[kind] ?? []) as ContentEntity[]) {
          const versions = catalog.entities[kind][entity.id];
          const entry = versions?.[entity.revision];
          if (entry?.file !== result.digest + '.json') continue;
          // Keep only imported revisions. Bundled files can move on upgrade.
          const changes = overlay.catalog.entities[kind];
          changes[entity.id] = { ...changes[entity.id], [entry.revision]: entry };
          if (latest(versions) !== entry) continue;
          if (kind === 'vocabulary') words.set(entity.id, wordRow(entity as Word));
          if (kind === 'questions') questions.set(entity.id, questionRow(entity as Question));
        }
      }
    }
    overlay.words = [...words.values()];
    overlay.questions = [...questions.values()];
    return { catalog, overlay, files, repairs, counts };
  }
  private async saveContent(overlay: Overlay, files: Map<string, ContentPack>, repairs: Map<string, ContentPack>) {
    for (const [digest, pack] of repairs) await this.io.write(`packs/${digest}.json`, JSON.stringify(pack));
    if (!files.size) return;
    const publish = await this.prepareIndex(overlay);
    // Files are immutable. A failed write leaves the previous catalog intact.
    for (const [digest, pack] of files) await this.io.write(`packs/${digest}.json`, JSON.stringify(pack));
    await this.commit('content', overlay);
    publish();
  }
  async import(pack: unknown) {
    return this.importMany([pack]);
  }
  async importMany(orderedPacks: unknown[]) {
    return this.serialize(async () => {
      invariant(orderedPacks.length, 'Select at least one content package.');
      const packs = orderedPacks.map(pack => { validatePack(pack); return pack; });
      const { overlay, files, repairs, counts } = await this.stageContent(packs, false);
      await this.saveContent(overlay, files, repairs);
      return { ...counts, duplicate: !files.size };
    });
  }
  private async changeUser(update: (user: UserState) => UserState | Promise<UserState>) {
    return this.serialize(async () => {
      const next = await update(this.user);
      if (next === this.user) return;
      validateUserState(next);
      await this.commit('user', next); this.user = next;
    });
  }
  async updateUser(update: (user: UserState) => UserState) {
    return this.changeUser(user => update(structuredClone(user)));
  }
  async attempt(attempt: Attempt, rating: Rating) {
    invariant(this.targetExists(attempt.target), 'The content for this answer is unavailable.');
    return this.changeUser(user => {
      if (user.attempts.some(a => a.id === attempt.id)) return recordAttempt(user, attempt);
      return scheduleReview(recordAttempt(user, attempt), attempt.target, rating, new Date(attempt.createdAt));
    });
  }
  async startPractice(count: number, questionIds: string[], order: 'random' | 'passage' = 'random') {
    invariant(Number.isInteger(count) && count >= 1 && count <= 50 && count <= questionIds.length, 'Choose 1–50 questions within the available pool.');
    const pool = [...new Set(questionIds)];
    invariant(count <= pool.length, 'Not enough different questions.');
    if (order === 'random') {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
    }
    const sessionId = id('practice');
    await this.changeUser(async user => {
      invariant(!user.practiceSessions?.some(s => !s.submittedAt), 'Resume your unfinished practice first.');
      const items: PracticeSession['items'] = [];
      for (const qid of pool.slice(0, count)) {
        const question = await this.question(qid); invariant(question, 'A selected question is unavailable.');
        const passage = question.passageId ? await this.passage(question.passageId, question.passageRevision!) : undefined;
        invariant(!question.passageId || passage, 'A selected passage is unavailable.');
        items.push({ question: structuredClone(question), ...(passage ? { passage: structuredClone(passage) } : {}), answer: null });
      }
      const session: PracticeSession = { id: sessionId, createdAt: new Date().toISOString(), items };
      // Reading a four-question article must not change the learner's custom set size.
      return { ...user, ...(order === 'random' && { practiceSize: count }), practiceSessions: [...user.practiceSessions ?? [], session] };
    });
    return sessionId;
  }
  async retryMissed(sourceId: string) {
    const sessionId = id('practice');
    await this.changeUser(user => {
      const sessions = user.practiceSessions ?? [];
      invariant(!sessions.some(s => !s.submittedAt), 'Resume your unfinished practice first.');
      const source = sessions.find(s => s.id === sourceId);
      invariant(source?.submittedAt, 'Submit this practice set before trying it again.');
      const items = retryItems(source.items);
      invariant(items.length, 'All answers were correct.');
      const session = { id: sessionId, createdAt: new Date().toISOString(), items };
      return { ...user, practiceSessions: [...sessions, session] };
    });
    return sessionId;
  }
  async savePracticeAnswer(sessionId: string, index: number, answer: unknown) {
    // A text field can change on every keystroke. Journal only the current
    // answers, never rewrite the notebook, every question and all past sets.
    // All subsequent full user commits checkpoint the draft and invalidate
    // this journal via the sequence and checksum. Even if a corrupted snapshot
    // rolls the sequence back, its answers cannot overwrite a different save.
    const saved = structuredClone(answer);
    await this.serialize(async () => {
      const user = this.user;
      const session = user.practiceSessions?.find(s => s.id === sessionId);
      invariant(session && !session.submittedAt && session.items[index], 'This practice cannot be edited.');
      const items = session.items.map((item, i) => i === index ? { ...item, answer: saved } : item);
      const draft: DraftAnswers = { sessionId, checkpoint: this.userCheckpoint, answers: items.map(item => item.answer) };
      await this.commit('answers', draft);
      this.user = { ...user, practiceSessions: user.practiceSessions!.map(s => s === session ? { ...s, items } : s) };
    });
  }
  async submitPractice(sessionId: string) {
    await this.changeUser(user => submitPractice(user, sessionId, new Date().toISOString()));
  }
  async questionTest(input: { id: string; target: Target; answer: unknown; createdAt: string }) {
    let result!: ReturnType<typeof recordQuestionTest>;
    await this.changeUser(async user => {
      const question = await this.question(input.target.id, input.target.revision);
      invariant(input.target.kind === 'question' && question, 'This question is unavailable.');
      result = recordQuestionTest(user, question, input);
      return result.state;
    });
    return { score: result.score, maxScore: result.maxScore, outcome: result.outcome };
  }
  async meaningTest(input: { id: string; target: Target; choiceId: string | null; choice: string | null; createdAt: string }) {
    invariant(input.target.kind === 'sense' && this.targetExists(input.target), 'This meaning is unavailable.');
    return this.changeUser(user => recordMeaningTest(user, { ...input, correctId: input.target.id }));
  }
  async wordTest(input: { id: string; target: Target; text: string; assisted: boolean; method?: 'tiles'; revealed?: boolean; createdAt: string }) {
    return this.changeUser(async user => {
      const found = await this.sense(input.target.id, input.target.revision);
      invariant(input.target.kind === 'sense' && found, 'This meaning is unavailable.');
      return recordWordTest(user, { ...input, accepted: [found.word.headword, ...found.word.variants] }).state;
    });
  }
  async note(note: Note) { return this.changeUser(user => saveNote(user, note)); }
  async deleteNote(noteId: string) { return this.changeUser(user => ({ ...user, notes: user.notes.filter(n => n.id !== noteId) })); }
  async mastery(target: Target, mastered: boolean) { return this.changeUser(user => markMastered(user, target, mastered, new Date().toISOString())); }
  async backup(): Promise<Backup> {
    return this.serialize(async () => {
      const packs: ContentPack[] = [];
      const bundledFiles = new Set(Object.values(this.base.catalog.packs).flatMap(p => Object.values(p.versions)));
      const files = new Set(Object.values(this.overlay.catalog.packs).flatMap(p => Object.values(p.versions)));
      for (const file of files) if (!bundledFiles.has(file)) packs.push(structuredClone(await this.pack(file + '.json')));
      return { format: 'engdictionary-backup', version: 1, createdAt: new Date().toISOString(), user: structuredClone(this.user), packs };
    });
  }
  async restore(input: unknown) {
    const backup = input as Backup;
    invariant(backup?.format === 'engdictionary-backup' && backup.version === 1 && Array.isArray(backup.packs), 'This is not an EngDictionary backup.');
    validateUserState(backup.user);
    for (const pack of backup.packs) validatePack(pack);
    return this.serialize(async () => {
      const { catalog, overlay, files, repairs } = await this.stageContent(backup.packs, true);
      const user = structuredClone(backup.user);
      if (!user.profile && this.user.profile) user.profile = { ...this.user.profile };
      const restoredSenses = new Set<string>();
      for (const pack of files.values()) for (const word of pack.vocabulary ?? []) {
        for (const sense of word.senses) restoredSenses.add(`${sense.id}@${word.revision}`);
      }
      const verify = (target: Target) => {
        const available = target.kind === 'question' ? catalog.entities.questions[target.id]?.[target.revision]
          : this.targetExists(target) || restoredSenses.has(`${target.id}@${target.revision}`);
        invariant(available, `Backup needs missing content ${target.id}@${target.revision}. Import the original package before restoring.`);
      };
      for (const note of user.notes) if (note.target) verify(note.target);
      for (const items of [user.attempts, user.reviews, user.mistakes]) for (const item of items) verify(item.target);
      // Publish the full catalog once. If user storage fails afterwards, only
      // additive content was committed and the existing notebook stays intact.
      await this.saveContent(overlay, files, repairs);
      await this.commit('user', user);
      this.user = user;
    });
  }
}
