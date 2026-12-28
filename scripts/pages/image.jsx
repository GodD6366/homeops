import { GROUPS } from '@/app/components/homeops-navigation';
import { House } from 'lucide-react';
import { demo } from './demo';

const items = GROUPS.flatMap((group) => group.items);
export default function Image({ src, alt, ...props }) {
  if (src.startsWith('/api/home/icons/')) {
    const id = src.split('?')[0].split('/').pop();
    const href = demo.fixture.services?.find((service) => service.id === id)?.href;
    const Icon =
      items.find((item) => item.href === href || item.tabs?.some((tab) => tab.href === href))?.icon ?? House;
    return <Icon size={props.width} className={props.className} />;
  }
  for (const key of ['unoptimized', 'priority', 'fill']) delete props[key];
  // Static Pages has no Next image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} alt={alt ?? ''} src={src === '/icon.svg' ? './icon.svg' : src} />;
}
