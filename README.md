<h1 align="center">Codex Synapse</h1>

<p align="center">
  <strong>在 Codex 里，把长对话展开成会话地图。</strong><br>
  逐轮阅读、对照不同分支，从关键回答继续追问。
</p>

<p align="center">
  <a href="https://github.com/ironmanc2014/codex-synapse/releases/latest"><img src="https://img.shields.io/github/v/release/ironmanc2014/codex-synapse?style=flat-square&amp;label=release&amp;color=2563eb" alt="最新发布版本"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933?style=flat-square&amp;logo=node.js&amp;logoColor=white" alt="需要 Node.js 22 或以上"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT 许可证"></a>
  <a href="https://github.com/ironmanc2014/codex-synapse/stargazers"><img src="https://img.shields.io/github/stars/ironmanc2014/codex-synapse?style=flat-square&amp;logo=github&amp;label=stars&amp;color=f59e0b" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="#快速安装">快速安装</a> ·
  <a href="#功能亮点">功能亮点</a> ·
  <a href="#使用指南">使用指南</a> ·
  <a href="#版本记录">版本记录</a> ·
  <a href="https://github.com/ironmanc2014/codex-synapse/issues">反馈与建议</a>
</p>

排查一个问题、试过几条方案之后，关键决定可能散在不同会话里。Codex Synapse 按工作区整理本机 Codex 会话，用卡片展示每轮提问与回复，用连线标出分支的来处。找到想继续的一轮，就能阅读原文、创建分支，或带着引用回到 Codex。

![Codex Synapse 会话地图，显示会话卡片、分支连线和右侧轮次详情](docs/images/conversation-map.webp)

<p align="center"><sub>会话地图与轮次详情。截图使用项目自带的示例。</sub></p>

## 功能亮点

| 功能 | 可以怎么用 |
| --- | --- |
| 🗺️ **会话地图** | 按工作区浏览会话，聚焦一条会话及其派生分支。卡片可拖动、后续可折叠，画布可平移和缩放。 |
| 📖 **沿分支阅读** | 在右侧读完整问答和工具活动，用上一轮、下一轮沿高亮路径翻阅，到分叉处选择路线。 |
| 🌿 **原生分支** | 从一轮历史回答创建新的 Codex 会话，沿用该轮之前的对话。 |
| ⚖️ **任意两轮对照** | 并排查看选中的两轮，找到共同起点，再沿两条路径逐轮比较。 |
| 🔎 **轮次搜索** | 搜当前会话或全工作区的提问和回复，高亮命中片段，自动展开折叠路径并定位。 |
| ⭐ **轮次收藏** | 按工作区收藏关键回复，重开应用后从左栏回到那一轮。 |
| 💬 **引用追问** | 选中回答里的文字，补写问题或插入常用短语，一键复制草稿并打开目标会话。 |
| 🗂️ **会话归档** | 使用 Codex 的归档与恢复功能，在地图里查看同一份归档列表。 |
| 🎨 **主题与字号** | 界面默认跟随 Codex 主题，也可在设置中调整主题、阅读字号和滚轮方式。 |

## 快速安装

需要 **Node.js 22+** 和支持 MCP Apps 入口的 **Codex 桌面客户端**。在终端确认 `node --version` 和 `codex --version` 均可运行。

```console
codex plugin marketplace add ironmanc2014/codex-synapse
codex plugin add codex-synapse@codex-synapse-local
```

完全退出并重开 Codex，在左侧栏打开 **会话地图**。也可以从会话右侧的 **新建标签页 → 更多工具 → 插件和 MCP** 进入。

<details>
<summary><strong>从本地源码安装</strong></summary>

在项目根目录运行以下命令，然后重开 Codex。

```console
codex plugin marketplace add .
codex plugin add codex-synapse@codex-synapse-local
```

</details>

<details>
<summary><strong>升级或卸载</strong></summary>

从 GitHub 安装的用户可刷新 marketplace 并重新安装。升级后请重开 Codex。

```console
codex plugin marketplace upgrade codex-synapse-local
codex plugin add codex-synapse@codex-synapse-local
```

卸载可运行 `codex plugin remove codex-synapse@codex-synapse-local`。

</details>

## 使用指南

### 沿着会话读下去

左侧选择工作区和会话，在 **全工作区** 与 **聚焦会话** 间按需切换。单击卡片打开右侧详情，用 **上一轮** 和 **下一轮** 翻阅。阅读时，画布会高亮当前路线并保留缩放和位置。点 **返回起点**，回到最初打开的轮次。

卡片正文可独立滚动，点 **工具活动** 可查看调用过程。卡片边缘的折叠按钮可收起后续，底部的 **归档** 会归档整条会话。左栏底部的 **已归档** 提供恢复入口。

### 对照两条路线

从任意一轮的详情点 **选作对照**，再打开另一轮，点 **与已选轮次对照**。弹窗先并排展示所选回答，可以展开共同起点、从头逐轮查看，也可以跳回所选轮次。在已有分叉的轮次，也可以直接点 **分支对照** 选择两条路线。

要从过去的回答继续另一条路线，点该轮旁的分支图标，或在右侧详情点 **创建分支**。新会话继承到所选轮次为止的历史。

![Codex Synapse 的深色分支对照，左右分别显示不同路线的回复](docs/images/branch-comparison.webp)

<p align="center"><sub>左右分别查看两条路线，顶部可展开共同起点。</sub></p>

### 找到关键轮次，再继续追问

1. 点地图工具栏的 **搜索轮次**，输入关键词。选中结果后，地图会展开对应路径并定位到该轮。
2. 在详情点 **返回搜索结果** 可继续查看同一份列表，点 **回到搜索前** 可恢复原先的选中轮次和视角。
3. 用详情顶部的收藏图标保存关键轮次，再从左栏 **收藏** 打开。
4. 从 Codex 会话右侧的标签页打开 **会话地图**。客户端支持插件发送消息时，可在地图上点 **追问此会话**，直接发送给该标签所在的原生会话。
5. 选中回复里的文字，用 **继续追问** 或对照页的 **引用到会话** 写好草稿，再复制并打开 Codex 会话粘贴发送。会话末轮的 **＋** 也可打开追问草稿。

地图顶部的 **对话** 与卡片底部的 **Codex** 会打开对应的原生会话。发送追问或回到地图时，地图会补读有变化的会话并保留当前视角。逐轮定位可在地图和详情里完成。

### 操作与快捷键

拖动卡片上方的手柄可调整位置。拖动画布空白处、按住空格拖动或用中键可平移。用 `Ctrl` 或 `⌘` 加滚轮在指针处缩放，点缩放百分比查看适配选项。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl` / `⌘` + `Shift` + `F` | 打开轮次搜索 |
| `F` | 居中所选卡片，保留缩放 |
| `V` / `H` | 切换选择阅读或平移模式 |
| `+` / `-` / `0` | 放大、缩小或恢复 100% |
| `Shift` + `1` / `2` | 适配当前范围或所选卡片 |
| `?` | 查看画布快捷键 |

## 浏览器体验

在项目根目录运行 `npm run demo`，再打开本机页面。演示模式使用内置示例，可体验拖动卡片、读取详情和对照分支。[打开本机预览](http://127.0.0.1:4317/)

<details>
<summary><strong>从浏览器查看本机会话</strong></summary>

在项目根目录运行 `npm start`。真实会话需要可执行的 Codex CLI。Windows 上可将 `CODEX_BIN` 指向桌面应用附带的 `codex.exe`，或使用 `PATH` 里的 `codex`。

- `npm start -- --port 4318` 可更改监听端口。
- `npm start -- --base-path /synapse` 可在 `/synapse/` 子路径提供页面和接口。

</details>

## 版本记录

**0.8.0** 加入搜索往返、轮次收藏与任意两轮对照。大工作区按视口渲染卡片和连线，减少打开地图与平移时的绘制量。[查看版本发布说明](https://github.com/ironmanc2014/codex-synapse/releases/tag/v0.8.0)

## 实现

桌面插件由 `mcp.mjs` 提供页面，浏览器模式由 `server.mjs` 在本机回环地址提供页面和 HTTP 接口。`codex.mjs` 通过 Codex App Server 读取会话、创建分支及处理归档。地图布局、折叠状态、外观设置和收藏保存在本地。

会话地图的设计灵感来自开源项目 [dsh-synapse](https://github.com/liangmianya/dsh-synapse)。

相关接口可查阅 [Codex App Server](https://learn.chatgpt.com/docs/app-server)、[桌面应用深链](https://learn.chatgpt.com/docs/app/commands#deep-links)和[插件入口](https://developers.openai.com/plugins/build/extensions#sidebar-apps)。

## 许可证

本项目采用 MIT 许可证。[查看 LICENSE](LICENSE)
