// Tests for the PreToolUse guard. Ported from webapp-template's vitest suite to node:test,
// plus the rule this repo adds: vendored spec artefacts are refreshed by sync.mjs, never edited.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const guard = fileURLToPath(new URL("./guard.mjs", import.meta.url));

function run(input) {
  const { status, stderr } = spawnSync(process.execPath, [guard], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  return { status, stderr };
}

const bash = (command) => run({ tool_name: "Bash", tool_input: { command } });
const edit = (file_path, tool_name = "Edit") => run({ tool_name, tool_input: { file_path } });

describe("guard: pushes to main", () => {
  for (const command of [
    "git push origin main",
    "git push -u origin HEAD:main",
    'git push origin "main"',
    "git push origin refs/heads/main",
    "git -C ../app push origin master",
    "git status && git push origin main",
    "(cd app && git push origin main)",
    "FOO=1 git push origin main",
    "git push --all origin",
    "git push --mirror origin",
    "cat <<'EOF' > notes.txt\nhello\nEOF\ngit push origin main",
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      const { status, stderr } = bash(command);
      assert.equal(status, 2);
      assert.match(stderr, /main|every branch/);
    });
  }

  for (const command of [
    "git push -u origin feat/x",
    "git push -u origin feat/main-menu",
    "git push -u origin feat/x && gh pr create --base main",
    'git commit -m "Block git push origin main"',
    "git commit -F - <<'EOF'\nNever git push origin main\nEOF",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => assert.equal(bash(command).status, 0));
  }
});

describe("guard: force-push and hooks", () => {
  for (const command of [
    "git push --force origin feat/x",
    "git push -f origin feat/x",
    "git push --force-with-lease",
    "git push origin +feat/x",
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      const { status, stderr } = bash(command);
      assert.equal(status, 2);
      assert.match(stderr, /force-push/);
    });
  }

  it("blocks --no-verify", () => assert.equal(bash("git commit --no-verify -m x").status, 2));
});

describe("guard: vendored spec artefacts", () => {
  for (const p of [
    "/repo/content/SPEC.md",
    "/repo/content/CHANGELOG.md",
    "/repo/content/COMPARISON.md",
    "/repo/content/pet.schema.json",
    "/repo/content/spec-version.json",
    "/repo/static/schema/v0.4.0/open-predicate-schema.json",
  ]) {
    it(`blocks editing ${p}`, () => {
      for (const tool of ["Edit", "Write", "MultiEdit"]) {
        const { status, stderr } = edit(p, tool);
        assert.equal(status, 2);
        assert.match(stderr, /npm run sync/);
      }
    });
  }

  it("still allows reading them", () => {
    assert.equal(edit("/repo/content/SPEC.md", "Read").status, 0);
  });

  for (const p of ["/repo/lib/problems.mjs", "/repo/sync.mjs", "/repo/README.md"]) {
    it(`allows editing ${p}`, () => assert.equal(edit(p).status, 0));
  }

  it("lets sync.mjs rewrite them, since that runs through Bash", () => {
    assert.equal(bash("node sync.mjs v0.6.2").status, 0);
  });
});
