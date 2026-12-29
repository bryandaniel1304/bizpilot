// Stock levels, stock movements and low-stock detection.
import { get, run } from '../db.js';
import { HttpError, round2, stamp } from '../util.js';
import { fire } from '../automation/engine.js';
import { productPayload } from './payloads.js';

export function adjustStock(productId, delta, reason, refType = null, refId = null, user = null) {
  const product = get('SELECT * FROM products WHERE id = ?', productId);
  if (!product) throw new HttpError(404, 'Product not found');
  if (!product.track_stock) return product;
  const balance = round2(product.stock_qty + delta);
  run('UPDATE products SET stock_qty = ?, updated_at = ? WHERE id = ?', balance, stamp(), productId);
  run(
    'INSERT INTO stock_movements (product_id, qty_change, balance, reason, ref_type, ref_id, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    productId, round2(delta), balance, reason, refType, refId, user?.id ?? null, stamp(),
  );
  checkLowStock(productId);
  return get('SELECT * FROM products WHERE id = ?', productId);
}

/**
 * Fires product.low_stock once when a product reaches its reorder level, and re-arms
 * when stock climbs back above it. Returns true when an alert was fired.
 */
export function checkLowStock(productId) {
  const p = get('SELECT * FROM products WHERE id = ?', productId);
  if (!p) return false;
  const low = p.active && p.track_stock && p.reorder_level > 0 && p.stock_qty <= p.reorder_level;
  if (low && !p.low_stock_flag) {
    run('UPDATE products SET low_stock_flag = 1 WHERE id = ?', productId);
    fire('product.low_stock', productPayload(productId));
    return true;
  }
  if (!low && p.low_stock_flag) run('UPDATE products SET low_stock_flag = 0 WHERE id = ?', productId);
  return false;
}
