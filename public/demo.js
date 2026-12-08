const cwd = 'F:\\workspace\\agent-runtime';

function turn(id, question, paragraphs, command) {
  return {
    id, status: 'completed', items: [
      {type: 'userMessage', content: [{type: 'text', text: question}]},
      ...(command ? [{type: 'commandExecution', command, status: 'completed', aggregatedOutput: '所有检查通过。'}] : []),
      {type: 'agentMessage', text: paragraphs.join('\n\n')},
    ],
  };
}

const model = turn('demo-model', '梳理运行器的会话模型', [
  '现有运行器将会话、用户回合和工具事件写入同一条事件流。会话保留工作区和派生来源，每个回合关联一次用户输入、助手回复及其工具结果。',
  '画布以用户回合为节点，用实线连接同一会话的下一轮。派生会话保留历史截止点，在分叉处用另一种线型连接。',
], 'node --test test/session.test.js');

const index = turn('demo-index', '设计增量会话索引', [
  '索引保存会话 ID、更新时间、已索引的字节偏移和短预览。加载会话时从上次偏移继续消费完整记录，遇到末行未写完就保留偏移等待下次刷新。',
  '使用稳定的回合 ID 连接相邻节点。会话日志缩短或替换时，针对该日志重建索引。',
], 'node --test test/index.test.js');

const current = turn('demo-canvas', '把对话轮次投影到画布', [
  '### 投影规则',
  '把每次用户提问及本轮回复投影为一张卡片，卡片标题取用户提问。工具过程放进详情面板，浏览画布时可以沿着连线回看方案的演进。',
  '| 内容 | 画布表示 |\n| --- | --- |\n| 回合 | 独立卡片 |\n| 连续追问 | 实线 |\n| 派生会话 | 虚线 |',
  '```js\nconst graph = projectGraph(threads);\nrenderMap(graph);\n```',
  '画布和会话使用独立的数据模型。节点位置记录在浏览器里，创建分支时交给运行器从所选回合复制上下文。',
], 'node --test test/projection.test.js');

const alternative = turn('demo-alt', '试一下不依赖索引的方案', [
  '轻量方案可以直接查询运行器已有的会话目录，打开某个会话时再按需加载回合。首屏请求只包含目录元数据。',
  '这个方案适合先验证分支交互。等遇到跨会话全文检索的需求，再为索引定义缓存策略。',
]);

const compare = turn('demo-compare', '比较两种加载方案', [
  '按需查询的实现更短，也能跟随会话原生状态。增量索引能支持更高效的跨会话搜索，但需要处理日志截断和重建。',
]);

const audit = turn('demo-audit', '补齐运行状态的排查路径', [
  '在回合详情显示运行状态和工具摘要。超时可以定位到具体工具调用，失败步骤保留退出码与错误信息。',
]);

export const demoThreads = [
  {id: 'demo-main', cwd, name: '会话地图原型', updatedAt: 1796629200, turns: [model, index, current]},
  {id: 'demo-branch', cwd, name: '按需加载方案', updatedAt: 1796625000, forkedFromId: 'demo-main', turns: [model, alternative, compare]},
  {id: 'demo-notes', cwd, name: '运行状态排查', updatedAt: 1796533800, turns: [audit]},
  {id: 'demo-lab', cwd: 'F:\\workspace\\tooling-lab', name: '工具调用实验', updatedAt: 1796446800, turns: [audit]},
];
