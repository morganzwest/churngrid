import { Empty } from '@churngrid/ui';
import { Search } from '@churngrid/ui/icons';

export default function NotFound() {
  return (
    <main className="page">
      <Empty icon={Search} title="Nothing here">
        This page does not exist, or you cannot see it. Check the address, or go back.
      </Empty>
    </main>
  );
}
