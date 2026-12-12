# Bundled GLOSS ontology artifacts

These four files are the canonical GLOSS upper ontology and SHACL validation
shapes published by [`glossarist/concept-model`](https://github.com/glossarist/concept-model):

- `gloss.ttl` / `gloss.jsonld` — the GLOSS OWL ontology (Turtle and JSON-LD)
- `gloss-shacl.ttl` / `gloss-shacl.jsonld` — the SHACL release contract shapes

`scripts/ingest.mjs` uploads them automatically under
`builds/<build_id>/ontologies/` so every Glossarist Server deployment serves
`/ontologies`, `/ontologies/gloss`, and `/ontologies/gloss-shacl` out of the
box without cloning another repository. Pass `--ontologies <dir>` to override
with a custom set, or `--no-ontologies` to skip.
