import React, { useEffect } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
  useWindowDimensions,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import SegmentedControl from '@react-native-segmented-control/segmented-control';
import type { SFSymbol } from 'sf-symbols-typescript';
import Animated, {
  Easing,
  cancelAnimation,
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  useReducedMotion,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Colors, SpeciesColor } from '../constants/Colors';
import { Type } from '../constants/Type';
import { Icon } from './Icon';

// The build-11 component kit: iOS grouped-list idioms in the brand's colors.
//
// Rules this file encodes, because they are what makes a screen read as Apple:
//   * surfaces are separated by FILL, never by border + drop shadow;
//   * corners are continuous ("squircle"), not circular arcs;
//   * list rows are >= 44pt tall with hairline separators inset to the text;
//   * headings are sentence case in the system font — no uppercase tracking;
//   * choices between 2-4 options are a native UISegmentedControl, not chips.

export const RADIUS = 16;

/** iOS 26+ draws native controls in Liquid Glass; custom fills on them show square edges. */
const IOS_26 = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 26;

/** Card-shape style, exported for screens that build their own card layouts. */
export const surface: ViewStyle = {
  backgroundColor: Colors.surface,
  borderRadius: RADIUS,
  borderCurve: 'continuous',
  overflow: 'hidden',
};

/**
 * Entrance fade. Build 10 staggered every block by 70ms per index with a
 * 420ms slide, so a screen took about a second to finish arriving — which read
 * as slowness on every tab switch. Apple's own apps do not animate content in;
 * this is a short fade that only smooths the first paint. `index` is accepted
 * for call-site compatibility and deliberately ignored.
 */
export function Reveal({ children }: { index?: number; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return <Animated.View entering={reduce ? undefined : FadeIn.duration(180)}>{children}</Animated.View>;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Pressable card with tactile feedback: a slight spring on press and a light
 * selection haptic. For cards and tiles; list rows use `ListRow`, which
 * highlights instead, the way UITableView cells do.
 */
export function Tactile({ onPress, onLongPress, disabled, style, children, accessibilityLabel }: {
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
  accessibilityLabel?: string;
}) {
  const reduce = useReducedMotion();
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <AnimatedPressable
      disabled={disabled}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      style={[style, anim]}
      onPressIn={() => { if (!reduce && (onPress || onLongPress)) scale.value = withSpring(0.975, { damping: 20, stiffness: 420 }); }}
      onPressOut={() => { scale.value = withSpring(1, { damping: 16, stiffness: 300 }); }}
      onLongPress={onLongPress}
      onPress={() => {
        if (!onPress) return;
        Haptics.selectionAsync().catch(() => {});
        onPress();
      }}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Breathing placeholder block for first loads. */
export function Shimmer({ height = 56, radius = 12, style }: {
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reduce = useReducedMotion();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (reduce) { pulse.value = 1; return; }
    pulse.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse, reduce]);
  const anim = useAnimatedStyle(() => ({ opacity: 0.5 + pulse.value * 0.5 }));
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ height, borderRadius: radius, borderCurve: 'continuous', backgroundColor: Colors.fill }, anim, style]}
    />
  );
}

const SPECIES_CODES: Record<string, string> = {
  deer: 'DR',
  turkey: 'TK',
  bear: 'BR',
  raccoon: 'RC',
  // No 'human' entry, deliberately: photos of people are deleted by the pipeline
  // the moment Stage 1 identifies them, so the app can never receive one.
  empty: '—',
  other: '?',
};

/** Species marker: a tinted rounded square with a two-letter code. */
export function SpeciesBadge({ category, size = 34 }: { category: string; size?: number }) {
  const color = SpeciesColor[category] ?? Colors.tertiaryLabel;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.28,
        borderCurve: 'continuous',
        backgroundColor: color + '26',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: size * 0.36, fontWeight: '700', color }}>
        {SPECIES_CODES[category] ?? '?'}
      </Text>
    </View>
  );
}

/**
 * Section heading in the style of Health / Fitness / Weather: title3 weight,
 * sentence case, optional trailing action ("See All").
 */
export function SectionHeader({ title, action, onAction, style }: {
  title: string;
  action?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.sectionRow, style]}>
      <Text style={[Type.title3, { flexShrink: 1 }]} accessibilityRole="header">{title}</Text>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" accessibilityLabel={`${action}: ${title}`} style={{ minHeight: 44, minWidth: 44, justifyContent: 'center' }}>
          <Text style={[Type.body, { color: Colors.tint }]}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Compatibility wrapper for build-10 call sites that passed a plain string child. */
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <SectionHeader title={typeof children === 'string' ? children : String(children)} />;
}

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[surface, style]}>{children}</View>;
}

/**
 * Inset grouped list, the shape of Settings.app. `header` sits above the card
 * in footnote-weight secondary text; `footer` explains the section beneath it.
 */
export function ListGroup({ header, footer, children, style }: {
  header?: string;
  footer?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ marginBottom: 28 }, style]}>
      {header ? <Text style={styles.groupHeader}>{header}</Text> : null}
      <View style={surface}>{children}</View>
      {footer ? <Text style={styles.groupFooter}>{footer}</Text> : null}
    </View>
  );
}

/** One row of a ListGroup. Highlights on press, like a UITableViewCell. */
export function ListRow({
  title,
  subtitle,
  value,
  icon,
  iconFallback,
  iconColor = Colors.tint,
  onPress,
  chevron,
  last,
  destructive,
  checked,
  trailing,
}: {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: SFSymbol;
  iconFallback?: React.ComponentProps<typeof Icon>['fallback'];
  iconColor?: string;
  onPress?: () => void;
  /** Defaults to true when the row is pressable. */
  chevron?: boolean;
  last?: boolean;
  destructive?: boolean;
  checked?: boolean;
  trailing?: React.ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const showChevron = chevron ?? (!!onPress && checked === undefined);
  const inner = (pressed: boolean) => (
    <View style={[styles.row, pressed && { backgroundColor: Colors.fill }]}>
      {icon ? (
        <View style={[styles.rowIcon, { backgroundColor: iconColor }]}>
          <Icon sf={icon} fallback={iconFallback ?? 'ellipse'} size={15} color={Colors.onTint} weight="semibold" />
        </View>
      ) : null}
      <View style={[styles.rowBody, !last && styles.rowSeparator, fontScale > 1.3 && { flexWrap: 'wrap' }]}>
        <View style={{ flex: 1 }}>
          <Text
            style={[Type.body, destructive && { color: Colors.negative }]}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text style={[Type.footnote, { color: Colors.secondaryLabel, marginTop: 1 }]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {value ? (
          <Text style={[Type.body, { color: Colors.secondaryLabel, flexShrink: 1 }, fontScale > 1.3 && { width: '100%' }]}>{value}</Text>
        ) : null}
        {trailing}
        {checked ? <Icon sf="checkmark" fallback="checkmark" size={16} color={Colors.tint} weight="semibold" /> : null}
        {showChevron ? (
          <Icon sf="chevron.right" fallback="chevron-forward" size={13} color={Colors.tertiaryLabel} weight="semibold" />
        ) : null}
      </View>
    </View>
  );
  if (!onPress) return inner(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={checked === undefined ? undefined : { selected: checked }}
      onPress={() => {
        Haptics.selectionAsync().catch(() => {});
        onPress();
      }}
    >
      {({ pressed }) => inner(pressed)}
    </Pressable>
  );
}

/** Native UISegmentedControl, themed to sit on the brand ground. */
export function Segmented<T extends string | null>({ options, value, onChange, style }: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { fontScale } = useWindowDimensions();
  const index = Math.max(0, options.findIndex((o) => o.key === value));
  // Native segment labels do not grow with Dynamic Type. At larger sizes use
  // the same choices as wrapping, fully labelled controls rather than clipping.
  if (fontScale > 1.3) return (
    <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, style]}>
      {options.map((o) => (
        <Pressable key={String(o.key)} accessibilityRole="button" accessibilityState={{ selected: o.key === value }}
          onPress={() => { Haptics.selectionAsync().catch(() => {}); onChange(o.key); }}
          style={({ pressed }) => ({ minHeight: 44, padding: 12, borderRadius: 14, borderCurve: 'continuous', backgroundColor: o.key === value ? Colors.surfaceRaised : Colors.fill, opacity: pressed ? 0.6 : 1 })}>
          <Text style={[Type.subhead, { color: o.key === value ? Colors.label : Colors.secondaryLabel, fontWeight: o.key === value ? '700' : '400' }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <SegmentedControl
      values={options.map((o) => o.label)}
      selectedIndex={index}
      onChange={(e) => {
        const next = options[e.nativeEvent.selectedSegmentIndex];
        if (next) {
          Haptics.selectionAsync().catch(() => {});
          onChange(next.key);
        }
      }}
      appearance="dark"
      // On iOS 26 the system draws the control as a capsule. Forcing a backgroundColor
      // paints the native view's rectangular bounds behind that capsule (the "square
      // outline around a round control"), so there the system styling is kept and only
      // the selected-segment tint is themed. Earlier iOS keeps the brand fill.
      backgroundColor={IOS_26 ? undefined : Colors.fill}
      tintColor={Colors.surfaceRaised}
      fontStyle={{ color: Colors.secondaryLabel, fontSize: 13, fontWeight: '500' }}
      activeFontStyle={{ color: Colors.label, fontSize: 13, fontWeight: '600' }}
      style={[{ height: 44 }, style]}
    />
  );
}

/** Horizontal capsule meter, 0..1. The bar shape Screen Time and Weather use. */
export function Meter({ value, color = Colors.tint, height = 6, style }: {
  value: number;
  color?: string;
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const w = Math.max(0, Math.min(1, value));
  return (
    <View style={[{ height, borderRadius: height / 2, backgroundColor: Colors.fill, overflow: 'hidden' }, style]}>
      <View style={{ width: `${Math.max(w * 100, w > 0 ? 3 : 0)}%`, height: '100%', borderRadius: height / 2, backgroundColor: color }} />
    </View>
  );
}

/** Inline secondary line under a large title: "Remis Ranch · updated 4 min ago". */
export function ContextLine({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ marginBottom: 16 }, style]}>
      <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{children}</Text>
    </View>
  );
}

export function Loading({ label }: { label?: string }) {
  return (
    <View style={styles.centered} accessibilityLiveRegion="polite" accessibilityState={{ busy: true }}>
      <ActivityIndicator color={Colors.secondaryLabel} />
      {label ? <Text style={[Type.footnote, { color: Colors.secondaryLabel }]}>{label}</Text> : null}
    </View>
  );
}

/**
 * ContentUnavailableView, roughly: a large symbol, a title, and one sentence.
 * `icon` accepts the build-10 Ionicons names too, mapped to their SF equivalent.
 */
const EMPTY_ICONS: Record<string, SFSymbol> = {
  'map-outline': 'map',
  'alert-circle-outline': 'exclamationmark.triangle',
  'images-outline': 'photo.on.rectangle',
  'lock-closed-outline': 'lock',
  'videocam-outline': 'video',
  'navigate-outline': 'location',
  'information-circle-outline': 'info.circle',
};

export function EmptyState({
  icon = 'information-circle-outline',
  sf,
  title,
  body,
  action,
  onAction,
}: {
  icon?: React.ComponentProps<typeof Icon>['fallback'];
  sf?: SFSymbol;
  title: string;
  body?: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <View style={styles.centered}>
      <Icon sf={sf ?? EMPTY_ICONS[icon as string] ?? 'info.circle'} fallback={icon} size={40} color={Colors.tertiaryLabel} weight="light" />
      <Text style={[Type.title3, { textAlign: 'center', marginTop: 6 }]}>{title}</Text>
      {body ? (
        <Text style={[Type.subhead, { color: Colors.secondaryLabel, textAlign: 'center' }]}>{body}</Text>
      ) : null}
      {action && onAction ? <Pressable onPress={onAction} accessibilityRole="button" style={({ pressed }) => ({ minHeight: 44, padding: 12, borderRadius: 12, backgroundColor: pressed ? Colors.fill : undefined })}>
        <Text style={[Type.headline, { color: Colors.tint }]}>{action}</Text>
      </Pressable> : null}
    </View>
  );
}

/** Legacy header, kept for full-screen flows (onboarding) that have no nav bar. */
export function PageHeader({ title, subtitle, action }: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', marginBottom: 20 }}>
      <View style={{ flex: 1 }}>
        <Text style={Type.largeTitle}>{title}</Text>
        {subtitle ? <Text style={[Type.subhead, { color: Colors.secondaryLabel }]}>{subtitle}</Text> : null}
      </View>
      {action}
    </View>
  );
}

export const isIOS26 = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 26;

const styles = StyleSheet.create({
  sectionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    marginTop: 4,
  },
  groupHeader: {
    ...Type.footnote,
    color: Colors.secondaryLabel,
    textTransform: 'uppercase',
    marginLeft: 16,
    marginBottom: 7,
  },
  groupFooter: {
    ...Type.footnote,
    color: Colors.secondaryLabel,
    marginHorizontal: 16,
    marginTop: 7,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, minHeight: 44 },
  rowIcon: {
    width: 29,
    height: 29,
    borderRadius: 7,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
  },
  rowBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingRight: 16,
    minHeight: 44,
  },
  rowSeparator: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.separator,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    paddingHorizontal: 32,
    gap: 8,
  },
});
