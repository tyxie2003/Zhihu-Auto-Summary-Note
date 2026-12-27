# 验证说明 · v0.1.6

在项目根目录执行。离线检查使用临时数据和模拟 API，不需要真实 Key。

本次已通过 41 项 Python 回归检查和 7 项界面逻辑检查；JavaScript 语法检查通过。

## 离线检查

```bash
python3 -m unittest discover -s tests -p '*.py' -v
node tests/test_dashboard.cjs
node tests/test_capture.cjs --core-only
node --check static/app.js
node --check browser/zhihu-notes.user.js
bash -n Start.command
```

- 后端：保存、去重、正文补全、旧链接识别、人工编辑优先、错误保留、授权隔离及 Key 处理。
- 风格：保存与恢复、空白校验、API 和 ChatGPT 导出一致，修改风格不重写旧笔记或额外排队。
- 采集核心：URL 规范化、长 ID、真实点击与取消点赞筛选。
- 删除：数据与 Markdown 同步移除、旧任务丢弃、重采集可新建；界面用模拟 DOM/API 检查确认、失败重试、计数与过期响应。

## 浏览器样本

开发环境已安装 Playwright 和 Chromium 时运行：

```bash
node tests/test_capture.cjs
```

样本使用本地构造页面，不访问真实知乎账号，不能替代实际网页核对。

## 实际使用核对

展开一篇回答并点赞，核对链接、采集全文、摘要和 Markdown 导出。删除一条测试笔记，确认其从列表和新导出中消失，再重新采集。

真实 Safari / Tampermonkey、当前知乎页面和付费 API 调用尚未验证。
