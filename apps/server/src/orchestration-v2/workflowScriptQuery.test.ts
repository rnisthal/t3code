// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { assert, describe, vi } from "vite-plus/test";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { readWorkflowScript } from "./workflowScriptQuery.ts";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

const makeFixture = Effect.gen(function* () {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-workflow-script-"));
  const claude = NodePath.join(home, ".claude");
  const root = NodePath.join(claude, "projects");
  const scriptPath = NodePath.join(root, "run.js");
  const outside = NodePath.join(home, "outside.js");
  const files: Array<string> = [];
  const homeSpy = vi.mocked(NodeOS.homedir).mockReturnValue(home);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      homeSpy.mockReset();
      for (const file of files) NodeFS.unlinkSync(file);
      // Leave any unexpected files in place, even inside this private home.
      for (const dir of [root, claude, home]) {
        if (NodeFS.existsSync(dir)) NodeFS.rmdirSync(dir);
      }
    }),
  );
  NodeFS.mkdirSync(root, { recursive: true });
  NodeFS.writeFileSync(scriptPath, "export const meta = {};\n", { flag: "wx" });
  files.push(scriptPath);
  NodeFS.writeFileSync(outside, "evil\n", { flag: "wx" });
  files.push(outside);
  return { scriptPath, outside, root, files };
});

describe("readWorkflowScript containment", () => {
  effectIt.effect("serves a real script under the projects root", () =>
    Effect.gen(function* () {
      const { scriptPath } = yield* makeFixture;
      const result = yield* readWorkflowScript({ scriptPath });
      assert.include(result.contents, "export const meta");
      assert.equal(result.truncated, false);
    }),
  );

  effectIt.effect("rejects relative and non-js paths", () =>
    Effect.gen(function* () {
      const { scriptPath } = yield* makeFixture;
      const relative = yield* Effect.exit(readWorkflowScript({ scriptPath: "run.js" }));
      assert.equal(relative._tag, "Failure");
      const nonJs = yield* Effect.exit(
        readWorkflowScript({ scriptPath: NodePath.join(NodePath.dirname(scriptPath), "run.ts") }),
      );
      assert.equal(nonJs._tag, "Failure");
    }),
  );

  effectIt.effect("rejects paths outside the root", () =>
    Effect.gen(function* () {
      const { outside } = yield* makeFixture;
      const error = yield* Effect.flip(readWorkflowScript({ scriptPath: outside }));
      assert.equal(error.reason, "outside-root");
    }),
  );

  effectIt.effect.skipIf(!symlinksSupported)("rejects symlink escapes", () =>
    Effect.gen(function* () {
      const { root, files, outside } = yield* makeFixture;
      const link = NodePath.join(root, "sneaky.js");
      NodeFS.symlinkSync(outside, link);
      files.push(link);
      assert.isTrue(NodeFS.lstatSync(link).isSymbolicLink());
      const error = yield* Effect.flip(readWorkflowScript({ scriptPath: link }));
      assert.equal(error.reason, "outside-root");
    }),
  );
});
