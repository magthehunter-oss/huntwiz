// Hunt Wizard brand palette — "midday" colorway, arranged the way iOS arranges
// its own colors.
//
// The hues are the owner's brand assets and did not change in build 11:
// forest teal ground, antique gold accent, warm cream text, mint for "good".
// What changed is the STRUCTURE. Build 10 drew every surface with a hairline
// border plus a drop shadow and set secondary text in hand-picked greens; that
// is a Material habit and was most of why the app "felt Android". iOS separates
// surfaces by fill alone and derives secondary text from the primary label at
// fixed opacities (label / secondaryLabel / tertiaryLabel), so the tokens below
// do the same thing with the brand's cream.
//
// Legacy key names (bgPrimary, cardBg, creamMuted, ...) are kept and re-pointed
// so any screen not yet migrated still renders in the new system.
// Do not add logic here — color constants only.

const CREAM = '238,232,210'; // #eee8d2

export const Colors = {
  // ---- iOS-style semantic tokens (use these in new code) ----
  /** systemGroupedBackground — the screen ground. */
  background: '#0f2b29',
  /** secondarySystemGroupedBackground — cards, list cells. Lifted by fill, not by border. */
  surface: '#17403c',
  /** tertiarySystemGroupedBackground — controls sitting on a surface. */
  surfaceRaised: '#1f4c48',

  label: '#eee8d2',
  secondaryLabel: `rgba(${CREAM},0.64)`,
  tertiaryLabel: `rgba(${CREAM},0.38)`,
  quaternaryLabel: `rgba(${CREAM},0.2)`,
  /** Hairline separators inside grouped lists. */
  separator: `rgba(${CREAM},0.13)`,
  /** systemFill family — tracks, pressed states, placeholder tiles. */
  fill: `rgba(${CREAM},0.09)`,
  fillStrong: `rgba(${CREAM},0.16)`,

  /** App tint — the logo's antique gold. Buttons, links, selected states. */
  tint: '#c9a04a',
  /** Tint for filled controls (text on it is `onTint`). */
  tintFill: '#be963c',
  onTint: '#10231f',

  positive: '#80cbc8',
  negative: '#e07a62',
  warning: '#e0b84f',
  info: '#9edde3',

  // ---- legacy names, re-pointed onto the tokens above ----
  bgPrimary:   '#0f2b29',
  bgSecondary: '#17403c',
  cream:       '#eee8d2',
  creamMuted:  `rgba(${CREAM},0.64)`,
  creamDim:    `rgba(${CREAM},0.38)`,
  creamGold:   '#f0e6aa',
  gold:        '#c9a04a',
  accent:      '#80cbc8',

  cardBg:        '#17403c',
  cardText:      '#eee8d2',
  cardTextMuted: `rgba(${CREAM},0.64)`,
  cardTextDim:   `rgba(${CREAM},0.38)`,
  cardBorder:    `rgba(${CREAM},0.13)`,

  statusGood:    '#80cbc8',
  statusWarn:    '#c9a04a',
  statusDanger:  '#e07a62',
  statusUnknown: '#9edde3',
};

/** Per-species color, shared by badges, bars and charts so a bear is the same color everywhere. */
export const SpeciesColor: Record<string, string> = {
  deer: '#c9a04a',
  bear: '#e07a62',
  turkey: '#80cbc8',
  raccoon: '#9edde3',
};
