# 贡献指南

感谢你有兴趣改进 NetMonitor。这是一个小体量项目，规则尽量简单，但有两条底线：**测试必须绿**、**状态判定不能凭感觉改**。

## 开始之前

```bash
npm install
npm start        # 启动组件
npm test         # 单元测试
npm run check    # 全链路探针，需要本机跑着 Clash Verge
```

`npm run check` 会打印所有探测事实与最终判定，是排障和验证改动的首选入口。

## 可以贡献什么

- 报告 Bug：请使用 issue 模板，并附上 `npm run check` 的完整输出
- 新增平台适配：macOS / Linux 的实机验证结果非常欢迎
- 状态判定的边界情况：例如多网卡、双默认路由、服务模式失效等
- 文档改进：尤其"为什么这样判"这类设计解释

## 代码约定

1. **`src/core/` 不依赖 Electron**。这一层必须能被纯 Node 直接 `require` 和测试，方便移植到其他运行时。
2. **状态机保持纯函数**。`evaluate(facts)` 只吃事实、只吐结论，不做 IO、不读全局状态。新增判定分支时同步在 `test/state.test.js` 补用例。
3. **探测项失败必须降级，不能抛异常**。任何一个探测挂掉都不应让整个组件崩，最差也要落到"灰：不知道"。
4. **心跳路径禁止起子进程**。10 秒一次的循环里不要调 `reg` / `powershell` / `tasklist` 之类；`src/core/probe.js` 已用 `session.resolveProxy`、`os.networkInterfaces`、管道存在性替代。
5. **不要把端口写死**。`mixed-port` 一律从 `/configs` 读，控制器端点按 管道 → Unix socket → TCP 依次探测。
6. **提交前清掉个人环境信息**：订阅名、内网 IP、本机路径不要写进代码或测试。

## 提交信息

采用简化的约定式提交：

```
feat: 黄灯支持显示失败节点计数
fix: 修复管道重连后仍用旧句柄导致状态卡灰
docs: 补充 macOS 平台差异说明
refactor: 抽离平台判断到 probe.js
test: 补充灰度判定的边界用例
```

一次提交只做一件事，避免功能改动与格式化混在一起。

## 提交 PR 前

- [ ] `npm test` 全绿
- [ ] `npm run check` 在本机跑通，判定结果符合预期
- [ ] 新增/修改判定逻辑时，`test/state.test.js` 有对应用例
- [ ] 涉及平台差异的改动，注明验证过的操作系统与版本
- [ ] 更新 `CHANGELOG.md` 的 Unreleased 段
- [ ] 没有引入新的运行时依赖（保持"只有 Electron"这一点）

## 关于依赖

项目目前只有一个运行时依赖（Electron 本身），这是刻意为之。新增依赖前请先说明必要性——同类功能用标准库往往就能实现。

## 许可

提交的代码默认按 [MIT](LICENSE) 许可发布。
