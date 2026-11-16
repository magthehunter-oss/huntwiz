import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';

const url = (Constants.expoConfig?.extra?.supabaseUrl as string) ?? '';
const key = (Constants.expoConfig?.extra?.supabaseAnonKey as string) ?? '';

export const supabase = createClient(url, key, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
