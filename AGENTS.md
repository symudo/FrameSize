# AGENTS.md

Repository guidance and local verification commands for contributors and coding agents.

## Repository Layout

- `src/`: TypeScript extension sources (`background/`, `content/`, `popup/`, `options/`, `shared/`), plus popup/options HTML and CSS.
- `public/`: Static extension assets (`_locales/`, `icons/`).
- `scripts/`: Build, icon generation, custom ZIP packaging, and changelog extraction scripts (`build.mjs`, `generate-icons.mjs`, `package.mjs`, `extract-changelog.mjs`).
- `tests/`: Vitest unit tests (`geometry.test.ts`, `storage.test.ts`).
- `manifest.base.json`: Shared Manifest V3 base definition merged into Chromium and Firefox manifests during `npm run build`.
- `.github/workflows/ci.yml`: Least-privilege CI workflow (`build-and-test`) running Biome checks, TypeScript typecheck, unit tests, icon generation, packaging, and ZIP archive integrity checks.
- `.github/workflows/release.yml`: Split read-only `build` and privileged `publish` release workflow with version parity checks, strict changelog extraction, `SHA256SUMS.txt`, SHA-pinned actions, and SLSA build provenance attestations.

## Local Verification Commands

Run the same checks that `.github/workflows/ci.yml` executes before opening a pull request:

```bash
# Install dependencies (simple-git-hooks auto-skips when CI is set)
npm ci

# Strict Biome lint & format check (fails on errors and warnings)
npm run check

# TypeScript strict typecheck
npm run typecheck

# Run Vitest unit tests
npm test

# Generate extension icons and package Chromium & Firefox ZIP archives
npm run icons
npm run package

# Verify packaged ZIP archive integrity
for zip in release/*.zip; do
  unzip -t "$zip"
done
```

## Release Preflight

Before pushing a `vX.Y.Z` tag or dispatching `.github/workflows/release.yml`:

1. Ensure `package.json` (`version`) and `manifest.base.json` (`version`) both match `X.Y.Z`.
2. Ensure `CHANGELOG.md` contains a non-empty `## [X.Y.Z]` section and verify it in strict mode:

   ```bash
   node scripts/extract-changelog.mjs --strict vX.Y.Z
   ```
3. Confirm `npm run check`, `npm run typecheck`, `npm test`, `npm run icons`, `npm run package`, and the `unzip -t` loop all pass.

## Conventions

- **Formatting & Linting**: Biome (`biome.json`) runs with `"preset": "recommended"`, 2-space indentation, single quotes, semicolons, and `--error-on-warnings`. Run `npm run format` (`biome check --write`) to auto-format and fix safe diagnostics instead of disabling recommended rules.
- **Git Hooks**: `npm install` registers `.git/hooks/pre-commit` via `simple-git-hooks`, which runs `npx lint-staged` with Biome on staged `.ts`, `.mjs`, `.js`, `.json`, `.css`, and `.html` files. The `prepare` script automatically skips hook registration when `CI` is set.
- **TypeScript**: Keep strict compiler flags in `tsconfig.json` intact (`npm run typecheck` complements Biome).
