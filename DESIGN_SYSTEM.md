# DESIGN_SYSTEM.md — Nodus "Frosted Lens"

> **Document Version:** 1.0.0 (Phase 0 Baseline)  
> **Design Language:** Frosted Lens — Advanced Glassmorphism  
> **Status:** Complete — Tokens ready for Phase 1 implementation

---

## 1. Brand Identity

### Name & Positioning
- **Brand Name:** **Nodus** (derived from Latin *nodus* — knot, node, point of convergence).
- **Wordmark:** `nodus` set in lowercase geometric **Plus Jakarta Sans** ExtraBold with subtle tight tracking (`-0.03em`).
- **Tagline:** *One Account. One Inbox. One Conversation. Every Connection.*

### Emblem / App Icon Concept
A minimalist geometric mark representing four connection paths converging into one unified node:
- Two interlocking translucent rounded arcs/rings forming an abstract `N`-infinity loop inside a squircle container (`rx=22%`).
- Ambient gradient stroke flowing from Electric Cobalt (`#3B82F6`) through Aurora Violet (`#8B5CF6`) to Glacial Cyan (`#06B6D4`).
- A crisp luminous center core dot symbolizing the **single unified conversation**.
- Works cleanly at `16px` favicon, `40px` nav logo, `192px`/`512px` PWA icon, and monochrome SVG mask.
- **Explicit differentiation:** Zero speech-bubble-with-phone-handset iconography; zero WhatsApp teal/green primary identity.

---

## 2. Visual Principles (Controlled Glassmorphism)

1. **Legibility First:** Translucent panels always maintain >= `4.5:1` foreground contrast for body text and >= `3:1` for large text/icons. Glass never turns into unreadable milky soup.
2. **Depth Hierarchy (3 Planes):**
   - **Plane 0 (Ambient Canvas):** Deep midnight navy (dark) or cool alabaster mist (light) with subtle radial ambient light orbs — slow, GPU-composited (`transform`), paused under `prefers-reduced-motion`.
   - **Plane 1 (Structural Glass):** Sidebar, navigation rail, conversation list — translucent fill + `backdrop-filter: blur(16px) saturate(140%)` + `1px` specular hairline border.
   - **Plane 2 (Elevated Glass):** Active modals, dropdowns, composer floating dock, inspector drawers, context menus — higher opacity + `backdrop-filter: blur(24px)` + layered soft shadow.
3. **Disciplined Restraint:** Blur only persistent chrome and overlays — never apply `backdrop-filter` to every individual message bubble in a 1,000-row scrolling list (preserves 60fps on mobile Safari and low-end Android).
4. **Honest Signals:** Color conveys real system state (transport mode, delivery status, presence, error) — never decorative noise.

---

## 3. Color System & Design Tokens

### 3.1 Dark Mode (Default — "Midnight Lens")
| Token | Value | Usage |
|---|---|---|
| `--bg-canvas` | `#050814` | Root viewport canvas |
| `--bg-canvas-elevated` | `#0B1126` | Secondary background depth |
| `--glass-surface` | `rgba(17, 25, 48, 0.62)` | Sidebar, cards, panels |
| `--glass-surface-strong` | `rgba(17, 25, 48, 0.84)` | Modals, sheets, sticky headers, menus |
| `--glass-surface-hover` | `rgba(30, 44, 80, 0.68)` | Hover state for interactive glass rows |
| `--glass-border` | `rgba(148, 179, 255, 0.14)` | Standard `1px` specular border |
| `--glass-border-strong` | `rgba(148, 179, 255, 0.28)` | Focus, active selection, elevated cards |
| `--glass-highlight` | `rgba(255, 255, 255, 0.06)` | Top inner edge sheen (`inset 0 1px 0`) |
| `--text-primary` | `#F1F5FF` | Headings, message body, primary labels |
| `--text-secondary` | `#9EADD1` | Timestamps, previews, secondary metadata |
| `--text-muted` | `#66769E` | Placeholders, disabled labels |
| `--bubble-incoming` | `rgba(24, 34, 62, 0.88)` | Incoming message surface (non-blurred for perf) |
| `--bubble-outgoing` | `linear-gradient(135deg, var(--accent-600), var(--accent-700))` | Outgoing message surface |

### 3.2 Light Mode ("Alabaster Lens")
| Token | Value | Usage |
|---|---|---|
| `--bg-canvas` | `#F2F5FC` | Root viewport canvas |
| `--bg-canvas-elevated` | `#E7EDF9` | Secondary depth |
| `--glass-surface` | `rgba(255, 255, 255, 0.68)` | Sidebar, cards, panels |
| `--glass-surface-strong` | `rgba(255, 255, 255, 0.88)` | Modals, sheets, sticky headers |
| `--glass-surface-hover` | `rgba(235, 241, 255, 0.82)` | Interactive row hover |
| `--glass-border` | `rgba(30, 58, 138, 0.11)` | Subtle cool hairline border |
| `--glass-border-strong` | `rgba(30, 58, 138, 0.24)` | Active/focus borders |
| `--glass-highlight` | `rgba(255, 255, 255, 0.85)` | Top specular rim |
| `--text-primary` | `#0F172A` | Headings, body |
| `--text-secondary` | `#475569` | Secondary labels |
| `--text-muted` | `#64748B` | Placeholders, hints |
| `--bubble-incoming` | `rgba(255, 255, 255, 0.94)` | Incoming message surface |
| `--bubble-outgoing` | `linear-gradient(135deg, var(--accent-600), var(--accent-700))` | Outgoing message surface |

### 3.3 User-Selectable Accent Palettes
Stored in `user_settings.accent_color` and applied via `data-accent="<name>"` on `<html>`:

| Key | Label | Primary (`--accent-500`) | Strong (`--accent-600`) | Secondary Companion |
|---|---|---|---|---|
| `cobalt` (default) | Electric Cobalt | `#3B82F6` | `#2563EB` | `#06B6D4` (Cyan) |
| `violet` | Aurora Violet | `#8B5CF6` | `#7C3AED` | `#EC4899` (Magenta) |
| `cyan` | Glacial Cyan | `#06B6D4` | `#0891B2` | `#3B82F6` (Blue) |
| `emerald` | Signal Emerald | `#10B981` | `#059669` | `#06B6D4` (Cyan) |
| `amber` | Solar Amber | `#F59E0B` | `#D97706` | `#F97316` (Orange) |
| `rose` | Prism Rose | `#F43F5E` | `#E11D48` | `#8B5CF6` (Violet) |

### 3.4 Semantic, Presence & Transport Tokens
| Category | Token | Color | Meaning |
|---|---|---|---|
| **Success** | `--color-success` | `#22C55E` | Verified, saved, healthy connection |
| **Warning** | `--color-warning` | `#F59E0B` | Degraded route, expiring relay, pending verification |
| **Danger** | `--color-danger` | `#EF4444` | Failed delivery, destructive action, block/revoke |
| **Info** | `--color-info` | `#38BDF8` | Neutral notification, sync activity |
| **Transport: Cloud** | `--tx-cloud` | `#3B82F6` | Connected via Internet (Socket.IO) |
| **Transport: Nearby** | `--tx-nearby` | `#06B6D4` | Connected directly (WebRTC P2P / LAN / Native) |
| **Transport: Mesh** | `--tx-mesh` | `#A855F7` | Routed via store-and-forward relay |
| **Transport: Offline** | `--tx-offline` | `#64748B` | Queued locally awaiting route |
| **Presence: Online** | `--presence-online` | `#22C55E` | Active heartbeat in Redis |
| **Presence: Away** | `--presence-away` | `#F59E0B` | Idle session |
| **Presence: Offline** | `--presence-offline` | `#64748B` | No active session |

---

## 4. Typography

Loaded via `next/font/google` for zero CLS and optimal caching:
- **Display / Headings:** `Plus Jakarta Sans` (weights 500, 600, 700, 800)
- **Body / UI:** `Inter` (weights 400, 500, 600)
- **Monospace (IDs, safety numbers, fingerprints, diagnostics):** `JetBrains Mono` (weights 400, 500)

| Scale | Size / Line-Height | Weight | Tracking | Usage |
|---|---|---|---|---|
| `display` | `clamp(2rem, 5vw, 3.75rem)` / `1.08` | 800 | `-0.03em` | Landing hero |
| `h1` | `1.75rem (28px)` / `1.2` | 700 | `-0.02em` | Page titles |
| `h2` | `1.25rem (20px)` / `1.3` | 700 | `-0.015em` | Section headers |
| `h3` | `1rem (16px)` / `1.35` | 600 | `-0.01em` | Card/panel titles |
| `body` | `0.9375rem (15px)` / `1.5` | 400 | `0` | Chat messages, body prose |
| `ui` | `0.875rem (14px)` / `1.4` | 500 | `0` | Nav links, inputs, buttons |
| `caption` | `0.75rem (12px)` / `1.35` | 500 | `0.01em` | Timestamps, badges, hints |
| `micro` | `0.6875rem (11px)` / `1.2` | 600 | `0.04em` | Transport chips, uppercase labels |

---

## 5. Spacing, Radii, Elevation & Blur

- **Spacing grid:** 4px base (`4, 8, 12, 16, 20, 24, 32, 40, 48, 64`).
- **Border radii:**
  - `--radius-xs`: `6px` (micro badges, chips)
  - `--radius-sm`: `10px` (inputs, dropdown items)
  - `--radius-md`: `14px` (buttons, list rows, message bubbles)
  - `--radius-lg`: `20px` (glass panels, cards)
  - `--radius-xl`: `28px` (modals, floating docks, landing showcase)
  - `--radius-full`: `9999px` (avatars, pills, FABs)
- **Elevation & Specular Shadows:**
  - `--shadow-glass-sm`: `0 4px 16px -4px rgba(2, 6, 23, 0.35), inset 0 1px 0 var(--glass-highlight)`
  - `--shadow-glass-md`: `0 12px 32px -8px rgba(2, 6, 23, 0.45), inset 0 1px 0 var(--glass-highlight)`
  - `--shadow-glass-lg`: `0 24px 64px -12px rgba(2, 6, 23, 0.6), inset 0 1px 0 var(--glass-highlight)`
  - `--glow-accent`: `0 0 24px -6px color-mix(in srgb, var(--accent-500) 45%, transparent)`
- **Blur levels:** `--blur-sm: 10px`, `--blur-md: 16px`, `--blur-lg: 24px`.
- **Fallback for browsers without `backdrop-filter`:** `@supports not (backdrop-filter: blur(1px))` increases surface opacity to `0.94`.

---

## 6. Responsive Layout Architecture

| Breakpoint | Range | App Shell Structure |
|---|---|---|
| **Mobile XS/SM** | `320px–639px` | Full-screen active view + bottom glass dock navigation (`Chats`, `Home`, `Nearby`, `Tasks`, `More` drawer). Chat opens full-screen with back button. Safe-area padding (`env(safe-area-inset-*)`). Dynamic viewport height (`100dvh`) for mobile keyboard safety. |
| **Tablet** | `640px–1023px` | Slim collapsible icon rail (`68px`) + split list/detail view at `>= 768px` (portrait uses stacked slide-over). |
| **Laptop / Desktop** | `1024px–1439px` | Icon rail (`72px`) + Conversation/Module List (`300px–340px`) + Active Workspace (`1fr`). Optional Inspector Drawer overlays smoothly. |
| **Wide Desktop** | `1440px–1920px+` | Expanded Sidebar (`220px`, collapsible) + List (`340px`) + Active Conversation (`1fr`, max prose width) + Right Info/Workspace Panel (`320px`, toggleable). |

**Tested Viewport Widths:** `320`, `360`, `375`, `390`, `414`, `480`, `768`, `1024`, `1280`, `1440`, `1920` px (portrait + landscape where applicable). Zero horizontal overflow (`overflow-x: clip` on root shell, `min-w-0` on flex children).

---

## 7. Interaction States & Motion System

Every interactive component specifies 8 explicit states:
1. **Default**
2. **Hover** (subtle lift or glass tint shift, `150ms ease-out`)
3. **Active / Press** (`scale(0.98)` spring tap)
4. **Focus-visible** (`2px solid var(--accent-500)` ring with `2px` offset — never suppressed)
5. **Loading** (inline spinner or shimmer skeleton matching final dimensions — zero layout shift)
6. **Disabled** (`opacity: 0.45`, `cursor: not-allowed`, no hover lift)
7. **Success** (brief check confirmation / emerald toast)
8. **Error** (danger border + clear actionable message + retry control)

**Motion rules:**
- Use `Motion` (`framer-motion` successor) with `transform` and `opacity` only.
- Durations: micro `120–180ms`, panel/drawer `220–300ms`, page transitions `250ms`.
- Wrap app root in `<MotionConfig reducedMotion="user">` so `prefers-reduced-motion: reduce` disables ambient orb drift and spring bounces automatically.

---

## 8. Core Reusable Component Library (`apps/web/src/components/`)

- `GlassPanel` / `GlassCard` (depth variants `plane1`, `plane2`, interactive hover flag)
- `NodusLogo` / `NodusMark` (inline crisp SVG brand mark)
- `Button` (variants: `primary`, `glass`, `ghost`, `danger`, `icon`; sizes `sm/md/lg`; loading prop)
- `Input`, `Textarea`, `Select`, `Switch`, `Checkbox` (React Hook Form compatible, accessible labels & error slots)
- `Avatar` (image + fallback initials + presence dot + safe-area sizing)
- `TransportPill` (live indicator for `Cloud`, `Nearby`, `Mesh`, `Offline`, `Syncing`)
- `Badge` / `StatusChip`
- `Modal` / `Drawer` / `Sheet` (focus trap, Escape close, mobile bottom-sheet behavior)
- `Toast` (sonner/custom glass toast stack)
- `EmptyState` / `ErrorState` / `Skeleton`
- `ThemeToggle` & `AccentPicker`
- `AppShell` (desktop rail + mobile dock + ambient background + keyboard-safe content viewport)

---

## 9. Iconography

Use **Lucide React** exclusively for consistent `1.75px` stroke weight, optical alignment, and crisp scaling (`16px` inline, `18–20px` nav, `24px` headers). Never mix emoji as structural navigation icons.

---

## 10. Phase 1 Implementation Status (2026-12-22)

- Implemented CSS tokens and glass utilities in [globals.css](file:///c:/xampp/htdocs/chaat/apps/web/src/app/globals.css) (dark default "Midnight Lens", light "Alabaster Lens", all 6 accent palettes, `@supports not (backdrop-filter)` fallback, `100dvh` + `env(safe-area-inset-*)`, `prefers-reduced-motion`).
- Fonts loaded via `next/font/google`: `Inter`, `Plus Jakarta Sans`, `JetBrains Mono`.
- Brand mark SVG implemented in [nodus-logo.tsx](file:///c:/xampp/htdocs/chaat/apps/web/src/components/brand/nodus-logo.tsx) and [icon.svg](file:///c:/xampp/htdocs/chaat/apps/web/public/icon.svg).
- Reusable components built: `GlassPanel`, `Button`, `Input`, `Textarea`, `Label`, `Switch`, `Avatar`, `TransportPill`, `EmptyState`, `Skeleton`, `ThemeToggle`, `AccentPicker`, `AmbientBackground`, `GlobalSearchModal`, `AppShell`.

