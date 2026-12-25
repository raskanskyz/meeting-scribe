// Intent: the agent-access brief - a short SKILL.md in the Agent Skills format,
// installed on request, teaches the reading order list, digest, excerpt; the
// command runs by the app's own binary with ELECTRON_RUN_AS_NODE=1.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { agentAccessInstalled, installAgentAccess } from "./agentInstall.ts";

test("install writes a runnable launcher and a skill that names the reading order", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ms-install-"));
  // a path with a space and a quote, as "Meeting Scribe.app" has a space
  const dir = path.join(home, "App Dir's");
  fs.mkdirSync(dir);
  const script = path.join(dir, "query.js");
  fs.writeFileSync(script, 'console.log(process.env.ELECTRON_RUN_AS_NODE + " " + process.argv.slice(2).join("|"));');
  assert.equal(await agentAccessInstalled(home), false);
  const done = await installAgentAccess({ home, exe: process.execPath, script });
  assert.equal(await agentAccessInstalled(home), true);

  const out = execFileSync(done.command, ["search", "two words"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  assert.equal(out.trim(), "1 search|two words");

  const skill = fs.readFileSync(done.skill, "utf8");
  const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill);
  assert.ok(front, "front matter with name and description");
  assert.equal(front[1], path.basename(path.dirname(done.skill)));
  const at = (s) => skill.indexOf(s);
  assert.ok(at(" list ") > 0 && at(" list ") < at(" digest ") && at(" digest ") < at(" excerpt "), "list, then digest, then excerpt");
  assert.ok(skill.includes(done.command));
  assert.ok(skill.split("\n").length < 40, "a short skill");
});
