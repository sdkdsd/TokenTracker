# TokenTracker Local · Windows x64

## 从 ZIP 运行

1. 先在旧版托盘中关闭开机启动并退出旧版。旧版仍独立安装时，其启动项和自动更新逻辑不会被本包改写。请不要将两个版本同时指向同一份账本。
2. 核对 ZIP 的 SHA-256，然后将整个压缩包解压到新的固定目录，例如 `C:\Apps\TokenTrackerLocal`。请勿覆盖旧版安装目录或只取出 exe。该本地构建未做代码签名。
3. 使用 Windows 10/11 x64 和 Microsoft Edge WebView2 Runtime。包内含 .NET 8 桌面运行库及 Node.js 24.22.3 x64，无需单独安装 SDK 或 Node。双击 `TokenTracker.exe` 打开用量页。若缺少 WebView2 Runtime，请先安装微软的 Evergreen WebView2 Runtime，再点窗口中的重试。
4. 关闭窗口会收起到托盘，左键托盘图标或再次双击程序会恢复窗口。右键可立即刷新、切换开机时启动或退出。开机启动通过当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `TokenTracker` 项实现，启动时静默进入托盘。退出会结束该壳启动的服务及其子进程。删除或移动本版前先关闭开机启动并退出。

```powershell
Get-FileHash .\TokenTracker-Local-win-x64.zip -Algorithm SHA256
Expand-Archive .\TokenTracker-Local-win-x64.zip -DestinationPath C:\Apps\TokenTrackerLocal
Start-Process C:\Apps\TokenTrackerLocal\TokenTracker.exe
```

## 本地设置和迁移

- 保留原有工具日志和 `%USERPROFILE%\.tokentracker`，沿用 `tracker\queue.jsonl`、游标和扫描路径。不要把原始会话重复导入，也不需复制整个历史目录。如需保留回退点，请在第一次启动前退出旧版，单独备份账本、游标和本地配置文件。迁移前后在同一时区、日期范围及来源下比较用量，连续刷新两次检查稳定性。
- 保留 `%LOCALAPPDATA%\TokenTracker\WebView2` 及首选本机端口 17680 对应的网页偏好。旧 `native-settings.json` 仅用于读取主题、语言和 Token 单位，新文件 `local-preferences.json` 保存白名单内的显示偏好。发生端口冲突时改用空闲端口，会回填已保存的偏好。无法解析的本地偏好文件不会被覆盖。
- 服务只绑定 `127.0.0.1`。启动时先展示已有账本，同时异步检查 `%USERPROFILE%\.tokentracker\tracker\cursors.json`。确认游标文件不存在时，首次执行完整本地扫描，包含 Codex 的 `archived_sessions`。已有游标或无法访问游标时使用轻量刷新。之后每五分钟做一次轻量扫描。新加入归档或更改扫描范围后请用手动刷新执行完整本地扫描。托盘每 30 秒读取当天用量，WebView2 收起后尝试休眠。无需账号，无自动更新器。旧版的计划任务、启动项、其他程序的配置和原始日志不在包的清理范围内。
- 启动失败时检查是否解压完整、WebView2 Runtime 是否可用，以及 `%LOCALAPPDATA%\TokenTracker\windows-host.log` 中的错误。程序不会自动下载缺失的应用文件。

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

云端使用 Linux、.NET SDK 8.0.428、Node 24.22.3 交叉编译。43 项 .NET 测试已通过，覆盖旧偏好只读迁移、同源与导出校验、首扫策略、端口占用回退、测试服务退出后自动恢复和显式停止。服务进程测试使用合成协议服务，并用测试替身隔离 Windows 作业对象及用户日志。实际内嵌服务另用合成数据验证，活动与归档合计 225 个 Token，其中输出 45 个，首次完整扫描、定时轻量刷新、手动重扫保持一致。以下实际交互仍需在独立 Windows 测试用户下完成。

- 确认双击可见窗口、二次启动激活原窗口，托盘和页面的主题、Token 单位、语言及手动汇率一致。关闭窗口再打开，检查滚动位置和筛选状态。
- 在设置中切换开机启动，重新登录验证托盘静默启动。导入合成用量，连续导出两次并确认不会覆盖。验证原生日志目录、SQLite 文件占用以及自定义扫描路径。
- 测试 17680 被占用时可启动、终止内嵌服务后能自动恢复。托盘退出后检查子进程均已退出。关闭开机启动后移走目录不会留下本版的启动项。
