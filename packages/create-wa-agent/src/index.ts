export {
  AGENT_ROLES,
  CreateWaAgentError,
  DEFAULT_AGENT_PORT,
  DEFAULT_AGENT_ROLE,
  MAX_AGENT_NAME_LENGTH,
  MAX_AGENT_PORT,
  MIN_AGENT_PORT,
  NOTIFICATION_SINKS,
  defaultSinkForRole,
  renderStarterFiles,
  validateAgentName,
  validateAgentPort,
  validateAgentRole,
  validateNotificationSink,
  type AgentRole,
  type CreateWaAgentErrorCode,
  type GeneratedFile,
  type NotificationSink,
  type TemplateRenderOptions,
} from './templates.js';

export {
  scaffoldAgent,
  type ScaffoldAgentOptions,
  type ScaffoldAgentResult,
} from './scaffold.js';

export {
  parseCliArgs,
  runCli,
  usageText,
  type CliIo,
  type ParsedCreateWaAgentArgs,
  type ParsedHelpArgs,
  type ParsedScaffoldArgs,
} from './cli.js';
