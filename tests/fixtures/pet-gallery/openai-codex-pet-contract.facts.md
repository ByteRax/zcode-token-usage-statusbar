# Codex Pet Contract (V1) — fact summary

This file is a summary written in this repository. It records only technical facts of the official V1 pet contract
(openai/skills, `.curated/codex-pet` references) so the tests can pin the baseline. It is not a copy of the upstream text.

## Sprite atlas

- Format: PNG or WebP.
- Dimensions: `1536x1872`.
- Grid: 8 columns x 9 rows.
- Cell: `192x208`.
- Transparent background; unused cells fully transparent.
- No version field in the manifest: a manifest without a version number is V1.

## Local custom pet package

- Directory: `${CODEX_HOME:-$HOME/.codex}/pets/<pet-name>/` with `pet.json` and `spritesheet.webp`.
- Manifest fields: `id`, `displayName`, `description`, `spritesheetPath`.
