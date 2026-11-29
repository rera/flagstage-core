import { describe, expect, it } from "vitest";

import { declaresPluginSecret, submittedPluginSecret } from "./plugin-secret-input";

describe("submittedPluginSecret", () => {
  it("preserves leading and trailing whitespace in a credential", () => {
    const form = new FormData();
    form.set("value", "  exact secret\n");

    expect(submittedPluginSecret(form)).toBe("  exact secret\n");
  });

  it("accepts only secret names the plugin explicitly declared", () => {
    const secrets = { api_key: { description: "API key" } };

    expect(declaresPluginSecret(secrets, "api_key")).toBe(true);
    expect(declaresPluginSecret(secrets, "toString")).toBe(false);
    expect(declaresPluginSecret(secrets, "__proto__")).toBe(false);
  });
});
