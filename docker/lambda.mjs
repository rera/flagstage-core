import { handler as chat } from "../apps/worker/src/lambda";
import { publishHandler } from "../apps/web/src/publish-handler";

// Existing one-time schedules may still target the chat function.
export function handler(event) {
  if (process.env.MAINTENANCE_TASK && !event.scheduleId) return publishHandler(event);
  return chat(event);
}
