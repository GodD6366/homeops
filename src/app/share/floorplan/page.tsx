import SharedFloorplan from '@/app/share/floorplan/view';

import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: '3D 户型图',
  description: '只读三维户型图',
  robots: { index: false, follow: false, noarchive: true },
  referrer: 'no-referrer',
};

export default function SharedFloorplanPage() {
  return <SharedFloorplan/>;
}
