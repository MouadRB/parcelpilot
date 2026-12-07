import { createApp, env, envBool, envInt, finalizeApp, logger, startServer } from '@ecom/common';
import { CartRepository } from './repository';
import { cartRouter } from './routes';

async function main(): Promise<void> {
  const tableName = env('CARTS_TABLE', 'parcelpilot-carts');
  const carts = new CartRepository(tableName, {
    region: env('AWS_REGION', 'us-east-1'),
    // set only for DynamoDB Local (development); unset on AWS
    endpoint: process.env.DYNAMODB_ENDPOINT || undefined,
  });
  if (envBool('CARTS_TABLE_AUTO_CREATE', false)) await carts.ensureTable();

  const app = createApp({ healthChecks: [{ name: 'dynamodb', critical: true, check: () => carts.healthCheck() }] });
  app.use('/carts', cartRouter(carts));
  finalizeApp(app);

  logger.info('cart.table', `Using DynamoDB table ${tableName}`, { table: tableName });
  startServer(app, envInt('PORT', 3008), async () => carts.destroy());
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Cart service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
