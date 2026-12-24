# FREE_DEPLOYMENT_GUIDE.md — Deploy Nodus for \$0/month

Run the full Nodus platform online for **\$0/month (no credit card required for core messaging, auth, offline PWA, 1:1 WebRTC STUN calling, groups, mesh bridge, and security centre)**.

---

## Step 1 — Push Code to GitHub (Safely)

Before pushing, verify your local `.env` files are **ignored** (they are already listed in `.gitignore`):

```powershell
git init
git status   # Confirm apps/api/.env and apps/web/.env.local do NOT appear!
git add .
git commit -m "Deploy Nodus v1.0 (Phases 0-10)"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/nodus.git
git push -u origin main
```

---

## Step 2 — Apply Remaining Supabase SQL Migrations (Free Tier)

In your **Supabase Dashboard → SQL Editor**, run these files in exact order (if `0001`–`0004` are already applied):

1. `db/migrations/0005_phase5_mobile_push.sql`
2. `db/migrations/0006_phase6_mesh.sql`
3. `db/migrations/0007_phase7_groups_communities.sql`
4. `db/migrations/0008_phase8_calls.sql`
5. `db/migrations/0009_phase9_ai.sql`
6. `db/migrations/0010_phase10_security.sql`

> **Tip:** Supabase Free pauses after 7 days of zero traffic (1-click resume in dashboard).

---

## Step 3 — Deploy Backend API + Socket.IO on Render (Free Tier)

1. Sign in at https://render.com with GitHub (**no credit card required** for Free web services).
2. Click **New → Blueprint** and select your `nodus` repo.
3. Render automatically reads [render.yaml](file:///c:/xampp/htdocs/chaat/render.yaml).
4. Fill in the prompted secret environment variables:
   - `DATABASE_URL` → Supabase **Session Pooler** URI (port `5432`, IPv4-compatible)
   - `SUPABASE_URL` → `https://YOUR_PROJECT.supabase.co`
   - `SUPABASE_JWT_SECRET` → from Supabase API settings
   - `WEB_ORIGIN` → put `http://localhost:3000` temporarily; update to your Vercel URL in Step 5
   - `GEMINI_API_KEY` → *(optional)* free key from https://aistudio.google.com/apikey
5. Wait for build to turn **Live**, then copy your backend URL:
   `https://nodus-api.onrender.com`
6. Verify health in browser:
   `https://nodus-api.onrender.com/api/v1/health/ready` → expect `"database":"ok"`.

> **Honest Render Free note:** Free instances sleep after 15 minutes of inactivity and take ~30–50 seconds to wake on the first request.

---

## Step 4 — Deploy Web Frontend (PWA) on Vercel (Free Hobby Tier)

1. Sign in at https://vercel.com with GitHub (**no credit card required**).
2. Click **Add New → Project** and import your `nodus` repo.
3. Set **Root Directory** to `apps/web` (Vercel reads [apps/web/vercel.json](file:///c:/xampp/htdocs/chaat/apps/web/vercel.json) automatically).
4. Add Environment Variables:
   - `NEXT_PUBLIC_API_URL` = `https://nodus-api.onrender.com`
   - `NEXT_PUBLIC_WS_URL` = `https://nodus-api.onrender.com`
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://YOUR_PROJECT.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = your Supabase **anon** public key (NEVER `service_role`!)
5. Click **Deploy** and copy your live URL (e.g., `https://nodus-web.vercel.app`).

---

## Step 5 — Link CORS & Supabase Redirect URLs

1. In **Render → `nodus-api` → Environment**, update:
   - `WEB_ORIGIN` = `https://nodus-web.vercel.app`
   *(Save → Render auto-restarts.)*
2. In **Supabase → Authentication → URL Configuration**, add:
   - **Site URL:** `https://nodus-web.vercel.app`
   - **Redirect URLs:** `https://nodus-web.vercel.app/**`

---

## Step 6 — Optional Free Add-Ons

- **Free Android APK (no Play Store \$25 fee):** Set `EXPO_PUBLIC_API_URL=https://nodus-api.onrender.com` in `apps/mobile/.env`, then build locally with your installed JDK 17 + Android SDK (`npx expo prebuild --platform android && npx expo run:android --variant release`) and share the `.apk` directly.
- **Free iPhone PWA:** Open `https://nodus-web.vercel.app` in Safari → **Share → Add to Home Screen**.
- **Free Local Unlimited AI:** Run **Ollama** locally instead of Gemini and point `OLLAMA_BASE_URL` to your local machine.
- **Free STUN / TURN:** `render.yaml` already configures free Google STUN (`stun.l.google.com:19302`). If users on strict cellular NATs need a free TURN relay, add a free Metered.ca account's credentials into `TURN_URLS` + `TURN_AUTH_SECRET`.

---

## Free-Tier Limitations (Honest Summary)
- **Render Free** sleeps when idle (~30–50s cold start).
- **Supabase Free** pauses after 7 days with zero requests (500 MB DB cap).
- **No `REDIS_URL` needed** for single-node mode (in-memory presence & rate limiting work cleanly).
- **Group SFU (LiveKit)** is optional and not provisioned by this free Blueprint; 1:1 WebRTC voice/video calls work over STUN/LAN.
