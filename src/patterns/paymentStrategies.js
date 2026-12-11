'use strict';

// Strategy pattern: each payment method is an object with the same
// authorize(order) contract, so the order service never branches on the method.
class CardPaymentStrategy {
  constructor() { this.method = 'CreditCard'; }
  // Simulated gateway. No real charge: a card ending in 0000 is declined.
  authorize({ total, cardNumber }) {
    const digits = String(cardNumber || '').replace(/\D/g, '');
    if (digits.length < 12) {
      return { ok: false, status: 'Failed', transactionId: null, reason: 'Card number is not valid' };
    }
    if (digits.endsWith('0000')) {
      return { ok: false, status: 'Failed', transactionId: null, reason: 'Payment declined by the provider' };
    }
    return { ok: true, status: 'Completed', transactionId: 'SIM-' + Date.now().toString(36).toUpperCase(), reason: null };
  }
  refund(payment) {
    return { ...payment, payment_status: 'Refunded' };
  }
}

class CashOnDeliveryStrategy {
  constructor() { this.method = 'CashOnDelivery'; }
  authorize() {
    return { ok: true, status: 'Pending', transactionId: null, reason: null };
  }
  refund(payment) {
    return { ...payment, payment_status: 'Refunded' };
  }
}

const strategies = {
  CreditCard: new CardPaymentStrategy(),
  CashOnDelivery: new CashOnDeliveryStrategy(),
};

module.exports = { strategies, CardPaymentStrategy, CashOnDeliveryStrategy };
