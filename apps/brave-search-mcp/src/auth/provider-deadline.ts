const AUTH_PROVIDER_TIMEOUT_MS = 5_000;

export async function withAuthProviderDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException(
        'Authentication provider did not respond within 5 seconds',
        'TimeoutError',
      );
      controller.abort(reason);
      reject(reason);
    }, AUTH_PROVIDER_TIMEOUT_MS);
  });

  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
