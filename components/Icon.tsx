import React from 'react';
import { Platform, StyleProp, ViewStyle } from 'react-native';
import { SymbolView, SymbolWeight } from 'expo-symbols';
import type { SFSymbol } from 'sf-symbols-typescript';
import { Ionicons } from '@expo/vector-icons';

// SF Symbols on iOS — the icon set every Apple app draws from, and which
// matches the weight of the surrounding text automatically. Ionicons remain as
// the fallback for Android and web, where SF Symbols do not exist.

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

export function Icon({
  sf,
  fallback,
  size = 17,
  color,
  weight = 'regular',
  style,
}: {
  sf: SFSymbol;
  /** Ionicons name for platforms without SF Symbols. */
  fallback: IoniconName;
  size?: number;
  color: string;
  weight?: SymbolWeight;
  style?: StyleProp<ViewStyle>;
}) {
  const fb = <Ionicons name={fallback} size={size} color={color} />;
  if (Platform.OS !== 'ios') return fb;
  return (
    <SymbolView
      name={sf}
      size={size}
      tintColor={color}
      weight={weight}
      type="monochrome"
      resizeMode="scaleAspectFit"
      fallback={fb}
      style={[{ width: size, height: size }, style]}
    />
  );
}
