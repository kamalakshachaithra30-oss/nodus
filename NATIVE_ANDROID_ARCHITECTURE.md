# NATIVE_ANDROID_ARCHITECTURE.md — Nodus

> **Phase:** 5 — Native Mobile Application & Nearby Radio Communication  
> **Module:** `packages/native-nearby/android/` (`com.nodus.nearby.NodusNearbyModule`)

## 1. Stack & SDK Choice
- **Bridge:** Expo Modules API (`expo-modules-core`), React Native New Architecture (`newArchEnabled: true`).
- **Nearby SDK:** Google Play Services Nearby Connections (`com.google.android.gms:play-services-nearby:19.3.0`).
- **Topologies Supported:** `P2P_CLUSTER` (default, mesh-ready), `P2P_STAR`, `P2P_POINT_TO_POINT` (high-bandwidth file transfers).
- **Language / JDK:** Kotlin targeting JVM 17 (`compileSdk 35`, `minSdk 24`).

## 2. Key Components
| File | Responsibility |
|---|---|
| `NodusNearbyModule.kt` | Advertising, discovery, connection lifecycle, byte/file payloads, cancellation, radio checks, settings intents, normalized error emission |
| `NodusNearbyForegroundService.kt` | User-initiated `connectedDevice` foreground service (Android 14+) with persistent notification and explicit Stop action |
| `NodusKeystore.kt` | ECDSA P-256 identity key stored in Android Keystore (StrongBox when supported, TEE fallback) — private keys never leave Keystore |
| `AndroidManifest.xml` | Version-scoped runtime permissions (`BLUETOOTH_SCAN`, `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT`, `NEARBY_WIFI_DEVICES`, `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`) |

## 3. Radio Control & Late-2026 Android API Compliance
- Does **NOT** assume Nearby Connections can silently enable Bluetooth or Wi-Fi.
- `buildRadioStatus()` explicitly checks Google Play Services availability, `BluetoothAdapter.isEnabled`, `WifiManager.isWifiEnabled`, `LocationManager` (API ≤ 32), and runtime permissions.
- When blocked, emits normalized codes (`BLUETOOTH_DISABLED`, `WIFI_DISABLED`, `LOCATION_DISABLED`, `PERMISSION_DENIED`, `PLAY_SERVICES_UNAVAILABLE`) and exposes `openRadioSettings(target)` so the user enables radios directly in system settings.

## 4. Background & Battery Rules
- Discovery uses `DiscoveryOptions.Builder().setLowPower(batterySaver)`.
- Active background sessions require the user to start `NodusNearbyForegroundService` (`connectedDevice` type) with an always-visible notification and Stop button.
- No unrestricted permanent scanning. On process stop or task kill, Nearby stops cleanly and pending messages stay in SQLite (`nodus_mobile_v1.db`).

## 5. Honest Limitations
- Devices without Google Play Services (e.g., AOSP de-Googled / Huawei HMS) receive `PLAY_SERVICES_UNAVAILABLE`.
- Hardware radio behavior must be verified on **physical Android phones** (emulators cannot test BLE/Wi-Fi Direct radios).
