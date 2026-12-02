export function parseAuthProviderUrl(
  value: string,
  label: string,
  allowLoopbackHttp: boolean,
): URL {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined;
  const loopbackHttp =
    allowLoopbackHttp &&
    url?.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    !url ||
    (url.protocol !== 'https:' && !loopbackHttp) ||
    url.username ||
    url.password ||
    url.href.includes('#')
  ) {
    const loopbackHint = allowLoopbackHttp ? ' (HTTP loopback is allowed)' : '';
    throw new Error(
      `${label} must be an HTTPS URL without credentials or a fragment${loopbackHint}`,
    );
  }
  return url;
}
