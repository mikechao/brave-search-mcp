import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { Dispatch, SetStateAction } from 'react';
import type {
  OpenAISetGlobalsEvent,
  OpenAIToolInput,
  OpenAIWidgetRuntime,
  OpenAIWidgetState,
  UploadFileResult,
} from '../openai.d';
import type { DisplayMode, WidgetProps } from '../widget-props';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useDisplayMode, useSafeArea } from './useOpenAiGlobal';

interface QueryData {
  query?: string | null;
}

interface UseChatGptBridgeOptions<TData extends QueryData> {
  toolInputQuery?: string | null;
  initialData?: TData | null;
}

interface UseChatGptBridgeResult<TData extends QueryData> {
  displayMode: DisplayMode | undefined;
  hostContext: McpUiHostContext | null;
  openLink: WidgetProps['openLink'];
  requestDisplayMode: NonNullable<WidgetProps['requestDisplayMode']>;
  noopLog: WidgetProps['sendLog'];
  canCallTool: boolean;
  canSetWidgetState: boolean;
  canUploadFile: boolean;
  canRequestDisplayMode: boolean;
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  setWidgetState: (state: OpenAIWidgetState) => void;
  uploadFile: (file: File) => Promise<UploadFileResult | null>;
  currentData: TData | null;
  hostQuery: string | null;
  isLoading: boolean;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setPagedOutput: Dispatch<SetStateAction<TData | null>>;
}

interface CallToolResultWithMeta {
  structuredContent?: unknown;
  _meta?: { structuredContent?: unknown };
  meta?: { structuredContent?: unknown };
}

interface ChatGptToolResult extends CallToolResultWithMeta {
  mcp_tool_result?: CallToolResultWithMeta;
  call_tool_result?: CallToolResultWithMeta;
}

function isSearchData(value: unknown): value is { query: string; items: unknown[] } {
  return (
    !!value &&
    typeof value === 'object' &&
    'query' in value &&
    typeof value.query === 'string' &&
    'items' in value &&
    Array.isArray(value.items)
  );
}

export function extractToolStructuredContent<TData>(
  result: unknown,
  activeQuery?: string | null,
): TData | null {
  if (!result || typeof result !== 'object') return null;

  const matchesQuery = (data: unknown) =>
    isSearchData(data) && (activeQuery == null || data.query === activeQuery);
  const { mcp_tool_result, call_tool_result } = result as ChatGptToolResult;
  const envelopes = [mcp_tool_result, call_tool_result, result as CallToolResultWithMeta];
  for (const envelope of envelopes) {
    const data = [
      envelope?._meta?.structuredContent,
      envelope?.meta?.structuredContent,
      envelope?.structuredContent,
    ].find(matchesQuery);
    if (data) return data as TData;
  }

  return matchesQuery(result) ? (result as TData) : null;
}

type SearchGlobals = Pick<OpenAIWidgetRuntime, 'toolInput' | 'toolResponseMetadata' | 'toolOutput'>;

interface SearchSnapshot {
  toolInput?: OpenAIToolInput;
  metadata?: unknown;
  output?: unknown;
}

const EMPTY_SEARCH: SearchSnapshot = {};

function readSearchGlobals(): SearchGlobals {
  const { toolInput, toolResponseMetadata, toolOutput } =
    typeof window === 'undefined' ? {} : (window.openai ?? {});
  return { toolInput, toolResponseMetadata, toolOutput };
}

function searchQuery(input: OpenAIToolInput | undefined): string | undefined {
  return typeof input?.query === 'string' ? input.query : undefined;
}

function createSearchStore() {
  let globals = readSearchGlobals();
  let snapshot: SearchSnapshot = {
    toolInput: globals.toolInput,
    metadata: globals.toolResponseMetadata,
    output: globals.toolOutput,
  };

  function update(updates: SearchGlobals): boolean {
    const toolInput = 'toolInput' in updates ? updates.toolInput : globals.toolInput;
    const toolResponseMetadata =
      'toolResponseMetadata' in updates
        ? updates.toolResponseMetadata
        : globals.toolResponseMetadata;
    const toolOutput = 'toolOutput' in updates ? updates.toolOutput : globals.toolOutput;
    const inputChanged = toolInput !== globals.toolInput;
    const metadataChanged = toolResponseMetadata !== globals.toolResponseMetadata;
    const outputChanged = toolOutput !== globals.toolOutput;
    if (!inputChanged && !metadataChanged && !outputChanged) return false;

    const query = searchQuery(toolInput);
    const previousQuery = searchQuery(globals.toolInput);
    function selectResult(previous: unknown, received: unknown, changed: boolean) {
      if (changed) return received;
      if (!inputChanged) return previous;
      // A result for a different query can arrive before the input that identifies it.
      if (query !== undefined && query !== previousQuery)
        return extractToolStructuredContent(previous, query);
      return undefined;
    }

    globals = { toolInput, toolResponseMetadata, toolOutput };
    snapshot = {
      toolInput,
      metadata: selectResult(snapshot.metadata, toolResponseMetadata, metadataChanged),
      output: selectResult(snapshot.output, toolOutput, outputChanged),
    };
    return true;
  }

  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => EMPTY_SEARCH,
    subscribe(onChange: () => void) {
      // Apply each host event in order, even when React batches the resulting renders.
      function onGlobals(event: OpenAISetGlobalsEvent) {
        const updates = event.detail?.globals;
        if (updates && update(updates)) onChange();
      }

      window.addEventListener('openai:set_globals', onGlobals, { passive: true });
      if (update(readSearchGlobals())) onChange();
      return () => window.removeEventListener('openai:set_globals', onGlobals);
    },
  };
}

export function useChatGptSearchData<TData>() {
  const [store] = useState(createSearchStore);
  const { toolInput, metadata, output } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  const query = searchQuery(toolInput);
  const data =
    extractToolStructuredContent<TData>(metadata, query) ??
    extractToolStructuredContent<TData>(output, query);
  return { toolInput, query, data };
}

export function useChatGptBridge<TData extends QueryData = QueryData>({
  toolInputQuery = null,
  initialData = null,
}: UseChatGptBridgeOptions<TData> = {}): UseChatGptBridgeResult<TData> {
  const displayMode = useDisplayMode();
  const safeArea = useSafeArea();
  const [pagedOutput, setPagedOutput] = useState<TData | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const hostContext = useMemo<McpUiHostContext | null>(() => {
    const insets = safeArea?.insets;
    if (!insets) return null;
    return {
      safeAreaInsets: {
        top: insets.top ?? 0,
        right: insets.right ?? 0,
        bottom: insets.bottom ?? 0,
        left: insets.left ?? 0,
      },
    };
  }, [safeArea]);

  const hostQuery = toolInputQuery ?? initialData?.query ?? null;
  const currentData =
    pagedOutput && hostQuery && pagedOutput.query === hostQuery ? pagedOutput : initialData;

  useEffect(() => {
    if (pagedOutput && hostQuery && pagedOutput.query !== hostQuery) {
      const timeoutId = setTimeout(() => {
        setPagedOutput(null);
        setIsLoading(false);
      }, 0);
      return () => clearTimeout(timeoutId);
    }
  }, [hostQuery, pagedOutput]);

  const openLink = useCallback<WidgetProps['openLink']>(async ({ url }) => {
    try {
      if (window.openai?.openExternal) {
        await window.openai.openExternal({ href: url });
      }
      return { isError: false };
    } catch {
      return { isError: true };
    }
  }, []);

  const requestDisplayMode = useCallback<NonNullable<WidgetProps['requestDisplayMode']>>(
    async (mode: DisplayMode) => {
      if (window.openai?.requestDisplayMode) {
        await window.openai.requestDisplayMode({ mode });
        return mode;
      }
      return undefined;
    },
    [],
  );

  const noopLog = useCallback<WidgetProps['sendLog']>(async () => {}, []);

  const callTool = useCallback(async (name: string, args: Record<string, unknown>) => {
    if (!window.openai?.callTool) return null;
    return window.openai.callTool(name, args);
  }, []);

  const setWidgetState = useCallback((state: OpenAIWidgetState) => {
    window.openai?.setWidgetState?.(state);
  }, []);

  const uploadFile = useCallback(async (file: File) => {
    if (!window.openai?.uploadFile) return null;
    return window.openai.uploadFile(file);
  }, []);

  return {
    displayMode,
    hostContext,
    openLink,
    requestDisplayMode,
    noopLog,
    canCallTool: Boolean(window.openai?.callTool),
    canSetWidgetState: Boolean(window.openai?.setWidgetState),
    canUploadFile: Boolean(window.openai?.uploadFile),
    canRequestDisplayMode: Boolean(window.openai?.requestDisplayMode),
    callTool,
    setWidgetState,
    uploadFile,
    currentData,
    hostQuery,
    isLoading,
    setIsLoading,
    setPagedOutput,
  };
}
