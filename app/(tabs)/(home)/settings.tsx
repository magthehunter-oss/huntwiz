import React, { useEffect, useState } from 'react';
import Constants from 'expo-constants';
import { Alert, Linking, ScrollView, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import type { Session } from '@supabase/supabase-js';
import { Colors } from '../../../constants/Colors';
import { ListGroup, ListRow } from '../../../components/ui';
import { supabase } from '../../../lib/supabase';
import { signOut } from '../../../lib/auth';
import { useProperty } from '../../../lib/propertyStore';
import { ChatQuota, describeQuota, fetchChatQuota } from '../../../lib/chat';

// Settings, in the shape of Settings.app: inset grouped sections, 44pt rows,
// checkmarks for the current choice, a destructive-red Sign Out at the end.

export default function SettingsScreen() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  // Chat spend, surfaced because the owner watches API cost and a per-question
  // bill with no natural bound should not be discoverable only from a card
  // statement. Null while loading or on a failed read -- the section is then
  // omitted rather than showing a zero that would understate real spend.
  const [quota, setQuota] = useState<ChatQuota | null>(null);
  const { properties, selected, select } = useProperty();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    fetchChatQuota().then(setQuota).catch(() => setQuota(null));
  }, [session]);

  function handleSignOut() {
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: () => signOut() },
    ]);
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      {session && (
        <ListGroup header="Account">
          <ListRow
            title={session.user.email ?? session.user.id.slice(0, 8)}
            subtitle="Signed in"
            icon="person.fill"
            iconFallback="person"
            iconColor={Colors.tint}
            last
          />
        </ListGroup>
      )}

      {properties.length > 0 && (
        <ListGroup header="Property" footer="The property every tab shows. You can also switch from the menu at the top of Movement, Photos and Data.">
          {properties.map((p, i) => (
            <ListRow
              key={p.slug}
              title={p.display_name}
              checked={selected?.slug === p.slug}
              onPress={() => select(p.slug)}
              last={i === properties.length - 1}
            />
          ))}
        </ListGroup>
      )}

      <ListGroup header="Your data">
        <ListRow
          title="Cameras & Stands"
          icon="video.fill"
          iconFallback="videocam"
          iconColor={Colors.tint}
          onPress={() => router.push('/cameras')}
        />
        <ListRow
          title="Add Photos"
          icon="plus"
          iconFallback="add"
          iconColor={Colors.positive}
          onPress={() => router.push('/upload')}
          last
        />
      </ListGroup>

      {quota && (
        <ListGroup header="Ask Hunt Wizard">
          <ListRow title="Questions" value={describeQuota(quota)} />
          <ListRow title="Your spend this month" value={`$${Number(quota.user_month_usd ?? 0).toFixed(2)}`} last />
        </ListGroup>
      )}

      <ListGroup
        header="About"
        footer="Photos are classified by an automated pipeline and can be wrong — treat species, sex and counts as a first pass, not a final call."
      >
        <ListRow title="Version" value={`${Constants.expoConfig?.version ?? '—'} (${Constants.expoConfig?.ios?.buildNumber ?? '—'})`} />
        <ListRow title="Trail cameras" value="Cuddeback · Moultrie" />
        <ListRow title="Weather" value="Open-Meteo" onPress={() => Linking.openURL('https://open-meteo.com')} />
        <ListRow title="Privacy Policy" onPress={() => router.push('/privacy')} last />
      </ListGroup>

      {session && (
        <ListGroup>
          <ListRow title="Sign Out" destructive onPress={handleSignOut} chevron={false} last />
        </ListGroup>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 40 },
});
