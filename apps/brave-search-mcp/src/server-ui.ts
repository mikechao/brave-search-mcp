import type { McpServer, ReadResourceResult, ServerContext } from '@modelcontextprotocol/server';
import type { BraveImageSearchTool } from './tools/BraveImageSearchTool.js';
import type { BraveLocalSearchTool } from './tools/BraveLocalSearchTool.js';
import type { BraveNewsSearchTool } from './tools/BraveNewsSearchTool.js';
import type { BraveVideoSearchTool } from './tools/BraveVideoSearchTool.js';
import type { BraveWebSearchTool } from './tools/BraveWebSearchTool.js';
import type {
  OpenAIWidgetCsp,
  ResourceCsp,
  UiSearchToolTarget,
  UiToolSpecConfig,
} from './ui-config.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { withMcpLogger } from './mcp-logging.js';
import { CHATGPT_MIME_TYPE, OPENAI_WIDGET_DOMAIN } from './ui-config.js';

export type UiBundleReader = (bundlePath: string) => Promise<string>;

interface UiSearchTools {
  image: BraveImageSearchTool;
  web: BraveWebSearchTool;
  local: BraveLocalSearchTool;
  news: BraveNewsSearchTool;
  video: BraveVideoSearchTool;
}

interface RegisterUiSearchToolsOptions {
  server: McpServer;
  readUiBundle: UiBundleReader;
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    openWorldHint: true;
  };
  tools: UiSearchTools;
}

interface LoadUiBundleOptions {
  readUiBundle: UiBundleReader;
  resourceUri: string;
  mimeType: string;
  bundlePath: string;
  context: ServerContext;
  csp?: ResourceCsp;
  openaiWidgetCsp?: OpenAIWidgetCsp;
  openaiWidgetDomain?: string;
}

interface RegisterUiResourceOptions {
  server: McpServer;
  readUiBundle: UiBundleReader;
  resourceUri: string;
  description: string;
  bundlePath: string;
}

interface RegisterMcpAppResourceOptions extends RegisterUiResourceOptions {
  csp?: ResourceCsp;
}

interface RegisterChatgptWidgetResourceOptions extends RegisterUiResourceOptions {
  registrationName: string;
  csp?: OpenAIWidgetCsp;
}

type ReadOnlyToolAnnotations = RegisterUiSearchToolsOptions['annotations'];

function buildResourceMeta({
  csp,
  openaiWidgetCsp,
  openaiWidgetDomain,
}: Pick<LoadUiBundleOptions, 'csp' | 'openaiWidgetCsp' | 'openaiWidgetDomain'>):
  | Record<string, unknown>
  | undefined {
  const meta: Record<string, unknown> = {};

  if (csp) meta.ui = { csp };

  if (openaiWidgetCsp) meta['openai/widgetCSP'] = openaiWidgetCsp;

  if (openaiWidgetDomain) meta['openai/widgetDomain'] = openaiWidgetDomain;

  return Object.keys(meta).length > 0 ? meta : undefined;
}

async function loadUiBundle({
  readUiBundle,
  resourceUri,
  mimeType,
  bundlePath,
  context,
  csp,
  openaiWidgetCsp,
  openaiWidgetDomain,
}: LoadUiBundleOptions): Promise<ReadResourceResult> {
  try {
    const html = await readUiBundle(bundlePath);
    const meta = buildResourceMeta({
      csp,
      openaiWidgetCsp,
      openaiWidgetDomain,
    });

    return {
      contents: [
        {
          uri: resourceUri,
          mimeType,
          text: html,
          ...(meta && { _meta: meta }),
        },
      ],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await context.mcpReq
      .log('warning', `UI bundle missing at ${bundlePath}: ${message}`)
      .catch(() => {});
    return {
      contents: [
        {
          uri: resourceUri,
          mimeType,
          text: `<!doctype html><html><body><pre>Missing UI bundle at ${bundlePath}: ${message}</pre></body></html>`,
        },
      ],
    };
  }
}

function registerMcpAppResource({
  server,
  readUiBundle,
  resourceUri,
  description,
  bundlePath,
  csp,
}: RegisterMcpAppResourceOptions): void {
  registerAppResource(
    server,
    resourceUri,
    resourceUri,
    { mimeType: RESOURCE_MIME_TYPE, description },
    async (_uri, context): Promise<ReadResourceResult> => {
      return loadUiBundle({
        readUiBundle,
        resourceUri,
        mimeType: RESOURCE_MIME_TYPE,
        bundlePath,
        csp,
        context,
      });
    },
  );
}

function registerChatgptWidgetResource({
  server,
  readUiBundle,
  registrationName,
  resourceUri,
  description,
  bundlePath,
  csp,
}: RegisterChatgptWidgetResourceOptions): void {
  server.registerResource(
    registrationName,
    resourceUri,
    { mimeType: CHATGPT_MIME_TYPE, description },
    async (_uri, context): Promise<ReadResourceResult> => {
      return loadUiBundle({
        readUiBundle,
        resourceUri,
        mimeType: CHATGPT_MIME_TYPE,
        bundlePath,
        openaiWidgetCsp: csp,
        openaiWidgetDomain: OPENAI_WIDGET_DOMAIN,
        context,
      });
    },
  );
}

function buildToolMeta({
  mcpAppResourceUri,
  chatgptResourceUri,
  toolMeta,
}: {
  mcpAppResourceUri: string;
  chatgptResourceUri: string;
  toolMeta: UiToolSpecConfig['toolMeta'];
}): Record<string, unknown> {
  return {
    ui: { resourceUri: mcpAppResourceUri },
    'openai/outputTemplate': chatgptResourceUri,
    'openai/toolInvocation/invoking': toolMeta.invokingText,
    'openai/toolInvocation/invoked': toolMeta.invokedText,
    ...(toolMeta.widgetAccessible ? { 'openai/widgetAccessible': true } : {}),
  };
}

function registerUiTool({
  server,
  annotations,
  tool,
  uiSpec,
}: {
  server: McpServer;
  annotations: ReadOnlyToolAnnotations;
  tool: UiSearchToolTarget;
  uiSpec: UiToolSpecConfig;
}): void {
  registerAppTool(
    server,
    tool.name,
    {
      title: uiSpec.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations,
      _meta: buildToolMeta({
        mcpAppResourceUri: uiSpec.mcpAppResourceUri,
        chatgptResourceUri: uiSpec.chatgptResourceUri,
        toolMeta: uiSpec.toolMeta,
      }),
    },
    (input, context) => withMcpLogger(context, () => tool.execute(input as never)),
  );
}

export function registerUiSearchTools({
  server,
  readUiBundle,
  annotations,
  tools,
}: RegisterUiSearchToolsOptions): void {
  for (const tool of Object.values(tools)) {
    const toolTarget = tool as UiSearchToolTarget;
    const uSpec = toolTarget.uiSpec;
    if (!uSpec) continue;

    registerMcpAppResource({
      server,
      readUiBundle,
      resourceUri: uSpec.mcpAppResourceUri,
      description: uSpec.mcpApp.description,
      bundlePath: uSpec.mcpApp.bundlePath,
      csp: uSpec.mcpApp.csp,
    });

    registerChatgptWidgetResource({
      server,
      readUiBundle,
      registrationName: uSpec.chatgptWidget.registrationName,
      resourceUri: uSpec.chatgptResourceUri,
      description: uSpec.chatgptWidget.description,
      bundlePath: uSpec.chatgptWidget.bundlePath,
      csp: uSpec.chatgptWidget.csp,
    });

    registerUiTool({
      server,
      annotations,
      tool: toolTarget,
      uiSpec: uSpec,
    });
  }
}
