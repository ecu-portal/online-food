'use strict';
// Demo data: four role accounts, three restaurants with menus, and three orders
// in different states, so the video can be recorded without setting anything up.
const fs = require('node:fs');
const { openDatabase, defaultFile } = require('./db');
const { createRepositories } = require('./repositories');
const { createServices } = require('./services');

function seed({ dbFile = defaultFile, quiet = false } = {}) {
  if (dbFile !== ':memory:' && fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
  const db = openDatabase(dbFile);
  const repos = createRepositories(db);
  const services = createServices(repos);
  const log = quiet ? () => {} : console.log;
  const password = 'password123';

  const customer = repos.users.create({ fullName: 'Mona Customer', email: 'customer@example.com',
    phone: '01000000001', role: 'Customer', passwordHash: require('./services').hashPassword(password),
    defaultAddress: '14 El Nasr St, Heliopolis, Cairo' });
  const customer2 = repos.users.create({ fullName: 'Omar Customer', email: 'customer2@example.com',
    phone: '01000000002', role: 'Customer', passwordHash: require('./services').hashPassword(password),
    defaultAddress: '5 Corniche El Nil, Maadi, Cairo' });
  const manager = repos.users.create({ fullName: 'Hassan Manager', email: 'manager@example.com',
    phone: '01000000003', role: 'Manager', passwordHash: require('./services').hashPassword(password) });
  const manager2 = repos.users.create({ fullName: 'Salma Manager', email: 'manager2@example.com',
    phone: '01000000004', role: 'Manager', passwordHash: require('./services').hashPassword(password) });
  const driver = repos.users.create({ fullName: 'Ali Driver', email: 'driver@example.com',
    phone: '01000000005', role: 'Driver', passwordHash: require('./services').hashPassword(password) });
  repos.users.create({ fullName: 'Nour Admin', email: 'admin@example.com',
    phone: '01000000006', role: 'Admin', passwordHash: require('./services').hashPassword(password) });

  const r1 = repos.restaurants.create({ name: 'Abou Tarek', address: '12 Champollion St, Cairo',
    phone: '0225551111', managerId: manager.user_id, deliveryFee: 8, freeDeliveryOver: 200,
    deliveryMinutes: 35, distanceKm: 2.4 });
  const r2 = repos.restaurants.create({ name: 'Pizza Napoli', address: '8 Rue Boustan, Alexandria',
    phone: '0344442222', managerId: manager2.user_id, deliveryFee: 12, freeDeliveryOver: null,
    deliveryMinutes: 25, distanceKm: 4.8 });
  const r3 = repos.restaurants.create({ name: 'Green Bowl', address: '3 Nile Corniche, Giza',
    phone: '0233334444', deliveryFee: 5, freeDeliveryOver: 150, deliveryMinutes: 45, distanceKm: 6.1 });

  const menu = [
    [r1.restaurant_id, 'Koshari', 'Rice, lentils, pasta and tomato sauce', 45],
    [r1.restaurant_id, 'Grilled chicken', 'Half a chicken with rice', 120],
    [r1.restaurant_id, 'Mumbar', 'Stuffed intestine, house special', 90],
    [r2.restaurant_id, 'Margherita', 'Tomato, mozzarella and basil', 85],
    [r2.restaurant_id, 'Pepperoni', 'Tomato, mozzarella and pepperoni', 105],
    [r2.restaurant_id, 'Garlic bread', 'Six pieces with garlic butter', 30],
    [r3.restaurant_id, 'Fattoush', 'Mixed greens, sumac and crisp bread', 55],
    [r3.restaurant_id, 'Chicken bowl', 'Grilled chicken, quinoa and yoghurt', 95],
    [r3.restaurant_id, 'Fresh juice', 'Orange, carrot and ginger', 35],
  ];
  const items = menu.map(([restaurantId, title, description, price]) =>
    repos.menu.create({ restaurantId, title, description, price }));

  // Order 1: delivered, paid by card, with a review.
  const cart = { restaurantId: r1.restaurant_id, lines: [
    { itemId: items[0].item_id, title: items[0].title, unitPrice: items[0].price, quantity: 2 },
    { itemId: items[1].item_id, title: items[1].title, unitPrice: items[1].price, quantity: 1 },
  ] };
  const session = { cart };
  const order1 = services.orders.place(customer.user_id, session,
    { paymentMethod: 'CreditCard', cardNumber: '4111111111111111',
      deliveryAddress: '14 El Nasr St, Heliopolis, Cairo' });
  services.orders.accept(manager.user_id, order1.order_id);
  repos.orders.assignDriver(order1.order_id, driver.user_id);
  repos.orders.setStatus(order1.order_id, 'Delivering');
  repos.orders.setStatus(order1.order_id, 'Delivered');
  repos.reviews.create({ orderId: order1.order_id, customerId: customer.user_id,
    driverId: driver.user_id, stars: 5, comment: 'Hot and on time.' });

  // Order 2: placed and waiting for the restaurant, cash on delivery.
  const session2 = { cart: { restaurantId: r2.restaurant_id, lines: [
    { itemId: items[3].item_id, title: items[3].title, unitPrice: items[3].price, quantity: 1 },
  ] } };
  const order2 = services.orders.place(customer2.user_id, session2, { paymentMethod: 'CashOnDelivery',
    deliveryAddress: '5 Corniche El Nil, Maadi, Cairo' });
  services.orders.accept(manager2.user_id, order2.order_id);

  // Order 3: delivered to the second customer, rated four stars, so the
  // restaurant page shows an average over more than one review.
  const session3 = { cart: { restaurantId: r1.restaurant_id, lines: [
    { itemId: items[2].item_id, title: items[2].title, unitPrice: items[2].price, quantity: 1 },
  ] } };
  const order3 = services.orders.place(customer2.user_id, session3,
    { paymentMethod: 'CashOnDelivery', deliveryAddress: '5 Corniche El Nil, Maadi, Cairo' });
  services.orders.accept(manager.user_id, order3.order_id);
  repos.orders.assignDriver(order3.order_id, driver.user_id);
  repos.orders.setStatus(order3.order_id, 'Delivering');
  repos.orders.setStatus(order3.order_id, 'Delivered');
  repos.reviews.create({ orderId: order3.order_id, customerId: customer2.user_id,
    driverId: driver.user_id, stars: 4, comment: 'Good, a little late.' });

  log('Seeded: 6 users, 3 restaurants, 9 menu items, 3 orders.');
  log('Accounts (password ' + password + '):');
  log('  customer@example.com  manager@example.com  driver@example.com  admin@example.com');
  log('Orders: #' + order1.order_id + ' delivered, #' + order2.order_id + ' preparing, #' +
    order3.order_id + ' delivered');
  return { db, repos, services };
}

if (require.main === module) seed();

module.exports = { seed };
