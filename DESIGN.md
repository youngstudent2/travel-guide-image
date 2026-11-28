# Design System — Cartographic Field Guide (行旅图册)

## Visual World
A contemporary Chinese cartographic field guide: warm archival paper sheets resting on a calm linen desk, inked in deep botanical pine green and terracotta clay, with crisp tabular telemetry for distances, walking times, and coordinates.

## Palette Tokens
- `--paper`: `#fcfaf4` (primary surface / sidebar / guide card)
- `--paper-warm`: `#fcf8ed` (editorial sheet / exported map mat)
- `--ground`: `#ece7db` (linen desk ground / secondary surface)
- `--surface-hover`: `#f3efe4` (subtle warm interactive hover tint)
- `--ink`: `#182721` (primary text, contrast > 13:1 on `--paper`)
- `--ink-secondary`: `#35483f` (secondary labels and copy)
- `--muted`: `#596b61` (metadata and captions, contrast >= 5.1:1 on `--paper`)
- `--line`: `#dfd8c8` (warm hairline borders and dividers)
- `--line-strong`: `#c5bda9` (input borders and map frame)
- `--green`: `#10664e` (primary action, route stroke, active day/stop)
- `--deep`: `#0a4f3b` (hover/active deep botanical green)
- `--terracotta`: `#a84b2a` (start/hotel marker, editorial rule accent)
- `--ochre`: `#945222` (nearby shop markers and ratings)
- `--focus`: `#c98232` (high-visibility focus ring)

## Typography
- **UI & Reading Sans**: `'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', system-ui, sans-serif`
- **Editorial Display Serif** (albums & exported map masthead): `'Noto Serif SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif`
- **Tabular Numerals**: Always apply `font-variant-numeric: tabular-nums` to distances, walking minutes, ratings, dates, page counters, and coordinates.

## Elevation & Motion
- **Floating Map Controls**: `0 4px 14px rgba(24, 39, 33, 0.10), 0 1px 3px rgba(24, 39, 33, 0.06)` with `1px solid #d5cebd`.
- **Dialogs**: `0 20px 56px rgba(20, 34, 28, 0.22), 0 2px 8px rgba(20, 34, 28, 0.08)`.
- **Transitions**: `160ms cubic-bezier(0.22, 1, 0.36, 1)` on color, background, border-color, and transform. Never use raw `filter: brightness()` hover hacks.

## Browser Surfaces
- Custom `::selection` in soft botanical tint (`#d9ebe3` / `#133429`).
- `caret-color: var(--green)` on all text inputs.
- Custom thin scrollbars styled in `--line-strong` over transparent track.
