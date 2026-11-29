export type DevEdgeRule =
  | { kind: "redirect"; from: string; to: string; status?: number; keepQuery?: boolean }
  | { kind: "gone"; from: string }
  | { kind: "response-header"; name: string; value: string; unlessHosts?: string[] }
  | { kind: "rewrite"; from: string; to: string }
  | {
      kind: "query-rewrite";
      path: string;
      param: string;
      mode: "page" | "offset";
      size?: number;
      to: string;
    }
  | { kind: "origin"; path: string; origin: string };

export type DevEdgeAction =
  { redirect: string; status: number } | { rewrite: string } | { gone: true } | null;

export function edgeHeaders(rules: readonly DevEdgeRule[], host: string): Record<string, string>;

export function edgeAction(
  rules: readonly DevEdgeRule[],
  pathname: string,
  query: URLSearchParams
): DevEdgeAction;

export function originRoute(
  rules: readonly DevEdgeRule[],
  pathname: string
): Extract<DevEdgeRule, { kind: "origin" }> | null;
