export function submittedPluginSecret(formData: FormData): string {
  return String(formData.get("value") ?? "");
}

export function declaresPluginSecret(secrets: object, name: string): boolean {
  return Object.prototype.hasOwnProperty.call(secrets, name);
}
