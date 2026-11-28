const assert = require('node:assert/strict');
const { test } = require('node:test');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function mixedGstOrder() {
  return {
    id: 1001,
    date: '01/03/2022',
    customer: 'Walk-in',
    status: 'completed',
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
      { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
    ],
    coupon: 'SAVE10',
    subtotal: 2000,
    discount: 150,
    tax: 157.25,
    total: 2007.25
  };
}

test('invoice GST breakdown and total match checkout for a mixed-rate order with a capped coupon', () => {
  const order = mixedGstOrder();
  const { rows, ...figures } = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures, {
    subtotal: 2000, discount: 150, tax: 157.25, cgst: 78.63, sgst: 78.62, total: 2007.25
  });
  assert.deepEqual(rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })), [
    { gstPercent: 5, lineTax: 46.25 },
    { gstPercent: 12, lineTax: 111 }
  ]);
});

test('checkout caps the coupon and calculates HSN GST after discount', () => {
  const { items, coupon } = mixedGstOrder();
  const { lines, ...totals } = pricing.computeTotals(items, coupon);

  assert.deepEqual(totals, {
    subtotal: 2000, discount: 150, taxable: 1850, tax: 157.25,
    cgst: 78.63, sgst: 78.62, total: 2007.25
  });
  assert.deepEqual(lines.map(({ gstPercent, discount, taxable, tax, net }) => ({
    gstPercent, discount, taxable, tax, net
  })), [
    { gstPercent: 5, discount: 75, taxable: 925, tax: 46.25, net: 971.25 },
    { gstPercent: 12, discount: 75, taxable: 925, tax: 111, net: 1036 }
  ]);
});

test('invoice honors the checkout minimum for flat coupons', () => {
  const items = [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }];

  assert.equal(pricing.computeTotals(items, 'FLAT50').discount, 0);
  const figures = invoice.computeInvoiceFigures({ items, coupon: 'FLAT50' });
  assert.equal(figures.discount, 0);
  assert.equal(figures.total, 118);
});

test('invoice GST sums line taxes rounded the same way as checkout', () => {
  const items = [1, 2, 3].map((id) => ({ id, price: 0.10, qty: 1, gstRate: 5 }));
  const figures = invoice.computeInvoiceFigures({ items });

  assert.deepEqual(figures.rows.map((row) => row.lineTax), [0.01, 0.01, 0.01]);
  assert.equal(figures.tax, 0.03);
  assert.equal(pricing.computeTotals(items).tax, 0.03);
});

test('printed invoice shows billed GST and total without a spurious ledger warning', () => {
  const html = invoice.render(mixedGstOrder());

  assert.match(html, /Taxable Value/);
  assert.match(html, /5%<\/td><td class="r">₹925\.00<\/td><td class="r">₹46\.25/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹157\.25/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹2007\.25/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('reconciliation reports invoice differences and skips cancelled orders', () => {
  const order = mixedGstOrder();
  const result = reports.getGstReconciliation({
    orders: [
      order,
      { ...order, id: 1002, status: 'cancelled' },
      { ...order, id: 1003, total: 2007 }
    ]
  });

  assert.deepEqual(result, {
    totalChecked: 2,
    mismatchCount: 1,
    totalDelta: 0.25,
    rows: [
      {
        orderId: 1001, date: '01/03/2022', customer: 'Walk-in', coupon: 'SAVE10',
        ledgerSubtotal: 2000, ledgerDiscount: 150, ledgerTax: 157.25, ledgerTotal: 2007.25,
        invoiceDiscount: 150, invoiceTax: 157.25, invoiceTotal: 2007.25, delta: 0, matched: true
      },
      {
        orderId: 1003, date: '01/03/2022', customer: 'Walk-in', coupon: 'SAVE10',
        ledgerSubtotal: 2000, ledgerDiscount: 150, ledgerTax: 157.25, ledgerTotal: 2007,
        invoiceDiscount: 150, invoiceTax: 157.25, invoiceTotal: 2007.25, delta: 0.25, matched: false
      }
    ]
  });
});

test('CURRENT BEHAVIOUR: a GST-only mismatch is reported without an invoice warning', () => {
  const order = {
    ...mixedGstOrder(),
    items: [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }],
    coupon: '', subtotal: 100, discount: 0, tax: 17, total: 118
  };
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.rows[0].matched, false);
  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 0);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
