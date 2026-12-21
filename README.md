# 内置文件编辑器 · Built-in File Editor

这是为 DeepSeek Harness（DSH）制作的独立插件，并非官方内置功能。当前声明兼容 DSH `0.3.0-rc.4`。

下载仓库源码并解压，在 DSH 的「插件 → 添加插件」中选择包含 `package.json` 的本地目录。若已安装早期的「右侧文件编辑器」，请先禁用旧插件，避免两个编辑入口同时出现。

在当前对话右侧的文件树里打开已有的 UTF-8 文本文件，然后在预览工具栏点击「编辑」。编辑器会在右侧打开独立标签页。仅点击「保存」才会写回文件；无效 JSON、外部更改和只读策略会阻止保存。文件内容和草稿不会写入会话或插件存储；关闭标签页或刷新页面将丢弃未保存的草稿。

Open an existing workspace file in the right-hand preview, then click **Edit**. The original preview stays intact. The editor supports UTF-8 text up to 4 MiB and preserves a BOM and uniform line endings. If the file changes externally, copy any unsaved text you want to keep before reloading. Workspace permissions are checked again when saving, and the editor never creates a file.

## 开发与测试

用 Node.js 24 运行 `npm run build` 重新生成插件入口，再运行 `npm test`。测试使用内存中的示例文件，不依赖外部项目或真实文件。
