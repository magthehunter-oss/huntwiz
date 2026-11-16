import * as AppleAuthentication from 'expo-apple-authentication';
import * as WebBrowser from 'expo-web-browser';
import * as AuthSession from 'expo-auth-session';
import { supabase } from './supabase';

WebBrowser.maybeCompleteAuthSession();

/** Parses the `#access_token=...&refresh_token=...` hash fragment Supabase appends to redirect URLs. */
function parseUrlHashParams(url: string): Record<string, string> {
  const hash = new URL(url).hash;
  if (!hash) return {};
  return hash
    .substring(1)
    .split('&')
    .reduce<Record<string, string>>((acc, pair) => {
      const [k, v] = pair.split('=');
      acc[k] = decodeURIComponent(v ?? '');
      return acc;
    }, {});
}

// Apple and Google sign-in are kept here but are NOT wired into any screen in
// this build. Each needs a registration against this app's own bundle ID and
// scheme (an Apple Services ID, a new Google OAuth client) that does not exist
// yet — that is Phase 2. Calling either today will fail at the provider.
export async function signInWithApple() {
  const credential = await AppleAuthentication.signInAsync({
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL,
    ],
  });
  const { data, error } = await supabase.auth.signInWithIdToken({
    provider: 'apple',
    token: credential.identityToken!,
  });
  if (error) throw error;
  return data;
}

export async function signInWithGoogle(): Promise<boolean> {
  const redirectUrl = AuthSession.makeRedirectUri({ scheme: 'huntwiz' });
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: redirectUrl, skipBrowserRedirect: true },
  });
  if (error) throw error;
  const result = await WebBrowser.openAuthSessionAsync(data.url!, redirectUrl);
  if (result.type !== 'success') return false;
  const params = parseUrlHashParams(result.url);
  if (params.access_token) {
    await supabase.auth.setSession({
      access_token: params.access_token,
      refresh_token: params.refresh_token ?? '',
    });
    return true;
  }
  return false;
}

export async function signInWithEmail(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signUpWithEmail(email: string, password: string) {
  // Same root cause as resetPassword: without emailRedirectTo, the email
  // confirmation link falls back to Supabase's Site URL (the raw project API
  // URL) and lands the user on a "requested path is invalid" error page.
  // Point it back into the app instead. `huntwiz://` must be added to this
  // project's Redirect URLs allow-list (Authentication -> URL Configuration)
  // or the confirmation link is rejected there instead.
  const redirectUrl = AuthSession.makeRedirectUri({ scheme: 'huntwiz' });
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: redirectUrl },
  });
  if (error) throw error;
  return data;
}

export async function resetPassword(email: string) {
  // Without redirectTo, Supabase falls back to the dashboard's default Site
  // URL, which isn't a fishwiz:// link the app can handle — the reset email
  // then leads to a raw "requested path is invalid" error page instead of
  // the app. This path must also be added to Supabase's Redirect URLs
  // allow-list (Authentication -> URL Configuration) or the link will be
  // rejected there instead.
  const redirectUrl = AuthSession.makeRedirectUri({ scheme: 'huntwiz', path: 'reset-password' });
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl });
  if (error) throw error;
}

/**
 * Establishes a session from a password-recovery deep link, regardless of
 * which auth flow Supabase is configured for:
 *   - Implicit flow (current default): tokens in the URL hash fragment
 *     (fishwiz://reset-password#access_token=...&refresh_token=...).
 *   - PKCE flow: a single-use ?code= query param exchanged for a session.
 * Handling both means a future change to the Supabase client's flowType
 * can't silently break password reset again.
 * Resolves true if the link produced a valid recovery session.
 */
export async function completePasswordRecovery(url: string): Promise<boolean> {
  const hashParams = parseUrlHashParams(url);
  if (hashParams.access_token) {
    const { error } = await supabase.auth.setSession({
      access_token: hashParams.access_token,
      refresh_token: hashParams.refresh_token ?? '',
    });
    return !error;
  }

  let code: string | null = null;
  try {
    code = new URL(url).searchParams.get('code');
  } catch {
    code = null;
  }
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    return !error;
  }

  return false;
}

export async function updatePassword(newPassword: string) {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

// Phase 2. The `delete_account` RPC and the `user_profiles` table this and the
// two profile helpers below reference do NOT exist in the Hunt Wizard Supabase
// project yet, so nothing in the app calls them. Account deletion is a hard
// requirement for public App Store distribution — it must exist before this app
// goes past internal TestFlight.
export async function deleteAccount() {
  const { error } = await supabase.rpc('delete_account');
  if (error) throw error;
  await supabase.auth.signOut();
}

export interface UserProfile {
  id: string;
  location_lat: number | null;
  location_lng: number | null;
  location_city: string | null;
  radius_miles: number;
}

export async function syncProfile(opts: {
  lat?: number;
  lng?: number;
  city?: string;
  radiusMiles?: number;
}) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  await supabase.from('user_profiles').upsert({
    id: user.id,
    ...(opts.lat !== undefined && { location_lat: opts.lat }),
    ...(opts.lng !== undefined && { location_lng: opts.lng }),
    ...(opts.city !== undefined && { location_city: opts.city }),
    ...(opts.radiusMiles !== undefined && { radius_miles: opts.radiusMiles }),
    updated_at: new Date().toISOString(),
  });
}

export async function loadProfile(): Promise<UserProfile | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('id', user.id)
    .single();
  return data ?? null;
}
