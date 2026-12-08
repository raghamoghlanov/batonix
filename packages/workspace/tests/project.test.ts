import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectAt, projectFolders, readIdea, removeProject } from "../src/project.ts";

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

describe("readIdea", () => {
  it("reads a file and names the project after it", () => {
    const dir = mkdtempSync(join(tmpdir(), "batonix-idea-"));
    const file = join(dir, "plant-reminder.md");

    writeFileSync(file, "# Idea: plants\n");

    expect(readIdea(file)).toEqual({ text: "# Idea: plants\n", defaultName: "plant-reminder" });
    expect(readIdea(file, { discuss: true }).defaultName).toBe("plant-reminder");
  });

  it("takes text as the idea itself only for a discussion", () => {
    const text = "  A habit tracker for remote teams that nudges in chat  ";

    expect(readIdea(text, { discuss: true })).toEqual({
      text: "A habit tracker for remote teams that nudges in chat\n",
      defaultName: "A habit tracker for remote",
    });
    expect(() => readIdea(text)).toThrow(/idea file not found/);
  });

  it("refuses an empty idea", () => {
    expect(() => readIdea("   ", { discuss: true })).toThrow(/idea is empty/);
  });
});
