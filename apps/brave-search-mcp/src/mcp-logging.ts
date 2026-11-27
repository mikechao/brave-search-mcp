import type { ServerContext } from '@modelcontextprotocol/server';
import type { ToolLogger } from './tools/tool-helpers.js';
import { AsyncLocalStorage } from 'node:async_hooks';

const requestLogger = new AsyncLocalStorage<ToolLogger>();

export const logMcpMessage: ToolLogger = (message, level) => {
  requestLogger.getStore()?.(message, level);
};

export function withMcpLogger<T>(context: ServerContext, fn: () => T): T {
  return requestLogger.run((message, level = 'info') => {
    void context.mcpReq.log(level, message).catch(() => {});
  }, fn);
}
