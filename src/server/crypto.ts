import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';
import Stripe from 'stripe';

/**
 * Cryptographic helpers for HMAC-signed single-use QR ticket tokens,
 * short-lived in-memory portfolio demo tokens, cron authentication,
 * Stripe test-mode validation, and PDF receipt streaming.
 */

const runtimeQrSecret =
  process.env['QR_SIGNING_SECRET']?.trim() || crypto.randomBytes(32).toString('hex');

export function signQrToken(payload: {
  ticketCode: string;
  bookingId: number;
  showtimeId: number;
}): string {
  const encoded = Buffer.from(
    JSON.stringify({
      tc: payload.ticketCode,
      bid: payload.bookingId,
      sid: payload.showtimeId,
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', runtimeQrSecret)
    .update(encoded)
    .digest('base64url');
  return `LUM1.${encoded}.${sig}`;
}

export function verifyQrToken(
  token: string,
  secretOverride?: string,
): { ticketCode: string; bookingId: number; showtimeId: number } | null {
  const secret = secretOverride ?? runtimeQrSecret;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'LUM1') return null;
  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      tc?: unknown;
      bid?: unknown;
      sid?: unknown;
    };
    if (
      typeof parsed.tc !== 'string' ||
      typeof parsed.bid !== 'number' ||
      typeof parsed.sid !== 'number'
    ) {
      return null;
    }
    return {
      ticketCode: parsed.tc,
      bookingId: parsed.bid,
      showtimeId: parsed.sid,
    };
  } catch {
    return null;
  }
}

const runtimeSessionSecret =
  process.env['DEMO_TOKEN_SECRET']?.trim() || crypto.randomBytes(32).toString('hex');

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derived.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (!storedHash) return resolve(false);
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) {
      return resolve(false);
    }
    const [, salt, expectedHex] = parts;
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return resolve(false);
      const a = derived;
      const b = Buffer.from(expectedHex, 'hex');
      if (a.length !== b.length) return resolve(false);
      resolve(crypto.timingSafeEqual(a, b));
    });
  });
}

function signTokenWithPrefix(
  prefix: 'DEMO' | 'USR',
  user: { uid: string; email: string; role: 'USER' | 'ADMIN'; name: string },
  ttlSeconds: number,
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = Buffer.from(
    JSON.stringify({ uid: user.uid, email: user.email, role: user.role, name: user.name, exp }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', runtimeSessionSecret)
    .update(`${prefix}.${body}`)
    .digest('base64url');
  return `${prefix}.${body}.${sig}`;
}

function verifyTokenWithPrefix(
  prefix: 'DEMO' | 'USR',
  token: string,
): { uid: string; email: string; role: 'USER' | 'ADMIN'; name: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== prefix) return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;

  const expected = crypto
    .createHmac('sha256', runtimeSessionSecret)
    .update(`${prefix}.${body}`)
    .digest('base64url');

  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      role?: 'USER' | 'ADMIN';
      name?: string;
      exp?: number;
    };
    if (
      !parsed.uid ||
      !parsed.email ||
      (parsed.role !== 'USER' && parsed.role !== 'ADMIN') ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return {
      uid: parsed.uid,
      email: parsed.email,
      role: parsed.role,
      name: parsed.name ?? parsed.email,
    };
  } catch {
    return null;
  }
}

export function signDemoToken(user: {
  uid: string;
  email: string;
  role: 'USER' | 'ADMIN';
  name: string;
}): string {
  return signTokenWithPrefix('DEMO', user, 60 * 60 * 4);
}

export function verifyDemoToken(token: string) {
  return verifyTokenWithPrefix('DEMO', token);
}

export function signUserToken(user: {
  uid: string;
  email: string;
  role: 'USER' | 'ADMIN';
  name: string;
}): string {
  return signTokenWithPrefix('USR', user, 60 * 60 * 12);
}

export function verifyUserToken(token: string) {
  return verifyTokenWithPrefix('USR', token);
}

export function verifyCronSecret(providedHeader: string | undefined): boolean {
  const expected = process.env['CRON_SECRET']?.trim();
  if (!expected || !providedHeader) return false;
  const clean = providedHeader.startsWith('Bearer ')
    ? providedHeader.slice('Bearer '.length).trim()
    : providedHeader.trim();
  const a = Buffer.from(clean, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Returns a Stripe test-mode client only when a valid test key is configured.
 * Explicitly rejects live secret keys so accidental real charges are impossible.
 */
export function getStripeTestClient(): Stripe | null {
  const key = process.env['STRIPE_SECRET_KEY']?.trim();
  if (!key) return null;
  if (key.startsWith('sk_live_')) {
    throw new Error('Portfolio demo forbids live Stripe keys. Use a sk_test_ key only.');
  }
  if (!key.startsWith('sk_test_')) {
    return null;
  }
  return new Stripe(key);
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  signature: string,
  webhookSecret: string,
  stripeClient?: Stripe,
): Stripe.Event {
  const client = stripeClient ?? new Stripe('sk_test_placeholder_for_signature_check');
  return client.webhooks.constructEvent(rawBody, signature, webhookSecret);
}

export interface ReceiptPdfInput {
  receiptNumber: string;
  bookingDate: string;
  status: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  movieTitle: string;
  showtimeLabel: string;
  hallName: string;
  seatLabels: string[];
  subtotalLabel: string;
  vipLabel: string;
  taxLabel: string;
  totalLabel: string;
  ticketCode: string;
  qrDataUrl: string;
  attendeePhotoPath?: string | null;
}

export function generateReceiptPdfBuffer(input: ReceiptPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header band
    doc.rect(0, 0, doc.page.width, 108).fill('#0B0C0E');
    doc.fillColor('#E5A93C').fontSize(26).font('Helvetica-Bold').text('LUMIÈRE CINEMA', 48, 34);
    doc
      .fillColor('#9CA3AF')
      .fontSize(10)
      .font('Helvetica')
      .text('DIGITAL TICKET & RECEIPT  •  DEMO — NO REAL PAYMENT', 48, 68);

    doc
      .fillColor('#F3F4F6')
      .fontSize(11)
      .font('Helvetica-Bold')
      .text(`Receipt #${input.receiptNumber}`, 360, 40, { align: 'right', width: 187 });
    doc
      .fillColor('#9CA3AF')
      .fontSize(9)
      .font('Helvetica')
      .text(`Issued: ${input.bookingDate}`, 360, 58, { align: 'right', width: 187 });

    // Movie & screening block
    doc.fillColor('#111827').fontSize(20).font('Helvetica-Bold').text(input.movieTitle, 48, 140);
    doc
      .fillColor('#4B5563')
      .fontSize(11)
      .font('Helvetica')
      .text(`${input.showtimeLabel}  •  ${input.hallName}`, 48, 168);

    doc.moveTo(48, 198).lineTo(547, 198).strokeColor('#E5E7EB').stroke();

    // Optional attendee photo on top right of ticket details
    let hasPhoto = false;
    if (input.attendeePhotoPath) {
      try {
        doc.save();
        doc.roundedRect(469, 210, 78, 78, 6).clip();
        doc.image(input.attendeePhotoPath, 469, 210, { fit: [78, 78], align: 'center', valign: 'center' });
        doc.restore();
        doc.roundedRect(469, 210, 78, 78, 6).strokeColor('#D1D5DB').stroke();
        doc
          .fillColor('#6B7280')
          .fontSize(7)
          .font('Helvetica-Bold')
          .text('ATTENDEE PHOTO', 465, 292, { width: 86, align: 'center' });
        hasPhoto = true;
      } catch (err) {
        console.warn('Skipping unreadable attendee photo in PDF:', err);
      }
    }

    // Two-column metadata (adjust width if attendee photo is displayed)
    const seatsX = hasPhoto ? 275 : 300;
    doc.fillColor('#6B7280').fontSize(9).font('Helvetica-Bold').text('CUSTOMER', 48, 218);
    doc
      .fillColor('#111827')
      .fontSize(11)
      .font('Helvetica')
      .text(input.customerName, 48, 234, { width: hasPhoto ? 215 : 240 })
      .text(input.customerEmail, 48, 250, { width: hasPhoto ? 215 : 240 })
      .text(input.customerPhone || '—', 48, 266, { width: hasPhoto ? 215 : 240 });

    doc.fillColor('#6B7280').fontSize(9).font('Helvetica-Bold').text('SEATS & ENTRY', seatsX, 218);
    doc
      .fillColor('#111827')
      .fontSize(11)
      .font('Helvetica-Bold')
      .text(input.seatLabels.join(', '), seatsX, 234, { width: hasPhoto ? 180 : 240 });
    doc
      .fillColor('#4B5563')
      .fontSize(10)
      .font('Helvetica')
      .text(`Ticket Code: ${input.ticketCode}`, seatsX, 252, { width: hasPhoto ? 180 : 240 })
      .text(`Status: ${input.status}`, seatsX, 268, { width: hasPhoto ? 180 : 240 });

    // Pricing breakdown box
    doc.roundedRect(48, 308, 310, 152, 6).fillAndStroke('#F9FAFB', '#E5E7EB');
    doc.fillColor('#6B7280').fontSize(9).font('Helvetica-Bold').text('PAYMENT SUMMARY', 66, 326);

    const row = (label: string, val: string, y: number, bold = false) => {
      doc
        .fillColor(bold ? '#111827' : '#374151')
        .fontSize(bold ? 12 : 10.5)
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .text(label, 66, y);
      doc.text(val, 220, y, { width: 120, align: 'right' });
    };

    row('Tickets Subtotal', input.subtotalLabel, 354);
    row('VIP Upgrade', input.vipLabel, 376);
    row('Estimated Tax', input.taxLabel, 398);
    doc.moveTo(66, 420).lineTo(340, 420).strokeColor('#D1D5DB').stroke();
    row('Total Paid', input.totalLabel, 430, true);

    // QR Code image on right
    if (input.qrDataUrl.startsWith('data:image/png;base64,')) {
      const base64 = input.qrDataUrl.slice('data:image/png;base64,'.length);
      const qrBuf = Buffer.from(base64, 'base64');
      doc.roundedRect(384, 308, 163, 190, 6).strokeColor('#D1D5DB').stroke();
      doc.image(qrBuf, 400, 322, { width: 130, height: 130 });
      doc
        .fillColor('#374151')
        .fontSize(8.5)
        .font('Helvetica-Bold')
        .text('SINGLE-USE ENTRY QR', 384, 462, { width: 163, align: 'center' });
      doc
        .fillColor('#6B7280')
        .fontSize(7.5)
        .font('Helvetica')
        .text('Signed HMAC token', 384, 476, { width: 163, align: 'center' });
    }

    doc
      .fillColor('#6B7280')
      .fontSize(9)
      .font('Helvetica')
      .text(
        'This receipt was generated by the Lumière Cinema portfolio demo. No real financial charge was processed. Present the QR code once at the screening room entrance.',
        48,
        540,
        { width: 499 },
      );

    doc.end();
  });
}
