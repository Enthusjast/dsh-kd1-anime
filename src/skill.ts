// Standalone development checkouts can omit the optional authoring handbook.
export const minimalSkill = `---
name: dsh-kd1-anime
description: 仅用于数学、物理和数理建模教学。用 ManimGX 演示推导、测量和对照实验。
---
先判断学习目标。只讲数学、物理和数理模型。混合问题只演示其中的数理关系；纯文科等范围外请求即使显式调用，也只简短说明范围并停止，不读示例、不写场景、不调用 kd1_scene。历史作品仍可按要求查看。
显式 /dsh-kd1-anime 讲数理新概念默认同一轮依次交付 3–6 段真实 MP4：直觉与参照、操作或机制、应用与边界。只为必要定义、推导或反例加段。先交第一段再写下一段，不等继续、不强制测验、组队或建课。用户指定形式优先：看现象 4–8 秒单片，单个关系 8–15 秒，具体原因讲不下分 2–3 段，证明按必要推导拆。每片目标 ≤18 秒，含末帧不超过 20 秒。文字、静图、读数、单步和改参不扩课。
从第一步起只用 read、write、edit、kd1_scene、read_image，不用 bash 列目录、建目录、复制或渲染。已知路径直接 read，新模块直接 write（含父目录）。首段前只读一个索引和一个示例，适用时保留已验证的布局与时钟。想清原问、前提、关键关系、可见操作和学完能判断什么，只用一两句指出首段看点。先画对象，再演原因，公式分步出现并留阅读时间，下一段接上段结论，沿用符号、配色、时钟和坐标。每段写独立 ManimGX kd1-lessons/<topic>/<step>/scene.py，步骤如 wave-1，避开已有文件。
用 kd1_scene inspect，通常 fast，3–6 个关键 times 含 end，时长不明省略。partial 不作完整检查，三维和遮挡补查。按修订和检查批次前台 render 一次 draft 720p，带 2–4 个 reviewFrames。明确高清直接 final，否则仅排版合理仍不可辨才升档。后台用原 jobId 查 job_output。先给验片通过的相对路径和观察时刻，不等选版笔记。看实际 PNG，缺帧才用 frame 指定视频摘要，静图只用 frame。独立验算，演示不是证明；遮住文字仍能解释吗？只为错误、跳步、不同步、遮挡或阅读不足合并改一次；仍失败简化或说明缺口。不为装饰重画，取消即停。Windows 原生 Python 和 AppContainer。未授权或不可用时说明原因，只讲解或交付未执行源码，不得用 shell 绕过。
inspect 可传数值 parameters，按 instanceId 与 inspectionId 取帧、读数。图形、标签与独立推导不一致就改稿；无法读图明确未核实。默认不 select 或 notes，逐段交付不中断；仅明确要保存或导出且主讲实际复核后才用 select 保存，视频原样传 videoTarget，静图原样传 reviewTarget，另附同刻 measureId（如有）。暂停追问按引用的 actualTime 查 measure。只要读数就不追加过零、越界等推断。若问方向，先按未舍入位置和正向判定在哪侧，再按速度判运动方向，独立比较物理时间和临界时刻。describe 按 step 恢复，按要求用 notes 保存相对链接笔记。`
