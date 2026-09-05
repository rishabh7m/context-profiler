import { basename } from "node:path";

export function toolKey(name: string, input: Record<string, unknown>): string {
  if (typeof input.command === "string") return input.command.replace(/\s+/g, " ").trim().slice(0, 40);
  if (typeof input.file_path === "string") return basename(input.file_path);
  if (typeof input.description === "string") return String(input.description).slice(0, 40);
  if (typeof input.subagent_type === "string") return String(input.subagent_type);
  return name;
}
