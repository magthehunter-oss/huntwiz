import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { Colors } from '../constants/Colors';
import { completePasswordRecovery, updatePassword } from '../lib/auth';

type Status = 'verifying' | 'ready' | 'invalid' | 'success';

export default function ResetPasswordScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const url = Linking.useURL();
  const [status, setStatus] = useState<Status>('verifying');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!url) return;
    completePasswordRecovery(url).then((ok) => setStatus(ok ? 'ready' : 'invalid'));
  }, [url]);

  async function handleSubmit() {
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updatePassword(password);
      setStatus('success');
    } catch {
      setError('Could not update your password. The reset link may have expired — request a new one.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.overlay, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {status === 'verifying' && (
          <View style={styles.screen}>
            <ActivityIndicator size="large" color={Colors.gold} />
            <Text style={styles.body}>Verifying your reset link…</Text>
          </View>
        )}

        {status === 'invalid' && (
          <View style={styles.screen}>
            <Text style={styles.heroIcon}>⚠️</Text>
            <Text style={styles.title}>Link Expired</Text>
            <Text style={styles.body}>
              This password reset link is invalid or has expired. Go back to the app and request a new one from the sign-in screen.
            </Text>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => router.replace('/')} activeOpacity={0.85}>
              <Text style={styles.primaryBtnText}>Back to Hunt Wizard</Text>
            </TouchableOpacity>
          </View>
        )}

        {status === 'ready' && (
          <View style={styles.screen}>
            <Text style={styles.heroIcon}>🔒</Text>
            <Text style={styles.title}>Set New Password</Text>
            <Text style={styles.body}>Choose a new password for your account.</Text>

            <View style={styles.divider} />

            <TextInput
              style={styles.input}
              placeholder="New password"
              placeholderTextColor={Colors.creamDim}
              value={password}
              onChangeText={(t) => { setPassword(t); setError(null); }}
              secureTextEntry
              autoComplete="new-password"
            />
            <TextInput
              style={styles.input}
              placeholder="Confirm password"
              placeholderTextColor={Colors.creamDim}
              value={confirm}
              onChangeText={(t) => { setConfirm(t); setError(null); }}
              secureTextEntry
              autoComplete="new-password"
            />

            {error && <Text style={styles.errorText}>{error}</Text>}

            <TouchableOpacity
              style={[styles.primaryBtn, { marginTop: 8 }, saving && styles.btnDisabled]}
              onPress={handleSubmit}
              disabled={saving}
              activeOpacity={0.85}
            >
              {saving ? (
                <ActivityIndicator size="small" color={Colors.bgPrimary} />
              ) : (
                <Text style={styles.primaryBtnText}>Update Password</Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {status === 'success' && (
          <View style={styles.screen}>
            <Text style={styles.heroIcon}>✅</Text>
            <Text style={styles.title}>Password Updated</Text>
            <Text style={styles.body}>You're signed in with your new password.</Text>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => router.replace('/')} activeOpacity={0.85}>
              <Text style={styles.primaryBtnText}>Continue to Hunt Wizard</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: Colors.bgPrimary,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
    paddingVertical: 24,
  },
  screen: {
    width: '100%',
    alignItems: 'center',
  },
  heroIcon: {
    fontSize: 56,
    marginBottom: 16,
  },
  title: {
    fontWeight: '800',
    fontSize: 36,
    color: Colors.cream,
    letterSpacing: -1,
    lineHeight: 40,
    textAlign: 'center',
    marginBottom: 10,
  },
  body: {
    fontSize: 15,
    color: Colors.creamMuted,
    textAlign: 'center',
    lineHeight: 22,
    marginTop: 12,
  },
  divider: {
    width: 60,
    height: 3,
    backgroundColor: Colors.gold + '4d',
    borderRadius: 2,
    marginVertical: 28,
  },
  input: {
    width: '100%',
    height: 50,
    backgroundColor: Colors.bgSecondary,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: Colors.cream + '22',
    paddingHorizontal: 16,
    fontSize: 15,
    color: Colors.cream,
    marginBottom: 12,
  },
  primaryBtn: {
    backgroundColor: Colors.gold,
    borderRadius: 10,
    paddingVertical: 16,
    width: '100%',
    alignItems: 'center',
    marginTop: 20,
  },
  primaryBtnText: {
    fontWeight: '600',
    fontSize: 14,
    color: Colors.bgPrimary,
  },
  btnDisabled: {
    opacity: 0.5,
  },
  errorText: {
    fontSize: 13,
    color: Colors.accent,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 4,
  },
});
