import type { WidgetProps } from '../../widget-props';
import type { ContextPlace, LocalSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useMcpApp } from '../../hooks/useMcpApp';
import { useMcpSearchPagination } from '../../hooks/useMcpSearchPagination';
import LocalSearchApp from './LocalSearchApp';

const APP_INFO = { name: 'Brave Local Search', version: '1.0.0' };

export default function LocalMcpAppMode() {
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
  const [contextPlaces, setContextPlaces] = useState<ContextPlace[]>([]);
  const { currentResult, isLoading, loadPage } = useMcpSearchPagination(
    toolInputs,
    toolResult,
    callServerTool,
  );
  const currentData = (currentResult?._meta?.structuredContent ??
    currentResult?.structuredContent) as LocalSearchData | undefined;

  const justification = toolInputs?.justification;

  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      await loadPage({
        name: TOOL_NAMES.local,
        arguments: {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
        },
      });
    },
    [currentData, justification, loadPage],
  );

  const handleContextChange = useCallback(
    (places: ContextPlace[]) => {
      if (!app) return;
      setContextPlaces(places);

      app
        .updateModelContext({
          content: [{ type: 'text', text: `Selected places\n${JSON.stringify(places)}` }],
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
    <LocalSearchApp
      {...props}
      onLoadPage={handleLoadPage}
      isLoading={isLoading}
      isInitialLoading={isInitialLoading}
      loadingQuery={loadingQuery}
      contextPlaces={contextPlaces}
      onContextChange={handleContextChange}
    />
  );
}
