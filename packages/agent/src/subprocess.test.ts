import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { hashBytes } from "@flagstage/storage";

import { buildPrompt, formatAccountSkills } from "./prompt";
import { buildAgentEnv } from "./runner";
import { HAND_EDIT_GUIDANCE } from "./site-tools/guard";
import { assistantReply, runSubprocessEdit, skillsDirectory } from "./subprocess";
import type { WorkspaceSource } from "./workspace";

describe("subprocess editor", () => {
  it("keeps a hand-edit retry outside the untrusted request", () => {
    const prompt = buildPrompt("Change the footer", undefined, HAND_EDIT_GUIDANCE);
    const start = prompt.indexOf("<untrusted>");
    const end = prompt.indexOf("</untrusted>");
    const untrusted = prompt.slice(start, end);
    expect(untrusted).toContain("Change the footer");
    expect(untrusted).not.toContain("find_pages");
    expect(prompt).toContain(HAND_EDIT_GUIDANCE);
  });

  it("puts account skills beside the site skill, outside the untrusted request", () => {
    const accountSkills = formatAccountSkills([
      { name: "Brand voice", body: "Headlines name the event." },
      { name: "Legal lines", body: "Keep the footer legal line on every page." }
    ]);
    const prompt = buildPrompt(
      "Change the footer",
      "Use the site skill for includes.",
      undefined,
      accountSkills
    );
    const start = prompt.indexOf("<untrusted>");
    const trusted = prompt.slice(0, start);
    const untrusted = prompt.slice(start, prompt.indexOf("</untrusted>"));
    expect(trusted).toContain("Headlines name the event.");
    expect(trusted).toContain("Keep the footer legal line on every page.");
    expect(trusted).toContain("Use the site skill for includes.");
    expect(trusted.indexOf("Headlines name the event.")).toBeLessThan(
      trusted.indexOf("Use the site skill for includes.")
    );
    expect(untrusted).not.toContain("Headlines name the event.");
    expect(untrusted).toContain("Change the footer");
  });

  it("reads the assistant note from opencode json and skips tool events", () => {
    const stdout = [
      JSON.stringify({ type: "tool", part: { type: "tool", tool: "find_pages" } }),
      JSON.stringify({ type: "text", part: { type: "text", text: "The footer now says 2026." } }),
      "not json"
    ].join("\n");
    expect(assistantReply(stdout)).toBe("The footer now says 2026.");
  });

  it("runs a local command without database or cloud credentials", async () => {
    const env = buildAgentEnv({
      PATH: process.env.PATH,
      DATABASE_URL: "postgres://secret",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_ACCESS_KEY_ID: "key"
    });
    const result = await runSubprocessEdit({
      bin: process.execPath,
      args: [
        "-e",
        "require('fs').appendFileSync('index.html', process.env.DATABASE_URL || process.env.AWS_SECRET_ACCESS_KEY || 'clean')"
      ],
      files: new Map([["index.html", new TextEncoder().encode("<html></html>")]]),
      request: "Add a note",
      env,
      timeoutMs: 10_000,
      skillsDir: skillsDirectory
    });
    const html = new TextDecoder().decode(result.files.get("index.html"));
    expect(html).toContain("clean");
    expect(html).not.toContain("postgres://secret");
    expect(result.changed).toBe(true);
  });

  it("runs OpenCode headless against the bedrock model", async () => {
    const bin = join(mkdtempSync(join(tmpdir(), "opencode-bin-")), "opencode");
    writeFileSync(bin, '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$PWD/args.txt"\n');
    chmodSync(bin, 0o755);
    const result = await runSubprocessEdit({
      bin,
      files: new Map([["index.html", new TextEncoder().encode("<html></html>")]]),
      request: "Add a note",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: tmpdir(),
        AGENT_MODEL: "amazon.nova-micro-v1:0",
        AWS_REGION: "us-east-1"
      },
      timeoutMs: 10_000
    });
    const args = new TextDecoder().decode(result.files.get("args.txt"));
    expect(args).toContain("run\n--standalone\n--archived\n--auto\n--format\njson");
    expect(args).toContain("--model\namazon-bedrock/amazon.nova-micro-v1:0");
    expect(args).toContain(
      "find_pages, read_page, edit_include, set_meta, retag, replace_text, list_links"
    );
    expect(args).toContain("<untrusted>\nAdd a note\n</untrusted>");
    expect(result.files.has("opencode.json")).toBe(false);
  });

  it("loads the site skill into the prompt and keeps it in the snapshot", async () => {
    const skill = '---\nname: site\ndescription: "Use for every edit."\n---\n\nSITE_SKILL_MARKER\n';
    const result = await runSubprocessEdit({
      bin: process.execPath,
      args: [
        "-e",
        [
          "const fs=require('fs');",
          "const prompt=fs.readFileSync('.flagstage/request.md','utf8');",
          "const site=fs.readFileSync('.flagstage/skills/site/SKILL.md','utf8');",
          "if(!site.includes('SITE_SKILL_MARKER')) process.exit(3);",
          "if(!prompt.includes('SITE_SKILL_MARKER')) process.exit(2);",
          "if(!fs.existsSync('.flagstage/skills/forms/SKILL.md')) process.exit(4);"
        ].join("")
      ],
      files: new Map([
        ["index.html", new TextEncoder().encode("<html></html>")],
        [".flagstage/skills/site/SKILL.md", new TextEncoder().encode(skill)]
      ]),
      request: "Add a note",
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir() },
      timeoutMs: 10_000,
      skillsDir: skillsDirectory
    });
    expect(result.changed).toBe(false);
    expect(new TextDecoder().decode(result.files.get(".flagstage/skills/site/SKILL.md"))).toBe(
      skill
    );
    expect(new TextDecoder().decode(result.files.get("index.html"))).toBe("<html></html>");
    expect(result.files.has(".flagstage/request.md")).toBe(false);
  });

  it("exposes the site-edit tools through the workspace plugin", async () => {
    const result = await runSubprocessEdit({
      bin: process.execPath,
      args: [
        "-e",
        [
          "const fs=require('fs');",
          "const cfg=JSON.parse(fs.readFileSync('.flagstage/tool-server.json','utf8'));",
          "const plugin=fs.readFileSync('.opencode/plugins/site-edit.js','utf8');",
          "if(!plugin.includes('ctx.tool.transform')||plugin.includes('@opencode/plugin')) process.exit(2);",
          "async function call(input){",
          "const response=await fetch('http://127.0.0.1:'+cfg.port+'/tool',{method:'POST',headers:{authorization:'Bearer '+cfg.token,'content-type':'application/json'},body:JSON.stringify({tool:'replace_text',input})});",
          "return response.json();}",
          "(async()=>{",
          "const preview=await call({find:'marina',replace:'harbor'});",
          "if(!preview.dryRunId||preview.changed!==1) process.exit(4);",
          "const denied=await fetch('http://127.0.0.1:'+cfg.port+'/tools');",
          "if(denied.status!==401) process.exit(5);",
          "const applied=await call({find:'marina',replace:'harbor',apply:preview.dryRunId});",
          "if(!applied.applied) process.exit(6);",
          "})().catch((error)=>{console.error(error);process.exit(1);});"
        ].join("")
      ],
      files: new Map([
        ["index.html", new TextEncoder().encode("<p>The marina is open. Try the marinara.</p>")]
      ]),
      request: "Rename marina",
      env: { PATH: "/usr/bin:/bin", HOME: tmpdir() },
      timeoutMs: 10_000
    });
    const html = new TextDecoder().decode(result.files.get("index.html"));
    expect(html).toContain("The harbor is open. Try the marinara.");
    expect(result.files.has(".opencode/plugins/site-edit.js")).toBe(false);
    expect(result.files.has("opencode.json")).toBe(false);
    expect(result.toolLog.map((call) => `${call.tool}:${call.mode}`)).toEqual([
      "replace_text:dry-run",
      "replace_text:apply"
    ]);
    expect(result.toolLog[1]?.files).toEqual(["index.html"]);
  });

  describe("with part of the site", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const site: Record<string, string> = {
      "index.html": "<html>home</html>",
      "old.html": "<html>old</html>",
      "news/2/index.html": "<html>two</html>",
      "news/3/index.html": "<html>three</html>",
      "news/4/index.html": "<html>four</html>",
      "_inc/header.html": "<header></header>"
    };

    function sourceOf(reads: string[]): WorkspaceSource {
      return {
        entries: new Map(
          Object.entries(site).map(([path, text]) => [
            path,
            { hash: hashBytes(encode(text)), size: text.length }
          ])
        ),
        async read(path) {
          reads.push(path);
          const text = site[path];
          return text === undefined ? null : encode(text);
        }
      };
    }

    const staged = () =>
      new Map(
        ["index.html", "old.html", "_inc/header.html"].map((path) => [
          path,
          encode(site[path] ?? "")
        ])
      );

    const script = [
      "const fs=require('fs');",
      "const cfg=JSON.parse(fs.readFileSync('.flagstage/tool-server.json','utf8'));",
      "const call=(tool,input)=>fetch('http://127.0.0.1:'+cfg.port+'/tool',{method:'POST',headers:{authorization:'Bearer '+cfg.token,'content-type':'application/json'},body:JSON.stringify({tool,input})}).then((r)=>r.json());",
      "(async()=>{",
      "if(!fs.readFileSync('.flagstage/files.txt','utf8').includes('news/4/index.html')) process.exit(3);",
      "if(fs.existsSync('news/2/index.html')) process.exit(4);",
      "const page=await call('read_page',{path:'news/2/index.html'});",
      "if(!page.text||!fs.existsSync('news/2/index.html')) process.exit(5);",
      "fs.appendFileSync('news/2/index.html','<!-- edited -->');",
      "fs.appendFileSync('index.html','<!-- home -->');",
      "fs.rmSync('old.html');",
      "await call('find_pages',{glob:'news/3/*'});",
      "if(!fs.existsSync('news/3/index.html')) process.exit(6);",
      "if(fs.existsSync('news/4/index.html')) process.exit(7);",
      "})();"
    ].join("");

    it("rejects a broad tool request before fetching oversized files", async () => {
      const reads: string[] = [];
      const source = sourceOf(reads);
      const entry = source.entries.get("news/3/index.html");
      if (!entry) throw new Error("Missing page");
      entry.size = 600 * 1024 ** 2;
      const command =
        script.slice(0, script.indexOf("(async()=>")) +
        "call('find_pages',{}).then(r=>{if(!r.error||fs.existsSync('news/3/index.html'))process.exit(8);});";
      await runSubprocessEdit({
        bin: process.execPath,
        args: ["-e", command],
        files: staged(),
        source,
        request: "Find pages",
        env: buildAgentEnv({ PATH: process.env.PATH }),
        timeoutMs: 20000
      });
      expect(reads).toEqual([]);
    });

    it("brings a page in when a tool asks for it, and returns only what differs", async () => {
      const reads: string[] = [];
      const result = await runSubprocessEdit({
        bin: process.execPath,
        args: ["-e", script],
        files: staged(),
        source: sourceOf(reads),
        request: "Edit news 2",
        env: buildAgentEnv({ PATH: process.env.PATH }),
        timeoutMs: 20_000
      });
      expect(result.partial).toBe(true);
      expect(result.changed).toBe(true);
      expect([...result.files.keys()].sort()).toEqual(["index.html", "news/2/index.html"]);
      expect(new TextDecoder().decode(result.files.get("news/2/index.html"))).toBe(
        "<html>two</html><!-- edited -->"
      );
      expect(result.removed).toEqual(["old.html"]);
      expect(reads.sort()).toEqual(["news/2/index.html", "news/3/index.html"]);
      expect(result.toolLog.map((entry) => entry.tool)).toEqual(["read_page", "find_pages"]);
    });

    it("reports no change when nothing differs from the snapshot", async () => {
      const result = await runSubprocessEdit({
        bin: process.execPath,
        args: ["-e", "0"],
        files: staged(),
        source: sourceOf([]),
        request: "Nothing",
        env: buildAgentEnv({ PATH: process.env.PATH }),
        timeoutMs: 20_000
      });
      expect(result.changed).toBe(false);
      expect(result.files.size).toBe(0);
      expect(result.removed).toEqual([]);
    });

    it("tells the editor the directory holds part of the site, and only then", () => {
      const partial = buildPrompt("Change it", undefined, undefined, undefined, true);
      const whole = buildPrompt("Change it");
      expect(partial).toContain("holds part of the site");
      expect(partial).toContain(".flagstage/files.txt");
      expect(whole).not.toContain("part of the site");
    });
  });
});
