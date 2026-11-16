import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
  Pressable,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Animated, {
  cancelAnimation, Easing, FadeIn, FadeInDown, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming,
} from 'react-native-reanimated';
import { Colors } from '../constants/Colors';
import { Build17Colors } from '../constants/Build17';
import { Type } from '../constants/Type';
import { ChatHistory } from './ChatHistory';
import { ChatMarkdown } from './ChatMarkdown';
import { Icon } from './Icon';
import { EmptyState, Loading, Tactile } from './ui';
import { useProperty } from '../lib/propertyStore';
import { ChatMessage, ChatThread, askProperty, fetchMessages, isRefusal } from '../lib/chat';

// "Ask your property" — questions answered from this property's own data.
//
// NOT STREAMED yet: the server answers in one piece, so while it works the
// screen shows only what is true — that it is reading this property's data, and
// after a while that a long question is still running. It does not invent steps.
// Once an answer arrives, "Based on" lists the tools that ACTUALLY ran (and their
// inputs) from the stored trace. Live per-tool progress needs the server to send
// events as it works, which is a backend change that needs the owner's approval.
//
// Every answer is grounded server-side: the Edge Function pins the property from
// the request after a membership check, and no tool takes a property parameter,
// so the model cannot ask about the other one.

/** Starter questions. A blank box on a hunting app is intimidating, and these
 *  also teach what the thing can actually do — each maps to a different tool. */
const STARTERS = [
  { title: 'Find my next sit', question: 'Where should I sit this weekend?', sf: 'binoculars' as const, fallback: 'compass-outline' as const },
  { title: 'Read the movement', question: 'When do bucks move on this property?', sf: 'waveform.path' as const, fallback: 'pulse-outline' as const },
  { title: 'Check the cameras', question: 'Which cameras have seen deer lately?', sf: 'camera' as const, fallback: 'camera-outline' as const },
  { title: 'Check the forecast', question: 'How accurate has the forecast been?', sf: 'chart.bar' as const, fallback: 'bar-chart-outline' as const },
];

// Presentation tokens stay local to Build 17; all existing app screens retain
// their own palette. Both entry points use the same conversation engine.
const AI_COLORS = {
  ...Colors,
  background: Build17Colors.background,
  surface: Build17Colors.surface,
  surfaceRaised: '#203631',
  label: Build17Colors.text,
  secondaryLabel: Build17Colors.muted,
  tertiaryLabel: '#81988C',
  separator: 'rgba(244,242,231,0.12)',
  tint: Build17Colors.action,
  tintFill: Build17Colors.action,
  onTint: Build17Colors.background,
};
type ChatPresentation = 'modal' | 'tab';

/** Human labels for the tool trace. Kept here rather than server-side so the
 *  wording can change without redeploying the function. */
const TOOL_LABELS: Record<string, string> = {
  get_forecast: 'Reading the stand forecast',
  get_activity_by_hour: 'Checking movement by hour',
  get_camera_activity: 'Looking at your cameras',
  get_recent_detections: 'Pulling recent photos',
  get_weather: 'Checking the weather',
  get_stands: 'Listing your stands',
  get_property_overview: 'Reading property totals',
  get_forecast_skill: 'Checking forecast accuracy',
};

interface Pending {
  question: string;
  answered?: boolean;
}

export default function ChatScreen({ presentation = 'modal' }: { presentation?: ChatPresentation } = {}) {
  const palette = presentation === 'tab' ? AI_COLORS : Colors;
  const styles = presentation === 'tab' ? aiStyles : modalStyles;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { selected, loading: propsLoading } = useProperty();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [slow, setSlow] = useState(false);
  const [opening, setOpening] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const operation = useRef<'send' | 'history' | null>(null);
  const reduce = useReducedMotion();
  // Follow new content only while the reader is at the bottom; if they scrolled up
  // to re-read something, a new message must not yank them away from it.
  const atBottom = useRef(true);
  // KeyboardAvoidingView measures itself relative to its PARENT, so inside a
  // sheet (which sits below the status bar, under a nav bar) it needs the
  // parent's window offset or the composer ends up behind the keyboard.
  const wrapRef = useRef<View>(null);
  const [kbOffset, setKbOffset] = useState(0);

  const slug = selected?.slug ?? null;
  // The property the screen is on NOW, for replies that land after a switch.
  const slugRef = useRef(slug);
  slugRef.current = slug;
  // Identifies the conversation on screen. Bumped by New, a property change and
  // opening an earlier thread, so a reply or load that lands late can tell it
  // belongs to a conversation the reader has already left (a slug check alone
  // cannot: A -> B -> A, or New, leave the slug unchanged).
  const convGen = useRef(0);

  const newThread = useCallback(() => {
    convGen.current += 1;
    operation.current = null;
    setMessages([]);
    setThreadId(null);
    setPending(null);
    setError(null);
    setDraft('');
    setOpening(false);
    setHistoryNotice(null);
    setShowLatest(false);
    atBottom.current = true;
  }, []);

  const header = (
    <Stack.Screen
      options={{
        headerTransparent: false,
        headerStyle: { backgroundColor: palette.background },
        headerTitleStyle: { color: palette.label },
        headerTintColor: palette.tint,
        headerShadowVisible: false,
        unstable_headerLeftItems: () => [
          { type: 'button' as const, label: 'History', disabled: !!pending || opening, icon: { type: 'sfSymbol' as const, name: 'clock.arrow.circlepath' as const }, onPress: () => { if (!operation.current) setHistoryOpen(true); } },
          ...(messages.length > 0 || pending || opening || draft
            ? [{ type: 'button' as const, label: 'New', icon: { type: 'sfSymbol' as const, name: 'square.and.pencil' as const }, onPress: newThread }]
            : []),
        ],
        unstable_headerRightItems: () => presentation === 'modal'
          ? [{ type: 'button', label: 'Done', variant: 'done', onPress: () => router.back() }]
          : [{ type: 'button', label: 'Insights', icon: { type: 'sfSymbol', name: 'chart.bar' }, onPress: () => router.push('/data') }],
      }}
    />
  );

  // A thread belongs to one property — switching property starts a fresh one
  // rather than carrying a conversation about Remis Ranch into Mountain Lodge,
  // where every answer would be about different data than the questions above it.
  useEffect(() => {
    newThread();
    setHistoryOpen(false);
    return () => { convGen.current += 1; };
  }, [slug, newThread]);

  // "Still working" only after a real wait, never as a fake step.
  useEffect(() => {
    if (!pending) { setSlow(false); return; }
    const t = setTimeout(() => setSlow(true), 9000);
    return () => clearTimeout(t);
  }, [pending]);

  const scrollToEnd = useCallback((force = false) => {
    if (force) atBottom.current = true;
    if (!atBottom.current) return;
    setShowLatest(false);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: !reduce }));
  }, [reduce]);

  const openThread = useCallback(async (t: ChatThread) => {
    setHistoryOpen(false);
    if (!slug || t.property_slug !== slug || operation.current) return;
    const mine = ++convGen.current;
    operation.current = 'history';
    setOpening(true);
    setError(null);
    setHistoryNotice(null);
    try {
      const msgs = await fetchMessages(t.id);
      if (convGen.current !== mine) return;
      setThreadId(t.id);
      setMessages(msgs);
      setDraft('');
      scrollToEnd(true);
    } catch (e: any) {
      if (convGen.current !== mine) return;
      setError(e?.message ?? 'Could not open that conversation.');
    } finally {
      if (convGen.current === mine) { operation.current = null; setOpening(false); }
    }
  }, [slug, scrollToEnd]);

  const send = useCallback(async (text: string) => {
    const question = text.trim();
    if (!question || !slug || operation.current) return;
    operation.current = 'send';

    setDraft('');
    setError(null);
    setHistoryNotice(null);
    setPending({ question });
    scrollToEnd(true);

    // If the property changes while this is in flight, the effect above has
    // already reset the screen for the new property; a late reply must not
    // restore the old property's thread_id, or the next question would be sent
    // to the new property under the old property's thread.
    const sentFor = slug;
    const myConv = convGen.current;
    const stillHere = () => slugRef.current === sentFor && convGen.current === myConv;

    try {
      const reply = await askProperty(slug, question, threadId);
      if (!stillHere()) return;

      if (isRefusal(reply)) {
        // A spend gate is a message, not an error — it has a real answer in it.
        setMessages((prev) => [
          ...prev,
          localMessage('user', question),
          localMessage('assistant', reply.refusal),
        ]);
        setPending(null);
        scrollToEnd();
        return;
      }

      setThreadId(reply.thread_id);
      // The answer is already real. A second network read must not make it
      // disappear or invite the user to pay for the same question again.
      setMessages((prev) => [...prev, localMessage('user', question), localMessage('assistant', reply.answer)]);
      setPending({ question, answered: true });
      try {
        const fresh = await fetchMessages(reply.thread_id);
        if (!stillHere()) return;
        if (fresh.length) setMessages(fresh);
        else setHistoryNotice('Answer received. Conversation history has not caught up yet.');
      } catch {
        if (!stillHere()) return;
        setHistoryNotice('Answer received. Conversation history couldn’t refresh; reopen it from History when you’re connected.');
      }
      setPending(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      scrollToEnd();
    } catch (e: any) {
      if (!stillHere()) return;
      setPending(null);
      setDraft(question);
      setError(e?.message ?? 'Could not reach the assistant. Check your connection and try again.');
    } finally {
      if (stillHere()) operation.current = null;
    }
  }, [slug, threadId, scrollToEnd]);

  if (propsLoading && !selected) {
    return <View style={styles.container}>{header}</View>;
  }

  if (!selected) {
    return (
      <View style={styles.container}>
        {header}
        <EmptyState icon="lock-closed-outline" title="No property" body="There is nothing to ask about until you're added to a property." />
      </View>
    );
  }

  const empty = messages.length === 0 && !pending && !opening;

  return (
    <View
      ref={wrapRef}
      style={styles.container}
      onLayout={() => wrapRef.current?.measureInWindow((_x, y) => setKbOffset(y))}
    >
    {header}
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={kbOffset}
    >

      <View style={styles.context}>
        <View style={styles.contextDot} />
        <Text style={[Type.footnote, { color: palette.secondaryLabel }]}>{selected.display_name}</Text>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        scrollEventThrottle={32}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          atBottom.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80;
          setShowLatest(!atBottom.current);
        }}
        onContentSizeChange={() => { if (!empty) scrollToEnd(); }}
      >
        {empty && (
          <Animated.View entering={reduce ? undefined : FadeIn.duration(300)} style={styles.introWrap}>
            {presentation === 'tab' ? (
              <Image
                source={require('../assets/build17/midday-logo.png')}
                style={styles.introLogo}
                contentFit="contain"
                accessible
                alt="Hunt Wizard — original midday logo"
              />
            ) : (
              <View style={styles.introBadge}>
                <Icon sf="sparkles" fallback="sparkles" size={30} color={palette.tint} weight="semibold" />
              </View>
            )}
            {presentation === 'tab' && <Text style={styles.eyebrow}>HUNT WIZARD AI</Text>}
            <Text style={styles.introTitle}>{presentation === 'tab' ? 'Know more.\nHunt smarter.' : 'Ask about ' + selected.display_name}</Text>
            <Text style={styles.introBody}>
              Your cameras. Your stands. Your forecast.{'\n'}
              Ask a question. See what your property tells you.
            </Text>
            <View style={styles.starters}>
              {STARTERS.map((s) => (
                <Tactile key={s.question} onPress={() => { setDraft(s.question); requestAnimationFrame(() => inputRef.current?.focus()); }} style={styles.starter} accessibilityLabel={s.question}>
                  <View style={styles.starterHeading}>
                    <Icon sf={s.sf} fallback={s.fallback} size={20} color={palette.tint} />
                    <Icon sf="arrow.up.right" fallback="arrow-forward" size={14} color={palette.secondaryLabel} />
                  </View>
                  <Text style={styles.starterTitle}>{s.title}</Text>
                  <Text style={styles.starterText}>{s.question}</Text>
                </Tactile>
              ))}
            </View>
          </Animated.View>
        )}

        {opening && <Loading label="Opening conversation…" />}
        {!opening && messages.map((m) => (
          <Bubble presentation={presentation} key={m.id} role={m.role} text={m.content?.text ?? ''} trace={m.tool_trace} />
        ))}

        {pending && !pending.answered && (
          <>
            <Bubble presentation={presentation} role="user" text={pending.question} trace={null} />
            <View style={[styles.bubble, styles.assistantBubble, styles.thinkingRow]} accessibilityLiveRegion="polite">
              <Dots presentation={presentation} />
              <Text style={styles.thinkingText}>{slow ? 'Still waiting for the assistant…' : 'Waiting for the assistant…'}</Text>
            </View>
          </>
        )}

        {error && (
          <View style={styles.errorBox}>
            <Icon sf="exclamationmark.triangle.fill" fallback="warning-outline" size={15} color={palette.negative} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}
        {historyNotice && <Text style={[Type.footnote, styles.notice]} accessibilityLiveRegion="polite">{historyNotice}</Text>}
      </ScrollView>

      {showLatest && !opening && <Pressable onPress={() => scrollToEnd(true)} accessibilityRole="button" style={styles.latest}>
        <Text style={[Type.subhead, { color: palette.tint }]}>Jump to latest ↓</Text>
      </Pressable>}

      <View style={[styles.composer, { paddingBottom: presentation === 'tab' ? 12 : Math.max(insets.bottom, 10) }]}>
        <View style={styles.inputWrap}>
          <TextInput
            ref={inputRef}
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder={`Ask about ${selected.display_name}`}
            placeholderTextColor={palette.tertiaryLabel}
            accessibilityLabel={`Message about ${selected.display_name}`}
            multiline
            maxLength={1000}
            editable={!pending && !opening}
            onSubmitEditing={() => send(draft)}
            returnKeyType="send"
            blurOnSubmit={false}
            keyboardAppearance="dark"
          />
          <TouchableOpacity
            onPress={() => send(draft)}
            disabled={!draft.trim() || !!pending || opening}
            activeOpacity={0.7}
            accessibilityLabel="Send"
            accessibilityRole="button"
            accessibilityState={{ disabled: !draft.trim() || !!pending || opening, busy: !!pending }}
            style={[styles.sendBtn, (!draft.trim() || !!pending || opening) && styles.sendBtnOff]}
          >
            <Icon sf="arrow.up.circle.fill" fallback="arrow-up-circle" size={30} color={palette.tint} />
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
    <ChatHistory
      visible={historyOpen}
      propertySlug={slug}
      propertyName={selected.display_name}
      currentId={threadId}
      onSelect={openThread}
      onClose={() => setHistoryOpen(false)}
    />
    </View>
  );
}

function Bubble({ role, text, trace, presentation = 'modal' }: {
  presentation?: ChatPresentation;
  role: 'user' | 'assistant';
  text: string;
  trace: ChatMessage['tool_trace'];
}) {
  const styles = presentation === 'tab' ? aiStyles : modalStyles;
  const mine = role === 'user';
  const reduce = useReducedMotion();

  return (
    <Animated.View entering={reduce ? undefined : FadeInDown.duration(240).springify().damping(20)}>
      <View style={[styles.bubble, mine ? styles.userBubble : styles.assistantBubble]}>
        {mine ? <Text style={styles.userText} selectable>{text}</Text> : <ChatMarkdown text={text} />}
      </View>
      {!mine && trace && trace.length > 0 ? <Receipt trace={trace} presentation={presentation} /> : null}
    </Animated.View>
  );
}

/**
 * What the answer was actually built from. Shown rather than hidden because
 * "grounded in your data" is a claim, and this is the receipt: the tools that
 * really ran, their inputs, and any that failed. Tap to expand.
 */
function Receipt({ trace, presentation }: { trace: NonNullable<ChatMessage['tool_trace']>; presentation: ChatPresentation }) {
  const styles = presentation === 'tab' ? aiStyles : modalStyles;
  const palette = presentation === 'tab' ? AI_COLORS : Colors;
  const [open, setOpen] = useState(false);
  const ok = [...new Set(trace.filter((t) => t.ok).map((t) => TOOL_LABELS[t.tool] ?? t.tool))];
  const failed = trace.filter((t) => !t.ok).length;
  return (
    <View style={styles.receipt}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Based on ${ok.length} data source${ok.length === 1 ? '' : 's'}. ${open ? 'Hide' : 'Show'} details.`}
        style={styles.receiptHead}
        hitSlop={8}
      >
        <Text style={styles.sources} numberOfLines={open ? undefined : 1}>
          Based on {ok.length ? ok.join(' · ') : 'no data tools'}{failed ? ` · ${failed} could not be read` : ''}
        </Text>
        <Icon sf={open ? 'chevron.up' : 'chevron.down'} fallback={open ? 'chevron-up' : 'chevron-down'} size={10} color={palette.tertiaryLabel} weight="semibold" />
      </Pressable>
      {open ? (
        <View style={{ gap: 3, marginTop: 4 }}>
          {trace.map((t, i) => (
            <Text key={i} style={[styles.sources, !t.ok && { color: Colors.warning }]}>
              {t.ok ? '✓' : '⚠'} {TOOL_LABELS[t.tool] ?? t.tool}
              {t.args && Object.keys(t.args).length ? ` — ${summarizeArgs(t.args)}` : ''}
              {!t.ok && t.error ? ` (${t.error})` : ''}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function summarizeArgs(args: Record<string, unknown>): string {
  const s = Object.entries(args).map(([k, v]) => `${k.replace(/_/g, ' ')} ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(', ');
  return s.length > 90 ? s.slice(0, 87) + '…' : s;
}

/** Three softly pulsing dots; static when the system asks for reduced motion. */
function Dots({ presentation }: { presentation: ChatPresentation }) {
  const styles = presentation === 'tab' ? aiStyles : modalStyles;
  const reduce = useReducedMotion();
  const a = useSharedValue(0.35);
  const b = useSharedValue(0.35);
  const c = useSharedValue(0.35);
  useEffect(() => {
    if (reduce) return;
    const pulse = (v: typeof a, delay: number) => {
      v.value = withDelay(delay, withRepeat(withSequence(
        withTiming(1, { duration: 420, easing: Easing.inOut(Easing.quad) }),
        withTiming(0.35, { duration: 420, easing: Easing.inOut(Easing.quad) }),
      ), -1));
    };
    pulse(a, 0); pulse(b, 140); pulse(c, 280);
    return () => { cancelAnimation(a); cancelAnimation(b); cancelAnimation(c); };
  }, [reduce, a, b, c]);
  const sa = useAnimatedStyle(() => ({ opacity: a.value }));
  const sb = useAnimatedStyle(() => ({ opacity: b.value }));
  const sc = useAnimatedStyle(() => ({ opacity: c.value }));
  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[styles.dot, sa]} />
      <Animated.View style={[styles.dot, sb]} />
      <Animated.View style={[styles.dot, sc]} />
    </View>
  );
}

/** A message that exists only on screen — used for refusals, which are real
 *  answers but are never written to the transcript by the function. */
let localId = -1;
function localMessage(role: 'user' | 'assistant', text: string): ChatMessage {
  return {
    id: localId--,
    thread_id: '',
    role,
    content: { text },
    tool_trace: null,
    created_at: new Date().toISOString(),
  };
}

function createStyles(palette: typeof Colors) {
  return StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.background },
  context: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 24, paddingVertical: 10 },
  contextDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: palette.tint },
  latest: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 22, backgroundColor: palette.surfaceRaised },
  notice: { color: palette.warning, marginTop: 12 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 20 },

  introWrap: { alignItems: 'flex-start', paddingHorizontal: 8, paddingTop: 24, paddingBottom: 16 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 2, color: palette.tint, marginBottom: 14 },
  introLogo: { width: 96, height: 108, marginBottom: 22 },
  introBadge: {
    width: 68, height: 68, borderRadius: 24, borderCurve: 'continuous',
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: palette.surface,
    marginBottom: 24,
  },
  introTitle: { fontSize: 36, lineHeight: 40, fontWeight: '700', letterSpacing: -1.4, color: palette.label },
  introBody: {
    ...Type.subhead, color: palette.secondaryLabel,
    marginTop: 16, lineHeight: 23,
  },
  starters: { marginTop: 28, width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  starterHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  starterTitle: { ...Type.subhead, fontWeight: '600', color: palette.label, marginBottom: 6 },
  starter: {
    backgroundColor: palette.surface,
    flexGrow: 1, flexBasis: '45%',
    borderRadius: 20, borderCurve: 'continuous',
    paddingVertical: 18, paddingHorizontal: 16,
  },
  starterText: { ...Type.footnote, lineHeight: 19, color: palette.secondaryLabel },

  bubble: {
    borderRadius: 18, borderCurve: 'continuous',
    paddingVertical: 9, paddingHorizontal: 14,
    marginTop: 8, maxWidth: '84%',
  },
  userBubble: { alignSelf: 'flex-end', backgroundColor: palette.tintFill },
  assistantBubble: { alignSelf: 'stretch', maxWidth: '100%', backgroundColor: palette.surface },
  userText: { ...Type.body, color: palette.onTint },
  assistantText: { ...Type.body, color: palette.label },
  sources: { ...Type.footnote, color: palette.secondaryLabel, flexShrink: 1 },

  thinkingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dots: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: palette.secondaryLabel },
  receipt: { marginTop: 4, marginLeft: 6 },
  receiptHead: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  thinkingText: { ...Type.subhead, color: palette.secondaryLabel, flex: 1 },

  errorBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginTop: 14, padding: 12, borderRadius: 12, borderCurve: 'continuous',
    backgroundColor: palette.negative + '1f',
  },
  errorText: { flex: 1, ...Type.footnote, color: palette.label },

  composer: {
    paddingHorizontal: 12, paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.separator,
    backgroundColor: palette.background,
  },
  inputWrap: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 6,
    backgroundColor: palette.surface,
    borderRadius: 20, borderCurve: 'continuous',
    paddingLeft: 14, paddingRight: 4, paddingVertical: 4,
  },
  input: {
    flex: 1, maxHeight: 120,
    paddingTop: 7, paddingBottom: 7,
    ...Type.body, color: palette.label,
  },
  sendBtnOff: { opacity: 0.35 },
  sendBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});

}

const modalStyles = createStyles(Colors);
const aiStyles = createStyles(AI_COLORS);
