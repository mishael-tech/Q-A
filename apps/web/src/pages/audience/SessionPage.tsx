import { Link } from 'wouter';
import { api } from '../../lib/api';
import type { PublicSessionSnapshot } from '../../lib/live';
import { AudienceSession } from './AudienceSession';

/** `/{eventSlug}/s/{sessionSlug}` — direct link to one session. */
export default function SessionPage({ slug, sessionSlug }: { slug: string; sessionSlug: string }) {
  return (
    <AudienceSession
      queryKey={['public-session', slug, sessionSlug]}
      fetcher={() =>
        api<PublicSessionSnapshot>(
          `/api/public/events/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(sessionSlug)}`,
        )
      }
      topSlot={
        <Link href={`/${slug}`} className="text-brand text-sm font-semibold">
          ← All sessions / live session
        </Link>
      }
    />
  );
}
