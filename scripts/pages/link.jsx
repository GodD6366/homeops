import { current, demoHref } from './shell';
import { prefetchRoute, routeIdForLocation } from './prefetch';

function prefetchHref(href) {
  if (!href || !/^[/?]/.test(href)) return;
  try {
    const url = new URL(href, current());
    if (url.origin !== location.origin) return;
    const pathname = url.pathname.replace(/^\/netdash\//, '/admin/netdash/');
    const routeId = routeIdForLocation(pathname, url.search);
    prefetchRoute(routeId, pathname);
  } catch {
    // Ignore invalid hrefs during hover prefetch.
  }
}

export default function Link({ href, onPointerEnter, onFocus, ...props }) {
  for (const key of ['prefetch', 'scroll', 'replace']) delete props[key];
  return (
    <a
      {...props}
      href={demoHref(href)}
      onPointerEnter={(event) => {
        prefetchHref(href);
        onPointerEnter?.(event);
      }}
      onFocus={(event) => {
        prefetchHref(href);
        onFocus?.(event);
      }}
    />
  );
}
