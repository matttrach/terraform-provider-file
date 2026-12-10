# 0003. Prove lifecycle coverage with a harness and a product map

- Status: Accepted
- Date: 2026-12-10

## Context

Provider defects tend to hide in lifecycle paths that tests rarely exercise: targeted applies,
taint, drift, import, and updates that should replace the resource. Code coverage does not show
whether these paths are tested, because the same functions run in every path.

## Decision

- `test/lifecycle` holds a harness that runs every resource through create, update, replace,
  drift, taint, import and destroy against the real Terraform CLI (medium tier).
- `product-map/map.json` describes every entry point in the provider schema and how each attribute
  behaves. `tools/productmap` derives the permutations each entry point needs and fails when a
  permutation has no test that claims it with a `// product-map:` annotation.
- Known defects are recorded as explicit, loud skips that name the defect, never as silent gaps.

## Consequences

- A new attribute or resource fails `make productmap-check` until the map and tests cover it.
- `product-map/MATRIX.md` gives reviewers the coverage picture without reading the tests.
- The tool reads only the schema, JSON and test comments, so other providers can reuse it.
