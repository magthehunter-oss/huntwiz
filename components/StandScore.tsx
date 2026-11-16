import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Colors } from '../constants/Colors';
import { Rounded, Tabular, Type } from '../constants/Type';
import { scoreText, scoreWord } from '../lib/outlook';
import type { StandOutlook } from '../lib/planner';

// The one way a stand's rating is drawn everywhere: "7/10" for THIS sit and the
// any-deer goal, with the evidence behind it. It is a planning score, never a
// probability — the Hunt Rating (a camera-visit probability) is shown separately
// and labelled as exactly that.

export function scoreColor(score: number): string {
  return score >= 6.5 ? Colors.positive : score >= 5 ? Colors.tint : Colors.secondaryLabel;
}

/** Big number for hero spots. */
export function ScoreHero({ s, size = 44 }: { s: StandOutlook; size?: number }) {
  return (
    <View style={styles.heroRow}>
      <Text accessibilityLabel={`Suitability ${Math.round(s.score)} out of 10`} style={[Rounded, { fontSize: size, lineHeight: size * 1.18, fontWeight: '700', color: Colors.label }]}>
        {Math.round(s.score)}
        <Text style={{ fontSize: size * 0.45, color: Colors.secondaryLabel }}>/10</Text>
      </Text>
      <View style={{ flexShrink: 1, gap: 2 }}>
        <Text style={[Type.headline, { color: scoreColor(s.score) === Colors.tertiaryLabel ? Colors.secondaryLabel : scoreColor(s.score) }]}>{scoreWord(s.score)} suitability</Text>
        <EvidenceNote coverage={s.coverage} warnings={s.warnings} />
      </View>
    </View>
  );
}

/** The actual scoring inputs, progressively disclosed without inventing reasoning. */
export function StandReasons({ s }: { s: StandOutlook }) {
  const [open, setOpen] = useState(false);
  const priority = ['stand_wind', 'recent', 'season', 'access_wind', 'rating', 'owner'];
  const components = [...s.components].sort((a, b) => priority.indexOf(a.key) - priority.indexOf(b.key));
  const preview = components.filter((c) => c.known).slice(0, 2);
  const shown = open ? components : preview;
  return (
    <View style={{ gap: 6 }}>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
        <Text style={[Type.headline, { color: Colors.tint }]}>{open ? 'Hide score details' : 'Why this stand?'}</Text>
      </Pressable>
      {shown.map((c) => <Text key={c.key} style={[Type.footnote, { color: Colors.secondaryLabel }]}>
        <Text style={{ fontWeight: '600' }}>{c.key === 'rating' ? HUNT_RATING_LABEL : c.label}{c.known ? '' : ' · unknown'}: </Text>{c.line}
      </Text>)}
      {s.warnings.filter((w) => w !== 'Low evidence' && !w.startsWith('No camera') && !w.startsWith('Camera not reporting')).map((w) => (
        <Text key={w} style={[Type.footnote, { color: Colors.warning }]}>{w}</Text>
      ))}
      {open && <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>Suitability is a planning score, not a probability. Trip plans also consider each hunter’s goals, pressure and locks.</Text>}
    </View>
  );
}

/** "Evidence 85%" plus the reasons it is thin, so missing data is never hidden. */
export function EvidenceNote({ coverage, warnings }: { coverage: number; warnings?: string[] }) {
  const low = coverage < 40;
  const why = (warnings ?? []).filter((w) => w === 'Low evidence' || w.startsWith('No camera') || w.startsWith('Camera not reporting'));
  return (
    <Text style={[Type.footnote, { color: low ? Colors.warning : Colors.secondaryLabel }]}>
      Evidence {coverage}%{why.length ? ` · ${why.filter((w) => w !== 'Low evidence').join(' · ') || 'low evidence'}` : ''}
    </Text>
  );
}

/** Compact "7/10" for list rows and pills. */
export function ScoreInline({ s }: { s: StandOutlook | null | undefined }) {
  if (!s) return <Text style={[Type.subhead, Tabular, { color: Colors.tertiaryLabel }]}>—</Text>;
  return (
    <Text style={[Type.subhead, Tabular, { color: scoreColor(s.score), fontWeight: '600' }]} accessibilityLabel={`Stand score ${Math.round(s.score)} out of 10`}>
      {scoreText(s)}
    </Text>
  );
}

/** What the Hunt Rating is, in the only words it may be shown with. */
export const HUNT_RATING_LABEL = 'Camera forecast';
export const HUNT_RATING_EXPLAIN = 'Predicted chance a trail camera records a deer at this stand during the sit.';

const styles = StyleSheet.create({
  heroRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 14 },
});
