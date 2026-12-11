'use strict';

// Repository pattern: every SQL statement of the application lives in a
// repository. Services call repositories, controllers call services, and no
// controller or view ever sees a SQL string.

class UserRepository {
  constructor(db) { this.db = db; }
  create({ fullName, email, passwordHash, phone, role }) {
    const info = this.db.prepare(
      'INSERT INTO Users (full_name, email, password_hash, phone, role) VALUES (?, ?, ?, ?, ?)'
    ).run(fullName, String(email).toLowerCase(), passwordHash, phone, role);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Users WHERE user_id = ?').get(id); }
  findByEmail(email) { return this.db.prepare('SELECT * FROM Users WHERE email = ?').get(String(email).toLowerCase()); }
  list() { return this.db.prepare('SELECT * FROM Users ORDER BY role, full_name').all(); }
  setActive(id, active) {
    this.db.prepare('UPDATE Users SET is_active = ? WHERE user_id = ?').run(active ? 1 : 0, id);
    return this.findById(id);
  }
  count() { return this.db.prepare('SELECT COUNT(*) AS n FROM Users').get().n; }
}

class RestaurantRepository {
  constructor(db) { this.db = db; }
  create({ name, address, phone, managerId }) {
    const info = this.db.prepare(
      'INSERT INTO Restaurants (name, address, phone, manager_id) VALUES (?, ?, ?, ?)'
    ).run(name, address, phone, managerId ?? null);
    return this.findById(info.lastInsertRowid);
  }
  findById(id) { return this.db.prepare('SELECT * FROM Restaurants WHERE restaurant_id = ?').get(id); }
  findByManager(managerId) {
    return this.db.prepare('SELECT * FROM Restaurants WHERE manager_id = ?').get(managerId);
  }
  listActive() { return this.db.prepare('SELECT * FROM Restaurants WHERE is_active = 1 ORDER BY name').all(); }
  list() { return this.db.prepare('SELECT * FROM Restaurants ORDER BY name').all(); }
  search(term) {
    const like = '%' + term + '%';
    return this.db.prepare(`
      SELECT DISTINCT r.* FROM Restaurants r
      LEFT JOIN MenuItems m ON m.restaurant_id = r.restaurant_id
      WHERE r.is_active = 1 AND (r.name LIKE ? OR m.title LIKE ?)
      ORDER BY r.name`).all(like, like);
  }
  setActive(id, active) {
    this.db.prepare('UPDATE Restaurants SET is_active = ? WHERE restaurant_id = ?').run(active ? 1 : 0, id);
    return this.findById(id);
  }
  setManager(id, managerId) {
    this.db.prepare('UPDATE Restaurants SET manager_id = ? WHERE restaurant_id = ?').run(managerId, id);
    return this.findById(id);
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
  create({ customerId, restaurantId, totalAmount, status }) {
    const info = this.db.prepare(
      'INSERT INTO Orders (customer_id, restaurant_id, total_amount, order_status) VALUES (?, ?, ?, ?)'
    ).run(customerId, restaurantId, totalAmount, status);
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
      SELECT oi.*, m.title FROM OrderItems oi
      JOIN MenuItems m ON m.item_id = oi.item_id
      WHERE oi.order_id = ?`).all(orderId);
  }
  setStatus(id, status) {
    this.db.prepare('UPDATE Orders SET order_status = ? WHERE order_id = ?').run(status, id);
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
  stats() {
    return this.db.prepare(`
      SELECT COUNT(*) AS orders,
             COALESCE(SUM(CASE WHEN order_status <> 'Rejected' THEN total_amount END), 0) AS revenue,
             COALESCE(AVG(CASE WHEN order_status = 'Delivered' THEN total_amount END), 0) AS avg_delivered
      FROM Orders`).get();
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
