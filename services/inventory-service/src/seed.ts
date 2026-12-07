import { ProductInput } from './repository';

export const SEED_PRODUCTS: ProductInput[] = [
  { sku: 'LAPTOP-PRO-14', name: 'Laptop Pro 14"', description: '14-inch laptop, 16GB RAM, 512GB SSD', price: 1299.99, stock: 50, lowStockThreshold: 5 },
  { sku: 'PHONE-X', name: 'Smartphone X', description: '6.1-inch smartphone, 128GB', price: 799.0, stock: 100, lowStockThreshold: 10 },
  { sku: 'HEADPHONES-NC', name: 'Noise Cancelling Headphones', description: 'Wireless over-ear headphones', price: 249.5, stock: 75, lowStockThreshold: 8 },
  { sku: 'MOUSE-WL', name: 'Wireless Mouse', description: 'Ergonomic wireless mouse', price: 29.99, stock: 300, lowStockThreshold: 20 },
  { sku: 'KEYBOARD-MECH', name: 'Mechanical Keyboard', description: 'RGB mechanical keyboard', price: 89.9, stock: 120, lowStockThreshold: 10 },
  { sku: 'MONITOR-27-4K', name: '27" 4K Monitor', description: '27-inch 4K IPS monitor', price: 349.0, stock: 40, lowStockThreshold: 5 },
  { sku: 'USB-C-HUB', name: 'USB-C Hub', description: '7-in-1 USB-C hub', price: 39.9, stock: 200, lowStockThreshold: 15 },
  { sku: 'WEBCAM-HD', name: 'HD Webcam', description: '1080p webcam with microphone', price: 59.0, stock: 3, lowStockThreshold: 5 },
];
