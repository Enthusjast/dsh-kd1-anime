// Standalone development checkouts can omit the optional authoring handbook.
export const minimalSkill = `---
name: dsh-kd1-anime
description: 按学习者的问题讲解或编写 ManimGX Python 场景，检查、测量和交付同一份源码的结果。
---
用户显式调用 /dsh-kd1-anime 讲解新主题默认要动画，不能仅给文字。先写独立 ManimGX .py，使用 kd1_scene inspect 检查，再按修订和检查批次 render 导出真实 MP4，传 reviewFrames 一次取最多四张复核帧，缺帧用 frame 指定视频摘要补取，提供可打开的视频路径及讲解。明确只要文字、静图、读数或复习时按要求，describe 可查历史。Windows x64 使用本机 Python 和 AppContainer。执行未授权或隔离不可用时说明具体原因，交付未执行源码或文字，不得用 shell 绕过。只描述真正看过的帧，场景计算值不等于独立证明。
简单任务自己完成；易错条件可请一人独立验算。两景由主讲和另一位作者分别写，确需接管时再考虑任务板。已有充分证据就停止。按需补前置或给一道变式，可随时跳过。
inspect 可传数值 parameters，按 instanceId 与 inspectionId 取帧、读数。图形、标签与独立推导不一致就改稿；无法读图明确未核实。主讲实际复核后才用 select 保存，视频原样传 videoTarget，静图原样传 reviewTarget，另附同刻 measureId（如有）。暂停追问按引用的 actualTime 查 measure，按未舍入量和物理时间独立验算。describe 按 step 恢复，按要求用 notes 保存相对链接笔记。`
