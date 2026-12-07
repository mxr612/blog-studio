# Rebranding Checklist

When you choose a final public name for this open-source project, update these exact locations cleanly:

1. **Central Studio Brand Constants** (single source of truth inside Studio):
   - [`apps/studio/core/brand.mjs`](../apps/studio/core/brand.mjs):
     - `PRODUCT_NAME`, `CLI_NAME`, `APP_ID`, `COPYRIGHT`, `HOMEPAGE_URL`, `EXAMPLE_SITE_URL`
     - `SKILL_NAME`, `SKILL_META_FILENAME`, `CONFIG_DIR_NAME`, `MANAGED_INSTALL_DIR_NAME`, `INSTALL_DIR_ENV`
     - `HEADER_PREFIX`, `ENV_TOKEN_KEY`, `ENV_USER_KEY`, `ENV_PASSWORD_KEY` (keep `LEGACY_*` aliases if migrating existing sites)
2. **Studio Packaging & Desktop Shell**:
   - [`apps/studio/package.json`](../apps/studio/package.json): `name`, `bin`, `homepage`, `build.appId`, `build.productName`, `build.copyright`, `build.linux.executableName`
   - [`apps/studio/bin/blog-studio.mjs`](../apps/studio/bin/blog-studio.mjs) (rename binary file + `package.json#bin` entry if CLI command name changes)
   - [`apps/studio/skill/SKILL.md`](../apps/studio/skill/SKILL.md): YAML `name:` and CLI command examples
   - [`apps/studio/index.html`](../apps/studio/index.html): `<title>`
   - [`apps/studio/src/App.vue`](../apps/studio/src/App.vue) and [`apps/studio/src/components/SiteAuthForm.vue`](../apps/studio/src/components/SiteAuthForm.vue)
3. **NPM Packages Scope (`@blog-studio/*`)**:
   - Root [`package.json`](../package.json) scripts (`--filter ...`) and `devDependencies`
   - [`packages/protocol/package.json`](../packages/protocol/package.json)
   - [`packages/server/package.json`](../packages/server/package.json) (also update `DEFAULT_HEADER_PREFIX` in `packages/server/src/router.ts`)
   - [`packages/vue/package.json`](../packages/vue/package.json)
   - [`packages/nuxt/package.json`](../packages/nuxt/package.json)
4. **PHP Composer Package & Namespace**:
   - [`sdks/php/composer.json`](../sdks/php/composer.json): `name` (`<vendor>/<package>`) and PSR-4 namespace prefix
   - `namespace ...;` across [`sdks/php/src/`](../sdks/php/src/) and [`sdks/php/tests/`](../sdks/php/tests/)
   - Default `$headerPrefix` in [`sdks/php/src/BlogConfig.php`](../sdks/php/src/BlogConfig.php) and [`sdks/php/src/BlogHelper.php`](../sdks/php/src/BlogHelper.php)
5. **App Icons & Documentation**:
   - Regenerate app icons in `apps/studio/build/` (`python3 apps/studio/scripts/generate-icons.py`)
   - Update [`README.md`](../README.md), [`docs/protocol-v2.md`](./protocol-v2.md), and [`tests/conformance.test.ts`](../tests/conformance.test.ts)
