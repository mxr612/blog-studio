import {
  chmodSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
} from "@mariozechner/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import { createLocalHarnessTools } from "../electron/agent/local-tools.mjs";
import {
  discoverLocalSkills,
  formatSkillsForPrompt,
} from "../electron/agent/skills.mjs";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempDir(prefix = "blog-studio-agent-harness-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent Pi skills discovery, local harness tools & unified permissions", () => {
  it("discovers skills across Pi default locations with priority, symlink dedup, YAML scalars & deterministic sorting", async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, "home");
    const piAgentDir = path.join(homeDir, ".pi", "agent");
    const workspaceDir = path.join(root, "workspace");

    // 1. Highest priority: <piAgentDir>/skills
    const zSkillDir = path.join(piAgentDir, "skills", "zotero-ops");
    mkdirSync(zSkillDir, { recursive: true });
    writeFileSync(
      path.join(zSkillDir, "SKILL.md"),
      [
        "---",
        "name: zotero-ops",
        "description: >",
        "  Query local Zotero items",
        "  via bundled helper CLI.",
        "---",
        "# Zotero Ops",
      ].join("\n"),
    );

    // 2. Second priority: ~/.agents/skills (includes collision with zotero-ops + hidden skill + disabled skill)
    const agentsSkillsDir = path.join(homeDir, ".agents", "skills");
    mkdirSync(path.join(agentsSkillsDir, "zotero-ops"), { recursive: true });
    writeFileSync(
      path.join(agentsSkillsDir, "zotero-ops", "SKILL.md"),
      "---\nname: zotero-ops\ndescription: Lower priority duplicate\n---\n",
    );
    mkdirSync(path.join(agentsSkillsDir, "alpha-tool"), { recursive: true });
    const alphaSkillFile = path.join(agentsSkillsDir, "alpha-tool", "SKILL.md");
    writeFileSync(
      alphaSkillFile,
      '---\nname: "alpha-tool"\ndescription: "Run <alpha> CLI & scripts"\n---\n# Alpha',
    );
    mkdirSync(path.join(agentsSkillsDir, "hidden-skill"), { recursive: true });
    writeFileSync(
      path.join(agentsSkillsDir, "hidden-skill", "SKILL.md"),
      "---\nname: hidden-skill\ndescription: Should stay hidden\ndisable-model-invocation: true\n---\n",
    );

    // 3. Project root: <workspaceDir>/.agents/skills (direct .md file + symlink duplicate)
    const wsAgentsSkills = path.join(workspaceDir, ".agents", "skills");
    mkdirSync(wsAgentsSkills, { recursive: true });
    writeFileSync(
      path.join(wsAgentsSkills, "direct-note.md"),
      "---\ndescription: Workspace direct markdown skill\n---\nBody",
    );
    writeFileSync(
      path.join(wsAgentsSkills, "no-desc.md"),
      "---\nname: ignored\n---\nMissing description",
    );
    symlinkSync(alphaSkillFile, path.join(wsAgentsSkills, "alpha-symlink.md"));

    // 4. Extra path via <piAgentDir>/settings.json
    const extraDir = path.join(root, "extra-skills", "beta-search");
    mkdirSync(extraDir, { recursive: true });
    writeFileSync(
      path.join(extraDir, "SKILL.md"),
      "---\ndescription: Web search via external CLI\n---\n",
    );
    writeFileSync(
      path.join(piAgentDir, "settings.json"),
      JSON.stringify({ skills: [path.join(root, "extra-skills")] }),
    );

    const skills = discoverLocalSkills({ piAgentDir, workspaceDir, homeDir });
    expect(skills.map((s) => s.name)).toEqual([
      "alpha-tool",
      "beta-search",
      "direct-note",
      "zotero-ops",
    ]);

    const zotero = skills.find((s) => s.name === "zotero-ops")!;
    expect(zotero.description).toBe("Query local Zotero items via bundled helper CLI.");
    expect(zotero.filePath).toBe(path.join(zSkillDir, "SKILL.md"));

    const promptXml = formatSkillsForPrompt(skills, "read_file");
    expect(promptXml).toContain("<available_skills>");
    expect(promptXml).toContain("read_file");
    expect(promptXml).toContain("Run &lt;alpha&gt; CLI &amp; scripts");
    expect(promptXml).not.toContain("hidden-skill");
  });

  it("read_file supports pagination, directory listing, active article redirect, sensitive credential guard & binary rejection", async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, "home");
    const piAgentDir = path.join(homeDir, ".pi", "agent");
    const workspaceDir = path.join(root, "workspace");
    mkdirSync(path.join(homeDir, ".ssh"), { recursive: true });
    mkdirSync(piAgentDir, { recursive: true });
    mkdirSync(path.join(workspaceDir, "sub"), { recursive: true });

    const sampleFile = path.join(workspaceDir, "notes.txt");
    writeFileSync(
      sampleFile,
      Array.from({ length: 12 }, (_, i) => `row-${i + 1}`).join("\n"),
    );

    const activeArticle = path.join(workspaceDir, "current-post.md");
    writeFileSync(activeArticle, "# Draft on disk\n");

    const settingsPath = path.join(root, "agent-settings.json");
    writeFileSync(settingsPath, '{"apiKey":"secret"}');
    writeFileSync(path.join(piAgentDir, "auth.json"), '{"token":"secret"}');
    const sshKey = path.join(homeDir, ".ssh", "id_ed25519");
    writeFileSync(sshKey, "PRIVATE KEY");
    const binFile = path.join(workspaceDir, "bin.dat");
    writeFileSync(binFile, Buffer.from([0x41, 0x00, 0x42, 0x43]));

    const tools = createLocalHarnessTools({
      getWorkspaceDir: () => workspaceDir,
      getActiveArticlePath: () => activeArticle,
      settingsPath,
      piAgentDir,
      homeDir,
      probeLoginShell: false,
    });
    const readFile = tools.find((t) => t.name === "read_file")!;

    // Paginated read with relative path
    const page = await readFile.execute("rf1", {
      path: "notes.txt",
      offset: 3,
      limit: 4,
    });
    const pageText = (page.content[0] as any).text;
    expect(pageText).toContain("L3: row-3");
    expect(pageText).toContain("L6: row-6");
    expect(pageText).not.toContain("L7: row-7");
    expect(pageText).toContain("offset=7");
    expect((page.details as any).endLine).toBe(6);

    // Directory listing
    const dirRes = await readFile.execute("rf2", { path: workspaceDir });
    expect((dirRes.content[0] as any).text).toContain("notes.txt");
    expect((dirRes.content[0] as any).text).toContain("sub/");

    // Active article guard redirects to read_article
    const activeRes = await readFile.execute("rf3", { path: activeArticle });
    expect((activeRes.details as any).error).toBe("use_read_article");
    expect((activeRes.content[0] as any).text).toContain("read_article");

    // Sensitive credential paths blocked
    for (const secretPath of [
      settingsPath,
      path.join(piAgentDir, "auth.json"),
      "~/.ssh/id_ed25519",
    ]) {
      const blocked = await readFile.execute("rf_sec", { path: secretPath });
      expect((blocked.details as any).error).toBe("sensitive_path_blocked");
    }

    // Binary file rejected
    const binRes = await readFile.execute("rf_bin", { path: binFile });
    expect((binRes.details as any).error).toBe("binary_file");
  });

  it("bash executes local commands, captures exit codes, and aborts cleanly via AbortSignal", async () => {
    const root = await makeTempDir();
    const scriptPath = path.join(root, "hello.sh");
    writeFileSync(scriptPath, '#!/bin/sh\necho "out:$1"\necho "err-line" >&2\n');
    chmodSync(scriptPath, 0o755);

    const tools = createLocalHarnessTools({
      getWorkspaceDir: () => root,
      homeDir: root,
      probeLoginShell: false,
    });
    const bash = tools.find((t) => t.name === "bash")!;

    const ok = await bash.execute("b1", { command: `"${scriptPath}" world` });
    expect((ok.content[0] as any).text).toContain("out:world");
    expect((ok.content[0] as any).text).toContain("err-line");
    expect((ok.details as any).exitCode).toBe(0);

    const fail = await bash.execute("b2", { command: "exit 7" });
    expect((fail.content[0] as any).text).toContain("[exit code 7]");
    expect((fail.details as any).exitCode).toBe(7);

    const ac = new AbortController();
    const slowPromise = bash.execute(
      "b3",
      { command: "sleep 10" },
      ac.signal,
    );
    setTimeout(() => ac.abort(), 80);
    const abortedRes = await slowPromise;
    expect((abortedRes.details as any).aborted).toBe(true);
    expect((abortedRes.content[0] as any).text).toContain("[命令已中止]");
  });

  it("enforces unified Pi permission modes (propose / ask / auto) across bash and includes discovered skills in system prompt", async () => {
    const root = await makeTempDir();
    const homeDir = path.join(root, "home");
    const piAgentDir = path.join(homeDir, ".pi", "agent");
    const skillDir = path.join(homeDir, ".agents", "skills", "custom-cli");
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(piAgentDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: custom-cli\ndescription: Run external check CLI.\n---\n# Guide\nRun `echo skill-ok`.\n",
    );

    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(root, "agent-settings.json");
    const events: any[] = [];
    const seenSystemPrompts: string[] = [];

    let callSeq = 0;
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      piAgentDir,
      homeDir,
      getWorkspaceDir: () => root,
      probeLoginShell: false,
      onEvent: (ev) => events.push(ev),
      streamFn: (_model, context) => {
        callSeq += 1;
        seenSystemPrompts.push(context.systemPrompt ?? "");
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          // Determine scenario by inspecting tool results or call count within each comment
          const msgs = context.messages ?? [];
          const hasToolResult = msgs.some((m: any) => m.role === "toolResult");
          const promptText = JSON.stringify(msgs[0] ?? "");

          if (!hasToolResult && promptText.includes("CASE_PROPOSE")) {
            const msg = fauxAssistantMessage(
              [
                fauxToolCall("read_file", { path: path.join(skillDir, "SKILL.md") }, { id: "tc_rf" }),
                fauxToolCall("bash", { command: "echo should-not-run" }, { id: "tc_bash_block" }),
              ],
              { stopReason: "toolUse" },
            );
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
            return;
          }
          if (!hasToolResult && promptText.includes("CASE_ASK")) {
            const msg = fauxAssistantMessage(
              fauxToolCall("bash", { command: "echo ask-ok" }, { id: "tc_bash_ask" }),
              { stopReason: "toolUse" },
            );
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
            return;
          }
          if (!hasToolResult && promptText.includes("CASE_AUTO")) {
            const msg = fauxAssistantMessage(
              fauxToolCall("bash", { command: "echo auto-ok" }, { id: "tc_bash_auto" }),
              { stopReason: "toolUse" },
            );
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
            return;
          }

          const finalMsg = fauxAssistantMessage("已完成本地检查。");
          stream.push({ type: "done", reason: "stop", message: finalMsg });
          stream.end(finalMsg);
        });
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-harness-test",
    });

    // 1. propose mode: read_file works, bash is blocked by beforeToolCall
    await coordinator.createComment("s1", "doc:h1", {
      scopeType: "document",
      editPermission: "propose",
      prompt: "CASE_PROPOSE",
      document: { title: "Harness", tags: [], body: "正文", docRevision: 1 },
    });
    const proposeReadEnd = events.find((e) => e.toolCallId === "tc_rf" && e.type === "tool_end");
    const proposeBashEnd = events.find((e) => e.toolCallId === "tc_bash_block" && e.type === "tool_end");
    expect(proposeReadEnd?.isError).toBe(false);
    expect(proposeReadEnd?.resultPreview).toContain("# Guide");
    expect(proposeBashEnd?.isError).toBe(true);
    expect(proposeBashEnd?.resultPreview).toContain("「建议」");

    // 2. ask mode: emits edit_approval_request with kind="bash" & executes once approved
    const askPromise = coordinator.createComment("s1", "doc:h1", {
      scopeType: "document",
      editPermission: "ask",
      prompt: "CASE_ASK",
      document: { title: "Harness", tags: [], body: "正文", docRevision: 1 },
    });
    // Wait until approval request event arrives
    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === "edit_approval_request" && e.kind === "bash")) {
          resolve();
        } else {
          setTimeout(check, 5);
        }
      };
      check();
    });
    const apprReq = events.find((e) => e.type === "edit_approval_request" && e.kind === "bash");
    expect(apprReq.command).toBe("echo ask-ok");
    expect(apprReq.toolName).toBe("bash");
    coordinator.respondEditApproval(apprReq.requestId, { approved: true });
    await askPromise;

    const askBashEnd = events.find((e) => e.toolCallId === "tc_bash_ask" && e.type === "tool_end");
    expect(askBashEnd?.isError).toBe(false);
    expect(askBashEnd?.resultPreview).toContain("ask-ok");

    // 3. auto mode: bash runs directly without approval request
    await coordinator.createComment("s1", "doc:h1", {
      scopeType: "document",
      editPermission: "auto",
      prompt: "CASE_AUTO",
      document: { title: "Harness", tags: [], body: "正文", docRevision: 1 },
    });
    const autoBashEnd = events.find((e) => e.toolCallId === "tc_bash_auto" && e.type === "tool_end");
    expect(autoBashEnd?.isError).toBe(false);
    expect(autoBashEnd?.resultPreview).toContain("auto-ok");

    // 4. Skills XML appended identically across calls for prompt-cache stability
    expect(callSeq).toBeGreaterThanOrEqual(3);
    expect(seenSystemPrompts[0]).toContain("<available_skills>");
    expect(seenSystemPrompts[0]).toContain("<name>custom-cli</name>");
    for (const sp of seenSystemPrompts) {
      expect(sp).toBe(seenSystemPrompts[0]);
    }
  });
});
