# Nodus App Release Manager & Android Cloud APK Update Distribution

This document describes the production APK release workflow using:
- **Developer Dashboard:** Vercel (`apps/web/src/app/(app)/admin/releases/page.tsx`)
- **Authorization & Validation API:** Render (`apps/api/src/modules/releases/`)
- **Metadata & Channel Pointers:** Supabase PostgreSQL (`db/migrations/0011_app_releases.sql`)
- **Binary Storage:** Private Supabase Storage bucket `nodus-app-releases`
- **In-App Updater:** Nodus Android app (`apps/mobile/src/lib/app-updater.ts`, `AppUpdateBanner.tsx`, Settings tab)

---

## 1. Database Migration

Run [0011_app_releases.sql](file:///c:/xampp/htdocs/chaat/db/migrations/0011_app_releases.sql) in the Supabase SQL Editor (or your migration runner):

- Creates `public.app_releases` (version uniqueness per `(platform, channel, version_code)`).
- Creates `public.app_release_channels` (atomic `active_release_id` & `previous_release_id` pointer per channel, seeded with `internal`, `beta`, `production`).
- Creates `public.app_release_downloads` (download & install diagnostic telemetry).
- Enables RLS with zero direct client write policies; all mutations go through Render with `SUPABASE_SERVICE_ROLE_KEY`.

---

## 2. Supabase Storage Configuration

The Render API automatically initializes the private bucket on the first upload authorization call if it does not exist, or you can create it manually in **Supabase Dashboard → Storage**:

- **Bucket name:** `nodus-app-releases`
- **Public:** `OFF` (private bucket)
- **File size limit:** `262144000` bytes (250 MB) — note: check your Supabase plan's max file size limit (Free tier defaults to **50 MB** per object; upgrade plan or adjust APK size/ABI splits if APKs exceed 50 MB!).
- **Allowed MIME types:** `application/vnd.android.package-archive`, `application/octet-stream`
- **Object layout:** `android/releases/{versionName}/{apkFilename}` (e.g. `android/releases/0.6.0/Nodus-0.6.0.apk`)
- **Overwrite protection:** Signed upload URLs use `upsert: false` so published releases cannot be overwritten.

> **Important Supabase Free-Tier note:** Supabase Storage Free tier limits individual file uploads to **50 MB**. The fat universal APK (`arm64-v8a` + `armeabi-v7a`) is currently ~74 MB. To stay under 50 MB on Free tier, build an **arm64-v8a-only split APK** (`-PreactNativeArchitectures=arm64-v8a`, typically ~38–42 MB), or upgrade Supabase Storage file limit.

---

## 3. Environment Variables (Render API Only)

**NEVER** put `SUPABASE_SERVICE_ROLE_KEY` in `apps/web/.env.local` or `apps/mobile/.env`.

| Variable | Required | Description |
| --- | --- | --- |
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Backend-only key for private bucket signed upload/download URLs |
| `STORAGE_APP_RELEASES_BUCKET` | No (default `nodus-app-releases`) | Private bucket name |
| `RELEASE_ADMIN_EMAILS` | Recommended | Comma-separated developer emails authorized for `/admin/releases` (also allowed if `public.profiles.role = 'admin'`) |
| `ANDROID_PACKAGE_ID` | No (default `app.nodus.mobile`) | Required APK `package` name |
| `ANDROID_EXPECTED_CERT_SHA256` | Recommended | Uppercase colon-separated SHA-256 fingerprint of your permanent release signing keystore |
| `ANDROID_MAX_APK_SIZE_BYTES` | No (default `262144000`) | Hard binary size limit enforced on upload & validation |

Grant developer access via SQL (optional alternative to `RELEASE_ADMIN_EMAILS`):
```sql
UPDATE public.profiles SET role = 'admin' WHERE username = 'your_username';
```

---

## 4. Permanent Release Signing Keystore

Do **not** publish production APKs signed with `debug.keystore`. Generate a private keystore outside Git:

```powershell
keytool -genkeypair -v -storetype PKCS12 -keystore nodus-release.keystore -alias nodus -keyalg RSA -keysize 2048 -validity 10000
keytool -list -v -keystore nodus-release.keystore -alias nodus
```

Record the `SHA256` fingerprint in Render's `ANDROID_EXPECTED_CERT_SHA256` env var. Future uploads signed with any other certificate will be blocked automatically.

---

## 5. Building & Publishing a Release

1. Increment `expo.version` (`versionName`) and `expo.android.versionCode` in `apps/mobile/app.json` and `apps/mobile/android/app/build.gradle`.
2. Build the signed APK:
   ```powershell
   Remove-Item Env:_JAVA_OPTIONS -ErrorAction SilentlyContinue
   $env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-17.0.11.9-hotspot"
   $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
   cd apps/mobile/android
   .\gradlew.bat assembleRelease --no-daemon "-PreactNativeArchitectures=arm64-v8a"
   ```
3. (Optional CI check) Verify full cryptographic v2/v3 signatures with Android SDK `apksigner`:
   ```powershell
   & "$env:ANDROID_HOME\build-tools\35.0.0\apksigner.bat" verify --print-certs app\build\outputs\apk\release\app-release.apk
   ```
4. Open `https://nodus-sandy.vercel.app/admin/releases` as an authorized developer.
5. Select the `.apk`, enter `versionName`, `versionCode`, title, notes, channel, mandatory flag, and click **Upload & Validate APK**.
   - Browser uploads directly to private Supabase Storage via short-lived Render-authorized signed URL (zero APK buffering in Render RAM).
   - Render streams the APK to a temp file, computes SHA-256, parses ZIP central directory, required entries, binary `AndroidManifest.xml`, and X.509 signing certificate fingerprint.
6. Confirm the initial signing certificate checkbox (first release only) and click **Publish Release**.

---

## 6. Rollback Policy

Rolling back updates `public.app_release_channels.active_release_id` to a previously validated/published release **without deleting historical APKs**.

> **Android non-downgrade rule:** Android rejects installing a lower `versionCode` over a higher installed `versionCode`. If users already installed `versionCode 7`, rolling back the server pointer stops *new* users on `<= 6` from upgrading to `7`, and to revert devices already on `7` you must publish a **new forward build** (`versionCode 8`) containing the restored code.

---

## 7. API Reference

### Developer Admin Endpoints (`Authorization: Bearer <JWT>` + Admin Role / `RELEASE_ADMIN_EMAILS`)
- `GET    /api/v1/admin/app-releases`
- `GET    /api/v1/admin/app-releases/:id`
- `POST   /api/v1/admin/app-releases/upload-url`
- `POST   /api/v1/admin/app-releases/complete-upload`
- `POST   /api/v1/admin/app-releases/:id/validate`
- `POST   /api/v1/admin/app-releases/publish`
- `PATCH  /api/v1/admin/app-releases/:id`
- `POST   /api/v1/admin/app-releases/:id/draft`
- `POST   /api/v1/admin/app-releases/:id/disable`
- `POST   /api/v1/admin/app-releases/:id/rollback`
- `GET    /api/v1/admin/app-releases/:id/download-url`
- `DELETE /api/v1/admin/app-releases/:id` (draft/uploading/failed only)

### Android Client Update Endpoints (Rate-Limited)
- `GET    /api/v1/app-updates/android?currentVersionCode=5&channel=production`
- `POST   /api/v1/app-updates/android/:id/download-url`
- `POST   /api/v1/app-updates/android/:id/install-result`

---

## 8. Remaining Limitations
- Full cryptographic APK Signature Scheme v2/v3 chunk-by-chunk digest verification requires `apksigner` (JDK is not installed inside Render's Node Docker container); Render validates ZIP structure, required entries, binary `AndroidManifest.xml`, SHA-256 checksum, and X.509 certificate fingerprint.
- **Physical two-version Android install test** (old APK → download → SHA-256 verify → Android installer → data preservation) must be run on a real Android phone with `REQUEST_INSTALL_PACKAGES` enabled after running migration `0011_app_releases.sql` and configuring `SUPABASE_SERVICE_ROLE_KEY` on Render.
- **Rebuild the Android APK** after pulling `expo-intent-launcher` and `REQUEST_INSTALL_PACKAGES` so native modules are compiled into the binary (`npx expo prebuild --platform android --no-install` + Gradle `assembleRelease`).
