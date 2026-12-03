# NetMonitor

**中文** | [English](README.en.md)

> A five-color desktop status light for Clash Verge that checks whether your traffic is actually going through the proxy, not just whether a node responds.


一个常驻桌面的状态灯，用五种颜色回答一个问题：**此刻这台电脑的流量，到底走没走代理。**

面向 Clash Verge / Clash Verge Rev 用户。不替代面板，只做一件事——让你在瞥一眼的瞬间知道现在的网络是否可用、是否安全。

![五种状态预览](assets/preview.svg)

---

## 为什么需要它

多数"代理状态"工具只测节点延迟，于是会出现两种致命误判：

- **绿灯直连**：节点明明可用，但系统代理被别的软件改掉了、或者 TUN 没生效。工具亮着绿灯，流量却在裸奔。
- **红灯甩锅**：节点挂了显示"完全断网"，但实际上国内站点走直连仍然正常，白排查半天。

NetMonitor 把这两件事拆成**两条独立链路**分别验证：

| 链路 | 回答的问题 | 失败的表现 |
| --- | --- | --- |
| **路径捕获** | 流量有没有进代理管道 | 红：可能直连（静默泄露） |
| **出口连通** | 进了管道后出不出去 | 黄：代理不通（不泄露但不可用） |

只有两条链路都通过才给绿灯。这个门槛比同类工具高，但换来的是"绿灯可以信"。

## 功能特性

- **五态语义化**，每种颜色对应一个明确的用户动作，不做模棱两可的渐变
- **路径与出口分离验证**，能识别"绿灯但实际直连"这类静默失效
- **零子进程心跳**：系统代理走 Chromium 自身解析器、TUN 走网卡枚举、进程存活走管道存在性——每 10 秒一次的探测不产生任何进程创建开销
- **自动适配环境**：控制器端点支持命名管道 / Unix socket / TCP 依次探测；`mixed-port` 从 API 实时读取，不假设 7897
- **抖动抑制**：单次探测失败只做降饱和提示，连续两次才改判，避免 Wi-Fi 漫游时红灯频闪
- **开机宽限期**：启动后 90 秒内不报警，解决"组件比 Clash 先起来"导致的每次开机闪红灯
- **失败计数**：黄灯直接告诉你 `全部 12 个节点超时` 还是 `5/12 节点超时`
- **换网提醒不粘人**：蓝色仅在"换网 + TUN 未开"时出现，3 分钟后自动消隐
- **极小依赖**：仅 Electron 一个运行时依赖，无第三方 UI 库、无二进制资源入库（图标运行时合成）
- **可诊断**：右键一键复制完整探测快照，便于提 issue

## 五种状态

| 颜色 | 文案 | 含义 | 该做什么 |
| --- | --- | --- | --- |
| 绿 | `订阅名 · 代理正常` | 全部探测通过 | 无需动作 |
| 红 | `可能直连 / 入口不通 · 看面板` | 核心没开、端口没监听、TUN 与系统代理都没开，或模式被切成 DIRECT | 打开面板检查；此时流量很可能在直连 |
| 黄 | `代理不通 · 国内直连可能仍可用`（全局模式下为 `代理不通 · 全流量受影响`） | 流量进了代理但出不去 | 换节点或查订阅 |
| 蓝 | `换网 · 仅系统代理（未开 TUN）` | 换了网络且 TUN 未开，部分程序会绕过代理 | 按需开 TUN；3 分钟后自动消隐 |
| 灰 | `未知 · 数据已过期` | 读不到状态，或 45 秒没有新的有效结果 | 检查组件 / 网络 |

判定优先级：**灰 > 红 > 黄 > 蓝 > 绿**。红灯高于黄灯，因为"代理不通"至少说明流量还在管道里，而"可能直连"是静默泄露。

## 环境要求

| 项 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（已验证）；macOS、Linux 已做平台适配但未实机验证 |
| 运行时 | Node.js ≥ 18（开发与打包需要；免安装包不需要） |
| 代理客户端 | Clash Verge / Clash Verge Rev（基于 mihomo 内核） |
| 网络 | 需要能访问 `www.google.com`（主）与 `cp.cloudflare.com`（备）用于出口探测；两者均可在源码中替换 |

## 安装与运行

### 方式一：免安装包

```bash
npm install
npm run pack
```

产物在 `dist/NetMonitor-win32-x64/`，双击 `NetMonitor.exe` 即可，整个目录可拷贝到任意位置，无需安装、无需 Node 环境。

> 体积约 305 MB，这是 Electron 运行时的固有成本。这是功能验证形态，不是发行形态——若你只需要小体积，可参考下方"已知限制"。

### 方式二：源码运行

```bash
git clone https://github.com/leeyper/NetMonitor.git
cd NetMonitor
npm install
npm start
```

国内网络下载 Electron 较慢时，可指定镜像：

```bash
# Windows (cmd)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && npm install

# macOS / Linux
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm start` | 启动组件 |
| `npm run check` | 无界面跑一遍完整判定链，打印全部探测事实（排障首选） |
| `npm test` | 状态机单元测试，15 条用例覆盖各判定闸门与优先级 |
| `npm run pack` | 打包为免安装目录 |
| `npm run icon` | 单独重新生成应用图标 |

## 使用方法

### 交互

| 操作 | 效果 |
| --- | --- |
| 单击 | 立即检测一次 |
| 双击 | 唤起 Clash Verge 面板（已运行则激活，不重复启动） |
| 右键 | 菜单：立即检测 / 打开面板 / 复制诊断信息 / 开机自启 / 始终置顶 / 仅显示圆点 / 退出 |
| 拖动 | 移动位置并记忆；换显示器后越界会自动回到右下角 |
| 悬停托盘图标 | 查看当前节点、端口与延迟 |

### 开机自启

右键菜单勾选即可，写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`（当前用户级，**不需要管理员权限**）。

也可以用命令行开关，写完即退出：

```bash
NetMonitor.exe --toggle-autostart
```

### 配置

首次启动生成 `%APPDATA%\NetMonitor\config.json`：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `displayName` | 空 | 状态文案前缀；留空自动读取当前订阅名 |
| `autoStart` | `false` | 开机自启 |
| `alwaysOnTop` | `true` | 窗口置顶 |
| `dotOnly` | `false` | 仅显示圆点 |
| `heartbeatSec` | `10` | 心跳周期（纯本地探测） |
| `egressSec` | `60` | 出口探测周期（产生真实流量） |
| `staleSec` | `45` | 判灰阈值 |
| `startupGraceSec` | `90` | 开机宽限期 |
| `envNoticeMin` | `3` | 换网提醒持续分钟数，到期自动重建基线 |

> 从旧版本（应用名还是 `netwatch` 的版本）升级时，首次启动会自动把旧目录的 `config.json` 复制过来，窗口位置与网络基线不会丢。

### 排障

```bash
npm run check
```

会打印订阅名、控制器端点、入口端口、系统代理、TUN 状态、捕获方式、默认路由、出口探测耗时，以及最终判定与原因码。提 issue 时请附上这份输出。

## 工作原理

### 探测项

| 探测项 | 实现方式 | 频率 |
| --- | --- | --- |
| 控制器存活 | `GET /version`（命名管道 / Unix socket / TCP） | 10s |
| 运行配置 | `GET /configs` → `mode` / `tun.enable` / `mixed-port` | 10s |
| 当前节点 | `GET /proxies` → 组内 `now` 与 `history` | 10s |
| 入口端口 | TCP 连接 `127.0.0.1:mixedPort` | 10s |
| 系统代理 | `session.resolveProxy()`（Chromium 解析器） | 10s |
| TUN 网卡 | 枚举本机网卡，匹配接口名或 `198.18.0.0/16` | 10s |
| 出口连通 | 经 mixed-port 建 CONNECT 隧道，按序访问两个 `generate_204` 目标 | 60s |
| 网络基线 | 默认网关 + 本机网段集合，用于识别换网 | 10s |

### 判定顺序

```
① 是否是启动宽限期？              是 → 灰（等待代理启动，不报警）
② 核心明确未运行？                是 → 红 R1
③ 核心在跑但控制器读不到？        是 → 灰（不知道，不冒充红也不冒充绿）
④ 数据是否过期？                  是 → 灰
⑤ 入口端口不可连？                是 → 红 R2
⑥ 流量未被捕获？                  是 → 红 R3
⑦ 模式是 DIRECT？                 是 → 红 R4
⑧ 出口探测不通过？                是 → 黄
⑨ 换网且 TUN 未开且仅系统代理？   是 → 蓝
⑩ 其余                             → 绿
```

一处容易搞错的语义边界：**"核心没起"归红不归灰**。灰的定义是"我们不知道"，红是"我们知道它坏了"——两者的用户动作完全不同。

## 目录结构

```
NetMonitor/
├── src/
│   ├── main.js              Electron 主进程：窗口、托盘、调度、自启、诊断
│   ├── preload.js           上下文隔离桥
│   ├── core/
│   │   ├── probe.js         全部系统与 Clash 交互（端点发现、API、出口探测、网段签名）
│   │   ├── state.js         状态机纯函数，无副作用，可单测
│   │   ├── proxies.js       从代理树中选出当前真正承载流量的组（按模式区分）
│   │   ├── config.js        配置读写
│   │   └── tray-icon.js     运行时合成托盘圆点 PNG，无二进制资源入库
│   └── renderer/
│       └── index.html       界面（无框架）
├── test/
│   ├── state.test.js        状态机单元测试
│   └── probe.test.js        全链路探针（需 Electron）
├── scripts/
│   ├── start.js             跨平台启动器（清除 ELECTRON_RUN_AS_NODE）
│   ├── make-icon.js         合成 app.ico，七个尺寸
│   └── build.js             打包脚本
├── docs/
│   └── REQUIREMENTS.md      需求规格与设计决策记录
├── assets/
│   └── preview.svg          五态预览图
└── .github/
    └── workflows/ci.yml     单元测试 CI
```

分层原则：`core/` 不依赖 Electron，可被单独测试甚至移植；`main.js` 只做编排与 UI。

## 已知限制

- **体积**：Electron 运行时约 305 MB。同类功能用 Tauri 2 或 C# WPF 可压到 5–15 MB，`src/core/probe.js` 可原样复用——这是后续可选的优化方向。
- **macOS 未验证**：平台层已抽出（配置目录、Unix socket、`route -n get default`、`open` 唤起面板、`app.dock.hide()`），但没有实机跑过。菜单栏图标仍用彩色圆点，深色菜单栏下对比度不足，需改模板图。
- **Selector 组的失败计数**：手动选点的组通常不会对全部节点做健康检查，多数节点没有 `history`，此时黄灯回落为文字原因而非计数；URLTest / Fallback 组才准确。
- **单网卡假设**：多默认路由场景下以 `route` 输出的第一条默认路由为准，未做出口选择 UI。

## 常见问题

**为什么不用 9097 端口？**
Clash Verge Rev 默认关闭 TCP 控制器，改用命名管道 `\\.\pipe\verge-mihomo-production-<hash>`，且配置文件里记录的管道名可能已过期。本项目运行时枚举管道，无需你在 Verge 里打开外部控制器。

**端口不是 7897 会怎样？**
不影响。`mixed-port` 从 `/configs` 实时读取。

**双击没反应？**
说明未能定位 Verge 可执行文件。会依次尝试常见安装路径与运行中进程的路径；仍失败请提 issue 并附上安装位置。

**命令行里 `npm start` 起不来？**
某些终端会注入 `ELECTRON_RUN_AS_NODE=1`，让 Electron 退化成 Node。`scripts/start.js` 已统一清除该变量。

**报 `Electron failed to install correctly`？**
`npm install` 时 Electron 二进制的下载可能被网络中断，且 postinstall 失败不一定报错。手动补下载：

```bash
# Windows (cmd)
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && node node_modules/electron/install.js

# macOS / Linux
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
```

成功后 `node_modules/electron/path.txt` 应有内容。

**`npm run pack` 卡住不动？**
打包器在重新下载 Electron 完整包。带上镜像变量可命中本地缓存，几秒完成：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm run pack
```

**会不会把访问过的网址传出去？**
不会。日志只记录状态跃迁（`from → to`、原因码、耗时、探测阶段），不记录任何 URL、连接目标或流量内容。唯一的外发请求是出口探测，依次尝试 `www.google.com/generate_204` 与 `cp.cloudflare.com/generate_204`。

## 贡献

欢迎 issue 与 PR。提交前请确保：

```bash
npm test        # 单元测试必须全绿
npm run check   # 在你本机跑通完整判定链
```

新增或修改状态判定时，请同步更新 `test/state.test.js` 中的用例，并在 `docs/REQUIREMENTS.md` 记录设计取舍。若改动涉及平台差异，请注明验证过的操作系统。

详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 更新日志

版本变更与修复项的完整记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE)
