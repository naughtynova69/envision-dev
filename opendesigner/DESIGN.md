# Envision 2026 — OpenDesigner Design System

**Token-First Source of Truth:** [`opendesigner/tokens/envision-2026.tokens.json`](./tokens/envision-2026.tokens.json) -> [`frontend/css/tokens.css`](../frontend/css/tokens.css)

## 1. Aesthetic Direction

**Obsidian Neo-Brutalism x Refractive Liquid Glassmorphism.**
Envision 2026 upgrades the legacy dark industrial portal into a kinetic, high-voltage college-vs-college arena aesthetic engineered for sub-6ms readability, zero-build native browser delivery, and full WCAG AA contrast.

Core pillars:
- **Obsidian Depth:** Full-bleed `#050507` viewport anchored beneath translucent dark glass surfaces (`rgba(18, 18, 28, 0.58)`), subtle atmospheric radial auras, and a live interactive WebGL shader layer.
- **Razor Neo-Brutalism:** Hard `1px` specular/neon hairlines (`--border-hard`, `--border-lime`, `--border-violet`, `--border-cyan`), sharp corner geometry paired with machined Bento curves, and offset brutalist shadows on primary interactive moments.
- **Kinetic Electric Telemetry:** Acid Lime (`#CCFF00`) drives primary actions, focus rings, and leaderboard leaders; Hyper-Violet (`#7C3AED`) provides depth and aura bloom; Cyber Cyan (`#00F0FF`) highlights contenders, scanner optics, and real-time telemetry; Crimson (`#FF3366`) owns destructive operations and `/reset`.
- **Zero-Break Compatibility:** All legacy CSS variables (`--primary`, `--background`, `--bg`, `--surface`, `--surface-secondary`, `--surface-elevated`, `--border`) alias directly to 2026 tokens in `frontend/css/tokens.css`.

---

## 2. Color & Contrast System

### Base & Glass Surfaces
| Token | Value | Role |
|---|---|---|
| `--bg-void` | `#020203` | Deepest recess behind canvas and curtains |
| `--bg-obsidian` | `#050507` | Primary page background |
| `--surface-1` | `#0B0B10` | Solid elevated containers & tables |
| `--surface-2` | `#12121A` | Nested tiles, form controls, code badges |
| `--surface-3` | `#1A1A26` | Hover / active control fill |
| `--glass-bg` | `rgba(18, 18, 28, 0.58)` | Standard liquid-glass panel fill |
| `--glass-bg-strong` | `rgba(11, 11, 16, 0.78)` | Sticky topbar, drawer, modal veil |
| `--glass-bg-subtle` | `rgba(18, 18, 28, 0.36)` | Secondary low-weight bento panel |
| `--glass-blur` | `20px` | Standard `backdrop-filter: blur(...)` |
| `--glass-blur-heavy` | `32px` | Modal & navigation drawer blur |
| `--glass-border` | `rgba(255, 255, 255, 0.12)` | Base translucent glass perimeter |

### Specular Refraction Highlights
- `--glass-specular` (`rgba(255, 255, 255, 0.24)`) and `--glass-highlight-top` (`inset 0 1px 0 0 rgba(255, 255, 255, 0.22)`) simulate beveled top-edge light catch on glass Bento cards.
- `--glass-specular-edge` blends white, cyan, and violet at `135deg` for iridescent card borders.
- `--glass-refract-sheen` follows `--glare-x` / `--glare-y` variables emitted by `[data-tilt]` pointer tracking in `frontend/js/fx/interactions.js`.

### Electric Accents, Semantics & Text
| Token | Value | Contrast vs `#050507` | Usage |
|---|---|---|---|
| `--accent-lime` | `#CCFF00` | `17.33:1` | Primary CTA fill (with `#050507` ink), focus rings, winner/leader |
| `--accent-violet` | `#7C3AED` | `3.57:1` (accent/UI only) | Atmospheric aura, secondary chart/border highlight |
| `--accent-cyan` | `#00F0FF` | `14.46:1` | Contender series, scanner reticle, live telemetry |
| `--danger` | `#FF3366` | `5.74:1` | Errors, reversals, audit lockouts, `/reset` terminal |
| `--warning` | `#FFB800` | `11.74:1` | Ties, audit-mode freeze banner, caution pills |
| `--success` | `#CCFF00` | `17.33:1` | Verified QR scans, OTP verified, save confirmation |
| `--text-primary` | `#F4F4F8` | `18.56:1` | Primary copy & headings |
| `--text-secondary` | `#9CA3AF` | `8.02:1` | Metadata, labels, helper copy |
| `--text-muted` | `#6B7280` | `4.21:1` (large/disabled only) | Subtle captions & disabled labels |

> Never pair white text on `--accent-lime`, `--accent-cyan`, or `--warning` fills. Always use `--text-inverse` (`#050507`) for filled electric badges and buttons.

### Legacy Alias Mapping
Existing inline styles and older scripts stay safe without edits:
- `--primary` -> `var(--accent-lime)`
- `--background`, `--bg` -> `var(--bg-obsidian)`
- `--surface` -> `var(--surface-1)`
- `--surface-secondary`, `--surface-elevated` -> `var(--surface-2)`
- `--border` -> `rgba(255, 255, 255, 0.14)`

---

## 3. Borders, Radii & Elevation

- **Razor Borders:** `--border-subtle` (`8%` white), `--border-hard` (`16%` white), and electric neon hairlines (`--border-lime`, `--border-violet`, `--border-cyan`, `--border-danger`, `--border-warning` at `55%` alpha).
- **Radii:** Crisp neo-brutalist primitives use `--radius-xs` (`2px`) to `--radius-sm` (`4px`); Bento cards and glass containers use `--radius-md` (`8px`) to `--radius-xl` (`18px`); status pills and cursor badges use `--radius-pill` (`9999px`).
- **Shadows & Glows:** Combine deep ambient drop shadow (`--shadow-glass`, `--shadow-elevated`) with crisp offset brutalist plates (`--shadow-brutal-sm`, `--shadow-brutal-md`, `--shadow-brutal-violet`, `--shadow-brutal-cyan`) on focal CTAs and active tiles. Reserve neon blooms (`--glow-lime`, `--glow-violet`, `--glow-cyan`, `--glow-danger`) for active focus, leader banners, scanner reticles, and QR pass stages.

---

## 4. Typography

Load Google Fonts on every HTML page:
- **Display (`--font-display`):** `"Syne", "Space Grotesk", sans-serif` — bold/extrabold kinetic headlines, hero titles, marquee display lines (`letter-spacing: -0.04em`, `line-height: 0.9`).
- **UI & Body (`--font-sans`):** `"Space Grotesk", system-ui, sans-serif` — clean geometric legibility for cards, forms, tables, and navigation.
- **Telemetry & Code (`--font-mono`):** `"JetBrains Mono", monospace` — kickers, timestamps, tabular KPIs, QR token readouts, IDs, and audit entries (`font-variant-numeric: tabular-nums`).

Fluid scale:
- `--text-hero`: `clamp(3.4rem, 11vw, 9.5rem)`
- `--text-display`: `clamp(2.2rem, 5.2vw, 4.5rem)`
- `--text-h1`: `clamp(1.75rem, 3.2vw, 2.75rem)`
- `--text-h2`: `clamp(1.35rem, 2.2vw, 1.9rem)`
- `--text-h3`: `clamp(1.05rem, 1.5vw, 1.3rem)`
- Body/UI steps: `--text-lg` (`1.125rem`), `--text-base` (`1rem`), `--text-sm` (`0.875rem`), `--text-xs` (`0.75rem`), `--text-2xs` (`0.6875rem`).

---

## 5. Spacing, Grid & Responsive Breakpoints

- **Base Grid:** `4px` (`--space-1: 0.25rem` through `--space-24: 6rem`).
- **Container:** `--container-max: 1380px`, fluid gutter `--container-gutter: clamp(1rem, 3vw, 2.5rem)`.
- **Chrome & Touch Targets:** `--topbar-height: 68px`, `--tap-min: 44px` enforced on all interactive controls.
- **Bento Grid:** Asymmetric 12-column grid (`.bento-span-12`, `8`, `7`, `6`, `5`, `4`) collapsing cleanly at:
  - Tablet: `<= 1024px`
  - Mobile: `<= 768px` (single/two-column reflow, reduced WebGL geometry & particle count)
  - Compact: `<= 480px` (zero horizontal overflow, full-width stacked actions)

---

## 6. Z-Index Stacking Contract

| Token | Value | Layer |
|---|---|---|
| `--z-canvas` | `0` | Fixed `#hero-webgl-canvas` & `.webgl-fallback-bg` |
| `--z-content` | `10` | Main chrome (`header`, `main`, `.audit-freeze-banner`, `footer`) |
| `--z-topbar` | `40` | Sticky liquid-glass `.topbar` |
| `--z-backdrop` | `60` | Drawer dimmed backdrop |
| `--z-drawer` | `70` | Slide-out navigation drawer |
| `--z-modal` | `100` | Focus-trapped confirmation/edit modals |
| `--z-toast` | `120` | Live toast notification region |
| `--z-cursor` | `180` | Magnetic custom cursor & pill badge |
| `--z-loader` | `200` | First-visit cinematic split-curtain loader |

---

## 7. Motion & Accessibility Grammar

- **Signature Curve:** `--ease-expo: cubic-bezier(0.22, 1, 0.36, 1)` for crisp deceleration with zero mushy bounce. Paired with `--ease-expo-in`, `--ease-expo-in-out`, and `--ease-spring`.
- **Durations:** `--duration-instant` (`90ms`), `--duration-fast` (`160ms`), `--duration-base` (`240ms`), `--duration-slow` (`420ms`), `--duration-curtain` (`450ms`), `--duration-ambient` (`900ms`).
- **Dynamic Hue Shift:** `--scroll-hue: 0deg` updates live via `motion-engine.js` during scroll choreography.
- **Reduced Motion & No-JS Safety:** Under `@media (prefers-reduced-motion: reduce)`, all `--duration-*` tokens collapse to `0.01ms`, WebGL renders one static frame without a RAF loop, custom cursor and tilt disable automatically, and `[data-reveal]` / `[data-split-text]` remain fully legible.
- **Focus Visibility:** Every interactive control uses a crisp `2px` `--accent-lime` `:focus-visible` outline offset `2px`.

---

## 8. Portal Mood Map

| Route | Mode | Visual Character |
|---|---|---|
| `/` | `hero` WebGL | Flagship kinetic hero, cinematic first-visit loader, glass `#login-card`, velocity marquee, Bento showcase |
| `/home` | `ambient` WebGL | Bento Live Telemetry Command Deck (`#CCFF00` leader, `#00F0FF` contender, `#7C3AED` accent SVG charts) |
| `/signup` | `ambient` WebGL | Asymmetric Onboarding Studio with holographic QR pass preview + glass registration card |
| `/student` | `ambient` WebGL | Collectible holographic rotating QR pass stage + identity Bento + participation log |
| `/volunteer` | `ambient` WebGL | High-contrast Desk Scanner Terminal with acid-lime/cyan reticle and 2-screen scan/submit flow |
| `/admin` | `ambient` WebGL | Full-spectrum Control Deck uniting telemetry, ledger pagination, provisioning, CSV import, and Audit Mode |
| `/reset` | `ambient` WebGL | High-voltage `#FF3366` danger recovery terminal with explicit confirmation modals |

---

## 9. Governance & Load Order

Load stylesheets in this exact sequence across every HTML page:
1. `/static/css/tokens.css` (custom properties only — never duplicate `:root` in other files)
2. `/static/css/styles.css` (components, Bento layout, responsive system)
3. `/static/css/motion.css` (WebGL canvas, cursor, tilt glare, marquee, loader, reduced motion)

When introducing a new token, add it to `opendesigner/tokens/envision-2026.tokens.json` first, mirror it in `frontend/css/tokens.css`, and document its usage here before consuming it in CSS or JS.
