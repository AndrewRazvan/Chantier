// Loads demo accounts, contractors, two weeks of slots and one planned project.
//
//   npm run seed            (local, reads .env)
//   docker compose up       (runs it once after the migrations)
//
// The demo password comes from DEMO_PASSWORD, never from the code.
import argon2 from 'argon2';
import { loadConfig } from '../config.js';
import { createDatabase } from '../data/db.js';
import { seedDemoData, type DemoContractor } from '../data/seed.js';
import { templatePlan } from '../domain/plan-service.js';

const password = process.env.DEMO_PASSWORD;
if (!password || password.length < 12) {
  throw new Error('DEMO_PASSWORD must be set to at least 12 characters');
}

const DOMAIN = 'demo.chantier.test';
const contractor = (
  slug: string,
  companyName: string,
  trade: string,
  regions: string[],
  languages: string[],
  otherTrades: string[] = [],
): DemoContractor => ({
  email: `${slug}@${DOMAIN}`,
  companyName,
  trade,
  regions,
  languages,
  otherTrades,
});

// Fictional companies, at least one per trade, spread over the four regions. Every one
// works in French; some in English and other languages too, for the language filter.
// A few also offer a second trade, for multi-trade search and booking.
const CONTRACTORS = [
  contractor('demolition', 'Démolition Rapide', 'demolition', ['Montréal', 'Laval'], ['fr'], ['junk removal']),
  contractor('plumbing', 'Plomberie Tremblay', 'plumbing', ['Montréal', 'Laval', 'Longueuil'], ['fr', 'en']),
  contractor('plumbing-south', 'Plomberie Rive-Sud', 'plumbing', ['Longueuil'], ['fr']),
  contractor('electrical', 'Électricité Duval', 'electrical', ['Montréal', 'Laval'], ['fr', 'en']),
  contractor('electrical-quebec', 'Électro Capitale', 'electrical', ['Québec'], ['fr']),
  contractor('drywall', 'Gypse Pro', 'drywall', ['Montréal', 'Laval', 'Longueuil'], ['fr', 'en', 'pt'], ['painting']),
  contractor('finishing', 'Finition Gagnon', 'finishing', ['Montréal', 'Laval'], ['fr']),
  contractor('grading', 'Terrassement Côté', 'grading', ['Laval', 'Québec'], ['fr']),
  contractor('patio', 'Pavé Uni Bouchard', 'patio', ['Montréal', 'Laval'], ['fr', 'en', 'it']),
  contractor('landscaping', 'Paysagement Vert', 'landscaping', ['Montréal', 'Laval', 'Québec'], ['fr', 'en', 'es'], ['grading']),
  contractor('junk', 'Débarras Express', 'junk removal', ['Montréal', 'Laval', 'Longueuil', 'Québec'], ['fr', 'en']),
  contractor('painting', 'Peinture Lavoie', 'painting', ['Montréal', 'Laval'], ['fr', 'en'], ['finishing']),
  contractor('cleaning', 'Nettoyage Éclat', 'cleaning', ['Montréal', 'Laval', 'Longueuil', 'Québec'], ['fr', 'en', 'es', 'ar'], ['junk removal']),
];

const description = 'Redo my kitchen and move the sink to the island';
const plan = templatePlan(description);
if (plan.status !== 'ready') {
  throw new Error('the demo project must match a plan template');
}

const db = createDatabase(loadConfig().databaseUrl);
try {
  const summary = await seedDemoData(db.pool, {
    passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    // The second homeowner is the "attacker" for the cross-user (IDOR) demo.
    homeowners: [`homeowner@${DOMAIN}`, `other-homeowner@${DOMAIN}`],
    contractors: CONTRACTORS,
    project: { description, region: 'Laval', address: '12 rue des Érables, Laval', tasks: plan.tasks },
    days: 14,
    timeZone: 'America/Montreal',
  });
  console.log(
    `seed: ${summary.users} new users, ${summary.slots} new slots, ${summary.projects} new projects`,
  );
} finally {
  await db.close();
}
