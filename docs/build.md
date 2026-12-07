# Windows x64 构建指南

## 1. 准备环境

| 依赖 | 安装及检查 |
|---|---|
| Windows x64、PowerShell | Windows PowerShell 5.1 或 PowerShell 7。用 `$PSVersionTable.PSVersion` 确认 |
| Node.js 24 x64 和 npm | 从 [Node.js](https://nodejs.org/en/download) 安装，确认 `node --version` 和 `npm.cmd --version`。目前验证版本为 Node 24.20.0 |
| Rust/Cargo MSVC | 用 [rustup](https://rustup.rs/) 安装，运行 `rustup target add x86_64-pc-windows-msvc`。使用包含此目标的工具链，本机固定版本为 1.100.1 |
| Visual Studio C++ Build Tools 和 Windows SDK | 在 Visual Studio Installer 选择「使用 C++ 的桌面开发」，包含 x64 MSVC 工具和 Windows SDK。本机验证为 MSVC 14.44 与 SDK 10.0.26100.0 |
| NSIS 和 Tauri 插件 | 可选安装或解压 [NSIS](https://nsis.sourceforge.io/Download)，本机验证为 3.13。未指定时 Tauri 可获取工具，插件缓存通常位于 `%LOCALAPPDATA%\tauri\NSIS-plugins` |
| WebView2、Chrome 或 Edge | WebView2 用于面板，Chrome/Edge 用于游戏会话。便携版依赖系统 WebView2，安装版配置了在线引导安装 |

普通机器可使用系统工具链。构建脚本优先使用工程内可用的固定环境，再从 PATH 或 Visual Studio Installer 查找。已有本地 MSVC 安装保留在 `.build/vs/`，新放置的本地工具可用 `.build/toolchain/vs/`。固定 Rust 解压目录放在 `.build/toolchain/rust-dist/`，NSIS 放在 `.build/toolchain/nsis-3.13/`。可选 Cargo 缓存使用 `.build/cache/cargo/`。这些目录均由 Git 忽略。

另外从 Node.js 官方页面下载同版本的 Windows x64 ZIP，核对官方校验和。取其中的 `node.exe` 和 `LICENSE`，放进 `.build/runtime/node-win-x64/`。这是打包用的运行时，桌面 npm 构建使用 PATH 上的 Node。

## 2. 安装依赖与验证

在仓库根目录运行：

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop test
node engine/cli/run-all.mjs --list
npm.cmd --prefix desktop run preview
```

预览命令会输出本地 URL。打开它可检查任务选项、模拟执行与停止。测试和模拟预览使用本机模拟数据。桌面前端构建时由 `scripts/prepare-ui.mjs` 生成。

## 3. 打包

使用本机 Windows 桌面用户环境，可复用 Tauri 插件缓存。Codex 若运行在沙盒，首次构建即按会话权限请求在桌面环境执行。

发新版本时，只修改 `desktop/src-tauri/tauri.conf.json` 的 `version`。构建入口会先同步 npm、Cargo、对应的锁文件和 [随包使用说明](使用说明.txt) 标题。若只想同步文件，运行 `node scripts/check-repository.mjs --sync-version`。构建后检查 `git diff`，把同步结果和版本配置一起提交。发布说明继续在 `CHANGELOG.md` 维护。

临时验证应指定工程外目录：

```powershell
$run = Join-Path (Split-Path (Get-Location).Path -Parent) (
    'temp/wly-dispatch/build-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
)
.\scripts\windows\build.ps1 -OutputDirectory (Join-Path $run 'out') -TemporaryDirectory (Join-Path $run 'stage')
```

加 `-SkipInstaller` 只构建便携 ZIP。正式发布运行 `.\scripts\windows\build.ps1`，默认生成到 `releases/v<版本>/`，同名产物已存在时脚本停止。临时目录用于暂存与验证，Cargo 默认输出到 `.build/target/`。

## 4. 验收和发布

- 运行 `node scripts/check-repository.mjs` 检查各处版本是否一致。将待发布变更登记到 [CHANGELOG](../CHANGELOG.md)。
- 完整解压 ZIP，确认桌面 EXE、使用说明和 `engine/`。从解压目录运行：

  ```powershell
  .\engine\node.exe .\engine\desktop\worker\desktop-worker.mjs --catalog
  ```

  核对任务目录及顺序，再启动便携程序检查界面。安装版需另行验证安装和卸载。实机测试按 [AGENTS.md](../AGENTS.md) 约定授权。
- 以审核后的提交建立版本标签，再将正式安装包和 ZIP 作为 GitHub Release 附件上传。当前只发布 Windows x64，历史 ARM64 仅保留归档。

## 5. 常见故障

- **NSIS 插件下载失败**：Tauri 查找不到当前用户的插件缓存时会尝试下载。先确认是否在桌面用户环境以及缓存目录是否可访问。
- **PowerShell 5.1 找不到 `ZipArchiveMode`**：项目打包脚本显式加载 `System.IO.Compression` 和 `System.IO.Compression.FileSystem`。若旧脚本报该错误，改用仓库当前入口。
- **找不到包内模块**：完整解压 ZIP，确认相对目录保留。打包或移动源码后应重新执行包内 `--catalog` 检查。
