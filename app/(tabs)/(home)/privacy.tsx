import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { Colors } from '../../../constants/Colors';
import { Type } from '../../../constants/Type';

function P({ children }: { children: React.ReactNode }) {
  return <Text style={styles.body}>{children}</Text>;
}

function H({ children }: { children: React.ReactNode }) {
  return <Text style={styles.heading} accessibilityRole="header">{children}</Text>;
}

export default function PrivacyScreen() {
  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <H>What this app stores</H>
      <P>
        Hunt Wizard holds an email address and password for your account, and the
        trail-camera photos and camera/stand records for the properties you have been
        granted access to. Nothing else about you is collected.
      </P>

      <H>Who can see your properties</H>
      <P>
        Property data is private per account. Access is enforced in the database itself:
        a signed-in user can read a property's cameras, stands and photos only if they
        hold a membership record for that property. Signing in does not grant access to
        anyone else's land or photos.
      </P>

      <H>Photo classification</H>
      <P>
        Trail-camera photos are processed by automated image models to identify species
        and, for deer, sex and count. Classifications are estimates and are frequently
        wrong on hard frames. They are stored alongside the photo so they can be
        corrected or re-run.
      </P>

      <H>Location</H>
      <P>
        This build does not request your device location. The coordinates it shows belong
        to the properties and cameras themselves, not to you.
      </P>

      <H>Third parties</H>
      <P>
        Account and data storage is provided by Supabase. Historical weather for each
        property comes from Open-Meteo. No advertising or analytics SDKs are included.
      </P>

      <H>Deleting your data</H>
      <P>
        In-app account deletion is not available in this internal build. To have an
        account and its data removed, contact the app owner directly.
      </P>

      <Text style={styles.footnote}>
        This is an internal test build and is not distributed publicly.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  content: { paddingHorizontal: 20, paddingBottom: 48 },
  heading: { ...Type.headline, marginTop: 22, marginBottom: 6 },
  body: { ...Type.body, color: Colors.secondaryLabel },
  footnote: { ...Type.footnote, color: Colors.tertiaryLabel, marginTop: 32 },
});
