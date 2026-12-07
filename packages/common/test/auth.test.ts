import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import {
  InvalidTokenError,
  JWT_AUDIENCE,
  JWT_ISSUER,
  canAccessCustomerResource,
  hasPermission,
  signAccessToken,
  verifyAccessToken,
} from '../src/auth';
import type { AuthUser } from '../src/context';

const customer: AuthUser = { id: 'u-1', role: 'customer', email: 'c@x.io', customerId: 'cust-1' };
const staff: AuthUser = { id: 'u-2', role: 'staff', email: 's@x.io', customerId: null };
const admin: AuthUser = { id: 'u-3', role: 'admin', email: 'a@x.io', customerId: null };

describe('JWT', () => {
  it('round-trips the user context', () => {
    const token = signAccessToken(customer, 60);
    expect(verifyAccessToken(token)).toEqual(customer);
  });

  it('rejects expired tokens', () => {
    const token = signAccessToken(customer, -10);
    expect(() => verifyAccessToken(token)).toThrow(InvalidTokenError);
  });

  it('rejects tokens signed with another secret', () => {
    const forged = jwt.sign({ role: 'admin', email: 'x', type: 'access' }, 'another-secret-another-secret-123456', {
      subject: 'evil',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    expect(() => verifyAccessToken(forged)).toThrow(InvalidTokenError);
  });

  it('rejects the "none" algorithm', () => {
    const unsigned = jwt.sign({ role: 'admin', email: 'x', type: 'access' }, '', {
      algorithm: 'none',
      subject: 'evil',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    expect(() => verifyAccessToken(unsigned)).toThrow(InvalidTokenError);
  });
});

describe('RBAC', () => {
  it('gives admin every permission', () => {
    expect(hasPermission(admin, 'orders:delete')).toBe(true);
    expect(hasPermission(admin, 'users:create')).toBe(true);
  });

  it('lets staff view all orders and update their status, but not delete', () => {
    expect(hasPermission(staff, 'orders:read:all')).toBe(true);
    expect(hasPermission(staff, 'orders:update_status')).toBe(true);
    expect(hasPermission(staff, 'orders:delete')).toBe(false);
  });

  it('lets customers create orders and only read their own', () => {
    expect(hasPermission(customer, 'orders:create')).toBe(true);
    expect(hasPermission(customer, 'orders:read:all')).toBe(false);
    expect(canAccessCustomerResource(customer, 'cust-1', 'orders:read:all', 'orders:read:own')).toBe(true);
    expect(canAccessCustomerResource(customer, 'cust-2', 'orders:read:all', 'orders:read:own')).toBe(false);
    expect(canAccessCustomerResource(staff, 'cust-2', 'orders:read:all', 'orders:read:own')).toBe(true);
  });
});
