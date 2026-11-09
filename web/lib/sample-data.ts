// Stand-in for endpoints that are not built yet. Replace each function with an
// authedFetch call as the API lands; the pages only depend on these signatures.
import { ApiError } from './api';

export type PlanStatus = 'pending' | 'ready';
export type BookingStatus = 'pending_confirmation' | 'confirmed' | 'declined';

export interface Task {
  id: string;
  title: string;
  trade: string;
}

export interface Project {
  id: string;
  ownerId: string;
  description: string;
  region: string;
  address: string;
  createdAt: string;
  planStatus: PlanStatus;
  tasks: Task[];
}

export interface Contractor {
  id: string;
  name: string;
  trade: string;
  regions: string[];
}

export interface Slot {
  id: string;
  contractorId: string;
  startsAt: string;
  endsAt: string;
  status: 'open' | 'held' | 'booked';
}

export interface Booking {
  id: string;
  slotId: string;
  projectId: string;
  taskId: string;
  homeownerId: string;
  note: string;
  status: BookingStatus;
  holdExpiresAt: string;
}

interface Store {
  projects: Project[];
  slots: Slot[];
  bookings: Booking[];
  contractors?: Contractor[]; // Signed-up contractors, so homeowners can find them.
}

export const REGIONS = ['Montréal', 'Laval', 'Longueuil', 'Québec'];

export const TRADES = [
  'demolition',
  'plumbing',
  'electrical',
  'drywall',
  'finishing',
  'grading',
  'patio',
  'landscaping',
  'junk removal',
  'painting',
  'cleaning',
];

export const CONTRACTORS: Contractor[] = [
  ['ctr_1', 'Démolition Gagnon', 'demolition', REGIONS],
  ['ctr_2', 'Plomberie Tremblay', 'plumbing', ['Montréal', 'Laval']],
  ['ctr_3', 'Plomberie Rive-Sud', 'plumbing', ['Longueuil', 'Montréal']],
  ['ctr_4', 'Électricité Bouchard', 'electrical', ['Montréal', 'Laval', 'Longueuil']],
  ['ctr_5', 'Électro Nord', 'electrical', ['Laval', 'Québec']],
  ['ctr_6', 'Gypse Pelletier', 'drywall', REGIONS],
  ['ctr_7', 'Finition Roy', 'finishing', REGIONS],
  ['ctr_8', 'Terrassement Côté', 'grading', REGIONS],
  ['ctr_9', 'Pavé Lavoie', 'patio', ['Montréal', 'Laval']],
  ['ctr_10', 'Jardins Morin', 'landscaping', REGIONS],
  ['ctr_11', 'Débarras Express', 'junk removal', REGIONS],
  ['ctr_12', 'Peinture Fortin', 'painting', REGIONS],
  ['ctr_13', 'Ménage Bélanger', 'cleaning', REGIONS],
].map(([id, name, trade, regions]) => ({ id, name, trade, regions }) as Contractor);

const PLANS: { match: RegExp; steps: [string, string][] }[] = [
  {
    match: /kitchen|cuisine|bath|salle de bain/i,
    steps: [
      ['Demolition', 'demolition'],
      ['Plumbing rough-in', 'plumbing'],
      ['Electrical rough-in', 'electrical'],
      ['Drywall', 'drywall'],
      ['Finishing', 'finishing'],
    ],
  },
  {
    match: /yard|patio|garden|jardin|cour/i,
    steps: [
      ['Grading and drainage', 'grading'],
      ['Patio', 'patio'],
      ['Sod and planting', 'landscaping'],
    ],
  },
];

const FALLBACK_PLAN: [string, string][] = [
  ['Junk removal', 'junk removal'],
  ['Painting touch-ups', 'painting'],
  ['Deep cleaning', 'cleaning'],
];

const STORE_KEY = 'chantier.sample.v1';
const HOUR = 3_600_000;

function seedSlots(): Slot[] {
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  return CONTRACTORS.flatMap((contractor, c) =>
    [2, 3, 5, 6].map((days, i) => {
      const startsAt = new Date(base.getTime() + days * 24 * HOUR + (9 + ((c + i * 3) % 8)) * HOUR);
      return {
        id: `slt_${c}_${i}`,
        contractorId: contractor.id,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + HOUR).toISOString(),
        status: 'open' as const,
      };
    }),
  );
}

function read(): Store {
  const stored = localStorage.getItem(STORE_KEY);
  if (stored) {
    return JSON.parse(stored) as Store;
  }
  const store = { projects: [], slots: seedSlots(), bookings: [] };
  localStorage.setItem(STORE_KEY, JSON.stringify(store));
  return store;
}

const write = (store: Store) => localStorage.setItem(STORE_KEY, JSON.stringify(store));
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
const notFound = () => new ApiError(404, 'not_found', 'This item could not be found.');

function buildPlan(description: string): Task[] {
  const steps = PLANS.find((plan) => plan.match.test(description))?.steps ?? FALLBACK_PLAN;
  return steps.map(([title, trade]) => ({ id: newId('tsk'), title, trade }));
}

export async function listProjects(ownerId: string): Promise<Project[]> {
  return read()
    .projects.filter((project) => project.ownerId === ownerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createProject(
  ownerId: string,
  input: { description: string; region: string; address: string },
): Promise<Project> {
  const store = read();
  const project: Project = {
    ...input,
    id: newId('prj'),
    ownerId,
    createdAt: new Date().toISOString(),
    planStatus: 'pending',
    tasks: [],
  };
  store.projects.push(project);
  write(store);
  return project;
}

export async function getProject(ownerId: string, id: string): Promise<Project> {
  const store = read();
  const project = store.projects.find((p) => p.id === id && p.ownerId === ownerId);
  if (!project) {
    throw notFound();
  }
  // Mimics the background worker finishing shortly after creation.
  if (project.planStatus === 'pending' && Date.now() - Date.parse(project.createdAt) > 1500) {
    project.planStatus = 'ready';
    project.tasks = buildPlan(project.description);
    write(store);
  }
  return project;
}

const allContractors = (store: Store) => [...(store.contractors ?? []), ...CONTRACTORS];

/** Makes a signed-up contractor visible to homeowners using this browser's sample data. */
export function listSignedUpContractor(contractor: Contractor): void {
  const store = read();
  store.contractors = [
    ...(store.contractors ?? []).filter((c) => c.id !== contractor.id),
    contractor,
  ];
  write(store);
}

export async function searchContractors(trade: string, region: string): Promise<Contractor[]> {
  return allContractors(read()).filter((c) => c.trade === trade && c.regions.includes(region));
}

export async function listOpenSlots(contractorId: string): Promise<Slot[]> {
  return read()
    .slots.filter((slot) => slot.contractorId === contractorId && slot.status === 'open')
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function createBooking(
  homeownerId: string,
  input: { slotId: string; projectId: string; taskId: string; note: string },
): Promise<Booking> {
  const store = read();
  const slot = store.slots.find((s) => s.id === input.slotId);
  if (!slot || slot.status !== 'open') {
    throw new ApiError(409, 'slot_unavailable', 'Someone else just took this time.');
  }
  slot.status = 'held';
  const booking: Booking = {
    ...input,
    id: newId('bkg'),
    homeownerId,
    status: 'pending_confirmation',
    holdExpiresAt: new Date(Date.now() + 24 * HOUR).toISOString(),
  };
  store.bookings.push(booking);
  write(store);
  return booking;
}

export interface BookingDetail extends Booking {
  slot: Slot;
  contractor: Contractor;
  project: Project;
  task: Task;
}

function withDetail(store: Store, booking: Booking): BookingDetail {
  const slot = store.slots.find((s) => s.id === booking.slotId)!;
  const project = store.projects.find((p) => p.id === booking.projectId)!;
  return {
    ...booking,
    slot,
    project,
    contractor: allContractors(store).find((c) => c.id === slot.contractorId)!,
    task: project.tasks.find((t) => t.id === booking.taskId)!,
  };
}

export async function listHomeownerBookings(homeownerId: string): Promise<BookingDetail[]> {
  const store = read();
  return store.bookings
    .filter((b) => b.homeownerId === homeownerId)
    .map((b) => withDetail(store, b))
    .sort((a, b) => a.slot.startsAt.localeCompare(b.slot.startsAt));
}

export async function listContractorBookings(contractorId: string): Promise<BookingDetail[]> {
  const store = read();
  return store.bookings
    .map((b) => withDetail(store, b))
    .filter((b) => b.contractor.id === contractorId)
    .sort((a, b) => a.slot.startsAt.localeCompare(b.slot.startsAt));
}

export async function respondToBooking(id: string, accept: boolean): Promise<void> {
  const store = read();
  const booking = store.bookings.find((b) => b.id === id);
  if (!booking) {
    throw notFound();
  }
  booking.status = accept ? 'confirmed' : 'declined';
  store.slots.find((s) => s.id === booking.slotId)!.status = accept ? 'booked' : 'open';
  write(store);
}

export async function listContractorSlots(contractorId: string): Promise<Slot[]> {
  return read()
    .slots.filter((slot) => slot.contractorId === contractorId)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function publishSlot(contractorId: string, startsAt: Date): Promise<void> {
  if (startsAt.getTime() <= Date.now()) {
    throw new ApiError(422, 'validation_error', 'Choose a time in the future.');
  }
  const store = read();
  store.slots.push({
    id: newId('slt'),
    contractorId,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + HOUR).toISOString(),
    status: 'open',
  });
  write(store);
}
