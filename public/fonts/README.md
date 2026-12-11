# fonts/ — self-hosted type for the origin front door

The `smart` platform's type system (Inter for text, Source Serif 4 for
headings), self-hosted because the public pages may not load any font CDN.
The front door (`src/home.ts`) links `fonts.css`; the worker serves this
directory at `/fonts/` through the static-assets binding.

- `inter-variable-{latin,latin-ext}.woff2` — Inter, weight 400–700
  (Google Fonts served the same variable file for every requested weight)
- `sourceserif4-700-{latin,latin-ext}.woff2` — Source Serif 4, weight 700
- `fonts.css` — the `@font-face` blocks, `font-display: swap`,
  `unicode-range` preserved
- `OFL-Inter.txt`, `OFL-SourceSerif4.txt` — the SIL Open Font License 1.1
  texts; they must stay next to the files

The WOFF2 files were fetched on 2026-12-11 from the Google Fonts css2 API
(`family=Inter:wght@400;500;600;700&family=Source+Serif+4:opsz,wght@8..60,700`),
latin + latin-ext subsets only; regenerate by re-fetching the same URL.

The shell's `tokens.css` (`/shell/`) names this stack as the platform's
theme; when the shell and the platform converge on one token set, the kit
moves to that single home and this directory retires.
