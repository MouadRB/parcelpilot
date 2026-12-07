import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  addressSchema,
  authenticate,
  canAccessCustomerResource,
  conflict,
  createCounter,
  forbidden,
  logger,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
} from '@ecom/common';
import { Customer, CustomerRepository } from './repository';

const customerOperationsTotal = createCounter({
  name: 'customer_operations_total',
  help: 'Customer operations by type and result',
  labelNames: ['operation', 'result'] as const,
});
const customerLookupsTotal = createCounter({
  name: 'customer_lookups_total',
  help: 'Customer lookups by caller type (public API or internal service call) and result',
  labelNames: ['source', 'result'] as const,
});

const createSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().trim().max(30).nullish(),
  address: addressSchema.nullish(),
});
const updateSchema = createSchema.partial().refine((value) => Object.keys(value).length > 0, 'At least one field is required');
const listSchema = paginationSchema.extend({ search: z.string().trim().max(100).optional() });

async function assertEmailAvailable(customers: CustomerRepository, email: string, exceptId?: string): Promise<void> {
  const existing = await customers.findByEmail(email);
  if (existing && existing.id !== exceptId) throw conflict('EMAIL_ALREADY_USED', 'A customer with this email already exists');
}

export function publicRouter(customers: CustomerRepository): Router {
  const router = Router();
  router.use(authenticate);

  router.get('/', requirePermission('customers:read:all'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const result = await customers.list(filter);
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  router.get('/me', async (req, res) => {
    if (!req.user!.customerId) throw notFound('Customer profile');
    const customer = await customers.findById(req.user!.customerId);
    if (!customer) throw notFound('Customer', req.user!.customerId);
    res.json(customer);
  });

  router.get('/:id', requirePermission('customers:read:own', 'customers:read:all'), async (req: Request, res) => {
    const id = parseUuid(req.params.id);
    if (!canAccessCustomerResource(req.user!, id, 'customers:read:all', 'customers:read:own')) throw forbidden();
    const customer = await customers.findById(id);
    customerLookupsTotal.inc({ source: 'public', result: customer ? 'found' : 'not_found' });
    if (!customer) throw notFound('Customer', id);
    res.json(customer);
  });

  router.post('/', requirePermission('customers:create'), async (req, res) => {
    const input = createSchema.parse(req.body);
    await assertEmailAvailable(customers, input.email);
    const customer = await customers.create(input);
    customerOperationsTotal.inc({ operation: 'create', result: 'success' });
    logger.info('customer.created', 'Customer created', { customerId: customer.id });
    res.status(201).json(customer);
  });

  const update = async (req: Request, res: Response) => {
    const id = parseUuid(req.params.id);
    if (!canAccessCustomerResource(req.user!, id, 'customers:update:any', 'customers:update:own')) throw forbidden();
    const input = updateSchema.parse(req.body);
    if (input.email) await assertEmailAvailable(customers, input.email, id);
    const customer = await customers.update(id, input);
    if (!customer) throw notFound('Customer', id);
    customerOperationsTotal.inc({ operation: 'update', result: 'success' });
    logger.info('customer.updated', 'Customer updated', { customerId: id, fields: Object.keys(input) });
    res.json(customer);
  };
  router.put('/:id', requirePermission('customers:update:own', 'customers:update:any'), update);
  router.patch('/:id', requirePermission('customers:update:own', 'customers:update:any'), update);

  router.delete('/:id', requirePermission('customers:delete'), async (req, res) => {
    const id = parseUuid(req.params.id);
    if (!(await customers.delete(id))) throw notFound('Customer', id);
    customerOperationsTotal.inc({ operation: 'delete', result: 'success' });
    logger.info('customer.deleted', 'Customer deleted', { customerId: id });
    res.status(204).end();
  });

  return router;
}

/** Service-to-service endpoints (Order, Notification, Auth services). Not exposed by the gateway. */
export function internalRouter(customers: CustomerRepository): Router {
  const router = Router();
  router.use(requireInternal);

  router.get('/customers/:id', async (req, res) => {
    const id = parseUuid(req.params.id);
    const customer = await customers.findById(id);
    customerLookupsTotal.inc({ source: 'internal', result: customer ? 'found' : 'not_found' });
    if (!customer) throw notFound('Customer', id);
    res.json(customer);
  });

  /** Idempotent creation used by registration: a retry with the same Idempotency-Key returns the same customer. */
  router.post('/customers', async (req, res) => {
    const input = createSchema.parse(req.body);
    const idempotencyKey = req.header('idempotency-key');
    if (idempotencyKey) {
      const existing = await customers.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        res.status(200).json(existing);
        return;
      }
    }
    await assertEmailAvailable(customers, input.email);
    let customer: Customer;
    try {
      customer = await customers.create(input, idempotencyKey);
    } catch (error) {
      // concurrent retry with the same key won the race
      const existing = idempotencyKey ? await customers.findByIdempotencyKey(idempotencyKey) : null;
      if (!existing) throw error;
      customer = existing;
    }
    customerOperationsTotal.inc({ operation: 'register', result: 'success' });
    logger.info('customer.created', 'Customer created during registration', { customerId: customer.id });
    res.status(201).json(customer);
  });

  router.delete('/customers/:id', async (req, res) => {
    const id = parseUuid(req.params.id);
    await customers.delete(id);
    logger.warn('customer.deleted', 'Customer deleted by compensation', { customerId: id });
    res.status(204).end();
  });

  return router;
}
