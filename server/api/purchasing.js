// Purchase order endpoints.
import { all, get, logActivity, run } from '../db.js';
import { route } from '../http.js';
import { ROLES } from '../auth.js';
import { HttpError } from '../util.js';
import {
  cancelPurchaseOrder, getPurchaseOrder, markOrdered, receivePurchaseOrder, savePurchaseOrder,
} from '../services/purchasing.js';

const opts = { roles: ROLES.MANAGERS };

route('GET', '/api/purchase-orders', ({ query }) => {
  const where = [];
  const params = [];
  if (query.status === 'open') where.push("po.status IN ('draft', 'ordered')");
  else if (query.status) {
    where.push('po.status = ?');
    params.push(query.status);
  }
  if (query.supplier_id) {
    where.push('po.supplier_id = ?');
    params.push(query.supplier_id);
  }
  if (query.q) {
    where.push('(po.number LIKE ? OR s.name LIKE ?)');
    params.push(`%${query.q}%`, `%${query.q}%`);
  }
  return all(
    `SELECT po.*, s.name AS supplier_name, (SELECT COUNT(*) FROM purchase_order_items WHERE po_id = po.id) AS item_count
     FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY CASE po.status WHEN 'draft' THEN 0 WHEN 'ordered' THEN 1 ELSE 2 END, po.order_date DESC, po.id DESC`,
    ...params,
  );
}, opts);

route('GET', '/api/purchase-orders/:id', ({ params }) => getPurchaseOrder(params.id), opts);
route('POST', '/api/purchase-orders', ({ body, user }) => savePurchaseOrder(null, body, user), opts);
route('PUT', '/api/purchase-orders/:id', ({ params, body, user }) => savePurchaseOrder(Number(params.id), body, user), opts);
route('POST', '/api/purchase-orders/:id/order', ({ params, user }) => markOrdered(Number(params.id), user), opts);
route('POST', '/api/purchase-orders/:id/receive', ({ params, user }) => receivePurchaseOrder(Number(params.id), user), opts);
route('POST', '/api/purchase-orders/:id/cancel', ({ params, user }) => cancelPurchaseOrder(Number(params.id), user), opts);

route('DELETE', '/api/purchase-orders/:id', ({ params, user }) => {
  const po = get('SELECT * FROM purchase_orders WHERE id = ?', params.id);
  if (!po) throw new HttpError(404, 'That purchase order no longer exists');
  if (!['draft', 'cancelled'].includes(po.status)) throw new HttpError(400, 'Only draft or cancelled purchase orders can be deleted');
  run('DELETE FROM purchase_orders WHERE id = ?', po.id);
  logActivity(user, 'deleted', 'purchase order', po.id, po.number);
  return { ok: true };
}, opts);
