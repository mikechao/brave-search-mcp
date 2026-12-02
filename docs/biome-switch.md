# Switching to Biome and TypeScript 7

The Biome migration gives both workspaces one configuration for linting, formatting, and import sorting. Upgrading both workspaces to TypeScript 7 is a separate change that can be verified independently.

## Biome implementation

Biome 2.6.9 replaced the ESLint stack, reducing the pnpm lockfile from 1,038 to 687 distinct package-version entries when the app used TypeScript 6.0.3 and the SDK used 5.9.3. The root `biome.json` explicitly enables the app's hook ordering and dependency checks and formats the existing CSS with Tailwind directive support. It uses the previous lint policy for CSS, explicit `any`, and non-null assertions.

The frozen install, peer check, build, check, and test commands passed, as did the Node 24 Alpine build on arm64. Seven lint warnings remain for existing code. The tests cover backdrop dismissal in the video modal and confirm that clicking inside the modal keeps it open.

Biome is the sole linter and formatter. For JavaScript, it blocks direct reads before declaration and requires regex literals when the pattern and flags are static. A read before initialization through a helper and an unconditional state update during React render both pass Biome 2.6.9 in targeted fixtures.

## Biome trial

Before the migration, the MCP app resolved ESLint 10.16.0, Antfu 9.0.0, and TypeScript 6.0.3. The SDK resolved ESLint 9.39.2, Antfu 7.4.3, and TypeScript 5.9.3. The trial used one root installation of Biome 2.6.9 and plain TypeScript 7.0.2 in both workspaces.

| Measure | Before migration | Biome and TypeScript 7 trial |
| --- | --- | --- |
| Direct lint and format dependency entries | 9 across both workspaces | 1 at the root |
| Distinct pnpm lockfile package-version entries | 1,038 | 706 |
| Resolved TypeScript versions | 5.9.3 and 6.0.3 | 7.0.2 |

The removed entries covered ESLint, the two Antfu config entries, and the app's React, React Hooks, React Refresh, UnoCSS, and formatting plugins. Prettier and dprint also dropped out of the transitive dependency tree. The lockfile count fell by about 32% and includes optional binaries for other platforms.

Biome has its own TypeScript parser and type inference for lint rules. Replacing ESLint removes the lint toolchain's dependency on TypeScript's legacy JavaScript compiler API. [Biome's type-aware linting](https://biomejs.dev/blog/biome-v2/)

The combined trial passed `pnpm run build`, the standalone type checks for both workspaces, and `pnpm run test`. The SDK emitted byte-identical JavaScript and declarations. The test run passed 433 tests and skipped the two that require a live Brave API key. `pnpm run check` stopped at Biome lint. The trial ran in a temporary copy of the repo.

## Lint and formatting changes to review

- **Diagnostics.** Biome's recommended lint rules reported 12 errors and 59 warnings. Errors included buttons without an explicit `type` and click handlers without corresponding keyboard handlers. Warnings included existing non-null assertions and explicit `any` types.
- **Rule coverage.** Biome's importer failed on the existing Antfu configs. Exporting the resolved ESLint rules without the plugin objects let the importer suggest a partial mapping. Review hooks and import sorting explicitly. In particular, the importer did not map `react/rules-of-hooks`, `react/exhaustive-deps`, or `perfectionist/sort-imports` automatically. [Biome's ESLint migration guide](https://biomejs.dev/installation/migrate-from-other-tools/) · [Biome's rules-of-hooks check](https://biomejs.dev/linter/rules/use-hook-at-top-level/) · [Biome's hook dependency check](https://biomejs.dev/linter/rules/use-exhaustive-dependencies/)
- **Formatting.** Biome flagged 121 files for formatting even with two-space indentation, single quotes, and semicolons configured. Review the reformat in its own commit and check the output for TSX, Tailwind CSS, HTML, Markdown, and YAML. [Biome language support](https://biomejs.dev/introduction/language-support/)

## TypeScript 7 upgrade

Both workspaces now pin TypeScript 7.0.2 directly and use their existing `tsc` scripts and `tsconfig` files. The six JavaScript and declaration files emitted by `brave-search` match the TypeScript 5.9.3 baseline byte for byte.

The frozen install, `check-ts7` migration scan, build, lint and type checks, test suite, and Node 24 Alpine build on arm64 passed with the new compiler.

TypeScript 7.0 uses a native compiler written in Go. The main benefit for this repo is faster type checks and SDK builds. The app bundles the server through tsup with `dts: false` and the UI through Vite, while `tsc` emits the SDK's JavaScript and declaration files. The native language server may also improve editor responsiveness. Editor performance was outside the benchmark. [TypeScript 7.0 release notes](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)

A separate trial kept ESLint in place and used TypeScript 7.0.2 for `tsc` in both workspaces. The timings are medians on macOS arm64 with Node 26. Each compiler step had five timed runs and the full `pnpm run check --force` had three. The baseline used TypeScript 6.0.3 in the app and 5.9.3 in the SDK.

| Step | Baseline | TypeScript 7.0.2 | Speedup |
| --- | ---: | ---: | ---: |
| SDK build and declaration emit | 0.47 s | 0.09 s | 5.3× |
| MCP server type check | 1.13 s | 0.30 s | 3.8× |
| UI type check | 1.38 s | 0.27 s | 5.2× |
| Test type check | 2.25 s | 0.52 s | 4.3× |
| Full uncached check | 9.90 s | 6.58 s | 1.5× |

The full check took 34% less time with ESLint in place. Remeasure the full check after the Biome migration to capture the cost of the new lint and formatting rules. The compiler trial passed the frozen install, peer check, build, lint, type checks, tests, and Node 24 Alpine build on arm64. All four TypeScript projects passed their compiler checks with the existing `tsconfig` files.

ESLint's TypeScript parser needs the legacy compiler API, so the compiler trial aliased `typescript` to Microsoft's `@typescript/typescript6` package and installed the native CLI as `typescript-native`. The alternate CLI alias avoided pnpm's peer warning on `@typescript/native`, the name typescript-eslint uses for its experimental TypeScript 7.1 integration. The Biome-first plan lets both workspaces declare plain `typescript@7.0.2` and use it through the existing `tsc` scripts. [TypeScript compatibility guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-60) · [typescript-eslint parser documentation](https://typescript-eslint.io/packages/parser/)

## Migration sequence

1. **Switch to Biome.** Add one root Biome config, update the lint scripts and editor guidance, and review the new diagnostics and formatting. Run `pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check`, and `pnpm run test`.
2. **Unify on TypeScript 7.** Set both workspaces to `typescript@7.0.2`, refresh the lockfile, and confirm `tsc --version` in each workspace. Run the same verification commands, build the Node 24 Alpine image used by CI, and compare the SDK's emitted JavaScript and declarations with the previous compiler's output.
