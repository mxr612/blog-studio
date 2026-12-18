# Rebranding Checklist

When you choose a final public name for this open-source project, update these exact locations cleanly:

1. **Central Studio Brand Constants** (single source of truth inside `@mxr612/blog-cli`):
   - [`packages/cli/core/brand.mjs`](../packages/cli/core/brand.mjs):
     - `PRODUCT_NAME`, `CLI_NAME`, `APP_ID`, `COPYRIGHT`, `HOMEPAGE_URL`, `EXAMPLE_SITE_URL`
     - `SKILL_NAME`, `SKILL_META_FILENAME`, `LEGACY_SKILL_META_FILENAME`, `CONFIG_DIR_NAME`, `MANAGED_INSTALL_DIR_NAME`
     - `INSTALL_DIR_ENV`, `LEGACY_INSTALL_DIR_ENV`, `HEADER_PREFIX`, `LEGACY_HEADER_PREFIX` (keep `LEGACY_*` aliases if migrating existing sites)
2. **Studio Packaging & CLI / Skill**:
   - [`apps/studio/package.json`](../apps/studio/package.json): `name`, `homepage`, `build.appId`, `build.productName`, `build.copyright`, `build.linux.executableName`
   - [`packages/cli/bin/blog-studio.mjs`](../packages/cli/bin/blog-studio.mjs) (rename binary file + `packages/cli/package.json#bin` entry if CLI command name changes)
   - [`packages/cli/skill/SKILL.md`](../packages/cli/skill/SKILL.md): YAML `name:` and CLI command examples
   - [`apps/studio/index.html`](../apps/studio/index.html): `<title>`
   - [`apps/studio/src/App.vue`](../apps/studio/src/App.vue), [`apps/studio/src/components/SiteAuthForm.vue`](../apps/studio/src/components/SiteAuthForm.vue), [`apps/studio/src/i18n/messages.en.ts`](../apps/studio/src/i18n/messages.en.ts), and [`apps/studio/src/i18n/messages.zh.ts`](../apps/studio/src/i18n/messages.zh.ts)
3. **NPM Packages (`@mxr612/*`)**:
   - Root [`package.json`](../package.json) scripts (`--filter ...`) and `devDependencies`
   - [`packages/sdk/package.json`](../packages/sdk/package.json) (also update `DEFAULT_HEADER_PREFIX` in [`packages/sdk/src/protocol/headers.ts`](../packages/sdk/src/protocol/headers.ts))
   - [`packages/cli/package.json`](../packages/cli/package.json)
   - [`sdks/php/package.json`](../sdks/php/package.json)
4. **PHP Composer Package & Namespace**:
   - [`sdks/php/composer.json`](../sdks/php/composer.json): `name` (`<vendor>/<package>`) and PSR-4 namespace prefix
   - `namespace ...;` across [`sdks/php/src/`](../sdks/php/src/) and [`sdks/php/tests/`](../sdks/php/tests/)
   - Default `$headerPrefix` in [`sdks/php/src/BlogConfig.php`](../sdks/php/src/BlogConfig.php) and [`sdks/php/src/BlogHelper.php`](../sdks/php/src/BlogHelper.php)
5. **App Icons & Documentation**:
   - Regenerate app icons in `apps/studio/build/` (`python3 apps/studio/scripts/generate-icons.py`)
   - Update [`README.md`](../README.md), [`README.zh-CN.md`](../README.zh-CN.md), [`docs/README.md`](./README.md), [`docs/protocol.md`](./protocol.md), [`packages/cli/README.md`](../packages/cli/README.md), [`packages/sdk/README.md`](../packages/sdk/README.md), [`sdks/php/README.md`](../sdks/php/README.md), and [`tests/conformance.test.ts`](../tests/conformance.test.ts)
