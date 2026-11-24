/** Cross-library bridge modes (`mc_mod_bridge`, sixth tool). */

export const BRIDGE_MODES = ['cleanup', 'search', 'guard', 'version-diff', 'extract-logic', 'semantic-diff'] as const

export type BridgeMode = (typeof BRIDGE_MODES)[number]

export const BRIDGE_MODE_SUMMARY: Record<BridgeMode, string> = {
  cleanup: 'turn a decompiled tree into a template: strip decompiler residue, apply mappings, rename files',
  search: 'search a decompiled library and the working sources together and report overlaps',
  guard: 'turn audit rules into source-level guard rules and check the project against them',
  'version-diff': 'compare two decompiled trees at the signature level and grade the API change',
  'extract-logic': 'lift the classes that compile against the JDK alone into a template, with a copyright banner',
  'semantic-diff': 'compare two trees by shape — rewrite vs small edit vs logic change',
}
