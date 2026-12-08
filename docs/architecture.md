# 架构说明

## 源码布局

| 位置 | 职责 |
|---|---|
| `engine/core/` | 请求校验、运行锁、任务编排、回执与金币汇总 |
| `engine/game/` | 专用浏览器会话、区服进入、游戏页面适配 |
| `engine/tasks/` | 日常任务实现及注册表 |
| `engine/cli/` | 按注册表运行任务的命令行入口 |
| `desktop/ui/` | 用户设置、运行状态、资源结算 |
| `desktop/worker/` | 桌面 Worker，转发引擎事件 |
| `desktop/src-tauri/` | Tauri 宿主、配置、应用图标、Rust 依赖 |
| `scripts/` | 预览、面板生成、Windows 构建和打包 |
| `tests/` | 模拟适配器、回执、结算与浏览器选取验证 |

## 数据流

Tauri 宿主通过标准输入向随包的 Node Worker 发送 `start` 或 `stop` 消息。Worker 以逐行 JSON 报告连接阶段、任务开始、任务进度、任务结果和本轮结束。引擎校验区服及选项，按注册表顺序运行任务，并结合回执与前后余额结算。

确认尚未发出会改变游戏状态的操作时，任务可返回跳过结果，或将入口、界面及只读数据加载失败标记为 `TaskUnavailableError`。引擎会报告跳过，并在下一项前恢复主城。已发出操作但回执不明、连接断开或主城无法恢复时，结束队列并保留已核实结果。

CLI 共用任务注册表与引擎。面板任务目录由 `scripts/prepare-ui.mjs` 生成，内含注册表和资源名称。游戏状态保存在专用 Chrome/Edge 会话，面板设置由 WebView2 按区服存储。

## 新增日常

1. 在 `engine/tasks/` 声明稳定的 `id`、`name`、`order`、可选 `options` 和 `run(context, settings, progress)`。可能消耗金币时注明 `maySpendGold: true`。
2. 在注册表中加入任务，保持活跃奖励最后执行。检查默认值、校验与面板生成结果。
3. 通过 `context.evaluate` 运行页面逻辑，利用 `outcome` 返回状态、次数、确认过的资源流水和异常。只有可核实的回执计入明确收支。
4. 用模拟测试覆盖边界、失败回执和结算，按 [贡献指南](../CONTRIBUTING.md) 同步文档。

## 打包布局

应用旁的 `engine/` 目录含 `node.exe`、`LICENSE` 和保留源码相对路径的 `engine/`、`desktop/worker/`。Rust 宿主从包内找到 Worker，Worker 通过相对导入加载引擎。安装版的 Tauri 资源映射和便携 ZIP 使用相同目录结构。
