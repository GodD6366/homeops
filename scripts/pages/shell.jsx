import { useMemo, useSyncExternalStore } from 'react';
import { NETDASH_MODULES, NETWORK_TOOLS } from '@/app/netdash/v2/modules';

const base = '/admin/netdash/v2';
const paths = {
  home: '/homepage',
  smart: '/admin/smart-home',
  scene: '/admin/smart-home/floorplan',
  layout: '/servers',
  system: '/admin/settings',
  features: '/admin/features',
  agent: '/agent',
  tokens: '/admin/security/tokens',
  backups: '/admin/backups',
  operations: '/admin/operations',
  usage: '/ai-usage',
  docs: '/admin/docs',
  overview: base,
};
for (const id of Object.keys({ ...NETDASH_MODULES, ...NETWORK_TOOLS })) paths[id] ??= base + '/' + id;
const aliases = new Map(Object.entries(paths).map(([key, path]) => [path, key]));
aliases.set('/admin/ai-usage', 'usage');
aliases.set('/public/ai-usage', 'usage');
aliases.set('/api/v1/public/openapi.json', 'docs');
aliases.set('/install/homeops.md', 'docs');
aliases.set('/admin/ai-config', 'system');
aliases.set('/admin', 'home');
aliases.set(base + '/overview', 'overview');

export function current() {
  const [name, query] = (location.hash.slice(2) || 'smart').split('?');
  const key = name === 'share' ? 'scene' : name === 'ai' ? 'system' : name;
  const url = new URL(Object.hasOwn(paths, key) ? paths[key] : paths.home, location.origin);
  url.search = query || '';
  if (name === 'share') url.searchParams.set('share', '1');
  if (key === 'layout' && !url.searchParams.has('groups')) url.searchParams.set('groups', '1');
  return url;
}
export function demoHref(href) {
  const url = new URL(href, current());
  if (url.origin !== location.origin) return href;
  const key = aliases.get(url.pathname.replace(/^\/netdash\//, '/admin/netdash/'));
  if (!key) return '#/home';
  if (key === 'layout' && url.search === '?groups=1') return '#/layout';
  return '#/' + key + url.search;
}
function navigate(href, replace = false, state = null) {
  history[replace ? 'replaceState' : 'pushState'](state, '', demoHref(href));
  window.dispatchEvent(new Event('demo-query'));
}
const router = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, true),
  back: () => history.back(),
  refresh: () => window.dispatchEvent(new Event('homeops:modules-changed')),
};
export function useRouter() {
  return router;
}
function subscribe(callback) {
  window.addEventListener('hashchange', callback);
  window.addEventListener('demo-query', callback);
  return () => {
    window.removeEventListener('hashchange', callback);
    window.removeEventListener('demo-query', callback);
  };
}
export function usePathname() {
  return useSyncExternalStore(subscribe, () => current().pathname);
}
export function useSearchParams() {
  const query = useSyncExternalStore(subscribe, () => current().search);
  return useMemo(() => new URLSearchParams(query), [query]);
}
window.demoLocation = {
  get pathname() {
    return current().pathname;
  },
  get search() {
    return current().search;
  },
  get href() {
    return current().href;
  },
  origin: location.origin,
  hash: '',
  assign: router.push,
  replace: router.replace,
};
window.demoHistory = {
  get state() {
    return history.state;
  },
  pushState: (state, _, href) => navigate(href, false, state),
  replaceState: (state, _, href) => navigate(href, true, state),
  back: router.back,
};
document.addEventListener('click', (event) => {
  const href = event.target.closest('a')?.getAttribute('href');
  if (!href || event.defaultPrevented || !/^[/?]/.test(href)) return;
  event.preventDefault();
  if (!location.search.includes('visit')) navigate(href);
});
