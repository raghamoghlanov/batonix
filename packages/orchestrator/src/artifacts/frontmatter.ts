const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

/** Splits a markdown file into its YAML frontmatter and the body after it. */
export function splitFrontmatter(raw: string): { frontmatter: string; body: string } | undefined {
  const match = raw.match(FRONTMATTER);

  if (!match) return undefined;

  return { frontmatter: match[1] ?? "", body: (match[2] ?? "").trim() };
}
