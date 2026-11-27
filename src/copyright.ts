/**
 * Copyright guard.
 *
 * Decompiling a jar you do not own is a copyright problem, not a technical
 * one. This file holds the notices used in three places so they cannot drift
 * apart:
 *
 *   1. the tool description (what the model reads before choosing to call it),
 *   2. the `iOwnTheRights` gate (what happens when the flag is absent/false),
 *   3. every successful report (`copyrightNotice`) and the system-prompt
 *      section installed by `index.ts`.
 */

/** Short form: the reminder planted in the agent's system prompt. */
export const COPYRIGHT_REMINDER =
  'The decompile_mc_mod_jar tool may only be used on Minecraft mods that the user wrote themselves, ' +
  'or that they are explicitly licensed to study. Before calling it, state the copyright risk to the user ' +
  'and obtain their confirmation that they own the jar; then pass iOwnTheRights: true. ' +
  'Never use it on third-party closed-source mods, never redistribute decompiled sources, and respect the ' +
  'mod\'s own licence (MIT/ARR/etc.).'

/**
 * The built-in report notice: the text every report carries unless the plugin
 * setting `copyrightNotice` replaces it.
 */
export const DEFAULT_COPYRIGHT_NOTICE =
  '⚠️ 版权提示：本工具仅允许用于反编译你自己编写、或你已获得作者明确授权（或相应开源许可证允许）的 Minecraft 模组。' +
  '禁止对他人闭源模组进行逆向、破解、盗版分发；未经许可的反编译可能违反《著作权法》及模组作者的 EULA/开源协议。' +
  '反编译产物仅可用于个人学习与研究，不得重新分发已声明 All Rights Reserved 的代码。' +
  '你已通过 iOwnTheRights=true 声明拥有该 jar 的完整版权或合法授权。'

/**
 * Full notice embedded in every report.
 *
 * Declared as `let` on purpose: the plugin setting `copyrightNotice` lets a
 * team carrying a different legal notice (another jurisdiction, a corporate
 * policy, an extra licence clause) replace the wording without forking the
 * plugin. `setCopyrightNotice` runs once at startup, before any tool is
 * registered, and every importer reads the live ESM binding — so the constant
 * stays a plain value at each call site while the text becomes configurable.
 */
export let COPYRIGHT_NOTICE = DEFAULT_COPYRIGHT_NOTICE

/** Replace the report notice; blank (or whitespace) restores the built-in text. */
export function setCopyrightNotice(text: string | undefined): void {
  const trimmed = (text ?? '').trim()
  COPYRIGHT_NOTICE = trimmed === '' ? DEFAULT_COPYRIGHT_NOTICE : trimmed
}

/** The notice currently in force (what a report will carry). */
export function currentCopyrightNotice(): string {
  return COPYRIGHT_NOTICE
}

/** Refusal text returned when the gate is not satisfied. */
export const OWNERSHIP_DENIED_MESSAGE =
  '拒绝执行（E_OWNERSHIP_NOT_CONFIRMED）：反编译前必须先确认版权归属。' +
  '请向用户明确说明：本工具只允许反编译【用户自己拥有完整版权】或【已获授权 / 许可证允许】的模组 jar；' +
  '禁止逆向他人闭源模组。用户确认后，再次调用本工具并传入 iOwnTheRights: true。'

/** Notice for the maintenance toolkit: it rewrites the user's own project files. */
export const TOOLKIT_NOTICE =
  '⚠️ 原创提示：工具集只在你自己的工程里做迁移、格式化、资产生成与检查，不会从他人的 jar 中复制代码。' +
  '迁移与格式化会直接改写源文件（默认 dryRun / apply=false 时只出补丁），请先提交或备份；' +
  '生成的资产、配方与测试都是可编译的起点，需要你在本地 IDE 中核对。'

/** Notice for the authoring module: generated code is new work, not copied code. */
export const AUTHORING_NOTICE =
  '⚠️ 原创提示：撰写模块只生成新的示例代码与工程骨架，不会从他人的 jar 中复制代码。' +
  '请确保生成的内容属于你自己的原创作品；参考第三方项目时遵守其开源许可证，' +
  '不要重新分发他人的模组或源码。生成代码仅是可编译的起点，需在本地 IDE 中检查并按目标版本调整。'
