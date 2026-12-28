# 验证说明 · v0.1.8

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
- 采集重点：19 位数字 ID 无损读取、独立页混有推荐回答时精确定位、歧义身份拒绝；真实点击、取消点赞、节点替换及同步提示。

## 浏览器样本

开发环境已安装 Playwright 和 Chromium 时运行：

```bash
node tests/test_capture.cjs
```

样本使用本地构造页面，不访问真实知乎账号，不能替代实际网页核对。

## 实际使用核对

先导出未同步素材备份；更新、重启服务并重新安装配对脚本后，展开回答并点赞。核对同步提示、回答链接和采集全文，再查看笔记展开、原文入口、分类修改及导出。

本轮通过：后端 55 项、界面 14 项、采集运行 22 项，另有采集核心、语法和格式检查。界面与采集运行测试使用模拟 DOM 和请求；真实 Safari / Tampermonkey、当前知乎页面和付费 API 尚未验证。
