---
paths:
  - 'styles/**'
  - '**/*.css'
  - 'stylelint.config.mjs'
---

# CSS design system: tokens, layers and what `pnpm lint:css` fails

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

- **CSS** is the design system in `styles/` (Phase 10, `docs/ROADMAP-archive.md`): `core.css` (cascade layers, tokens,
  nav, footer and primitives; every page), `article.css` (project, post and 404 pages) and `home.css` (the
  portfolio, `/work/`, including its base: the reset, body type and the phone-sized scale), followed on the portfolio by
  `contact.css` and `dialogs.css` (the palette, keyboard help, dev terminal and toasts), split out of it in #402.
  The old `styles.css` is gone. Rules for `styles/`:
  - The layer order (`scale, reset, tokens, base, components, sections, utilities`) is declared first in
    `work/index.html`'s `<head>`, in `scripts/templates/chrome.mjs` **and** at the top of `core.css`; keep them
    identical. Layers are ordered by first appearance, so an `@layer` that comes earlier (e.g. inline
    critical CSS) silently fixes the wrong order.
  - The shared scale (`--space-*`, `--font-size-*`) is in the `scale` layer so a page can adjust it:
    `home.css` makes it a step tighter on phones (a test pins the values), and a page without that
    (project, post, 404) keeps the desktop scale. Don't redefine a scale token in `tokens`; use a new name.
  - The `critical:begin` / `critical:end` comments in core, article, status, status-year and home styles mark
    the first-paint rules inlined into `/status/` and `/work/` by `pnpm generate:site`.
    Keep the markers around every rule that sizes or places something on the first screen, not only
    the header: a rule left out makes the page jump when its stylesheet arrives (#634). The full
    stylesheets remain the source of truth and load in their original cascade order.
  - **Tokens, never raw values.** This is the one list; `CLAUDE.md` and `.github/copilot-instructions.md` link here.
    Desktop values (on phones `home.css` tightens the scale):
    - Spacing (`padding`, `margin`, `gap`): `--space-0`, `-1` (4px), `-2` (8px), `-3` (12px), `-4` (16px), `-5`
      (20px), `-6` (24px), `-8` (32px), `-10` (40px), `-12` (48px), `-16` (64px), `-20` (80px), `-24` (96px),
      `-32` (128px). Write `padding: var(--space-3) var(--space-4)`, not `12px 16px`.
    - Font size: `--font-size-xs` (0.75rem), `-sm`, `-base` (1rem), `-lg`, `-xl`, `-2xl` … `-7xl` (4.5rem), and the
      two fluid ones, `--font-size-title` and `--font-size-display` (`clamp()` inside the token).
    - Line height: `--line-height-tight` (1.2), `-snug` (1.375), `-normal` (1.5), `-relaxed` (1.625), `-loose`
      (1.75), `-display` (1.04).
    - Weight: `--font-weight-light`, `-normal`, `-medium`, `-semibold`, `-bold`.
    - Letter spacing: `--letter-spacing-tight` (-0.02em), `-normal` (0), `-wide` (0.06em), `-wider` (0.1em),
      `-display` (-0.035em).
    - Colour: `--surface`, `--surface-raised`, `--surface-sunken`, `--text`, `--muted`, `--border`,
      `--border-strong`, `--accent`, `--accent-strong`, `--accent-contrast`, `--danger`, `--scrim`, each defined
      once with `light-dark()`. A hex, `rgb()` or named colour is allowed only in that token block in `core.css`,
      behind a `stylelint-disable` comment.
    - Fixed control sizes use `rem`, because the larger spacing tokens shrink below 48rem (768px). Display text may
      use `clamp()` where no fluid token fits.
  - **What `pnpm lint:css` fails** (Stylelint, part of `validate`): raw px/rem/em lengths in padding, margin, gap,
    font-size and letter-spacing; raw line-height or font-weight numbers; any colour outside the token block. A raw
    length is allowed only _inside_ `clamp()`, `max()`, `min()` or `env()`, not beside them
    (`max(var(--space-4), env(...)) 12px` still fails). A value with no matching token needs
    `/* stylelint-disable-next-line declaration-property-value-disallowed-list -- reason */`; a disable that no
    longer suppresses anything also fails.
  - **Breakpoints** are in rem, and a pair never overlaps: `(width < 48rem)` against `(min-width: 48rem)`, the same
    for 40rem and 64rem (`main.js` matches `(min-width: 48rem)` for the menu). A `max-width` of the same value would
    match both at exactly 768px (#402).
  - `<html data-theme>` is the theme (set before first paint); there is no `body.dark-theme` class.
  - **CSS before script** (Phase 15.11): where a CSS feature is Baseline and the effect is cosmetic, it replaces the script and
    there is no fallback, as `.reading-progress` always did. The home bar's hairline is a scroll timeline (`nav-rule` in
    `core.css`, `@supports (animation-timeline: scroll())`; the generated pages render the bar with `.scrolled` already on, so
    they keep their line from the top). The dev terminal fades in from `@starting-style`. `settled()` in `tests/e2e/fixtures.js`
    ignores scroll-driven animations, which never finish. Not worth doing, measured: a toast's slide-in (its element is always
    rendered, so `@starting-style` does not fire), the scroll spy (`aria-current` is an attribute, CSS cannot set it), the theme
    switch's view-transition origin and the uptime strip's readout (both need the pointer or a rect).
