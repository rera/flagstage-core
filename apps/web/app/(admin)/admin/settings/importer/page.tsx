import { redirect } from "next/navigation";

import {
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_IMPORT_HOST_INTERVAL_MS,
  FARGATE_TASK_SIZES,
  MAX_IMPORT_HOST_INTERVAL_MS,
  MAX_IMPORT_RENDER_CONCURRENCY,
  MAX_IMPORT_RENDER_IDLE_MS,
  MIN_IMPORT_RENDER_IDLE_MS
} from "@flagstage/config";
import { can, getImporterSettings } from "@flagstage/core";
import {
  Badge,
  Button,
  Field,
  Panel,
  SettingsSection,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  fieldClass
} from "@flagstage/ui";

import { saveImporterSettingsAction, toggleImporterAction } from "../../../../../src/actions";
import { database, requirePrincipal } from "../../../../../src/guard";
import { installedImporters } from "../../../../../src/installed-importers";
import { SettingsPage } from "../../../../../src/settings-nav";

function decisionModels(current: string) {
  const models = [{ modelId: DEFAULT_DECISION_MODEL_ID, label: "Claude Haiku 4.5" }];
  if (!models.some((model) => model.modelId === current)) {
    models.push({ modelId: current, label: current });
  }
  return models;
}

function cpuLabel(cpu: number) {
  return `${cpu / 1024} vCPU`;
}

function memoryLabel(memory: number) {
  return `${memory / 1024} GB`;
}

const MEMORY_SIZES = [...new Set(FARGATE_TASK_SIZES.flatMap((size) => size.memory))].sort(
  (left, right) => left - right
);

export default async function ImporterSettingsPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const principal = await requirePrincipal();
  if (!can(principal, "org.manage")) redirect("/no-access");
  const query = await searchParams;
  const settings = await getImporterSettings(database());
  const importers = installedImporters().map((item) => ({
    ...item,
    enabled: !settings.disabledImporters.includes(item.id)
  }));
  return (
    <SettingsPage
      current="importer"
      description="How this install imports sites, and the caps that apply."
    >
      {query.error ? (
        <p className="text-sm text-destructive">
          {query.error === "size"
            ? "Set the import task CPU and memory together, and pick a pair Fargate supports. Leave both on the default to keep the deployed size."
            : "Enter whole numbers for the caps, the pause between requests, the render concurrency, and the idle wait."}
        </p>
      ) : null}
      <form action={saveImporterSettingsAction} className="space-y-6">
        <SettingsSection
          title="Limits"
          description="What an import may take, and the model that decides how pages are split."
        >
          <Field
            label="Decision model"
            id="decisionModel"
            hint="Used when the importer has to decide how to split a page. Runs on Bedrock. Default is Claude Haiku 4.5."
          >
            <select
              id="decisionModel"
              name="decisionModel"
              defaultValue={settings.decisionModel.modelId}
              className={fieldClass}
            >
              {decisionModels(settings.decisionModel.modelId).map((model) => (
                <option key={model.modelId} value={model.modelId}>
                  {model.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            id="maxPages"
            name="maxPages"
            label="Max pages"
            type="number"
            inputMode="numeric"
            min={1}
            required
            defaultValue={settings.maxPages}
          />
          <Field
            id="maxAssets"
            name="maxAssets"
            label="Max assets"
            type="number"
            inputMode="numeric"
            min={1}
            required
            defaultValue={settings.maxAssets}
            hint="Images, files, and other media copied with the site."
          />
        </SettingsSection>
        <SettingsSection
          title="Import task"
          description="For large crawls on AWS. Each import runs as its own Fargate task. Leave a field on its default to keep the value the stack deploys, which is 2 vCPU, 4 GB, 4 pages at a time, and a 10 second idle wait. Local and CLI imports ignore these."
        >
          <Field
            label="CPU"
            id="importTaskCpu"
            hint="Set CPU and memory together. Fargate only accepts certain pairs, listed in the importing docs."
          >
            <select
              id="importTaskCpu"
              name="importTaskCpu"
              defaultValue={settings.importTaskCpu ?? ""}
              className={fieldClass}
            >
              <option value="">Default</option>
              {FARGATE_TASK_SIZES.map((size) => (
                <option key={size.cpu} value={size.cpu}>
                  {cpuLabel(size.cpu)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Memory" id="importTaskMemory">
            <select
              id="importTaskMemory"
              name="importTaskMemory"
              defaultValue={settings.importTaskMemory ?? ""}
              className={fieldClass}
            >
              <option value="">Default</option>
              {MEMORY_SIZES.map((memory) => (
                <option key={memory} value={memory}>
                  {memoryLabel(memory)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            id="importRenderConcurrency"
            name="importRenderConcurrency"
            label="Render concurrency"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_IMPORT_RENDER_CONCURRENCY}
            placeholder="Default"
            defaultValue={settings.importRenderConcurrency ?? ""}
            hint="Pages rendered at the same time. Each one needs memory."
          />
          <Field
            id="importRenderIdleSeconds"
            name="importRenderIdleSeconds"
            label="Idle wait (seconds)"
            type="number"
            inputMode="decimal"
            step="any"
            min={MIN_IMPORT_RENDER_IDLE_MS / 1000}
            max={MAX_IMPORT_RENDER_IDLE_MS / 1000}
            placeholder="Default"
            defaultValue={
              settings.importRenderIdleMs === null ? "" : settings.importRenderIdleMs / 1000
            }
            hint="How long a page may keep making requests before the importer takes it as it is."
          />
        </SettingsSection>
        <SettingsSection
          title="Crawl pace"
          description="Applies to every import, on AWS, locally, and from the CLI."
        >
          <Field
            id="hostIntervalMs"
            name="hostIntervalMs"
            label="Pause between requests (ms)"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_IMPORT_HOST_INTERVAL_MS}
            step={1}
            placeholder={String(DEFAULT_IMPORT_HOST_INTERVAL_MS)}
            defaultValue={settings.hostIntervalMs ?? ""}
            hint="Shared by all render workers. Leave blank for the default, 200, which is at most 5 requests a second. 0 turns pacing off, so use it only for a site you run."
          />
        </SettingsSection>
        <div className="flex justify-end">
          <Button type="submit">Save</Button>
        </div>
      </form>
      <Panel title="Status" flush>
        <Table bare>
          <TableHeader>
            <TableRow>
              <TableHead>Importer</TableHead>
              <TableHead>Detects</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {importers.map((item) => (
              <TableRow key={item.id}>
                <TableCell>{item.name}</TableCell>
                <TableCell>{item.detects}</TableCell>
                <TableCell>
                  {item.enabled ? <Badge variant="success">On</Badge> : <Badge>Off</Badge>}
                </TableCell>
                <TableCell className="text-right">
                  <form action={toggleImporterAction}>
                    <input type="hidden" name="importer" value={item.id} />
                    <Button type="submit" variant="outline" size="sm">
                      {item.enabled ? "Turn off" : "Turn on"}
                    </Button>
                  </form>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
    </SettingsPage>
  );
}
