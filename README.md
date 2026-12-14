<p align="center">
  <img src="./src-tauri/app-icon.svg" width="72" alt="">
</p>
<h1 align="center">Algorithm Code</h1>
<p align="center">面向算法练习和程序设计竞赛的桌面编辑器，支持 C++ 和 Python。</p>
<p align="center">
  <a href="https://github.com/haloneko/algorithm-code/archive/refs/heads/main.zip">下载源码</a>
  · <a href="#快速开始">快速开始</a>
  · <a href="#调试示例">调试示例</a>
  · <a href="#开发与构建">开发与构建</a>
</p>

![调试 Python 程序时，编辑器并排显示源代码和由邻接表 g 生成的有向图](https://raw.githubusercontent.com/haloneko/algorithm-code/refs/heads/Screenshot-1/docs/debug-graph.webp)

## 运行样例

Algorithm Code 使用本机的编译器或解释器运行代码。「一键运行」侧栏提供两种模式。

- **核心模式**适用于只需提交函数或 `Solution` 类的题目。编辑器根据函数签名生成参数输入框，自动调用所选函数并比对返回值。`print` 和 `cout` 的输出单独显示，不参与判题。
- **ACM 模式**适用于自行读写数据的完整程序。按题面格式粘贴输入，保留换行。编辑器会比对程序的标准输出和预期输出。

点击「运行全部」可依次执行所有样例。同一批样例只需编译一次 C++ 程序。每组样例也可以单独运行或调试，无需重新输入数据。

样例、运行模式和入口函数会自动保存在源码同级的 `.algorithm-code` 文件夹中。例如，`main.cpp` 对应 `.algorithm-code/main.cpp.samples.json`。重新打开源码即可继续使用。ACM 模式和各个入口函数的样例分别保存，运行结果和耗时不会写入文件。未命名文件的样例会在首次保存源码时写入。

## 调试与可视化

按 `F9` 设置或移除断点。程序暂停后，可以单步执行或在调用堆栈中切换栈帧。将鼠标移到发生变化的变量上，可以查看新旧值。

调试图算法时，右键点击「调试」侧栏中的变量，选择按邻接矩阵、邻接表或边列表绘图。编辑区会自动分屏，代码在左，图在右。多张图共用预览栏，可拖动标签页调整布局。每次暂停时，图会随变量更新。调试结束后，标签页保留最后一次快照。

展开大数组时，点击列表末尾的「加载更多」可以继续查看。绘图会自动分批读取完整数据，无需先在侧栏展开每一行。

在图右上角打开「图设置」，可以调整顶点间距，并指定边上各字段的含义。

- 默认将邻接表中的 `(v, x)` 和边列表中的 `[u, v, x]` 按距离解析。若 `x` 表示颜色编号，选择「边数据 → 颜色」，点击色块可修改对应颜色。邻接矩阵中的数值 `0` 始终表示无边。
- 对于 `(v, d, color)` 或 `[u, v, d, color]`，选择「距离、颜色」即可同时显示边权和颜色。也支持相反的字段顺序。
- 在「变量指针」中选择整数变量，例如 `u` 和 `v`。每次暂停时，箭头会指向对应编号的顶点。变量超出作用域或顶点不存在时，箭头暂时隐藏。
- 在「顶点状态」中选择数组 `vis`，顶点 `i` 按 `vis[i]` 着色。快速入门示例用 `1` 表示正在处理，`2` 表示已完成，两种状态可分别调色。`0` 和 `False` 保留默认颜色。打开「显示值」（默认关闭），可在顶点编号下方查看 `vis[i]`。

图、顶点状态和每个指针都可以单独设置绑定范围。图默认使用「仅限此变量」，只跟踪右键选中的变量，不受其他栈帧中同名变量的影响。`vis` 默认使用「仅全局」，如果只有局部 `vis`，则固定跟踪所选栈帧中的数组。指针默认使用「当前可见」，先在当前栈帧中查找，找不到同名变量时再查全局。

### 调试示例

截图中的 `build` 函数根据有向边构造邻接表。输入 `[u, v]` 表示一条从 `u` 到 `v` 的边。

```python
def build(n, edges):
    g = [[] for _ in range(n)]
    for u, v in edges:
        g[v].append(u)
    return g
```

新建 Python 文件，粘贴上述代码，在「一键运行 → 核心模式」中为 `build` 添加两组样例，点击「运行全部」。

| 样例 | `n` | `edges` | 预期输出 |
| --- | --- | --- | --- |
| 1 | `2` | `[[0,1],[1,0]]` | `[[1],[0]]` |
| 2 | `4` | `[[0,1],[0,2],[1,3],[2,3]]` | `[[1,2],[3],[3],[]]` |

第一组通过，第二组显示「输出不一致」。

在 `return g` 处设置断点，调试第二组样例。暂停后右键点击变量 `g`，选择「解析为邻接表」。根据输入，顶点 `0` 应有两条出边，分别指向 `1` 和 `2`。图中这两条边却都指向了 `0`。

第 4 行把起点和终点写反了。第一组恰好同时包含 `0 → 1` 和 `1 → 0`，反转后仍是同一张图。停止调试，将第 4 行改为 `g[u].append(v)`，再运行全部样例，两组均通过。

## 快速开始

安装 Node.js（推荐 22.12 或更高版本）、Rust 和 Tauri 2 所需的系统依赖。[下载源码](https://github.com/haloneko/algorithm-code/archive/refs/heads/main.zip) 并解压，在项目根目录执行以下命令。

```sh
npm ci
npm run tauri dev
```

根据使用的编程语言安装相应工具，并将其加入 `PATH`。

| 语言 | 运行 | 调试 |
| --- | --- | --- |
| C++ | `g++` 或 `clang++` | 另需 GDB |
| Python | Python 3 | 无需额外安装 |

修改 `PATH` 后重启应用，在「设置 → 运行与调试」中点击「运行自检」。

「帮助 → 快速入门」提供了 C++ 和 Python 示例。选择语言后，点击「在新文件中打开」即可编辑和运行示例代码。

## 开发与构建

Algorithm Code 使用 React、CodeMirror 和 Tauri 2 构建。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 在 <http://127.0.0.1:11420> 预览前端 |
| `npm test` | 运行 Node.js 测试 |
| `npm run build` | 检查 TypeScript 类型并构建前端 |
| `npm run tauri build` | 构建桌面应用 |

文件操作、运行、调试和设置持久化依赖桌面端。开发这些功能时请使用 `npm run tauri dev`。

`npm run tauri dev` 和 `npm run tauri build` 会从 [app-icon.svg](./src-tauri/app-icon.svg) 自动生成各平台的图标，无需提交 `src-tauri/icons/` 下的文件。

## 许可证

Copyright © 2026 [**algorithm-code**](https://github.com/haloneko/algorithm-code) · [Apache License 2.0](./LICENSE)
