import { postJson } from "./fetch-json";

export const MAX_TASK_LENGTH = 5_000;
export const MAX_CONTEXT_LENGTH = 40_000;

export function submitNewTask(task: string) {
  // The server attaches the latest saved context. Sending the composer's
  // snapshot could reject a valid task or overwrite newer context.
  return postJson<{ jobId: number; ideaId: number }>("/api/tasks", "jobId", { task: task.trim() });
}
