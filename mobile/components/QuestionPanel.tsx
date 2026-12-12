import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { InlineGap, PassageReader, type ReaderMode } from './PassageReader';
import { evidenceFor, gapView, passageGaps } from '../passage-model.ts';
import { useTheme } from '../theme';
import { vocabularyCloze, questionTitle, shownInteraction } from '../../src/question-display.ts';
import type { Interaction, Passage, PracticeItem, Question } from '../../src/types.ts';

export interface QuestionPanelProps {
  question: Question;
  passage?: Passage;
  answer: unknown;
  onChange: (answer: unknown) => void;
  submitted: boolean;
  result?: { score: number; maxScore: number };
  feedback?: string;
  deferred?: boolean;
  sessionId?: string;
  onSubmit: () => void | Promise<void>;
  onNext?: () => void;
  onNote: () => void;
  onWord?: (senseId: string) => void;
  phraseLabel?: string;
  contextItems?: readonly PracticeItem[];
  onJump?: (index: number) => void;
  readerPosition?: React.MutableRefObject<Map<string, number>>;
}

type TextField = Extract<Interaction, { kind: 'text' }>['fields'][number];
type ThemeColors = ReturnType<typeof useTheme>['colors'];
const panelColors = (c: ThemeColors) => ({ ink: c.ink, body: c.text, muted: c.muted, teal: c.teal,
  pale: c.blue, border: c.line, white: c.paper, correct: c.paleTeal, wrong: c.paleRed,
  red: c.red, onAccent: c.onAccent });

function stringMap(answer: unknown): Record<string, string> {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return {};
  return Object.fromEntries(Object.entries(answer).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
}

function stringArray(answer: unknown): string[] {
  return Array.isArray(answer) ? answer.filter((item): item is string => typeof item === 'string') : [];
}

function normalized(value: string, caseSensitive = false): string {
  const text = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  return caseSensitive ? text : text.toLocaleLowerCase('en');
}

function textCorrect(field: TextField, value: string): boolean {
  const text = normalized(value, field.caseSensitive);
  return text.length > 0 && text.split(' ').length <= field.maxWords
    && field.accepted.some(item => normalized(item, field.caseSensitive) === text);
}

function readableType(value: string): string {
  const text = value.replace(/-/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const routineInstructions = new Set([
  'Complete the task using the supplied information.',
  'Use the supplied text. Choose the best-supported answer.',
  'Choose the best answer from the passage.',
]);

function readablePrompt(value: string): string {
  return value.replace(/\{\{[^}]+\}\}/g, '________');
}

/** Controlled, offline question UI. The parent owns grading and durable attempt storage. */
export function QuestionPanel(props: QuestionPanelProps) {
  const { colors: c } = useTheme();
  const color = useMemo(() => panelColors(c), [c]);
  const styles = useMemo(() => createStyles(c), [c]);
  const { question, passage, answer, onChange, submitted, result, onSubmit, onNext, onNote, onWord } = props;
  const [attemptSeed] = useState(() => Math.random().toString(36));
  const interaction = useMemo(() => shownInteraction(question, props.sessionId ?? attemptSeed), [question, props.sessionId, attemptSeed]);
  const [reader, setReader] = useState<ReaderMode>(null);
  const [showExplanation, setShowExplanation] = useState(false);
  const [activeMatch, setActiveMatch] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [panelWidth, setPanelWidth] = useState(320);
  const submittingRef = useRef(false);
  const [imageRatio, setImageRatio] = useState(1.5);

  useEffect(() => {
    setReader(null);
    setShowExplanation(false);
    setActiveMatch(null);
    setSubmitError('');
    submittingRef.current = false;
    setSubmitting(false);
  }, [question.id, question.revision]);

  useEffect(() => {
    if (interaction.kind === 'ordering' && !submitted && !props.deferred) {
      const ids = stringArray(answer);
      if (ids.length !== interaction.items.length || new Set(ids).size !== ids.length || !ids.every(id => interaction.items.some(item => item.id === id))) {
        onChange(interaction.items.map(item => item.id));
      }
    }
  }, [interaction, answer, submitted, onChange]);

  useEffect(() => {
    if (question.layout?.kind !== 'diagram' || !question.layout.imageDataUri) return;
    let active = true;
    Image.getSize(question.layout.imageDataUri, (width, height) => {
      if (active && width > 0 && height > 0) {
        setImageRatio(width / height);
      }
    }, () => { if (active) setImageRatio(1.5); });
    return () => { active = false; };
  }, [question.layout?.imageDataUri, question.layout?.kind]);

  const fieldAnswers = stringMap(answer);
  const selectedIds = stringArray(answer);
  const locked = submitted || submitting;
  const ready = interaction.kind === 'choice'
    ? selectedIds.length === interaction.correctIds.length && selectedIds.every(id => interaction.options.some(option => option.id === id))
    : interaction.kind === 'text'
      ? interaction.fields.every(field => (fieldAnswers[field.id] ?? '').trim().length > 0)
      : interaction.kind === 'matching'
        ? interaction.prompts.every(prompt => interaction.options.some(option => option.id === fieldAnswers[prompt.id]))
        : selectedIds.length === interaction.items.length && new Set(selectedIds).size === interaction.items.length && selectedIds.every(id => interaction.items.some(item => item.id === id));

  async function submit() {
    if (locked || !ready || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    try { await onSubmit(); }
    catch (error) { setSubmitError(error instanceof Error ? error.message : 'Your answer could not be saved. Try again.'); }
    finally { submittingRef.current = false; setSubmitting(false); }
  }

  function renderField(field: TextField, label?: string) {
    const value = fieldAnswers[field.id] ?? '';
    const correct = submitted && textCorrect(field, value);
    return (
      <View key={field.id} style={styles.fieldGroup}>
        {!(cloze && !label && /^Gap [1-9]\d*$/.test(field.prompt)) &&
          <Text style={styles.fieldLabel}>{label ?? readablePrompt(field.prompt)}</Text>}
        <TextInput
          accessibilityLabel={label ?? readablePrompt(field.prompt)}
          testID={`answer-${field.id}`}
          value={value}
          onChangeText={text => onChange({ ...fieldAnswers, [field.id]: text })}
          editable={!locked}
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Type your answer"
          placeholderTextColor={color.muted}
          style={[styles.input, submitted && (correct ? styles.correctInput : styles.wrongInput)]}
        />
        {submitted ? (
          <Text style={[styles.feedback, !correct && styles.wrongText]}>
            {correct ? 'Correct.' : `Accepted: ${field.accepted.join(' / ')}`}
          </Text>
        ) : !field.caseSensitive && field.maxWords === 1 && /\bone word\b/i.test(question.instructions) ? null : (
          <Text style={styles.hint}>
            {field.maxWords === 1 ? 'One word' : `Up to ${field.maxWords} words`}.{field.caseSensitive ? ' Match capital letters.' : ''}
          </Text>
        )}
      </View>
    );
  }

  function renderTemplate(text: string, location: string): React.ReactNode {
    if (interaction.kind !== 'text') return <Text style={styles.body}>{text}</Text>;
    return text.split(/(\{\{[^}]+\}\})/g).filter(Boolean).map((part, index) => {
      const match = /^\{\{([^}]+)\}\}$/.exec(part);
      if (!match) return <Text key={`${location}-${index}`} style={styles.body}>{part}</Text>;
      const field = interaction.fields.find(candidate => candidate.id === match[1]);
      return field ? renderField(field) : <Text key={`${location}-${index}`} style={styles.body}>________</Text>;
    });
  }

  function renderTextInteraction() {
    if (interaction.kind !== 'text') return null;
    const layout = question.layout;
    if (layout?.kind === 'table') {
      const rows = layout.rows ?? [];
      const columns = Math.max(1, ...rows.map(row => row.length));
      const cellWidth = columns <= 2 ? Math.max(140, (panelWidth - 1) / columns) : 180;
      const wideTable = cellWidth * columns + 1 > panelWidth + 1;
      return (
        <View style={styles.tableGroup}>
          {wideTable && <Text style={styles.hint}>Swipe sideways to see all columns.</Text>}
          <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.tableContainer}>
            <View accessibilityLabel="Completion table" style={[styles.table, { width: cellWidth * columns + 1 }]}>
              {rows.map((row, rowIndex) => (
                <View key={`row-${rowIndex}`} style={[styles.tableRow, rowIndex === 0 && styles.tableHeading]}>
                  {Array.from({ length: columns }, (_, columnIndex) => <View key={`cell-${columnIndex}`} style={[styles.tableCell, { width: cellWidth }]}>{renderTemplate(row[columnIndex] ?? '', `${rowIndex}-${columnIndex}`)}</View>)}
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      );
    }
    if (layout?.kind === 'flowchart') {
      return <View style={styles.flow}>
        {(layout.steps ?? []).map((step, index) => (
          <View key={`step-${index}`}>
            {index > 0 && <Text accessibilityLabel="Then" style={styles.flowArrow}>↓</Text>}
            <View style={styles.flowStep}>{renderTemplate(step, `step-${index}`)}</View>
          </View>
        ))}
      </View>;
    }
    if (layout?.kind === 'diagram') {
      return <View style={styles.stack}>
        <View style={[styles.diagram, { aspectRatio: imageRatio }]}>
          <Image source={{ uri: layout.imageDataUri }} accessibilityLabel={layout.altText} resizeMode="contain" style={StyleSheet.absoluteFill} />
          {layout.labels?.map((label, index) => <View
            key={label.fieldId}
            accessibilityLabel={`Label ${index + 1}`}
            style={[styles.diagramLabel, { left: `${label.x * 100}%`, top: `${label.y * 100}%` }]}
          ><Text style={styles.diagramLabelText}>{index + 1}</Text></View>)}
        </View>
        <Text style={styles.hint}>{layout.altText}</Text>
        {interaction.fields.map(field => {
          const number = (layout.labels?.findIndex(label => label.fieldId === field.id) ?? -1) + 1;
          return renderField(field, `${number}. ${readablePrompt(field.prompt)}`);
        })}
      </View>;
    }
    return <View style={styles.stack}>{interaction.fields.map(field => renderField(field))}</View>;
  }

  function renderChoices() {
    if (interaction.kind !== 'choice') return null;
    return <View style={styles.stack}>
      {interaction.multiple && !submitted && <Text style={styles.hint}>{selectedIds.length} of {interaction.correctIds.length} selected</Text>}
      {interaction.options.map((option, index) => {
        const selected = selectedIds.includes(option.id);
        const correct = submitted && interaction.correctIds.includes(option.id);
        const wrong = submitted && selected && !correct;
        return <View key={option.id}>
          <Pressable
            accessibilityRole={interaction.multiple ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: selected, disabled: locked }}
            accessibilityLabel={`${String.fromCharCode(65 + index)}. ${option.text}`}
            disabled={locked}
            onPress={() => onChange(interaction.multiple
              ? selected ? selectedIds.filter(id => id !== option.id) : [...selectedIds, option.id]
              : [option.id])}
            style={({ pressed }) => [styles.option, selected && styles.selectedOption, correct && styles.correctOption, wrong && styles.wrongOption, pressed && styles.pressed]}
          >
            <View style={[styles.optionMarker, selected && styles.selectedMarker]}><Text style={[styles.optionLetter, selected && styles.selectedLetter]}>{String.fromCharCode(65 + index)}</Text></View>
            <View style={styles.flex}>
              <Text style={styles.optionText}>{option.text}</Text>
              {submitted && (correct || selected) && <Text style={[styles.feedback, wrong && styles.wrongText]}>{correct ? selected ? 'Your answer · correct' : 'Correct answer' : 'Your answer · incorrect'}</Text>}
            </View>
          </Pressable>
        </View>;
      })}
    </View>;
  }

  function renderMatching() {
    if (interaction.kind !== 'matching') return null;
    return <View style={styles.stack}>
      <Text style={styles.hint}>{interaction.reuseOptions ? 'An option may be used more than once.' : 'Use each option no more than once. To move an option, clear its previous match first.'}</Text>
      {interaction.prompts.map((prompt, index) => {
        const selectedId = fieldAnswers[prompt.id];
        const selected = interaction.options.find(option => option.id === selectedId);
        const correctId = interaction.pairs.find(pair => pair.promptId === prompt.id)?.optionId;
        const correctOption = interaction.options.find(option => option.id === correctId);
        const correct = selectedId === correctId;
        const expanded = activeMatch === prompt.id;
        return <View key={prompt.id} style={styles.matchGroup}>
          <Text style={styles.fieldLabel}>{index + 1}. {prompt.text}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded, disabled: locked }}
            accessibilityLabel={`Choose match for ${prompt.text}. ${selected?.text ?? 'No match chosen.'}`}
            onPress={() => setActiveMatch(expanded ? null : prompt.id)}
            disabled={locked}
            style={({ pressed }) => [styles.matchPicker, submitted && (correct ? styles.correctInput : styles.wrongInput), pressed && styles.pressed]}
          ><Text style={[styles.flex, styles.body]}>{selected?.text ?? 'Choose a match'}</Text><Text style={styles.matchToggle}>{expanded ? '−' : '+'}</Text></Pressable>
          {!locked && selected && <Pressable accessibilityRole="button" style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]} onPress={() => {
            const next = { ...fieldAnswers }; delete next[prompt.id]; onChange(next);
          }}><Text style={styles.linkText}>Clear match</Text></Pressable>}
          {!locked && expanded && <View style={styles.matchOptions}>
            {interaction.options.map(option => {
              const used = !interaction.reuseOptions && Object.entries(fieldAnswers).some(([id, value]) => id !== prompt.id && value === option.id);
              return <Pressable key={option.id} accessibilityRole="button" accessibilityState={{ disabled: used, selected: selectedId === option.id }} disabled={used}
                onPress={() => { onChange({ ...fieldAnswers, [prompt.id]: option.id }); setActiveMatch(null); }}
                style={({ pressed }) => [styles.matchOption, used && styles.disabled, selectedId === option.id && styles.selectedOption, pressed && styles.pressed]}
              ><Text style={styles.body}>{option.text}{used ? ' (already matched)' : ''}</Text></Pressable>;
            })}
          </View>}
          {submitted && <Text style={[styles.feedback, !correct && styles.wrongText]}>{correct ? 'Correct.' : `Correct match: ${correctOption?.text ?? 'Unavailable'}`}</Text>}
        </View>;
      })}
    </View>;
  }

  function renderOrdering() {
    if (interaction.kind !== 'ordering') return null;
    const order = selectedIds.length === interaction.items.length ? selectedIds : interaction.items.map(item => item.id);
    const move = (index: number, direction: number) => {
      const next = [...order]; const other = index + direction;
      if (other < 0 || other >= next.length || locked) return;
      [next[index], next[other]] = [next[other], next[index]];
      onChange(next);
    };
    return <View style={styles.stack}>
      {!submitted && <Text style={styles.hint}>Use Up and Down to arrange the sentences.</Text>}
      {props.deferred && !submitted && !selectedIds.length && <Pressable accessibilityRole="button" disabled={locked} onPress={() => onChange(order)} style={styles.secondaryButton}><Text style={styles.linkText}>Use this order</Text></Pressable>}
      {order.map((id, index) => {
        const item = interaction.items.find(candidate => candidate.id === id);
        const correct = submitted && interaction.correctOrder[index] === id;
        return <View key={id} style={[styles.orderItem, submitted && selectedIds.length > 0 && (correct ? styles.correctOption : styles.wrongOption)]}>
          <View style={styles.orderText}><Text style={styles.orderNumber}>{index + 1}</Text><Text style={[styles.body, styles.flex]}>{item?.text}</Text></View>
          {!submitted && <View style={styles.orderControls}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Move sentence ${index + 1} up`} accessibilityState={{ disabled: locked || index === 0 }} disabled={locked || index === 0} onPress={() => move(index, -1)} style={({ pressed }) => [styles.orderButton, (locked || index === 0) && styles.disabled, pressed && styles.pressed]}><Text style={styles.linkText}>Up</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Move sentence ${index + 1} down`} accessibilityState={{ disabled: locked || index === order.length - 1 }} disabled={locked || index === order.length - 1} onPress={() => move(index, 1)} style={({ pressed }) => [styles.orderButton, (locked || index === order.length - 1) && styles.disabled, pressed && styles.pressed]}><Text style={styles.linkText}>Down</Text></Pressable>
          </View>}
        </View>;
      })}
      {submitted && <View style={styles.answerBox}>
        <Text style={styles.subheading}>Correct order</Text>
        {interaction.correctOrder.map((id, index) => <Text key={id} style={styles.body}>{index + 1}. {interaction.items.find(item => item.id === id)?.text}</Text>)}
      </View>}
    </View>;
  }

  const cloze = passage && passageGaps(passage, question, answer, submitted, props.contextItems);
  const evidence = evidenceFor(question, submitted);
  const isPhrase = question.tags.some(tag => tag.startsWith('LESSON:'));
  const prompt = readablePrompt(question.prompt);
  // Older cloze cards have a single gap and an optional second line with a clue.
  const [sentence, clue] = vocabularyCloze(question) ? prompt.split(/\n+Meaning required:\s*/) : [prompt];
  const parts = (question.type === 'multiple-choice-cloze' || question.type === 'open-cloze') &&
    (interaction.kind === 'choice' && !interaction.multiple || interaction.kind === 'text' && interaction.fields.length === 1)
    ? sentence.split(/_{3,}/) : [];
  const successful = result && result.score === result.maxScore;
  return <View style={styles.root} onLayout={event => setPanelWidth(event.nativeEvent.layout.width)}>
    {(!passage || question.origin !== 'original') && <View style={styles.topline}>
      <Text style={styles.typeLabel}>{readableType(question.type)}</Text>
      <Text style={styles.originLabel}>{question.origin === 'original' ? 'Original practice' : question.origin === 'past-paper' ? 'Past paper' : 'Official sample'}</Text>
    </View>}
    {!passage && !vocabularyCloze(question) && <Text accessibilityRole="header" style={styles.title}>{questionTitle(question)}</Text>}
    {question.exam && <Text style={styles.hint}>{question.exam.name}{question.exam.year ? ` (${question.exam.year})` : ''}: {question.exam.reference}</Text>}
    {passage ? <PassageReader key={question.id + ':' + question.revision} passage={passage} cloze={cloze}
      evidence={evidence.ids} mode={reader} onOpen={setReader} readerPosition={props.readerPosition} onJump={props.onJump}
      prompt={cloze ? 'Gap ' + cloze.current + ' · ' + prompt : prompt} /> :
      question.passageId ? <Text accessibilityRole="alert" style={styles.error}>The reading text is unavailable. Import the content pack containing this passage before answering.</Text> : null}
    {!vocabularyCloze(question) && !routineInstructions.has(question.instructions) &&
      <Text style={styles.instructions}>{question.instructions}</Text>}
    {!cloze && (parts.length === 2 ?
      <Text style={styles.prompt}>{parts[0]}<InlineGap active gap={gapView(question, answer, submitted)} />{parts[1]}</Text> :
      <Text selectable style={styles.prompt}>{sentence}</Text>)}
    {!!clue && <Text style={styles.instructions}>{clue}</Text>}
    {renderChoices()}
    {renderTextInteraction()}
    {renderMatching()}
    {renderOrdering()}
    {submitError ? <Text accessibilityRole="alert" style={styles.error}>{submitError}</Text> : null}
    {submitted ? <View style={[styles.result, successful ? styles.correctOption : styles.resultNeutral]} accessibilityLiveRegion="polite">
      <Text accessibilityRole="header" style={styles.subheading}>{result ? `${result.score} / ${result.maxScore} correct` : 'Answer review'}</Text>
      {!!props.feedback && <Text style={styles.body}>{props.feedback}</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={showExplanation ? "Hide explanation" : "Show explanation"} accessibilityState={{ expanded: showExplanation }} onPress={() => setShowExplanation(!showExplanation)} style={({ pressed }) => [styles.explanationToggle, pressed && styles.pressed]}><Text style={styles.linkText}>{showExplanation ? 'Hide explanation' : 'Show explanation'}</Text><Text style={styles.linkText}>{showExplanation ? '−' : '+'}</Text></Pressable>
      {showExplanation && <Text selectable style={styles.body}>{question.explanation}</Text>}
      {showExplanation && interaction.kind === 'choice' && interaction.options.map((option, index) => question.optionExplanations?.[option.id] && <View key={option.id} style={styles.explanationItem}><Text style={styles.fieldLabel}>{String.fromCharCode(65 + index)}. {option.text}</Text><Text style={styles.optionExplanation}>{question.optionExplanations[option.id]}</Text></View>)}
      {passage && evidence.notGiven && <Text style={styles.body}>
        The passage neither confirms nor contradicts this statement.
      </Text>}
      {cloze && <Pressable accessibilityRole="button" accessibilityLabel="Read corrected text"
        onPress={() => setReader('passage')} style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}>
        <Text style={styles.linkText}>Read corrected text</Text>
      </Pressable>}
      {passage && !!evidence.ids.length && !cloze && <Pressable accessibilityRole="button" accessibilityLabel="Read evidence"
        onPress={() => setReader('evidence')} style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}>
        <Text style={styles.linkText}>Read evidence</Text>
      </Pressable>}
      {onWord && question.senseIds.length > 0 && <View style={styles.wordLinks}>{question.senseIds.map((id, i) => {
        const label = (isPhrase ? 'Study phrase' : 'Study word') + (question.senseIds.length > 1 ? ' ' + (i + 1) : '');
        return <Pressable key={id} accessibilityRole="button" accessibilityLabel={label}
          accessibilityHint={i === 0 ? props.phraseLabel : undefined} onPress={() => onWord(id)}
          style={({ pressed }) => [styles.secondaryButton, { maxWidth: '100%' }, pressed && styles.pressed]}>
          <Text style={styles.linkText}>{label}{i === 0 && props.phraseLabel ? ' · ' + props.phraseLabel : ''}</Text>
        </Pressable>;
      })}</View>}
    </View> : props.deferred ? null : <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !ready || locked || Boolean(question.passageId && !passage), busy: submitting }}
      disabled={!ready || locked || Boolean(question.passageId && !passage)}
      onPress={submit}
      testID="check-answer"
      style={({ pressed }) => [styles.primaryButton, (!ready || locked || Boolean(question.passageId && !passage)) && styles.disabled, pressed && styles.pressed]}
    ><Text style={styles.primaryButtonText}>{submitting ? 'Saving answer…' : 'Check answer'}</Text></Pressable>}
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" onPress={onNote} style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}><Text style={styles.linkText}>Add a note</Text></Pressable>
      {submitted && onNext && <Pressable accessibilityRole="button" onPress={onNext} style={({ pressed }) => [styles.primaryButton, styles.nextButton, pressed && styles.pressed]}><Text style={styles.primaryButtonText}>Next question</Text></Pressable>}
    </View>
  </View>;
}

const createStyles = (c: ThemeColors) => {
  const color = panelColors(c);
  return StyleSheet.create({
  root: { gap: 13, paddingBottom: 4, width: '100%' },
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: 12 },
  topline: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  typeLabel: { color: color.teal, fontSize: 14, fontWeight: '700' },
  originLabel: { color: color.muted, fontSize: 13 },
  title: { fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia' }), fontSize: 25, lineHeight: 32, color: color.ink },
  subheading: { color: color.ink, fontSize: 18, fontWeight: '700', lineHeight: 25 },
  body: { color: color.body, fontSize: 16, lineHeight: 25 },
  hint: { color: color.muted, fontSize: 13, lineHeight: 20 },
  instructions: { color: color.muted, fontSize: 15, lineHeight: 23 },
  prompt: { color: color.ink, fontSize: 19, fontWeight: '600', lineHeight: 29 },
  explanationToggle: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  option: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, backgroundColor: color.white, padding: 15, borderWidth: 1, borderColor: color.border, borderRadius: 10, minHeight: 56 },
  selectedOption: { borderColor: color.teal, backgroundColor: color.correct },
  correctOption: { borderColor: color.teal, backgroundColor: color.correct },
  wrongOption: { borderColor: color.red, backgroundColor: color.wrong },
  optionMarker: { borderWidth: 1, borderColor: color.border, borderRadius: 16, width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  selectedMarker: { backgroundColor: color.teal, borderColor: color.teal },
  optionLetter: { color: color.muted, fontSize: 13, fontWeight: '700' },
  selectedLetter: { color: color.onAccent },
  optionText: { color: color.body, fontSize: 16, lineHeight: 25 },
  optionExplanation: { color: color.muted, fontSize: 14, lineHeight: 23 },
  explanationItem: { gap: 7, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.border },
  fieldGroup: { gap: 7, width: '100%' },
  fieldLabel: { color: color.body, fontSize: 15, lineHeight: 23, fontWeight: '600' },
  input: { backgroundColor: color.white, color: color.ink, borderWidth: 1, borderColor: color.border, borderRadius: 8, paddingHorizontal: 13, paddingVertical: 12, fontSize: 17, minHeight: 50, width: '100%' },
  correctInput: { borderColor: color.teal, backgroundColor: color.correct },
  wrongInput: { borderColor: color.red, backgroundColor: color.wrong },
  feedback: { color: color.teal, fontSize: 13, lineHeight: 20, marginTop: 3 },
  wrongText: { color: color.red },
  tableContainer: { flexGrow: 1, paddingBottom: 8 },
  tableGroup: { gap: 8 },
  table: { borderTopWidth: 1, borderLeftWidth: 1, borderColor: color.border, minWidth: '100%' },
  tableRow: { flexDirection: 'row', alignItems: 'stretch' },
  tableHeading: { backgroundColor: color.pale },
  tableCell: { padding: 13, gap: 10, borderRightWidth: 1, borderBottomWidth: 1, borderColor: color.border },
  flow: { alignSelf: 'stretch', gap: 0 },
  flowStep: { backgroundColor: color.pale, borderRadius: 10, padding: 16, gap: 10 },
  flowArrow: { textAlign: 'center', color: color.teal, fontSize: 24, lineHeight: 38 },
  diagram: { width: '100%', backgroundColor: color.pale, position: 'relative', overflow: 'visible' },
  diagramLabel: { position: 'absolute', width: 28, height: 28, borderRadius: 14, backgroundColor: color.ink, alignItems: 'center', justifyContent: 'center', transform: [{ translateX: -14 }, { translateY: -14 }], borderWidth: 2, borderColor: color.white },
  diagramLabelText: { color: color.white, fontSize: 13, fontWeight: '700' },
  matchGroup: { gap: 8, paddingBottom: 10 },
  matchPicker: { borderWidth: 1, borderColor: color.border, borderRadius: 8, minHeight: 52, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: color.white },
  matchToggle: { color: color.teal, fontSize: 22, fontWeight: '500' },
  matchOptions: { borderWidth: 1, borderColor: color.border, borderRadius: 8, overflow: 'hidden' },
  matchOption: { minHeight: 48, padding: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.border, backgroundColor: color.white },
  clearButton: { alignSelf: 'flex-start', minHeight: 48, justifyContent: 'center', paddingHorizontal: 8 },
  orderItem: { padding: 14, gap: 8, borderWidth: 1, borderColor: color.border, borderRadius: 10, backgroundColor: color.white },
  orderText: { flexDirection: 'row', gap: 12 },
  orderNumber: { color: color.teal, fontSize: 16, fontWeight: '700', lineHeight: 25 },
  orderControls: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  orderButton: { minHeight: 48, minWidth: 64, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, backgroundColor: color.pale, borderRadius: 7 },
  answerBox: { padding: 16, gap: 12, backgroundColor: color.pale, borderRadius: 10 },
  result: { padding: 18, gap: 10, borderRadius: 12, borderWidth: 1 },
  resultNeutral: { backgroundColor: color.pale, borderColor: color.border },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  primaryButton: { minHeight: 52, paddingVertical: 14, paddingHorizontal: 22, borderRadius: 9, backgroundColor: color.teal, alignItems: 'center', justifyContent: 'center' },
  primaryButtonText: { color: color.onAccent, fontSize: 16, fontWeight: '700', lineHeight: 22 },
  secondaryButton: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: color.border, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
  linkText: { color: color.teal, fontSize: 14, lineHeight: 20, fontWeight: '700' },
  nextButton: { flexGrow: 1 },
  wordLinks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 6 },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.45 },
  error: { color: color.red, fontSize: 15, lineHeight: 23, backgroundColor: color.wrong, padding: 13, borderRadius: 8 },
});
};

export default QuestionPanel;
