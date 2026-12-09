// Text preparation for the semantic index. The index stores one vector per
// (register, uuid, language): the designation followed by the entry's
// definition, so a query is matched against what an entry MEANS, not only
// against its term. Kept dependency-free so the ingest script and the
// worker share it.

/** Resolve inline `{{id, term}}` references to their display term. */
export function plainDefinition(content: string | null | undefined): string {
  return String(content ?? '')
    .replace(/\{\{[^,}]+,\s*([^}]+)\}\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The text embedded for one localization: the term, then its definition. */
export function embeddingText(designation: string, definition: string | null | undefined): string {
  const term = String(designation ?? '').trim();
  const body = plainDefinition(definition);
  return body ? `${term}. ${body}` : `${term}.`;
}

/**
 * The embed model charges the whole batch's tokens against one context window,
 * so each text is clipped to a word boundary. 1000 characters is far inside
 * the model's per-input context and carries the sense of any definition in
 * this corpus.
 */
export const EMBED_TEXT_MAX_CHARS = 1000;

export function clipText(text: string, max = EMBED_TEXT_MAX_CHARS): string {
  const t = String(text ?? '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd();
}
