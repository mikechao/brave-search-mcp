import type { ToolResult, WidgetProps } from '../../widget-props';
import type { WebSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useMcpApp } from '../../hooks/useMcpApp';
import WebSearchApp from './WebSearchApp';

const APP_INFO = { name: 'Brave Web Search', version: '1.0.0' };

export default function WebMcpAppMode() {
  const {
    app,
    error,
    toolInputs,
    toolInputsPartial,
    toolResult,
    hostContext,
    callServerTool,
    sendMessage,
    openLink,
    sendLog,
    requestDisplayMode,
  } = useMcpApp({ appInfo: APP_INFO });
  const [pagedToolResult, setPagedToolResult] = useState<ToolResult | null>(null);
  const [pagedQuery, setPagedQuery] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const currentQuery = (toolInputs?.query as string) ?? null;
  const currentResult = pagedToolResult && pagedQuery === currentQuery
    ? pagedToolResult
    : toolResult;
  const currentData = (currentResult?._meta?.structuredContent ?? currentResult?.structuredContent) as WebSearchData | undefined;

  const justification = toolInputs?.justification;
  const freshness = toolInputs?.freshness;

  const handleLoadPage = useCallback(async (offset: number) => {
    if (!currentData)
      return;

    setIsLoading(true);
    try {
      const result = await callServerTool({
        name: TOOL_NAMES.web,
        arguments: {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
          ...(typeof freshness === 'string' ? { freshness } : {}),
        },
      });
      setPagedToolResult(result as ToolResult);
      setPagedQuery(currentData.query);
    }
    catch (err) {
      console.error('Failed to load page:', err);
    }
    finally {
      setIsLoading(false);
    }
  }, [callServerTool, currentData, freshness, justification]);

  if (error) {
    return (
      <div className="error">
        Error:
        {error.message}
      </div>
    );
  }
  if (!app)
    return <div className="loading">Connecting...</div>;

  const props: WidgetProps = {
    toolInputs,
    toolInputsPartial,
    toolResult: currentResult,
    hostContext,
    callServerTool,
    sendMessage,
    openLink,
    sendLog,
    displayMode: hostContext?.displayMode,
    requestDisplayMode,
  };

  // Derive initial loading state: tool invoked but no result yet
  const isInitialLoading = toolInputs !== null && !currentResult;
  const loadingQuery = (toolInputs?.query as string) ?? undefined;

  return (
    <WebSearchApp
      {...props}
      onLoadPage={handleLoadPage}
      isLoading={isLoading}
      isInitialLoading={isInitialLoading}
      loadingQuery={loadingQuery}
    />
  );
}
