import { TextStyle } from 'react-native';
import { Colors } from './Colors';

// Apple's text styles (Human Interface Guidelines, "Typography"), in the system
// font. Build 10 set display text in Saira, uppercase and letter-spaced, with
// numbers in JetBrains Mono — a tactical-HUD look, and the single biggest reason
// the app read as Android. SF Pro in sentence case, at Apple's own sizes and
// tracking, is what every first-party app uses.
//
// No fontFamily is set: omitting it IS the system font, and it keeps Dynamic
// Type working. Big numerals use SF Pro Rounded ('ui-rounded'), the face Apple's
// Weather and Fitness use for their headline figures, with tabular digits so
// columns of numbers line up.

const t = (s: TextStyle): TextStyle => ({ color: Colors.label, ...s });

export const Type = {
  largeTitle: t({ fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: 0.4 }),
  title1:     t({ fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: 0.36 }),
  title2:     t({ fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: 0.35 }),
  title3:     t({ fontSize: 20, lineHeight: 25, fontWeight: '600', letterSpacing: 0.38 }),
  headline:   t({ fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.41 }),
  body:       t({ fontSize: 17, lineHeight: 22, letterSpacing: -0.41 }),
  callout:    t({ fontSize: 16, lineHeight: 21, letterSpacing: -0.32 }),
  subhead:    t({ fontSize: 15, lineHeight: 20, letterSpacing: -0.24 }),
  footnote:   t({ fontSize: 13, lineHeight: 18, letterSpacing: -0.08 }),
  caption1:   t({ fontSize: 12, lineHeight: 16 }),
  caption2:   t({ fontSize: 11, lineHeight: 13, letterSpacing: 0.07 }),
};

/** SF Pro Rounded, tabular — for hero numbers (ratings, counts, temperatures). */
export const Rounded: TextStyle = {
  fontFamily: 'ui-rounded',
  fontVariant: ['tabular-nums'],
};

/** Tabular digits in the regular face — for numbers in lists and tables. */
export const Tabular: TextStyle = { fontVariant: ['tabular-nums'] };
