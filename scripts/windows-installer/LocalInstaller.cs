// Single-file offline extractor for the portable Windows Local distribution.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace TokenTracker.LocalInstaller
{
    internal static class Package
    {
        private static readonly Regex Device = new Regex(
            @"^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])(?:\.|$)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        internal static string Version
        {
            get { return Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>().InformationalVersion; }
        }

        private static Stream Resource(string name)
        {
            Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream == null) throw new InvalidDataException("缺少安装资源。请重新获取完整安装包。");
            return stream;
        }

        private static string Hex(byte[] bytes)
        {
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        }

        private static string ValidatePath(string path)
        {
            if (String.IsNullOrWhiteSpace(path) || Path.IsPathRooted(path) || path.Contains("\\"))
                throw new InvalidDataException("压缩包内含不安全的路径。");
            foreach (string part in path.Split('/'))
            {
                if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                    part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Device.IsMatch(part))
                    throw new InvalidDataException("压缩包内含无效文件名。");
            }
            return path.Replace('/', Path.DirectorySeparatorChar);
        }

        private static void CheckParents(string name)
        {
            for (DirectoryInfo dir = new DirectoryInfo(name); dir != null; dir = dir.Parent)
                if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("目标路径包含目录链接。请另选普通的本地文件夹。");
        }

        private static string Destination(string folder)
        {
            if (String.IsNullOrWhiteSpace(folder) || !Regex.IsMatch(folder, @"^[A-Za-z]:[\\/]"))
                throw new IOException("请选择本地磁盘上的完整路径。");
            string full = Path.GetFullPath(folder).TrimEnd('\\', '/');
            if (full.Length < 4 || full.IndexOf(':', 2) >= 0 ||
                new DriveInfo(Path.GetPathRoot(full)).DriveType == DriveType.Network)
                throw new IOException("请选择本地子文件夹。");
            CheckParents(full);
            if (File.Exists(full) || (Directory.Exists(full) && Directory.GetFileSystemEntries(full).Length != 0))
                throw new IOException("所选目录已有文件。请另选空目录，原目录保持不变。");
            return full;
        }

        private static void CheckEntry(ZipArchiveEntry file)
        {
            int kind = (file.ExternalAttributes >> 16) & 0xF000;
            if (kind != 0 && kind != 0x8000 && kind != 0x4000 ||
                (file.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("不支持压缩包中的链接或特殊文件。");
        }

        // A null destination checks every file without creating anything.
        internal static int Run(string folder, Action<int> progress)
        {
            string root = folder == null ? null : Destination(folder);
            var hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string zipHash;
            using (var reader = new StreamReader(Resource("Package.checksums"), Encoding.UTF8))
            {
                zipHash = reader.ReadLine();
                string row;
                while ((row = reader.ReadLine()) != null)
                {
                    if (row.Length <= 65 || row[64] != ' ') throw new InvalidDataException("安装清单损坏。");
                    hashes.Add(row.Substring(65), row.Substring(0, 64));
                }
            }
            foreach (string required in new[] { "TokenTracker.exe", "TokenTracker.dll",
                "EmbeddedServer/node.exe", "EmbeddedServer/tokentracker/bin/tracker.js",
                "EmbeddedServer/tokentracker/dashboard/dist/index.html", "WINDOWS.md" })
                if (!hashes.ContainsKey(required)) throw new InvalidDataException("缺少完整程序文件。");

            using (Stream source = Resource("Package.zip"))
            using (var sha = SHA256.Create())
            {
                if (Hex(sha.ComputeHash(source)) != zipHash)
                    throw new InvalidDataException("安装包 SHA-256 校验失败。请重新下载。");
                source.Position = 0;
                progress(8);
                using (var zip = new ZipArchive(source, ZipArchiveMode.Read, true))
                {
                    var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    long total = 0;
                    int files = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        CheckEntry(entry);
                        string name = ValidatePath(entry.FullName.TrimEnd('/'));
                        if (!names.Add(name)) throw new InvalidDataException("压缩包包含重名项目。");
                        if (root != null && Path.Combine(root, name).Length >= 259)
                            throw new IOException("解压路径过长。请改用较短的目录，如 D:\\TokenTrackerLocal。");
                        if (entry.FullName.EndsWith("/")) continue;
                        if (!hashes.ContainsKey(entry.FullName)) throw new InvalidDataException("安装清单与压缩包不符。");
                        files++;
                        total = checked(total + entry.Length);
                    }
                    if (files != hashes.Count || total <= 0) throw new InvalidDataException("文件清单不完整。");
                    if (root != null)
                    {
                        if (new DriveInfo(Path.GetPathRoot(root)).AvailableFreeSpace < total + 16L * 1024 * 1024)
                            throw new IOException("磁盘空间不足，请选择其他磁盘。");
                        Directory.CreateDirectory(Destination(root));
                    }

                    byte[] buffer = new byte[128 * 1024];
                    long completed = 0;
                    int previous = 8;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        bool directory = entry.FullName.EndsWith("/");
                        string path = null;
                        if (root != null)
                        {
                            path = Path.GetFullPath(Path.Combine(root, ValidatePath(entry.FullName.TrimEnd('/'))));
                            if (!path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase))
                                throw new IOException("压缩包路径超出目标目录。");
                            string parent = directory ? path : Path.GetDirectoryName(path);
                            CheckParents(parent);
                            Directory.CreateDirectory(parent);
                            CheckParents(parent);
                        }
                        if (directory) continue;
                        using (Stream input = entry.Open())
                        using (Stream output = root == null ? Stream.Null :
                            new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        {
                            sha.Initialize();
                            long written = 0;
                            int n;
                            while ((n = input.Read(buffer, 0, buffer.Length)) != 0)
                            {
                                written += n;
                                if (written > entry.Length) throw new InvalidDataException("文件长度异常。");
                                output.Write(buffer, 0, n);
                                sha.TransformBlock(buffer, 0, n, null, 0);
                                completed += n;
                                int pct = 8 + (int)(91.0 * completed / total);
                                if (pct > previous) { previous = pct; progress(pct); }
                            }
                            sha.TransformFinalBlock(buffer, 0, 0);
                            if (written != entry.Length || Hex(sha.Hash) != hashes[entry.FullName])
                                throw new InvalidDataException("文件校验失败。请勿启动此目录中的程序。");
                        }
                    }
                    progress(100);
                    return files;
                }
            }
        }
    }

    internal sealed class SetupWindow : Form
    {
        private readonly TextBox location = new TextBox();
        private readonly Button browse = new Button();
        private readonly Button action = new Button();
        private readonly Label status = new Label();
        private readonly ProgressBar progress = new ProgressBar();
        private readonly BackgroundWorker worker = new BackgroundWorker { WorkerReportsProgress = true };
        private bool complete;

        private Label Caption(string text, int x, int y, int width, int height)
        {
            var label = new Label { Text = text, Left = x, Top = y, Width = width, Height = height,
                ForeColor = Color.FromArgb(54, 67, 87), UseMnemonic = false };
            Controls.Add(label);
            return label;
        }

        internal SetupWindow()
        {
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            Text = "TokenTracker Local · 离线安装";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Microsoft YaHei UI", 10);
            ClientSize = new Size(632, 396);
            BackColor = Color.White;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            var title = Caption("TokenTracker Local", 27, 19, 390, 42);
            title.Font = new Font("Segoe UI", 21, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(25, 46, 73);
            var edition = Caption("Windows x64   ·   " + Package.Version, 405, 34, 195, 27);
            edition.TextAlign = ContentAlignment.TopRight;
            Caption("完整便携版，含 .NET 和 Node.js 运行库。使用时需要系统已安装 WebView2。", 30, 75, 574, 30);
            Caption("安装目录", 30, 123, 572, 24).Font = new Font(Font, FontStyle.Bold);
            location.SetBounds(32, 154, 464, 32);
            location.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "TokenTracker Local " + Package.Version);
            browse.SetBounds(508, 151, 92, 34);
            browse.Text = "选择目录";
            browse.Click += delegate
            {
                using (var dialog = new FolderBrowserDialog { Description = "选择一个空目录", ShowNewFolderButton = true })
                    if (dialog.ShowDialog(this) == DialogResult.OK) location.Text = dialog.SelectedPath;
            };
            Caption("请使用空目录。升级前请退出旧版，已有账本和个人设置会保留。", 30, 196, 572, 34);
            progress.SetBounds(32, 252, 568, 10);
            status.SetBounds(30, 276, 573, 45);
            status.Text = "安装包将在本机校验，完成后不会自动运行程序。";
            action.SetBounds(453, 330, 147, 42);
            action.Text = "开始解压";
            action.FlatStyle = FlatStyle.Flat;
            action.FlatAppearance.BorderSize = 0;
            action.BackColor = Color.FromArgb(30, 85, 181);
            action.ForeColor = Color.White;
            action.Click += delegate
            {
                if (complete) { Close(); return; }
                string target = location.Text.Trim();
                action.Enabled = browse.Enabled = false;
                location.ReadOnly = true;
                status.Text = "正在校验安装包…";
                progress.Value = 0;
                worker.RunWorkerAsync(target);
            };
            worker.DoWork += (sender, args) =>
                args.Result = Package.Run((string)args.Argument, percent => worker.ReportProgress(percent));
            worker.ProgressChanged += (sender, args) =>
            {
                progress.Value = args.ProgressPercentage;
                status.Text = "正在解压并逐个校验文件   " + args.ProgressPercentage + "%";
            };
            worker.RunWorkerCompleted += (sender, args) =>
            {
                action.Enabled = true;
                if (args.Error != null)
                {
                    browse.Enabled = true;
                    location.ReadOnly = false;
                    status.Text = "未完成。请检查目录或改用新的空目录。";
                    MessageBox.Show(this, args.Error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                complete = true;
                progress.Value = 100;
                status.Text = "已校验 " + args.Result + " 个文件。请打开上面的目录，双击 TokenTracker.exe。";
                action.Text = "完成";
            };
            FormClosing += (sender, args) => { if (worker.IsBusy) args.Cancel = true; };
            Controls.AddRange(new Control[] { location, browse, progress, status, action });
            AcceptButton = action;
            ActiveControl = action;
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length > 0)
            {
                try
                {
                    if (args.Length == 1 && args[0] == "--verify") Package.Run(null, n => { });
                    else if (args.Length == 2 && args[0] == "--extract") Package.Run(args[1], n => { });
                    else return 2;
                    return 0;
                }
                catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupWindow());
            return 0;
        }
    }
}
