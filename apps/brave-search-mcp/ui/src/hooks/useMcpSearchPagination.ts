import type { ToolResult, WidgetProps } from '../widget-props';
import { useCallback, useState } from 'react';

type CallServerTool = NonNullable<WidgetProps['callServerTool']>;

interface PaginationState {
  search: { inputs: WidgetProps['toolInputs']; result: ToolResult | null };
  page?: ToolResult;
  isLoading?: boolean;
  awaitingResult?: boolean;
}

export function useMcpSearchPagination(
  toolInputs: WidgetProps['toolInputs'],
  toolResult: ToolResult | null,
  callServerTool: CallServerTool,
) {
  const [pagination, setPagination] = useState<PaginationState>(() => ({
    search: { inputs: toolInputs, result: toolResult },
  }));
  const { search } = pagination;
  // A fresh host invocation can reuse the query, and its input can arrive before its result.
  if (search.inputs !== toolInputs || search.result !== toolResult) {
    setPagination({
      search: { inputs: toolInputs, result: toolResult },
      awaitingResult: search.result === toolResult,
    });
  }

  const loadPage = useCallback(
    async (request: Parameters<CallServerTool>[0]) => {
      setPagination(current =>
        current.search === search ? { ...current, isLoading: true } : current,
      );
      try {
        const page = await callServerTool(request);
        setPagination(current => (current.search === search ? { ...current, page } : current));
      } catch (error) {
        console.error('Failed to load page:', error);
      } finally {
        setPagination(current =>
          current.search === search ? { ...current, isLoading: false } : current,
        );
      }
    },
    [callServerTool, search],
  );

  return {
    currentResult: pagination.awaitingResult ? null : (pagination.page ?? toolResult),
    isLoading: pagination.isLoading ?? false,
    loadPage,
  };
}
