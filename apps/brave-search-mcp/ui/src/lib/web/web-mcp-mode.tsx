import type { WidgetProps } from '../../widget-props';
import type { ContextResult, WebSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useMcpApp } from '../../hooks/useMcpApp';
import { useMcpSearchPagination } from '../../hooks/useMcpSearchPagination';
import { stripHtml } from '../shared/sanitize';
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
  const [contextResults, setContextResults] = useState<ContextResult[]>([]);
  const { currentResult, isLoading, loadPage } = useMcpSearchPagination(
    toolInputs,
    toolResult,
    callServerTool,
  );
  const currentData = (currentResult?._meta?.structuredContent ??
    currentResult?.structuredContent) as WebSearchData | undefined;

  const justification = toolInputs?.justification;
  const freshness = toolInputs?.freshness;

  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      await loadPage({
        name: TOOL_NAMES.web,
        arguments: {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
          ...(typeof freshness === 'string' ? { freshness } : {}),
        },
      });
    },
    [currentData, freshness, justification, loadPage],
  );

  const handleContextChange = useCallback(
    (results: ContextResult[]) => {
      if (!app) return;
      setContextResults(results);

      const selectedResults = results.map(result => ({
        ...result,
        title: stripHtml(result.title),
        description: stripHtml(result.description),
      }));
      app
        .updateModelContext({
          content: [
            { type: 'text', text: `Selected web results\n${JSON.stringify(selectedResults)}` },
          ],
        })
        .catch(err => console.error('Failed to update model context:', err));
    },
    [app],
  );

  if (error) {
    return (
      <div className="error">
        Error:
        {error.message}
      </div>
    );
  }
  if (!app) return <div className="loading">Connecting...</div>;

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
      contextResults={contextResults}
      onContextChange={handleContextChange}
    />
  );
}
