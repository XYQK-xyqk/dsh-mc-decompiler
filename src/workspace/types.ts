/** Mode list for `mc_mod_workspace` (seventh tool). */

export const WORKSPACE_MODES = ['workspace', 'context', 'explain', 'checkpoint', 'reports', 'pipeline'] as const

export type WorkspaceMode = (typeof WORKSPACE_MODES)[number]

export const WORKSPACE_MODE_SUMMARY: Record<WorkspaceMode, string> = {
  workspace: 'create, switch, list, show or delete a saved workspace; attach reports and drafts to it',
  context: 'read back the remembered project context (root, loader, mcVersion, mod id, facts) as ready-to-use arguments',
  explain: 'turn an error sample into a ranked, step-by-step root-cause chain with a check and a fix per step',
  checkpoint: 'list, inspect or clear the resumable-analysis checkpoints a long deep sweep left behind',
  reports: 'list the reports attached to the active workspace, and re-export one as summary / detailed / raw tiers',
  pipeline: 'run a preset chain of read-only stages (audit-full, release-full or fix-loop), merge them into one overview and attach it',
}

export const WORKSPACE_ACTIONS = [
  'list',
  'create',
  'switch',
  'show',
  'delete',
  'add-report',
  'add-draft',
  'remember',
  'forget',
  'clear',
  'export',
  'sarif',
] as const

export type WorkspaceAction = (typeof WORKSPACE_ACTIONS)[number]