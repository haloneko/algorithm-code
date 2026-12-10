# algorithm-code

## Algorithm Code 编辑器

一个用于 C++ 和 Python 的本地文件编辑器，支持运行、断点和单步调试。项目使用 React、CodeMirror 和 Tauri v2。工作台保留文件、调试、设置侧栏和二级菜单，主编辑区显示代码文件。安装依赖并启动桌面应用：

```powershell
npm install
npm run tauri dev
```

应用图标只维护 `src-tauri/app-icon.svg`。运行 `npm run tauri dev` 或 `npm run tauri build` 时，Tauri 会先从 SVG 生成桌面系统需要的 PNG、ICO 和 ICNS 文件。生成结果位于 `src-tauri/icons/`，无需提交到仓库。

「文件」菜单可新建、打开、保存和另存为 UTF-8 文件，也可以使用 `Ctrl+N`、`Ctrl+O`、`Ctrl+S`、`Ctrl+Shift+S`。新建文件使用设置里的默认编程语言；已保存文件按 `.cpp`、`.py` 等扩展名识别。运行和调试按钮位于编辑器右上角。点击行号设置断点（`F9`）；继续、单步和停止操作保留在原调试侧栏。C++ 运行需要 `g++` 或 `clang++`，调试还需要 GDB；Python 运行与调试需要 Python 3。相关程序应在 `PATH` 中。

仅预览界面时运行 `npm run dev`（地址为 `http://127.0.0.1:11420`）；检查 TypeScript 并构建前端运行 `npm run build`。文件操作、运行、调试和持久化设置需要桌面应用。
