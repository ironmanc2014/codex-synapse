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

可以通过 `npm start -- --base-path /synapse` 把页面和接口挂在 [127.0.0.1:4317/synapse/](http://127.0.0.1:4317/synapse/)。

只想看交互时，运行 `npm run demo`。演示模式用内置示例，可以拖卡片、查看工具活动和创建临时分支。服务也支持从真实会话界面切换到示例。

## 会话地图

- 界面默认跟随 Codex 外观。设置里可切换主题、阅读字号、滚轮模式和速度、常用追问词与草稿快捷键。
- 切换「全工作区」和「聚焦会话」浏览全部会话或选中会话的分支。左栏可以切换工作区或查找会话。
- 用卡片上方的手柄调整位置，拖动空白区域、按住空格拖动或用中键平移。`Ctrl` 或 `⌘` 加滚轮缩放，缩放百分比可打开适配选项。画布获得焦点时按 `?` 查看快捷键。
- 卡片正文可以独立滚动，保留标题、代码、列表和表格。「详情」打开完整会话并定位到该轮。边缘的按钮可以折叠后续回合或从这里创建原生分支。
- 打开卡片后，在右侧详情逐轮阅读，遇到分叉可以选择路线。地图会高亮阅读路径，保留缩放和位置，也可以用「返回起点」回到最初打开的轮次。
- 在有分叉的会话详情里点「分支对照」，可以展开共同起点、选择两条路线并同步逐轮翻阅。选中回复文字后点「引用到会话」，即可把它整理成草稿，复制到剪贴板并打开选定的 Codex 会话。
- 地图工具栏的「搜索轮次」支持在全工作区或当前会话里搜提问和回复。用方向键和 Enter 选择结果，地图会展开并定位到那一轮。按 `Ctrl` 或 `⌘` 加 `Shift + F` 可以打开搜索。
- 从搜索结果打开详情后，「返回搜索结果」会恢复关键词、搜索范围和列表位置。「回到搜索前」会恢复原来选中的轮次和画布视角。
- 在轮次详情点收藏图标，可从左栏底部的「收藏」再次定位到该轮。收藏按工作区保存在本机。
- 在任意轮次的详情点「选作对照」，再到另一轮点「与已选轮次对照」。对照从两个所选轮次打开，可查看共同起点并沿各自路径逐轮阅读。
- 会话末轮的「＋」和详情里的「继续追问」会在卡片右侧打开草稿。可选中回复里的文字作为引用，再添加自定义短语。点「复制并打开原对话」后，在 Codex 里粘贴发送。
- 顶部「对话」或卡片底部「Codex」打开对应的原生会话。返回地图会刷新已保存的对话历史并恢复地图状态。逐轮定位在地图的「详情」中完成。
- 卡片底部「归档」适用于整条会话。左下角「已归档」可以查看并恢复会话。

## 与 dsh-synapse 的功能对照

| 原版功能 | Codex 版 |
| --- | --- |
| 工作区地图、聚焦、折叠、原生分支 | 按 Codex 工作目录和原生分支关系组织，保留卡片布局和镜头。 |
| 整轮详情、工具折叠 | 卡片显示有限长度的正文和工具数量，打开详情后读取完整内容。 |
| 引用和快捷追问 | 支持选中文字、编辑短语和保留当前打开期间的草稿。草稿复制到剪贴板，再在对应 Codex 会话中粘贴发送。 |
| 自由布局、快捷键、设置 | 支持拖动与复位顶部切换器、缩放、手势、主题和阅读字号。恢复默认设置保留卡片位置和折叠状态。 |
| 原生会话归档 | 按 Codex 的归档和恢复接口操作，地图重新读取相同的原生归档列表。 |
| 原生顶栏入口、切换时自动跟随宿主会话、跳到历史轮次 | Codex 插件入口位于侧栏或会话标签页。地图可以打开指定原生会话，并在地图详情精确定位轮次。宿主原生顶栏、任意会话的实时双向选中及原生聊天按轮次滚动需要宿主支持。 |

## 实现

`server.mjs` 在本机回环地址上提供页面和 HTTP 接口，桌面插件通过 `mcp.mjs` 提供同一画布。`codex.mjs` 通过 Codex App Server 的 JSON-RPC 读取会话，并用 `thread/fork` 的 `lastTurnId` 创建历史分支。画布根据原生会话和回合 ID 连接分支。本地存储保留画布视角、卡片坐标和折叠状态。

灵感与交互来自 [dsh-synapse](https://github.com/liangmianya/dsh-synapse)。接口行为见 [Codex App Server](https://learn.chatgpt.com/docs/app-server)、[桌面应用深链](https://learn.chatgpt.com/docs/app/commands#deep-links)和 [MCP Apps 客户端入口](https://developers.openai.com/plugins/build/extensions#sidebar-apps)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
