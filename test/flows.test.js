'use strict';
// End to end tests: the real Express app on a real SQLite file, driven over HTTP.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { seed } = require('../src/seed');
const { createApp } = require('../src/app');

const dbFile = path.join(os.tmpdir(), 'online-food-test-' + process.pid + '.db');
seed({ dbFile, quiet: true });
const app = createApp({ dbFile });
let base;
let server;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      base = 'http://127.0.0.1:' + server.address().port;
      resolve();
    });
  });
});

test.after(() => {
  server.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbFile + suffix); } catch { /* not there */ }
  }
});

// A tiny browser: keeps the session cookie, never follows a redirect.
function client() {
  let cookie = '';
  const call = async (method, url, form) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text };
  };
  return {
    get: (url) => call('GET', url),
    post: (url, form) => call('POST', url, form || {}),
    async login(email, password = 'password123') {
      const res = await call('POST', '/login', { email, password });
      assert.strictEqual(res.status, 302, 'login should redirect');
      return res;
    },
  };
}

test('a customer registers, browses the menu and is refused a manager page', async () => {
  const c = client();
  const reg = await c.post('/register', { fullName: 'Test Customer', email: 'test1@example.com',
    phone: '0100', password: 'secret123', role: 'Customer' });
  assert.strictEqual(reg.status, 302);

  const home = await c.get('/');
  assert.strictEqual(home.status, 200);
  assert.match(home.text, /Abou Tarek/);

  const search = await c.get('/?q=Koshari');
  assert.match(search.text, /Abou Tarek/);

  const menu = await c.get('/restaurants/1');
  assert.strictEqual(menu.status, 200);
  assert.match(menu.text, /Koshari/);

  const forbidden = await c.get('/manager');
  assert.strictEqual(forbidden.status, 403);
});

test('a guest is sent to the sign in page by the checkout', async () => {
  const c = client();
  const res = await c.get('/checkout');
  assert.strictEqual(res.status, 302);
  assert.match(res.location, /\/login/);
});

test('the whole order lifecycle: cart, card payment, kitchen, driver, delivery, review', async () => {
  const customer = client();
  await customer.login('customer@example.com');

  const add = await customer.post('/cart/add', { restaurantId: 1, itemId: 1, quantity: 2 });
  assert.strictEqual(add.status, 302);
  const cart = await customer.get('/cart');
  assert.match(cart.text, /Koshari/);
  assert.match(cart.text, /Total/);

  const place = await customer.post('/checkout', { paymentMethod: 'CreditCard', cardNumber: '4111111111111111' });
  assert.strictEqual(place.status, 302);
  const orderUrl = place.location.split('?')[0];
  const orderId = Number(orderUrl.split('/').pop());
  assert.ok(orderId > 0);
  const order = await customer.get(orderUrl);
  assert.match(order.text, /Placed/);
  assert.match(order.text, /Completed/, 'the card payment is completed');

  const manager = client();
  await manager.login('manager@example.com');
  assert.strictEqual((await manager.post('/manager/orders/' + orderId + '/accept', { minutes: 15 })).status, 302);
  const dash = await manager.get('/manager');
  assert.match(dash.text, /Preparing/);
  assert.strictEqual((await manager.post('/manager/orders/' + orderId + '/ready')).status, 302);

  const otherManager = client();
  await otherManager.login('manager2@example.com');
  assert.strictEqual((await otherManager.post('/manager/orders/' + orderId + '/accept')).status, 404);

  const driver = client();
  await driver.login('driver@example.com');
  const offered = await driver.get('/driver');
  assert.match(offered.text, new RegExp('>' + orderId + '<'));
  assert.strictEqual((await driver.post('/driver/orders/' + orderId + '/accept')).status, 302);
  assert.strictEqual((await driver.post('/driver/orders/' + orderId + '/advance', { status: 'Delivering' })).status, 302);
  assert.strictEqual((await driver.post('/driver/orders/' + orderId + '/advance', { status: 'Delivered' })).status, 302);

  const delivered = await customer.get(orderUrl);
  assert.match(delivered.text, /Delivered/);
  const review = await customer.post('/orders/' + orderId + '/review', { stars: 4, comment: 'Good food' });
  assert.strictEqual(review.status, 302);
  const afterReview = await customer.get(orderUrl);
  assert.match(afterReview.text, /Your review: 4 stars/);

  const twice = await customer.post('/orders/' + orderId + '/review', { stars: 5 });
  assert.strictEqual(twice.status, 400);
});

test('a declined card creates no order and keeps the cart', async () => {
  const customer = client();
  await customer.login('customer@example.com');
  await customer.post('/cart/add', { restaurantId: 1, itemId: 2, quantity: 1 });
  const declined = await customer.post('/checkout', { paymentMethod: 'CreditCard', cardNumber: '4111111111110000' });
  assert.strictEqual(declined.status, 402);
  assert.match(declined.text, /declined/i);
  const cart = await customer.get('/cart');
  assert.match(cart.text, /Grilled chicken/, 'the cart is kept after a decline');
});

test('cash on delivery leaves the payment pending', async () => {
  const customer = client();
  await customer.login('customer@example.com');
  await customer.post('/cart/add', { restaurantId: 2, itemId: 4, quantity: 1 });
  const place = await customer.post('/checkout', { paymentMethod: 'CashOnDelivery' });
  assert.strictEqual(place.status, 302);
  const order = await customer.get(place.location.split('?')[0]);
  assert.match(order.text, /CashOnDelivery - Pending/);
});

test('the manager rejects an order and the card payment is refunded', async () => {
  const customer = client();
  await customer.login('customer@example.com');
  await customer.post('/cart/add', { restaurantId: 1, itemId: 3, quantity: 1 });
  const place = await customer.post('/checkout', { paymentMethod: 'CreditCard', cardNumber: '4111111111111111' });
  const orderId = Number(place.location.split('?')[0].split('/').pop());

  const manager = client();
  await manager.login('manager@example.com');
  assert.strictEqual((await manager.post('/manager/orders/' + orderId + '/reject', { reason: 'Out of stock' })).status, 302);
  const order = await customer.get('/orders/' + orderId);
  assert.match(order.text, /rejected/i);
  assert.match(order.text, /Refunded/);
});

test('the menu is editable and an item used in an order is hidden, not deleted', async () => {
  const manager = client();
  await manager.login('manager@example.com');
  assert.strictEqual((await manager.post('/manager/menu', { title: 'Tea', description: 'Mint tea', price: '15' })).status, 302);
  let page = await manager.get('/manager/menu');
  assert.match(page.text, /Tea/);

  assert.strictEqual((await manager.post('/manager/menu/1/toggle')).status, 302);
  page = await manager.get('/manager/menu');
  assert.match(page.text, /Hidden/);

  assert.strictEqual((await manager.post('/manager/menu/1/delete')).status, 302);
  const menuPage = await manager.get('/restaurants/1');
  assert.match(menuPage.text, /Koshari/);
});

test('the admin deactivates a user, who can no longer sign in', async () => {
  const admin = client();
  await admin.login('admin@example.com');
  const page = await admin.get('/admin');
  assert.strictEqual(page.status, 200);
  assert.match(page.text, /Administration/);

  assert.strictEqual((await admin.post('/admin/users/1/active', { active: '0' })).status, 302);

  const blocked = client();
  const res = await blocked.post('/login', { email: 'customer@example.com', password: 'password123' });
  assert.strictEqual(res.status, 403);
  assert.match(res.text, /deactivated/);

  assert.strictEqual((await admin.post('/admin/users/1/active', { active: '1' })).status, 302);
});

test('the notification observer collected the order events', async () => {
  const res = await fetch(base + '/notifications');
  const text = await res.text();
  assert.match(text, /OrderPlaced/);
  assert.match(text, /OrderOnTheWay|OrderDelivered/);
});
