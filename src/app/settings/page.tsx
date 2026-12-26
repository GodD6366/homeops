import { permanentRedirect } from 'next/navigation';
export default function OldSettingsPage() {
  permanentRedirect('/admin/settings');
}
