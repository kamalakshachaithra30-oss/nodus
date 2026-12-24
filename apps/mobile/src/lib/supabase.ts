import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { MOBILE_CONFIG, isSupabaseMobileConfigured } from "./config";

/** Stores Supabase session tokens inside hardware-backed Keychain / Keystore. */
const secureStorageAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

let client: SupabaseClient | null = null;

export function getSupabaseMobileClient(): SupabaseClient | null {
  if (!isSupabaseMobileConfigured()) return null;
  if (!client) {
    client = createClient(MOBILE_CONFIG.supabaseUrl, MOBILE_CONFIG.supabaseAnonKey, {
      auth: {
        storage: secureStorageAdapter,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    });
  }
  return client;
}
