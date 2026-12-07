/** Assemble les explications déjà présentes dans une déclinaison. */
export function draftJustification(document: unknown): string {
  if (!document || typeof document !== "object" || Array.isArray(document)) return "";
  const doc = document as Record<string, unknown>;
  if (doc.kind !== "variant") return "";
  const explanation = typeof doc.justification === "string" ? doc.justification.trim() : "";
  const seen = new Set(explanation ? [explanation] : []);
  const lines: string[] = [];
  if (Array.isArray(doc.overrides)) {
    for (const item of doc.overrides) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const override = item as Record<string, unknown>;
      const justification = typeof override.justification === "string" ? override.justification.trim() : "";
      if (!justification || seen.has(justification) || typeof override.node !== "string" || !override.node.trim()) continue;
      seen.add(justification);
      const replace = override.replace;
      const label = replace && typeof replace === "object" && !Array.isArray(replace) && typeof (replace as Record<string, unknown>).label === "string"
        ? ((replace as Record<string, unknown>).label as string).trim() : "";
      lines.push(`- ${override.node}${label ? ` · ${label}` : ""} — ${justification}`);
    }
  }
  return [explanation, lines.join("\n")].filter(Boolean).join("\n\n");
}
