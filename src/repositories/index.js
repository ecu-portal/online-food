'use strict';

// Repository pattern: every SQL statement of the application lives in a
// repository. Services call repositories, controllers call services, and no
// controller or view ever sees a SQL string.

class UserRepository {
  constructor(db) { this.db = db; }
  create({ fullName, email, passwordHash, phone, role, defaultAddress }) {
    const info = this.db.prepare(
      `INSERT INTO Users (full_name, email, password_hash, phone, role, default_address)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(fullName, String(email).toLowerCase(), passwordHash, phone, role, defaultAddress || null);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Users WHERE user_id = ?').get(id); }
  findByEmail(email) { return this.db.prepare('SELECT * FROM Users WHERE email = ?').get(String(email).toLowerCase()); }
  list() { return this.db.prepare('SELECT * FROM Users ORDER BY role, full_name').all(); }
  setActive(id, active) {
    this.db.prepare('UPDATE Users SET is_active = ? WHERE user_id = ?').run(active ? 1 : 0, id);
    return this.findById(id);
  }
  updateProfile(id, { fullName, phone, defaultAddress }) {
    this.db.prepare('UPDATE Users SET full_name = ?, phone = ?, default_address = ? WHERE user_id = ?')
      .run(fullName, phone, defaultAddress || null, id);
    return this.findById(id);
  }
  setPassword(id, passwordHash) {
    this.db.prepare('UPDATE Users SET password_hash = ? WHERE user_id = ?').run(passwordHash, id);
    return this.findById(id);
  }
  // The addresses a customer can pick from at the checkout: the default one
  // first, then the distinct addresses of the orders already placed.
  savedAddresses(customerId) {
    const rows = this.db.prepare(`
      SELECT delivery_address AS address, MAX(created_at) AS last_used
      FROM Orders
      WHERE customer_id = ? AND delivery_address IS NOT NULL AND delivery_address <> ''
      GROUP BY delivery_address
      ORDER BY last_used DESC`).all(customerId);
    const user = this.findById(customerId);
    const list = rows.map((r) => r.address);
    if (user && user.default_address && !list.includes(user.default_address)) list.unshift(user.default_address);
    return list;
  }
  count() { return this.db.prepare('SELECT COUNT(*) AS n FROM Users').get().n; }
}

class RestaurantRepository {
  constructor(db) { this.db = db; }
  create({ name, address, phone, managerId, deliveryFee = 5, freeDeliveryOver = null,
    deliveryMinutes = 30, distanceKm = 3 }) {
    const info = this.db.prepare(
      `INSERT INTO Restaurants (name, address, phone, manager_id, delivery_fee, free_delivery_over,
         delivery_minutes, distance_km) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(name, address, phone, managerId ?? null, deliveryFee, freeDeliveryOver, deliveryMinutes, distanceKm);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Restaurants WHERE restaurant_id = ?').get(id); }
  findByManager(managerId) {
    return this.db.prepare('SELECT * FROM Restaurants WHERE manager_id = ?').get(managerId);
  }
  // One row per restaurant with its average rating and its cheapest dish, so
  // the list can be filtered and sorted without a second query per card.
  static get STATS() {
    return `
      (SELECT COALESCE(AVG(rv.stars), 0) FROM Reviews rv
         JOIN Orders o ON o.order_id = rv.order_id
        WHERE o.restaurant_id = r.restaurant_id) AS rating,
      (SELECT COUNT(*) FROM Reviews rv
         JOIN Orders o ON o.order_id = rv.order_id
        WHERE o.restaurant_id = r.restaurant_id) AS review_count,
      (SELECT COALESCE(MIN(price), 0) FROM MenuItems m
        WHERE m.restaurant_id = r.restaurant_id) AS min_price`;
  }
  listActive() {
    return this.db.prepare(`SELECT r.*, ${RestaurantRepository.STATS}
      FROM Restaurants r WHERE r.is_active = 1 ORDER BY r.name`).all();
  }
  list() { return this.db.prepare('SELECT * FROM Restaurants ORDER BY name').all(); }
  search(term) { return this.filter({ term }); }
  // Filtering and sorting of the customer search: rating, delivery time and
  // price range, sorted by rating, delivery fee or distance.
  filter({ term = '', minRating = null, maxMinutes = null, minPrice = null, maxPrice = null,
    sort = 'name' } = {}) {
    const like = '%' + String(term).trim() + '%';
    const order = {
      rating: 't.rating DESC, t.review_count DESC, t.name',
      fee: 't.delivery_fee ASC, t.name',
      distance: 't.distance_km ASC, t.name',
    }[sort] || 't.name';
    return this.db.prepare(`
      SELECT * FROM (
        SELECT r.*, ${RestaurantRepository.STATS}
        FROM Restaurants r
        WHERE r.is_active = 1
          AND (? = '%%' OR r.name LIKE ?
               OR EXISTS (SELECT 1 FROM MenuItems m WHERE m.restaurant_id = r.restaurant_id AND m.title LIKE ?))
      ) t
      WHERE (? IS NULL OR t.rating >= ?)
        AND (? IS NULL OR t.delivery_minutes <= ?)
        AND (? IS NULL OR t.min_price >= ?)
        AND (? IS NULL OR t.min_price <= ?)
      ORDER BY ${order}`)
      .all(like, like, like, minRating, minRating, maxMinutes, maxMinutes,
        minPrice, minPrice, maxPrice, maxPrice);
  }
  setActive(id, active) {
    this.db.prepare('UPDATE Restaurants SET is_active = ? WHERE restaurant_id = ?').run(active ? 1 : 0, id);
    return this.findById(id);
  }
  setManager(id, managerId) {
    this.db.prepare('UPDATE Restaurants SET manager_id = ? WHERE restaurant_id = ?').run(managerId, id);
    return this.findById(id);
  }
  stats(id) {
    return this.db.prepare(`SELECT r.*, ${RestaurantRepository.STATS}
      FROM Restaurants r WHERE r.restaurant_id = ?`).get(id);
  }
}

class MenuItemRepository {
  constructor(db) { this.db = db; }
  create({ restaurantId, title, description, price }) {
    const info = this.db.prepare(
      'INSERT INTO MenuItems (restaurant_id, title, description, price) VALUES (?, ?, ?, ?)'
    ).run(restaurantId, title, description || null, price);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM MenuItems WHERE item_id = ?').get(id); }
  listByRestaurant(restaurantId) {
    return this.db.prepare('SELECT * FROM MenuItems WHERE restaurant_id = ? ORDER BY title').all(restaurantId);
  }
  update(id, { title, description, price }) {
    this.db.prepare('UPDATE MenuItems SET title = ?, description = ?, price = ? WHERE item_id = ?')
      .run(title, description || null, price, id);
    return this.findById(id);
  }
  setAvailable(id, available) {
    this.db.prepare('UPDATE MenuItems SET is_available = ? WHERE item_id = ?').run(available ? 1 : 0, id);
    return this.findById(id);
  }
  remove(id) { this.db.prepare('DELETE FROM MenuItems WHERE item_id = ?').run(id); }
  isUsedInOrders(id) {
    return !!this.db.prepare('SELECT 1 FROM OrderItems WHERE item_id = ? LIMIT 1').get(id);
  }
}

class OrderRepository {
  constructor(db) { this.db = db; }
  create({ customerId, restaurantId, totalAmount, status, deliveryAddress }) {
    const info = this.db.prepare(
      `INSERT INTO Orders (customer_id, restaurant_id, total_amount, order_status, delivery_address)
       VALUES (?, ?, ?, ?, ?)`
    ).run(customerId, restaurantId, totalAmount, status, deliveryAddress || null);
    return this.findById(info.lastInsertRowid);
  }
  addItem({ orderId, itemId, quantity, unitPrice }) {
    this.db.prepare(
      'INSERT INTO OrderItems (order_id, item_id, quantity, unit_price) VALUES (?, ?, ?, ?)'
    ).run(orderId, itemId, quantity, unitPrice);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Orders WHERE order_id = ?').get(id); }
  items(orderId) {
    return this.db.prepare(`
      SELECT oi.*, m.title, m.is_available FROM OrderItems oi
      JOIN MenuItems m ON m.item_id = oi.item_id
      WHERE oi.order_id = ?`).all(orderId);
  }
  setStatus(id, status) {
    const deliveredAt = status === 'Delivered' ? new Date().toISOString() : null;
    if (status === 'Delivered') {
      this.db.prepare('UPDATE Orders SET order_status = ?, delivered_at = ? WHERE order_id = ?')
        .run(status, deliveredAt, id);
    } else {
      this.db.prepare('UPDATE Orders SET order_status = ? WHERE order_id = ?').run(status, id);
    }
    return this.findById(id);
  }
  assignDriver(id, driverId) {
    this.db.prepare('UPDATE Orders SET driver_id = ? WHERE order_id = ?').run(driverId, id);
    return this.findById(id);
  }
  listByCustomer(customerId) {
    return this.db.prepare(`
      SELECT o.*, r.name AS restaurant_name FROM Orders o
      JOIN Restaurants r ON r.restaurant_id = o.restaurant_id
      WHERE o.customer_id = ? ORDER BY o.order_id DESC`).all(customerId);
  }
  listByRestaurant(restaurantId) {
    return this.db.prepare(`
      SELECT o.*, u.full_name AS customer_name FROM Orders o
      JOIN Users u ON u.user_id = o.customer_id
      WHERE o.restaurant_id = ? ORDER BY o.order_id DESC`).all(restaurantId);
  }
  listOffered() {
    return this.db.prepare(`
      SELECT o.*, r.name AS restaurant_name, r.address AS restaurant_address
      FROM Orders o JOIN Restaurants r ON r.restaurant_id = o.restaurant_id
      WHERE o.driver_id IS NULL AND o.order_status = 'Preparing'
      ORDER BY o.order_id`).all();
  }
  listByDriver(driverId) {
    return this.db.prepare(`
      SELECT o.*, r.name AS restaurant_name, r.address AS restaurant_address
      FROM Orders o JOIN Restaurants r ON r.restaurant_id = o.restaurant_id
      WHERE o.driver_id = ? ORDER BY o.order_id DESC`).all(driverId);
  }
  listAll() {
    return this.db.prepare(`
      SELECT o.*, r.name AS restaurant_name, u.full_name AS customer_name
      FROM Orders o
      JOIN Restaurants r ON r.restaurant_id = o.restaurant_id
      JOIN Users u ON u.user_id = o.customer_id
      ORDER BY o.order_id DESC`).all();
  }
  // Analytics of a period: the figures, the orders of each day, and the average
  // delivery time taken from the two timestamps of a delivered order.
  stats({ from = null, to = null } = {}) {
    const where = 'WHERE (? IS NULL OR date(created_at) >= date(?)) AND (? IS NULL OR date(created_at) <= date(?))';
    const args = [from, from, to, to];
    const totals = this.db.prepare(`
      SELECT COUNT(*) AS orders,
             COALESCE(SUM(CASE WHEN order_status NOT IN ('Rejected', 'Cancelled') THEN total_amount END), 0) AS revenue,
             COALESCE(SUM(CASE WHEN order_status = 'Cancelled' THEN 1 ELSE 0 END), 0) AS cancelled,
             COALESCE(SUM(CASE WHEN order_status = 'Rejected' THEN 1 ELSE 0 END), 0) AS rejected,
             COALESCE(SUM(CASE WHEN order_status = 'Delivered' THEN 1 ELSE 0 END), 0) AS delivered,
             COALESCE(AVG(CASE WHEN delivered_at IS NOT NULL
               THEN (julianday(delivered_at) - julianday(created_at)) * 1440 END), 0) AS avg_minutes
      FROM Orders ${where}`).get(...args);
    const perDay = this.db.prepare(`
      SELECT date(created_at) AS day, COUNT(*) AS orders,
             COALESCE(SUM(CASE WHEN order_status NOT IN ('Rejected', 'Cancelled') THEN total_amount END), 0) AS revenue
      FROM Orders ${where}
      GROUP BY day ORDER BY day`).all(...args);
    const cancellationRate = totals.orders ? (totals.cancelled + totals.rejected) / totals.orders : 0;
    return { ...totals, perDay, cancellationRate };
  }
}

class PaymentRepository {
  constructor(db) { this.db = db; }
  create({ orderId, method, status, transactionId }) {
    this.db.prepare(
      'INSERT INTO Payments (order_id, payment_method, payment_status, transaction_id) VALUES (?, ?, ?, ?)'
    ).run(orderId, method, status, transactionId ?? null);
    return this.findByOrder(orderId);
  }
  findByOrder(orderId) {
    return this.db.prepare('SELECT * FROM Payments WHERE order_id = ? ORDER BY payment_id DESC').get(orderId);
  }
  setStatus(id, status) {
    this.db.prepare('UPDATE Payments SET payment_status = ? WHERE payment_id = ?').run(status, id);
  }
}

class ReviewRepository {
  constructor(db) { this.db = db; }
  create({ orderId, customerId, driverId, stars, comment }) {
    const info = this.db.prepare(
      'INSERT INTO Reviews (order_id, customer_id, driver_id, stars, comment) VALUES (?, ?, ?, ?, ?)'
    ).run(orderId, customerId, driverId ?? null, stars, comment || null);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Reviews WHERE review_id = ?').get(id); }
  findByOrder(orderId) { return this.db.prepare('SELECT * FROM Reviews WHERE order_id = ?').get(orderId); }
  listByRestaurant(restaurantId) {
    return this.db.prepare(`
      SELECT rv.*, u.full_name AS customer_name FROM Reviews rv
      JOIN Orders o ON o.order_id = rv.order_id
      JOIN Users u ON u.user_id = rv.customer_id
      WHERE o.restaurant_id = ? ORDER BY rv.review_id DESC`).all(restaurantId);
  }
  averageForRestaurant(restaurantId) {
    return this.db.prepare(`
      SELECT COALESCE(AVG(rv.stars), 0) AS avg, COUNT(*) AS n FROM Reviews rv
      JOIN Orders o ON o.order_id = rv.order_id
      WHERE o.restaurant_id = ?`).get(restaurantId);
  }
  averageForDriver(driverId) {
    return this.db.prepare(`
      SELECT COALESCE(AVG(stars), 0) AS avg, COUNT(*) AS n FROM Reviews WHERE driver_id = ?`).get(driverId);
  }
  average() {
    return this.db.prepare('SELECT COALESCE(AVG(stars), 0) AS avg FROM Reviews').get().avg;
  }
}

function createRepositories(db) {
  return {
    users: new UserRepository(db),
    restaurants: new RestaurantRepository(db),
    menu: new MenuItemRepository(db),
    orders: new OrderRepository(db),
    payments: new PaymentRepository(db),
    reviews: new ReviewRepository(db),
  };
}

module.exports = { createRepositories, UserRepository, RestaurantRepository, MenuItemRepository,
  OrderRepository, PaymentRepository, ReviewRepository };
