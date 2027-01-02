# 从零构建 Windows x64 版

这份指南适合第一次下载 wly-dispatch 源码的人。完成后，你会得到一个 **Windows x64 安装包**和一个**便携 ZIP**。第一次构建需要联网，下载依赖和编译都可能耗时。建议使用 Windows 11 x64，在桌面上打开 PowerShell 操作。

如果只是想使用助手，可以直接下载已有安装包或便携 ZIP。只有从源码做出新安装包时，才需要安装 Node.js、Rust 和 Visual Studio C++ Build Tools。

## 1. 下载源码，找到项目根目录

1. 登录有仓库访问权限的 GitHub 账号，打开 [wly-dispatch 项目](https://github.com/chen729223605/wly-dispatch)。
2. 只想构建一次，可以选择 **Code → Download ZIP**，下载后在资源管理器中右键选择 **全部解压缩**。建议解压到你的文档目录。要构建某个已发布版本，可从对应 Release 下载 **Source code (zip)**。
3. 打开解压出来的项目目录，确认这一层直接包含 `README.md`、`desktop`、`engine` 和 `scripts`。在资源管理器地址栏输入 `powershell` 并按回车，即可在这个目录打开 Windows PowerShell。用 PowerShell 7 也可以。

如果要长期更新代码、提交改动或给版本打标签，请先从 [Git for Windows](https://git-scm.com/install/windows) 下载并安装 Git，保留安装向导的默认选项。重开 PowerShell，在你希望存放项目的目录执行：

```powershell
git --version
git clone https://github.com/chen729223605/wly-dispatch.git
cd wly-dispatch
```

私有仓库在首次克隆时可能提示登录。后续命令都在包含 `README.md` 的项目根目录执行。

如需使用 PowerShell 7，可从现有 PowerShell 运行 `winget install --id Microsoft.PowerShell --exact --source winget`，或下载微软提供的 Windows x64 MSI。装好后，在开始菜单打开 **PowerShell 7**，或运行 `pwsh`。直接使用 Windows 自带的 PowerShell 5.1 也可以。 [PowerShell 官方安装步骤](https://learn.microsoft.com/en-us/powershell/scripting/install/install-powershell-on-windows)

## 2. 安装编译工具

### 2.1 安装 Node.js 24 x64

Node.js 用来运行构建脚本，npm 用来下载项目的 JavaScript 依赖，两者随同一个安装包提供。

1. 打开 [Node.js 下载页](https://nodejs.org/en/download)。切换到 **24.x**，选择 **Windows**、**x64**。
2. 下载 **Windows Installer (.msi)**，双击运行。保留默认安装选项，包括 npm 和将 Node 加入 PATH。安装程序若附带可选的原生模块工具，本项目会在下一步单独安装所需的 C++ 工具。
3. 关闭旧 PowerShell，重新打开后运行：

   ```powershell
   node --version
   npm.cmd --version
   ```

   第一条应显示 `v24.` 开头的版本，第二条应显示 npm 的版本号。后面的命令使用 `npm.cmd`，在 Windows PowerShell 和 PowerShell 7 中都能运行。

### 2.2 安装 Visual Studio C++ Build Tools 和 Windows SDK

这一步提供 Windows 编译器、链接器和系统库。它们由微软安装程序装在 Windows 上，构建脚本会自动找。已有 Visual Studio 的人可以打开 **Visual Studio Installer**，选中现有安装并点 **修改**。

1. 打开 [Visual Studio 下载页](https://visualstudio.microsoft.com/downloads/)，找到 **Build Tools for Visual Studio** 并下载。只安装 Build Tools 就够用。
2. 打开下载的安装程序。在 **工作负载** 页勾选 **使用 C++ 的桌面开发**（Desktop development with C++）。
3. 在右侧安装详细信息中确认包含 **MSVC C++ x64/x86 生成工具**以及至少一个 **Windows 10 SDK** 或 **Windows 11 SDK**。点击 **安装**，等待完成。安装器提示重启时，重启后继续。
4. 想验证时，从开始菜单打开 **x64 Native Tools Command Prompt for VS**，输入 `where cl.exe`。正常会显示 Visual Studio 安装目录里的编译器路径。正式构建可以继续用之前的 PowerShell，脚本会自行加载这套 x64 环境。 [微软 C++ 工具安装说明](https://learn.microsoft.com/en-us/cpp/build/vscpp-step-0-installation)

### 2.3 安装 Rust 和 Cargo

Rust 用来编译桌面程序，Cargo 用来下载 Rust 依赖和发起编译。Rust 官方的安装工具叫 rustup。

1. 打开 [Rust 安装页](https://rust-lang.org/tools/install/)，下载 Windows **x64** 的 `rustup-init.exe` 并运行。
2. 已装好上一步的 C++ 工具后，选择默认安装继续。首次安装会下载 Rust 和 Cargo。
3. 关闭旧终端，在项目根目录重新打开 PowerShell：

   ```powershell
   rustup target add x86_64-pc-windows-msvc
   rustc --version
   cargo --version
   rustup target list --installed
   ```

   最后一条应包含 `x86_64-pc-windows-msvc`。如果你以前安装的是 GNU 工具链，可以在本项目目录改用 Windows MSVC 工具链：

   ```powershell
   rustup toolchain install stable-x86_64-pc-windows-msvc
   rustup override set stable-x86_64-pc-windows-msvc
   ```

### 版本必须一模一样吗？

| 项目 | 第一次怎么选 |
|---|---|
| Windows 和编译目标 | 本指南使用 Windows x64，Rust 目标选 `x86_64-pc-windows-msvc`。 |
| Node.js | 选 **24.x x64**。项目在 **24.20.0** 上完成过构建验证，脚本没有锁死补丁版本。建议打包用的 Node ZIP 与已安装的 Node 版本一致。 |
| Rust、MSVC、Windows SDK | 先用 rustup 的稳定 MSVC 工具链和 Visual Studio Installer 提供的 x64 C++ 工具及 SDK。本项目曾用 **Rust 1.100.1、MSVC 14.44、SDK 10.0.26100.0** 完整打包，这些是验证记录。若 Cargo 提示编译器太旧，先更新稳定 Rust。 |
| npm 与 Cargo 项目依赖 | 仓库中已有锁文件，按下文的命令让工具恢复依赖及对应的 Tauri CLI。 |
| NSIS、Tauri 插件和 WebView2 | 按下文安装或由构建工具处理。首次构建时无需手选它们的具体版本。 |

## 3. 判断要不要安装 WebView2 和浏览器

**WebView2 Runtime 用来显示助手的桌面界面**。Windows 11 通常已有。图形界面启动失败并提示缺少 WebView2 时，再按下面说明补装。

| 你要做什么 | 需要怎样处理 |
|---|---|
| 只编译、打包或运行模拟测试 | 先构建，缺少 WebView2 不妨碍先完成这些步骤。 |
| 在这台电脑上运行助手，系统已有 WebView2 Runtime | 直接启动，无需重复安装。 |
| 运行正式安装包，系统缺 WebView2，电脑能联网 | 本项目的安装包会尝试下载并安装 WebView2。 |
| 运行便携 ZIP，系统缺 WebView2 | 先手动安装 WebView2，再启动解压后的 EXE。 |
| 运行它的电脑不能联网，且系统缺 WebView2 | 在有网电脑下载 **Evergreen Standalone Installer → x64**，拷过去运行。 |

可以在 **设置 → 应用 → 已安装的应用** 里搜索 **Microsoft Edge WebView2 Runtime**。如果列表中找不到，可复制这段命令检查。输出正常版本号即表示已安装。 [微软的 WebView2 检测说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution#detect-if-a-webview2-runtime-is-already-installed)

```powershell
$id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
Get-ItemPropertyValue -Name pv -ErrorAction SilentlyContinue -LiteralPath @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$id"
    "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$id"
)
```

手动安装时，打开 [微软 WebView2 下载页](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section)。有网时选择 **Evergreen Bootstrapper → Download**，双击下载的安装程序。离线时选 **Evergreen Standalone Installer → x64**。安装后重新打开助手。

**Chrome 或 Edge 浏览器**用来打开游戏页面。只构建或模拟测试时不用另装。要使用真实游戏，电脑上有 Edge 就够用，也可以从 [Chrome 官网](https://www.google.com/chrome/) 下载并运行安装程序。浏览器与 WebView2 的用途各自独立。

## 4. 准备随安装包分发的 Node.js

第 2 步装的 Node.js 供你的电脑构建使用。助手发布后也会用 Node.js 执行任务，所以打包脚本需要另一份可随包分发的 `node.exe` 和许可证。接收安装包的人可以直接用包里的 Node.js。

1. 回到 [Node.js 下载页](https://nodejs.org/en/download)，选与 `node --version` 相同的版本，下载 **Windows x64 的 Standalone Binary (.zip)**。也可以在 [Node.js 官方归档](https://nodejs.org/dist/) 找到对应版本的 `node-v24.x.y-win-x64.zip`。
2. 若通过归档下载，可在同一版本目录下载 `SHASUMS256.txt`。用 PowerShell 的 `Get-FileHash -Algorithm SHA256 -LiteralPath '下载的ZIP完整路径'`，确认输出等于该 ZIP 对应的哈希。
3. 在项目根目录创建目标目录：

   ```powershell
   New-Item -ItemType Directory -Force '.build/runtime/node-win-x64'
   ```

4. 完整解压 Node ZIP，把解压目录里的 **`node.exe`** 和 **`LICENSE`** 复制到刚创建的目录。两份文件要直接位于 `.build/runtime/node-win-x64/` 下面。
5. 检查文件及版本：

   ```powershell
   Get-Item .\.build\runtime\node-win-x64\node.exe, .\.build\runtime\node-win-x64\LICENSE
   .\.build\runtime\node-win-x64\node.exe --version
   ```

## 5. 下载项目依赖，先跑一次测试

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop test
node engine/cli/run-all.mjs --list
```

第一条安装项目锁定的 JavaScript 依赖，包括 **Tauri CLI**。它是项目用来驱动编译和打包的工具，无需另行全局安装。Rust 依赖会在首次构建时由 Cargo 下载。后两条分别运行模拟测试、列出任务。想先看模拟界面时，运行 `npm.cmd --prefix desktop run preview`，在浏览器打开输出的网址，按 `Ctrl+C` 结束预览。

## 6. 构建安装包和便携 ZIP

### 正式打包

保持网络连接，在项目根目录运行：

```powershell
.\scripts\windows\build.ps1
```

构建完成后，在 `releases/v<版本>/` 找到以 **安装.exe** 和 **便携.zip** 结尾的两个文件。已有同名产物时，脚本会停止并保留现有文件。编译缓存默认留在 `.build/target/`。

### 仅做临时构建验证

如果只是想验证这台电脑能否成功打包，在项目根目录逐行执行：

```powershell
$run = Join-Path (Split-Path (Get-Location).Path -Parent) (
    'temp/wly-dispatch/build-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
)
.\scripts\windows\build.ps1 -OutputDirectory (Join-Path $run 'out') -TemporaryDirectory (Join-Path $run 'stage')
Get-ChildItem -LiteralPath (Join-Path $run 'out')
```

临时包放在工程外的 `$run/out`，暂存文件放在 `$run/stage`。如果只想验证便携 ZIP，在构建命令末尾加 `-SkipInstaller`。

### NSIS 和 Tauri 插件需要我安装吗？

一般先执行上面的构建命令即可。**NSIS** 是把桌面程序做成 Windows 安装 EXE 的工具。**`nsis_tauri_utils`** 是 Tauri 生成安装包时使用的 NSIS 插件。首次制作安装包时，Tauri 会获取缺少的工具和插件，后续构建可以复用缓存。仅构建便携 ZIP 时用 `-SkipInstaller` 跳过 NSIS 阶段。 [Tauri 的 Windows 打包指南](https://v2.tauri.app/distribute/windows-installer/)

- **日志提到 `Downloading ...nsis_tauri_utils...`**：这是首次下载插件。先让下载完成。如果下载报错，在能访问 GitHub 的桌面 PowerShell 中重试。Tauri 的插件缓存通常在 `%LOCALAPPDATA%\tauri\NSIS-plugins`，无需在项目里创建同名目录。Codex 若运行在沙盒，按项目约定从第一次构建就申请在本机桌面环境运行。
- **日志明确说 NSIS 或 `makensis.exe` 不可用**：可以从 [NSIS 下载页](https://nsis.sourceforge.io/Download) 下载 NSIS 3.x 安装程序并安装。用资源管理器找到安装目录下的 `makensis.exe`，然后在当前 PowerShell 设置 `NSIS_PATH` 为**包含该文件的目录**。例如，实际安装目录为 `C:\Program Files (x86)\NSIS` 时：

  ```powershell
  $env:NSIS_PATH = 'C:\Program Files (x86)\NSIS'
  & (Join-Path $env:NSIS_PATH 'makensis.exe') /VERSION
  ```

  确认显示版本号，再在同一个 PowerShell 里重新构建。手动安装 NSIS 后，Tauri 仍会处理自己的插件下载。

### 构建遇到其他错误

- **出现 `C:\Program` 无法识别的提示**：检查 `scripts/windows/build.ps1` 是否通过 `call` 调用加引号的 `vcvars64.bat`，以兼容含空格的 Visual Studio 安装路径。
- **找不到 `node`、`npm.cmd` 或 `cargo`**：安装完工具后重新打开 PowerShell，再运行上面的版本检查。
- **提示没有 x64 MSVC 或 Windows SDK**：打开 Visual Studio Installer 的 **修改**，确认安装了 x64/x86 生成工具和 Windows SDK，再重开终端。
- **提示禁止运行 PowerShell 脚本**：先确认源码来自本仓库。在个人电脑上，若 `Get-ExecutionPolicy` 显示 `Restricted`，可在当前窗口运行 `Set-ExecutionPolicy -Scope Process RemoteSigned`。若报错仍指向下载 ZIP 带来的文件阻止，可改用 `git clone`，或运行 `Unblock-File -LiteralPath '.\scripts\windows\build.ps1', '.\scripts\windows\package.ps1'`，然后在同一窗口重试构建。公司电脑若有组织策略，按管理员要求处理。
- **提示缺少 `.build/runtime/node-win-x64/node.exe` 或 `LICENSE`**：按第 4 步复制，检查是否多套了一层 Node 解压目录。
- **Windows PowerShell 5.1 报 `ZipArchiveMode` 不存在**：使用本仓库当前的 `scripts/windows/build.ps1`；旧版打包脚本遇到过此问题。

## 7. 检查构建结果

1. 完整解压便携 ZIP。确认同一层有桌面 EXE 和 `engine/` 文件夹。使用方法见 [README](../README.md#首次使用)。
2. 在解压目录打开 PowerShell，执行以下命令。输出是包内任务目录，能看到任务列表即表明随包 Node 和模块能加载。

   ```powershell
   .\engine\node.exe .\engine\desktop\worker\desktop-worker.mjs --catalog
   ```

3. 双击解压后的桌面 EXE，确认界面可以打开并显示任务列表。若提示缺 WebView2，回到第 3 步。测试安装包时，另行验证安装及卸载。需要连接真实游戏时，先完成模拟验证，具体要求见 [运行和验证约定](../AGENTS.md#运行和验证)。

## 8. 维护者才需要做的事

- **发新版本**：只修改 `desktop/src-tauri/tauri.conf.json` 的 `version`。构建会同步 npm、Cargo 及对应的锁文件。也可单独运行 `node scripts/check-repository.mjs --sync-version`。构建后检查 `git diff` 并把同步文件纳入同一提交，在 [CHANGELOG](../CHANGELOG.md) 填写发布说明。使用 Git 克隆时，可运行 `node scripts/check-repository.mjs` 检查版本和跟踪清单。
### 上传 GitHub Release

发布包是 Release 附件，不是源码。`releases/v<版本>/` 中的 EXE 和 ZIP 只保留在本地，不要 `git add`、提交或推送到源码分支；源码提交和版本标签只包含源码、测试与文档。发布前用 `git ls-tree -r <标签> -- releases/` 确认标签树中没有发布包。

GitHub CLI 在 Windows 上传中文文件名时可能把名称转换成 `-v<版本>-x64-.exe` 或 `.zip`，所以先复制为英文名再上传，保留本地原始文件名和构建产物：

```powershell
$release = (Resolve-Path '.\releases\v1.3.12').Path
Copy-Item (Join-Path $release '卧龙吟日常助手-v1.3.12-x64-安装.exe') (Join-Path $release 'wly-dispatch-v1.3.12-x64-setup.exe')
Copy-Item (Join-Path $release '卧龙吟日常助手-v1.3.12-x64-便携.zip') (Join-Path $release 'wly-dispatch-v1.3.12-x64-portable.zip')
gh release create v1.3.12 `
  (Join-Path $release 'wly-dispatch-v1.3.12-x64-setup.exe') `
  (Join-Path $release 'wly-dispatch-v1.3.12-x64-portable.zip') `
  --title '卧龙吟日常助手 v1.3.12' --notes-file (Join-Path $release 'release-notes.md')
```

将示例中的版本替换为本次版本。上传完成后检查 `gh release view <标签> --json tagName,url,isDraft,assets`：确认标签正确、`isDraft` 为 `false`、两个英文附件名和文件大小正确，并将 `assets[].digest` 与本地 SHA-256 对照：`Get-FileHash -Algorithm SHA256 (Join-Path $release 'wly-dispatch-v1.3.12-x64-setup.exe'), (Join-Path $release 'wly-dispatch-v1.3.12-x64-portable.zip')`。上传可能耗时数分钟；等待命令结束后再检查，不要因为暂时没有附件而重复创建 Release。最后确认 `git status` 干净，发布包未进入源码提交。

[GitHub Release 操作说明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository#creating-a-release)
- **旧的本机工具目录**：`.build/vs/` 是原开发机曾放置的一套 Visual Studio 组件。脚本保留查找这个旧路径的能力，首次下载源码的人按第 2 步用微软安装程序安装即可。类似的 `.build/toolchain/`、`.build/cache/` 是本地固定工具或缓存的可选位置。它们都由 Git 忽略，按本指南操作时只需手动准备第 4 步的运行时目录。
