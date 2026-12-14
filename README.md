# Line Note

在 VS Code 源码行下方写独立的 Markdown 笔记。支持单行、连续多行和 Remote SSH。

![两个文件并排展开，左侧区间内另有一条单行笔记](docs/split-notes.png)

## 使用

- **单行**　悬停行号旁的白条，点 ＋ 新建。点击已有气泡展开或收起。
- **多行**　选中一段代码再点 ＋。笔记在末行下方展开，淡色背景标出范围。区间内部仍能单独写笔记，每个结束行只占一个气泡。
- **分屏**　每个文件最多展开一条。点击另一份文件时保存当前笔记并保留展开，两个文件可以对照阅读。
- **改位置**　点击 `L18` 或 `L48-62`，输入 `18` 或 `48-62` 后回车。可以在单行和多行之间转换。目标末行有笔记时不会覆盖。
- **编辑**　点正文直接改。Enter 保存并收起，Shift+Enter 换行并延续列表编号。停笔 500 毫秒自动保存。新笔记留空不保留，清空旧笔记会恢复打开时的正文。点两次垃圾桶确认删除。
- **快捷键**　macOS 用 ⌥⌘N，Linux 用 Ctrl+Alt+N。也可从行号右键菜单打开。快捷键和右键入口可以跳过原生评论框。
- **阅读**　保留手动换行，长行用 Shift + 滚轮或触控板横滚。支持代码块、标题、加粗、引用、列表以及本地 KaTeX 公式。点击公式可修改 TeX。不会执行 HTML 或加载外部图片。

设置中搜索 `Line Note: Enable Comments` 可开关本插件的笔记栏。点 ＋ 时原生评论框可能短暂出现。插件会恢复原来的可见位置，在底部给输入框留出空间。

## 安装

1. 下载 [line-note.vsix](https://github.com/Tlyer233/line-note/raw/refs/heads/main/line-note.vsix)，在 VS Code 里运行 `Extensions: Install from VSIX...`。Remote SSH 用户安装在本地桌面客户端。
2. 运行 `Preferences: Configure Runtime Arguments`，在 `argv.json` 的 `enable-proposed-api` 数组中追加 `local.line-note`，保留原有条目。首次设置后完全退出并重开 VS Code。
3. 在受信任的工作区打开源码文件。更新版本后可用 `Developer: Reload Window` 重新加载。

本版在 macOS VS Code 1.144.1 和 Linux VS Code 1.141.0 上测试。使用 `activeComment`、`commentReveal` 和 `editorInsets` 实验接口，升级 VS Code 后请复测。无需修改 VS Code 应用文件。

## 存储与定位

每个源文件对应一个 `.line-note/文件名.json`，Remote SSH 下保存在远端工作区。同名文件用路径短哈希区分。正文在 `description`，`line` 是从 1 开始的结束行，只有多行笔记需要 `startLine`。单行笔记保持旧格式。

代码增删时起止位置跟随变动。重新打开时会匹配原行和上下文，定位失败保留原文。可选中新的目标范围，再通过行号右键菜单选择「将未定位的笔记移到此行」。SSH 写入失败时保留本机草稿并重试，磁盘内容冲突时不会静默覆盖。项目笔记可能包含代码片段，可将 `.line-note/` 加入项目的 `.gitignore`。

## 从源码构建

使用 Node.js 22.18+ 和 npm。

```sh
npm ci
npm test
npm run package
```

输出为根目录的 `line-note.vsix`，包含前端脚本和本地数学字体。Linux 可运行 `bash scripts/install-linux.sh` 安装。可选的 `scripts/deploy.sh` 用于已配置 SSH 别名 `mac` 的开发环境。运行时配置脚本在修改前会备份原文件。
