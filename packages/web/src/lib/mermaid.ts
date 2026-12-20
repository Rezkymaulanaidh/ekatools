export interface MermaidTask {
  id: string;
  title: string;
  dependsOn: readonly string[];
}

export function taskIdToMermaidId(id: string): string {
  const sanitized = id.replace(/[^A-Za-z0-9]/g, "_");
  if (sanitized.length === 0) return "T_";
  return /^\d/.test(sanitized) ? `T_${sanitized}` : sanitized;
}

export function escapeMermaidLabel(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "#quot;")
    .slice(0, 120);
}

export function tasksToMermaid(tasks: readonly MermaidTask[]): string {
  if (tasks.length === 0) {
    return 'flowchart TD\n  EMPTY["No tasks"]';
  }
  const sorted = [...tasks].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lines = ["flowchart TD"];
  for (const task of sorted) {
    const label = escapeMermaidLabel(`${task.id}: ${task.title}`);
    lines.push(`  ${taskIdToMermaidId(task.id)}["${label}"]`);
  }
  for (const task of sorted) {
    const dependencies = [...task.dependsOn].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const dependency of dependencies) {
      lines.push(`  ${taskIdToMermaidId(task.id)} --> ${taskIdToMermaidId(dependency)}`);
    }
  }
  return lines.join("\n");
}
