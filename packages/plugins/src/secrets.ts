/**
 * Looks up one site's secret for a plugin. The host backs it with encrypted
 * storage. A secret is entered in the admin page, kept per site, and read only
 * on the server: build hooks and client modules never receive one.
 */
export type SecretResolver = (
  siteId: string,
  pluginId: string,
  name: string
) => Promise<string | undefined> | string | undefined;

/** A resolver over a fixed set of values. For tests and local tools. */
export function staticSecrets(
  values: Record<string, Record<string, string>>
): SecretResolver {
  return (_siteId, pluginId, name) => values[pluginId]?.[name];
}
