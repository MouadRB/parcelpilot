import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AuthUser, Database, Queryable, Role, logger } from '@ecom/common';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  customer_id: string | null;
  created_at: Date;
}

const BCRYPT_ROUNDS = 10;
// Compared against when the user does not exist, so both paths cost the same time.
const DUMMY_HASH = bcrypt.hashSync('timing-attack-protection', BCRYPT_ROUNDS);

export function toAuthUser(row: UserRow): AuthUser {
  return { id: row.id, email: row.email, role: row.role, customerId: row.customer_id };
}

export function toPublicUser(row: UserRow) {
  return { id: row.id, email: row.email, role: row.role, customerId: row.customer_id, createdAt: row.created_at };
}

export class UserRepository {
  constructor(private readonly db: Database) {}

  async findByEmail(email: string): Promise<UserRow | null> {
    const { rows } = await this.db.query<UserRow>('users.find_by_email', 'SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
    return rows[0] ?? null;
  }

  async findById(id: string): Promise<UserRow | null> {
    const { rows } = await this.db.query<UserRow>('users.find_by_id', 'SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async list(limit: number, offset: number): Promise<UserRow[]> {
    const { rows } = await this.db.query<UserRow>(
      'users.list',
      'SELECT * FROM users ORDER BY created_at DESC LIMIT $1 OFFSET $2',
      [limit, offset],
    );
    return rows;
  }

  async create(
    input: { email: string; password: string; role: Role; customerId: string | null },
    client?: Queryable,
  ): Promise<UserRow> {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const { rows } = await this.db.query<UserRow>(
      'users.insert',
      `INSERT INTO users (id, email, password_hash, role, customer_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [crypto.randomUUID(), input.email.toLowerCase(), passwordHash, input.role, input.customerId],
      client,
    );
    return rows[0]!;
  }

  /** Verifies credentials in constant-ish time; returns the user or null. */
  async verifyCredentials(email: string, password: string): Promise<UserRow | null> {
    const user = await this.findByEmail(email);
    const valid = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    return user && valid ? user : null;
  }

  /** Seeds the bootstrap admin and staff accounts (idempotent). */
  async seed(accounts: Array<{ email: string; password: string; role: Role }>): Promise<void> {
    for (const account of accounts) {
      if (await this.findByEmail(account.email)) continue;
      try {
        await this.create({ ...account, customerId: null });
        logger.info('users.seeded', `Seeded ${account.role} account`, { email: account.email, role: account.role });
      } catch (error) {
        // another replica may have inserted it concurrently
        if ((error as { code?: string }).code !== '23505') throw error;
      }
    }
  }
}
