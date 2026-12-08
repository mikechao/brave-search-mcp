import type { ReactNode } from 'react';
/**
 * SearchAppLayout - Shared layout wrapper for all Brave Search widgets
 * Provides consistent header, error/empty states, and optional pagination
 */
import type { WidgetToolVariant } from '#tool-catalog';
import type { WidgetProps } from '../../widget-props';
import { useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { FullscreenButton } from './FullscreenButton';
import { PaginationButton } from './PaginationButton';
import { stripHtml } from './sanitize';

interface SpinnerProps {
  size: number;
  strokeWidth: number;
}

function Spinner({ size, strokeWidth }: SpinnerProps) {
  return (
    <span
      className="inline-block animate-spin rounded-full border-solid border-[var(--grid-line-strong)] border-t-[var(--accent)]"
      style={{ width: size, height: size, borderWidth: strokeWidth }}
      aria-hidden="true"
    />
  );
}

export interface PaginationConfig {
  pageNumber: number;
  hasPrevious: boolean;
  hasNext: boolean;
  isLoading: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

export interface ContextConfig {
  count: number;
  onAddAll: () => void;
  addAllDisabled: boolean;
}

interface SelectedResult {
  title: string;
  url?: string;
  description?: string;
}

export interface SearchAppLayoutProps {
  /** Widget variant for CSS class */
  variant: WidgetToolVariant;
  /** Subtitle shown after "Brave" in header (e.g., "Video Search") */
  brandSub: string;
  /** Search query to display */
  query?: string;
  /** Count label (e.g., "10 videos", "5 places") */
  countLabel?: string;
  /** Whether the initial search is in progress (tool invoked but no result yet) */
  isInitialLoading?: boolean;
  /** Query being searched during initial loading */
  loadingQuery?: string;
  /** Error message to display */
  error?: string;
  /** Info banner message (e.g., fallback to web) */
  infoBanner?: string;
  /** Whether structured data is available */
  hasData: boolean;
  /** Whether results are empty (has data but no items) */
  isEmpty: boolean;
  /** Empty state title when no data */
  emptyTitle: string;
  /** Empty state description when no data */
  emptyDescription: ReactNode;
  /** Empty state title when no results */
  noResultsTitle?: string;
  /** Empty state description when no results */
  noResultsDescription?: ReactNode;
  /** Main content (grid, list, etc.) */
  children: ReactNode;
  /** Optional pagination controls */
  pagination?: PaginationConfig;
  /** Optional context selection controls */
  context?: ContextConfig;
  selectedResults?: readonly SelectedResult[];
  sendMessage?: WidgetProps['sendMessage'];
  /** Safe area insets from host */
  hostContext?: WidgetProps['hostContext'];
  /** Current display mode */
  displayMode?: WidgetProps['displayMode'];
  /** Request display mode change */
  requestDisplayMode?: WidgetProps['requestDisplayMode'];
}

export function SearchAppLayout({
  variant,
  brandSub,
  query,
  countLabel,
  isInitialLoading,
  loadingQuery,
  error,
  infoBanner,
  hasData,
  isEmpty,
  emptyTitle,
  emptyDescription,
  noResultsTitle = 'No results',
  noResultsDescription = 'Try a different query.',
  children,
  pagination,
  context,
  selectedResults,
  sendMessage,
  hostContext,
  displayMode,
  requestDisplayMode,
}: SearchAppLayoutProps) {
  const [messageStatus, setMessageStatus] = useState<'idle' | 'sending' | 'accepted' | 'failed'>(
    'idle',
  );
  const hasSelection = Boolean(selectedResults?.length);

  async function sendSelection() {
    if (!sendMessage || !selectedResults?.length || messageStatus === 'sending') return;

    setMessageStatus('sending');
    try {
      const results = selectedResults.map((result, index) =>
        [`${index + 1}. ${stripHtml(result.title)}`, result.url, stripHtml(result.description)]
          .filter(Boolean)
          .join('\n'),
      );
      const { isError } = await sendMessage({
        role: 'user',
        content: [
          { type: 'text', text: `Selected Brave ${brandSub} results\n\n${results.join('\n\n')}` },
        ],
      });
      setMessageStatus(isError ? 'failed' : 'accepted');
    } catch {
      setMessageStatus('failed');
    }
  }

  const safeAreaInsets = hostContext?.safeAreaInsets;
  // When safe area bottom is present (ChatGPT fullscreen), shift the entire container up
  // This moves everything above the ChatGPT prompt bar cleanly
  const containerStyle = {
    paddingTop: safeAreaInsets?.top,
    paddingRight: safeAreaInsets?.right,
    paddingBottom: safeAreaInsets?.bottom,
    paddingLeft: safeAreaInsets?.left,
    // Shift entire widget up by the safe area bottom inset
    marginBottom: safeAreaInsets?.bottom,
  };

  const handleFullscreenToggle = () => {
    if (requestDisplayMode) {
      const nextMode = displayMode === 'fullscreen' ? 'inline' : 'fullscreen';
      requestDisplayMode(nextMode);
    }
  };

  // Build page info string
  const pageInfo = pagination ? ` · Page ${pagination.pageNumber}` : '';
  const contextInfo = context && context.count > 0 ? ` · ${context.count} in context` : '';
  const isPaginationLoading = Boolean(pagination?.isLoading && hasData && !isEmpty);
  const visiblePagination =
    pagination &&
    hasData &&
    (!isEmpty || pagination.hasPrevious || pagination.hasNext || pagination.isLoading)
      ? pagination
      : undefined;
  const showSendToChat = Boolean(sendMessage && hasData && (!isEmpty || hasSelection));
  const isAddAllDisabled = Boolean(context?.addAllDisabled || isPaginationLoading);
  const addAllButtonStateClass = isAddAllDisabled
    ? 'cursor-not-allowed border-[var(--color-border-disabled)] bg-[var(--color-background-disabled)] text-[var(--color-text-disabled)]'
    : 'hover:bg-[var(--color-background-secondary-soft-alpha-hover)] active:bg-[var(--color-background-secondary-soft-alpha-active)]';

  return (
    <main className={`app ${variant}-app`} style={containerStyle} data-display-mode={displayMode}>
      <header className="header">
        <div className="brand">
          <span className="brand-mark">Brave</span>
          <span className="brand-sub">{brandSub}</span>
        </div>
        <div className="header-right">
          <div className="meta">
            <div className="term">
              {hasData
                ? query
                : isInitialLoading && loadingQuery
                  ? loadingQuery
                  : `Run ${TOOL_NAMES[variant]} to see results`}
            </div>
            <div className="count">
              {hasData ? countLabel : isInitialLoading ? 'Searching...' : 'Awaiting tool output'}
              {hasData && pagination && pageInfo}
              {contextInfo}
            </div>
          </div>
          <div className="header-actions">
            {context && (
              <button
                type="button"
                className={`inline-flex h-8 items-center justify-center rounded-full border border-transparent bg-[var(--color-background-secondary-soft-alpha)] px-3 text-[13px] font-medium text-[var(--color-text-secondary-soft)] transition-colors duration-150 ease-out ${addAllButtonStateClass}`}
                onClick={context.onAddAll}
                disabled={isAddAllDisabled}
              >
                Add All
              </button>
            )}
            {requestDisplayMode && (
              <FullscreenButton
                onRequestFullscreen={handleFullscreenToggle}
                displayMode={displayMode}
              />
            )}
          </div>
        </div>
      </header>

      {error && (
        <div className="error-banner">
          <strong>Error:</strong> {error}
        </div>
      )}

      {infoBanner && <div className="info-banner">{infoBanner}</div>}

      {isInitialLoading && !hasData && (
        <section className="loading-state">
          <Spinner size={32} strokeWidth={3} />
          <p>
            Searching for <strong>{loadingQuery || '...'}</strong>
          </p>
        </section>
      )}

      {!hasData && !isInitialLoading && (
        <section className="empty-state">
          <h2>{emptyTitle}</h2>
          <p>{emptyDescription}</p>
        </section>
      )}

      {hasData && isEmpty && !error && (
        <section className="empty-state">
          <h2>{noResultsTitle}</h2>
          <p>{noResultsDescription}</p>
        </section>
      )}

      {hasData && !isEmpty && (
        <section
          className={`results-region${isPaginationLoading ? ' results-region--loading' : ''}`}
          aria-busy={isPaginationLoading}
        >
          <div
            className={`results-content${isPaginationLoading ? ' results-content--locked' : ''}`}
            inert={isPaginationLoading}
          >
            {children}
          </div>
          {isPaginationLoading ? (
            <div
              className="results-loading-overlay"
              role="status"
              aria-label="Loading page results"
            >
              <div className="results-loading-content">
                <Spinner size={28} strokeWidth={3} />
                <span>Loading results...</span>
              </div>
            </div>
          ) : null}
        </section>
      )}

      {(visiblePagination || showSendToChat) && (
        <footer className={`app-footer${showSendToChat ? ' app-footer--with-chat' : ''}`}>
          {visiblePagination && (
            <nav className="pagination" aria-label="Pagination">
              <PaginationButton
                direction="previous"
                onClick={visiblePagination.onPrevious}
                disabled={!visiblePagination.hasPrevious || visiblePagination.isLoading}
                aria-label="Previous page"
              />
              <span className="pagination-info">
                {visiblePagination.isLoading
                  ? 'Loading...'
                  : `Page ${visiblePagination.pageNumber}`}
              </span>
              <PaginationButton
                direction="next"
                onClick={visiblePagination.onNext}
                disabled={!visiblePagination.hasNext || visiblePagination.isLoading}
                aria-label="Next page"
              />
            </nav>
          )}
          {showSendToChat && (
            <button
              type="button"
              className="send-to-chat inline-flex h-8 items-center rounded-full border border-[var(--border)] bg-[var(--bg-muted)] px-3 text-[13px] font-medium text-[var(--bg-ink)] hover:bg-[var(--color-background-secondary-soft-alpha-hover)] disabled:opacity-50"
              onClick={sendSelection}
              disabled={!hasSelection || messageStatus === 'sending'}
            >
              {messageStatus === 'sending' ? 'Sending…' : 'Send to chat'}
            </button>
          )}
          {showSendToChat && hasSelection && messageStatus === 'failed' && (
            <span className="chat-status" role="status">
              Could not send the selection. Try again or paste the link into chat.
            </span>
          )}
          {showSendToChat && hasSelection && messageStatus === 'accepted' && (
            <span className="chat-status" role="status">
              Check the chat for your selection.
            </span>
          )}
        </footer>
      )}
    </main>
  );
}
