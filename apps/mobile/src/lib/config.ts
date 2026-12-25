export const MOBILE_CONFIG = {
  appVersion: "1.3.5",
  apiUrl: (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/+$/, ""),
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "",
};

export function isSupabaseMobileConfigured(): boolean {
  return Boolean(MOBILE_CONFIG.supabaseUrl && MOBILE_CONFIG.supabaseAnonKey);
}
