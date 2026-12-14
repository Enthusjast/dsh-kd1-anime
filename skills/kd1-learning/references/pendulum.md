# 理想单摆：一次只改一个量

`mechanics.pendulum` 默认从静止释放。参数和单位：`mass` 1 kg（0.001–1000），`length` 1 m（0.1–100），`gravity` 9.81 m/s²（0.1–30），`angleDeg` 5°（−150 至 150），`omega` 0 rad/s（−10 至 10），`duration` 6 s（0.1–10），积分 `step` 0.002 s（也可用 0.001）。仅研究往复摆动，不把整周旋转当作振动。角度输入用度，方程和读数用弧度。

**重一倍会更快吗？** 用 `kd1_visualize` 建立默认实验，再从这版 `kd1_compare`，`changes: {"mass":2}`。先看同一时刻两球的角度，再看角度曲线是否重合。质量标签不同，理想运动相同。假定摆球为质点、线轻且不可伸长、无摩擦和空气阻力。关于悬点的力矩方程

$$mL^2\ddot\theta=-mgL\sin\theta$$

两边消掉非零的质量 $m$，得 $\ddot\theta=-(g/L)\sin\theta$。相同初始角和角速度下，改变质量不改变解。但同样运动的机械能随质量成比例变化。现实中若线有质量或有阻力，这个模型不能解释全部偏差。

**怎样量周期？** 找连续两次**同方向**过平衡位置的时刻 `crossing1`、`crossing2`，两者相减才是一个 `period`。相邻反向过零通常只隔半个周期。最低点静止没有轨迹周期；观测窗口太短则只能说测量不足，可以延长 `duration`，不能拿理论周期冒充实测值。

**摆长变成四倍。** 从想保留的质量那一版改 `{"length":4}`。时间轴按同一物理秒数读，不用「各播完一轮」作比较。在 $|\theta|\ll1$ rad 时，$\sin\theta\approx\theta$，近似周期 $T_0=2\pi\sqrt{L/g}$。1 m 和 4 m 对应约 2.006 s 和 4.012 s。这是 `smallAnglePeriod`，和数值解 `period` 分列；小角近似不是任何振幅都精确。

**增大到 60°。** 在同一摆长下只改 `{"angleDeg":60}`。对比非线性数值解 `angle` 与线性近似 `smallAngle`，解释角度增大时恢复力矩绝对值小于线性近似对应值，静止释放的真实模型周期比近似周期长。`kd1_probe` 示例字段：`axis: "time"`、`at: 1`、`quantities: ["angle","smallAngle","angularVelocity","energy","energyChange"]`。`time` 是实验开始后的物理秒，须在观测时段内，不是视频帧号。`energy` 以 J 计，`relativeDrift` 为无量纲相对漂移；无耗散模型中的微小能量偏差应结合积分误差解释，不能当成阻力。可改小 `step` 比较同一物理时刻的结果。
