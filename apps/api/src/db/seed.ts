/**
 * Seeds an admin user and the sample "Love & Money 2026" event with three sessions.
 * Safe to run more than once: existing rows are left alone.
 *
 *   SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='long-password' pnpm db:seed
 */
import { eq } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { DEFAULT_BLOCKED_TERMS } from '@askbox/shared';
import type { Db } from './client';
import { createPgDb } from './client';
import { events, sessions, settings, staffUsers } from './schema';
import { hashPassword } from '../lib/auth';
import { randomToken, tempPassword } from '../lib/crypto';

export const SAMPLE_EVENT_SLUG = 'love-and-money-2026';

export async function seed(
  db: Db,
  opts: { adminEmail: string; adminPassword?: string; adminName?: string },
): Promise<{ adminPassword: string | null; eventId: string }> {
  let adminPassword: string | null = null;
  const email = opts.adminEmail.trim().toLowerCase();
  const [existingAdmin] = await db.select().from(staffUsers).where(eq(staffUsers.email, email));
  if (!existingAdmin) {
    adminPassword = opts.adminPassword ?? tempPassword();
    await db.insert(staffUsers).values({
      name: opts.adminName ?? 'Organizer',
      email,
      passwordHash: await hashPassword(adminPassword),
      role: 'admin',
      mustChangePassword: !opts.adminPassword,
    });
  }

  await db
    .insert(settings)
    .values({ key: 'filter.terms', value: [...DEFAULT_BLOCKED_TERMS] })
    .onConflictDoNothing();

  let [event] = await db.select().from(events).where(eq(events.slug, SAMPLE_EVENT_SLUG));
  if (!event) {
    [event] = await db
      .insert(events)
      .values({
        name: 'Love & Money 2026',
        slug: SAMPLE_EVENT_SLUG,
        date: '2026-12-11',
        venue: 'Dinner & Award Night',
        primaryColor: '#be123c',
        status: 'live',
        anonSalt: randomToken(32),
      })
      .returning();
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 11, h - 1, m)); // WAT = UTC+1
    await db.insert(sessions).values([
      {
        eventId: event!.id,
        title: "Money Talks Before 'I Do'",
        slug: 'money-before-i-do',
        speakers: 'Panel: financial planner & marriage counsellor',
        startsAt: at(18, 30),
        position: 0,
        status: 'scheduled',
      },
      {
        eventId: event!.id,
        title: 'Love, In-laws & Family Finances',
        slug: 'family-finances',
        speakers: 'Fireside chat',
        startsAt: at(20, 0),
        position: 1,
        status: 'scheduled',
      },
      {
        eventId: event!.id,
        title: 'Building Wealth Together',
        slug: 'wealth-together',
        speakers: 'Keynote + open Q&A',
        startsAt: at(21, 30),
        position: 2,
        status: 'scheduled',
        allowOptionalName: true,
      },
    ]);
  }
  return { adminPassword, eventId: event!.id };
}

// Run directly: `tsx src/db/seed.ts` or `node dist/seed.js`.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { loadEnv } = await import('../env');
  const env = loadEnv();
  const { db, close } = createPgDb(env.DATABASE_URL, 1);
  try {
    const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@askbox.local';
    const result = await seed(db, {
      adminEmail: email,
      adminPassword: process.env.SEED_ADMIN_PASSWORD || undefined,
    });
    console.log(
      `Seeded event "${SAMPLE_EVENT_SLUG}" → ${env.PUBLIC_BASE_URL}/${SAMPLE_EVENT_SLUG}`,
    );
    if (result.adminPassword && !process.env.SEED_ADMIN_PASSWORD) {
      console.log(
        `Admin: ${email}  temporary password: ${result.adminPassword}  (change it after first login)`,
      );
    } else if (result.adminPassword) {
      console.log(`Admin: ${email} (password from SEED_ADMIN_PASSWORD)`);
    } else {
      console.log(`Admin ${email} already exists; password unchanged.`);
    }
  } finally {
    await close();
  }
}
