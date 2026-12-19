import type { PromptTemplate } from "./engine";
import { prdPrompt } from "./templates/prd";
import { stackPrompt } from "./templates/stack";
import { tasksPrompt } from "./templates/tasks";

export const promptRegistry = {
  prd: prdPrompt,
  stack: stackPrompt,
  tasks: tasksPrompt,
};

export function promptHash<T, V>(template: PromptTemplate<T, V>): string {
  const source = `${template.id}@${template.version}\n${template.system}\n${template.user.toString()}`;
  return new Bun.CryptoHasher("sha256").update(source).digest("hex");
}
