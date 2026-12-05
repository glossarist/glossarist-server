# ADR 0004 — "ask the register" retrieves first and generates only over the retrieved entries

- Status: accepted (2026-12-04, issue #37)
- Context: a language model asked from memory will paraphrase a vocabulary it
  does not hold, confidently.
- Decision: a question is embedded with its key terms, entries are retrieved
  from the register's own vectors, the hit entries' definitions are read from
  the published documents, and the answer is generated over exactly that
  context with bracketed citations. A question with no matching entry gets no
  generated text. Retrieval is free; generation is budgeted per day.
- Consequences: answers are checkable against the entries they cite; the
  model's failures are bounded to what the entries say; cost is capped.
