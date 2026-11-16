import { View } from 'react-native';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DarkTheme, ThemeProvider } from '@react-navigation/native';
import type { Session } from '@supabase/supabase-js';
import { Colors } from '../constants/Colors';
import { inlineTitleHeader } from '../constants/navigation';
import { PropertyProvider, SELECTED_PROPERTY_KEY } from '../lib/propertyStore';
import { supabase } from '../lib/supabase';
import { hydrateCache } from '../lib/cache';
import { OnboardingOverlay } from '../components/OnboardingOverlay';

// Root of the build-11 navigation tree:
//
//   Stack (root)
//   ├─ (tabs)            native UITabBarController — see (tabs)/_layout.tsx
//   │   ├─ (home)        own stack: Home → Settings → Privacy, Home → Cameras
//   │   ├─ forecast      own stack, large title "Movement"
//   │   ├─ map           full-bleed, no bar
//   │   ├─ photos        own stack, large title "Photos"
//   │   └─ ai            property-grounded conversations
//   ├─ data/index        property insights, pushed from Home or AI
//   ├─ chat              modal sheet
//   ├─ upload            modal sheet
//   └─ reset-password    deep-link target
//
// Build 10 put every screen in one JS tab navigator and hid the non-tab ones
// with href:null, so Settings/Chat/Upload swapped in like tabs: no push, no
// swipe-back, no sheet. That flat structure was a large part of the
// "doesn't feel like an iPhone app" feedback.

// Keep a back destination when /data or /chat is opened from a cold deep link.
export const unstable_settings = { anchor: '(tabs)' };

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Colors.tint,
    background: Colors.background,
    card: Colors.background,
    text: Colors.label,
    border: Colors.separator,
  },
};

export default function RootLayout() {
  const pathname = usePathname();
  // A password-recovery deep link lands here while the user is signed out —
  // don't let the sign-in overlay cover the "set new password" screen.
  const onResetPasswordScreen = pathname === '/reset-password';
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [showOnboarding, setShowOnboarding] = useState<boolean | null>(null);
  // Separate from showOnboarding — true when a returning user has no session and must sign in
  const [requiresSignIn, setRequiresSignIn] = useState(false);
  // The persisted screen cache is read before anything renders, so every tab's
  // first frame shows the last-known data instead of a spinner (lib/cache.ts).
  const [hydrated, setHydrated] = useState(false);
  const [initialSlug, setInitialSlug] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const s = data.session ?? null;
      // Hydrate only once the session is known: the persisted cache is tagged
      // with the account that fetched it, and another account's rows must not
      // paint even for one frame (lib/cache.ts).
      Promise.all([
        hydrateCache(s?.user.id ?? null),
        AsyncStorage.getItem(SELECTED_PROPERTY_KEY).then(setInitialSlug).catch(() => {}),
      ]).finally(() => setHydrated(true));
      setSession(s);
      AsyncStorage.getItem('@huntwiz_onboarded').then((val) => {
        const onboarded = val === 'true';
        setShowOnboarding(!onboarded);
        // Returning user who signed out — prompt sign-in but don't re-run onboarding
        if (onboarded && !s) setRequiresSignIn(true);
      });
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, s) => {
      setSession(s);
      if (s) {
        setRequiresSignIn(false);
      } else {
        const onboarded = (await AsyncStorage.getItem('@huntwiz_onboarded')) === 'true';
        if (onboarded) setRequiresSignIn(true);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  // Custom fonts are gone (system font throughout — see constants/Type.ts), so
  // launch no longer waits on font loading either.
  if (!hydrated || session === undefined || showOnboarding === null) {
    return <View style={{ flex: 1, backgroundColor: Colors.background }} />;
  }

  return (
    <ThemeProvider value={navTheme}>
      <PropertyProvider initialSlug={initialSlug}>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: Colors.background } }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="data/index"
            options={{ ...inlineTitleHeader, headerShown: true, title: 'Property insights' }}
          />
          <Stack.Screen
            name="chat"
            options={{ ...inlineTitleHeader, headerShown: true, presentation: 'modal', title: 'Ask Hunt Wizard' }}
          />
          <Stack.Screen
            name="upload"
            options={{ ...inlineTitleHeader, headerShown: true, presentation: 'modal', title: 'Add Photos' }}
          />
          <Stack.Screen name="reset-password" options={{ gestureEnabled: false }} />
        </Stack>
        {(showOnboarding || requiresSignIn) && !onResetPasswordScreen && (
          <OnboardingOverlay
            returningUser={requiresSignIn}
            onDone={async () => {
              await AsyncStorage.setItem('@huntwiz_onboarded', 'true');
              setShowOnboarding(false);
              setRequiresSignIn(false);
            }}
          />
        )}
      </PropertyProvider>
    </ThemeProvider>
  );
}
