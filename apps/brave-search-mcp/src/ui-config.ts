import type { CallToolResult, StandardSchemaWithJSON } from '@modelcontextprotocol/server';

export const CHATGPT_MIME_TYPE = 'text/html+skybridge';
// A new resource URI lets hosts fetch updated widget HTML after an extension reinstall.
export const MCP_APP_RESOURCE_FILENAME = 'mcp-app-v3.html';
export const OPENAI_CDN_RESOURCE_DOMAIN = 'https://cdn.openai.com';
export const OPENAI_WIDGET_DOMAIN = 'mc-brave-search-mcp';

export interface ResourceCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

export interface OpenAIWidgetCsp {
  connect_domains?: string[];
  resource_domains?: string[];
  redirect_domains?: string[];
  frame_domains?: string[];
}

export interface UiToolSpecConfig {
  mcpAppResourceUri: string;
  chatgptResourceUri: string;
  title: string;
  mcpApp: {
    description: string;
    bundlePath: string;
    csp?: ResourceCsp;
  };
  chatgptWidget: {
    registrationName: string;
    description: string;
    bundlePath: string;
    csp?: OpenAIWidgetCsp;
  };
  toolMeta: {
    invokingText: string;
    invokedText: string;
    widgetAccessible?: true;
  };
}

export interface UiSearchToolTarget {
  name: string;
  description: string;
  inputSchema: StandardSchemaWithJSON;
  execute: (input: never) => Promise<CallToolResult>;
  uiSpec?: UiToolSpecConfig;
}
