import OperationsView from '@/app/admin/operations/view';
import { demo } from '../demo';

export default function OperationsRoute() {
  return <OperationsView rows={demo.audit} />;
}
