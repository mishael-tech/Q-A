import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { PUBLIC_STATUSES, QUESTION_STATUSES, type QuestionStatus } from '@askbox/shared';
import type { Db } from '../db/client';
import { questions, sessions, type EventRow, type SessionRow } from '../db/schema';

// ---------- QR ----------

export function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
}

export function qrPng(url: string, width = 1024): Promise<Buffer> {
  return QRCode.toBuffer(url, { type: 'png', margin: 2, width, errorCorrectionLevel: 'M' });
}

export function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

// ---------- PDF helpers ----------

/**
 * pdfkit's built-in fonts only cover Windows-1252. Map the naira sign, drop emoji and
 * replace anything else outside that set so PDFs never render garbage.
 */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
export function pdfSafe(text: string): string {
  return text
    .replace(/₦/g, 'N')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\uFE0F|\u200D/g, '')
    .replace(/[^\n\t\x20-\x7e\xa0-\xff]/g, (c) => (WIN_ANSI_EXTRA.has(c) ? c : '?'));
}

function collect(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
}

function logoBuffer(event: EventRow): Buffer | null {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(event.logoDataUrl ?? '');
  return m ? Buffer.from(m[2]!, 'base64') : null;
}

// ---------- Table cards ----------

const A6: [number, number] = [297.64, 419.53];

/** Printable A6 table card(s): branding, big QR, short URL and "Ask anonymously". */
export async function tableCardsPdf(opts: {
  event: EventRow;
  url: string;
  subtitle?: string;
  copies?: number;
}): Promise<Buffer> {
  const { event, url } = opts;
  const doc = new PDFDocument({
    size: A6,
    margin: 0,
    info: { Title: `${event.name} — table card` },
  });
  const out = collect(doc);
  const qr = await qrPng(url, 900);
  const logo = logoBuffer(event);
  const [w, h] = A6;
  const copies = Math.min(Math.max(opts.copies ?? 1, 1), 50);

  for (let i = 0; i < copies; i++) {
    if (i > 0) doc.addPage({ size: A6, margin: 0 });
    doc.rect(0, 0, w, 78).fill(event.primaryColor);
    let titleX = 20;
    if (logo) {
      try {
        doc.image(logo, 18, 17, { fit: [44, 44] });
        titleX = 72;
      } catch {
        /* unsupported image: skip */
      }
    }
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(17)
      .text(pdfSafe(event.name), titleX, 22, {
        width: w - titleX - 18,
        height: 40,
        ellipsis: true,
      });
    if (opts.subtitle) {
      doc
        .font('Helvetica')
        .fontSize(9)
        .text(pdfSafe(opts.subtitle), titleX, 52, {
          width: w - titleX - 18,
          height: 14,
          ellipsis: true,
        });
    }

    doc.fillColor('#111111').font('Helvetica-Bold').fontSize(24).text('Ask anonymously', 0, 98, {
      width: w,
      align: 'center',
    });
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#444444')
      .text('Scan to send a question to the speakers.', 0, 128, { width: w, align: 'center' })
      .text("We don't collect your name, number or IP address.", 24, 142, {
        width: w - 48,
        align: 'center',
      });

    const qrSize = 176;
    doc.image(qr, (w - qrSize) / 2, 176, { width: qrSize, height: qrSize });
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#111111')
      .text(pdfSafe(shortUrl(url)), 10, 362, { width: w - 20, align: 'center' });
    doc.rect(0, h - 14, w, 14).fill(event.primaryColor);
  }
  doc.end();
  return out;
}

// ---------- Question exports ----------

export type ExportScope = 'public' | 'answered' | 'all';

export interface ExportRow {
  session: string;
  question: string;
  status: QuestionStatus;
  upvotes: number;
  pinned: boolean;
  submittedAt: Date;
  answeredAt: Date | null;
}

/**
 * Rows for CSV/PDF export. Contains no identifying data: no names, no hashes and only the
 * moderator-edited text (edits often remove identifying details). Merged duplicates are left out.
 */
export async function exportRows(
  db: Db,
  eventId: string,
  opts: { sessionId?: string; scope: ExportScope },
): Promise<ExportRow[]> {
  const statuses: QuestionStatus[] =
    opts.scope === 'all'
      ? [...QUESTION_STATUSES]
      : opts.scope === 'answered'
        ? ['answered']
        : [...PUBLIC_STATUSES];
  const rows = await db
    .select({ q: questions, s: sessions })
    .from(questions)
    .innerJoin(sessions, eq(sessions.id, questions.sessionId))
    .where(
      and(
        eq(sessions.eventId, eventId),
        opts.sessionId ? eq(sessions.id, opts.sessionId) : undefined,
        isNull(questions.mergedIntoId),
        inArray(questions.status, statuses),
      ),
    )
    .orderBy(asc(sessions.position), asc(questions.createdAt));
  return rows.map(({ q, s }) => ({
    session: s.title,
    question: q.editedBody ?? q.body,
    status: q.status,
    upvotes: q.upvoteCount,
    pinned: q.pinned,
    submittedAt: q.createdAt,
    answeredAt: q.answeredAt,
  }));
}

function csvCell(v: string | number | boolean | null): string {
  let s = v === null ? '' : String(v);
  // Neutralise spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: ExportRow[]): string {
  const header = [
    'session',
    'question',
    'status',
    'upvotes',
    'pinned',
    'submitted_at',
    'answered_at',
  ];
  const lines = rows.map((r) =>
    [
      r.session,
      r.question,
      r.status,
      r.upvotes,
      r.pinned,
      r.submittedAt.toISOString(),
      r.answeredAt?.toISOString() ?? null,
    ]
      .map(csvCell)
      .join(','),
  );
  // BOM so Excel opens UTF-8 (₦, accents, emoji) correctly.
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

export async function questionsPdf(
  event: EventRow,
  rows: ExportRow[],
  title: string,
): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: title } });
  const out = collect(doc);
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#111111').text(pdfSafe(event.name));
  doc.font('Helvetica').fontSize(11).fillColor('#555555').text(pdfSafe(title));
  doc
    .moveDown(0.3)
    .fontSize(9)
    .text(
      `Exported ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${rows.length} questions`,
    );

  let current = '';
  let n = 0;
  for (const r of rows) {
    if (r.session !== current) {
      current = r.session;
      n = 0;
      doc
        .moveDown(1)
        .font('Helvetica-Bold')
        .fontSize(14)
        .fillColor(event.primaryColor)
        .text(pdfSafe(current));
      doc.moveDown(0.3);
    }
    n += 1;
    doc
      .font('Helvetica')
      .fontSize(11)
      .fillColor('#111111')
      .text(`${n}. ${pdfSafe(r.question)}`, { paragraphGap: 2 });
    doc
      .fontSize(8.5)
      .fillColor('#777777')
      .text(
        `${r.status}${r.pinned ? ' · pinned' : ''} · ${r.upvotes} upvote${r.upvotes === 1 ? '' : 's'} · ${r.submittedAt
          .toISOString()
          .slice(11, 16)} UTC`,
        { paragraphGap: 8 },
      );
  }
  if (!rows.length)
    doc.moveDown().fontSize(11).fillColor('#555555').text('No questions to export.');
  doc.end();
  return out;
}

// ---------- Stats ----------

export interface SessionStats {
  sessionId: string;
  title: string;
  total: number;
  byStatus: Record<QuestionStatus, number>;
  merged: number;
  approvalRate: number | null;
  upvotes: number;
}

export interface EventStats {
  sessions: SessionStats[];
  totals: { questions: number; approvalRate: number | null; upvotes: number };
  /** Submissions per 15-minute bucket (ISO start time → count). */
  timeline: { at: string; count: number }[];
  peak: { at: string; count: number } | null;
}

export async function eventStats(
  db: Db,
  eventId: string,
  sessionRows: SessionRow[],
): Promise<EventStats> {
  const rows = await db
    .select({
      sessionId: questions.sessionId,
      status: questions.status,
      mergedIntoId: questions.mergedIntoId,
      upvoteCount: questions.upvoteCount,
      createdAt: questions.createdAt,
    })
    .from(questions)
    .innerJoin(sessions, eq(sessions.id, questions.sessionId))
    .where(eq(sessions.eventId, eventId));

  const empty = () =>
    Object.fromEntries(QUESTION_STATUSES.map((s) => [s, 0])) as Record<QuestionStatus, number>;
  const per = new Map<string, SessionStats>(
    sessionRows.map((s) => [
      s.id,
      {
        sessionId: s.id,
        title: s.title,
        total: 0,
        byStatus: empty(),
        merged: 0,
        approvalRate: null,
        upvotes: 0,
      },
    ]),
  );
  const buckets = new Map<number, number>();
  const BUCKET = 15 * 60 * 1000;

  for (const r of rows) {
    const s = per.get(r.sessionId);
    if (!s) continue;
    s.total += 1;
    if (r.mergedIntoId) s.merged += 1;
    else s.byStatus[r.status] += 1;
    s.upvotes += r.upvoteCount;
    const b = Math.floor(r.createdAt.getTime() / BUCKET) * BUCKET;
    buckets.set(b, (buckets.get(b) ?? 0) + 1);
  }

  // Approval rate = accepted (incl. merged duplicates) ÷ decided (excludes still-pending).
  const rate = (s: { byStatus: Record<QuestionStatus, number>; merged: number }) => {
    const accepted = s.byStatus.approved + s.byStatus.answering + s.byStatus.answered + s.merged;
    const decided = accepted + s.byStatus.rejected;
    return decided ? accepted / decided : null;
  };
  const list = [...per.values()].map((s) => ({ ...s, approvalRate: rate(s) }));
  const sum = list.reduce(
    (acc, s) => {
      for (const k of QUESTION_STATUSES) acc.byStatus[k] += s.byStatus[k];
      acc.merged += s.merged;
      return acc;
    },
    { byStatus: empty(), merged: 0 },
  );
  const timeline = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, count]) => ({ at: new Date(t).toISOString(), count }));
  const peak = timeline.reduce<{ at: string; count: number } | null>(
    (best, x) => (!best || x.count > best.count ? x : best),
    null,
  );

  return {
    sessions: list,
    totals: {
      questions: rows.length,
      approvalRate: rate(sum),
      upvotes: list.reduce((a, s) => a + s.upvotes, 0),
    },
    timeline,
    peak,
  };
}
