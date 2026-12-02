import type { ContextVideo, VideoSearchData } from './types';
/**
 * Video Search - ChatGPT mode with pagination and context selection support
 * Uses custom useOpenAiGlobal hook for reactive updates
 */
import type { VideoSearchAppProps } from './VideoSearchApp';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useOpenAiAppTheme } from '../../hooks/useAppTheme';
import {
  extractToolStructuredContent,
  useChatGptBridge,
  useChatGptSearchData,
} from '../../hooks/useChatGptBridge';
import VideoSearchApp from './VideoSearchApp';

/**
 * ChatGPT mode wrapper with context selection support
 */
export default function VideoChatGPTMode() {
  useOpenAiAppTheme();

  const { toolInput, query, data: initialData } = useChatGptSearchData<VideoSearchData>();
  const justification = toolInput?.justification;
  const freshness = toolInput?.freshness;

  const [contextVideos, setContextVideos] = useState<ContextVideo[]>([]);
  const {
    displayMode,
    hostContext,
    openLink,
    requestDisplayMode,
    noopLog,
    canCallTool,
    canSetWidgetState,
    canRequestDisplayMode,
    callTool,
    setWidgetState,
    currentData,
    isLoading,
    setIsLoading,
    setPagedOutput,
  } = useChatGptBridge<VideoSearchData>({
    toolInputQuery: query,
    initialData,
  });

  // Pagination handler - calls the video search tool with new offset
  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setIsLoading(true);
      try {
        const result = await callTool(TOOL_NAMES.video, {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
          ...(typeof freshness === 'string' ? { freshness } : {}),
        });
        const newData = extractToolStructuredContent<VideoSearchData>(result);

        if (newData) {
          setPagedOutput(newData);
        }
      } catch (err) {
        console.error('Failed to load page:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [callTool, currentData, freshness, justification, setIsLoading, setPagedOutput],
  );

  // Context selection handler - updates widgetState for model access
  const handleContextChange = useCallback(
    (videos: ContextVideo[]) => {
      setContextVideos(videos);

      // Expose selected videos to the model via widgetState
      setWidgetState({
        modelContent: {
          selectedVideos: videos.map((v, idx) => ({
            index: idx + 1,
            title: v.title,
            creator: v.creator,
            duration: v.duration,
            url: v.url,
          })),
          count: videos.length,
        },
      });
    },
    [setWidgetState],
  );

  // Derive initial loading state: tool invoked (has input) but no result yet
  const hasData = Boolean(currentData);
  const isInitialLoading = toolInput !== null && !hasData;
  const loadingQuery = query;

  const props: VideoSearchAppProps = {
    toolInputs: null,
    toolInputsPartial: null,
    toolResult: currentData ? { structuredContent: currentData } : null,
    hostContext,
    openLink,
    sendLog: noopLog,
    displayMode: displayMode ?? 'inline',
    requestDisplayMode,
    // ChatGPT supports all display modes when requestDisplayMode is available
    availableDisplayModes: canRequestDisplayMode ? ['inline', 'fullscreen', 'pip'] : undefined,
    onLoadPage: canCallTool ? handleLoadPage : undefined,
    isLoading,
    isInitialLoading,
    loadingQuery,
    contextVideos,
    onContextChange: canSetWidgetState ? handleContextChange : undefined,
  };

  return <VideoSearchApp {...props} />;
}
