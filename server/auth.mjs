import crypto from 'node:crypto';
import * as db from './db.mjs';
import { HttpError } from './http.mjs';

const COOKIE = 'kiip_sid';
const SESSION_HOURS = 12;

export function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new HttpError(500, '서버 설정 오류: SESSION_SECRET 환경변수(16자 이상)가 필요합니다.');
  return s;
}

export function hmac(data) {
  return crypto.createHmac('sha256', secret()).update(data).digest('base64url');
}

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function sign(obj) {
  const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${payload}.${hmac(payload)}`;
}

export function unsign(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig || !safeEqual(hmac(payload), sig)) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString());
  } catch {
    return null;
  }
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [, salt, hash] = stored.split('$');
  const calc = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}

const PW_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
export function randomPassword(len = 8) {
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => PW_CHARS[b % PW_CHARS.length]).join('');
}

export function masterUsername() {
  return (process.env.MASTER_USERNAME || 'master').trim().toLowerCase();
}

function masterUser() {
  return { id: 'master', username: masterUsername(), name: '마스터', role: 'master', active: true, tv: 0 };
}

export function publicUser(u) {
  if (!u) return null;
  const { passwordHash, tv, ...rest } = u;
  return rest;
}

export async function login(username, password) {
  username = String(username || '').trim().toLowerCase();
  if (!username || !password) return null;
  if (username === masterUsername()) {
    const mp = process.env.MASTER_PASSWORD;
    if (!mp) throw new HttpError(500, '서버 설정 오류: MASTER_PASSWORD 환경변수가 필요합니다.');
    return safeEqual(password, mp) ? masterUser() : null;
  }
  const idx = await db.get(`uname/${username}`);
  if (!idx) return null;
  const u = await db.get(`user/${idx.id}`);
  if (!u || !u.active || !verifyPassword(password, u.passwordHash)) return null;
  return u;
}

export function sessionCookie(user) {
  const exp = Date.now() + SESSION_HOURS * 3600e3;
  const token = sign({ uid: user.id, tv: user.tv || 0, exp });
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`;
}

export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export async function currentUser(req) {
  const s = unsign(parseCookies(req.headers.get('cookie'))[COOKIE]);
  if (!s || !s.exp || s.exp < Date.now()) return null;
  if (s.uid === 'master') return masterUser();
  const u = await db.get(`user/${s.uid}`);
  if (!u || !u.active || (u.tv || 0) !== s.tv) return null;
  return u;
}
