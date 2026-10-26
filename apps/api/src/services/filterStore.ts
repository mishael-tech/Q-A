import { eq } from 'drizzle-orm';
import { compileFilter, DEFAULT_BLOCKED_TERMS, type CompiledFilter } from '@askbox/shared';
import type { Db } from '../db/client';
import { settings } from '../db/schema';

const KEY = 'filter.terms';
const CACHE_MS = 30_000;

/** Loads the admin-configurable blocklist, compiled and cached for 30 s. */
export class FilterStore {
  private cache: { filter: CompiledFilter; at: number } | null = null;

  constructor(private db: Db) {}

  async getTerms(): Promise<string[]> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, KEY));
    return Array.isArray(row?.value) ? (row.value as string[]) : [...DEFAULT_BLOCKED_TERMS];
  }

  async get(): Promise<CompiledFilter> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.filter;
    const filter = compileFilter(await this.getTerms());
    this.cache = { filter, at: Date.now() };
    return filter;
  }

  async setTerms(terms: string[]): Promise<void> {
    const clean = [...new Set(terms.map((t) => t.trim().toLowerCase()).filter(Boolean))];
    await this.db
      .insert(settings)
      .values({ key: KEY, value: clean })
      .onConflictDoUpdate({ target: settings.key, set: { value: clean, updatedAt: new Date() } });
    this.cache = null;
  }
}
