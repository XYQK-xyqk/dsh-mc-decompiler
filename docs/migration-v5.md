# v4 → v5 升级清单

v5.0.0 只做一件事：**按 `docs/migration-v4.md` 的契约移除 v3.x 弃用参数别名，并瘦身工具入参 JSON Schema**。7 个工具名、105 个模式名、`meta.redirectedFrom` 路由机制与报告顶层信封结构不变；内部数据字段与报告形状也不因本版本改名。

## 1. 先改这三个规范名

| 用途 | v5 规范名 | 已移除的旧写法 |
| --- | --- | --- |
| 目标（jar / 项目目录 / 源码树） | `target`；forward/toolkit/workspace 的路径仍用 `root`，workspace `audit-full` 仍用 `jarPath`，bridge 的旧侧仍用 `sourceDir` | `jarPath`、`root`、`sourceDir`、`path`（**仅指它们曾作为 `target` 别名的位置**） |
| 对比目标 | `compareTarget` | `compareWith`、`compareJarPath`、`libraryDir`、forward 的 `right`/`rightPath` |
| 是否落盘 | `write`（`true` 写、`false` 不写） | `dryRun`（反向开关）、`apply`（作为 `write` 通用别名时；forward `pack-optimize` 的 `apply` 仍保留） |

传旧别名会得到 `E_BAD_ARGUMENT`，例如：

```
`jarPath` was removed in v5.0.0. — Use `target` instead of `jarPath`; the v3.x parameter aliases are no longer accepted.
```

规范名和旧别名同时出现也会拒绝，不再做「规范名压过旧名」或 `ignored` 压制。`notes` 仍存在于报告信封中，但不再记录弃用别名迁移提示。

## 2. 按工具对照

| 工具 | v5 移除（schema 键 / 解析层别名） | 明确保留的规范名 / 例外 |
| --- | --- | --- |
| `decompile_mc_mod_jar` | `jarPath` → `target`；`compareWith` → `compareTarget`；解析层同时拒绝 `root`/`sourceDir`/`path`、`compareJarPath`/`libraryDir` 等旧别名 | `target`、`compareTarget`；内部历史字段 `jarPath` 不变 |
| `author_mc_mod_code` | 无（本就没有路径/写盘弃用别名） | schema 不变 |
| `mc_mod_toolkit` | `dryRun` → `write`（反向）；`right`/`compareWith` → `compareTarget`；解析层拒绝 `leftPath`/`rightPath`/`apply` | 保留路径参数 `root`、`changelog` 的 `left`；`left` 仍是规范名，`leftPath` 已移除 |
| `mc_mod_audit` | `jarPath` → `target`；`compareJarPath`/`compareWith` → `compareTarget`；解析层拒绝 `root`/`sourceDir`/`path`、`libraryDir`/`right`/`rightPath` | `target`、`compareTarget` |
| `mc_mod_forward` | `dryRun` → `write`（反向）；`compareWith` → `compareTarget`；解析层拒绝 `right`/`rightPath` | 保留 `root`（路径）与 `target`（loader + MC 版本枚举，**不要**把路径传给 `target`）；`apply` 是 `pack-optimize` 的规范参数，保留；`write` 默认 `false` |
| `mc_mod_bridge` | `root` → `target`；`libraryDir` → `compareTarget`；`dryRun` → `write`（反向） | `target`、`compareTarget`、`write` 默认 `true`；`sourceDir` 是旧侧规范参数，保留 |
| `mc_mod_workspace` | `dryRun` → `write`（反向） | `write` 默认 `true`；保留 `root`、`jarPath`（`audit-full` / 报告类用途）、`path`（`explain`） |

### 常见改写

```diff
- { "mode": "inspect", "jarPath": "mods/a.jar", "iOwnTheRights": true }
+ { "mode": "inspect", "target": "mods/a.jar", "iOwnTheRights": true }

- { "mode": "bytecode-diff", "target": "mods/new.jar", "compareJarPath": "mods/old.jar", "iOwnTheRights": true }
+ { "mode": "bytecode-diff", "target": "mods/new.jar", "compareTarget": "mods/old.jar", "iOwnTheRights": true }

- { "mode": "translate", "root": "D:/repo/mod", "dryRun": false }
+ { "mode": "translate", "root": "D:/repo/mod", "write": true }

- { "mode": "changelog", "root": "D:/repo/mod", "left": "old-src", "right": "new-src", "iUnderstandOriginality": true }
+ { "mode": "changelog", "root": "D:/repo/mod", "left": "old-src", "compareTarget": "new-src", "iUnderstandOriginality": true }

- { "mode": "pipeline", "preset": "audit-full", "target": "mods/a.jar", "iOwnTheRights": true }
+ { "mode": "pipeline", "preset": "audit-full", "jarPath": "mods/a.jar", "iOwnTheRights": true }

- { "mode": "pipeline", "preset": "migration-check", "root": "D:/repo/mod", "dryRun": true }
+ { "mode": "pipeline", "preset": "migration-check", "root": "D:/repo/mod", "write": false }
```

`mc_mod_forward` 的 `pack-optimize` 示例：`{ "mode": "pack-optimize", "root": "D:/repo/mod", "apply": true }`（`apply: true` 仍表示就地写回；不要改成 `write` 后删掉 `apply` 的业务含义）。

## 3. 路由与工作流

跨工具路由仍保留 `meta.redirectedFrom` 与自动参数对齐，但对齐结果改成各目标工具的规范名：

- bridge `version-diff` → forward `api-compat`：`sourceDir` → `compareTarget`，`target`/`compareTarget` → `root`；
- bridge `version-diff` → audit `bytecode-diff`：`sourceDir` → `compareTarget`，`compareTarget`/`target` → `target`；
- toolkit `changelog` → decompile `diff`：`left` → `target`，`compareTarget` → `compareTarget`；
- audit `arch-map` ↔ toolkit `arch`：`target` ↔ `root`。

内置 DAG 预设（`migration-check` / `reverse-inspect` / `security-audit`）与 `pipeline` 内部阶段都只传规范名；`audit-full` 仍用 `jarPath`，`release-full` / `fix-loop` 仍用 `root`。

## 4. Schema 体积（JSON 字节）

| 工具 | v4.8.0 | v5.0.0 | 变化 |
| --- | ---: | ---: | ---: |
| `decompile_mc_mod_jar` | 10498 | 10076 | −422 |
| `author_mc_mod_code` | 2736 | 2736 | 0 |
| `mc_mod_toolkit` | 4643 | 3914 | −729 |
| `mc_mod_audit` | 5375 | 4667 | −708 |
| `mc_mod_forward` | 6238 | 5702 | −536 |
| `mc_mod_bridge` | 3345 | 2429 | −916 |
| `mc_mod_workspace` | 7081 | 6865 | −216 |
| **合计** | **39916** | **36389** | **−3527** |

测量方式：对每个工具导出的 `parameters` 对象执行 `Buffer.byteLength(JSON.stringify(parameters))`。`test/v500-contract.mjs` 断言 7 个工具都不再含被移除别名键，且合计字节数低于 39916、每个受影响工具严格下降。

## 5. 升级后自检

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.json
node scripts/check-mode-registry.mjs
npm test
```

预期：`tsc` 退出码 0；`check-mode-registry` 输出 `105 modes` 与 `routing ok`；全量测试 0 failed（85 套件 / 2452 checks，含新增 `test/v500-contract.mjs` 的 7 项）。

## 6. 边界

- 不删除工具、不删模式、不改 `meta.redirectedFrom` 或信封字段；报告 `notes` 仍存在，只是不再承担弃用别名迁移提示。
- `mc_mod_forward` 的 `root` 与 `target`（loader + MC 版本枚举）并存；`mc_mod_toolkit` 的路径参数 `root` 保留。不要因为名字看似旧别名而删掉它们。
- 内部实现字段（例如 `DecompileToolArgs.jarPath`、`ForwardToolArgs.dryRun`）可能仍供下游使用；外部调用方只按本清单改 schema/解析层接受的键。
