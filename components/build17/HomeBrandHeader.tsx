import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Build17Colors } from '../../constants/Build17';
import { Icon } from '../Icon';
import { PropertyPicker } from '../PropertyPicker';

type HomeBrandHeaderProps = React.ComponentProps<typeof PropertyPicker> & {
  topInset: number;
  onSettings: () => void;
};

/**
 * A presentation-only Home masthead. Property selection stays with the
 * existing picker/store. The landscape is brand artwork, not live conditions.
 */
export function HomeBrandHeader({
  properties,
  selected,
  onSelect,
  topInset,
  onSettings,
}: HomeBrandHeaderProps) {
  return (
    <View style={styles.hero}>
      <Image
        source={require('../../assets/build17/midday-landscape.png')}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        contentPosition="center"
        accessible={false}
      />
      <LinearGradient
        colors={['rgba(10,23,22,0.68)', 'rgba(10,23,22,0.22)', 'rgba(10,23,22,0.86)', Build17Colors.background]}
        locations={[0, 0.3, 0.7, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <View style={[styles.content, { paddingTop: topInset + 10 }]}>
        <View style={styles.utilityRow}>
          <View style={[styles.property, !selected && styles.emptyProperty]}>
            <PropertyPicker
              properties={properties}
              selected={selected}
              onSelect={onSelect}
              compact
            />
          </View>
          <Pressable
            onPress={onSettings}
            style={({ pressed }) => [styles.account, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Account and settings"
          >
            <Icon sf="person.crop.circle" fallback="person-circle-outline" size={27} color={Build17Colors.text} />
          </Pressable>
        </View>

        <Image
          source={require('../../assets/build17/midday-logo.png')}
          style={styles.logo}
          contentFit="contain"
          accessibilityLabel="Hunt Wizard"
          accessible
        />
        <Text style={styles.eyebrow}>Made for your time outside</Text>
        <Text style={styles.title} accessibilityRole="header">Your next great hunt.</Text>
        <Text style={styles.subtitle}>A clearer picture of your property. A better plan for the field.</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: Build17Colors.background },
  content: { paddingHorizontal: 24, paddingBottom: 30 },
  utilityRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 24 },
  property: {
    flex: 1,
    backgroundColor: 'rgba(10,23,22,0.86)',
    borderRadius: 25,
    borderCurve: 'continuous',
    paddingHorizontal: 18,
  },
  emptyProperty: { backgroundColor: 'transparent' },
  account: {
    width: 48,
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(10,23,22,0.86)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: { width: 106, height: 122, marginBottom: 22 },
  eyebrow: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: 0.3, color: Build17Colors.action, marginBottom: 8 },
  title: { fontSize: 40, lineHeight: 44, fontWeight: '700', letterSpacing: -1.3, color: Build17Colors.text },
  subtitle: { fontSize: 16, lineHeight: 23, color: Build17Colors.muted, marginTop: 12 },
  pressed: { opacity: 0.65 },
});