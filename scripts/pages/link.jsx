import { demoHref } from './shell';

export default function Link({ href, ...props }) {
  for (const key of ['prefetch', 'scroll', 'replace']) delete props[key];
  return <a {...props} href={demoHref(href)} />;
}
