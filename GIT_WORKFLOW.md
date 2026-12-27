# 知乎笔记：用 Git 协作

Git 记录代码变化，GitHub 保存双方共享的仓库。接好仓库写入权限后，我们按这个流程协作：你提出修改 → 我在分支上修改并提交 PR → 你查看变化、合并 → 你的 Mac 拉取更新。

现在已准备好本地仓库，尚未创建或连接远端 GitHub 仓库，也没有上传任何代码到 GitHub。

## 一次迁移

### 1. 从完整仓库文件建立本地副本

下载 `ZhihuNotes.git.bundle` 到 Mac 的「下载」文件夹，在终端执行：

```bash
git clone --branch main ~/Downloads/ZhihuNotes.git.bundle ~/Documents/ZhihuNotes-git
cd ~/Documents/ZhihuNotes-git
```

如果目标文件夹已存在，换一个新的目录名。bundle 包含源码、提交历史和标签，Git 可直接克隆；本次文件不依赖任何旧仓库。若 Mac 提示安装命令行开发工具，按系统提示完成后重新运行命令。[Git 官方说明](https://git-scm.com/docs/git-bundle)

### 2. 搬入原来的笔记

先在旧程序的终端按 `Control-C` 停止服务。把旧 `ZhihuNotes` 文件夹里的整个 `data/` 复制到新 `ZhihuNotes-git` 文件夹中，再双击新目录的 `Start.command`。

`data/` 包括笔记数据库、设置和浏览器配对信息；如果选择过保存 API Key，Key 也在这里。本次迁移保留整个目录并使用原端口，就可以沿用采集脚本。确认笔记和采集正常前，保留旧目录。

### 3. 接到 GitHub

在 GitHub 创建空的 **Private** 仓库，例如 `zhihu-notes`；不要初始化 README、许可证或 `.gitignore`。把仓库链接发到聊天里，便于连接到正确项目。[GitHub 官方迁移说明](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github)

如果你在自己的 Mac 上完成首次上传，在项目目录执行下面的命令。先把 `YOUR-ACCOUNT` 和 `YOUR-REPOSITORY` 换成实际账号与仓库名：

```bash
git remote set-url origin https://github.com/YOUR-ACCOUNT/YOUR-REPOSITORY.git
git push -u origin main
git push origin --tags
```

从 bundle 克隆后已经有 `origin`，所以这里使用 `set-url`。首次推送需要在 Mac 上完成 GitHub 认证；按所用 Git 客户端的登录流程操作。远端如果已有提交，先比较历史，再决定如何合并，不要强行覆盖。

你电脑上的登录不会自动授予聊天工作环境写权限。要由我直接提交分支和 PR，还需要当前工作环境具有该仓库的写入权限；只有链接或只读权限不够。当前还没有这项连接。

## 以后怎样更新

在旧服务终端按 `Control-C`，再到项目目录执行：

```bash
cd ~/Documents/ZhihuNotes-git
git status --short
git pull --ff-only
```

完成后双击 `Start.command`。`git status --short` 若有输出，先确认并保留自己改动的代码；如果 `pull` 报冲突或历史分叉，把报错和改动情况发来处理。`--ff-only` 会在无法直接推进到新版本时停止。[git pull 官方说明](https://git-scm.com/docs/git-pull)

本地笔记和设置由 `data/` 保存，不会随代码提交到 GitHub。它们仍需单独备份。`.gitignore` 也排除了环境变量文件、数据库和下载的配对脚本；源码模板 `browser/zhihu-notes.user.js` 保留占位符，不要用已配对脚本覆盖它。

## 查看版本

```bash
git log --oneline --decorate
git diff v0.1.4 v0.1.5
```

这次导入的历史如下：

| 标签 | 内容 |
| --- | --- |
| v0.1.0 | 点赞采集、本地笔记、API 摘要与导出 |
| v0.1.1 | 可编辑的整理风格与 streamline 默认规则 |
| v0.1.2 | 紧凑阅读界面与折叠操作菜单 |
| v0.1.3 | 标题稍大，正文在冒号后换行 |
| v0.1.4 | 标题下空一行 |
| v0.1.5 | 阅读界面正文段落之间不空行 |

六个版本是从原 ZIP 的真实文件逐一导入的快照；提交时间表示本次导入时间，不是原开发时间，提交身份标为 ChatGPT。后续提交将直接记录实际修改。Git 接入提交只调整忽略规则和文档，应用版本仍为 v0.1.5。
