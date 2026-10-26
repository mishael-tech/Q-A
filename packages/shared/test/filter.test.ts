import { describe, expect, it } from 'vitest';
import { analyseText, compileFilter, normaliseForMatching } from '../src';

const filter = compileFilter();
const check = (t: string) => analyseText(t, filter);

describe('profanity filter', () => {
  it('passes ordinary relationship and money questions', () => {
    for (const t of [
      'How do we split bills when one partner earns 5,000,000 naira and the other earns 200,000?',
      'Should couples have a joint account before marriage?',
      'What if my in-laws expect monthly support? We were not prepared.',
      'Is it ok to save 20% of salary in 2027?',
      'Assessment of shared assets: who keeps the house?',
      'My spouse is a classic spendthrift. Help!',
    ]) {
      expect(check(t), t).toMatchObject({ flagged: false });
    }
  });

  it('flags English profanity, including variants', () => {
    expect(check('What the fuck is a budget').flags).toContain('profanity');
    expect(check('this is SH1T advice').flags).toContain('profanity');
    expect(check('motherfucking landlord').flags).toContain('profanity');
    expect(check('fuuuuck').flags).toContain('profanity');
    expect(check('bitches be like').flags).toContain('profanity');
  });

  it('flags Nigerian Pidgin insults', () => {
    expect(check('Your husband na mumu').flags).toContain('profanity');
    expect(check('see this werey o').flags).toContain('profanity');
    expect(check('she be ashawo?').flags).toContain('profanity');
  });

  it('does not flag words that only contain a blocked word', () => {
    expect(check('scunthorpe class assessment').flagged).toBe(false);
    expect(check('Cocktail bar or dinner date?').flagged).toBe(false);
  });

  it('respects a custom term list', () => {
    const custom = compileFilter(['kobo thief']);
    expect(analyseText('he is a KOBO   thief', custom).flags).toEqual(['profanity']);
    expect(analyseText('what the fuck', custom).flagged).toBe(false);
  });

  it('normalises leetspeak and accents', () => {
    expect(normaliseForMatching('$h1t Café')).toBe('shit cafe');
  });
});

describe('contact-info filter', () => {
  it('flags Nigerian phone numbers in different formats', () => {
    for (const t of [
      'call me 08031234567',
      'my number is 0803 123 4567',
      '+234 803 123 4567 text me',
      '2348031234567',
      '0703-123-4567',
    ]) {
      expect(check(t).flags, t).toContain('phone');
    }
  });

  it('flags international numbers but not money amounts', () => {
    expect(check('whatsapp +44 7700 900123').flags).toContain('phone');
    expect(check('I owe 2,500,000 and earn 350000 monthly').flagged).toBe(false);
  });

  it('flags emails, links and social handles', () => {
    expect(check('mail me at ada.obi@gmail.com').flags).toEqual(['email']);
    expect(check('ada (at) gmail (dot) com').flags).toContain('email');
    expect(check('see https://example.com/x').flags).toContain('link');
    expect(check('check mybiz.ng').flags).toContain('link');
    expect(check('DM @ada_money on IG').flags).toContain('handle');
  });

  it('reports the matched fragments for moderators', () => {
    const r = check('text 08031234567 or ada@x.com');
    expect(r.matches).toEqual(expect.arrayContaining(['08031234567', 'ada@x.com']));
  });
});
