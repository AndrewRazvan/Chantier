import type { BookingStatus } from '@/lib/chantier';

const LABELS: Record<BookingStatus, string> = {
  pending_confirmation: 'Waiting for contractor',
  confirmed: 'Confirmed',
  declined: 'Declined',
  expired: 'Expired, no reply',
  cancelled: 'Cancelled',
};

export function BookingBadge({ status }: { status: BookingStatus }) {
  return <span className={`badge badge-${status}`}>{LABELS[status]}</span>;
}

export function ErrorNote({ message }: { message: string }) {
  return message ? (
    <p className="error-note" role="alert">
      {message}
    </p>
  ) : null;
}
