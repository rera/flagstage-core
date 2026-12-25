import {
  PUBLISH_PLAN,
  type PublishKind,
  type PublishStepName,
  type StepTiming
} from "@flagstage/publish";
import { t, type MessageKey } from "@flagstage/ui/messages";

const KNOWN = new Set<string>(Object.values(PUBLISH_PLAN).flat());

export function isPublishStep(name: string): name is PublishStepName {
  return KNOWN.has(name);
}

export function publishStepLabel(name: string): string {
  return isPublishStep(name) ? t(`publish.step.${name}` as MessageKey) : name;
}

export type StepState = {
  id: PublishStepName;
  label: string;
  state: "done" | "active" | "failed" | "wait";
};

/**
 * The phases a publish runs, with where it is. A phase before the active one is
 * done, whether it ran or the kind had nothing to do for it. Once a run ends
 * no phase is active, so a failed run shows the phase it stopped in.
 */
export function publishSteps(input: {
  kind: string;
  status?: string;
  step: string | null;
  timings: unknown;
}): StepState[] {
  const plan = PUBLISH_PLAN[input.kind as PublishKind] ?? [];
  const finished = new Set(
    (Array.isArray(input.timings) ? (input.timings as StepTiming[]) : []).map((item) => item.step)
  );
  const active = input.step ? plan.indexOf(input.step as PublishStepName) : -1;
  return plan.map((id, index) => ({
    id,
    label: publishStepLabel(id),
    state:
      index === active
        ? input.status === "failed" || input.status === "blocked"
          ? "failed"
          : "active"
        : index < active || (active === -1 && finished.has(id))
          ? "done"
          : "wait"
  }));
}
