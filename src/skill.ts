// Standalone development checkouts can omit the optional authoring handbook.
export const minimalSkill = `---
name: dsh-kd1-anime
description: 按学习者的问题讲解或编写 ManimGX Python 场景，检查、测量和交付同一份源码的结果。
---
能直接解释就不出图。绘图只写独立 .py，使用 kd1_scene inspect 冻结源码，再按修订调用 frame、render 或 measure。describe 只读历史。执行未授权或隔离不可用时只解释或交付未执行源码，不能用 shell 绕过。只描述真正看过的帧，场景计算值不等于独立证明。
简单任务自己完成；易错条件可请一人独立验算。两景由主讲和另一位作者分别写，确需接管时再考虑任务板。已有充分证据就停止。按需补前置或给一道变式，可随时跳过。
inspect 可传数值 parameters，按 instanceId 与 inspectionId 取帧、读数。图形、标签与独立推导不一致就改稿；无法读图明确未核实。主讲实际复核后才用 select 保存，describe 按 step 恢复，按要求用 notes 保存相对链接笔记。`
