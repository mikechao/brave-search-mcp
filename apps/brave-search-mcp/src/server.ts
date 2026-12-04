import type { CallToolResult, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { FeatureConfig } from './config-loader.js';
import type { UiBundleReader } from './server-ui.js';
import type { LocalWebFallbackExecutor, ToolInterceptor } from './tools/tool-helpers.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { BraveSearch } from 'brave-search';
import packageJson from '../package.json' with { type: 'json' };
import { createDefaultFeatureConfig } from './config-loader.js';
import { logMcpMessage, withMcpLogger } from './mcp-logging.js';
import { registerUiSearchTools } from './server-ui.js';
import { AuditLoggingInterceptor } from './tools/AuditLoggingInterceptor.js';
import { BraveImageSearchTool } from './tools/BraveImageSearchTool.js';
import { BraveLLMContextSearchTool } from './tools/BraveLLMContextSearchTool.js';
import { BraveLocalSearchTool } from './tools/BraveLocalSearchTool.js';
import { BraveNewsSearchTool } from './tools/BraveNewsSearchTool.js';
import { BraveVideoSearchTool } from './tools/BraveVideoSearchTool.js';
import { BraveWebSearchTool } from './tools/BraveWebSearchTool.js';
import { buildToolErrorResult, executeTool } from './tools/tool-helpers.js';
import { UsageGuardrailInterceptor } from './tools/UsageGuardrailInterceptor.js';

const DIST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const { version: SERVER_VERSION } = packageJson;

const readLocalUiBundle: UiBundleReader = bundlePath =>
  readFile(path.join(DIST_DIR, 'ui', bundlePath), 'utf-8');

const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
} as const;

interface StandardToolRegistrationTarget {
  name: string;
  description: string;
  inputSchema: StandardSchemaWithJSON;
  outputSchema: StandardSchemaWithJSON;
  execute: (input: never) => Promise<CallToolResult>;
}

interface ServerTools {
  image: BraveImageSearchTool;
  web: BraveWebSearchTool;
  local: BraveLocalSearchTool;
  news: BraveNewsSearchTool;
  video: BraveVideoSearchTool;
  llmContext: BraveLLMContextSearchTool;
}

export class BraveMcpServer {
  private server: McpServer;
  private tools: ServerTools;
  private featureConfig: FeatureConfig;

  /**
   * Creates a new BraveMcpServer instance.
   * @param braveSearchApiKey - The API key for Brave Search API
   * @param isUI - Whether to enable UI mode with widget resources
   * @param braveSearchInstance - Optional BraveSearch instance for dependency injection (useful for testing)
   */
  constructor(
    braveSearchApiKey: string,
    isUI: boolean = false,
    braveSearchInstance?: BraveSearch,
    featureConfig: FeatureConfig = createDefaultFeatureConfig(),
    readUiBundle: UiBundleReader = readLocalUiBundle,
  ) {
    this.server = new McpServer(
      {
        name: 'Brave Search MCP Server',
        description:
          'A server that provides tools for searching the web, images, videos, and local businesses using the Brave Search API.',
        version: SERVER_VERSION,
      },
      {
        capabilities: {
          tools: {},
          logging: {},
        },
      },
    );

    const braveSearch = braveSearchInstance ?? new BraveSearch(braveSearchApiKey);
    this.featureConfig = featureConfig;
    const log = logMcpMessage;
    const activeInterceptors = this.buildInterceptors();

    // Keep tool creation inline so the server's main wiring stays easy to scan.
    const image = new BraveImageSearchTool(log, braveSearch, isUI, activeInterceptors);
    const web = new BraveWebSearchTool(log, braveSearch, isUI, activeInterceptors);
    const executeWebFallback: LocalWebFallbackExecutor = input =>
      executeTool({
        toolName: web.name,
        input,
        executeCore: value => web.executeCore(value),
        buildErrorResult: (_value, error) => buildToolErrorResult(web.name, error),
        interceptors: activeInterceptors,
        isFallback: true,
      });
    const local = new BraveLocalSearchTool(
      log,
      braveSearch,
      executeWebFallback,
      isUI,
      activeInterceptors,
    );
    const news = new BraveNewsSearchTool(log, braveSearch, isUI, activeInterceptors);
    const video = new BraveVideoSearchTool(log, braveSearch, isUI, activeInterceptors);
    const llmContext = new BraveLLMContextSearchTool(log, braveSearch, isUI, activeInterceptors);

    this.tools = {
      image,
      web,
      local,
      news,
      video,
      llmContext,
    };

    this.registerConfiguredTools(isUI, readUiBundle);
  }

  private buildInterceptors(): readonly ToolInterceptor[] {
    // Check request limits before justification. The audit hook still records rate-limited calls.
    const interceptors: ToolInterceptor[] = [];
    const requestLimit = this.featureConfig.guardrail.requestLimit;
    if (requestLimit !== undefined) {
      interceptors.push(
        new UsageGuardrailInterceptor({
          requestLimit,
          windowMs: this.featureConfig.guardrail.windowSeconds * 1000,
          cooldownMs: this.featureConfig.guardrail.cooldownSeconds * 1000,
        }),
      );
    }
    const auditLoggingEnabled = this.featureConfig.audit.enabled;
    const logRawInputs = this.featureConfig.audit.logRaw;
    const requireJustification = this.featureConfig.guardrail.requireJustification;
    if (auditLoggingEnabled || requireJustification) {
      interceptors.push(
        new AuditLoggingInterceptor({
          auditLoggingEnabled,
          logRawInputs,
          requireJustification,
        }),
      );
    }
    return interceptors;
  }

  private registerConfiguredTools(isUI: boolean, readUiBundle: UiBundleReader): void {
    if (isUI) {
      registerUiSearchTools({
        server: this.server,
        readUiBundle,
        annotations: READ_ONLY_TOOL_ANNOTATIONS,
        tools: {
          image: this.tools.image,
          web: this.tools.web,
          local: this.tools.local,
          news: this.tools.news,
          video: this.tools.video,
        },
      });

      this.registerStandardTool(this.tools.llmContext);
      return;
    }

    for (const tool of this.getStandardTools()) this.registerStandardTool(tool);
  }

  private getStandardTools(): StandardToolRegistrationTarget[] {
    return [
      this.tools.image,
      this.tools.web,
      this.tools.local,
      this.tools.news,
      this.tools.video,
      this.tools.llmContext,
    ];
  }

  private registerStandardTool(tool: StandardToolRegistrationTarget): void {
    this.server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: READ_ONLY_TOOL_ANNOTATIONS,
      },
      (input, context) => withMcpLogger(context, () => tool.execute(input as never)),
    );
  }

  public get serverInstance(): McpServer {
    return this.server;
  }
}
