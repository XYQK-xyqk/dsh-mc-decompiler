/**
 * The plugin version, in one place.
 *
 * It used to be written in three places — `package.json`, the SARIF driver
 * version in `common/tiers.ts`, and the prose in README/CHANGELOG — and a
 * release would occasionally leave one of them behind. `test/features-v300.mjs`
 * asserts this constant equals `package.json`, so the only way to bump the
 * version is to keep them together.
 */
export const PLUGIN_VERSION = '4.0.0'
