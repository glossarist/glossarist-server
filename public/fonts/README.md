# fonts/ — self-hosted type for the origin front door

The OIML SMART house stack, named by the shell's `tokens.css`
(site-shell): IBM Plex Sans for text, Fraunces for display headings,
IBM Plex Mono for code. Self-hosted because the public pages may not
load any font CDN. The front door (`src/home.ts`) links `fonts.css`;
the worker serves this directory at `/fonts/` through the static-assets
binding.

- `ibm-plex-sans-{400,400-italic,500,600,700}-{latin,latin-ext}.woff2`
- `fraunces-{400,600}-{latin,latin-ext}.woff2`
- `ibm-plex-mono-{400,500}-{latin,latin-ext}.woff2`
- `fonts.css` — the `@font-face` blocks, `font-display: swap`,
  `unicode-range` preserved
- `OFL-IBM-Plex.txt`, `OFL-Fraunces.txt` — the SIL Open Font License
  1.1 texts; they must stay next to the files

The kit is byte-identical to the vocabulary repository's `fonts/` kit
(oimlsmart/vocab), which the browser build serves from `/vocab/fonts/`.
Refresh both from the same source so the two origins carry one kit.
