// "Previously ordered": the location's newest orders, summed up per product and variant.
// Without the read_all_orders scope Shopify only returns the last 60 days of orders.

export const HISTORY_QUERY = `#graphql
  query SalesRepOrderHistory($location: ID!, $first: Int!, $after: String) {
    companyLocation(id: $location) {
      orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
        nodes {
          id
          name
          createdAt
          cancelledAt
          lineItems(first: 100) {
            nodes { quantity currentQuantity product { id } variant { id } }
            pageInfo { hasNextPage endCursor }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

export const ORDER_LINES_QUERY = `#graphql
  query SalesRepOrderLines($order: ID!, $after: String) {
    order(id: $order) {
      lineItems(first: 100, after: $after) {
        nodes { quantity currentQuantity product { id } variant { id } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

// Requested cost measured on a store: 50 orders × 100 lines ≈ 213 points (limit 1000).
// Wholesale orders often have many lines; longer orders page through ORDER_LINES_QUERY.
const ORDERS_PER_PAGE = 50;

const lineQuantity = (line) => {
  const value = line?.currentQuantity ?? line?.quantity ?? 0;
  return Number.isFinite(value) ? value : 0;
};

/**
 * @param {Array<{ name: string, createdAt: string, lines: Array<{ productId: string|null, variantId: string|null, quantity: number }> }>} orders newest first
 */
export function summarizeOrders(orders) {
  const products = {};
  const variants = {};
  for (const order of orders) {
    const seenProducts = new Set();
    const seenVariants = new Set();
    for (const line of order.lines) {
      if (line.quantity <= 0) continue;
      if (line.productId) {
        const entry = (products[line.productId] ??= { orders: 0, quantity: 0, lastOrderedAt: order.createdAt, lastOrderName: order.name });
        entry.quantity += line.quantity;
        if (!seenProducts.has(line.productId)) {
          entry.orders += 1;
          seenProducts.add(line.productId);
        }
      }
      if (line.variantId) {
        const entry = (variants[line.variantId] ??= {
          orders: 0,
          quantity: 0,
          lastOrderedAt: order.createdAt,
          lastQuantity: 0,
          lastOrderName: order.name,
        });
        entry.quantity += line.quantity;
        // Orders come newest first: the first order seen is the last time it was ordered.
        if (entry.lastOrderName === order.name) entry.lastQuantity += line.quantity;
        if (!seenVariants.has(line.variantId)) {
          entry.orders += 1;
          seenVariants.add(line.variantId);
        }
      }
    }
  }

  const last = orders[0];
  return {
    orderCount: orders.length,
    newestOrderAt: last?.createdAt ?? null,
    oldestOrderAt: orders.at(-1)?.createdAt ?? null,
    products,
    variants,
    lastOrder: last
      ? {
          name: last.name,
          createdAt: last.createdAt,
          lines: mergeLines(last.lines.filter((line) => line.variantId && line.quantity > 0)),
        }
      : null,
  };
}

function mergeLines(lines) {
  const byVariant = new Map();
  for (const line of lines) {
    const entry = byVariant.get(line.variantId) ?? { variantId: line.variantId, productId: line.productId, quantity: 0 };
    entry.quantity += line.quantity;
    byVariant.set(line.variantId, entry);
  }
  return [...byVariant.values()];
}

const toLines = (nodes) =>
  (nodes ?? []).map((node) => ({ productId: node?.product?.id ?? null, variantId: node?.variant?.id ?? null, quantity: lineQuantity(node) }));

export async function loadOrderHistory(graphql, { locationId, maxOrders = 80 }) {
  const orders = [];
  if (maxOrders <= 0) return summarizeOrders(orders);

  let after = null;
  let more = false;
  do {
    const data = await graphql(HISTORY_QUERY, { location: locationId, first: Math.min(ORDERS_PER_PAGE, maxOrders - orders.length), after });
    const connection = data?.companyLocation?.orders;
    if (!connection) break;
    for (const node of connection.nodes ?? []) {
      if (node.cancelledAt) continue;
      const lines = toLines(node.lineItems?.nodes);
      let pageInfo = node.lineItems?.pageInfo;
      while (pageInfo?.hasNextPage) {
        const extra = await graphql(ORDER_LINES_QUERY, { order: node.id, after: pageInfo.endCursor });
        const lineItems = extra?.order?.lineItems;
        lines.push(...toLines(lineItems?.nodes));
        pageInfo = lineItems?.pageInfo;
      }
      orders.push({ name: node.name, createdAt: node.createdAt, lines });
    }
    more = Boolean(connection.pageInfo?.hasNextPage);
    after = more ? connection.pageInfo.endCursor : null;
  } while (after && orders.length < maxOrders);

  return { ...summarizeOrders(orders), limitReached: more && orders.length >= maxOrders };
}
