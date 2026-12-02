import type { DisplayMode, ToolResult } from '../../widget-props';
import type { ContextVideo, VideoSearchData } from './types';
import type { VideoSearchAppProps } from './VideoSearchApp';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useMcpApp } from '../../hooks/useMcpApp';
import VideoSearchApp from './VideoSearchApp';

interface VideoToolInput extends Record<string, unknown> {
  query?: string;
  count?: number;
  offset?: number;
}

interface PaginationState {
  search: { inputs: VideoToolInput | null; result: ToolResult | null };
  page?: ToolResult;
  error?: string;
  isLoading?: boolean;
  awaitingResult?: boolean;
}

const APP_INFO = { name: 'Brave Video Search', version: '1.0.0' };
const APP_CAPABILITIES = {
  availableDisplayModes: ['inline', 'fullscreen', 'pip'] as DisplayMode[],
};

function getStructuredContent(result: ToolResult | null): VideoSearchData | null {
  const content = (result?._meta?.structuredContent ?? result?.structuredContent) as
    | VideoSearchData
    | undefined;
  return content ?? null;
}

export default function VideoMcpAppMode() {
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
  } = useMcpApp<VideoToolInput>({ appInfo: APP_INFO, capabilities: APP_CAPABILITIES });
  const [pagination, setPagination] = useState<PaginationState>(() => ({
    search: { inputs: toolInputs, result: toolResult },
  }));
  const [contextVideos, setContextVideos] = useState<ContextVideo[]>([]);
  const { search } = pagination;
  if (search.inputs !== toolInputs || search.result !== toolResult) {
    setPagination({
      search: { inputs: toolInputs, result: toolResult },
      awaitingResult: search.result === toolResult,
    });
  }
  const currentQuery = toolInputs?.query ?? null;
  const hostData = getStructuredContent(toolResult);
  const currentResult = pagination.awaitingResult
    ? null
    : (pagination.page ??
      (currentQuery === null || hostData?.query === currentQuery ? toolResult : null));
  const currentData = getStructuredContent(currentResult);

  const justification = toolInputs?.justification;
  const freshness = toolInputs?.freshness;

  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setPagination(current =>
        current.search === search ? { ...current, error: undefined, isLoading: true } : current,
      );
      try {
        const result = await callServerTool({
          name: TOOL_NAMES.video,
          arguments: {
            query: currentData.query,
            count: currentData.pageSize ?? currentData.count ?? 10,
            offset,
            ...(typeof justification === 'string' ? { justification } : {}),
            ...(typeof freshness === 'string' ? { freshness } : {}),
          },
        });
        const page = getStructuredContent(result);
        if (result.isError || !page || page.error) {
          const message = page?.error || result.content.find(block => block.type === 'text')?.text;
          throw new Error(message || 'The search did not return a video page.');
        }
        setPagination(current =>
          current.search === search ? { ...current, page: result, isLoading: false } : current,
        );
      } catch (err) {
        console.error('Failed to load page:', err);
        const message = err instanceof Error ? err.message : String(err);
        setPagination(current =>
          current.search === search
            ? {
                ...current,
                error: `Could not load the video page. ${message} Try again.`,
                isLoading: false,
              }
            : current,
        );
      }
    },
    [callServerTool, currentData, freshness, justification, search],
  );

  const handleContextChange = useCallback(
    (videos: ContextVideo[]) => {
      setContextVideos(videos);

      if (app) {
        const contentText =
          videos.length > 0
            ? videos
                .map(
                  (video, index) =>
                    `${index + 1}: Title: ${video.title}\nURL: ${video.url}\nDuration: ${video.duration}\nCreator: ${video.creator}`,
                )
                .join('\n\n')
            : 'No videos selected.';

        app
          .updateModelContext({
            content: [{ type: 'text', text: contentText }],
          })
          .catch(err => console.error('Failed to update model context:', err));
      }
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

  const props: VideoSearchAppProps = {
    toolInputs,
    toolInputsPartial,
    toolResult: currentResult,
    hostContext,
    callServerTool,
    sendMessage,
    openLink,
    sendLog,
    displayMode: hostContext?.displayMode ?? 'inline',
    requestDisplayMode,
    availableDisplayModes: hostContext?.availableDisplayModes,
    onLoadPage: handleLoadPage,
    pageLoadError: pagination.error,
    isLoading: pagination.isLoading ?? false,
    contextVideos,
    onContextChange: handleContextChange,
  };

  // Derive initial loading state: tool invoked but no result yet
  const isInitialLoading = toolInputs !== null && currentResult === null;
  const loadingQuery = toolInputs?.query;

  return (
    <VideoSearchApp {...props} isInitialLoading={isInitialLoading} loadingQuery={loadingQuery} />
  );
}
