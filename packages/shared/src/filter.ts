import type { FilterFlag } from './constants';

/**
 * Default blocklist: English profanity and slurs plus common Nigerian Pidgin / Yoruba insults.
 * Admins can edit this list (Admin → Settings). A trailing or leading `*` matches any letters,
 * so `bitch*` catches "bitches". Matching is whole-word and case-insensitive. Leetspeak
 * (`sh1t`, `$hit`) and stretched letters (`fuuuck`) are normalised first.
 *
 * Words that are also common, harmless English words (e.g. "were") are left out on purpose.
 */
export const DEFAULT_BLOCKED_TERMS: readonly string[] = [
  // English profanity
  '*fuck*',
  'shit*',
  'bullshit',
  'bitch*',
  'bastard*',
  'cunt*',
  'asshole*',
  'arsehole*',
  'dickhead*',
  'dick',
  'wanker*',
  'slut*',
  'whore*',
  'pussy',
  'twat*',
  'prick',
  'retard*',
  // Slurs
  'nigger*',
  'nigga*',
  'faggot*',
  'fag',
  'fags',
  'dyke*',
  'tranny',
  'chink*',
  'kike*',
  'spic',
  'coon',
  // Nigerian Pidgin / Yoruba insults and vulgar terms
  'mumu',
  'olodo',
  'werey',
  'weyrey',
  'ashawo',
  'ashewo',
  'oloshi',
  'olosho',
  'yeye',
  'ewu',
  'agbaya',
  'oloriburuku',
  'ode',
  'tif',
  'toto',
  'gbola',
  'bleep',
];

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '!': 'i',
};

/** Lower-cases, strips accents, undoes leetspeak and collapses stretched letters. */
export function normaliseForMatching(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[013457@$!]/g, (c) => LEET[c] ?? c)
    .replace(/(\p{L})\1{2,}/gu, '$1');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termToPattern(term: string): string | null {
  const t = normaliseForMatching(term.trim());
  if (!t || t === '*') return null;
  return t
    .split('*')
    .map((part) => escapeRegex(part).replace(/\s+/g, '\\s+'))
    .join('\\p{L}*');
}

export interface CompiledFilter {
  terms: readonly string[];
  profanity: RegExp | null;
}

export function compileFilter(terms: readonly string[] = DEFAULT_BLOCKED_TERMS): CompiledFilter {
  const patterns = terms.map(termToPattern).filter((p): p is string => !!p);
  return {
    terms,
    profanity: patterns.length
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${patterns.join('|')})(?![\\p{L}\\p{N}])`, 'giu')
      : null,
  };
}

const EMAIL_RE =
  /[\p{L}\p{N}._%+-]+\s*(?:@|\(at\)|\[at\])\s*[\p{L}\p{N}-]+\s*(?:\.|\(dot\)|\[dot\])\s*[a-z]{2,}/giu;
// Nigerian mobiles: 080x / 070x / 090x / 081x … or +234 / 234 prefix, with optional separators.
const NG_PHONE_RE = /(?:\+?234[\s.-]?|\b0)[789][01]\d(?:[\s.-]?\d){7}\b/g;
const INTL_PHONE_RE = /\+\d(?:[\s.-]?\d){7,14}\b/g;
const LONG_DIGITS_RE = /\b\d{10,}\b/g;
const LINK_RE =
  /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|ng|net|org|io|info|biz|xyz)(?:\/\S*)?(?![\p{L}\p{N}])/giu;
const HANDLE_RE = /(?:^|[\s(])@[A-Za-z0-9_.]{3,30}\b/g;

export interface FilterResult {
  flagged: boolean;
  flags: FilterFlag[];
  /** The offending fragments, so moderators can see why something was flagged. */
  matches: string[];
}

function collect(re: RegExp, text: string): string[] {
  re.lastIndex = 0;
  return Array.from(text.matchAll(re), (m) => m[0].trim());
}

/** Checks a question for profanity, slurs and contact details (phone, email, link, handle). */
export function analyseText(text: string, filter: CompiledFilter): FilterResult {
  const flags = new Set<FilterFlag>();
  const matches: string[] = [];
  const add = (flag: FilterFlag, found: string[]) => {
    if (found.length) {
      flags.add(flag);
      matches.push(...found);
    }
  };

  const emails = collect(EMAIL_RE, text);
  add('email', emails);
  // Strip emails before looking for links/handles so one address isn't reported three times.
  const withoutEmails = emails.reduce((acc, e) => acc.replace(e, ' '), text);

  add('phone', [
    ...new Set([
      ...collect(NG_PHONE_RE, withoutEmails),
      ...collect(INTL_PHONE_RE, withoutEmails),
      ...collect(LONG_DIGITS_RE, withoutEmails),
    ]),
  ]);
  add('link', collect(LINK_RE, withoutEmails));
  add('handle', collect(HANDLE_RE, withoutEmails));

  if (filter.profanity) add('profanity', collect(filter.profanity, normaliseForMatching(text)));

  return { flagged: flags.size > 0, flags: [...flags], matches: [...new Set(matches)] };
}
