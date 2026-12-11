'use strict';
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const { openDatabase, defaultFile } = require('./db');
const { createRepositories } = require('./repositories');
const { createServices } = require('./services');
const { build } = require('./controllers');
const { requireAuth, requireRole } = require('./middleware/auth');

// Application factory: the tests build an app on an in-memory database, the
// server builds one on the file database. Nothing else differs.
function createApp({ dbFile = defaultFile, sessionSecret = 'online-food-demo-secret' } = {}) {
  const db = openDatabase(dbFile);
  const repos = createRepositories(db);
  const services = createServices(repos);
  const c = build(services);

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use(session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: true,
    cookie: { httpOnly: true, sameSite: 'lax' },
  }));

  app.use((req, res, next) => {
    res.locals.user = req.session.userId
      ? { id: req.session.userId, role: req.session.role, name: req.session.fullName }
      : null;
    res.locals.cartCount = (req.session.cart ? req.session.cart.lines : [])
      .reduce((n, l) => n + l.quantity, 0);
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;
    next();
  });

  // REQ-4: a password change raises the counter of the account, and every
  // session opened with an older counter is closed on its next request.
  app.use((req, res, next) => {
    if (req.session.userId && !services.auth.sessionStillValid(req.session.userId, req.session.epoch)) {
      return req.session.destroy(() => res.redirect('/login?expired=1'));
    }
    return next();
  });

  // ------------------------------------------------------------ public
  app.get('/', c.pages.home);
  app.get('/restaurants/:id', c.pages.restaurant);
  app.get('/login', c.pages.login);
  app.post('/login', c.pages.doLogin);
  app.get('/register', c.pages.register);
  app.post('/register', c.pages.doRegister);
  app.post('/logout', c.pages.logout);
  app.get('/notifications', c.pages.notifications);

  // ----------------------------------------------------------- profile
  app.get('/profile', requireAuth, c.profile.show);
  app.post('/profile', requireAuth, c.profile.update);
  app.post('/profile/password', requireAuth, c.profile.password);

  // -------------------------------------------------------------- cart
  app.get('/cart', c.cart.show);
  app.post('/cart/add', c.cart.add);
  app.post('/cart/update', c.cart.update);
  app.post('/cart/remove', c.cart.remove);
  app.get('/checkout', requireAuth, c.cart.checkout);
  app.post('/checkout', requireAuth, c.cart.place);

  // ------------------------------------------------------------ orders
  app.get('/orders', requireAuth, c.orders.list);
  app.get('/orders/:id', requireAuth, c.orders.detail);
  app.post('/orders/:id/review', requireAuth, c.orders.review);
  app.post('/orders/:id/cancel', requireAuth, c.orders.cancel);
  app.post('/orders/:id/repeat', requireAuth, c.orders.repeat);

  // ----------------------------------------------------- restaurant side
  app.get('/manager', requireRole('Manager'), c.manager.dashboard);
  app.get('/manager/menu', requireRole('Manager'), c.manager.menu);
  app.post('/manager/menu', requireRole('Manager'), c.manager.createItem);
  app.post('/manager/menu/:id/update', requireRole('Manager'), c.manager.updateItem);
  app.post('/manager/menu/:id/toggle', requireRole('Manager'), c.manager.toggleItem);
  app.post('/manager/menu/:id/delete', requireRole('Manager'), c.manager.deleteItem);
  app.post('/manager/orders/:id/accept', requireRole('Manager'), c.manager.accept);
  app.post('/manager/orders/:id/reject', requireRole('Manager'), c.manager.reject);
  app.post('/manager/orders/:id/ready', requireRole('Manager'), c.manager.ready);

  // ------------------------------------------------------------ delivery
  app.get('/driver', requireRole('Driver'), c.driver.dashboard);
  app.post('/driver/orders/:id/accept', requireRole('Driver'), c.driver.accept);
  app.post('/driver/orders/:id/advance', requireRole('Driver'), c.driver.advance);

  // --------------------------------------------------------------- admin
  app.get('/admin', requireRole('Admin'), c.admin.dashboard);
  app.post('/admin/users/:id/active', requireRole('Admin'), c.admin.toggleUser);
  app.post('/admin/restaurants/:id/active', requireRole('Admin'), c.admin.toggleRestaurant);

  app.use((req, res) => res.status(404).render('pages/error', {
    title: 'Not found', status: 404, message: 'This page does not exist.',
  }));

  // Every service error reaches one place and is shown on the page.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).render('pages/error', {
      title: 'Something went wrong', status, message: err.message || 'Unexpected error',
    });
  });

  app.locals.services = services;
  app.locals.db = db;
  return app;
}

module.exports = { createApp };
