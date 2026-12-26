# TokenTracker Local 离线自解压包

单个 EXE 包含完整的 Windows x64 便携版 ZIP 及每个文件的 SHA-256 清单。安装程序使用 Windows 自带的 .NET Framework，运行 TokenTracker 还需要 WebView2 Runtime。双击后选择本地空目录，解压成功后从该目录运行 TokenTracker.exe。安装程序不会启动应用、联网、请求管理员权限、创建快捷方式、写入启动项或调整已有设置。

升级时先退出旧版及其内置服务，备份程序目录、账本、会话索引及显示设置。请选择新的空目录。若要沿用原安装路径，请先将旧目录改名保留。旧版及新版不能同时写入同一份账本。改动安装路径后需要检查原来的快捷方式和通知钩子。

安装程序没有代码签名。使用前请将整个 EXE 的 SHA-256 与发布方给出的值核对。内置校验用于发现文件损坏，不能证明来源。

## 构建

使用 Windows x64、PowerShell 7.2 或更高版本、.NET Framework 4.8 以及 .NET SDK 8 或更高版本。从仓库根目录运行下列命令。输入必须是已经打包完成的 TokenTracker Windows Local ZIP，输出文件不能已存在。

~~~powershell
$zip = 'dist\TokenTracker-Local-win-x64.zip'
$exe = 'dist\TokenTracker-Local-Setup-win-x64.exe'
& .\scripts\windows-installer\build.ps1 -Archive $zip -Output $exe
~~~

可选参数 -ExpectedSha256 和 -Version 分别校验输入 ZIP 的散列及包内版本号。程序版本取自 EmbeddedServer/tokentracker/package.json。构建脚本在输出目录下新建独立的中间目录，保留图标、版本信息和文件清单。它只从 ZIP 提取资源，不运行压缩包中的程序。脚本使用本机 SDK 中的 Roslyn 编译器和系统框架程序集，无需还原 NuGet 依赖。构建结束前会使用生成的 EXE 自检全部文件。相同工具链和同一输入 ZIP 可重复构建。

## 隔离验证

以下命令只执行安装程序的无界面模式。请指定一个全新的短路径。脚本检查拒绝覆盖现有文件、带空格和中文的路径、逐文件 SHA-256、输出文件总数及重复解压保护。测试目录会保留。

~~~powershell
& .\scripts\windows-installer\verify.ps1 -Archive $zip -Installer $exe -TestDirectory 'C:\TT-check-01'
~~~

## 命令行

- --verify 校验内嵌 ZIP 和所有文件，不解压到磁盘。
- --extract "D:\TokenTrackerLocal" 解压到不存在或为空的本地目录。路径过长、非空目录、链接目录和网络驱动器会被拒绝。
- 返回码 0 表示成功，1 表示校验或解压失败，2 表示参数错误。此程序是图形应用，在 PowerShell 中使用 Start-Process -Wait -PassThru 获取 ExitCode。

若因权限、磁盘或意外中断导致写入失败，请保留原程序并另选空目录重试。程序不会自动删除已写入的部分文件。
