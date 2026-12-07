import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_PIPELINE } from "@batonix/assets";
import { Document, type Node, parseDocument, parse as parseYamlString } from "yaml";
import { BatonixError } from "./errors.ts";
import type { RoleId } from "./role-ids.ts";

/**
 * The user's own settings: a yaml with only what differs from the bundled
 * default.yaml, laid over it key by key. `batonix configure` writes it; a human
 * may edit it too. A `null` value removes the bundled key (a role that should
 * take the default agent although default.yaml gives it its own).
 */

type Settings = Record<string, unknown>;

type SettingPath = string[];

/** What `batonix configure` asks; an undefined value means "not set". */
export interface ConfigAnswers {
  workspace: string;
  defaults: AgentAnswer;
  roles: Partial<Record<RoleId, Partial<AgentAnswer>>>;
  gates: Record<string, boolean>;
}

export interface AgentAnswer {
  /** "<provider>/<model>". */
  agent: string;
  effort?: string;
}

export function userConfigFile(): string {
  return process.env.BATONIX_CONFIG ?? join(homedir(), ".batonix", "config.yaml");
}

/** The user's settings, or undefined when the file does not exist. */
export function readUserConfig(file = userConfigFile()): Settings | undefined {
  if (!existsSync(file)) return undefined;

  const settings = parseYamlString(readFileSync(file, "utf8")) ?? {};

  if (!isSettings(settings)) throw new BatonixError("Fatal", `${file} is not a yaml mapping`);

  return settings;
}

/** The bundled default.yaml as plain values. */
export function readBundledSettings(): Settings {
  return parseYamlString(readFileSync(DEFAULT_PIPELINE, "utf8")) ?? {};
}

/** `overlay` laid over `base`: mappings merge, other values replace, `null` removes. */
export function mergeSettings(base: Settings, overlay: Settings): Settings {
  const merged: Settings = { ...base };

  for (const [key, value] of Object.entries(overlay)) {
    if (value === null) {
      delete merged[key];
      continue;
    }

    const baseValue = merged[key];

    merged[key] =
      isSettings(value) && isSettings(baseValue) ? mergeSettings(baseValue, value) : value;
  }

  return merged;
}

/**
 * Writes the answers to the user's file: only what differs from default.yaml,
 * so a later Batonix release can change the other defaults. Comments and keys
 * the answers do not cover are kept.
 */
export function saveUserConfig(answers: ConfigAnswers, file = userConfigFile()): void {
  const bundled = readBundledSettings();
  const doc = existsSync(file) ? parseDocument(readFileSync(file, "utf8")) : newUserConfig();

  for (const [path, value] of answerEntries(answers)) {
    setOverride(doc, path, value, valueAt(bundled, path));
  }

  dropEmptyMappings(doc, ["defaults"]);
  dropEmptyMappings(doc, ["roles"]);

  writeAtomically(file, doc.toString());
}

/** A whole file or the old one, never half: a run killed while writing leaves the old one. */
function writeAtomically(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`;

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}

function newUserConfig(): Document {
  const doc = new Document({});

  doc.commentBefore =
    " Batonix settings, written by `batonix configure`: only what differs from the\n" +
    " bundled default.yaml, laid over it key by key. null removes a bundled value.";

  return doc;
}

function answerEntries(answers: ConfigAnswers): Array<[SettingPath, unknown]> {
  const roles = Object.entries(answers.roles).flatMap(([role, answer]) => [
    [["roles", role, "agent"], answer?.agent],
    [["roles", role, "effort"], answer?.effort],
  ]) as Array<[SettingPath, unknown]>;

  const gates = Object.entries(answers.gates).map(([gate, on]): [SettingPath, unknown] => [
    ["gates", gate],
    on,
  ]);

  return [
    [["workspace"], answers.workspace],
    [["defaults", "agent"], answers.defaults.agent],
    [["defaults", "effort"], answers.defaults.effort],
    ...roles,
    ...gates,
  ];
}

/** Writes `value` unless default.yaml already has it; `null` when it must remove a bundled value. */
function setOverride(doc: Document, path: SettingPath, value: unknown, bundled: unknown): void {
  if (value === bundled) {
    if (doc.hasIn(path)) doc.deleteIn(path);

    return;
  }

  if (value === undefined) {
    doc.setIn(path, removedValue(doc));

    return;
  }

  // A node, not a plain value: a plain null added to an existing mapping prints as "? key".
  doc.setIn(path, doc.createNode(value));
}

/** `null # not default.yaml's value`, so a reader sees why the line is there. */
function removedValue(doc: Document): Node {
  const node = doc.createNode(null);

  node.comment = " not default.yaml's value";

  return node;
}

/** Removes `path` and its empty children: `roles: { architect: {} }` says nothing. */
function dropEmptyMappings(doc: Document, path: SettingPath): void {
  const mapping = valueAt(doc.toJS() as Settings, path);

  if (!isSettings(mapping)) return;

  for (const [key, child] of Object.entries(mapping)) {
    if (isEmptyMapping(child)) doc.deleteIn([...path, key]);
  }

  if (isEmptyMapping(valueAt(doc.toJS() as Settings, path))) doc.deleteIn(path);
}

function isEmptyMapping(value: unknown): boolean {
  return isSettings(value) && Object.keys(value).length === 0;
}

function valueAt(settings: Settings, path: SettingPath): unknown {
  let value: unknown = settings;

  for (const key of path) {
    if (!isSettings(value)) return undefined;

    value = value[key];
  }

  return value;
}

function isSettings(value: unknown): value is Settings {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
