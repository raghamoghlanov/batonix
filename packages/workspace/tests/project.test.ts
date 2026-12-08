import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectAt, projectFolders, removeProject } from "../src/project.ts";

function workspaceWith(...folders: string[]): string {
  const workspace = mkdtempSync(join(tmpdir(), "batonix-remove-"));

  for (const folder of folders) mkdirSync(join(workspace, folder), { recursive: true });

  return workspace;
}

describe("removeProject", () => {
  it("deletes the product repo and its worktrees, and nothing next to them", () => {
    const workspace = workspaceWith(
      "greeter/.batonix",
      "greeter.worktrees/T-002",
      "other/.batonix",
    );
    const project = projectAt(join(workspace, "greeter"));

    writeFileSync(join(project.dir, "README.md"), "greeter\n");

    expect(removeProject(project)).toEqual([project.dir, `${project.dir}.worktrees`]);
    expect(existsSync(project.dir)).toBe(false);
    expect(existsSync(`${project.dir}.worktrees`)).toBe(false);
    expect(existsSync(join(workspace, "other", ".batonix"))).toBe(true);
  });

  it("lists only the folders that exist", () => {
    const workspace = workspaceWith("greeter/.batonix");

    expect(projectFolders(projectAt(join(workspace, "greeter")))).toEqual([
      join(workspace, "greeter"),
    ]);
  });

  it("refuses a folder that is not a Batonix project", () => {
    const workspace = workspaceWith("notes");

    expect(() => removeProject(projectAt(join(workspace, "notes")))).toThrow(
      /not a Batonix project/,
    );
    expect(existsSync(join(workspace, "notes"))).toBe(true);
  });
});
