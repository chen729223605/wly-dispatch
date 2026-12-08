# AI 协作约定

开工先读 [仓库方案](docs/repository-plan.md)、[架构说明](docs/architecture.md) 和 [构建指南](docs/build.md)。涉及任务选项、资源或停止行为时查阅 [用户指南](README.md#首次使用)。

## 修改入口

- `engine/tasks/task-registry.mjs` 是任务 ID、顺序、选项和默认值的来源。领取活跃奖励排在最后。新增任务遵循架构说明中的接口，可能消耗金币时标记 `maySpendGold`。
- `desktop/ui/` 是面板源码，`scripts/prepare-ui.mjs` 生成 `desktop/src-tauri/ui-dist/`。派生文件通过生成脚本更新。
- 桌面 Worker 入口为 `desktop/worker/desktop-worker.mjs`。调整导入或路径时同时核对 Rust 宿主、安装版资源和便携 ZIP。
- Windows x64 是当前构建目标。历史 ARM64 包保留归档。

## 运行和验证

- 通常运行 `npm --prefix desktop test` 和 `node engine/cli/run-all.mjs --list`。面板模拟预览使用 `npm --prefix desktop run preview`。
- 仅在用户明确要求时连接真实游戏。金币支出实测需要明确预算。遇到超时先核实游戏状态再重试，按回执与前后余额核对，未核实的部分应明确标注。
- 用户要求代跑真实日常时，从桌面助手面板选择区服、确认已保存的设置并点击「开始运行」，让用户能看到进度和使用停止按钮。CLI 和直接调用 Worker 保留给模拟测试和排查。
- 不读取、复制或覆盖用户登录资料来调试。用户配置、游戏客户端抓取物和未脱敏日志留在 Git 外。
- Windows 构建和打包默认在桌面用户环境执行。若当前会话启用了沙盒，按会话权限流程从第一次构建就请求在沙盒外运行。
- 临时日志、截图及安装包放在 `../temp/wly-dispatch/<任务>-<时间戳>/`，临时打包显式指定输出和暂存目录。正式产物放入 `releases/v<版本>/`。核对已发布版本，避免覆盖。保留 `.build/` 中仍在使用的本地工具和缓存。

## 交付

用户可见行为同步更新用户指南和 `CHANGELOG.md`。模块结构、构建流程和协作约定变化时，同步更新相关指南及 [仓库方案修订记录](docs/repository-plan.md#修订记录)。交付说明写明验证命令、结果和未验证范围。GitHub 发布和正式附件上传需经项目所有者确认。
