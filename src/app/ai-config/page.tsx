import { permanentRedirect } from 'next/navigation';
export default function OldAiConfigPage() {
  permanentRedirect('/admin/ai-config');
}
