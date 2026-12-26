<div align="center">
  <img src="./apps/studio/build/icon.png" alt="Blog Studio icon" width="72" height="72" />
  <h1>Blog Studio</h1>
  <p><strong>和你的 AI 助手共写同一篇草稿，在一个本地优先的桌面应用里发布到自建博客与微信公众号。</strong></p>
  <p>
    <a href="https://github.com/mxr612/blog-studio/releases/latest">下载桌面端</a> ·
    <a href="https://www.mxr612.io/zh/works/blog-studio">作品展示</a> ·
    <a href="https://www.npmjs.com/package/@mxr612/blog-cli">npm 上的 CLI</a> ·
    <a href="./docs/protocol.md">Protocol v3 协议文档</a>
  </p>
  <p><a href="./README.md">English</a> · <strong>简体中文</strong></p>
  <p><a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0" /></a></p>
</div>

![Blog Studio 工作区：Milkdown 所见即所得编辑器、KaTeX 公式、BibTeX 引用与右侧页边 AI 修订建议](./docs/images/studio-workspace-zh.png)

## 适合谁

Blog Studio 面向用 Markdown 写作、习惯和 AI 助手协作的独立博主、技术写作者和研究者。如果你厌倦了在浏览器后台表单里改稿，希望在本地纯文件里写作、规范管理文献引用，并把文章发往自己的站点（TypeScript/Node 或 PHP）或微信公众号，它会比较顺手。

## 你能用它做什么

### 在同一篇草稿里和 AI 助手协作

你可以用两种方式在当前打开的草稿上直接让 AI 参与修改：

- **内置页边写作助手** — 选中一段文字（或针对全文发起会话），在右侧页边选择模型与思考强度（支持 Anthropic、OpenAI、Google、DeepSeek、OpenAI 兼容接口，或直接读取本机 Pi 配置），附带图片或文件，在正文旁逐条接受或忽略修订建议和 BibTeX 条目。
- **通过 Studio Bridge 接入外部 CLI 助手** — 任何能运行命令的 Agent（Claude Code、Codex、OpenCode、Pi 等）都可以安装 `@mxr612/blog-cli` 和内置的 `SKILL.md`，查看当前草稿并执行最小化 ProseMirror 局部替换，不会覆盖你刚刚敲下的文字：

```bash
blog-studio studio patch \
  --target "这里需要一个更准确的解释。" \
  --replacement "而是网络退化：多余的层很难学到恒等映射，而残差路径显著降低了优化难度 [@he2016]。" \
  --bib-file ./he2016.bib --bib-upsert --json
```

### 学术与技术 Markdown，不被平台绑定

- 基于 Milkdown Crepe 的所见即所得编辑器，可一键切换 Markdown 源码，自带文档大纲和 `Cmd+F` 文内查找。
- 原生渲染 KaTeX 公式与 Mermaid 图表；复制选区时保留渲染后的公式、图表和文献引用。
- 支持 Pandoc 引用语法（`[@he2016]`、`[@a; @b, p. 12]`、`[-@key]`），内置 APA、IEEE、GB/T 7714 与 Chicago 样式，并可直连本地 Zotero 集合同步。
- 按需裁剪（tree-shaken）的 BibTeX 条目直接随每篇文章的 YAML frontmatter 保存，文件挪到哪儿，参考文献就跟到哪儿。

### 多站点博客与微信公众号同步

- 在同一个工作区里管理多个独立站点，每个站点都有本地 Markdown 镜像和基于快进（fast-forward）检查的远端同步。
- 已发布文章的新改动会先存为草稿，读者看到的仍是线上版本，直到你主动发布；同时支持定时发布、仅不进 RSS（`excludeFromRss`）的公开文章，以及仅直链可见的隐藏文章（`hidden`）。
- **微信公众号** — 支持扫码登录（个人未认证订阅号和企业号均可使用）以及官方 OpenAPI（可选配 HTTPS IP 白名单代理）。可在双栏手机预览窗里切换五套主题（`classic`、`lapis`、`warm`、`minimal`、`academic`），直接渲染 KaTeX 公式、Mermaid 图表与文末参考文献，再自动同步到公众号草稿箱或通过 CLI 发布。

![Blog Studio 微信公众号双栏手机预览、主题切换与草稿箱同步](./docs/images/studio-wechat-preview-zh.png)

### 本地多格式导出：长图、卡片、PDF、HTML、Markdown 与 Word

按 `Cmd+Shift+E`（或点击「导出」），在纯本地环境中实时预览并导出文章（不会上传任何内容），复用同一套五种主题（`classic`、`lapis`、`warm`、`minimal`、`academic`）：

- **长图与社交卡片** — 导出 1× 或 2× 高清 PNG 长图（支持手机、中等与宽版宽度、可选卡片外框及一键复制图片），以及自动分页的社交图文卡片（`3:4`、`4:5`、`1:1`，可选封面卡）。
- **打印与文档** — 导出 **PDF**（A4 / Letter、多档页边距、可选页脚与页码）以及原生 **Word（`.docx`）** 文档，完整保留渲染后的 KaTeX 公式、Mermaid 图表与格式化文献引用。
- **便携网页与 Markdown** — 导出**独立 HTML**（可选内联图片与外链脚注），以及纯正文或带 frontmatter 的 **Markdown**（支持展开引用为参考文献，或保留 Pandoc + BibTeX 语法）。

### 自带站点，服务端零 LLM Key

通过 **Blog Studio Protocol v3** 接入你的自建网站，提供两种后端 SDK：

- **TypeScript / Node**（[`@mxr612/blog-sdk`](./packages/sdk/README.md)）— 与存储层解耦的 Web Standard `Request`/`Response` 和 Node HTTP 路由。
- **零 Node 的 PHP**（[`mxr612/blog-php-sdk`](./sdks/php/README.md)）— 独立的 PHP 8.2+ 路由，适合虚拟主机，不依赖 `PDO` 或 `DOMDocument`。

在 Protocol v3 中，博客服务器不需要调用任何大模型。双语摘要和跨语言译文（`zh` ↔ `en`）都由 Desktop Studio 在本地后台完成（不会覆盖作者手写摘要）。图片上传采用确定的 SHA-256 路径（`/uploads/<sha256>.<ext>`），同一张图片在各个站点上的地址保持一致。评论审核（含关联垃圾规则拦截）、友情链接管理与 CLI 备份恢复也都在同一套工作流里。

### 中英双语界面

桌面端内置简体中文和英文两套界面语言。默认跟随系统语言，也可以随时在左下角账号菜单里的「跟随系统 / 中文 / English」之间切换，当前打开的草稿内容会完整保留。

## 快速开始

### 桌面端

前往 [GitHub Releases](https://github.com/mxr612/blog-studio/releases/latest) 下载对应安装包：支持 **macOS**（`arm64` / `x64`）、**Windows**（`x64`）与 **Linux**（`x64` / `arm64`）。

桌面端会自动检查 GitHub Releases 更新并对照 `SHA256SUMS.txt` 校验下载文件。**macOS**（`.app`）和 **Linux**（`AppImage`）支持后台下载并在重启时就地替换；Windows 与 `.deb` 构建则会在下载校验完成后打开安装包。

<details>
<summary>macOS 未签名 Release 构建说明</summary>

由于未使用 Apple Developer ID 证书签名的构建未经公证，Gatekeeper 可能会拦截浏览器下载的 `.dmg` / `.zip` 文件。首次安装将 **Blog Studio.app** 拖入 `/Applications` 后，只需在终端执行一次（后续就地更新会自动清理扩展属性）：

```bash
xattr -cr "/Applications/Blog Studio.app"
```

</details>

### CLI 与 Agent Skill

可以直接在 Desktop Studio 的账号菜单里一键安装，也可以通过 npm 安装：

```bash
npm install -g @mxr612/blog-cli
blog-studio skill install
blog-studio login --url https://your-blog.example --alias blog --token "<token>"
```

### 接入站点后端与文档

- [TypeScript SDK 指南（`@mxr612/blog-sdk`）](./packages/sdk/README.md)
- [PHP SDK 指南（`mxr612/blog-php-sdk`）](./sdks/php/README.md)
- [Blog Studio Protocol v3 协议文档](./docs/protocol.md)
- [文档结构地图](./docs/README.md)

## 包结构与本地开发

| 包 / 应用 | 路径 | 用途 |
| --- | --- | --- |
| Desktop Studio 桌面端 | [`apps/studio`](./apps/studio/package.json) | Electron + Vue 3 + Milkdown Crepe 编辑器、页边写作助手、微信预览与多格式导出 |
| CLI & Agent Skill | [`packages/cli`](./packages/cli/package.json) | 零依赖 `@mxr612/blog-cli`（`bin/blog-studio.mjs`、Studio Bridge、微信客户端、`skill/SKILL.md`） |
| TypeScript SDK | [`packages/sdk`](./packages/sdk/package.json) | 实现 Protocol v3 的 `@mxr612/blog-sdk`（`.`、`./citations`、`./server`） |
| PHP SDK | [`sdks/php`](./sdks/php/composer.json) | 独立的 PHP 8.2+ Protocol v3 路由与引用引擎（`mxr612/blog-php-sdk` / `@mxr612/blog-php-sdk`） |
| 跨栈一致性测试 | [`tests/conformance.test.ts`](./tests/conformance.test.ts) | 使用 CLI 和 TS SDK 针对 Node 与真实 `php -S` 后端跑互操作测试 |

```bash
pnpm install
composer --working-dir=sdks/php install

pnpm build
pnpm typecheck
pnpm test
pnpm test:php
pnpm studio:start
```

<details>
<summary>Release CI/CD、包发布与兼容性说明</summary>

- **包名与旧版兼容**：npm 包统一在 `@mxr612/*` 作用域下发布（`@mxr612/blog-sdk`、`@mxr612/blog-cli`、`@mxr612/blog-php-sdk`），Composer 包名为 `mxr612/blog-php-sdk`。两个 SDK 保留了 `Blog Studio` / `BlogStudio\Blog` 品牌命名并兼容旧的 `X-Mxr612-*` 请求头；CLI 仍保留对旧的 `NUXT_ADMIN_*` 本地 `.env` 环境变量的回退兼容。如需自定义品牌文案，可查看 [`docs/rebranding-checklist.md`](./docs/rebranding-checklist.md)。
- **发布流程**：推送 `v<version>` tag（或在 GitHub Actions 手动触发 **Release** 工作流）会自动运行 JS/TS/PHP 测试、通过 OIDC Trusted Publishing（或 `NPM_TOKEN`）发布 npm 包、使用 `electron-builder` 构建 macOS（`arm64` + `x64`）、Windows（`x64` NSIS + portable）与 Linux（`x64` + `arm64` AppImage/deb）安装包，并将产物与 `SHA256SUMS.txt` 一并附到 GitHub Release。未签名 macOS 包会通过 [`apps/studio/scripts/after-pack.mjs`](./apps/studio/scripts/after-pack.mjs) 执行 ad-hoc 签名。

```bash
git tag v<version>
git push origin v<version>
```

</details>

## 许可协议

[MITNC-1.0（MIT + NO CLAUDE）](./LICENSE)（`LicenseRef-MITNC-1.0`）
