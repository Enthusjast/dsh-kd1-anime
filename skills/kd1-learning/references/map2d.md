# 二维线性变换：方向还是朝向？

`linear.map2d` 令 $A=\begin{pmatrix}a&b\\c&d\end{pmatrix}$，输入列向量 $v=(x,y)^\mathsf{T}$，结果 $Av=(ax+by,cx+dy)^\mathsf{T}$。默认 `a: 2, b: 0, c: 0, d: 1, x: 1, y: 1`，每个参数在 [−5, 5]。探查轴 `x` 或 `y` 只改一个输入分量。可读 `mappedX`、`mappedY`、`eigenvalue`、`determinant`、`discriminant`。

**先看网格。** 默认变换让横坐标加倍、纵坐标不动，向量 $(1,1)$ 映成 $(2,1)$，不是原向量的倍数。两列分别是横、纵单位基向量的像。网格面积乘 $|\det A|$，其中 $\det A=ad-bc$；负号表示定向翻转，零表示平面被压到直线或一点。

**找保持的直线。** 从默认图 `kd1_probe`，指定 `axis: "y"`、`at: 0`、`quantities: ["mappedX","mappedY","eigenvalue"]`。此时 $(1,0)$ 变成 $(2,0)$。若要继续沿此方向比较，先用 `kd1_compare` 从原修订改 `{"y":0}`，再从返回的版本改 `{"a":-2}`。虽箭头反向，像仍在原直线上；满足 $Av=\lambda v$ 且 $v\ne0$，此时 $\lambda=-2$。零向量不能作特征向量，非零向量映到零却可以对应特征值 0。

**别混淆两个问题。** 当前向量不是特征向量，不代表整个矩阵没有实特征方向。由 $\lambda^2-(a+d)\lambda+\det A=0$，判别式 $D=(a+d)^2-4\det A$ 为负才没有实根。例如新建 `{"model":"linear.map2d","parameters":{"a":0,"b":-1,"c":1,"d":0,"x":1,"y":0}}`，这是逆时针旋转 90°，保持面积但没有实特征方向。可请学习者预测：若换成 $-I$ 呢？每个非零向量都反向，特征值都是 −1。
