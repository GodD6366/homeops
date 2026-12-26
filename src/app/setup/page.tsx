import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { DEMO_LANDING_PATH, isLocalDemoRequest } from '@/app/server/auth/demo.server';
import { isSetupComplete } from '@/app/server/auth/setup.server';
import SetupForm from '@/app/setup/setup-form';

export const dynamic = 'force-dynamic';

export default async function SetupPage() {
  if (isLocalDemoRequest(await headers())) redirect(DEMO_LANDING_PATH);
  if (await isSetupComplete()) {
    redirect('/login');
  }
  return <SetupForm />;
}
