import type { NativeStackHeaderItem } from '@react-navigation/native-stack';
import type { Property } from '../lib/huntData';

// Native UIBarButtonItems for the navigation bar (react-native-screens'
// header items), so the property switcher is a real iOS pull-down menu with a
// checkmark on the current choice — not a row of chips inside the page.

export function propertyMenuItem(
  properties: Property[],
  selected: Property | null,
  select: (slug: string) => void,
): NativeStackHeaderItem[] {
  if (properties.length < 2) return [];
  return [
    {
      type: 'menu',
      label: selected?.display_name ?? 'Property',
      icon: { type: 'sfSymbol', name: 'mappin.and.ellipse' },
      accessibilityLabel: `Property: ${selected?.display_name ?? 'none'}. Change property`,
      menu: {
        title: 'Property',
        items: properties.map((p) => ({
          type: 'action' as const,
          label: p.display_name,
          state: p.slug === selected?.slug ? ('on' as const) : ('off' as const),
          onPress: () => select(p.slug),
        })),
      },
    },
  ];
}
