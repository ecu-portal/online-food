'use strict';
const crypto = require('node:crypto');
const { strategies } = require('../patterns/paymentStrategies');
const events = require('../patterns/orderEvents');

const FEES = { taxRate: 0.14 };
const ROLES = ['Customer', 'Manager', 'Driver', 'Admin'];

class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === candidate.length && crypto.timingSafeEqual(known, candidate);
}

function round(value) { return Math.round(value * 100) / 100; }

// ---------------------------------------------------------------- accounts
class AuthService {
  constructor(repos) {
    this.repos = repos;
    // One counter per user. A session carries the counter it was opened with,
    // and a password change raises it, which closes every other session of the
    // same account without touching the database.
    this.epochs = new Map();
  }
  register({ fullName, email, password, phone, role, defaultAddress }) {
    if (!fullName || !email || !password || !phone) throw new AppError('All the fields are required');
    if (String(password).length < 6) throw new AppError('The password must be at least 6 characters');
    if (this.repos.users.findByEmail(email)) throw new AppError('This email is already registered');
    const wanted = ROLES.includes(role) ? role : 'Customer';
    const safeRole = wanted;
    return this.repos.users.create({
      fullName, email, phone, role: safeRole, defaultAddress,
      passwordHash: hashPassword(password),
    });
  }
  login({ email, password }) {
    const user = this.repos.users.findByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) throw new AppError('Wrong email or password', 401);
    if (!user.is_active) throw new AppError('This account is deactivated', 403);
    return user;
  }
  getById(id) { return this.repos.users.findById(id); }

  epochOf(userId) { return this.epochs.get(Number(userId)) || 0; }
  sessionStillValid(userId, epoch) { return this.epochOf(userId) === Number(epoch || 0); }

  profile(userId) {
    const user = this.repos.users.findById(userId);
    if (!user) throw new AppError('Account not found', 404);
    return { user, addresses: this.repos.users.savedAddresses(userId) };
  }
  updateProfile(userId, { fullName, phone, defaultAddress }) {
    if (!fullName || !String(fullName).trim()) throw new AppError('The name is required');
    if (!phone || !String(phone).trim()) throw new AppError('The phone is required');
    return this.repos.users.updateProfile(userId, {
      fullName: String(fullName).trim(), phone: String(phone).trim(),
      defaultAddress: defaultAddress ? String(defaultAddress).trim() : null,
    });
  }
  // REQ-4: the current password is asked for, and every other session of the
  // account is closed by raising the counter.
  changePassword(userId, { currentPassword, newPassword }) {
    const user = this.repos.users.findById(userId);
    if (!user) throw new AppError('Account not found', 404);
    if (!verifyPassword(currentPassword, user.password_hash)) {
      throw new AppError('The current password is not correct', 403);
    }
    if (!newPassword || String(newPassword).length < 6) {
      throw new AppError('The new password must be at least 6 characters');
    }
    this.repos.users.setPassword(userId, hashPassword(newPassword));
    const next = this.epochOf(userId) + 1;
    this.epochs.set(Number(userId), next);
    return next;
  }
}

// ------------------------------------------------------------ restaurant
class MenuService {
  constructor(repos) { this.repos = repos; }
  restaurantOf(managerId) {
    const restaurant = this.repos.restaurants.findByManager(managerId);
    if (!restaurant) throw new AppError('No restaurant is linked to this manager', 404);
    return restaurant;
  }
  list(managerId) { return this.repos.menu.listByRestaurant(this.restaurantOf(managerId).restaurant_id); }
  create(managerId, data) {
    const restaurant = this.restaurantOf(managerId);
    const price = Number(data.price);
    if (!data.title || !(price > 0)) throw new AppError('A title and a price greater than zero are required');
    return this.repos.menu.create({ restaurantId: restaurant.restaurant_id, title: data.title,
      description: data.description, price: round(price) });
  }
  update(managerId, itemId, data) {
    const item = this.ownedItem(managerId, itemId);
    const price = Number(data.price);
    if (!data.title || !(price > 0)) throw new AppError('A title and a price greater than zero are required');
    return this.repos.menu.update(item.item_id, { title: data.title, description: data.description,
      price: round(price) });
  }
  toggle(managerId, itemId) {
    const item = this.ownedItem(managerId, itemId);
    return this.repos.menu.setAvailable(item.item_id, !item.is_available);
  }
  remove(managerId, itemId) {
    const item = this.ownedItem(managerId, itemId);
    // Business rule of the design: an item that appears in an order is archived,
    // never deleted, so the order history keeps its price.
    if (this.repos.menu.isUsedInOrders(item.item_id)) {
      return this.repos.menu.setAvailable(item.item_id, false);
    }
    this.repos.menu.remove(item.item_id);
    return null;
  }
  ownedItem(managerId, itemId) {
    const restaurant = this.restaurantOf(managerId);
    const item = this.repos.menu.findById(itemId);
    if (!item || item.restaurant_id !== restaurant.restaurant_id) throw new AppError('Menu item not found', 404);
    return item;
  }
}

// ------------------------------------------------------- browsing & cart
class BrowseService {
  constructor(repos) { this.repos = repos; }
  // REQ-9 and REQ-10: the term, the rating, the delivery time, the price range
  // and the sort all reach the repository as one query.
  search(filters = {}) {
    const clean = {
      term: String(filters.term || filters.q || '').trim(),
      minRating: numberOrNull(filters.minRating),
      maxMinutes: numberOrNull(filters.maxMinutes),
      minPrice: numberOrNull(filters.minPrice),
      maxPrice: numberOrNull(filters.maxPrice),
      sort: ['rating', 'fee', 'distance'].includes(filters.sort) ? filters.sort : 'name',
    };
    return { filters: clean, restaurants: this.repos.restaurants.filter(clean) };
  }
  // REQ-23: the page carries the average rating and the reviews, newest first.
  restaurantPage(restaurantId) {
    const restaurant = this.repos.restaurants.findById(restaurantId);
    if (!restaurant || !restaurant.is_active) throw new AppError('Restaurant not found', 404);
    const rating = this.repos.reviews.averageForRestaurant(restaurant.restaurant_id);
    return {
      restaurant,
      items: this.repos.menu.listByRestaurant(restaurant.restaurant_id),
      rating: Number(rating.avg),
      reviewCount: rating.n,
      reviews: this.repos.reviews.listByRestaurant(restaurant.restaurant_id),
    };
  }
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

class CartService {
  // The cart lives in the session: the ERD has no cart table and the design
  // keeps the cart in the presentation tier until the order is placed.
  constructor(repos) { this.repos = repos; }
  static get(session) {
    if (!session.cart) session.cart = { restaurantId: null, lines: [] };
    return session.cart;
  }
  add(session, restaurantId, itemId, quantity = 1) {
    const item = this.repos.menu.findById(itemId);
    if (!item || !item.is_available) throw new AppError('This item is not available', 400);
    if (item.restaurant_id !== Number(restaurantId)) throw new AppError('Item does not belong to this restaurant');
    const cart = CartService.get(session);
    if (cart.restaurantId && cart.restaurantId !== Number(restaurantId)) {
      // One order, one restaurant: the cart restarts when the customer switches.
      cart.restaurantId = Number(restaurantId);
      cart.lines = [];
    }
    cart.restaurantId = Number(restaurantId);
    const line = cart.lines.find((l) => l.itemId === item.item_id);
    const qty = Math.max(1, Number(quantity) || 1);
    if (line) line.quantity = Math.min(20, line.quantity + qty);
    else cart.lines.push({ itemId: item.item_id, title: item.title, unitPrice: item.price, quantity: qty });
    return cart;
  }
  setQuantity(session, itemId, quantity) {
    const cart = CartService.get(session);
    const line = cart.lines.find((l) => l.itemId === Number(itemId));
    if (!line) return cart;
    const qty = Number(quantity);
    if (!(qty > 0)) cart.lines = cart.lines.filter((l) => l.itemId !== Number(itemId));
    else line.quantity = Math.min(20, qty);
    if (!cart.lines.length) cart.restaurantId = null;
    return cart;
  }
  remove(session, itemId) { return this.setQuantity(session, itemId, 0); }
  clear(session) { session.cart = { restaurantId: null, lines: [] }; }
  // REQ-45: the delivery fee belongs to the restaurant, and it is zero above
  // the threshold that restaurant chose.
  totals(session) {
    const cart = CartService.get(session);
    const subtotal = round(cart.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0));
    const restaurant = cart.restaurantId ? this.repos.restaurants.findById(cart.restaurantId) : null;
    let delivery = 0;
    if (cart.lines.length && restaurant) {
      const fee = Number(restaurant.delivery_fee || 0);
      const freeOver = restaurant.free_delivery_over === null ? null : Number(restaurant.free_delivery_over);
      delivery = freeOver !== null && subtotal >= freeOver ? 0 : fee;
    }
    const tax = round(subtotal * FEES.taxRate);
    return { subtotal, tax, delivery, total: round(subtotal + tax + delivery), lines: cart.lines,
      restaurant, freeDeliveryOver: restaurant ? restaurant.free_delivery_over : null };
  }
}

// ------------------------------------------------------------ payments
class PaymentService {
  constructor(repos) { this.repos = repos; }
  // Strategy pattern: the method selects the strategy, the caller never branches.
  authorize(method, payload) {
    const strategy = strategies[method];
    if (!strategy) throw new AppError('Unknown payment method');
    return { strategy, result: strategy.authorize(payload) };
  }
  refund(orderId) {
    const payment = this.repos.payments.findByOrder(orderId);
    if (!payment || payment.payment_status !== 'Completed') return null;
    this.repos.payments.setStatus(payment.payment_id, 'Refunded');
    return this.repos.payments.findByOrder(orderId);
  }
}

// -------------------------------------------------------------- orders
class OrderService {
  constructor(repos, payments) {
    this.repos = repos; this.payments = payments; this.db = repos.orders.db;
  }
  place(customerId, session, { paymentMethod, cardNumber, deliveryAddress }) {
    const cart = CartService.get(session);
    if (!cart.lines.length) throw new AppError('The cart is empty');
    const restaurant = this.repos.restaurants.findById(cart.restaurantId);
    if (!restaurant || !restaurant.is_active) throw new AppError('The restaurant is not available');
    const user = this.repos.users.findById(customerId);
    const address = String(deliveryAddress || '').trim() || (user && user.default_address) || '';
    if (!address) throw new AppError('A delivery address is required');
    const totals = new CartService(this.repos).totals(session);
    const { result } = this.payments.authorize(paymentMethod, { total: totals.total, cardNumber });
    if (!result.ok) throw new AppError(result.reason || 'Payment failed', 402);

    // One transaction: the order, its lines and the payment exist together or not at all.
    const tx = this.db.transaction(() => {
      const order = this.repos.orders.create({
        customerId, restaurantId: restaurant.restaurant_id, totalAmount: totals.total,
        status: 'Placed', deliveryAddress: address,
      });
      for (const line of cart.lines) {
        this.repos.orders.addItem({ orderId: order.order_id, itemId: line.itemId,
          quantity: line.quantity, unitPrice: line.unitPrice });
      }
      this.repos.payments.create({ orderId: order.order_id, method: paymentMethod,
        status: result.status, transactionId: result.transactionId });
      return order;
    });
    const order = tx();
    new CartService(this.repos).clear(session);
    events.publish({ type: 'OrderPlaced', orderId: order.order_id, restaurantId: restaurant.restaurant_id,
      customerId, total: order.total_amount,
      message: `Order #${order.order_id} placed at ${restaurant.name} for ${order.total_amount.toFixed(2)}` });
    return order;
  }
  accept(managerId, orderId, preparationMinutes = 20) {
    const order = this.managerOrder(managerId, orderId);
    if (order.order_status !== 'Placed') throw new AppError('Only a placed order can be accepted');
    const updated = this.repos.orders.setStatus(order.order_id, 'Preparing');
    events.publish({ type: 'OrderAccepted', orderId: order.order_id, customerId: order.customer_id,
      message: `Order #${order.order_id} accepted, ready in ${preparationMinutes} minutes` });
    return updated;
  }
  reject(managerId, orderId, reason) {
    const order = this.managerOrder(managerId, orderId);
    if (order.order_status !== 'Placed') throw new AppError('Only a placed order can be rejected');
    const refund = this.payments.refund(order.order_id);
    const updated = this.repos.orders.setStatus(order.order_id, 'Rejected');
    events.publish({ type: 'OrderRejected', orderId: order.order_id, customerId: order.customer_id,
      refunded: !!refund, message: `Order #${order.order_id} rejected${refund ? ' and refunded' : ''}: ${reason || 'no reason given'}` });
    return updated;
  }
  markReady(managerId, orderId) {
    const order = this.managerOrder(managerId, orderId);
    if (order.order_status !== 'Preparing') throw new AppError('Only a preparing order can be marked ready');
    events.publish({ type: 'OrderReady', orderId: order.order_id,
      message: `Order #${order.order_id} is packed and offered to the drivers` });
    return this.repos.orders.findById(order.order_id);
  }
  // REQ-43: the customer cancels while the order is still Placed. Once the
  // kitchen has accepted it the cancellation is refused, and a paid order is
  // refunded when it is cancelled in time.
  cancel(customerId, orderId) {
    const order = this.repos.orders.findById(orderId);
    if (!order || order.customer_id !== customerId) throw new AppError('Order not found', 404);
    if (order.order_status === 'Preparing') {
      throw new AppError('The restaurant is already preparing this order, so it cannot be cancelled', 409);
    }
    if (order.order_status !== 'Placed') {
      throw new AppError(`An order that is ${order.order_status.toLowerCase()} cannot be cancelled`, 409);
    }
    const refund = this.payments.refund(order.order_id);
    const updated = this.repos.orders.setStatus(order.order_id, 'Cancelled');
    events.publish({ type: 'OrderCancelled', orderId: order.order_id, customerId: order.customer_id,
      refunded: !!refund,
      message: `Order #${order.order_id} cancelled by the customer${refund ? ' and refunded' : ''}` });
    return updated;
  }
  // REQ-40: the previous order is loaded back into the cart in one click, so
  // the customer reaches the checkout in four clicks at most.
  repeat(customerId, orderId, session) {
    const order = this.repos.orders.findById(orderId);
    if (!order || order.customer_id !== customerId) throw new AppError('Order not found', 404);
    const restaurant = this.repos.restaurants.findById(order.restaurant_id);
    if (!restaurant || !restaurant.is_active) throw new AppError('This restaurant is no longer available', 409);
    const lines = [];
    for (const item of this.repos.orders.items(order.order_id)) {
      const menuItem = this.repos.menu.findById(item.item_id);
      if (!menuItem || !menuItem.is_available) continue;
      lines.push({ itemId: menuItem.item_id, title: menuItem.title, unitPrice: menuItem.price,
        quantity: Math.min(20, item.quantity) });
    }
    if (!lines.length) throw new AppError('None of the items of this order is available any more', 409);
    session.cart = { restaurantId: restaurant.restaurant_id, lines };
    return { restaurant, lines };
  }
  managerOrder(managerId, orderId) {
    const restaurant = this.repos.restaurants.findByManager(managerId);
    const order = this.repos.orders.findById(orderId);
    if (!restaurant || !order || order.restaurant_id !== restaurant.restaurant_id) {
      throw new AppError('Order not found', 404);
    }
    return order;
  }
  detailFor(user, orderId) {
    const order = this.repos.orders.findById(orderId);
    if (!order) throw new AppError('Order not found', 404);
    const allowed = user.role === 'Admin' || user.role === 'Customer' && order.customer_id === user.user_id
      || user.role === 'Driver' && order.driver_id === user.user_id
      || user.role === 'Manager' && (this.repos.restaurants.findByManager(user.user_id) || {}).restaurant_id === order.restaurant_id;
    if (!allowed) throw new AppError('Order not found', 404);
    return { order, items: this.repos.orders.items(order.order_id),
      payment: this.repos.payments.findByOrder(order.order_id),
      review: this.repos.reviews.findByOrder(order.order_id),
      restaurant: this.repos.restaurants.findById(order.restaurant_id) };
  }
}

// ------------------------------------------------------------- delivery
class DeliveryService {
  constructor(repos) { this.repos = repos; }
  offered() { return this.repos.orders.listOffered(); }
  mine(driverId) { return this.repos.orders.listByDriver(driverId); }
  accept(driverId, orderId) {
    const order = this.repos.orders.findById(orderId);
    if (!order || order.order_status !== 'Preparing' || order.driver_id) {
      throw new AppError('This delivery is no longer offered', 404);
    }
    const updated = this.repos.orders.assignDriver(order.order_id, driverId);
    events.publish({ type: 'DriverAssigned', orderId: order.order_id, customerId: order.customer_id,
      message: `A driver took order #${order.order_id}` });
    return updated;
  }
  advance(driverId, orderId, status) {
    const order = this.repos.orders.findById(orderId);
    if (!order || order.driver_id !== driverId) throw new AppError('Delivery not found', 404);
    const next = { Preparing: 'Delivering', Delivering: 'Delivered' };
    const wanted = status || next[order.order_status];
    if (!wanted || next[order.order_status] !== wanted) throw new AppError('Invalid status change');
    const updated = this.repos.orders.setStatus(order.order_id, wanted);
    events.publish({ type: wanted === 'Delivered' ? 'OrderDelivered' : 'OrderOnTheWay',
      orderId: order.order_id, customerId: order.customer_id,
      message: `Order #${order.order_id} is now ${wanted}` });
    return updated;
  }
  ratingOf(driverId) { return this.repos.reviews.averageForDriver(driverId); }
}

// --------------------------------------------------------------- reviews
class ReviewService {
  constructor(repos) { this.repos = repos; }
  create(customerId, orderId, { stars, comment }) {
    const order = this.repos.orders.findById(orderId);
    if (!order || order.customer_id !== customerId) throw new AppError('Order not found', 404);
    if (order.order_status !== 'Delivered') throw new AppError('Only a delivered order can be rated');
    if (this.repos.reviews.findByOrder(orderId)) throw new AppError('This order already has a review');
    const value = Number(stars);
    if (!(value >= 1 && value <= 5)) throw new AppError('The rating must be between 1 and 5');
    return this.repos.reviews.create({ orderId, customerId, driverId: order.driver_id,
      stars: value, comment });
  }
}

// ----------------------------------------------------------------- admin
class AdminService {
  constructor(repos) { this.repos = repos; }
  // REQ-26: the figures of a chosen period, with the orders of each day.
  overview({ from = null, to = null } = {}) {
    const stats = this.repos.orders.stats({ from, to });
    return {
      users: this.repos.users.list(),
      restaurants: this.repos.restaurants.list(),
      orders: this.repos.orders.listAll().slice(0, 10),
      stats,
      rating: this.repos.reviews.average(),
      period: { from: from || '', to: to || '' },
    };
  }
  setUserActive(adminId, userId, active) {
    if (Number(userId) === Number(adminId)) throw new AppError('You cannot deactivate your own account');
    return this.repos.users.setActive(userId, active);
  }
  setRestaurantActive(restaurantId, active) {
    return this.repos.restaurants.setActive(restaurantId, active);
  }
}

// --------------------------------------------------------- notifications
// Observer pattern: this is the subscriber. It keeps the demo feed and writes
// one line per event, which is what the video shows on the notifications page.
class NotificationService {
  constructor() { this.subscribed = false; }
  subscribe() {
    if (this.subscribed) return this;
    this.subscribed = true;
    events.on('order', (event) => {
      console.log(`[notification] ${event.message}`);
    });
    return this;
  }
}

function createServices(repos) {
  const payments = new PaymentService(repos);
  return {
    auth: new AuthService(repos),
    menu: new MenuService(repos),
    browse: new BrowseService(repos),
    cart: new CartService(repos),
    payments,
    orders: new OrderService(repos, payments),
    delivery: new DeliveryService(repos),
    reviews: new ReviewService(repos),
    admin: new AdminService(repos),
    notifications: new NotificationService().subscribe(),
    events,
  };
}

module.exports = { createServices, AppError, hashPassword, verifyPassword, FEES, round, CartService };
