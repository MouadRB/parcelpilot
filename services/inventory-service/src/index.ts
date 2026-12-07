import { Database, SERVICE_NAME, createApp, createGauge, env, envInt, finalizeApp, logger, startServer } from '@ecom/common';
import { InventoryRepository, Product, SCHEMA } from './repository';
import { catalogRouter, internalRouter, publicRouter } from './routes';
import { SEED_PRODUCTS } from './seed';

const stockLevel = createGauge({
  name: 'inventory_stock_level',
  help: 'Current available stock per product',
  labelNames: ['service', 'product_id', 'sku', 'product'] as const,
});
const lowStockProducts = createGauge({
  name: 'inventory_low_stock_products',
  help: 'Number of products at or below their low stock threshold',
  labelNames: ['service'] as const,
});

function refreshStockMetrics(products: Product[]): void {
  for (const product of products) {
    stockLevel.set({ service: SERVICE_NAME, product_id: product.id, sku: product.sku, product: product.name }, product.stock);
  }
}

/** Low stock alerts: logged as WARN when a product crosses its threshold. */
function checkLowStock(products: Product[]): void {
  for (const product of products) {
    if (product.stock <= product.lowStockThreshold) {
      logger.warn('inventory.low_stock', `Low stock for ${product.sku}`, {
        productId: product.id,
        sku: product.sku,
        stock: product.stock,
        threshold: product.lowStockThreshold,
      });
    }
  }
}

async function main(): Promise<void> {
  const db = new Database(env('DATABASE_URL'));
  await db.waitUntilReady();
  await db.migrate(SCHEMA);

  const inventory = new InventoryRepository(db, (products) => {
    refreshStockMetrics(products);
    checkLowStock(products);
  });
  await inventory.seed(SEED_PRODUCTS);

  // Gauges are recomputed from the database at each scrape (source of truth)
  const refreshAll = async () => {
    const products = await inventory.all();
    stockLevel.reset();
    refreshStockMetrics(products);
    lowStockProducts.set({ service: SERVICE_NAME }, products.filter((p) => p.stock <= p.lowStockThreshold).length);
  };
  await refreshAll();
  const timer = setInterval(() => refreshAll().catch(() => undefined), 15_000);
  timer.unref();

  const app = createApp({ healthChecks: [{ name: 'database', critical: true, check: () => db.healthCheck() }] });
  app.use('/catalog', catalogRouter(inventory));
  app.use('/products', publicRouter(inventory));
  app.use('/internal', internalRouter(inventory));
  finalizeApp(app);

  startServer(app, envInt('PORT', 3002), async () => {
    clearInterval(timer);
    await db.close();
  });
}

main().catch((error) => {
  logger.error('service.startup.failed', 'Inventory service failed to start', { error });
  setTimeout(() => process.exit(1), 200);
});
