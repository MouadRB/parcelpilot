import { CreateTableCommand, DescribeTableCommand, DynamoDBClient, ResourceNotFoundException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { createHistogram, logger, SERVICE_NAME } from '@ecom/common';

/**
 * Carts live in Amazon DynamoDB (mini-project deliverable 5: the `<name>-carts` table).
 * One item per customer: partition key `id` = customerId (the table Terraform creates has
 * `hash_key = "id"`, type S). Items hold product ids and quantities only; prices are always
 * taken from the inventory at display and order time, never trusted from the cart.
 */
export interface CartItem {
  productId: string;
  quantity: number;
}

export interface Cart {
  customerId: string;
  items: CartItem[];
  updatedAt: string | null;
}

const dynamoDuration = createHistogram({
  name: 'dynamodb_request_duration_seconds',
  help: 'DynamoDB request duration in seconds',
  labelNames: ['service', 'operation', 'success'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

export class CartRepository {
  private readonly client: DynamoDBClient;
  private readonly documents: DynamoDBDocumentClient;

  constructor(
    private readonly tableName: string,
    options: { region: string; endpoint?: string },
  ) {
    // Credentials come from the default provider chain: the node's LabRole on EKS,
    // dummy values for DynamoDB Local in development. Never static keys in code.
    this.client = new DynamoDBClient({ region: options.region, endpoint: options.endpoint, maxAttempts: 3 });
    this.documents = DynamoDBDocumentClient.from(this.client, { marshallOptions: { removeUndefinedValues: true } });
  }

  private async timed<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    const end = dynamoDuration.startTimer({ service: SERVICE_NAME, operation });
    try {
      const result = await fn();
      end({ success: 'true' });
      return result;
    } catch (error) {
      end({ success: 'false' });
      throw error;
    }
  }

  async get(customerId: string): Promise<Cart> {
    const { Item } = await this.timed('carts.get', () =>
      this.documents.send(new GetCommand({ TableName: this.tableName, Key: { id: customerId }, ConsistentRead: true })),
    );
    if (!Item) return { customerId, items: [], updatedAt: null };
    return { customerId, items: (Item.items as CartItem[]) ?? [], updatedAt: (Item.updatedAt as string) ?? null };
  }

  async put(customerId: string, items: CartItem[]): Promise<Cart> {
    const updatedAt = new Date().toISOString();
    await this.timed('carts.put', () =>
      this.documents.send(new PutCommand({ TableName: this.tableName, Item: { id: customerId, items, updatedAt } })),
    );
    return { customerId, items, updatedAt };
  }

  async delete(customerId: string): Promise<void> {
    await this.timed('carts.delete', () => this.documents.send(new DeleteCommand({ TableName: this.tableName, Key: { id: customerId } })));
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.send(new DescribeTableCommand({ TableName: this.tableName }));
      return true;
    } catch {
      return false;
    }
  }

  /** Development only (DynamoDB Local): on AWS the table is created by Terraform. */
  async ensureTable(): Promise<void> {
    try {
      await this.client.send(new DescribeTableCommand({ TableName: this.tableName }));
    } catch (error) {
      if (!(error instanceof ResourceNotFoundException)) throw error;
      await this.client.send(
        new CreateTableCommand({
          TableName: this.tableName,
          BillingMode: 'PAY_PER_REQUEST',
          AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
          KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
        }),
      );
      logger.info('dynamodb.table.created', `Created DynamoDB table ${this.tableName}`, { table: this.tableName });
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}
