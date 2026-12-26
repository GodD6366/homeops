import { permanentRedirect } from 'next/navigation';

/** AI 服务配置已并入后台「系统配置」（/admin/settings 的 AI 服务分区）。 */
export default function AdminAiConfigPage() {
  permanentRedirect('/admin/settings');
}
