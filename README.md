# Codex Synapse

Codex 本机会话地图。按工作区查找会话，沿着卡片和连线回顾每一轮对话，从选定的历史回合创建 Codex 原生分支。

## 在 Codex 桌面客户端安装

需要 Node.js 22 或以上，以及支持 MCP Apps 入口的 Codex 桌面客户端。请确认终端能运行 `node` 和 `codex`。

### 从 GitHub 安装

```console
codex plugin marketplace add ironmanc2014/codex-synapse
codex plugin add codex-synapse@codex-synapse-local
```

### 从本地源码安装

在终端进入包含本 README 的项目根目录，然后运行以下命令。

```console
codex plugin marketplace add .
codex plugin add codex-synapse@codex-synapse-local
```

### 打开会话地图

安装后完全退出并重开 Codex，在左侧栏点击「会话地图」进入整页画布。会话右侧面板的「新建标签页 → 更多工具 → 插件和 MCP」也提供「会话地图」入口。客户端会启动插件的本地进程，从安装者自己的 Codex 会话读取数据。

从 GitHub 安装的用户可以运行 `codex plugin marketplace upgrade codex-synapse-local` 刷新来源，再运行安装命令。卸载使用 `codex plugin remove codex-synapse@codex-synapse-local`。

## 在浏览器中启动

需要 Node.js 22 或以上。读取真实会话还需要可执行的 Codex CLI。Windows 上可以通过 `CODEX_BIN` 指向桌面应用附带的 `codex.exe`，也可以使用 `PATH` 中的 `codex`。

在终端进入项目根目录并启动服务。

```console
npm start
```

浏览器访问 [127.0.0.1:4317](http://127.0.0.1:4317)。端口可用 `npm start -- --port 4318` 修改。

只想看交互时，运行 `npm run demo`。演示模式用内置示例，可以拖卡片、查看工具活动和创建临时分支。服务也支持从真实会话界面切换到示例。

## 会话地图

- 左栏按工作目录分组，可以在当前目录已加载的会话中查找标题或预览。点选一个会话可查看其分支关系，使用「加载更多」读取下一页会话。
- 拖动空白处平移，拖动卡片调整位置。`Ctrl` 或 `⌘` 加滚轮缩放，画布获得焦点时也可按 `+`、`-`、`0`。
- 点击卡片查看提问、Codex 回复和折叠的工具活动。点击「从此回合分支」会创建新的 Codex 会话，继承截至这一轮的历史上下文。
- 通过「在 Codex 中打开」进入桌面应用追问。完成后用页面右上角的刷新按钮更新地图。

## 实现

`server.mjs` 在本机回环地址上提供页面和 HTTP 接口。`codex.mjs` 通过 `codex app-server` 的 JSON-RPC 读取会话，并用 `thread/fork` 的 `lastTurnId` 创建历史分支。这一操作要求当前 Codex 二进制支持 `lastTurnId`。`public/graph.js` 利用父会话 ID 和继承回合的 ID 投影分支线，浏览器本地存储保存拖动坐标、折叠状态及地图上创建的分支锚点。原型以 Codex 原生会话作为会话内容来源，正文在打开会话时加载。

灵感与交互来自 [dsh-synapse](https://github.com/liangmianya/dsh-synapse)。接口行为见 [Codex App Server](https://learn.chatgpt.com/docs/app-server)、[桌面应用深链](https://learn.chatgpt.com/docs/app/commands#deep-links)和 [MCP Apps 客户端入口](https://developers.openai.com/plugins/build/extensions#sidebar-apps)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
