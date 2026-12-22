<p align="center">
  <img src="./src-tauri/app-icon.svg" width="72" alt="Algorithm Code">
</p>
<h1 align="center">Algorithm Code</h1>
<p align="center">面向算法练习和程序设计竞赛的 C++ / Python 桌面编辑器。</p>
<p align="center">
  <strong>v0.2.0</strong>
  · <a href="https://github.com/haloneko/algorithm-code/releases/latest">下载应用</a>
  · <a href="#使用">使用</a>
  · <a href="#开发">开发</a>
  · <a href="./CHANGELOG.md">更新日志</a>
</p>

![调试 Python 程序时，编辑器并排显示源代码和由邻接表生成的有向图](https://raw.githubusercontent.com/haloneko/algorithm-code/refs/heads/Screenshot-1/docs/debug-graph.webp)

## 项目简介

Algorithm Code 是一个面向算法题和程序设计竞赛的本地桌面编辑器。它把代码编辑、样例运行、断点调试和算法可视化放在同一个工作区中，使用本机的编译器和解释器执行程序。

项目支持 C++ 和 Python，适合练习函数题、`Solution` 类题目以及需要自行读写标准输入输出的 ACM 题目。

## 主要功能

| 模块 | 能做什么 |
| --- | --- |
| 代码编辑 | 语法高亮、代码补全、函数签名提示、实时诊断、格式化、代码折叠和多光标编辑。 |
| 样例运行 | 支持核心模式和 ACM 模式，可选择入口函数，批量运行样例并查看通过数、输出和耗时。 |
| 断点调试 | 支持断点、单步执行、调用堆栈、运行到光标、变量悬停查看、表达式监视与编辑。 |
| 调试记录 | 调试暂停时可以修改源码，修改内容在下一次启动调试时生效。样例输入来源支持样例和终端交互，并可沿用上次调试的来源。 |
| 算法可视化 | 支持邻接矩阵、邻接表、边列表、二维数组和调试状态的可视化，可绑定顶点状态、变量指针、距离和颜色。 |
| 文件管理 | 支持文件树、新建、重命名、复制、剪切、粘贴和移到回收站，样例和运行设置按源文件保存。 |

## 使用

### 下载与运行环境

从 [GitHub Releases 下载应用](https://github.com/haloneko/algorithm-code/releases/latest)。运行 C++ 代码需要本机安装 `g++` 或 `clang++`，调试 C++ 另需 GDB。运行和调试 Python 需要安装 Python 3。请将相应工具加入 `PATH`，然后在「设置 → 运行与调试」中点击「运行自检」。

### 运行样例

1. 打开一个 C++ 或 Python 文件。
2. 在「一键运行」侧栏选择运行模式。
3. 核心模式用于函数或 `Solution` 类题目，编辑器会根据入口函数生成参数输入框。
4. ACM 模式用于自行读取标准输入的完整程序，输入内容按题面格式保留换行。
5. 点击「运行全部」，或运行单个样例。

样例、运行模式和入口函数会保存在源文件同级的 `.algorithm-code` 文件夹中。例如，`main.cpp` 的样例文件是 `.algorithm-code/main.cpp.samples.json`。运行结果和耗时不会写入样例文件。

### 启动调试

按 `F9` 设置或移除断点，然后从「调试」侧栏启动调试。启动时可以选择某个样例、终端交互输入，或选择「沿用上次调试的输入来源」。程序暂停后可以单步执行、切换调用堆栈、查看变量和编辑监视表达式。

调试期间可以继续编辑当前源码。点击重新启动调试后，新的源码内容才会用于下一次调试。

### 算法可视化

程序暂停后，在「调试」侧栏中右键点击变量，可以选择将它解析为邻接矩阵、邻接表、边列表或二维表。预览会与代码自动分屏，继续单步执行时，图中的顶点、边、指针和状态会跟随变量更新。

下面的代码把边的方向写反了：

```python
def build(n, edges):
    g = [[] for _ in range(n)]
    for u, v in edges:
        g[v].append(u)
    return g
```

在核心模式中为 `build` 添加样例，在 `return g` 处设置断点并启动调试。暂停后右键点击 `g`，选择「解析为邻接表」。将第 4 行改为 `g[u].append(v)`，重新运行样例即可看到修复后的结果。

<details>
<summary>邻接表和边列表的字段配置</summary>

默认情况下，邻接表中的 `(v, x)` 和边列表中的 `[u, v, x]` 会将 `x` 解析为距离。打开「图设置」后，也可以把字段解释为颜色，或同时设置距离和颜色。调试侧栏中的整数变量可以绑定为顶点指针，数组变量可以绑定为顶点状态。

</details>

## 开发

Algorithm Code 使用 React、CodeMirror 和 Tauri 2 构建。开发桌面端功能需要 Node.js 22.12 或更高版本、Rust，以及 Tauri 2 所需的系统依赖。

在项目根目录执行：

```sh
npm ci
npm run tauri dev
```

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 在 <http://127.0.0.1:11420> 预览前端 |
| `npm test` | 运行 Node.js 测试 |
| `npm run build` | 检查 TypeScript 类型并构建前端 |
| `npm run tauri dev` | 启动桌面端开发版本 |
| `npm run tauri build` | 构建桌面应用 |

`npm run tauri dev` 和 `npm run tauri build` 会从 [app-icon.svg](./src-tauri/app-icon.svg) 自动生成各平台的图标，无需提交 `src-tauri/icons/` 下的文件。

## 许可证

Copyright © 2026 [**algorithm-code**](https://github.com/haloneko/algorithm-code) · [Apache License 2.0](./LICENSE)
