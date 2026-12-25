import { randomInt, X509Certificate } from "node:crypto";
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
  const web = resources.WebDistribution as typeof distribution;
  return [
    distribution.DistributionConfig.ViewerCertificate.AcmCertificateArn,
    web.DistributionConfig.ViewerCertificate.AcmCertificateArn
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

describe("Web Function delivery", () => {
  const r = template.Resources;
  it("keeps only one-off workers on ECS and uses a versioned private web origin", () => {
    const types = Object.values(r).map((resource) => resource.Type);
    expect(types.join()).not.toMatch(/ElasticLoadBalancing|AWS::ECS::Service/);
    expect(types.filter((type) => type === "AWS::ECS::TaskDefinition")).toHaveLength(2);
    expect(r.WebFunction.Type).toBe("AWS::Lambda::WebFunction");
    expect(r.WebRevision).toMatchObject({
      Type: "AWS::Lambda::WebFunctionRevision",
      DependsOn: ["WorkerSecrets", "ViewerResponseFunction"],
      Properties: {
        BuildConfig: {
          RuntimeConfig: { Runtime: "nodejs24.x" },
          CodeConfig: { S3Object: { VersionId: { Ref: "WebVersion" } } }
        },
        ServiceConfig: {
          EgressNetworkConnectorArn: { "Fn::GetAtt": ["WebConnector", "LatestVersionArn"] },
          EnvironmentVariables: { IMPORT_TASK_DEFINITION: { Ref: "ImportTaskDefinition" } }
        }
      }
    });
    expect(r.WebEndpoint.Properties).toMatchObject({
      AuthType: "IamAuth",
      EndpointType: "HomeRegion",
      RevisionWeights: [
        { RevisionId: { "Fn::GetAtt": ["WebRevision", "RevisionId"] }, Weight: 100 }
      ]
    });
    expect(r.AppAlias.DependsOn).toBe("WebReady");
    expect(r.WebReady.DependsOn).toBe("WebPolicy");
  });

  it("signs requests without replacing authorization or caching sessions", () => {
    expect(r.WebOriginAccess.Properties).toMatchObject({
      OriginAccessControlConfig: {
        SigningBehavior: "always-amz-auth",
        OriginAccessControlOriginType: "lambda"
      }
    });
    expect(r.WebDistribution.Properties).toMatchObject({
      DistributionConfig: {
        DefaultCacheBehavior: {
          AllowedMethods: ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
          CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
          OriginRequestPolicyId: "b689b0a8-53d0-40ab-baf2-68738e2966ac"
        }
      }
    });
    expect(JSON.stringify(r.WebPolicy)).toContain("distribution/${WebDistribution}");
    expect(JSON.stringify(r.WebPolicy)).toContain("lambda:InvokeWebFunctionEndpoint");
  });
});

describe("CloudFormation template task roles and import sizing", () => {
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

  it("runs publishing and maintenance independently of web traffic", () => {
    const r = template.Resources;
    expect(r.WebRevision.Properties).toMatchObject({
      ServiceConfig: {
        EnvironmentVariables: {
          PUBLISH_TASK_DEFINITION: { Ref: "PublishTaskDefinition" },
          FS_STORAGE_DIR: "/tmp/flagstage"
        }
      }
    });
    expect(r.ChatFunction.Properties).toMatchObject({
      Environment: { Variables: { FS_STORAGE_DIR: "/tmp/flagstage" } }
    });
    expect(r.Maintenance.Properties).toMatchObject({
      ScheduleExpression: "rate(10 minutes)",
      Target: { EcsParameters: { TaskDefinitionArn: { Ref: "PublishTaskDefinition" } } }
    });
    expect(r.PublishTaskDefinition.Properties).toMatchObject({
      ContainerDefinitions: [{ Command: ["publish"], Image: { Ref: "ImageUri" } }],
      TaskRoleArn: { "Fn::GetAtt": ["PublishTaskRole", "Arn"] }
    });
    for (const role of ["WebRole", "MaintenanceRole"]) {
      expect(actions(role)).toEqual(expect.arrayContaining(["ecs:RunTask", "iam:PassRole"]));
      expect(JSON.stringify(r[role])).toContain("PublishTaskRole");
    }
    expect(actions("PublishTaskRole")).toEqual(
      expect.arrayContaining([
        "s3:GetObject",
        "s3:PutObject",
        "cloudfront-keyvaluestore:UpdateKeys",
        "cloudfront:CreateInvalidation",
        "bedrock:InvokeModel"
      ])
    );
  });

  it("keeps current and replacement worker revisions authorized through traffic switching", () => {
    const r = template.Resources;
    expect(r.WebRevision.Properties).toMatchObject({
      ServiceConfig: {
        EnvironmentVariables: {
          IMPORT_TASK_DEFINITION: { Ref: "ImportTaskDefinition" },
          PUBLISH_TASK_DEFINITION: { Ref: "PublishTaskDefinition" }
        }
      }
    });

    // Each release pins its own revision. Shared roles must cover both releases
    // even when the maintenance schedule and web endpoint switch at different times.
    const family = (task: string) => {
      const { Family } = r[task].Properties as { Family: { "Fn::Sub": string } };
      return {
        "Fn::Sub":
          "arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task-definition/" +
          Family["Fn::Sub"] +
          ":*"
      };
    };
    const publish = family("PublishTaskDefinition");
    for (const [role, resources] of Object.entries({
      WebRole: [family("ImportTaskDefinition"), publish],
      MaintenanceRole: [publish]
    })) {
      expect(statements(role).filter((s) => s.Action === "ecs:RunTask")).toMatchObject([
        {
          Effect: "Allow",
          Resource: resources,
          Condition: { ArnEquals: { "ecs:cluster": { "Fn::GetAtt": ["Cluster", "Arn"] } } }
        }
      ]);
    }
  });

  it("allows the web function to pass the import roles", () => {
    const resources = template.Resources;
    expect(resources).not.toHaveProperty("ExecutionRole");
    expect(resources).not.toHaveProperty("TaskRole");
    const execution = { "Fn::GetAtt": ["ParameterExecutionRole", "Arn"] };
    expect(resources.ParameterExecutionRole.Properties).toMatchObject({
      RoleName: { "Fn::Sub": "${Name}-ssm-execution" }
    });
    expect(resources.WebRole.Properties).toMatchObject({
      RoleName: { "Fn::Sub": "${Name}-web" }
    });
    const pass = statements("WebRole").find((s) => s.Sid === "PassImportRoles");
    expect(pass?.Action).toBe("iam:PassRole");
    expect(pass?.Resource).toContainEqual(execution);
    expect(resources.ImportTaskDefinition.Properties).toMatchObject({
      ExecutionRoleArn: execution
    });
  });

  it("reserves parameter creation for the provider and limits web invocation to chat", () => {
    const roles = Object.entries(template.Resources)
      .filter(([, resource]) => resource.Type === "AWS::IAM::Role")
      .map(([name]) => name);
    expect(roles.filter((role) => actions(role).includes("ssm:PutParameter"))).toEqual([
      "ParameterRole"
    ]);
    expect(actions("ParameterRole")).toEqual(
      expect.arrayContaining([
        "cloudformation:DescribeStacks",
        "lambda:GetFunctionConfiguration",
        "ssm:GetParameter",
        "kms:Encrypt",
        "kms:Decrypt"
      ])
    );
    const invoke = statements("WebRole").filter((s) =>
      [s.Action].flat().includes("lambda:InvokeFunction")
    );
    expect(invoke).toHaveLength(1);
    expect(invoke[0].Resource).toEqual({
      "Fn::Sub":
        "arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:${Name}-chat"
    });
  });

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
    expect(actions("WebRole")).toContain("ecs:RunTask");
  });

  it("lets the web function read the state of import tasks in its own cluster only", () => {
    const lookup = statements("WebRole").find(
      (statement) => statement.Sid === "DescribeImportTasks"
    );
    expect(lookup?.Action).toBe("ecs:DescribeTasks");
    expect(JSON.stringify(lookup?.Resource)).toContain("task/${Name}/*");
  });
});

describe("CloudFormation template database TLS", () => {
  const dockerfile = readFileSync(join(root, "docker/Dockerfile"), "utf8");
  const bundlePath = "docker/certs/rds-global-bundle.pem";

  it("verifies the server certificate against the CA bundle the image carries", () => {
    const url = new URL(provider().connection("pw", "db.example.com"));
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
  it("lets RDS choose an available PostgreSQL 17 minor release on creation", () => {
    expect(template.Resources.Database.Properties).toMatchObject({
      Engine: "postgres",
      EngineVersion: "17"
    });
  });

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
          Password: "{{resolve:ssm-secure:/flagstage/${Name}/database-password}}",
          Host: { "Fn::GetAtt": ["Database", "Endpoint.Address"] }
        }
      ]
    };
    expect(unsubstitutedPlaceholders(broken, "Connection")).toEqual([
      "Connection.Fn::Sub[1].Password: {{resolve:ssm-secure:/flagstage/${Name}/database-password}}"
    ]);
    const fixed = {
      "Fn::Sub": [
        "postgres://app:{{resolve:ssm-secure:/flagstage/${Name}/database-password}}@${Host}/app",
        { Host: { "Fn::GetAtt": ["Database", "Endpoint.Address"] } }
      ]
    };
    expect(unsubstitutedPlaceholders(fixed, "Connection")).toEqual([]);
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

  it("creates credentials before resolving the encrypted RDS password", () => {
    expect(template.Resources.Database.DependsOn).toBe("Credentials");
    expect(template.Resources.Database.Properties).toMatchObject({
      MasterUserPassword: {
        "Fn::Sub": "{{resolve:ssm-secure:/flagstage/${Name}/database-password}}"
      }
    });
  });
});

const prefix = "/flagstage/acme/";
const host = "db.example.com";
function provider(upgrade = false) {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const variables: Record<string, string> = {};
  const reads: boolean[] = [];
  class SSM {
    getParameter({ Name, WithDecryption }: { Name: string; WithDecryption: boolean }) {
      reads.push(WithDecryption);
      if (!values.has(Name)) throw Object.assign(Error("private"), { name: "ParameterNotFound" });
      return { Parameter: { Type: "SecureString", Value: values.get(Name) } };
    }
    putParameter(input: { Name: string; Value: string }) {
      const { Name, Value, ...options } = input;
      expect(options).toEqual({
        Type: "SecureString",
        Tier: "Standard",
        Overwrite: false,
        KeyId: "alias/aws/ssm"
      });
      expect(values.has(Name)).toBe(false);
      writes.push(Name);
      values.set(Name, Value);
    }
  }
  class CloudFormation {
    describeStacks() {
      return { Stacks: [{ StackStatus: upgrade ? "UPDATE_IN_PROGRESS" : "CREATE_IN_PROGRESS" }] };
    }
  }
  class Lambda {
    getFunctionConfiguration() {
      return { Environment: { Variables: variables } };
    }
  }
  const { Code } = template.Resources.ParameterProvider.Properties as { Code: { ZipFile: string } };
  let response: { Status: string; NoEcho: boolean; Data?: Record<string, string> };
  function fetch(_url: string, { body }: { body: string }) {
    response = JSON.parse(body);
    return { ok: true };
  }
  // Exercise the actual inline Lambda with in-memory AWS clients.
  const { handler, connection } = new Function(
    "require",
    "exports",
    "process",
    "fetch",
    Code.ZipFile + "\nreturn {handler:exports.handler, connection};"
  )(
    () => ({ SSM, Lambda, CloudFormation, randomInt }),
    {},
    { env: { STACK_NAME: "acme", STACK_ID: "test-stack" } },
    fetch
  );
  async function run(Host?: string, RequestType = "Create") {
    await handler({
      StackId: "test-stack",
      LogicalResourceId: Host === undefined ? "Credentials" : "WorkerSecrets",
      RequestType,
      ResourceProperties: { Host }
    });
    return response;
  }
  return { values, writes, reads, variables, run, connection };
}

describe("encrypted stack parameters", () => {
  it("generates once, verifies decrypted reads and retains on rollback", async () => {
    const { run, writes, reads, values } = provider();
    expect((await run()).Status).toBe("SUCCESS");
    expect(values.get(prefix + "database-password")).toMatch(/^[a-zA-Z0-9]{32}$/);
    expect(values.get(prefix + "auth-secret")).toHaveLength(48);
    expect(writes).toHaveLength(2);
    const result = await run(host);
    expect(result).toMatchObject({
      Status: "SUCCESS",
      NoEcho: true,
      Data: {
        DatabaseUrl: values.get(prefix + "database-url"),
        AuthSecret: values.get(prefix + "auth-secret")
      }
    });
    await run();
    expect(await run(host)).toEqual(result);
    await run(host, "Delete");
    expect(writes).toHaveLength(3);
    expect(values.size).toBe(3);
    expect(reads.every(Boolean)).toBe(true);
  });
  it("copies existing credentials before RDS changes and rejects conflicting values", async () => {
    const { run, writes, values, variables, connection } = provider(true);
    variables.DATABASE_URL = connection("existing", host);
    variables.BETTER_AUTH_SECRET = "existingToken".repeat(3);
    expect((await run()).Status).toBe("SUCCESS");
    expect(values.get(prefix + "database-password")).toBe("existing");
    expect(values.get(prefix + "auth-secret")).toBe("existingToken".repeat(3));
    expect(values.get(prefix + "database-url")).toBe(variables.DATABASE_URL);
    expect((await run(host)).Status).toBe("SUCCESS");
    values.set(prefix + "auth-secret", "conflict".repeat(5));
    expect((await run()).Status).toBe("FAILED");
    expect(writes).toHaveLength(3);
  });
  it("resumes a partial migration without changing the copied password", async () => {
    const { run, writes, variables, values, connection } = provider(true);
    values.set(prefix + "database-password", "existing");
    variables.DATABASE_URL = connection("existing", host);
    variables.BETTER_AUTH_SECRET = "existingToken".repeat(3);
    expect((await run()).Status).toBe("SUCCESS");
    expect((await run(host)).Status).toBe("SUCCESS");
    expect(writes).toEqual([prefix + "auth-secret", prefix + "database-url"]);
  });
  it("rejects an incomplete upgrade before writing any values", async () => {
    const { run, variables, connection, writes } = provider(true);
    variables.DATABASE_URL = connection("existing", host);
    variables.BETTER_AUTH_SECRET = "short";
    expect((await run()).Status).toBe("FAILED");
    expect(writes).toHaveLength(0);
  });
  it("rejects a changed endpoint without overwriting the saved URL", async () => {
    const { run, writes } = provider();
    await run();
    await run(host);
    expect((await run("other.example.com", "Update")).Status).toBe("FAILED");
    expect(writes).toHaveLength(3);
  });
  it("fails closed without leaking malformed worker configuration", async () => {
    const { run, writes, variables } = provider(true);
    variables.DATABASE_URL = "private";
    variables.BETTER_AUTH_SECRET = "private";
    const result = await run();
    expect(result.Status).toBe("FAILED");
    expect(JSON.stringify(result)).not.toContain("private");
    expect(writes).toHaveLength(0);
  });
  it.each(["database-password", "auth-secret", "database-url"])(
    "rejects absent or empty %s without regeneration",
    async (name) => {
      const { run, values, writes } = provider();
      await run();
      await run(host);
      values.delete(prefix + name);
      expect((await run(host, "Update")).Status).toBe("FAILED");
      values.set(prefix + name, "");
      expect((await run(host, "Update")).Status).toBe("FAILED");
      expect(writes).toHaveLength(3);
    }
  );
  it("gives web and import only the two application parameters and keeps chat off SSM", () => {
    expect(template.Resources.ImportTaskDefinition.DependsOn).toBe("WorkerSecrets");
    const properties = JSON.stringify(template.Resources.ImportTaskDefinition.Properties);
    for (const name of ["database-url", "auth-secret"])
      expect(properties).toContain("parameter/flagstage/${Name}/" + name);
    for (const name of ["WebRole", "ParameterExecutionRole"]) {
      const role = JSON.stringify(template.Resources[name]);
      expect(role).toContain("parameter/flagstage/${Name}/database-url");
      expect(role).toContain("parameter/flagstage/${Name}/auth-secret");
      expect(role).toContain("ssm:GetParameters");
      expect(role).toContain("kms:Decrypt");
      expect(role).not.toMatch(/database-password|PutParameter/);
    }
    expect(JSON.stringify(template.Resources.ChatRole)).not.toContain("ssm:");
    expect(JSON.stringify(template.Resources.ChatFunction)).toContain("WorkerSecrets");
  });
});
