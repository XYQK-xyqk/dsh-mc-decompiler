/**
 * Minimal ambient declarations for the two Harness-provided modules this
 * package consumes at runtime but does not bundle.
 *
 * They are peers: the profile (`~/.dsh/profiles/<name>/node_modules`) resolves
 * them, exactly like `dsh-context7` does. Declaring only the surface we use
 * keeps `tsc` fully offline (no dependency install required to build).
 */

declare module '@deepseek-ai/schemastery' {
  export interface Schema<T = unknown> {
    default(value: T): Schema<T>
    description(text: string): Schema<T>
    min(value: number): Schema<T>
    max(value: number): Schema<T>
    step(value: number): Schema<T>
    role(role: string): Schema<T>
    hidden(): Schema<T>
    required(): Schema<T>
  }

  export interface SchemaStatic {
    object(dict: Record<string, unknown>): Schema<Record<string, unknown>>
    string(): Schema<string>
    number(): Schema<number>
    natural(): Schema<number>
    percent(): Schema<number>
    boolean(): Schema<boolean>
    array(inner: unknown): Schema<unknown[]>
    dict(inner: unknown, key?: unknown): Schema<Record<string, unknown>>
    union(list: readonly unknown[]): Schema<unknown>
    const(value: unknown): Schema<unknown>
    any(): Schema<unknown>
    is<T>(constructor: new (...args: never[]) => T): Schema<T>
  }

  const Schema: SchemaStatic
  export default Schema
}
