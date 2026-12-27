# Git 协作

仓库：[tyxie2003/Zhihu-Auto-Summary-Note](https://github.com/tyxie2003/Zhihu-Auto-Summary-Note)。修改在分支提交 PR，合并到 `main` 后，本机拉取更新。

## 安装与迁移

新用户按 [README](README.md#安装) 从 GitHub 克隆。迁移旧笔记时，先停止服务，再复制整个 `data/`，最后启动新目录的程序；确认正常前保留旧目录。

`data/`、环境变量文件和配对脚本不参与版本管理。不要用配对脚本覆盖已跟踪的 `browser/zhihu-notes.user.js` 模板。

## 已从 bundle 克隆

在现有项目目录更换远端并设置 `main` 上游；已经从 GitHub 克隆的用户跳过：

```bash
git remote set-url origin https://github.com/tyxie2003/Zhihu-Auto-Summary-Note.git
git fetch origin
git branch --set-upstream-to=origin/main main
```

bundle 克隆已有 `origin`，因此使用 `set-url`，无需重新初始化或首次推送。

## 更新

先按 `Control-C` 停止服务，进入项目目录检查改动：

```bash
git status --short
```

有输出时先保存、提交或另行保留自己的代码改动，再执行：

```bash
git switch main
git pull --ff-only
python3 app.py
```

`--ff-only` 遇到历史分叉会停止；先处理报错，不用强制覆盖。更新只改代码，`data/` 仍需单独备份。
