import { createHmac, timingSafeEqual } from 'node:crypto';

export function bookingKey(id: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('Set AUTH_SECRET to a random value of at least 32 characters.');
  return createHmac('sha256', secret).update('booking-management:').update(id).digest('base64url');
}

export function validBookingKey(id: string, authorization?: string) {
  const token = authorization?.match(/^Booking ([A-Za-z0-9_-]{43})$/)?.[1];
  return Boolean(token && timingSafeEqual(Buffer.from(token), Buffer.from(bookingKey(id))));
}

export function bookingManageLink(id: string) {
  const frontend = process.env.FRONTEND_URL?.split(',')[0]?.trim() || 'http://localhost:5173';
  return `${frontend.replace(/\/+$/, '')}/booking-manage/${encodeURIComponent(id)}#${bookingKey(id)}`;
}
