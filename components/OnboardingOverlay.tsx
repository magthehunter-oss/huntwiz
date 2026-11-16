import React, { useState } from 'react';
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
  Alert,
} from 'react-native';
import { Image, ImageBackground } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { Colors } from '../constants/Colors';
import { signInWithEmail, signUpWithEmail, resetPassword } from '../lib/auth';

// Steps: 0=welcome, 1=email form.
//
// Apple and Google sign-in are deliberately absent, not broken: the code for
// both is still in lib/auth.ts, but each needs its own provider registration
// against this app's new bundle ID before it can work. Showing a button that
// always fails would be worse than showing none.
type Step = 0 | 1;

interface Props {
  onDone: () => void;
  returningUser?: boolean;
}

export function OnboardingOverlay({ onDone, returningUser }: Props) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>(returningUser ? 1 : 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUp, setIsSignUp] = useState(false);

  async function handleForgotPassword() {
    if (!email.trim()) {
      setError('Enter your email address above first.');
      return;
    }
    try {
      await resetPassword(email.trim());
      Alert.alert('Password Reset', 'Check your email for a password reset link.');
    } catch {
      setError('Could not send reset email. Check the address and try again.');
    }
  }

  async function handleEmail() {
    if (!email.trim() || !password.trim()) {
      setError('Please enter your email and password.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (isSignUp) {
        await signUpWithEmail(email.trim(), password);
        setError(null);
        Alert.alert(
          'Check Your Email',
          'We sent a confirmation link to ' + email.trim() + '. Tap the link, then come back and sign in.',
          [{ text: 'OK' }]
        );
        setIsSignUp(false);
      } else {
        await signInWithEmail(email.trim(), password);
        onDone();
      }
    } catch (e: any) {
      const msg = e?.message ?? '';
      if (msg.includes('Invalid login') || msg.includes('invalid_grant')) {
        setError('Incorrect email or password.');
      } else if (msg.includes('already registered')) {
        setError('An account with this email already exists. Sign in instead.');
      } else if (msg.includes('Password should')) {
        setError('Password must be at least 6 characters.');
      } else if (msg.includes('Email not confirmed')) {
        setError('Please confirm your email first. Check your inbox for the link we sent.');
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.overlay, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {step === 0 && (
        <ImageBackground
          source={require('../assets/hero.jpg')}
          style={StyleSheet.absoluteFill}
        >
          <LinearGradient
            colors={['rgba(16,46,44,0.20)', 'rgba(16,46,44,0.72)', Colors.bgPrimary]}
            locations={[0, 0.55, 1]}
            style={StyleSheet.absoluteFill}
          />
        </ImageBackground>
      )}
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Step 0 — Welcome */}
        {step === 0 && (
          <View style={styles.screen}>
            <Image
              source={require('../assets/logo-lockup.png')}
              style={styles.lockup}
              resizeMode="contain"
            />
            <Text style={styles.subtitle}>Track wildlife. Predict movement. Stop guessing.</Text>

            <View style={styles.divider} />

            <View style={styles.features}>
              <FeatureRow icon="🎯" text="AI reads every trail-cam photo — species, buck or doe, count" />
              <FeatureRow icon="🗺" text="Property map with activity heat on every camera and stand" />
              <FeatureRow icon="🌤" text="Live wind, pressure and moon phase for your exact property" />
            </View>

            <TouchableOpacity style={styles.primaryBtn} onPress={() => setStep(1)} activeOpacity={0.85} accessibilityRole="button">
              <Text style={styles.primaryBtnText}>Get Started →</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Step 1 — Email form */}
        {step === 1 && (
          <View style={styles.screen}>
            <Text style={styles.heroIcon}>✉️</Text>
            <Text style={styles.title}>{isSignUp ? 'Sign Up' : 'Sign In'}</Text>
            <Text style={styles.body}>
              Your properties and photos are private to your account.
            </Text>

            <View style={styles.divider} />

            <TextInput
              style={styles.input}
              placeholder="Email"
              accessibilityLabel="Email address"
              keyboardAppearance="dark"
              placeholderTextColor={Colors.creamDim}
              value={email}
              onChangeText={(t) => { setEmail(t); setError(null); }}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
            />
            <TextInput
              style={styles.input}
              placeholder="Password"
              accessibilityLabel={isSignUp ? 'Create a password' : 'Password'}
              keyboardAppearance="dark"
              placeholderTextColor={Colors.creamDim}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete={isSignUp ? 'new-password' : 'current-password'}
            />

            {error && <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="polite">{error}</Text>}

            <TouchableOpacity
              style={[styles.primaryBtn, { marginTop: 8 }, loading && styles.btnDisabled]}
              onPress={handleEmail}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={isSignUp ? 'Create account' : 'Sign in'}
              accessibilityState={{ disabled: loading, busy: loading }}
              activeOpacity={0.85}
            >
              {loading ? (
                <ActivityIndicator size="small" color={Colors.bgPrimary} />
              ) : (
                <Text style={styles.primaryBtnText}>{isSignUp ? 'Create Account' : 'Sign In'}</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.toggleBtn}
              accessibilityRole="button"
              onPress={() => { setIsSignUp(!isSignUp); setError(null); }}
            >
              <Text style={styles.toggleBtnText}>
                {isSignUp ? 'Already have an account? Sign in' : "Don't have an account? Sign up"}
              </Text>
            </TouchableOpacity>

            {!isSignUp && (
              <TouchableOpacity style={styles.toggleBtn} onPress={handleForgotPassword} accessibilityRole="button">
                <Text style={[styles.toggleBtnText, { opacity: 0.7 }]}>Forgot password?</Text>
              </TouchableOpacity>
            )}

            {!returningUser && (
              <TouchableOpacity style={styles.backBtn} onPress={() => { setStep(0); setError(null); }} accessibilityRole="button" accessibilityLabel="Back to welcome">
                <Ionicons name="arrow-back" size={16} color={Colors.creamMuted} />
                <Text style={styles.backBtnText}>Back</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function FeatureRow({ icon, text }: { icon: string; text: string }) {
  return (
    <View style={styles.featureRow}>
      <Text style={styles.featureIcon}>{icon}</Text>
      <Text style={styles.featureText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: Colors.bgPrimary,
    zIndex: 100,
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
  lockup: {
    width: 240,
    height: 274,
    marginBottom: 4,
  },
  title: {
    fontWeight: '800',
    fontSize: 40,
    color: Colors.cream,
    lineHeight: 50,
    textAlign: 'center',
    marginBottom: 10,
  },
  subtitle: {
    fontSize: 16,
    color: Colors.creamMuted,
    textAlign: 'center',
  },
  body: {
    fontSize: 15,
    color: Colors.creamMuted,
    textAlign: 'center',
    lineHeight: 24,
  },
  divider: {
    width: 60,
    height: 3,
    backgroundColor: Colors.gold + '4d',
    borderRadius: 2,
    marginVertical: 28,
  },
  features: {
    width: '100%',
    gap: 16,
    marginBottom: 40,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
  },
  featureIcon: {
    fontSize: 20,
    width: 28,
    textAlign: 'center',
  },
  featureText: {
    fontSize: 15,
    color: Colors.cream,
    flex: 1,
    lineHeight: 22,
    opacity: 0.85,
  },
  primaryBtn: {
    backgroundColor: Colors.gold,
    borderRadius: 10,
    paddingVertical: 16,
    width: '100%',
    alignItems: 'center',
    marginBottom: 12,
  },
  primaryBtnText: {
    fontWeight: '600',
    fontSize: 14,
    color: Colors.bgPrimary,
  },
  input: {
    width: '100%',
    minHeight: 50,
    paddingVertical: 12,
    backgroundColor: Colors.bgSecondary,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: Colors.cream + '22',
    paddingHorizontal: 16,
    fontSize: 15,
    color: Colors.cream,
    marginBottom: 12,
  },
  toggleBtn: {
    minHeight: 44,
    paddingVertical: 12,
  },
  toggleBtnText: {
    fontSize: 13,
    color: Colors.gold,
    textDecorationLine: 'underline',
  },
  backBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
    marginTop: 4,
  },
  backBtnText: {
    fontSize: 13,
    color: Colors.creamMuted,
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
