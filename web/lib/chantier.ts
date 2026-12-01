// Calls to the Chantier API for everything after sign-in. Types follow openapi/openapi.yaml.
import { authedFetch, type ContractorProfile } from './api';

export type PlanStatus = 'pending' | 'ready' | 'failed';
export type PlanSource = 'llm' | 'template';
export type SlotStatus = 'open' | 'held' | 'booked';
export type BookingStatus = 'pending_confirmation' | 'confirmed' | 'declined' | 'expired' | 'cancelled';

export interface Task {
  id: string;
  position: number;
  title: string;
  trade: string;
}

export interface Project {
  id: string;
  description: string;
  region: string;
  address: string;
  planStatus: PlanStatus;
  planSource: PlanSource | null;
  createdAt: string;
  tasks: Task[];
}

export interface Contractor {
  id: string;
  name: string;
  trade: string;
  regions: string[];
  /** Added in API 0.3.0, so optional. Empty when the contractor has not said. */
  languages?: string[];
  /** Added in API 0.4.0, so optional. Every trade offered, main `trade` first. */
  trades?: string[];
}

export interface Slot {
  id: string;
  contractorId: string;
  startsAt: string;
  endsAt: string;
  status: SlotStatus;
}

export interface Booking {
  id: string;
  status: BookingStatus;
  note: string;
  holdExpiresAt: string;
  createdAt: string;
  slot: { id: string; startsAt: string; endsAt: string };
  contractor: { id: string; name: string; trade: string };
  project: { id: string; description: string; region: string; address: string };
  task: { id: string; title: string; trade: string };
}

/** A booking that still holds or has taken its slot. */
export const isLive = (booking: Booking) =>
  booking.status === 'pending_confirmation' || booking.status === 'confirmed';

const VISIT_MS = 60 * 60 * 1000;

const postJson = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers,
});

// Projects

export async function listProjects(): Promise<Project[]> {
  return (await authedFetch<{ projects: Project[] }>('/v1/projects')).projects;
}

/** Answers at once with a pending project; the worker writes the plan shortly after. */
export function createProject(input: { description: string; region: string; address: string }) {
  return authedFetch<Project>('/v1/projects', postJson(input));
}

export function getProject(id: string) {
  return authedFetch<Project>(`/v1/projects/${encodeURIComponent(id)}`);
}

// Contractors and slots

/** `language` is an ISO 639-1 code, or empty for any language. */
export async function searchContractors(trade: string, region: string, language = ''): Promise<Contractor[]> {
  const query = new URLSearchParams({ trade, region, ...(language ? { language } : {}) });
  return (await authedFetch<{ contractors: Contractor[] }>(`/v1/contractors?${query}`)).contractors;
}

/** Open times for the next 14 days, the API's default range. */
export async function listOpenSlots(contractorId: string): Promise<Slot[]> {
  const path = `/v1/contractors/${encodeURIComponent(contractorId)}/slots`;
  return (await authedFetch<{ slots: Slot[] }>(path)).slots;
}

/**
 * The signed-in contractor's own times, whatever their status: from `from` (inclusive) to
 * `to` (exclusive), or the API's default of the next 14 days.
 */
export async function listMySlots(from?: Date, to?: Date): Promise<Slot[]> {
  const query = new URLSearchParams({
    ...(from ? { from: from.toISOString() } : {}),
    ...(to ? { to: to.toISOString() } : {}),
  });
  const path = `/v1/contractors/me/slots${query.size ? `?${query}` : ''}`;
  return (await authedFetch<{ slots: Slot[] }>(path)).slots;
}

/**
 * One key per click. authedFetch resends the same request after renewing an expired
 * token, so that retry carries the same key and cannot publish twice.
 */
export function publishSlot(startsAt: Date) {
  const endsAt = new Date(startsAt.getTime() + VISIT_MS);
  return authedFetch<Slot>(
    '/v1/contractors/me/slots',
    postJson(
      { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
      { 'Idempotency-Key': crypto.randomUUID() },
    ),
  );
}

/**
 * Replaces the lists sent; the ones left out stay as they are. No Idempotency-Key: sending
 * the same change twice leaves the profile as sending it once.
 */
export function updateMyProfile(changes: { trades?: string[]; regions?: string[]; languages?: string[] }) {
  return authedFetch<ContractorProfile>('/v1/contractors/me', {
    method: 'PATCH',
    body: JSON.stringify(changes),
  });
}

// Bookings

/** Same idempotency rule as `publishSlot`: a retried request cannot book twice. */
export function createBooking(input: { slotId: string; projectId: string; taskId: string; note: string }) {
  return authedFetch<Booking>(
    '/v1/bookings',
    postJson(input, { 'Idempotency-Key': crypto.randomUUID() }),
  );
}

/** A homeowner's own bookings, or the bookings on a contractor's slots; soonest first. */
export async function listBookings(status?: BookingStatus): Promise<Booking[]> {
  const query = status ? `?${new URLSearchParams({ status })}` : '';
  return (await authedFetch<{ bookings: Booking[] }>(`/v1/bookings${query}`)).bookings;
}

export function respondToBooking(id: string, accept: boolean) {
  const action = accept ? 'confirm' : 'decline';
  return authedFetch<Booking>(`/v1/bookings/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
}
