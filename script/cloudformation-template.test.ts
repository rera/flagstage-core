import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isMap, isScalar, isSeq, parseDocument, type Scalar } from "yaml";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

type Node = unknown;
type Template = {
  Parameters: Record<
    string,
    { Default?: string | number; AllowedPattern?: string; AllowedValues?: string[] }
  >;
  Conditions: Record<string, Node>;
  Resources: Record<
    string,
    {
      Type: string;
      Condition?: string;
      DependsOn?: string | string[];
      DeletionPolicy?: string;
      UpdateReplacePolicy?: string;
      Properties?: Node;
    }
  >;
  Outputs: Record<string, { Condition?: string; Value: Node }>;
};

/** Reads the template with its short-form tags (`!Ref`, `!If`, ...) as their long-form objects. */
function convert(node: unknown): Node {
  let value: Node;
  if (isScalar(node)) value = node.value;
  else if (isSeq(node)) value = node.items.map(convert);
  else if (isMap(node)) {
    value = Object.fromEntries(
      node.items.map((pair) => [String((pair.key as Scalar).value), convert(pair.value)])
    );
  } else return null;
  const tag = (node as { tag?: string }).tag;
  if (!tag?.startsWith("!")) return value;
  if (tag === "!Ref") return { Ref: value };
  if (tag === "!GetAtt" && typeof value === "string") return { "Fn::GetAtt": value.split(".") };
  return { [`Fn::${tag.slice(1)}`]: value };
}

const template = convert(
  parseDocument(readFileSync(join(root, "infra/cloudformation/template.yaml"), "utf8"), {
    logLevel: "silent"
  }).contents
) as Template;

function condition(name: string, params: Record<string, string>): boolean {
  const walk = (node: Node): boolean | string => {
    if (typeof node === "string") return node;
    if (typeof node !== "object" || node === null) return String(node);
    const entry = node as Record<string, Node>;
    if ("Ref" in entry) return params[entry.Ref as string] ?? "";
    if ("Fn::Equals" in entry) {
      const [left, right] = entry["Fn::Equals"] as Node[];
      return walk(left) === walk(right);
    }
    if ("Fn::Not" in entry) return !walk((entry["Fn::Not"] as Node[])[0]);
    throw new Error(`Unsupported condition ${JSON.stringify(node)}`);
  };
  return walk(template.Conditions[name]) === true;
}

function parameterValues(overrides: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, spec] of Object.entries(template.Parameters)) {
    values[name] = String(overrides[name] ?? spec.Default ?? "");
  }
  return values;
}

/**
 * Picks the branch of every `Fn::If` and swaps each parameter reference for its
 * value. A reference to a resource stays as `{ Ref: name }` so the caller can see
 * which resources are still needed.
 */
function resolve(node: Node, params: Record<string, string>): Node {
  if (Array.isArray(node)) {
    return node
      .map((item) => resolve(item, params))
      .filter((item) => !(isObject(item) && item.Ref === "AWS::NoValue"));
  }
  if (!isObject(node)) return node;
  if ("Fn::If" in node) {
    const [name, yes, no] = node["Fn::If"] as [string, Node, Node];
    return resolve(condition(name, params) ? yes : no, params);
  }
  if ("Ref" in node && typeof node.Ref === "string" && node.Ref in template.Parameters) {
    return params[node.Ref];
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, resolve(value, params)])
  );
}

function isObject(value: Node): value is Record<string, Node> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function referencedResources(node: Node, found = new Set<string>()): Set<string> {
  if (typeof node === "string") return found;
  if (Array.isArray(node)) {
    node.forEach((item) => referencedResources(item, found));
    return found;
  }
  if (!isObject(node)) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "Ref" && typeof value === "string") found.add(value);
    else if (key === "Fn::GetAtt") {
      found.add((Array.isArray(value) ? String(value[0]) : String(value)).split(".")[0]);
    } else if (key === "Fn::Sub") {
      const [text, variables] = Array.isArray(value) ? value : [value, {}];
      for (const match of String(text).matchAll(/\$\{([A-Za-z0-9:]+)(?:\.[A-Za-z0-9.]+)?\}/g)) {
        if (!(match[1] in (variables as object))) found.add(match[1]);
      }
      referencedResources(variables, found);
    } else referencedResources(value, found);
  }
  return found;
}

function evaluate(overrides: Record<string, string> = {}) {
  const params = parameterValues(overrides);
  const resources: Record<string, Node> = {};
  for (const [name, resource] of Object.entries(template.Resources)) {
    if (resource.Condition && !condition(resource.Condition, params)) continue;
    resources[name] = resolve(resource.Properties ?? {}, params);
  }
  const outputs: Record<string, Node> = {};
  for (const [name, output] of Object.entries(template.Outputs)) {
    if (output.Condition && !condition(output.Condition, params)) continue;
    outputs[name] = resolve(output.Value, params);
  }
  const missing: string[] = [];
  const check = (owner: string, node: Node) => {
    for (const name of referencedResources(node)) {
      if (name in template.Parameters || name.startsWith("AWS::")) continue;
      if (!(name in resources)) missing.push(`${owner} -> ${name}`);
    }
  };
  for (const [name, properties] of Object.entries(resources)) {
    check(name, properties);
    const dependsOn = template.Resources[name].DependsOn ?? [];
    for (const target of [dependsOn].flat()) {
      if (!(target in resources)) missing.push(`${name} DependsOn ${target}`);
    }
  }
  for (const [name, value] of Object.entries(outputs)) check(`output ${name}`, value);
  return { params, resources, outputs, missing };
}

/** Each cycle in the resource graph CloudFormation builds from Ref, GetAtt, Sub, and DependsOn. */
function dependencyCycles(resources: Record<string, Node>): string[] {
  const edges = (name: string) =>
    [
      ...referencedResources(resources[name]),
      ...[template.Resources[name].DependsOn ?? []].flat()
    ].filter((target) => target in resources);
  const cycles: string[] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (name: string, path: string[]) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "open") {
      cycles.push([...path.slice(path.indexOf(name)), name].join(" -> "));
      return;
    }
    state.set(name, "open");
    for (const target of edges(name)) visit(target, [...path, name]);
    state.set(name, "done");
  };
  for (const name of Object.keys(resources)) visit(name, []);
  return cycles;
}

const ZONE = "Z0123456789ABCDEFGHIJ";
const CERT = "arn:aws:acm:eu-west-1:123456789012:certificate/11111111-2222-3333-4444-555555555555";
const ZONE_RECORDS = ["AppAlias", "SitesAlias", "DkimRecord1", "DkimRecord2", "DkimRecord3"];

function zoneOf(resource: Node): Node {
  return (resource as { HostedZoneId: Node }).HostedZoneId;
}

function certificateUses(resources: Record<string, Node>): Node[] {
  const distribution = resources.SitesDistribution as {
    DistributionConfig: { ViewerCertificate: { AcmCertificateArn: Node } };
  };
  const listener = resources.HttpsListener as { Certificates: Array<{ CertificateArn: Node }> };
  return [
    distribution.DistributionConfig.ViewerCertificate.AcmCertificateArn,
    listener.Certificates[0].CertificateArn
  ];
}

const own = { Ref: "HostedZone" };
const ownCertificate = { Ref: "Certificate" };

describe("CloudFormation template parameters", () => {
  it("keeps a zone and a certificate as the default", () => {
    expect(template.Parameters.HostedZoneId.Default).toBe("");
    expect(template.Parameters.CertificateArn.Default).toBe("");
  });

  it("has no default image, so a deploy without one fails at parameter validation", () => {
    for (const name of ["ImageUri", "LambdaImageUri"]) {
      expect(template.Parameters[name]).not.toHaveProperty("Default");
      const pattern = new RegExp(template.Parameters[name].AllowedPattern ?? "");
      expect(pattern.test("")).toBe(false);
      expect(pattern.test(" ")).toBe(false);
      expect(pattern.test("123456789012.dkr.ecr.eu-west-1.amazonaws.com/acme:abc1234")).toBe(true);
    }
  });

  it("accepts only a hosted zone id or nothing", () => {
    const pattern = new RegExp(template.Parameters.HostedZoneId.AllowedPattern ?? "");
    expect(pattern.test("")).toBe(true);
    expect(pattern.test(ZONE)).toBe(true);
    expect(pattern.test("sites.example.com")).toBe(false);
    expect(pattern.test("/hostedzone/" + ZONE)).toBe(false);
  });

  it("accepts only an ACM certificate ARN or nothing", () => {
    const pattern = new RegExp(template.Parameters.CertificateArn.AllowedPattern ?? "");
    expect(pattern.test("")).toBe(true);
    expect(pattern.test(CERT)).toBe(true);
    expect(pattern.test(CERT.replace(":acm:", ":iam:"))).toBe(false);
    expect(pattern.test("11111111-2222-3333-4444-555555555555")).toBe(false);
  });
});

describe("CloudFormation template conditions", () => {
  it("creates the zone and the certificate by default", () => {
    const { resources, outputs, missing } = evaluate();
    expect(missing).toEqual([]);
    expect(resources).toHaveProperty("HostedZone");
    expect(resources).toHaveProperty("Certificate");
    for (const name of ZONE_RECORDS) expect(zoneOf(resources[name])).toEqual(own);
    expect(certificateUses(resources)).toEqual([ownCertificate, ownCertificate]);
    expect(outputs).toHaveProperty("NameServers");
    expect(outputs.HostedZoneId).toEqual(own);
  });

  it("writes into an existing zone and creates no zone when HostedZoneId is set", () => {
    const { resources, outputs, missing } = evaluate({ HostedZoneId: ZONE });
    expect(missing).toEqual([]);
    expect(resources).not.toHaveProperty("HostedZone");
    expect(resources).toHaveProperty("Certificate");
    for (const name of ZONE_RECORDS) expect(zoneOf(resources[name])).toBe(ZONE);
    const validation = (
      resources.Certificate as { DomainValidationOptions: Array<{ HostedZoneId: Node }> }
    ).DomainValidationOptions;
    expect(validation.map((option) => option.HostedZoneId)).toEqual([ZONE]);
    expect(certificateUses(resources)).toEqual([ownCertificate, ownCertificate]);
    expect(outputs).not.toHaveProperty("NameServers");
    expect(outputs.HostedZoneId).toBe(ZONE);
  });

  it("uses an existing certificate and creates none when CertificateArn is set", () => {
    const { resources, outputs, missing } = evaluate({ CertificateArn: CERT });
    expect(missing).toEqual([]);
    expect(resources).toHaveProperty("HostedZone");
    expect(resources).not.toHaveProperty("Certificate");
    expect(certificateUses(resources)).toEqual([CERT, CERT]);
    for (const name of ZONE_RECORDS) expect(zoneOf(resources[name])).toEqual(own);
    expect(outputs).toHaveProperty("NameServers");
  });

  it("skips both when both are set", () => {
    const { resources, outputs, missing } = evaluate({ HostedZoneId: ZONE, CertificateArn: CERT });
    expect(missing).toEqual([]);
    expect(resources).not.toHaveProperty("HostedZone");
    expect(resources).not.toHaveProperty("Certificate");
    expect(certificateUses(resources)).toEqual([CERT, CERT]);
    for (const name of ZONE_RECORDS) expect(zoneOf(resources[name])).toBe(ZONE);
    expect(outputs).not.toHaveProperty("NameServers");
  });

  it("has no circular dependency, which CloudFormation rejects before creating anything", () => {
    for (const overrides of [
      {},
      { HostedZoneId: ZONE },
      { CertificateArn: CERT },
      { HostedZoneId: ZONE, CertificateArn: CERT }
    ]) {
      expect(dependencyCycles(evaluate(overrides).resources)).toEqual([]);
    }
  });
});

describe("CloudFormation template certificate validation", () => {
  const domain = "sites.example.com";
  const nameOf = (node: Node): string =>
    typeof node === "string"
      ? node
      : String((node as { "Fn::Sub": string })["Fn::Sub"]).replaceAll("${Domain}", domain);

  it("lists only the base domain, since ACM validates a name and its wildcard with one record", () => {
    for (const overrides of [{ Domain: domain }, { Domain: domain, HostedZoneId: ZONE }]) {
      const certificate = evaluate(overrides).resources.Certificate as {
        SubjectAlternativeNames: Node[];
        DomainValidationOptions: Array<{ DomainName: Node }>;
      };
      expect(certificate.SubjectAlternativeNames.map(nameOf)).toContain(`*.${domain}`);
      const validationNames = certificate.DomainValidationOptions.map((option) =>
        nameOf(option.DomainName).replace(/^\*\./, "")
      );
      expect(new Set(validationNames).size).toBe(validationNames.length);
    }
  });
});

describe("CloudFormation template ECS services", () => {
  const services = Object.entries(template.Resources).filter(
    ([, resource]) => resource.Type === "AWS::ECS::Service"
  );

  it("has a service to check", () => {
    expect(services.length).toBeGreaterThan(0);
  });

  it("fails a deployment whose tasks keep crashing, and rolls it back, instead of waiting hours", () => {
    for (const [name, resource] of services) {
      const properties = resource.Properties as {
        DeploymentConfiguration?: {
          DeploymentCircuitBreaker?: { Enable?: boolean; Rollback?: boolean };
        };
      };
      expect(
        properties.DeploymentConfiguration?.DeploymentCircuitBreaker,
        `${name} DeploymentCircuitBreaker`
      ).toEqual({ Enable: true, Rollback: true });
    }
  });
});

describe("CloudFormation template import task sizing", () => {
  type Statement = { Sid?: string; Action?: string | string[]; Effect?: string; Resource?: Node };
  const statements = (role: string): Statement[] =>
    (
      template.Resources[role]?.Properties as {
        Policies: Array<{ PolicyDocument: { Statement: Statement[] } }>;
      }
    ).Policies.flatMap((policy) => policy.PolicyDocument.Statement);
  const actions = (role: string) =>
    statements(role).flatMap((statement) =>
      Array.isArray(statement.Action) ? statement.Action : [String(statement.Action)]
    );

  it("lets RunTask override the task size, because no container reserves CPU or memory", () => {
    const properties = template.Resources.ImportTaskDefinition?.Properties as {
      Cpu: string;
      Memory: string;
      ContainerDefinitions: Array<Record<string, unknown>>;
    };
    expect(properties.Cpu).toBe("2048");
    expect(properties.Memory).toBe("4096");
    for (const container of properties.ContainerDefinitions) {
      expect(container, "container-level reservations").not.toHaveProperty("Cpu");
      expect(container, "container-level reservations").not.toHaveProperty("Memory");
      expect(container, "container-level reservations").not.toHaveProperty("MemoryReservation");
    }
    expect(actions("TaskRole")).toContain("ecs:RunTask");
  });

  it("lets the web task read the state of import tasks in its own cluster only", () => {
    const lookup = statements("TaskRole").find(
      (statement) => statement.Sid === "DescribeImportTasks"
    );
    expect(lookup?.Action).toBe("ecs:DescribeTasks");
    expect(JSON.stringify(lookup?.Resource)).toContain("task/${Name}/*");
  });
});

describe("CloudFormation template ECS service startup", () => {
  it("gives a first boot time to migrate before load balancer health checks can stop the task", () => {
    const services = Object.entries(template.Resources).filter(
      ([, resource]) => resource.Type === "AWS::ECS::Service"
    );
    expect(services.length).toBeGreaterThan(0);
    for (const [name, resource] of services) {
      const properties = resource.Properties as { HealthCheckGracePeriodSeconds?: number };
      expect(
        properties.HealthCheckGracePeriodSeconds,
        `${name} HealthCheckGracePeriodSeconds`
      ).toBe(120);
    }
  });
});

describe("CloudFormation template database TLS", () => {
  const dockerfile = readFileSync(join(root, "docker/Dockerfile"), "utf8");
  const bundlePath = "docker/certs/rds-global-bundle.pem";

  function databaseUrlText(): string {
    const secret = template.Resources.DatabaseUrl.Properties as {
      SecretString: { "Fn::Sub": [string, Record<string, Node>] };
    };
    return secret.SecretString["Fn::Sub"][0];
  }

  function databaseUrl(): URL {
    return new URL(
      databaseUrlText()
        .replace(/\{\{resolve:[^}]*\}\}/, "pw")
        .replace("${Host}", "db.example.com")
    );
  }

  it("verifies the server certificate against the CA bundle the image carries", () => {
    const url = databaseUrl();
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    const rootCert = url.searchParams.get("sslrootcert");
    expect(rootCert).toBe("/app/certs/rds-global-bundle.pem");
    expect(dockerfile).toContain(`COPY ${bundlePath} ${rootCert}\n`);
  });

  it("builds the database URL in one place that every client reads", () => {
    const resources = JSON.stringify(template.Resources);
    expect(resources.match(/postgres:\/\//g)).toHaveLength(1);
  });

  it("ships a CA bundle of certificates that parse and are in date", () => {
    const pem = readFileSync(join(root, bundlePath), "utf8");
    const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
    expect(blocks.length).toBeGreaterThan(10);
    const certificates = blocks.map((block) => new X509Certificate(block));
    const now = Date.now();
    const current = certificates.filter(
      (certificate) =>
        Date.parse(certificate.validFrom) <= now && now <= Date.parse(certificate.validTo)
    );
    expect(current.length).toBeGreaterThan(0);
  });
});

describe("CloudFormation template data retention", () => {
  it("snapshots Postgres on delete and replace, and protects it unless opted out", () => {
    const database = template.Resources.Database;
    expect(database.Type).toBe("AWS::RDS::DBInstance");
    expect(database.DeletionPolicy).toBe("Snapshot");
    expect(database.UpdateReplacePolicy).toBe("Snapshot");
    expect(template.Parameters.DbDeletionProtection.Default).toBe("true");
    expect(template.Parameters.DbDeletionProtection.AllowedValues).toEqual(["true", "false"]);
    expect(template.Conditions.ProtectDatabase).toEqual({
      "Fn::Equals": [{ Ref: "DbDeletionProtection" }, "true"]
    });
    const properties = database.Properties as { DeletionProtection: Node };
    expect(properties.DeletionProtection).toEqual({ "Fn::If": ["ProtectDatabase", true, false] });
    const protectedDatabase = evaluate().resources.Database as { DeletionProtection: boolean };
    expect(protectedDatabase.DeletionProtection).toBe(true);
    const unprotected = evaluate({ DbDeletionProtection: "false" }).resources.Database as {
      DeletionProtection: boolean;
    };
    expect(unprotected.DeletionProtection).toBe(false);
  });

  it("retains the sites bucket, because S3 has no snapshot deletion policy", () => {
    const buckets = Object.entries(template.Resources).filter(
      ([, resource]) => resource.Type === "AWS::S3::Bucket"
    );
    expect(buckets.map(([name]) => name)).toEqual(["SitesBucket"]);
    const [, bucket] = buckets[0];
    expect(bucket.DeletionPolicy).toBe("Retain");
    expect(bucket.UpdateReplacePolicy).toBe("Retain");
  });
});

/**
 * Strings under the variable map of a list-form `Fn::Sub` that still hold `${...}`.
 * CloudFormation substitutes only the first string of the list, so a placeholder
 * in a variable value reaches the resource as literal text.
 */
function unsubstitutedPlaceholders(node: Node, path: string, found: string[] = []): string[] {
  if (typeof node === "string") {
    if (node.includes("${")) found.push(`${path}: ${node}`);
    return found;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) => unsubstitutedPlaceholders(item, `${path}[${index}]`, found));
    return found;
  }
  if (!isObject(node)) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "Fn::Sub") found.push(...listFormSubProblems(value, `${path}.${key}`));
    else unsubstitutedPlaceholders(value, `${path}.${key}`, found);
  }
  return found;
}

function listFormSubProblems(sub: Node, path: string): string[] {
  if (!Array.isArray(sub)) return [];
  const found: string[] = [];
  const variables = isObject(sub[1]) ? sub[1] : {};
  for (const [name, value] of Object.entries(variables)) {
    unsubstitutedPlaceholders(value, `${path}[1].${name}`, found);
  }
  return found;
}

describe("CloudFormation template Fn::Sub", () => {
  it("flags a placeholder inside a list-form variable value", () => {
    const broken = {
      "Fn::Sub": [
        "postgres://app:${Password}@${Host}/app",
        {
          Password: "{{resolve:secretsmanager:${DatabasePassword}:SecretString}}",
          Host: { "Fn::GetAtt": ["Database", "Endpoint.Address"] }
        }
      ]
    };
    expect(unsubstitutedPlaceholders(broken, "SecretString")).toEqual([
      "SecretString.Fn::Sub[1].Password: {{resolve:secretsmanager:${DatabasePassword}:SecretString}}"
    ]);
    const fixed = {
      "Fn::Sub": [
        "postgres://app:{{resolve:secretsmanager:${DatabasePassword}:SecretString}}@${Host}/app",
        { Host: { "Fn::GetAtt": ["Database", "Endpoint.Address"] } }
      ]
    };
    expect(unsubstitutedPlaceholders(fixed, "SecretString")).toEqual([]);
  });

  it("has no unsubstituted ${...} in the variable values of a list-form Fn::Sub", () => {
    const problems: string[] = [];
    for (const [name, resource] of Object.entries(template.Resources)) {
      unsubstitutedPlaceholders(resource.Properties, `${name}.Properties`, problems);
    }
    for (const [name, output] of Object.entries(template.Outputs)) {
      unsubstitutedPlaceholders(output.Value, `${name}.Value`, problems);
    }
    expect(problems).toEqual([]);
  });

  it("resolves the database password through a dynamic reference to the secret", () => {
    const secret = template.Resources.DatabaseUrl.Properties as {
      SecretString: { "Fn::Sub": [string, Record<string, Node>] };
    };
    const [text, variables] = secret.SecretString["Fn::Sub"];
    expect(text).toContain("{{resolve:secretsmanager:${DatabasePassword}:SecretString}}");
    expect(Object.keys(variables)).toEqual(["Host"]);
  });
});
