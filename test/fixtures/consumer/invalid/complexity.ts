// Branches that interleave: guards with `&&` and `||`, loops inside them and nullish fallbacks. None is a dispatch over
// a sum type, so no switch takes a case off the count.
export function shippingQuote(order: {
  items: number[];
  abroad: boolean;
  express: boolean;
  member: boolean;
  voucher?: number;
}): number {
  let quote = 0;
  let bulky = 0;
  for (const item of order.items) {
    if (item > 100 && order.member) {
      quote += item * 0.9;
    } else if (item > 100 || item < 5) {
      quote += item - 2;
    }
    if (item >= 50 && (order.express || order.abroad)) {
      bulky += 1;
    }
    while (quote > 1000 && bulky > 3) {
      quote -= 20;
      bulky -= 1;
    }
  }
  if (order.voucher !== undefined && order.voucher > 0) {
    quote -= order.voucher;
  }
  if (order.abroad && !order.member) {
    quote += 15;
  } else if (order.express || order.abroad) {
    quote += 10;
  }
  const first = order.items[0] ?? 0;
  const last = order.items.at(-1) ?? 0;
  if (first > 0 && last > 0 && first !== last) {
    quote += first - last;
  }
  return quote;
}
