# Bundled GLOSS ontology artifacts

These files are the canonical GLOSS upper ontology, the recognized-entity
(`re`) module, and their SHACL validation shapes, published by
[`glossarist/concept-model`](https://github.com/glossarist/concept-model):

- `gloss.ttl` / `gloss.jsonld` — the GLOSS OWL ontology (Turtle and JSON-LD)
- `gloss-shacl.ttl` / `gloss-shacl.jsonld` — the SHACL release contract shapes
- `re.ttl` / `re.jsonld` — the recognized-entity module (concept-model#108)
- `re-shacl.ttl` / `re-shacl.jsonld` — its SHACL shapes (the standalone slice published by `exe/package-re-shacl`)

`scripts/ingest.mjs` uploads them automatically under
`builds/<build_id>/ontologies/` so every Glossarist Server deployment serves
`/ontologies`, `/ontologies/gloss`, `/ontologies/gloss-shacl`,
`/ontologies/re`, and `/ontologies/re-shacl` out of the box without cloning
another repository. Pass `--ontologies <dir>` to override
with a custom set, or `--no-ontologies` to skip.
