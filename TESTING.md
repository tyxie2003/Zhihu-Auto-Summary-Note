# 验证说明 · v0.1.9

在项目根目录执行。离线检查使用临时数据和模拟 API，不需要真实 Key。

## 离线检查

```bash
python3 -m unittest discover -s tests -p '*.py' -v
node tests/test_dashboard.cjs
node tests/test_capture_runtime.cjs
node tests/test_capture.cjs --core-only
node --check static/app.js
node --check browser/zhihu-notes.user.js
bash -n Start.command
```

- 后端：保存、去重、正文补全、人工编辑优先、错误保留、授权隔离及 Key 处理。
- 风格与删除：规则保存和导出一致、修改风格不额外排队；删除同步更新 Markdown，丢弃旧任务，重采集可新建。
- 分类：本地关键词粗分类、旧条目补齐、手动选择与恢复自动，不额外调用模型。
- 界面：默认折叠、单条及全部展开 / 折叠、原文入口、分类筛选；保留删除确认与过期响应处理。
- 采集重点：19 位数字 ID 无损读取、独立页精确定位、歧义身份拒绝；计数含空格且无方向类名的点赞按钮、取消点赞、节点替换及同步提示。

上传页面中的实际按钮为「赞同 1.5 万」，没有 `.VoteButton--up`。对应模拟回归用例在修复前失败、修复后通过，并覆盖普通空格、不换行空格及窄空格；评论、取消点赞和脚本点击仍不采集。仓库只保留最小按钮特征，不包含上传的网页或账号信息。

## 浏览器样本

开发环境已安装 Playwright 和 Chromium 时运行：

```bash
node tests/test_capture.cjs
```

样本使用本地构造页面，不访问真实知乎账号，不能替代实际网页核对。

## 实际使用核对

先导出未同步素材备份；更新、重启服务后，用新配对脚本覆盖扩展编辑器中当前启用的脚本，保存并刷新知乎。确认面板标题为「知乎笔记助手 · 0.1.9」后，展开回答并点赞，或在已赞回答的独立页点「采集当前篇」。核对同步提示、链接和全文。

本轮通过：后端 55 项、界面 14 项、采集运行 25 项，另有采集核心、语法和格式检查。已离线检查用户上传的页面结构；运行测试使用模拟 DOM 和请求，真实 Safari / Tampermonkey 与付费 API 尚未验证。
