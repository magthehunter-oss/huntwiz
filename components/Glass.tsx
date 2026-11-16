import React from 'react';
import { StyleProp, View, ViewStyle } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';

// Floating controls over the map. On iOS 26 this is real Liquid Glass (the
// material Apple Maps' own buttons use); on earlier versions, where that
// material does not exist, a solid brand-tinted fill stands in.

const GLASS = isLiquidGlassAvailable();

export function Glass({ style, children, interactive }: {
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
  interactive?: boolean;
}) {
  if (GLASS) {
    return (
      <GlassView glassEffectStyle="regular" colorScheme="dark" isInteractive={interactive} style={style}>
        {children}
      </GlassView>
    );
  }
  return <View style={[{ backgroundColor: 'rgba(15,43,41,0.88)' }, style]}>{children}</View>;
}
