import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Path, Defs, LinearGradient, Stop, Line, Circle, Rect } from 'react-native-svg';
import { Colors } from '../constants/Colors';

// Smooth area chart in react-native-svg, drawn the way Apple's Health and
// Weather charts are: a single stroke over a soft gradient, no dashed grid, no
// glow. Pure presentational — callers aggregate the data.

interface Props {
  /** One y-value per x slot, evenly spaced. */
  data: number[];
  /** Slot indices to mark with a dot (e.g. peak hours). */
  peaks?: number[];
  /** Labels drawn under specific slots: [{ at: 6, text: '6 AM' }] */
  labels?: { at: number; text: string }[];
  /** Shaded vertical bands, in slot indices (inclusive) — e.g. dawn/dusk sits. */
  bands?: { from: number; to: number; color?: string }[];
  /** Slot index for a "now" rule. */
  marker?: number;
  height?: number;
  color?: string;
}

/** Catmull-Rom spline through the points, emitted as cubic beziers. */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

let gradientSeq = 0;

export function AreaChart({
  data,
  peaks = [],
  labels = [],
  bands = [],
  marker,
  height = 150,
  color = Colors.tint,
}: Props) {
  const [width, setWidth] = useState(0);
  // Unique per instance: two charts on one screen must not share a gradient id.
  const [gid] = useState(() => `area${gradientSeq++}`);
  const max = Math.max(1e-9, ...data);
  const padTop = 8;
  const padBottom = 2;
  const chartH = height - padTop - padBottom;
  const xAt = (i: number) => (data.length > 1 ? (i / (data.length - 1)) * width : 0);

  const pts = data.map((v, i) => ({ x: xAt(i), y: padTop + chartH - (v / max) * chartH }));
  const line = width > 0 ? smoothPath(pts) : '';
  const area = line ? `${line} L ${width} ${height - padBottom} L 0 ${height - padBottom} Z` : '';

  return (
    <View>
      <View style={{ height }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 && (
          <Svg width={width} height={height}>
            <Defs>
              <LinearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color} stopOpacity={0.38} />
                <Stop offset="1" stopColor={color} stopOpacity={0.02} />
              </LinearGradient>
            </Defs>
            {bands.map((b, i) => (
              <Rect
                key={`b${i}`}
                x={xAt(b.from)}
                y={0}
                width={Math.max(2, xAt(b.to) - xAt(b.from))}
                height={height}
                fill={b.color ?? Colors.fill}
                rx={3}
              />
            ))}
            <Line x1={0} x2={width} y1={height - padBottom} y2={height - padBottom} stroke={Colors.separator} strokeWidth={1} />
            <Path d={area} fill={`url(#${gid})`} />
            <Path d={line} stroke={color} strokeWidth={2.25} fill="none" strokeLinecap="round" />
            {marker != null && marker >= 0 && marker < data.length ? (
              <Line x1={xAt(marker)} x2={xAt(marker)} y1={0} y2={height} stroke={Colors.label} strokeOpacity={0.55} strokeWidth={1} strokeDasharray="2 3" />
            ) : null}
            {peaks.map((i) =>
              i >= 0 && i < pts.length ? (
                <Circle key={i} cx={pts[i].x} cy={pts[i].y} r={4} fill={color} stroke={Colors.surface} strokeWidth={2} />
              ) : null,
            )}
          </Svg>
        )}
      </View>
      {labels.length > 0 && (
        <View style={styles.axis}>
          {labels.map((l) => (
            <Text
              key={l.at}
              style={[
                styles.axisLabel,
                { left: data.length > 1 ? `${(l.at / (data.length - 1)) * 100}%` : 0 },
              ]}
            >
              {l.text}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  axis: { height: 16, marginTop: 4 },
  axisLabel: {
    position: 'absolute',
    fontSize: 11,
    color: Colors.secondaryLabel,
    fontVariant: ['tabular-nums'],
  },
});
