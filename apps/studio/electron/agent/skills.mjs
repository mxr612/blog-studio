import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_DESCRIPTION_CHARS = 360;

function stripWrappingQuotes(raw) {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Lightweight frontmatter parser supporting single-line values, quoted strings,
 * booleans, and YAML block scalars (`>`, `|`, `>-`, `|-`).
 * @param {string} markdown
 */
function parseSkillFrontmatter(markdown) {
  const normalized = String(markdown ?? "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {};
  }
  const endIdx = normalized.indexOf("\n---", 3);
  if (endIdx < 0) {
    return {};
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const lines = yamlBlock.split("\n");
  /** @type {Record<string, string | boolean>} */
  const data = {};

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    const rest = match[2].trim();

    if (/^[>|][+-]?$/.test(rest)) {
      const literal = rest.startsWith("|");
      const blockLines = [];
      let baseIndent = null;
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (!next.trim()) {
          blockLines.push("");
          i += 1;
          continue;
        }
        const indentMatch = /^([ \t]+)(.*)$/.exec(next);
        if (!indentMatch) break;
        if (baseIndent === null) {
          baseIndent = indentMatch[1].length;
        }
        blockLines.push(next.slice(Math.min(baseIndent, indentMatch[1].length)));
        i += 1;
      }
      data[key] = (
        literal
          ? blockLines.join("\n")
          : blockLines.join(" ").replace(/\s+/g, " ")
      ).trim();
      continue;
    }

    if (rest === "true") {
      data[key] = true;
    } else if (rest === "false") {
      data[key] = false;
    } else {
      data[key] = stripWrappingQuotes(rest);
    }
  }

  return data;
}

function resolveRealPathKey(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function expandSkillPath(rawPath, homeDir, baseDir) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) return "";
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return path.resolve(baseDir || homeDir, trimmed);
}

function loadSkillFromFile(filePath) {
  const isDeclaredSkill = path.basename(filePath) === "SKILL.md";
  let raw = "";
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const fm = parseSkillFrontmatter(raw);
  const rawDesc = typeof fm.description === "string" ? fm.description.trim() : "";
  if (!rawDesc) {
    return null;
  }
  if (fm["disable-model-invocation"] === true) {
    return null;
  }

  const baseDir = path.dirname(filePath);
  const rawName = typeof fm.name === "string" ? fm.name.trim() : "";
  const name = rawName || (isDeclaredSkill ? path.basename(baseDir) : path.basename(filePath, ".md"));
  if (!name) return null;

  return {
    name,
    description: rawDesc,
    filePath: path.resolve(filePath),
    baseDir: path.resolve(baseDir),
  };
}

/**
 * Scan a directory following Pi's skill discovery rules:
 * - If directory contains `SKILL.md`, load it and do not recurse further
 * - Otherwise load direct `.md` files in the root and recurse into subdirectories
 * @param {string} dir
 * @param {boolean} includeRootFiles
 */
function scanSkillsDir(dir, includeRootFiles = true) {
  if (!dir || !existsSync(dir)) return [];
  /** @type {Array<{ name: string, description: string, filePath: string, baseDir: string }>} */
  const found = [];

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (entry.name !== "SKILL.md") continue;
    const fullPath = path.join(dir, entry.name);
    let isFile = entry.isFile();
    if (!isFile && entry.isSymbolicLink()) {
      try {
        isFile = statSync(fullPath).isFile();
      } catch {
        isFile = false;
      }
    }
    if (isFile) {
      const skill = loadSkillFromFile(fullPath);
      if (skill) found.push(skill);
      return found;
    }
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const fullPath = path.join(dir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const st = statSync(fullPath);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      found.push(...scanSkillsDir(fullPath, false));
    } else if (isFile && includeRootFiles && entry.name.endsWith(".md")) {
      const skill = loadSkillFromFile(fullPath);
      if (skill) found.push(skill);
    }
  }

  return found;
}

/**
 * Discover skills using Pi's default locations and precedence:
 * 1. `<piAgentDir>/skills`
 * 2. `~/.agents/skills`
 * 3. `<workspaceDir>/.pi/skills` & `<workspaceDir>/.agents/skills` (when workspace != home)
 * 4. Any `skills: [...]` entries configured in `<piAgentDir>/settings.json`
 *
 * Returns skills deduplicated by symlink target and name, sorted by `name` for
 * deterministic system-prompt caching.
 *
 * @param {{
 *   piAgentDir?: string,
 *   workspaceDir?: string,
 *   homeDir?: string,
 * }} [options]
 * @returns {Array<{ name: string, description: string, filePath: string, baseDir: string }>}
 */
export function discoverLocalSkills(options = {}) {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const piAgentDir = path.resolve(
    options.piAgentDir ?? path.join(homeDir, ".pi", "agent"),
  );
  const workspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : "";

  /** @type {string[]} */
  const roots = [
    path.join(piAgentDir, "skills"),
    path.join(homeDir, ".agents", "skills"),
  ];

  if (
    workspaceDir &&
    resolveRealPathKey(workspaceDir) !== resolveRealPathKey(homeDir)
  ) {
    roots.push(
      path.join(workspaceDir, ".pi", "skills"),
      path.join(workspaceDir, ".agents", "skills"),
    );
  }

  const piSettingsPath = path.join(piAgentDir, "settings.json");
  if (existsSync(piSettingsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(piSettingsPath, "utf8"));
      if (parsed && Array.isArray(parsed.skills)) {
        for (const rawEntry of parsed.skills) {
          if (typeof rawEntry !== "string") continue;
          const expanded = expandSkillPath(
            rawEntry,
            homeDir,
            workspaceDir || homeDir,
          );
          if (expanded) roots.push(expanded);
        }
      }
    } catch {
      // Ignore malformed Pi settings.json
    }
  }

  /** @type {Map<string, { name: string, description: string, filePath: string, baseDir: string }>} */
  const byName = new Map();
  /** @type {Set<string>} */
  const seenRealFiles = new Set();

  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    let skills = [];
    try {
      const st = statSync(root);
      if (st.isFile() && root.endsWith(".md")) {
        const single = loadSkillFromFile(root);
        if (single) skills = [single];
      } else if (st.isDirectory()) {
        skills = scanSkillsDir(root, true);
      }
    } catch {
      continue;
    }

    for (const skill of skills) {
      const realKey = resolveRealPathKey(skill.filePath);
      if (seenRealFiles.has(realKey)) continue;
      if (byName.has(skill.name)) continue;
      seenRealFiles.add(realKey);
      byName.set(skill.name, skill);
    }
  }

  return [...byName.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clipDescription(desc) {
  const compact = String(desc ?? "").replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_DESCRIPTION_CHARS) return compact;
  return `${compact.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`;
}

/**
 * Format discovered skills in standard Agent Skills XML for inclusion at the
 * end of the static system prompt.
 * @param {Array<{ name: string, description: string, filePath: string }>} skills
 * @param {string} [readToolName]
 * @returns {string}
 */
export function formatSkillsForPrompt(skills, readToolName = "read_file") {
  if (!Array.isArray(skills) || skills.length === 0) {
    return "";
  }
  const lines = [
    "",
    "",
    "以下本地 Skill 提供了特定任务与外部系统的操作指南：",
    `当任务匹配某个 skill 的描述时，先用 \`${readToolName}\` 读取其 \`<location>\` 指向的 \`SKILL.md\`；文档中的相对路径均相对于 \`SKILL.md\` 所在目录解析，调用工具时请使用绝对路径。`,
    "",
    "<available_skills>",
  ];

  for (const skill of skills) {
    lines.push("  <skill>");
    lines.push(`    <name>${escapeXml(skill.name)}</name>`);
    lines.push(`    <description>${escapeXml(clipDescription(skill.description))}</description>`);
    lines.push(`    <location>${escapeXml(skill.filePath)}</location>`);
    lines.push("  </skill>");
  }

  lines.push("</available_skills>");
  return lines.join("\n");
}
