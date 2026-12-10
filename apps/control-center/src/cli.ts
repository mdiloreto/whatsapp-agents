#!/usr/bin/env node
import pino from 'pino';
import { parseDomainMcpTargetsEnv } from './domain-mcp-overview.js';
import {
  DEFAULT_CONTROL_CENTER_HOST,
  DEFAULT_CONTROL_CENTER_PORT,
  DEFAULT_OWNER_BRIDGE_URL,
} from './security.js';
import { createControlCenterServer } from './server.js';

async function main(): Promise<void> {
  const host = process.env.CONTROL_CENTER_HOST ?? DEFAULT_CONTROL_CENTER_HOST;
  const rawPort = process.env.CONTROL_CENTER_PORT;
  const port = rawPort !== undefined && rawPort.trim() !== ''
    ? Number(rawPort)
    : DEFAULT_CONTROL_CENTER_PORT;
  const bridgeUrl = process.env.OWNER_BRIDGE_URL ?? DEFAULT_OWNER_BRIDGE_URL;
  const domainMcpTargets = parseDomainMcpTargetsEnv(process.env.CONTROL_CENTER_DOMAIN_MCPS);

  const logger = pino({
    level: process.env.LOG_LEVEL ?? 'info',
  });

  const server = createControlCenterServer({
    host,
    port,
    bridgeUrl,
    domainMcpTargets,
    logger,
  });

  const started = await server.start();
  logger.info(
    {
      url: started.url,
      bridgeUrl,
      domainMcpCount: domainMcpTargets.length,
    },
    'WhatsApp Agents Control Center listening on loopback',
  );

  const shutdown = (): void => {
    void server.bridgeClient
      .revokeSession()
      .catch(() => undefined)
      .finally(() => {
        void server.stop().finally(() => {
          process.exit(0);
        });
      });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[control-center] Startup failed: ${message}`);
  process.exit(1);
});
