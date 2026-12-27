# 知乎笔记 · v0.1.6

在知乎网页点赞后采集正文，按自定义风格生成、编辑并导出 Markdown 笔记。

仓库：[tyxie2003/Zhihu-Auto-Summary-Note](https://github.com/tyxie2003/Zhihu-Auto-Summary-Note)。

## 安装

需要 Python 3.9+；程序只用标准库，不需要安装 Python 依赖。

```bash
git clone --branch main https://github.com/tyxie2003/Zhihu-Auto-Summary-Note.git ~/Documents/ZhihuNotes-git
cd ~/Documents/ZhihuNotes-git
```

目标目录已存在时换一个目录名；已有 Git 副本直接按 [Git 说明](GIT_WORKFLOW.md) 更新。
从旧版迁移：先停止旧服务，把整个 `data/` 复制到新目录，再启动。确认迁移成功前保留旧目录。

```bash
python3 app.py
```

也可双击 `Start.command`。程序打开本地笔记本；保持终端运行，按 `Control-C` 停止服务。

1. Safari 安装 [Userscripts](https://apps.apple.com/app/userscripts/id1463298887)，启用扩展并允许在知乎运行；Chrome / Edge / Firefox 使用 [Tampermonkey](https://www.tampermonkey.net/)。
2. 本地笔记本打开「连接浏览器」，下载配对好的 `zhihu-notes.user.js`。
3. Safari 将文件放入 Userscripts 的脚本目录，再打开扩展弹窗；Tampermonkey 在「新建脚本」中粘贴文件全文并保存。刷新知乎。

`browser/` 中的是模板，请安装本地笔记本下载的配对版本。更换端口或数据目录后重新配对。

## AI 与整理风格

在「AI 设置」填写兼容 Chat Completions 的 Base URL、可用模型和 API Key，开启自动整理。OpenAI 的 Base URL 为 `https://api.openai.com/v1`；调用按所选服务计费，Key 只在本机填写。

没有 Key 时仍可自动采集：在「更多 → 导出正文给 ChatGPT」下载素材，上传到对话后整理。

「整理风格」可直接修改、导入 Markdown / TXT，或恢复 streamline 默认：直接写观点，保留因果与必要限定，不加固定开头和结尾总结。
规则是本地副本，不会自动同步 ChatGPT 技能；修改后保存。新规则用于后续生成和 ChatGPT 导出，不重写旧笔记，也不额外触发 API 调用。

## 日常使用

- 展开回答后点赞；已赞过的回答可在独立页面点「采集当前篇」。
- 点击标题打开知乎原文；「⋯」中可编辑、查看采集正文、生成或重试。「!」显示采集提示或错误。
- 顶部搜索、筛选、导出笔记；「更多」中导入旧 Markdown 去重、导入或导出素材 JSON、切换紧凑 / 舒展排版。旧 Markdown 不会被改动。
- 正文完整显示；界面压缩段落空行，编辑和导出保留原内容。
- 服务关闭时，素材先留在浏览器队列；下次启动服务并打开知乎后继续同步。生成失败保留正文，修好配置后手动重试。

## 删除笔记

每条右侧「⋯ → 删除笔记」，确认后移除本地条目及其采集正文、摘要和个人思考，并更新自动生成的 `data/notes.md`。

删除没有撤销功能；原知乎内容、点赞状态和此前导出的文件不受影响。旧生成任务的返回结果不会恢复已删条目；重新采集同一回答可新建记录，仍遵循旧文档去重规则。

## 更新与数据

先按 `Control-C` 停止服务，在项目目录确认并保留自己的代码改动，再执行：

```bash
git pull --ff-only
python3 app.py
```

日常协作和 bundle 接入见 [GIT_WORKFLOW.md](GIT_WORKFLOW.md)。
`data/` 保存笔记、设置及可能保存的 Key，需要单独备份，不提交到 Git。保留整个目录与原端口即可沿用配对。
`data/notes.md` 由程序生成；请在网页里改笔记，避免文件改动被后续生成覆盖。

## 范围与验证

- 采集桌面知乎网页的新点赞，不监听手机 App，也不自动翻遍历史点赞。
- 折叠或受限正文标为「待补全文」；图片、视频不识别。超过 60000 字符的正文完整保存，需导出处理。
- 摘要不等于事实核查。真实浏览器运行和付费 API 尚未验证；复现命令及检查范围见 [TESTING.md](TESTING.md)。
