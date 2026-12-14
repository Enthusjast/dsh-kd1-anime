# dsh-kd1-anime

在 DeepSeek Harness 里用中文提问、画图、改一个条件，再读出某一点的值。对话由 dsh 管理，计算和 ManimGX 渲染在本机完成。插件不请求模型，也不需要额外的模型密钥。

| 学习问题 | 模型 | 可观察的内容 |
| --- | --- | --- |
| 两点重合时，为什么不能直接算割线斜率？ | `calculus.secant` | 平方函数与绝对值函数的增量、差商、单侧导数、切线 |
| 摆球重一倍，周期会变吗？ | `mechanics.pendulum` | 同时钟角度曲线、同向过零、非线性与小角近似、机械能 |
| 变换后反向的向量还是特征向量吗？ | `linear.map2d` | 实矩阵与列向量、行列式、特征值与方向 |

默认输出中文 PNG；仅单摆可选 30 fps 的 MP4。没有实时拖拽、任意表达式求值或自由 Python 执行。用户仅需要解释时，无需调用插件。

## 安装预构建包

目标为 Linux / WSL2 x64、**dsh 0.3.0-rc.2** 的 Web 标准预设。Node 版本须满足 `^24.22.3 || >=26.13.1`。准备 pnpm 11.28.5、uv 和可用的 dsh 文件沙箱。首次准备 Python 时需要下载 wheel；启动插件不会安装软件。

```sh
dsh --version
dsh plugin --profile web add ./dsh-kd1-anime-0.1.0.tgz
KD1="${DSH_HOME:-$HOME/.dsh}/profiles/web/node_modules/dsh-kd1-anime"
node "$KD1/dist/env.js" setup
node "$KD1/dist/env.js" doctor
dsh web
```

`setup` 依据随包的 `uv.lock` 在 `~/.local/share/dsh-kd1-anime/0.1.0` 建立专用环境，含工作进程、GX 和字体。`doctor` 在临时目录检查 Python、导入、中文公式静帧和实际短片编码。无需 TeX、ManimCE、Slurm 或外部 FFmpeg 命令。若 dsh 使用其他 home，请把 `KD1` 指向实际安装路径。pnpm 可能提示缺少 peer；插件运行时由 dsh 解析宿主包，不要在 profile 里再装一套宿主。

已有专用环境时，可跳过 `setup`。环境须安装匹配的 `kd1-learning` 及其锁定依赖，可运行 `node "$KD1/dist/env.js" doctor /绝对路径/bin/python`。在相应 profile 的 `cordis.patch.yml` 中加入以下条目，替换示例路径，重启 dsh：

```yaml
- id: kd1-learning
  config:
    python: /opt/kd1/bin/python
    timeoutMs: 120000
```

不要把解释器装在 `/tmp`：bwrap 可能向进程提供空的 `/tmp`。只读会话或没有可用文件沙箱时，先处理工作区授权或宿主配置，插件不会自行放宽权限。

## 开始实验

在本地可写工作区选标准模式，输入「用 kd1-learning 画出 $f(x)=x^2$ 在 $x_0=1$、$h=1$ 时的割线，告诉我看哪里」。再问「靠近到 0.1」「从左边呢」「那就取零」。模型能否看图由宿主的能力声明和附件策略决定；没有图片输入时，按结构化读数讲解。

- `kd1_visualize` 新建实验，返回 `experimentId` 和 `revision`。
- `kd1_compare` 以 `baseRevision` 为父版本，`changes` 填新值，其余继承。`differences` 是新值减基准值，只列两边都有数值且单位一致的量。
- `kd1_probe` 用 `revision`、`axis`、`at`、`quantities` 只读探查。单摆的 `time` 是物理秒，不是帧号。

重启后在同一工作区引用实验 ID 和版本号。`kd1-experiments/` 下的 `exp_…/版本号/revision.json` 保存参数与读数，`artifacts/` 存放图片、视频和复用索引。分享时请保留需要的媒体文件，或让 dsh 使用 `present` 交付。

## 卸载与清理

```sh
# 可选：先停止渲染，仅清除指定工作区的复用索引
node "$KD1/dist/env.js" clear-cache /绝对路径/工作区
dsh plugin --profile web remove dsh-kd1-anime
```

卸载不删除实验、媒体或已准备的 Python 环境。手动移除旧环境前确认没有任务或其他 profile 在用。不要把整个 `artifacts/` 当临时目录清空，多份修订可能引用同一张图。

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

`test:release` 要求 PATH 中的 dsh 为上述精确版本，在临时 HOME 实际安装、启动两次 Web 标准预设、卸载并检查作品摘要。`pnpm pack` 构建本地 tarball，不发布。开发者可用 `pnpm setup:python` 和 `pnpm doctor` 准备默认环境；`uv sync` 建立的 `python/.venv` 是另一套测试环境。

源码仓库另含 `examples/learning.md` 和 `docs/compatibility.md`，分别记录对话、复核步骤、兼容范围和安全边界。项目许可见 `LICENSE`。
