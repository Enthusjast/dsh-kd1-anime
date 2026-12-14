# 编排一张图或一段短片

把学习者的原话转成工具参数。示例是画法，不是可选课程。新主题直接组织图元，绝不查找题型编号。

## 不需要公式的图解

用户：「我总是把故事发生的顺序和作者写作的顺序混在一起。用先写结果再回忆起因的例子。」

`kd1_visualize`：

```json
{
  "topic": "倒叙：从结果讲起",
  "parameters": {"cause":"错过末班车", "effect":"步行回家"},
  "scene": {
    "subtitle": "同一件事，两种顺序",
    "elements": [
      {"type":"text", "x":1.3, "y":4.5, "label":"发生顺序"},
      {"type":"box", "x":4.5, "y":4.5, "width":3.2, "height":1, "label":"{cause}"},
      {"type":"arrow", "x":6.3, "y":4.5, "x2":7.6, "y2":4.5},
      {"type":"box", "x":9.4, "y":4.5, "width":3.2, "height":1, "color":"gold", "label":"{effect}"},
      {"type":"text", "x":1.3, "y":1.5, "label":"讲述顺序"},
      {"type":"box", "x":4.5, "y":1.5, "width":3.2, "height":1, "color":"gold", "label":"{effect}"},
      {"type":"arrow", "x":6.3, "y":1.5, "x2":7.6, "y2":1.5},
      {"type":"box", "x":9.4, "y":1.5, "width":3.2, "height":1, "label":"{cause}"}
    ]
  }
}
```

告诉学习者先看金色框的位置。若要换故事，用先前的实验 ID 和修订号调用 `kd1_compare`，例如 `changes:{"cause":"忘记带伞","effect":"淋湿衣服"}`。

## 让过程随时间变化

用户：「画一个数据包从发送端到接收端的动画，让我看到延迟。」

```json
{
  "topic":"传播需要时间",
  "parameters":{"delay":2},
  "output":"mp4",
  "scene":{
    "duration":4, "time":1,
    "assumptions":["只示意单向传播，不含排队和处理；延迟用秒表示。"],
    "elements":[
      {"type":"box", "x":1.5, "y":3, "width":2, "height":1, "label":"发送端"},
      {"type":"box", "x":10.5, "y":3, "width":2, "height":1, "label":"接收端"},
      {"type":"line", "x":2.5, "y":3, "x2":9.5, "y2":3, "color":"muted"},
      {"type":"point", "x":"2.5 + 7 * min(t/delay, 1)", "y":3, "color":"gold"}
    ],
    "readings":[{"name":"progress", "label":"路径进度", "expr":"100 * min(t/delay, 1)", "unit":"%"}]
  }
}
```

`kd1_probe` 的 `axis:"t", at:1, quantities:["progress"]` 查看第 1 秒；`kd1_compare` 的 `changes:{"delay":4}` 看同一时刻的位置变化。说明示例的 `delay` 必须为正。

## 字段约定

- `topic` 最多 64 字符，`scene.subtitle` 最多 80。`parameters` 最多 16 个自取名称的参数；数字或最多 40 字符的短文本。名称以 ASCII 字母开头，后接字母、数字或下划线，共不超过 32 字符。避开关键字、函数名、`pi`、`e`、`t`、`u`、`constructor`、`prototype`。
- `scene.elements` 共 1–32 项。所有图元都要 `type,x,y`。`point` 是点；`text` 必须给 `label`；`circle` 要 `radius`；`box` 要 `width,height`。后三者以位置为中心。`line`、`arrow` 从给定位置连到 `x2,y2`。`curve` 的两个坐标按变量 `u` 采样，区间 `from < to`，默认 0 到 1。例如 `{"type":"curve","x":"u","y":"sin(u)","from":-3,"to":3}` 需要调整坐标窗口。曲线和直线可设 `dashed:true`。
- `label` 为纯文本（替换后不超过 64 字符），可写 `{参数名}`。数学文字用 Unicode，如 `θ`、`x²`，不传 TeX、HTML、Typst。颜色 `teal/gold/blue/purple/white/muted/red`。先绘制背景线，再画重点。避免长句和标签交叠，留出边距。
- 显示坐标轴设 `axes:true`。`xMin,xMax,yMin,yMax` 默认 `0,12,0,6`，每轴跨度至少 0.000001。`xLabel,yLabel` 可写轴名和单位。`duration` 为 0.1–10 秒，默认 3；`time` 为静帧与数值读数的时刻，默认 0。图元的 `start,end` 控制可见区间；不要在片段最后一瞬间才出现关键信息。
- 坐标、尺寸和 `readings[].expr` 接受数字或短算式。可用数字参数、`pi,e,t`、仅曲线坐标可用的 `u`，以及 `+ - * / **`、括号、比较、`a if 条件 else b`、`sin cos tan sqrt abs exp log min max`。角度用弧度。输入数值范围 ±10⁶，表达式最多 160 字符、64 个计算节点、16 层，幂指数绝对值不超过 64。不可使用属性、索引、导入、脚本和自定义函数。
- 可选 `readings` 最多 5 项，`name` 唯一，必填 `expr`；`unit` 默认 `1`，可加短 `label`。`assumptions` 最多 6 条。不能从离散采样推断严格证明，也不要把演示中设定的数值当成材料里的事实。
