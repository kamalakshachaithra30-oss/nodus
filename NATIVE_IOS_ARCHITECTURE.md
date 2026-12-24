# NATIVE_IOS_ARCHITECTURE.md — Nodus

> **Phase:** 5 — Native Mobile Application & Nearby Radio Communication  
> **Module:** `packages/native-nearby/ios/` (`NodusNearbyModule`)

## 1. Framework Selection (Zero Deprecated APIs)
- **Primary Transport:** **Apple `Network.framework`** (`NWListener`, `NWBrowser`, `NWConnection`) with `includePeerToPeer = true` over Bonjour `_nodus-nearby._tcp`.
- **Radio & Beacon Layer:** **Core Bluetooth** (`CBCentralManager`) strictly for Bluetooth authorization/power state reporting and low-bandwidth anonymous discovery tags (never large file transfers over GATT).
- **Wi-Fi Aware (Optional / Hardware-Gated):** Conditional `#if canImport(WiFiAware)` bridge in `NodusWiFiAwareBridge.swift` for iOS 26+ devices holding the restricted `com.apple.developer.wifi-aware` entitlement. Safely compiles to `unsupported` on older SDKs.
- **Identity Key Storage:** `NodusKeychain.swift` stores ECDSA P-256 keys in **Secure Enclave** when available on physical hardware (Keychain software fallback on Simulator) with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
- **Explicit Exclusion:** **Does NOT use deprecated `MultipeerConnectivity`.**

## 2. Google Nearby Connections iOS Evaluation
- Google provides a Swift `NearbyConnections` package, but feature parity, Wi-Fi hotspot prompts, and background behavior differ substantially from Android.
- Phase 5 establishes the canonical length-prefixed v1 wire protocol (`[4-byte big-endian length][UTF-8 JSON]`) so an optional Google Nearby Connections iOS adapter can be added after physical Android↔iPhone interoperability testing without changing app or DB layers.

## 3. Entitlements & `Info.plist` Keys
- `NSBluetoothAlwaysUsageDescription` & `NSBluetoothPeripheralUsageDescription`
- `NSLocalNetworkUsageDescription`
- `NSBonjourServices`: `["_nodus-nearby._tcp"]`
- `NSCameraUsageDescription` (QR pairing scanner)
- `aps-environment` (push notifications)
- Optional (distribution-restricted): `com.apple.developer.wifi-aware`

## 4. Honest iOS Background Limitations
- iOS **suspends apps in the background** — indefinite background Bluetooth/Wi-Fi peer discovery or silent background messaging is not possible or promised.
- When backgrounded, messages route through APNs/Expo push notifications (metadata-only, no decrypted body) and remain safely queued in SQLite until the user reopens Nodus or regains internet connectivity.
- Compiling and signing the iOS binary requires **macOS + Xcode 16+ + Apple Developer account** (unavailable on this Windows workstation).
