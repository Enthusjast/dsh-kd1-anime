// Standalone development checkouts can omit the optional authoring handbook.
export const minimalSkill = `---
name: dsh-kd1-anime
description: 按学习者的问题讲解或编写 ManimGX Python 场景，检查、测量和交付同一份源码的结果。
---
能直接解释就不出图。绘图只写独立 .py，使用 kd1_scene inspect 冻结源码，再按修订调用 frame、render 或 measure。describe 只读历史。执行未授权或隔离不可用时只解释或交付未执行源码，不能用 shell 绕过。只描述真正看过的帧，场景计算值不等于独立证明。
简单任务自己完成。复杂任务按实际可用的原生 subagent 与 team_task_* 协作，每份文件同时只有一位作者。主讲核对修订、批次和图片后交付。`
