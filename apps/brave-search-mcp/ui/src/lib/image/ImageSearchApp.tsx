/**
 * Brave Image Search UI - Thumbnail Grid Layout
 */
import type { WidgetProps } from '../../widget-props';
import type { ContextImage, ImageItem, ImageSearchData } from './types';
import { Check, Plus } from '@openai/apps-sdk-ui/components/Icon';
import { useMemo, useState } from 'react';
import { SearchAppLayout } from '../shared/SearchAppLayout';

const EMPTY_CONTEXT_IMAGES: ContextImage[] = [];

function ContextSpinner() {
  return (
    <span
      className="inline-block animate-spin rounded-full border-solid border-[var(--grid-line-strong)] border-t-[var(--accent)]"
      style={{ width: 14, height: 14, borderWidth: 2 }}
      aria-hidden="true"
    />
  );
}

export interface ImageSearchAppProps extends WidgetProps {
  /** Whether the initial search is in progress (tool invoked but no result yet) */
  isInitialLoading?: boolean;
  /** Query being searched during initial loading */
  loadingQuery?: string;
  /** Images currently in context */
  contextImages?: ContextImage[];
  /** Callback when user adds/removes image from context */
  onContextChange?: (images: ContextImage[]) => void | Promise<void>;
}

export default function ImageSearchApp({
  toolResult,
  hostContext,
  sendMessage,
  openLink,
  sendLog,
  displayMode,
  requestDisplayMode,
  isInitialLoading,
  loadingQuery,
  contextImages = EMPTY_CONTEXT_IMAGES,
  onContextChange,
}: ImageSearchAppProps) {
  const data = (toolResult?._meta?.structuredContent ?? toolResult?.structuredContent) as
    | ImageSearchData
    | undefined;
  const items = data?.items ?? [];
  const hasData = Boolean(data);
  const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null);
  const [contextError, setContextError] = useState<string>();
  const contextImageUrls = useMemo(
    () => new Set(contextImages.map(i => i.imageUrl)),
    [contextImages],
  );
  const hasContextSupport = Boolean(onContextChange);

  const handleOpenLink = async (item: ImageItem) => {
    try {
      const { isError } = await openLink({ url: item.pageUrl });
      if (isError) {
        await sendLog({ level: 'warning', data: `Open link rejected: ${item.pageUrl}` });
      }
    } catch (e) {
      await sendLog({
        level: 'error',
        data: `Open link failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  };

  const handleToggleContext = async (item: ImageItem) => {
    if (!onContextChange || pendingImageUrl !== null) return;

    const isRemoving = contextImageUrls.has(item.imageUrl);
    const contextImage: ContextImage = {
      title: item.title,
      source: item.source,
      pageUrl: item.pageUrl,
      imageUrl: item.imageUrl,
      confidence: item.confidence,
      width: item.width,
      height: item.height,
    };
    const nextImages = isRemoving
      ? contextImages.filter(image => image.imageUrl !== item.imageUrl)
      : [...contextImages, contextImage];
    setPendingImageUrl(item.imageUrl);
    setContextError(undefined);
    try {
      await onContextChange(nextImages);
    } catch (error) {
      const action = isRemoving ? 'remove' : 'add';
      console.error(`Failed to ${action} image in context:`, error);
      setContextError(`Could not ${action} the image. Try again.`);
    } finally {
      setPendingImageUrl(null);
    }
  };

  return (
    <SearchAppLayout
      variant="image"
      brandSub="Image Search"
      query={data?.query}
      countLabel={`${data?.count ?? 0} results`}
      error={data?.error ?? contextError}
      isInitialLoading={isInitialLoading}
      loadingQuery={loadingQuery}
      hasData={hasData}
      isEmpty={items.length === 0}
      emptyTitle="Image Search"
      emptyDescription="Ask to search for images on any topic."
      noResultsTitle="No results"
      noResultsDescription="Try a broader query or adjust the count."
      hostContext={hostContext}
      displayMode={displayMode}
      requestDisplayMode={requestDisplayMode}
      sendMessage={sendMessage}
      selectedResults={contextImages.map(image => ({
        title: image.title,
        url: image.pageUrl,
        description: `Image: ${image.imageUrl}`,
      }))}
    >
      <section className="image-grid">
        {items.map(item => {
          const isInContext = contextImageUrls.has(item.imageUrl);
          const isPending = pendingImageUrl === item.imageUrl;
          const pendingLabel = isInContext ? 'Removing from context' : 'Adding to context';
          const ariaLabel = isPending
            ? pendingLabel
            : isInContext
              ? 'Remove from context'
              : 'Add to context';
          const title = isPending ? pendingLabel : isInContext ? 'In context' : 'Add to context';

          return (
            <article key={item.imageUrl} className="image-thumbnail-shell">
              <button
                className={`image-thumbnail ${isInContext ? 'image-thumbnail--in-context' : ''}`}
                onClick={() => handleOpenLink(item)}
                type="button"
              >
                <img src={item.imageUrl} alt={item.title} loading="lazy" />
                <div className="image-overlay">
                  <div className="image-overlay-title">{item.title}</div>
                  <div className="image-overlay-source">{item.source}</div>
                </div>
              </button>
              {hasContextSupport && (
                <button
                  type="button"
                  className={`context-btn ${isInContext ? 'context-btn--active' : ''} ${isPending ? 'context-btn--pending' : ''}`}
                  onClick={() => handleToggleContext(item)}
                  aria-label={ariaLabel}
                  title={title}
                  disabled={pendingImageUrl !== null}
                >
                  {isPending ? (
                    <ContextSpinner />
                  ) : isInContext ? (
                    <Check width={14} height={14} />
                  ) : (
                    <Plus width={14} height={14} />
                  )}
                </button>
              )}
            </article>
          );
        })}
      </section>
    </SearchAppLayout>
  );
}
