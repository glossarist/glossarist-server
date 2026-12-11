#!/usr/bin/env node
// Vendor the OIML SMART house shell's stylesheets — the two files the brand
// guide names as the ONE home for color and type (tokens.css, which imports
// blueprint.css). The front door (src/home.ts) is a foreign-built site: it
// cannot mount the shell's Astro components, so it consumes the design layer
// directly and keeps the shell's header / hero / footer anatomy.
//
// The values are never touched. Three Tailwind-only constructs are translated
// so a plain browser can apply the file; nothing else changes:
//   @custom-variant …  — Tailwind's dark-mode directive (no CSS meaning)
//   @theme { … }       — Tailwind emits this block as :root custom properties
//   .btn { @apply … }  — a rule composed from Tailwind utilities
//
// Usage: node scripts/sync-shell-styles.mjs   (SITE_SHELL_DIR overrides the source)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "..", "public", "shell");

const candidates = [
  process.env.SITE_SHELL_DIR,
  resolve(here, "..", "..", "..", "oimlsmart", "site-shell"),
  resolve(process.env.HOME ?? "", "src", "oimlsmart", "site-shell"),
  resolve(here, "..", "node_modules", "@oimlsmart", "site-shell"),
].filter(Boolean);
const shell = candidates.find((c) => existsSync(join(c, "src", "styles", "tokens.css")));
if (!shell) {
  console.error("site-shell not found: set SITE_SHELL_DIR to a checkout or an installed @oimlsmart/site-shell");
  process.exit(1);
}

const sha = (text) => createHash("sha256").update(text).digest("hex");
const styles = join(shell, "src", "styles");

function plainTokens(css) {
  const out = css
    .replace(/@custom-variant[^\n]*\n/g, "")
    .replace(/@theme\s*\{/, ":root {")
    // A declaration composed from Tailwind utilities (.btn, .btn-ghost); the
    // rules' token-written declarations stay, an emptied block goes.
    .replace(/^\s*@apply[^;\n]*;\s*$/gm, "")
    .replace(/\.(btn|btn-ghost)\s*\{\s*\}\n?/g, "");
  // The guard looks for the directives themselves, not the comments that mention them.
  if (/(^|\n)\s*@(apply|theme|custom-variant)\b/.test(out)) {
    throw new Error("tokens.css still carries Tailwind-only syntax: " + out.match(/@(apply|theme|custom-variant)\b/)[0]);
  }
  return out;
}

mkdirSync(outDir, { recursive: true });
const tokens = readFileSync(join(styles, "tokens.css"), "utf8");
const blueprint = readFileSync(join(styles, "blueprint.css"), "utf8");
const vendored = {
  "tokens.css": plainTokens(tokens),
  "blueprint.css": blueprint,
};
for (const [name, text] of Object.entries(vendored)) writeFileSync(join(outDir, name), text);

const pkg = JSON.parse(readFileSync(join(shell, "package.json"), "utf8"));
const manifest = {
  package: pkg.name,
  version: pkg.version,
  generated: new Date().toISOString(),
  note: "Vendored design layer for the origin root front door; refresh with scripts/sync-shell-styles.mjs. tokens.css is the shell's file with Tailwind-only syntax translated for a plain browser; values are untouched.",
  files: [
    { file: "tokens.css", source: "src/styles/tokens.css", sourceSha256: sha(tokens), sha256: sha(vendored["tokens.css"]) },
    { file: "blueprint.css", source: "src/styles/blueprint.css", sourceSha256: sha(blueprint), sha256: sha(vendored["blueprint.css"]) },
  ],
};
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(`vendored ${pkg.name}@${pkg.version} → ${outDir} (tokens.css, blueprint.css, manifest.json)`);
