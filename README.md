# 知乎笔记 · v0.1.8

在知乎网页点赞后采集正文，按自定义风格生成、分类并导出 Markdown 笔记。

仓库：[tyxie2003/Zhihu-Auto-Summary-Note](https://github.com/tyxie2003/Zhihu-Auto-Summary-Note)。

## 安装

需要 Python 3.9+；只用标准库，不需要安装 Python 依赖。

```bash
git clone --branch main https://github.com/tyxie2003/Zhihu-Auto-Summary-Note.git ~/Documents/ZhihuNotes-git
cd ~/Documents/ZhihuNotes-git
```

目标目录已存在时换一个目录名；已有 Git 副本直接更新。从旧版迁移时，先停止旧服务，把整个 `data/` 复制到新目录，再启动；确认正常前保留旧目录。

```bash
python3 app.py
```

也可双击 `Start.command`。保持启动终端运行；按 `Control-C` 停止服务。

1. Safari 安装 [Userscripts](https://apps.apple.com/app/userscripts/id1463298887)，启用扩展并允许在知乎运行；Chrome / Edge / Firefox 使用 [Tampermonkey](https://www.tampermonkey.net/)。
2. 本地笔记本打开「连接浏览器」，下载配对好的 `zhihu-notes.user.js`。
3. Safari 将文件放入 Userscripts 脚本目录；Tampermonkey 在「新建脚本」中粘贴全文并保存。
4. 打开知乎，点扩展图标，确认 Userscripts 总开关（Enable Injection）和「知乎笔记」脚本均开启，并允许在知乎运行；刷新后看到右下角悬浮按钮，才表示脚本已加载。正常使用无需每次点赞前点图标。

## AI 与整理风格

「AI 设置」填写兼容 Chat Completions 的 Base URL、可用模型和 API Key，开启自动整理。OpenAI 的 Base URL 为 `https://api.openai.com/v1`；调用按所选服务计费，Key 只在本机填写。
没有 Key 时仍可采集，在「更多 → 导出正文给 ChatGPT」下载素材后上传到对话整理。

「整理风格」可修改、导入 Markdown / TXT，或恢复 streamline 默认。规则是本地副本，不自动同步 ChatGPT 技能；保存后用于后续生成和 ChatGPT 导出，不重写旧笔记或额外调用 API。

## 阅读与分类

- 展开知乎回答后点赞；已赞过的回答可在独立页面点「采集当前篇」。
- 笔记默认只显示标题，点击标题展开或收起；展开后完整显示笔记。「更多」可全部展开或全部折叠。
- 知乎原文入口在展开内容和「⋯」中；「⋯」还可编辑、查看采集正文、生成或重试。「!」显示提示或错误。
- 新旧条目自动按本地关键词粗分为 9 类，不额外调用 AI，分类可能不准确。可按类别筛选，在「⋯」里手动分类或恢复自动。
- 顶部搜索、筛选、导出笔记；「更多」中可导入旧 Markdown 去重、导入或导出素材 JSON、切换紧凑 / 舒展排版。原文件不改动。

## 采集排查

| 看到的现象 | 先检查或操作 |
| --- | --- |
| 没有「知乎笔记」悬浮按钮 | 点扩展图标，检查「知乎笔记」脚本是否启用、是否允许在知乎运行，再刷新网页。 |
| 显示待同步 | 启动本地程序，在脚本面板点「同步」。 |
| 提示需重新配对 | 从本地笔记本「连接浏览器」下载配对脚本，替换已安装的旧脚本。 |
| 已同步，列表却没有 | 清空搜索、分类和状态筛选，查看是否标为「原文档已有」。 |
| 只在手机 App 点赞 | App 不在采集范围内；可打开网页手动采集。 |

服务关闭时，素材先留在浏览器队列；下次启动服务并打开知乎后继续同步。生成失败保留正文，修好配置后手动重试。

## 删除笔记

「⋯ → 删除笔记」确认后移除本地条目、采集正文、摘要和个人思考，并更新 `data/notes.md`。没有撤销功能；原知乎内容、点赞状态和此前导出的文件不受影响。
旧生成任务不会恢复已删条目；重新采集可新建记录，仍遵循旧文档去重规则。

## 更新与数据

**本版修复独立回答页识别和长 ID 读取，需更新浏览器脚本。** 更新前先在知乎脚本面板导出待同步 JSON 备份，再停止本地服务、保留自己的代码改动并执行：

```bash
git pull --ff-only
python3 app.py
```

重启后，必须在「连接浏览器」重新下载配对脚本，替换 Userscripts / Tampermonkey 中的旧脚本，再刷新知乎。仓库中的 `browser/` 模板更新不会替换扩展里的已安装脚本。

`data/` 保存笔记、设置及可能保存的 Key，需要单独备份，不提交到 Git。更换端口或数据目录后重新配对。
`data/notes.md` 由程序生成，请在网页里改笔记。协作和 bundle 接入见 [GIT_WORKFLOW.md](GIT_WORKFLOW.md)。

## 范围与验证

- 面向桌面知乎网页的新点赞，不自动翻遍历史点赞；折叠或受限正文标为「待补全文」。
- 图片、视频不识别；超过 60000 字符的正文完整保存，需导出处理。摘要不等于事实核查。
- 真实浏览器运行和付费 API 尚未验证；复现命令及检查范围见 [TESTING.md](TESTING.md)。
