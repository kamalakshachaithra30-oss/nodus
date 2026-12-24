# MOBILE_BUILD_GUIDE.md — Nodus

> **Note:** Native radio features (`@nodus/native-nearby`) require an **Expo Development Build** (`expo-dev-client`). **Expo Go does NOT include custom Kotlin/Swift modules.**

## 1. Prerequisites
- Node.js ≥ 22, pnpm ≥ 10
- **Android (Windows/macOS/Linux):**
  - JDK 17 (`JAVA_HOME`)
  - Android Studio + Android SDK (`ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk` on Windows)
  - API 35 platform & build-tools 35.0.0
- **iOS (macOS only):**
  - macOS with Xcode 16+, CocoaPods, Apple Developer account (or EAS Build cloud runner)

## 2. Environment Configuration
```bash
cp apps/mobile/.env.example apps/mobile/.env
# Set EXPO_PUBLIC_API_URL to your LAN IP (e.g. http://192.168.1.10:4000) when testing on physical phones.
```

## 3. Install & Build Packages
```powershell
pnpm install
pnpm build:packages
pnpm --filter @nodus/native-nearby build
```

## 4. Android Development APK
Set `ANDROID_HOME` (PowerShell):
```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:Path += ";$env:ANDROID_HOME\platform-tools"
```
Then generate native projects and build:
```powershell
cd apps/mobile
npx expo prebuild --platform android
npx expo run:android --device
```
Or build an internal APK via EAS Build (works on Windows for both Android and iOS!):
```powershell
npx eas-cli build --profile development --platform android
```

## 5. iOS Build (macOS or EAS Cloud)
```bash
cd apps/mobile
npx expo prebuild --platform ios
npx expo run:ios --device
# OR from Windows via EAS cloud:
npx eas-cli build --profile development --platform ios
```

## 6. Release Signing Security
- Never commit `.jks`, `.keystore`, `.p12`, `.mobileprovision`, or Google/APNs service keys.
- Use EAS Credentials or encrypted CI secrets for production App Bundles (`.aab`) and TestFlight IPAs.
