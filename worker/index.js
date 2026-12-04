const CANONICAL_ORIGIN = 'https://colormesomething.com';

const LEGACY_REDIRECT_HOSTS = new Set([
  'coloring.kmcd.dev',
  'www.coloring.kmcd.dev',
  'coloring.squirrels.dk',
  'www.coloring.squirrels.dk',
]);

export function resolveLegacyRedirect(urlString) {
  const url = new URL(urlString);
  if (LEGACY_REDIRECT_HOSTS.has(url.hostname.toLowerCase())) {
    return `${CANONICAL_ORIGIN}${url.pathname}${url.search}`;
  }
  return null;
}

export default {
  async fetch(request, env) {
    const redirectTo = resolveLegacyRedirect(request.url);
    if (redirectTo) {
      return Response.redirect(redirectTo, 301);
    }
    return env.ASSETS.fetch(request);
  },
};
