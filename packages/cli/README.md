# `@mxr612/blog-cli`

Zero-dependency CLI, Protocol v2 admin client, loopback Studio Bridge helper, and bundled AI Agent Skill (`SKILL.md`) for **Blog Studio**.

## Install & Use

### Run without installing

```bash
npx @mxr612/blog-cli --help
npx @mxr612/blog-cli skill install
```

### Install globally

```bash
npm install -g @mxr612/blog-cli
blog-studio skill install
blog-studio login --url https://your-blog.example --token "<token>"
blog-studio list --json
```

### Install AI Agent Skill (`SKILL.md`)

`blog-studio skill install` installs the bundled [`skill/SKILL.md`](./skill/SKILL.md) into `~/.agents/skills/blog-studio/SKILL.md` (and `~/.claude/skills/blog-studio/SKILL.md` when `~/.claude` exists) along with a version checksum file.

## Programmatic Usage

- `@mxr612/blog-cli/cli` — `runCli`, `parseCliArgs`
- `@mxr612/blog-cli/client` — `createPostsClient`, `verifyAdminConnection`
- `@mxr612/blog-cli/version.json` — `CLI_VERSION_META`
- `@mxr612/blog-cli/SKILL.md` — bundled AI Agent Skill Markdown

## License

MIT
