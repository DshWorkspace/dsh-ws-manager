# 工作区排序与置顶实施计划

> **For agentic workers:** 使用 superpowers:subagent-driven-development 或 superpowers:executing-plans，逐项完成并验证。

**目标** 交付可单独安装的 DSH Web 插件，提供工作区排序和行内图钉。
**架构** 沿用宿主工作区数据、侧栏和菜单，排序只改变同级工作区的显示顺序。会话仍由 DSH 自己排列。
**技术栈** Node.js、React、Cordis、DSH Web、esbuild、Playwright。

---

- [ ] 在 `test/order.test.mjs` 为工作区投影编写行为测试。运行 `node --test test/order.test.mjs` 确认缺失能力，再在 `src/order.js` 实现活动时间、两组置顶和稳定手动顺序。相同时间保持原顺序，空白和归档记录不计入。
- [ ] 在 `src/client.jsx` 接入工作区视图与原生菜单，用独立的工作区偏好保存置顶和排序。按会话行的交互实现工作区图钉和菜单操作。使用原生标题、间距、图标和提示。停用时清理注册和观察者。
- [ ] 参考同级 DSH 插件的构建、测试和发布流程，登记 `package.json`、`scripts/build.mjs`、`scripts/package.mjs` 和构建工作流，补齐安装手册。用 `npm test` 和 `npm run package:plugin` 验证行为及打包内容。
- [ ] 在隔离 DSH 0.3.0-rc.2 用真实浏览器验证菜单两组、工作区置顶与取消、鼠标和键盘、折叠和拖动。再对照 Codex、聚合和独立 ACP 入口，检查筛选、卸载和先后加载。以功能提交交付代码、测试与说明。
