# MOBILE_PERMISSION_MATRIX.md — Nodus

| Capability | Android API ≤ 30 | Android 12 (API 31–32) | Android 13–15+ (API 33+) | iOS 15.1–26+ |
|---|---|---|---|---|
| Bluetooth Scan | `BLUETOOTH` + `ACCESS_FINE_LOCATION` | `BLUETOOTH_SCAN` (`neverForLocation`) + `ACCESS_FINE_LOCATION` | `BLUETOOTH_SCAN` (`neverForLocation`) | `NSBluetoothAlwaysUsageDescription` |
| Bluetooth Advertise | `BLUETOOTH_ADMIN` | `BLUETOOTH_ADVERTISE` | `BLUETOOTH_ADVERTISE` | `NSBluetoothPeripheralUsageDescription` |
| Bluetooth Connect | `BLUETOOTH` | `BLUETOOTH_CONNECT` | `BLUETOOTH_CONNECT` | Included in Bluetooth auth |
| Wi-Fi P2P / Direct | `ACCESS_WIFI_STATE` + `CHANGE_WIFI_STATE` + Location | Same + Location | `NEARBY_WIFI_DEVICES` (`neverForLocation`) | `NSLocalNetworkUsageDescription` + `NSBonjourServices` (`_nodus-nearby._tcp`) |
| Wi-Fi Aware | Hardware dependent | Hardware dependent | Hardware dependent | Restricted `com.apple.developer.wifi-aware` (iOS 26+ SDK) |
| Foreground Nearby Session | `FOREGROUND_SERVICE` | `FOREGROUND_SERVICE` | `FOREGROUND_SERVICE_CONNECTED_DEVICE` + `POST_NOTIFICATIONS` | **Not supported** (foreground active only) |
| QR Pairing Scanner | `CAMERA` | `CAMERA` | `CAMERA` | `NSCameraUsageDescription` |
| Push Notifications | Granted on install | Granted on install | `POST_NOTIFICATIONS` | `aps-environment` + runtime prompt |

> **Important:** On Android, Nodus never silently enables Bluetooth or Wi-Fi. When a radio is disabled, the UI explains why and opens system settings (`ACTION_BLUETOOTH_SETTINGS` / `ACTION_WIFI_SETTINGS`).
