# dsh-kd1-anime

在 DeepSeek Harness 里直接说想学什么。可以给出一段课文、一道题、一个流程，或自己遇到的困惑。**不用选课程、找模型编号，也不用写代码。**

> 用图解释什么是倒叙。就拿我昨天错过末班车、走路回家的经历举例。
>
> 换成我忘记带伞，淋湿了衣服。两种顺序并排看。

> 用动画演示数据包从电脑传到服务器，传输需要两秒。停在第 1 秒时，数据包在哪？如果延迟变成四秒呢？

dsh 负责理解材料、组织讲解和设计画面。插件用一套通用的 ManimGX 绘图能力把它画出来：文字、方框、点、线、箭头、圆和参数曲线可以组合、随时间变化或分步出现。数值读数完全可选。**没有按学科或题型注册的求解器。** 图解能演示给定的关系，不能替代查证、数学证明或经过验证的专业模拟。

## 安装预构建包

目标为 Linux / WSL2 x64、dsh **0.3.0-rc.2** 的 Web 标准预设。准备符合 `^24.22.3 || >=26.13.1` 的 Node.js、pnpm 11.28.5、uv 和可用的 dsh 文件沙箱。安装插件本身不会运行 Python。显式准备环境时需要下载依赖，日常绘图在本地完成，不需要额外模型密钥。

```sh
dsh --version
dsh plugin --profile web add ./dsh-kd1-anime-0.2.0.tgz
KD1="${DSH_HOME:-$HOME/.dsh}/profiles/web/node_modules/dsh-kd1-anime"
node "$KD1/dist/env.js" setup
node "$KD1/dist/env.js" doctor
dsh web
```

`setup` 按随包的 `uv.lock` 在 `~/.local/share/dsh-kd1-anime/0.2.0` 安装工作进程、ManimGX 和字体。`doctor` 检查解释器、依赖、中文符号、静图和视频编码。无需 TeX、ManimCE、集群或外部 FFmpeg 命令。dsh 运行时会提供宿主 peer，不要在 profile 里再装一套宿主。

**从 0.1.0 升级**：安装新包后重新 `setup`。若手动配置过解释器，请改用新环境。0.2.0 的协议 v2 保存用户主题和完整场景，旧版的参数记录没有场景，不能直接派生。旧图、视频和记录仍在原目录；可让 dsh 依据原问题重新画图。不要把旧的 `model` 参数传给新接口。

已有专用 Python 环境时，可跳过 `setup`。环境须安装匹配的 `dsh-kd1-anime` 工作进程及其锁定依赖。先运行 `node "$KD1/dist/env.js" doctor /绝对路径/bin/python`。在对应 profile 的 `cordis.patch.yml` 加入以下条目，替换路径后重启：

```yaml
- id: dsh-kd1-anime
  config:
    python: /opt/kd1/bin/python
    timeoutMs: 120000
```

不要把解释器装在 `/tmp`：bwrap 可能向进程提供空的 `/tmp`。只读会话或没有可用文件沙箱时，先处理工作区授权或宿主配置，插件不会自行放宽权限。

## 使用与追问

在本地可写工作区选标准模式，说「用 dsh-kd1-anime 帮我画出……」。只要求解释时可以不出图。默认输出 PNG；需要演示变化时可指定 MP4，1280×720、30 fps，最长 10 秒。更长的学习内容可拆成多次讲解。

- `kd1_visualize`：由 dsh 将内容编排为 `topic` 和 `scene`，可选 `parameters`。工具不把标题发给另一个模型。返回 `experimentId`、`revision`、文件路径和实际读数。
- `kd1_compare`：从 `baseRevision` 派生，`changes` 只填要修改的既有数字或短文本参数。两幅图共用布局与时间轴。改图解结构或换主题时新建场景。
- `kd1_probe`：只读指定 `revision`。`axis` 可选时间 `t` 或该场景的数值参数名，`at` 为目标值。`quantities` 可选；没有读数的图也能查看特定时刻。

重启后在同一工作区按实验 ID 和版本号继续。图和短片位于 `kd1-experiments/artifacts/`，修订记录在 `kd1-experiments/exp_…/版本号/revision.json`。是否能向模型附图取决于宿主能力和策略。学习材料可能出现在本地记录、附件和宿主对话中，注意隐私。

## 卸载与清理

```sh
# 可选：停止渲染后只清除指定工作区的复用索引
node "$KD1/dist/env.js" clear-cache /绝对路径/工作区
dsh plugin --profile web remove dsh-kd1-anime
```

卸载不删除修订、媒体或 Python 环境。旧环境无人使用时可单独移除。不要把 `artifacts/` 当临时目录清空，多份修订可能引用同一张图。

## 从源码构建

```sh
pnpm install --frozen-lockfile
uv sync --project python --locked --python 3.13
pnpm typecheck
pnpm test:unit
pnpm test:contract
uv run --project python pytest
pnpm test:dsh
pnpm test:release
pnpm pack
```

`test:release` 需要 PATH 里有指定版本的 dsh，在临时 HOME 实际安装、启动两次 Web 标准预设、卸载并检查作品摘要。`pnpm pack` 仅创建本地 tarball。`pnpm setup:python` 准备默认环境，`pnpm doctor` 运行自检，`python/.venv` 是独立的开发环境。

[场景参数与示例](skills/dsh-kd1-anime/references/scene.md) · 源码仓库另含 `examples/learning.md` 和 `docs/compatibility.md`。许可见 `LICENSE`。
