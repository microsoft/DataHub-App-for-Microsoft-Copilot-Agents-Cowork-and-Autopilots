// @ts-check
/**
 * Builds the customer's pipeline from the repo template: real IDs in, unused
 * branches out, and run-time parameters for the audit load mode.
 */
import { NOTEBOOKS } from '../catalog.js';

/** Activities whose notebooks are archived. The installer never deploys them. */
export const ARCHIVED_ACTIVITIES = ['Conditionally_Run_Dataverse_Transcripts', 'Conditionally_Run_Credit_Consumption'];
export const ARCHIVED_PARAMETERS = ['EnableDataverse', 'EnableConsumption'];

/** Module branches in the template, so they can be dropped when a module is off. */
const MODULE_BRANCHES = {
  orgData: { activities: ['Conditionally_Run_Org_Data'], parameter: 'EnableOrgDataPull' },
  m365Activity: { activities: ['Conditionally_Run_M365_Activity'], parameter: 'EnableM365Activity' },
  m365Usage: { activities: ['Conditionally_Run_M365_Usage'], parameter: 'EnableM365Usage' },
  agent365: { activities: ['Conditionally_Run_Agent365', 'Run_Agent365_CSV_Fallback'], parameter: 'EnableAgent365' },
  productFeedback: { activities: ['Conditionally_Run_Product_Feedback'], parameter: 'EnableProductFeedback' },
  defender: { activities: ['Conditionally_Run_Defender'], parameter: 'EnableDefender' },
};

/**
 * Pipeline parameters the installer adds. Their defaults are what the schedule runs;
 * the first run overrides them for the backfill.
 */
export const RUN_PARAMETERS = {
  AuditMode: { type: 'String', defaultValue: 'incremental' },
  BackfillDays: { type: 'Int', defaultValue: 30 },
  ProcessorWriteMode: { type: 'String', defaultValue: 'merge' },
  AuditGraphHistory: { type: 'Boolean', defaultValue: false },
};

/** Notebook parameters bound to the pipeline parameters above, per activity. */
const BINDINGS = {
  Run_Audit_Log_Ingester: {
    MODE: { parameter: 'AuditMode', type: 'string' },
    BACKFILL_DAYS: { parameter: 'BackfillDays', type: 'int' },
    GRAPH_FOR_HISTORY: { parameter: 'AuditGraphHistory', type: 'bool' },
  },
  Run_Audit_Log_Processor: {
    WRITE_MODE: { parameter: 'ProcessorWriteMode', type: 'string' },
  },
};

/** @typedef {'standard' | 'large'} TenantScale */

/**
 * How the loads are sized for the tenant. Standard keeps the template's timeouts for the core loads and
 * pulls the audit log in day-long windows, so a small tenant sends few queries. Large is for tens of thousands of
 * users: the audit service fails long windows on busy tenants, so it pulls 2-hour windows, splits a
 * failing one after a single retry, re-reads 3 trailing days rather than 7 to keep the daily query count
 * down, and gives the Graph loads and the model refresh more time.
 *
 * `budget` is the audit load's TIME_BUDGET_MIN: it stops starting windows in time to write what it has
 * fetched before the activity timeout, and the retry carries on where it stopped.
 *
 * Both sizes give the slow Graph loads more time than the template: the Agent 365 registry reads every
 * agent's detail, and on a large tenant its weekly refresh outgrew the template's 2 hours. `registry`
 * sets that load's TIME_BUDGET_MIN, after which it leaves scheduled refreshes to the next run and writes
 * what it has, and its retry count (the CSV fallback covers a failure, so it keeps its own).
 * `transcripts` is the Copilot Studio transcript load's timeout.
 * @type {Record<TenantScale, ScaleProfile>}
 */
export const SCALE_PROFILES = {
  standard: {
    audit: { CHUNK_HOURS: 24, TIME_BUDGET_MIN: 90 },
    timeouts: {
      Run_Agent365_Registry_Ingester: '0.03:00:00',
      Run_Defender_Ingester: '0.01:00:00',
    },
    registry: { budget: 120, retry: 1 },
    transcripts: '0.03:00:00',
    refresh: { timeout: '0.03:00:00', minutes: 170 },
  },
  large: {
    audit: { CHUNK_HOURS: 2, WINDOW_RETRIES: 1, LOOKBACK_DAYS: 3, TIME_BUDGET_MIN: 300 },
    timeouts: {
      Run_Audit_Log_Ingester: '0.06:00:00',
      Run_Audit_Log_Processor: '0.03:00:00',
      Run_Licensed_Users_Ingester: '0.00:30:00',
      Run_Org_Data_Ingester: '0.01:00:00',
      Run_M365_Activity_Ingester: '0.02:00:00',
      Run_Agent365_Registry_Ingester: '0.06:00:00',
      Run_Defender_Ingester: '0.02:00:00',
    },
    registry: { budget: 270, retry: 2 },
    transcripts: '0.06:00:00',
    refresh: { timeout: '0.05:00:00', minutes: 290 },
  },
};

/**
 * @typedef {object} ScaleProfile
 * @property {Record<string, number>} audit  The audit load's window size, retries and time budget.
 * @property {Record<string, string>} timeouts  Activity timeouts that replace the template's.
 * @property {{ budget: number, retry: number }} [registry]  The Agent 365 registry load's TIME_BUDGET_MIN and retry count.
 * @property {string} transcripts  The Copilot Studio transcript load's timeout.
 * @property {{ timeout: string, minutes: number }} refresh
 */

/**
 * An install from before tenant sizes keeps the template's windows and time limits until someone picks a
 * size, so a large tenant isn't moved to day-long windows by an update. It only gains the time budget,
 * so a long load that runs out of time is carried on by the retry. The registry load keeps the
 * notebook's own budget, which fits the template's 2 hours.
 * @type {ScaleProfile}
 */
export const UNSIZED_PROFILE = { audit: { TIME_BUDGET_MIN: 90 }, timeouts: {}, transcripts: '0.02:00:00', refresh: SCALE_PROFILES.standard.refresh };

/** @param {TenantScale | undefined} scale */
export const scaleProfile = (scale) => (scale === 'large' || scale === 'standard' ? SCALE_PROFILES[scale] : UNSIZED_PROFILE);

/**
 * @typedef {object} PipelineSettings
 * @property {string} workspaceId
 * @property {TenantScale} [scale]  Sizes windows, budgets and timeouts. Absent on an install from before tenant sizes: see UNSIZED_PROFILE.
 * @property {Partial<Record<import('../catalog.js').NotebookKey, string>>} notebookIds
 * @property {import('../catalog.js').ModuleChoice} modules
 * @property {number} [backfillDays]  Default for BackfillDays.
 * @property {string} [semanticModelId]  Adds a last step that refreshes this model.
 * @property {boolean} [azureAi]  Runs the Azure AI notebook (credit consumption).
 * @property {string} [consumptionModelId]  Adds a step that refreshes the consumption model.
 * @property {boolean} [agentTranscripts]  Runs the Agent Evaluator transcript parser.
 * @property {string} [agentEvaluatorModelId]  Adds a step that refreshes the Agent Evaluator model.
 * @property {string} [m365UsageModelId] Separate M365 Usage Analytics model.
 * @property {boolean} [m365UsageGraphHistory] Explicit permission to use Graph for add-on backfills.
 * @property {boolean} [uploadRouter]  Runs the upload router first in lane 2, so uploaded CSVs reach their loads.
 * @property {boolean} [workday]  Enriches org data from the uploaded Workday export after the Entra ID load.
 * @property {boolean} [agent365Csv]  Agent 365 comes from its admin center export: the lander replaces the registry load.
 * @property {string} [coworkDataflowId]  Refreshes this Dataflow, which pulls Cowork credits from Viva Insights, before the Viva load.
 * @property {boolean} [resourceGraph]  Reads agent configuration and Foundry from Azure Resource Graph, after Agent 365.
 * @property {boolean} [access]  Org-scoped access is on: loads the access tables after org data, before the models refresh.
 * @property {string} [a365CoreDataflowId]  A365 Core: refreshes this Viva Insights exports Dataflow before its processor.
 * @property {string} [a365CoreModelId]  A365 Core: refreshes this model after its processor.
 * @property {string} [a365FullModelId]  A365 Core: refreshes the main DataHub App dashboard's model on the A365 tables, after the Core model.
 * @property {boolean} [a365Usage]  A365 is the usage source: the audit loads are left out, and the main model refreshes in the
 *   A365 lane after its processor. The lane runs last, so the other loads land first.
 * @property {string} [dataHubModelId]  Refreshes the DataHub PowerBI report's model once both lanes have finished.
 * @property {string} [agentMonitorModelId]  Agent Monitor: refreshes its model last, after the DataHub PowerBI model.
 */

export const REFRESH_ACTIVITY = 'Refresh_Semantic_Model';
/** Loads access_scope and rebuilds access_people. Only with org-scoped access on. */
export const ACCESS_ACTIVITY = 'Run_Access_Scope';
export const CONSUMPTION_REFRESH_ACTIVITY = 'Refresh_Consumption_Model';
export const AGENT_EVALUATOR_ACTIVITY = 'Run_Agent_Evaluator_Transcripts';
export const AGENT_EVALUATOR_REFRESH_ACTIVITY = 'Refresh_Agent_Evaluator_Model';
export const M365_USAGE_ACTIVITY = 'Run_M365_Usage_Ingester';
export const M365_USAGE_WRAPPER = 'Conditionally_Run_M365_Usage';
export const M365_USAGE_REFRESH_ACTIVITY = 'Refresh_M365_Usage_Model';
/** Refreshes the DataHub PowerBI report's model after the ValueLens model and the rest of lane 2. */
export const DATAHUB_REFRESH_ACTIVITY = 'Refresh_DataHub_Model';
/** Refreshes the optional Agent Monitor model last, after the DataHub PowerBI model when that's there. */
export const AGENT_MONITOR_REFRESH_ACTIVITY = 'Refresh_Agent_Monitor_Model';

/** Days of transcripts each scheduled run re-reads. Merge keeps the overlap from duplicating. */
export const TRANSCRIPT_LOOKBACK_DAYS = 14;
/**
 * Days of transcripts a backfill, such as the first run, reads at least. Dataverse keeps transcripts
 * for 30 days unless an admin changed the clean-up job, so this reads all an environment still has.
 */
export const TRANSCRIPT_BACKFILL_DAYS = 180;

/** The credit consumption notebooks, as pipeline activities. */
export const CONSUMPTION_ACTIVITIES = /** @type {const} */ ([
  {
    key: 'azureAi',
    name: 'Run_Consumption_Azure_AI',
    description: 'Azure AI spend from Cost Management and token use from Azure Monitor for one subscription, plus Copilot pay-as-you-go from each billing policy\'s subscription. Writes azure_ai_spend, azure_ai_tokens and copilot_payg_spend, then best-effort azure_deployment_health, azure_solution_spend and azure_billing_reconciliation.',
    timeout: '0.01:00:00',
  },
  {
    key: 'studioConsumption',
    name: 'Run_Consumption_Studio',
    description: 'Loads the Copilot Studio exports from Files/landing/studio. Writes studio_tenant_daily, studio_agent and studio_user. Does nothing when the folder is empty.',
    timeout: '0.00:30:00',
  },
  {
    key: 'vivaConsumption',
    name: 'Run_Consumption_Viva',
    description: 'Loads Viva Insights Copilot credit CSVs from Files/landing/viva. Writes viva_credits_weekly and viva_spending_policy. Does nothing when the folder is empty.',
    timeout: '0.00:30:00',
  },
]);

/** The template's Agent 365 load. Without an Agent 365 licence it fails every time, and the fallback stands in. */
export const AGENT365_REGISTRY = 'Run_Agent365_Registry_Ingester';
/** The template's fallback, which runs only when the Agent 365 load fails. */
export const AGENT365_FALLBACK = 'Run_Agent365_CSV_Fallback';

/** In CSV mode, the Agent 365 branch runs the lander under this name instead of the registry load. */
export const AGENT365_LANDER = 'Run_Agent365_Lander';
export const UPLOAD_ROUTER_ACTIVITY = 'Run_Upload_Router';
export const WORKDAY_ACTIVITY = 'Run_Org_Data_Workday';
export const COWORK_DATAFLOW_ACTIVITY = 'Refresh_Cowork_Credits';
/** Runs the Cowork Dataflow refresh unless the run sets SkipCowork. */
export const COWORK_WRAPPER_ACTIVITY = 'Conditionally_Refresh_Cowork_Credits';
/**
 * Leaves the Cowork Dataflow out of one run. Defaults to false, so scheduled runs always refresh it
 * and fail loudly until someone signs in; only the installer's first load sets it, when the
 * Dataflow's connections aren't signed in yet.
 */
export const SKIP_COWORK_PARAMETER = 'SkipCowork';
/** Agent configuration and Foundry from Azure Resource Graph. It never fails for want of access: the notebook records that in arg_status. */
export const RESOURCE_GRAPH_ACTIVITY = 'Run_Resource_Graph_Ingester';
/** A365 Core (preview): refreshes the Viva Insights exports Dataflow, then the processor, then its model. */
export const A365_DATAFLOW_ACTIVITY = 'Refresh_A365_Exports';
export const A365_ACTIVITY = 'Run_A365_Core_Processor';
export const A365_REFRESH_ACTIVITY = 'Refresh_A365_Core_Model';
export const A365_FULL_REFRESH_ACTIVITY = 'Refresh_A365_Full_Model';
/** Runs the A365 Core lane unless the run sets SkipA365. */
export const A365_WRAPPER_ACTIVITY = 'Conditionally_Run_A365_Core';
/** Leaves A365 Core out of one run: only the installer's first load sets it, while the Dataflow isn't signed in. */
export const SKIP_A365_PARAMETER = 'SkipA365';
/** The audit loads. They're left out when A365 is the usage source. */
export const AUDIT_ACTIVITIES = ['Run_Audit_Log_Ingester', 'Run_Licensed_Users_Ingester', 'Run_Audit_Log_Processor'];

/** Bump when the pipeline's layout changes, so re-running the installer updates a pipeline an older version built. */
export const PIPELINE_VERSION = 11;
/** What this version changed, for people whose pipeline an older version built. */
export const PIPELINE_CHANGE =
  'This version adds the Agent Output Builder, which works out each agent\'s job types and units of work once the other loads have finished. Existing loads are unchanged.';

/** Optional agent job types and units of work. Runs once both lanes have finished, and only after the processor succeeds. */
export const AGENT_OUTPUT_WRAPPER = 'Conditionally_Run_Agent_Output';

/** Notebooks with the same tag share one high-concurrency Spark session (letters, digits and underscores only). */
export const SESSION_TAG = 'analytics_hub';
/** Last step: records each load's outcome in dbo.load_log and fails the run when a load failed. */
export const STATUS_ACTIVITY = 'Record_Load_Status';

/**
 * Lane 2: every step except the audit log, its processor and the semantic model refresh, one after
 * another while lane 1 runs. A trial or small capacity can start only a few notebooks at once and
 * turns the rest away.
 */
export const LANE_ORDER = [
  'Run_Licensed_Users_Ingester',
  UPLOAD_ROUTER_ACTIVITY,
  'Conditionally_Run_Agent365',
  AGENT365_FALLBACK,
  RESOURCE_GRAPH_ACTIVITY,
  'Conditionally_Run_Org_Data',
  WORKDAY_ACTIVITY,
  ACCESS_ACTIVITY,
  A365_WRAPPER_ACTIVITY,
  'Conditionally_Run_M365_Activity',
  'Conditionally_Run_Product_Feedback',
  'Conditionally_Run_Defender',
  ...ARCHIVED_ACTIVITIES,
  ...CONSUMPTION_ACTIVITIES.slice(0, 2).map((a) => a.name),
  COWORK_WRAPPER_ACTIVITY,
  ...CONSUMPTION_ACTIVITIES.slice(2).map((a) => a.name),
  CONSUMPTION_REFRESH_ACTIVITY,
  AGENT_EVALUATOR_ACTIVITY,
  AGENT_EVALUATOR_REFRESH_ACTIVITY,
];

/** Lane 2 steps that keep their own conditions. Each already waits for the step before it. */
const OWN_CONDITIONS = new Set([AGENT365_FALLBACK, CONSUMPTION_REFRESH_ACTIVITY, AGENT_EVALUATOR_REFRESH_ACTIVITY]);

/**
 * Chains the lane 2 steps that are present. Each waits for the one before it to finish, whether it
 * succeeded or failed. The fallback and the two model refreshes keep their own conditions, and the
 * next step also runs when one of them is skipped.
 * @param {any[]} activities  Top-level activities.
 * @param {string[]} [order]  Lane 2's order; LANE_ORDER unless A365 is the usage source.
 */
export function chainLanes(activities, order = LANE_ORDER) {
  /** @type {{ activity: string, dependencyConditions: string[] } | undefined} */
  let after;
  for (const name of order) {
    const activity = activities.find((a) => a.name === name);
    if (!activity) continue;
    const own = OWN_CONDITIONS.has(name);
    if (!own) activity.dependsOn = after ? [after] : [];
    after = { activity: name, dependencyConditions: own ? ['Completed', 'Skipped'] : ['Completed'] };
  }
}

/** Seconds between retries: long enough for a busy capacity to free up. */
export const RETRY_INTERVAL_SECONDS = 300;

/**
 * A load that runs for up to an hour or more retries twice; a shorter one three times.
 * @param {string | undefined} timeout  Activity timeout, as d.hh:mm:ss.
 */
export function retryPolicy(timeout) {
  const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})$/.exec(timeout ?? '');
  const long = !m || Number(m[1] ?? 0) > 0 || Number(m[2]) >= 1;
  return { retry: long ? 2 : 3, retryIntervalInSeconds: RETRY_INTERVAL_SECONDS };
}

/**
 * Applies `retryPolicy` to every notebook, including those inside IfCondition branches. The Agent 365
 * load keeps the template's policy: its fallback covers a failure, and longer retries would only delay it.
 * @param {any[]} activities
 */
export function applyRetries(activities) {
  for (const a of notebookActivities(activities)) {
    if (a.name !== AGENT365_REGISTRY) a.policy = { ...a.policy, ...retryPolicy(a.policy?.timeout) };
  }
}

/**
 * Every notebook, including those in IfCondition branches, joins one high-concurrency session.
 * Fabric starts a new session for the sixth notebook, or when the Lakehouse or Spark settings differ.
 * @param {any[]} activities
 */
export function applySessionTag(activities) {
  for (const a of notebookActivities(activities)) a.typeProperties = { ...a.typeProperties, sessionTag: SESSION_TAG };
}

/**
 * The status step waits for every activity nothing else waits for, whether it succeeded, failed or
 * was skipped. Being the only last step, its result is the run's result.
 * @param {any[]} activities  Top-level activities.
 * @param {PipelineSettings} settings
 */
function statusActivity(activities, settings) {
  const waitedOn = new Set(activities.flatMap((a) => (a.dependsOn ?? []).map((/** @type {any} */ d) => d.activity)));
  return {
    name: STATUS_ACTIVITY,
    description: 'Records how each load went in dbo.load_log, in plain words, and fails the run when a load failed so the failure is visible in the run history.',
    type: 'TridentNotebook',
    dependsOn: activities
      .filter((a) => !waitedOn.has(a.name))
      .map((a) => ({ activity: a.name, dependencyConditions: ['Completed', 'Skipped'] })),
    policy: { timeout: '0.00:20:00', retry: 0, retryIntervalInSeconds: 60, secureOutput: false, secureInput: false },
    typeProperties: {
      notebookId: settings.notebookIds.loadStatus,
      workspaceId: settings.workspaceId,
      parameters: {
        PIPELINE_RUN_ID: { value: { value: '@pipeline().RunId', type: 'Expression' }, type: 'string' },
        PIPELINE_TRIGGER_TIME: { value: { value: '@string(pipeline().TriggerTime)', type: 'Expression' }, type: 'string' },
        // The model refresh runs earlier, so the notebook refreshes the Load Log table again after writing.
        ...(settings.semanticModelId ? { SEMANTIC_MODEL_ID: { value: settings.semanticModelId, type: 'string' } } : {}),
      },
    },
  };
}

/**
 * @param {any[]} activities
 * @returns {Generator<any>}
 */
function* notebookActivities(activities) {
  for (const a of activities) {
    if (a.type === 'TridentNotebook') yield a;
    yield* notebookActivities([...(a.typeProperties?.ifTrueActivities ?? []), ...(a.typeProperties?.ifFalseActivities ?? [])]);
  }
}

/**
 * A step that runs the Refresh Model notebook against one model. The audit state is checked for the
 * main model on the audit log only.
 * @param {PipelineSettings} settings
 * @param {{ name: string, description: string, modelId: string, dependsOn: any[], writeMode: any, checkAuditState?: boolean }} o
 */
function refreshStep(settings, o) {
  const notebookId = settings.notebookIds.refreshModel;
  if (!notebookId) throw new Error('The semantic model refresh notebook has not been deployed.');
  const { refresh } = scaleProfile(settings.scale);
  return {
    name: o.name,
    description: o.description,
    type: 'TridentNotebook',
    dependsOn: o.dependsOn,
    policy: { timeout: refresh.timeout, retry: 0, retryIntervalInSeconds: 60, secureOutput: false, secureInput: false },
    typeProperties: {
      notebookId,
      workspaceId: settings.workspaceId,
      parameters: {
        WORKSPACE_ID: { value: settings.workspaceId, type: 'string' },
        SEMANTIC_MODEL_ID: { value: o.modelId, type: 'string' },
        WRITE_MODE: { value: o.writeMode, type: 'string' },
        CHECK_AUDIT_STATE: { value: o.checkAuditState ?? o.name === REFRESH_ACTIVITY, type: 'bool' },
        TIMEOUT_MINUTES: { value: refresh.minutes, type: 'int' },
      },
    },
  };
}

/**
 * Runs once the curated table is built and the optional tables have had their turn,
 * so the model never reads a half-loaded Lakehouse.
 * @param {any[]} activities
 * @param {PipelineSettings} settings
 */
function refreshActivity(activities, settings) {
  const has = (/** @type {string} */ name) => activities.some((a) => a.name === name);
  const dependsOn = [{ activity: 'Run_Audit_Log_Processor', dependencyConditions: ['Succeeded'] }];
  for (const name of [RESOURCE_GRAPH_ACTIVITY, 'Conditionally_Run_Org_Data', WORKDAY_ACTIVITY, ACCESS_ACTIVITY, 'Conditionally_Run_M365_Activity', 'Conditionally_Run_Product_Feedback', 'Conditionally_Run_Defender']) {
    if (has(name)) dependsOn.push({ activity: name, dependencyConditions: ['Completed'] });
  }
  return refreshStep(settings, {
    name: REFRESH_ACTIVITY,
    description: 'Refreshes ValueLens, including historical audit partitions changed by processing or conversation updates.',
    modelId: /** @type {string} */ (settings.semanticModelId),
    dependsOn,
    writeMode: { value: '@pipeline().parameters.ProcessorWriteMode', type: 'Expression' },
  });
}

/**
 * One activity per consumption notebook. `chainLanes` puts them in lane 2.
 * @param {PipelineSettings} settings
 */
function consumptionActivities(settings) {
  return CONSUMPTION_ACTIVITIES.filter((a) => a.key !== 'azureAi' || settings.azureAi).map((/** @type {{ key: 'azureAi' | 'studioConsumption' | 'vivaConsumption', name: string, description: string, timeout: string }} */ a) => {
    const notebookId = settings.notebookIds[a.key];
    if (!notebookId) throw new Error(`The ${a.name.replace(/^Run_/, '').replace(/_/g, ' ')} notebook has not been deployed.`);
    return {
      name: a.name,
      description: a.description,
      type: 'TridentNotebook',
      dependsOn: [],
      policy: { timeout: a.timeout, ...retryPolicy(a.timeout), secureOutput: false, secureInput: false },
      typeProperties: { notebookId, workspaceId: settings.workspaceId, parameters: {} },
    };
  });
}

/**
 * Refreshes the Cowork credits Dataflow just before the Viva load reads its table. It doesn't
 * retry: a refresh that fails, such as when the Viva Insights sign-in has lapsed, leaves the last
 * table in place, and the Viva load still runs because lane 2 waits on Completed. It sits inside an
 * If Condition on SkipCowork, so the installer's first load can leave it out while its connections
 * aren't signed in; scheduled runs keep the default, false, and always refresh it.
 * @param {PipelineSettings} settings
 */
function coworkDataflowActivity(settings) {
  const refresh = {
    name: COWORK_DATAFLOW_ACTIVITY,
    description: 'Refreshes the Dataflow that reads Cowork credits from the Viva Insights query into viva_credits_dataflow.',
    type: 'RefreshDataflow',
    dependsOn: [],
    policy: { timeout: '0.02:00:00', retry: 0, retryIntervalInSeconds: 30, secureOutput: false, secureInput: false },
    typeProperties: {
      workspaceId: settings.workspaceId,
      dataflowId: settings.coworkDataflowId,
      notifyOption: 'NoNotification',
      dataflowType: 'DataflowFabric',
    },
  };
  return {
    name: COWORK_WRAPPER_ACTIVITY,
    description: `Refreshes the Cowork credits Dataflow unless ${SKIP_COWORK_PARAMETER} is true. Scheduled runs keep the default, false.`,
    type: 'IfCondition',
    dependsOn: [],
    typeProperties: {
      expression: { value: `@not(pipeline().parameters.${SKIP_COWORK_PARAMETER})`, type: 'Expression' },
      ifTrueActivities: [refresh],
      ifFalseActivities: [],
    },
  };
}

/**
 * Refreshes the consumption model only when every consumption load succeeded, so a
 * failed collection never shows up as an empty page.
 * @param {any[]} activities
 * @param {PipelineSettings} settings
 */
function consumptionRefreshActivity(activities, settings) {
  const dependsOn = activities
    .filter((a) => CONSUMPTION_ACTIVITIES.some((c) => c.name === a.name))
    .map((a) => ({ activity: a.name, dependencyConditions: ['Succeeded'] }));
  dependsOn.push(...orgDataDependencies(activities));
  return refreshStep(settings, {
    name: CONSUMPTION_REFRESH_ACTIVITY,
    description: 'Refreshes the consumption model once every consumption load has succeeded.',
    modelId: /** @type {string} */ (settings.consumptionModelId),
    dependsOn,
    writeMode: 'merge',
  });
}

/**
 * Reads Copilot Studio transcripts from Dataverse. A backfill reads as far back as the audit load, and
 * at least {@link TRANSCRIPT_BACKFILL_DAYS}, as the transcripts don't add to the audit load's time.
 * @param {PipelineSettings} settings
 */
function agentTranscriptsActivity(settings) {
  const notebookId = settings.notebookIds.agentTranscripts;
  if (!notebookId) throw new Error('The Copilot Studio transcript notebook has not been deployed.');
  const timeout = scaleProfile(settings.scale).transcripts;
  return {
    name: AGENT_EVALUATOR_ACTIVITY,
    description: 'Reads Copilot Studio conversation transcripts from each chosen Dataverse environment and merges them into agent_sessions, agent_turns and the other agent tables.',
    type: 'TridentNotebook',
    dependsOn: [],
    policy: { timeout, ...retryPolicy(timeout), secureOutput: false, secureInput: false },
    typeProperties: {
      notebookId,
      workspaceId: settings.workspaceId,
      parameters: {
        LOOKBACK_DAYS: {
          value: {
            value: `@if(equals(pipeline().parameters.AuditMode, 'backfill'), max(pipeline().parameters.BackfillDays, ${TRANSCRIPT_BACKFILL_DAYS}), ${TRANSCRIPT_LOOKBACK_DAYS})`,
            type: 'Expression',
          },
          type: 'int',
        },
      },
    },
  };
}

/**
 * Refreshes the Agent Evaluator model once the transcripts have loaded and the org data has had its turn.
 * @param {any[]} activities
 * @param {PipelineSettings} settings
 */
function agentEvaluatorRefreshActivity(activities, settings) {
  const dependsOn = [{ activity: AGENT_EVALUATOR_ACTIVITY, dependencyConditions: ['Succeeded'] }, ...orgDataDependencies(activities)];
  return refreshStep(settings, {
    name: AGENT_EVALUATOR_REFRESH_ACTIVITY,
    description: 'Refreshes the Agent Evaluator model once the transcripts have loaded.',
    modelId: /** @type {string} */ (settings.agentEvaluatorModelId),
    dependsOn,
    writeMode: 'merge',
  });
}

/**
 * Refreshes the DataHub PowerBI model once the ValueLens model and the last lane 2 step have finished,
 * so it reads the same tables and doesn't refresh alongside them on the SQL endpoint.
 * @param {any[]} activities  Top-level activities, with the lanes already chained.
 * @param {PipelineSettings} settings
 */
function dataHubRefreshActivity(activities, settings) {
  return refreshStep(settings, {
    name: DATAHUB_REFRESH_ACTIVITY,
    description: 'Refreshes the DataHub PowerBI report model once the ValueLens model and the other loads have finished.',
    modelId: /** @type {string} */ (settings.dataHubModelId),
    dependsOn: afterLanes(activities),
    writeMode: 'merge',
  });
}

/**
 * Waits for the ValueLens model and the last lane 2 step.
 * @param {any[]} activities
 */
function afterLanes(activities) {
  const has = (/** @type {string} */ name) => activities.some((a) => a.name === name);
  const dependsOn = [{ activity: has(REFRESH_ACTIVITY) ? REFRESH_ACTIVITY : 'Run_Audit_Log_Processor', dependencyConditions: ['Completed'] }];
  const last = lastLaneStep(activities);
  if (last) dependsOn.push(last);
  if (has(AGENT_OUTPUT_WRAPPER)) dependsOn.push({ activity: AGENT_OUTPUT_WRAPPER, dependencyConditions: ['Completed', 'Skipped'] });
  return dependsOn;
}

/**
 * The last lane 2 step present, as a dependency that holds whether it succeeded or failed.
 * @param {any[]} activities
 */
function lastLaneStep(activities) {
  const last = [...LANE_ORDER].reverse().find((name) => activities.some((a) => a.name === name));
  return last ? { activity: last, dependencyConditions: OWN_CONDITIONS.has(last) ? ['Completed', 'Skipped'] : ['Completed'] } : undefined;
}

/**
 * The Agent Output Builder reads the processor's tables and the transcripts, so it waits for the
 * processor to succeed and for lane 2 to finish. Nothing core waits for it.
 * @param {any[]} activities
 */
function agentOutputAfterLanes(activities) {
  const wrapper = activities.find((a) => a.name === AGENT_OUTPUT_WRAPPER);
  if (!wrapper) return;
  const last = lastLaneStep(activities);
  wrapper.dependsOn = [{ activity: 'Run_Audit_Log_Processor', dependencyConditions: ['Succeeded'] }, ...(last ? [last] : [])];
}

/**
 * Refreshes the Agent Monitor model after the DataHub PowerBI model, or after the lanes when that
 * isn't deployed, so no two models refresh at once on the SQL endpoint.
 * @param {any[]} activities
 * @param {PipelineSettings} settings
 */
function agentMonitorRefreshActivity(activities, settings) {
  const dataHub = activities.some((a) => a.name === DATAHUB_REFRESH_ACTIVITY);
  return refreshStep(settings, {
    name: AGENT_MONITOR_REFRESH_ACTIVITY,
    description: 'Refreshes the Agent Monitor model once the other models and loads have finished.',
    modelId: /** @type {string} */ (settings.agentMonitorModelId),
    dependsOn: dataHub ? [{ activity: DATAHUB_REFRESH_ACTIVITY, dependencyConditions: ['Completed'] }] : afterLanes(activities),
    writeMode: 'merge',
  });
}

/**
 * The second audit collector stays in lane 1, after the existing main refresh, so it neither
 * competes with the core audit API queries nor blocks a valid main-model refresh.
 * @param {any[]} activities
 * @param {PipelineSettings} settings
 */
function m365UsageActivities(activities, settings) {
  const timeout = settings.scale === 'large' ? '0.06:00:00' : '0.02:00:00';
  const load = notebookStep(settings, {
    key: 'm365Usage', name: M365_USAGE_ACTIVITY,
    description: 'Collects selected M365 and AI audit operations. Commits metadata-only output and coverage before succeeding; never treats incomplete sources as zero usage.',
    timeout,
  });
  load.typeProperties.parameters = {
    MODE: { value: { value: '@pipeline().parameters.M365UsageMode', type: 'Expression' }, type: 'string' },
    BACKFILL_DAYS: { value: { value: '@pipeline().parameters.M365UsageBackfillDays', type: 'Expression' }, type: 'int' },
    GRAPH_FOR_HISTORY: { value: { value: '@pipeline().parameters.M365UsageGraphHistory', type: 'Expression' }, type: 'bool' },
    TIME_BUDGET_MIN: { value: settings.scale === 'large' ? 300 : 90, type: 'int' },
  };
  /** @type {any} */
  const branch = {
    name: M365_USAGE_WRAPPER, type: 'IfCondition',
    dependsOn: [{
      activity: settings.semanticModelId ? REFRESH_ACTIVITY : 'Run_Audit_Log_Processor',
      dependencyConditions: settings.notebookIds.loadStatus ? ['Completed', 'Skipped'] : ['Succeeded'],
    }],
    typeProperties: {
      expression: { value: '@and(pipeline().parameters.EnableM365Usage, pipeline().parameters.EnableOrgDataPull)', type: 'Expression' },
      ifTrueActivities: [load], ifFalseActivities: [],
    },
  };
  const out = [branch];
  if (settings.m365UsageModelId) {
    // Success of an empty IfCondition is not proof of ingestion. Keep refresh in its true
    // branch, where it can depend on the actual notebook, and gate the branch on core inputs.
    branch.dependsOn.push(...['Run_Audit_Log_Ingester', 'Run_Licensed_Users_Ingester', 'Conditionally_Run_Org_Data', WORKDAY_ACTIVITY, ACCESS_ACTIVITY]
      .filter((name) => activities.some((a) => a.name === name))
      .map((activity) => ({ activity, dependencyConditions: ['Succeeded'] })));
    branch.typeProperties.ifTrueActivities.push(refreshStep(settings, {
      name: M365_USAGE_REFRESH_ACTIVITY,
      description: 'Syncs SQL endpoints and refreshes the separate M365 Usage model only after committed ingestion and required core inputs succeeded. A failure retains prior model data.',
      modelId: settings.m365UsageModelId,
      dependsOn: [{ activity: M365_USAGE_ACTIVITY, dependencyConditions: ['Succeeded'] }],
      writeMode: 'merge',
    }));
  }
  return out;
}

/**
 * A365 Core (preview), in lane 2 after org data: the Dataflow refresh, the processor (which joins the
 * exports to copilot_org_data), then the model refresh. A failed Dataflow refresh, such as a lapsed
 * sign-in, leaves the last export tables in place, so the processor still runs on them. The model
 * refreshes only when the processor succeeded.
 * @param {PipelineSettings} settings
 */
function a365Activities(settings) {
  /** @type {any[]} */
  const inner = [];
  if (settings.a365CoreDataflowId) {
    inner.push({
      name: A365_DATAFLOW_ACTIVITY,
      description: 'Refreshes the Dataflow that reads the Agent 365 Business Analytics exports from Viva Insights into the a365_raw_* tables.',
      type: 'RefreshDataflow',
      dependsOn: [],
      policy: { timeout: '0.02:00:00', retry: 0, retryIntervalInSeconds: 30, secureOutput: false, secureInput: false },
      typeProperties: { workspaceId: settings.workspaceId, dataflowId: settings.a365CoreDataflowId, notifyOption: 'NoNotification', dataflowType: 'DataflowFabric' },
    });
  }
  /** @type {any} */
  const load = notebookStep(settings, {
    key: 'a365Core',
    name: A365_ACTIVITY,
    description: 'Types and merges the A365 export tables, maps each person to copilot_org_data in a365_person_map, and records the outcome in a365_load_status.',
    timeout: '0.01:00:00',
  });
  if (inner.length) load.dependsOn = [{ activity: A365_DATAFLOW_ACTIVITY, dependencyConditions: ['Completed'] }];
  inner.push(load);
  // With A365 as the usage source the main model reads these tables, so it refreshes here, first.
  const main = !!(settings.a365Usage && settings.semanticModelId);
  if (main) {
    inner.push(refreshStep(settings, {
      name: REFRESH_ACTIVITY,
      description: 'Refreshes the main DataHub App model, which reads the A365 tables, once the processor has succeeded.',
      modelId: /** @type {string} */ (settings.semanticModelId),
      dependsOn: [{ activity: A365_ACTIVITY, dependencyConditions: ['Succeeded'] }],
      writeMode: 'merge',
      checkAuditState: false,
    }));
  }
  /** One model at a time: they read the same SQL endpoint, whose connection pool is small. @param {string} [previous] */
  const after = (previous) => (previous
    ? [{ activity: previous, dependencyConditions: ['Completed'] }]
    : [{ activity: A365_ACTIVITY, dependencyConditions: ['Succeeded'] }]);
  if (settings.a365CoreModelId) {
    inner.push(refreshStep(settings, {
      name: A365_REFRESH_ACTIVITY,
      description: 'Refreshes the A365 Core model once the processor has succeeded.',
      modelId: settings.a365CoreModelId,
      dependsOn: after(main ? REFRESH_ACTIVITY : undefined),
      writeMode: 'merge',
    }));
  }
  if (settings.a365FullModelId) {
    inner.push(refreshStep(settings, {
      name: A365_FULL_REFRESH_ACTIVITY,
      description: 'Refreshes the DataHub App A365 dashboard model once the processor has succeeded and the Core model has finished.',
      modelId: settings.a365FullModelId,
      dependsOn: after(settings.a365CoreModelId ? A365_REFRESH_ACTIVITY : main ? REFRESH_ACTIVITY : undefined),
      writeMode: 'merge',
    }));
  }
  return {
    name: A365_WRAPPER_ACTIVITY,
    description: `Runs A365 Core unless ${SKIP_A365_PARAMETER} is true. Scheduled runs keep the default, false.`,
    type: 'IfCondition',
    dependsOn: [],
    typeProperties: {
      expression: { value: `@not(pipeline().parameters.${SKIP_A365_PARAMETER})`, type: 'Expression' },
      ifTrueActivities: inner,
      ifFalseActivities: [],
    },
  };
}

/**
 * A model refresh waits for the org data loads that are present, whether they succeeded or not.
 * @param {any[]} activities
 */
function orgDataDependencies(activities) {
  return ['Conditionally_Run_Org_Data', WORKDAY_ACTIVITY]
    .filter((name) => activities.some((a) => a.name === name))
    .map((name) => ({ activity: name, dependencyConditions: ['Completed'] }));
}

/**
 * A notebook step with no parameters. `chainLanes` sets its place in lane 2.
 * @param {PipelineSettings} settings
 * @param {{ key: import('../catalog.js').NotebookKey, name: string, description: string, timeout: string }} o
 */
function notebookStep(settings, o) {
  const notebookId = settings.notebookIds[o.key];
  if (!notebookId) throw new Error(`The ${o.name.replace(/^Run_/, '').replace(/_/g, ' ')} notebook has not been deployed.`);
  return {
    name: o.name,
    description: o.description,
    type: 'TridentNotebook',
    dependsOn: [],
    policy: { timeout: o.timeout, ...retryPolicy(o.timeout), secureOutput: false, secureInput: false },
    typeProperties: { notebookId, workspaceId: settings.workspaceId, parameters: {} },
  };
}

/**
 * Agent 365 from its export: the branch runs the lander, and there is no registry load to fall back from.
 * The processor, which waited for the fallback, waits for the branch instead.
 * @param {any[]} activities
 */
function agent365FromCsv(activities) {
  const branch = activities.find((a) => a.name === 'Conditionally_Run_Agent365');
  const inner = branch && findActivity([branch], AGENT365_REGISTRY);
  if (!inner) throw new Error(`Pipeline template is missing ${AGENT365_REGISTRY}.`);
  inner.name = AGENT365_LANDER;
  inner.description = 'Loads the Agent 365 export from Files/agent365/agents.csv into agent_365_registry.';
  inner.typeProperties.notebookId = 'REPLACE_WITH_AGENT365_LANDER_NOTEBOOK_ID';
  const processor = activities.find((a) => a.name === 'Run_Audit_Log_Processor');
  if (processor) processor.dependsOn = [...(processor.dependsOn ?? []), { activity: branch.name, dependencyConditions: ['Completed'] }];
}

/**
 * @param {any} template  Parsed `pipeline-content.json`.
 * @param {PipelineSettings} settings
 */
export function buildPipeline(template, settings) {
  if (settings.modules.m365Usage && !settings.modules.orgData) throw new Error('M365 Usage Analytics requires org data.');
  if (settings.modules.a365Core && !settings.modules.orgData) throw new Error('A365 Core requires org data.');
  const a365Usage = !!settings.a365Usage;
  if (a365Usage && !settings.modules.a365Core) throw new Error('A365 as the usage source requires A365 Core.');
  if (a365Usage && settings.modules.m365Usage) throw new Error('M365 Usage Analytics reads the audit log, so it can\'t run with A365 as the usage source.');
  const doc = structuredClone(template);
  const props = doc.properties;
  if (!props || !Array.isArray(props.activities)) throw new Error('Pipeline template has no activities.');

  const drop = new Set(ARCHIVED_ACTIVITIES);
  if (a365Usage) AUDIT_ACTIVITIES.forEach((a) => drop.add(a));
  const dropParams = new Set(ARCHIVED_PARAMETERS);
  for (const [module, branch] of Object.entries(MODULE_BRANCHES)) {
    const on = settings.modules[/** @type {keyof typeof MODULE_BRANCHES} */ (module)];
    if (on) {
      if (props.parameters?.[branch.parameter]) props.parameters[branch.parameter].defaultValue = true;
    } else {
      branch.activities.forEach((a) => drop.add(a));
      dropParams.add(branch.parameter);
    }
  }
  const agent365Csv = !!(settings.modules.agent365 && settings.agent365Csv);
  if (agent365Csv) drop.add(AGENT365_FALLBACK);
  // The installer builds the manual add-on branch afresh with its actual model and inputs.
  drop.add(M365_USAGE_WRAPPER);
  // Left out until its notebook is deployed; nothing else depends on it. With A365 as the usage source there's
  // no audit processor to wait for, and the A365 Core processor writes the agent job tables itself.
  if (!settings.notebookIds.agentOutput || a365Usage) {
    drop.add(AGENT_OUTPUT_WRAPPER);
    dropParams.add('EnableAgentOutput');
  } else if (props.parameters?.EnableAgentOutput) {
    props.parameters.EnableAgentOutput.defaultValue = true;
  }

  props.activities = props.activities.filter((/** @type {any} */ a) => !drop.has(a.name));
  for (const activity of props.activities) {
    if (Array.isArray(activity.dependsOn)) {
      activity.dependsOn = activity.dependsOn.filter((/** @type {any} */ d) => !drop.has(d.activity));
    }
  }
  for (const name of dropParams) delete props.parameters?.[name];
  if (agent365Csv) agent365FromCsv(props.activities);

  props.parameters = { ...(props.parameters ?? {}), ...structuredClone(RUN_PARAMETERS) };
  if (settings.backfillDays) props.parameters.BackfillDays.defaultValue = settings.backfillDays;

  for (const [activityName, params] of Object.entries(BINDINGS)) {
    if (drop.has(activityName)) continue;
    const activity = findActivity(props.activities, activityName);
    if (!activity) throw new Error(`Pipeline template is missing ${activityName}.`);
    activity.typeProperties.parameters = activity.typeProperties.parameters ?? {};
    for (const [notebookParam, { parameter, type }] of Object.entries(params)) {
      activity.typeProperties.parameters[notebookParam] = {
        value: { value: `@pipeline().parameters.${parameter}`, type: 'Expression' },
        type,
      };
    }
  }
  applyScale(props.activities, scaleProfile(settings.scale));

  /** @type {Record<string, string>} */
  const ids = { REPLACE_WITH_WORKSPACE_ID: settings.workspaceId };
  for (const nb of NOTEBOOKS) {
    const id = settings.notebookIds[nb.key];
    if (nb.placeholder && id) ids[nb.placeholder] = id;
  }
  const filled = replacePlaceholders(doc, ids);

  const left = [...JSON.stringify(filled).matchAll(/REPLACE_WITH_[A-Z0-9_]+/g)].map((m) => m[0]);
  if (left.length) throw new Error(`Pipeline still has placeholders: ${[...new Set(left)].join(', ')}`);

  applyRetries(filled.properties.activities);
  if (settings.uploadRouter) {
    filled.properties.activities.push(
      notebookStep(settings, {
        key: 'uploadRouter',
        name: UPLOAD_ROUTER_ACTIVITY,
        description: 'Moves each CSV export dropped in Files/analytics_hub_uploads to the folder its load reads, recognised by its headers. Does nothing when the folder is empty.',
        timeout: '0.00:30:00',
      }),
    );
  }
  const workday = !!(settings.workday && settings.modules.orgData !== false);
  if (settings.resourceGraph) {
    filled.properties.activities.push(
      notebookStep(settings, {
        key: 'resourceGraph',
        name: RESOURCE_GRAPH_ACTIVITY,
        description: 'Reads Copilot Studio agent configuration, Power Platform environments, agent flows and Foundry resources from Azure Resource Graph, or the agent inventory flow\'s newest file in Files/arg_inventory. Writes arg_agent_config, arg_agent_detail (with each owner\'s account state from Microsoft Graph), arg_environments, arg_agent_flows, arg_foundry_resources and arg_status; what it can\'t read is recorded there, not failed.',
        timeout: '0.00:30:00',
      }),
    );
  }
  if (workday) {
    filled.properties.activities.push(
      notebookStep(settings, {
        key: 'workdayLander',
        name: WORKDAY_ACTIVITY,
        description: 'Adds the columns of the Workday export in Files/org_workday that copilot_org_data doesn\'t have. Existing columns aren\'t changed or filled in. Does nothing without an export.',
        timeout: '0.00:30:00',
      }),
    );
  }
  if (settings.access) {
    filled.properties.activities.push(
      notebookStep(settings, {
        key: 'accessScope',
        name: ACCESS_ACTIVITY,
        description: 'Org-scoped access: loads who sees what from Files/analytics_hub_access/access_scope.csv into access_scope, and rebuilds access_people from org data, so the models refresh with current scopes.',
        timeout: '0.00:20:00',
      }),
    );
  }
  if (settings.semanticModelId && !a365Usage) filled.properties.activities.push(refreshActivity(filled.properties.activities, settings));
  if (settings.modules.consumption) {
    filled.properties.activities.push(...consumptionActivities(settings));
    if (settings.coworkDataflowId) {
      filled.properties.activities.push(coworkDataflowActivity(settings));
      filled.properties.parameters[SKIP_COWORK_PARAMETER] = { type: 'Boolean', defaultValue: false };
    }
    if (settings.consumptionModelId) filled.properties.activities.push(consumptionRefreshActivity(filled.properties.activities, settings));
  }
  const transcripts = !!(settings.modules.agentEvaluator && settings.agentTranscripts);
  if (transcripts) {
    filled.properties.activities.push(agentTranscriptsActivity(settings));
    if (settings.agentEvaluatorModelId) filled.properties.activities.push(agentEvaluatorRefreshActivity(filled.properties.activities, settings));
  }
  if (settings.modules.m365Usage) {
    filled.properties.parameters.EnableM365Usage = { type: 'Boolean', defaultValue: true };
    filled.properties.parameters.M365UsageMode = { type: 'String', defaultValue: 'incremental' };
    filled.properties.parameters.M365UsageBackfillDays = { type: 'Int', defaultValue: settings.backfillDays ?? 30 };
    filled.properties.parameters.M365UsageGraphHistory = { type: 'Boolean', defaultValue: false };
    filled.properties.activities.push(...m365UsageActivities(filled.properties.activities, settings));
  } else {
    for (const name of ['M365UsageMode', 'M365UsageBackfillDays', 'M365UsageGraphHistory']) delete filled.properties.parameters[name];
  }
  const a365 = !!(settings.modules.a365Core && (settings.notebookIds.a365Core || a365Usage));
  if (a365) {
    filled.properties.activities.push(a365Activities(settings));
    filled.properties.parameters[SKIP_A365_PARAMETER] = { type: 'Boolean', defaultValue: false };
  }
  // With A365 as the usage source, its lane refreshes the main model, so it runs after every other load.
  chainLanes(filled.properties.activities, a365Usage ? [...LANE_ORDER.filter((n) => n !== A365_WRAPPER_ACTIVITY), A365_WRAPPER_ACTIVITY] : LANE_ORDER);
  agentOutputAfterLanes(filled.properties.activities);
  if (settings.dataHubModelId) filled.properties.activities.push(dataHubRefreshActivity(filled.properties.activities, settings));
  if (settings.agentMonitorModelId) filled.properties.activities.push(agentMonitorRefreshActivity(filled.properties.activities, settings));
  const status = !!settings.notebookIds.loadStatus;
  if (status) filled.properties.activities.push(statusActivity(filled.properties.activities, settings));
  applySessionTag(filled.properties.activities);

  filled.properties.description = a365Usage ? a365UsageDescription(settings, { transcripts, status }) :
    'Created by the Analytics Hub installer. The loads run in two lanes rather than all at once, so a trial or small capacity isn\'t overloaded. ' +
    'Every notebook shares one Spark session (high concurrency for pipelines must be on in the workspace\'s Spark settings). ' +
    `Lane 1 loads the audit log, then runs the Audit Log Processor${settings.semanticModelId ? ', then refreshes the semantic model' : ''}. ` +
    'Lane 2 runs the other loads one after another; a load that fails doesn\'t stop the next. ' +
    `${settings.uploadRouter ? 'Lane 2 starts by routing any CSV exports dropped in Files/analytics_hub_uploads to the loads that read them. ' : ''}` +
    `${settings.modules.consumption ? `The credit consumption loads run in lane 2${settings.consumptionModelId ? ' and refresh the consumption model when they all succeed' : ''}. ` : ''}` +
    `${transcripts ? `The Agent Evaluator reads Copilot Studio transcripts at the end of lane 2${settings.agentEvaluatorModelId ? ', then refreshes its model' : ''}. ` : ''}` +
    `${settings.modules.m365Usage ? 'M365 Usage Analytics runs after lane 1 finishes, without overlapping the core audit collector. Its independent Graph history is off on schedules; only explicitly chosen backfills enable it. ' : ''}` +
    `${a365 ? `A365 Core (preview) runs in lane 2 after org data: ${settings.a365CoreDataflowId ? 'it refreshes the Viva Insights exports Dataflow, ' : ''}builds the A365 tables${settings.a365CoreModelId ? ', then refreshes its model' : ''}${settings.a365FullModelId ? ' and the A365 dashboard model' : ''}. The installer's first load sets ${SKIP_A365_PARAMETER}=true only when the Dataflow isn't signed in yet. ` : ''}` +
    `${status ? `${STATUS_ACTIVITY} runs last: it writes each load's outcome to dbo.load_log${settings.semanticModelId ? ", refreshes the model's Load Log table" : ''} and fails the run if any load failed. ` : ''}` +
    `${settings.dataHubModelId ? 'The DataHub PowerBI model refreshes once the semantic model and lane 2 have finished. ' : ''}` +
    `${settings.agentMonitorModelId ? 'The Agent Monitor model refreshes last. ' : ''}` +
    'Once both lanes finish, and only if the processor succeeded, the Agent Output Builder writes agent_job_types and agent_output_day (EnableAgentOutput=false leaves it out); the later model refreshes wait for it. ' +
    `Each load retries up to 3 times, ${RETRY_INTERVAL_SECONDS / 60} minutes apart. ` +
    'Scheduled runs use the parameter defaults (incremental audit load, merge into the curated table). ' +
    'The first run overrides them with AuditMode=backfill and ProcessorWriteMode=overwrite. ' +
    'AuditGraphHistory=true, set by the installer only on backfill runs when chosen, reads the days the audit source does not hold from the Graph audit search. ' +
    `${settings.modules.consumption && settings.coworkDataflowId ? `The installer's first load sets ${SKIP_COWORK_PARAMETER}=true only when the Cowork Dataflow isn't signed in yet; scheduled runs keep it false and refresh the Dataflow. ` : ''}` +
    'Re-run the installer with "update" to pick up new notebook and pipeline versions.';
  return filled;
}

/**
 * The pipeline's description when A365 is the usage source: no audit load, one lane.
 * @param {PipelineSettings} settings
 * @param {{ transcripts: boolean, status: boolean }} o
 */
function a365UsageDescription(settings, o) {
  return 'Created by the DataHub App installer. A365 is the usage source, so there is no audit log load. ' +
    'The loads run one after another, so a trial or small capacity isn\'t overloaded; a load that fails doesn\'t stop the next. ' +
    'Every notebook shares one Spark session (high concurrency for pipelines must be on in the workspace\'s Spark settings). ' +
    `${settings.uploadRouter ? 'It starts by routing any CSV exports dropped in Files/analytics_hub_uploads to the loads that read them. ' : ''}` +
    `${settings.modules.consumption ? `The credit consumption loads run${settings.consumptionModelId ? ' and refresh the consumption model when they all succeed' : ''}. ` : ''}` +
    `${o.transcripts ? `The Agent Evaluator reads Copilot Studio transcripts${settings.agentEvaluatorModelId ? ', then refreshes its model' : ''}. ` : ''}` +
    `A365 Core runs last: ${settings.a365CoreDataflowId ? 'it refreshes the Viva Insights exports Dataflow, ' : ''}builds the A365 tables` +
    `${settings.semanticModelId ? ', then refreshes the main DataHub App model' : ''}${settings.a365CoreModelId ? ', the A365 Core model' : ''}${settings.a365FullModelId ? ' and the A365 dashboard model' : ''}, one at a time. ` +
    `The installer's first load sets ${SKIP_A365_PARAMETER}=true only when the Dataflow isn't signed in yet. ` +
    `${o.status ? `${STATUS_ACTIVITY} runs last: it writes each load's outcome to dbo.load_log and fails the run if any load failed. ` : ''}` +
    `Each load retries up to 3 times, ${RETRY_INTERVAL_SECONDS / 60} minutes apart. ` +
    `${settings.modules.consumption && settings.coworkDataflowId ? `The installer's first load sets ${SKIP_COWORK_PARAMETER}=true only when the Cowork Dataflow isn't signed in yet; scheduled runs keep it false and refresh the Dataflow. ` : ''}` +
    'Re-run the installer with "update" to pick up new notebook and pipeline versions.';
}

/**
 * Fixes the audit load's window size and budget, lengthens the timeouts the profile names, and sets the
 * Agent 365 registry load's budget and retries. Runs before `applyRetries`, which reads the timeouts
 * and leaves the registry load's retries alone.
 * @param {any[]} activities
 * @param {ScaleProfile} profile
 */
function applyScale(activities, profile) {
  const audit = findActivity(activities, 'Run_Audit_Log_Ingester');
  if (audit) for (const [name, value] of Object.entries(profile.audit)) audit.typeProperties.parameters[name] = { value, type: 'int' };
  for (const [name, timeout] of Object.entries(profile.timeouts)) {
    const activity = findActivity(activities, name);
    if (activity) activity.policy = { ...activity.policy, timeout };
  }
  const registry = profile.registry && findActivity(activities, AGENT365_REGISTRY);
  if (registry && profile.registry) {
    registry.typeProperties.parameters = { ...registry.typeProperties.parameters, TIME_BUDGET_MIN: { value: profile.registry.budget, type: 'int' } };
    registry.policy = { ...registry.policy, retry: profile.registry.retry };
  }
}

/**
 * Depth-first search, including activities nested in IfCondition branches.
 * @param {any[]} activities
 * @param {string} name
 * @returns {any}
 */
export function findActivity(activities, name) {
  for (const a of activities) {
    if (a.name === name) return a;
    const nested = [...(a.typeProperties?.ifTrueActivities ?? []), ...(a.typeProperties?.ifFalseActivities ?? [])];
    const hit = nested.length ? findActivity(nested, name) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

/**
 * @param {any} value
 * @param {Record<string, string>} ids
 * @returns {any}
 */
function replacePlaceholders(value, ids) {
  if (typeof value === 'string') return Object.prototype.hasOwnProperty.call(ids, value) ? ids[value] : value;
  if (Array.isArray(value)) return value.map((v) => replacePlaceholders(v, ids));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replacePlaceholders(v, ids)]));
  }
  return value;
}

/**
 * Parameters for the first run: a backfill that rebuilds the curated table.
 * @param {number} days
 * @param {boolean} [graphHistory]  Read the days the audit source doesn't hold from the Graph audit search.
 */
export function firstRunParameters(days, graphHistory = false) {
  return { AuditMode: 'backfill', BackfillDays: days, ProcessorWriteMode: 'overwrite', ...(graphHistory ? { AuditGraphHistory: true } : {}) };
}
