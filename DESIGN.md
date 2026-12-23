# Phonalyze 界面设计规范

新功能先复用现有的工作区和控件。调音、过滤等即时操作放在对应视图附近。需要自己的预览和时间轴时，可以像视频制作一样使用独立工作区。

## 一个主题，两种用法

`theme.js` 是配色的唯一来源。内置方案在 `presets` 中定义，`palette()` 生成完整色板。CSS 使用短横线命名，Canvas 读取同名的驼峰属性。切换主题无需加载网络资源。

| 用途 | CSS | Canvas |
| --- | --- | --- |
| 页面、卡片、控件 | `--bg`、`--card`、`--raised` | `bg`、`card`、`raised` |
| 分隔、边框 | `--line`、`--border` | `line`、`border` |
| 正文、辅助文字、单位 | `--fg`、`--secondary`、`--muted` | `fg`、`secondary`、`muted` |
| 强调、强调色上的文字 | `--accent`、`--on-accent` | `accent`、`onAccent` |
| 选中底色、文字 | `--selected`、`--accent-soft` | `selected`、`accentSoft` |
| 主轨曲线、跟唱曲线 | `--pitch`、`--take` | `pitch`、`take` |
| 置信度、当前音高、错误 | `--signal`、`--danger` | `signal`、`danger` |
| 钢琴卷帘、音块 | `--grid`、`--grid-alt`、`--block` | `grid`、`gridAlt`、`block` |

- CSS 透明叠层使用 `color-mix(in srgb,var(--accent) 12%,transparent)`。Canvas 色板提供六位十六进制，可用 `paint.pitch+'33'` 添加透明度。封面插画保留作品原色。
- 常规文字与面板背景的对比度至少为 4.5∶1。选中状态还要有描边、图标或文字标记。重要按钮使用 `aria-label`，切换项使用 `aria-pressed` 或原生表单控件。
- 新主题在 `presets` 增加一项并提供从低到高的频谱色阶。工作台和视频下拉选项会自动读取。新增颜色用途时在 `palette()` 中派生，并补充测试。

## 控件与布局

`components.css` 中的基础组件在各工作区之前加载。使用系统字体，数字和时间使用 `var(--num)`。常用标签使用 `--font-label`（13 px），间距使用 `--gap`（8 px），控件与卡片圆角分别为 8 和 15 px。图标由 `icons.js` 绘制，默认 20 px，沿用 `currentColor`。

```html
<section class="card">
  <h2><i data-i="wave"></i>演唱复盘</h2>
  <label class="pref">显示原唱<input class="switch" type="checkbox"></label>
  <button class="btn primary">开始复盘</button>
</section>
```

卡片内部留白由工作区控制。操作区使用 `.btn`、`.icon-btn` 和 `.popover`。对话框复用 `dialog`、`.dialog-title`、`.dialog-buttons`。小窗口优先缩短非必要文字，关键按钮保持可见，长列表在卡片内部滚动。

## 画布与视频

每次绘制工作台时读取 `Theme.current`。缓存已着色的像素时把 `Theme.revision` 纳入缓存键，或像频谱一样只在色阶变化时清空图块。音频、音符和分析结果不依赖主题。

```js
const paint=Theme.current;
ctx.strokeStyle=paint.pitch;
```

视频预览与导出使用 `filmProject` 解析的 `project.palette`。Worker 没有 DOM，只读取传入的色板。创建新任务时固定颜色，避免渲染途中出现跳色。封面取色仅处理本机的封面数据，图像缺失、读取失败或全灰时回退到星夜紫。
