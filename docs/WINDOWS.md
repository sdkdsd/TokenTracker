# TokenTracker Local · Windows x64

## 完整离线安装包

双击 `TokenTracker-Local-Setup-win-x64.exe`，选择本机空目录，完成后运行目录中的 `TokenTracker.exe`。安装包包含下述 ZIP 的全部文件，解压时校验文件哈希。需要 Windows x64、.NET Framework 4.8 和 WebView2 Runtime。程序未签名，请核对 Release 中的 SHA-256。升级前请退出旧版并备份程序和数据，沿用原路径时先将原目录改名保留。

下文的 ZIP 构建完成后，可用 PowerShell 7.2 或更高版本执行 `./scripts/windows-installer/build.ps1 -Archive ./dist/TokenTracker-Local-win-x64.zip -Output ./dist/TokenTracker-Local-Setup-win-x64.exe`。详见 [安装器构建与验证](../scripts/windows-installer/README.md)。

## 从 ZIP 运行

1. 先在旧版托盘中关闭开机启动并退出旧版。旧版仍独立安装时，其启动项和自动更新逻辑不会被本包改写。请不要将两个版本同时指向同一份账本。
2. 核对 ZIP 的 SHA-256，然后将整个压缩包解压到新的固定目录，例如 `C:\Apps\TokenTrackerLocal`。请勿覆盖旧版安装目录或只取出 exe。该本地构建未做代码签名。
3. 使用 Windows 10/11 x64 和 Microsoft Edge WebView2 Runtime。包内含 .NET 8 桌面运行库及 Node.js 24.22.3 x64，无需单独安装 SDK 或 Node。双击 `TokenTracker.exe` 打开用量页。若缺少 WebView2 Runtime，请先安装微软的 Evergreen WebView2 Runtime，再点窗口中的重试。
4. 默认关闭窗口会收起到托盘，左键托盘图标或再次双击程序会恢复窗口。要关闭窗口时一并退出程序和内置服务，请在「设置 → Windows」中开启「关闭窗口时退出」。开启「静默启动」后，手动启动时也会进入托盘，再次双击程序可恢复窗口。右键可立即刷新、切换开机时启动或退出。开机启动通过当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `TokenTracker` 项实现，启动时静默进入托盘。退出会结束该壳启动的服务及其子进程。删除或移动本版前先关闭开机启动并退出。

```powershell
Get-FileHash .\TokenTracker-Local-win-x64.zip -Algorithm SHA256
Expand-Archive .\TokenTracker-Local-win-x64.zip -DestinationPath C:\Apps\TokenTrackerLocal
Start-Process C:\Apps\TokenTrackerLocal\TokenTracker.exe
```

## 本地设置和迁移

- 保留原有工具日志和 `%USERPROFILE%\.tokentracker`，沿用 `tracker\queue.jsonl`、游标和扫描路径。不要把原始会话重复导入，也不需复制整个历史目录。如需保留回退点，请在第一次启动前退出旧版，单独备份账本、游标和本地配置文件。迁移前后在同一时区、日期范围及来源下比较用量，连续刷新两次检查稳定性。
- 保留 `%LOCALAPPDATA%\TokenTracker\WebView2` 及首选本机端口 17680 对应的网页偏好。旧 `native-settings.json` 仅用于读取主题、外观、语言和 Token 单位，新文件 `local-preferences.json` 保存白名单内的显示偏好，包括「设置 → 外观」中的默认统计周期和趋势图视图。静默启动和关闭窗口时退出两个选项默认关闭，保存在同目录的 `window-preferences.json`。发生端口冲突时改用空闲端口，会回填已保存的偏好。无法解析的本地偏好文件不会被覆盖。
- 服务只绑定 `127.0.0.1`。启动时先展示已有账本，同时异步检查 `%USERPROFILE%\.tokentracker\tracker\cursors.json`。确认游标文件不存在时，首次执行完整本地扫描，包含 Codex 的 `archived_sessions`。已有游标或无法访问游标时使用轻量刷新。之后每五分钟做一次轻量扫描。后台扫描会检查归档目录的更新，复用未变目录的文件清单。要立即检查新增归档或更改后的扫描范围，可从托盘手动刷新。托盘每 30 秒读取当天用量，WebView2 收起后尝试休眠。无需账号，无自动更新器。旧版的计划任务、启动项、其他程序的配置和原始日志不在包的清理范围内。
- 启动失败时检查是否解压完整、WebView2 Runtime 是否可用，以及 `%LOCALAPPDATA%\TokenTracker\windows-host.log` 中的错误。程序不会自动下载缺失的应用文件。

### 显示和语言

- 「设置 → 外观」可选择浅色、深色或跟随系统。原本地版的经典控件仍为默认。可选「液态玻璃」使用 WebView2 的 CSS 效果，在强制配色或减少透明效果时回退到普通显示。它没有增加图形运行库或常驻动画，也不需要系统级透明窗口。
- 支持简体中文、繁体中文、日文、韩文、德文、法文和英文。在系统模式下优先使用显示语言。更改语言后托盘菜单与网页均使用对应文案。
- 当浏览器存储空间满时，保存偏好会尝试清除可再生成的网页用量、模型、趋势和热图缓存。不触碰本地账本、原始日志、偏好和卡片顺序。

### 本地用量来源

- 在「设置 → 扫描路径」中填写 Codex 或 Claude Code 的额外配置目录，一行一个。开启「分别统计 Claude Code 配置」后，额外目录会按文件夹名分组，默认目录仍标为 Claude Code。保存后刷新用量。该选项不会复制目录或创建新的会话类型。
- WorkBuddy 和 WorkBuddy AI 分别从用户目录下的 `.workbuddy` 和 `.workbuddy-ai` 自动读取。可用 `WORKBUDDY_HOME` 和 `WORKBUDDY_AI_HOME` 指定已有目录。两者在会话页合并为一个来源选项，用量页保留各自名称。
- 本版读取已有的 `%USERPROFILE%\.tokentracker\tracker\mlx-usage.jsonl` 用量账本，不安装 MLX-LM Python 钩子或其他平台的服务。
- 「设置 → 可选用量来源」中两个开关默认关闭。保存后写入 `%USERPROFILE%\.tokentracker\tracker\local-models.json`。
- 开启「豆包会话与用量」后刷新，读取豆包桌面版任务模式的本地轨迹文件和 IndexedDB 中的用量记录，同时显示会话与用量。默认工作区为 `%LOCALAPPDATA%\Doubao\User Data\Default\.doubao\agent_mode\workspace`。优先采用客户端记录的输入 Token 计数，未记录的部分（包括输出）通过本地轨迹估算。估算值可能与实际计费量不同。
- 如需记录 Ollama，用 Ollama 自身的环境配置将 `OLLAMA_HOST` 设为 `127.0.0.1:11435`。开启「记录 Ollama 用量」并保存，退出并重启 Ollama 和 TokenTracker。客户端继续访问 `127.0.0.1:11434`，由本机内置服务转发给 `127.0.0.1:11435`。启动前请确保两个端口未被其他程序占用。用量记录仅包含时间、模型、接口和 Token 数量，不保存请求和回答文本。未经过代理的请求无法补录。退出 TokenTracker 后代理会停止。要恢复原配置，请关闭此开关，保存并退出，将 Ollama 的端口还原，再重启两个程序。

### 迁移旧版通知钩子（可选）

若以前安装过原版通知钩子，先关掉旧程序，在本版解压目录中打开 PowerShell。下面第一条命令只预览旧启动器位置，不写入文件。确认预览结果后，使用第二条命令让已识别的钩子改为调用本版的本地扫描。

```powershell
.\EmbeddedServer\node.exe .\EmbeddedServer\tokentracker\bin\tracker.js migrate-hooks
.\EmbeddedServer\node.exe .\EmbeddedServer\tokentracker\bin\tracker.js migrate-hooks --apply
```

- 迁移器只替换识别出的基线启动器 `%USERPROFILE%\.tokentracker\tracker\app\bin\tracker.js`，先在同一目录保留逐字节备份 `tracker.js.before-local.bak`。旧运行目录不存在但已识别 `%USERPROFILE%\.tokentracker\bin\notify.cjs` 时，只补写本地启动器，不会复制旧版程序或历史日志。
- 未识别的启动器、通知脚本或冲突备份不会被覆盖。若迁移器报告不支持，请停用原版相关钩子，使用本版托盘扫描。旧钩子和旧版计划任务独立于本程序，迁移器不会移除其他计划任务，也不会改动 Agent 自身的钩子配置。
- 启动器记录解压目录中的绝对路径。移动本版后请在新目录再次预览并加 `--apply` 重新绑定。请勿通过原版再次初始化钩子，以免恢复原版安装逻辑。

## 从源码构建

在源码根目录使用 Node 24、npm、.NET 8 SDK、curl。首次构建需要访问 npm、NuGet、Node 官方下载站和 Node 源码许可证。构建脚本检查内嵌 Node 可执行文件及其许可的固定 SHA-256，使用锁文件还原依赖，打包前重新构建前端。npm 只在暂存目录中安装服务端生产依赖，包内保留 wa-sqlite 同步读取所需的 JavaScript、WASM、清单与许可。构建目录请选短路径，便于 Windows 解压。

```powershell
npm ci --ignore-scripts
npm --prefix dashboard ci
dotnet test TokenTrackerWin.Tests -c Release -p:RestoreLockedMode=true
npm run build:windows
Expand-Archive dist\TokenTracker-Local-win-x64.zip -DestinationPath dist\check
node scripts/verify-windows-package.cjs dist\check
node scripts/test-windows-package.cjs dist\check --bridge
```

输出位于 `dist\TokenTracker-Local-win-x64.zip`，旁边有 `.sha256` 校验文件和 `windows-files.json` 逐文件清单。构建不推送、不发布、不注册启动项。内嵌 Node 服务的自动化检查只用独立的合成用户目录。在 Windows 上直接调用包内的 node.exe，在其他构建机使用本机 Node 执行解压后的同一服务入口。可选的 `--bridge` 使用无头 Edge（其他构建机使用 Chromium）模拟原生消息，验证网页端的设置、主题、导出和退出，不改动注册表。

## 验收边界

云端使用 Linux、.NET SDK 8.0.428、Node 24.22.3 交叉编译。53 项 .NET 测试已通过，覆盖静默启动、关闭退出、语言选择、旧偏好只读迁移、同源与导出校验、首扫策略、端口占用回退、测试服务退出后自动恢复和显式停止。服务进程测试使用合成协议服务，并用测试替身隔离 Windows 作业对象及用户日志。实际内嵌服务另用合成数据验证，首次完整扫描的活动与归档用量为 225 个 Token，其中输出 45 个。新增归档后通过后台轻量刷新检查总量为 275 个，其中输出 55 个，再次轻量刷新和手动重扫应保持一致。以下实际交互仍需在独立 Windows 测试用户下完成。

- 确认双击可见窗口、二次启动激活原窗口，托盘和页面的主题、Token 单位、语言及手动汇率一致。默认关闭再打开，检查滚动位置和筛选状态。切换静默启动和关闭退出后重启，验证直接关闭时托盘图标及内置服务退出。测试高 DPI 与多显示器上的窗口最大化和缩放。
- 在设置中切换开机启动，重新登录验证托盘静默启动。导入合成用量，连续导出两次并确认不会覆盖。验证原生日志目录、SQLite 文件占用以及自定义扫描路径。如需可选用量来源，在独立测试用户下用合成请求验证 Ollama 端口切换与豆包日志发现。
- 测试 17680 被占用时可启动、终止内嵌服务后能自动恢复。托盘退出后检查子进程均已退出。关闭开机启动后移走目录不会留下本版的启动项。
