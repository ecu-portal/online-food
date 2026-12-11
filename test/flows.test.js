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

// ------------------------------------------------ profile, password, filters
test('a customer saves a profile and the checkout starts from the saved address', async () => {
  const c = client();
  await c.post('/register', { fullName: 'Profile User', email: 'profile@example.com',
    phone: '0111', password: 'secret123', role: 'Customer' });

  const saved = await c.post('/profile', { fullName: 'Profile User Two', phone: '0122',
    defaultAddress: '9 Nile St, Giza' });
  assert.strictEqual(saved.status, 302);

  const page = await c.get('/profile');
  assert.match(page.text, /Profile User Two/);
  assert.match(page.text, /9 Nile St, Giza/);

  await c.post('/cart/add', { restaurantId: 1, itemId: 2, quantity: 1 });
  const checkout = await c.get('/checkout');
  assert.match(checkout.text, /value="9 Nile St, Giza"/, 'the saved address fills the checkout');

  const placed = await c.post('/checkout', { paymentMethod: 'CashOnDelivery',
    deliveryAddress: '9 Nile St, Giza' });
  assert.strictEqual(placed.status, 302);
  const order = await c.get(placed.location.split('?')[0]);
  assert.match(order.text, /9 Nile St, Giza/, 'the address is kept with the order');
});

test('a password change needs the current password and closes the other sessions', async () => {
  const a = client();
  await a.post('/register', { fullName: 'Pw User', email: 'pw@example.com', phone: '0133',
    password: 'secret123', role: 'Customer' });
  const b = client();
  await b.login('pw@example.com', 'secret123');

  const wrong = await a.post('/profile/password', { currentPassword: 'nope', newPassword: 'secret456' });
  assert.strictEqual(wrong.status, 403, 'a wrong current password is refused');

  const ok = await a.post('/profile/password', { currentPassword: 'secret123', newPassword: 'secret456' });
  assert.strictEqual(ok.status, 302);

  const stillMine = await a.get('/orders');
  assert.strictEqual(stillMine.status, 200, 'the session that changed the password stays open');
  const closed = await b.get('/orders');
  assert.strictEqual(closed.status, 302, 'the other session is closed');
  assert.match(closed.location, /\/login/);

  const fresh = client();
  const oldPassword = await fresh.post('/login', { email: 'pw@example.com', password: 'secret123' });
  assert.strictEqual(oldPassword.status, 401);
  const newPassword = await fresh.post('/login', { email: 'pw@example.com', password: 'secret456' });
  assert.strictEqual(newPassword.status, 302);
});

test('the search filters by rating, delivery time and price, and sorts the list', async () => {
  const c = client();
  const rated = await c.get('/?minRating=4');
  assert.match(rated.text, /Abou Tarek/);
  assert.doesNotMatch(rated.text, /Pizza Napoli/, 'a restaurant without a review is below the rating');

  const fast = await c.get('/?maxMinutes=30');
  assert.match(fast.text, /Pizza Napoli/);
  assert.doesNotMatch(fast.text, /Abou Tarek/, 'a 35 minute restaurant is too slow for the filter');

  const cheap = await c.get('/?maxPrice=40');
  assert.match(cheap.text, /Pizza Napoli/, 'its cheapest dish is 30');
  const pricey = await c.get('/?minPrice=100');
  assert.match(pricey.text, /No restaurant matches this search/, 'no restaurant starts at 100');

  const byFee = await c.get('/?sort=fee');
  const names = [...byFee.text.matchAll(/card-title">([^<]+)</g)].map((m) => m[1].trim());
  assert.deepStrictEqual(names, ['Green Bowl', 'Abou Tarek', 'Pizza Napoli']);
});

test('the restaurant page shows its average rating and its reviews, newest first', async () => {
  const c = client();
  const page = await c.get('/restaurants/1');
  assert.match(page.text, /\d\.\d \/ 5/, 'the average rating is shown');
  assert.match(page.text, /3 reviews/, 'the three reviews of the restaurant are counted');
  assert.match(page.text, /Hot and on time\./);
  assert.match(page.text, /Good, a little late\./);
  assert.ok(page.text.indexOf('Good food') < page.text.indexOf('Hot and on time.'),
    'the newest review comes first');
});

test('the administration shows the figures of a chosen period', async () => {
  const admin = client();
  await admin.login('admin@example.com');
  const all = await admin.get('/admin?from=2000-01-01&to=2099-12-31');
  assert.strictEqual(all.status, 200);
  assert.match(all.text, /Orders per day/);
  assert.match(all.text, /Cancellation rate/);
  assert.match(all.text, /Average delivery/);
  const none = await admin.get('/admin?from=2000-01-01&to=2000-01-02');
  assert.match(none.text, /No order in this period/, 'the period really filters the orders');
});

test('a customer repeats a delivered order and the items come back to the cart', async () => {
  const c = client();
  await c.login('customer2@example.com');
  const repeat = await c.post('/orders/3/repeat');
  assert.strictEqual(repeat.status, 302);
  assert.match(repeat.location, /\/cart/);
  const cart = await c.get('/cart');
  assert.match(cart.text, /Mumbar/);
});

test('the customer cancels a placed order and is refused once it is being prepared', async () => {
  const c = client();
  await c.login('customer2@example.com');

  const refused = await c.post('/orders/2/cancel');
  assert.strictEqual(refused.status, 409, 'a preparing order cannot be cancelled');

  await c.post('/cart/add', { restaurantId: 2, itemId: 6, quantity: 1 });
  const placed = await c.post('/checkout', { paymentMethod: 'CreditCard',
    cardNumber: '4111111111111111', deliveryAddress: '5 Corniche El Nil, Maadi, Cairo' });
  const orderId = Number(placed.location.split('?')[0].split('/').pop());
  const cancelled = await c.post('/orders/' + orderId + '/cancel');
  assert.strictEqual(cancelled.status, 302);

  const page = await c.get('/orders/' + orderId);
  assert.match(page.text, /You cancelled this order/);
  assert.match(page.text, /Refunded/, 'the paid order is refunded');
});

test('the delivery fee belongs to the restaurant and is free above its threshold', async () => {
  const c = client();
  await c.login('customer@example.com');

  await c.post('/cart/add', { restaurantId: 2, itemId: 6, quantity: 1 });
  const cart = await c.get('/cart');
  assert.match(cart.text, /12\.00/, 'Pizza Napoli charges 12');

  await c.post('/cart/update', { itemId: 6, quantity: 0 });
  await c.post('/cart/add', { restaurantId: 1, itemId: 2, quantity: 2 });
  const checkout = await c.get('/checkout');
  assert.match(checkout.text, /Delivery \(free\)/, 'Abou Tarek is free above 200');
});
