// @ts-check
/** Loads the notebooks and pipeline template from a ValueLens checkout. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { a365UsageOn, NOTEBOOKS, NOTEBOOKS_DIR, SETUP_DIR } from './catalog.js';
import { loadAsk } from './transform/data-agent.js';
import { A365_APP_TEMPLATE, A365_CORE_MODEL, A365_FULL_TEMPLATE, AGENT_EVALUATOR_TEMPLATE, AGENT_MONITOR_MODEL, AGENT_MONITOR_REPORT, CONSUMPTION_TEMPLATE, DATAHUB_TEMPLATE, M365_USAGE_TEMPLATE, MODEL_TEMPLATE } from './transform/model.js';

/** The source folder: the repo root when the installer runs from a checkout, `f` in the exe. */
export const DEFAULT_SOURCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PIPELINE_TEMPLATE = join(SETUP_DIR, 'pipelines', 'CopilotAdoptionPipeline.DataPipeline', 'pipeline-content.json');
/** The ValueLens web app, inside the source folder. */
export const APP_DIR = 'app';
/** The optional extra apps the installer download ships already built: Consumption Central and Agent Monitor. */
export const CC_APP_DIR = join('x', 'cc');
export const AM_APP_DIR = join('x', 'am');

/**
 * @typedef {object} Sources
 * @property {string} dir
 * @property {Record<import('./catalog.js').NotebookKey, import('./transform/notebook.js').Notebook>} notebooks
 * @property {any} pipeline
 * @property {string} [modelFile]  `ValueLens - Fabric.pbit`, read only when the semantic model is deployed.
 * @property {string} [consumptionModelFile]  `Consumption Central - Fabric.pbit`, for the credit consumption model.
 * @property {string} [agentEvaluatorModelFile]  `Agent Evaluator.pbit`, for the Agent Evaluator model.
 * @property {string} [m365UsageModelFile] The separate Fabric M365 Usage Analytics template.
 * @property {string} [a365CoreModelFile] The generated A365 Core model.bim (preview).
 * @property {string} [a365FullModelFile] The main DataHub App template on the A365 Core tables (preview).
 * @property {string} [a365AppModelFile] The main model on the A365 tables, used when A365 is the usage source.
 * @property {string} [dataHubModelFile] The DataHub PowerBI report's template.
 * @property {string} [agentMonitorModelFile] The Agent Monitor model.bim.
 * @property {string} [agentMonitorReportDir] The Agent Monitor PBIR report folder.
 * @property {string} [appDir]  The web app's source, when this checkout has it.
 * @property {string} [ccAppDir]  The Consumption Central Fabric App, prebuilt. Only in the installer download.
 * @property {string} [amAppDir]  The Agent Monitor app (dist and its managed apps CLI). Only in the installer download.
 * @property {import('./transform/data-agent.js').Ask} [ask]  The app's Ask catalogue and its queries, for the Fabric data agent.
 */

/**
 * @param {string} [dir]  The root of the DataHub App checkout.
 * @returns {Sources}
 */
export function loadSources(dir = DEFAULT_SOURCE_DIR) {
  const root = resolve(dir);
  const pipelineFile = join(root, PIPELINE_TEMPLATE);
  if (!existsSync(pipelineFile)) {
    throw new Error(`No pipeline template at ${pipelineFile}. Point --source at the root of the repo.`);
  }
  /** @type {any} */
  const notebooks = {};
  for (const nb of NOTEBOOKS) {
    const file = join(root, nb.dir ?? NOTEBOOKS_DIR, nb.file);
    if (!existsSync(file)) throw new Error(`Missing notebook ${file}.`);
    notebooks[nb.key] = readJson(file);
  }
  const modelFile = join(root, MODEL_TEMPLATE);
  const consumptionModelFile = join(root, CONSUMPTION_TEMPLATE);
  const agentEvaluatorModelFile = join(root, AGENT_EVALUATOR_TEMPLATE);
  const m365UsageModelFile = join(root, M365_USAGE_TEMPLATE);
  const a365CoreModelFile = join(root, A365_CORE_MODEL);
  const a365FullModelFile = join(root, A365_FULL_TEMPLATE);
  const a365AppModelFile = join(root, A365_APP_TEMPLATE);
  const dataHubModelFile = join(root, DATAHUB_TEMPLATE);
  const agentMonitorModelFile = join(root, AGENT_MONITOR_MODEL);
  const agentMonitorReportDir = join(root, AGENT_MONITOR_REPORT);
  const appDir = resolve(root, APP_DIR);
  const ccAppDir = join(root, CC_APP_DIR);
  const amAppDir = join(root, AM_APP_DIR);
  return {
    dir: root,
    notebooks,
    pipeline: readJson(pipelineFile),
    modelFile: existsSync(modelFile) ? modelFile : undefined,
    consumptionModelFile: existsSync(consumptionModelFile) ? consumptionModelFile : undefined,
    agentEvaluatorModelFile: existsSync(agentEvaluatorModelFile) ? agentEvaluatorModelFile : undefined,
    m365UsageModelFile: existsSync(m365UsageModelFile) ? m365UsageModelFile : undefined,
    a365CoreModelFile: existsSync(a365CoreModelFile) ? a365CoreModelFile : undefined,
    a365FullModelFile: existsSync(a365FullModelFile) ? a365FullModelFile : undefined,
    a365AppModelFile: existsSync(a365AppModelFile) ? a365AppModelFile : undefined,
    dataHubModelFile: existsSync(dataHubModelFile) ? dataHubModelFile : undefined,
    agentMonitorModelFile: existsSync(agentMonitorModelFile) ? agentMonitorModelFile : undefined,
    agentMonitorReportDir: existsSync(join(agentMonitorReportDir, 'definition', 'report.json')) ? agentMonitorReportDir : undefined,
    appDir: existsSync(join(appDir, 'rayfin', 'rayfin.yml')) ? appDir : undefined,
    ccAppDir: existsSync(join(ccAppDir, 'rayfin', 'rayfin.yml')) ? ccAppDir : undefined,
    amAppDir: existsSync(join(amAppDir, 'dist', 'index.html')) ? amAppDir : undefined,
    ask: loadAsk(root),
  };
}

/**
 * The main model's template: the A365 app model when A365 is the usage source, otherwise ValueLens.
 * @param {import('./config.js').InstallConfig} config
 * @param {Pick<Sources, 'modelFile' | 'a365AppModelFile'>} sources
 */
export const mainModelFile = (config, sources) => (a365UsageOn(config) ? sources.a365AppModelFile : sources.modelFile);

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${/** @type {Error} */ (err).message}`);
  }
}
