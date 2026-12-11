'use strict';
const { CartService } = require('../services');

// Thin controllers: read the request, call one service, choose a view or a redirect.
function build(services) {
  const wrap = (fn) => (req, res, next) => {
    try { return fn(req, res, next); } catch (err) { next(err); }
  };

  const pages = {
    home: wrap((req, res) => {
      const { filters, restaurants } = services.browse.search({
        term: req.query.q || '',
        minRating: req.query.minRating,
        maxMinutes: req.query.maxMinutes,
        minPrice: req.query.minPrice,
        maxPrice: req.query.maxPrice,
        sort: req.query.sort,
      });
      res.render('pages/home', { title: 'Restaurants', restaurants, filters, term: filters.term });
    }),
    restaurant: wrap((req, res) => {
      const data = services.browse.restaurantPage(Number(req.params.id));
      res.render('pages/restaurant', { title: data.restaurant.name, ...data,
        cart: CartService.get(req.session) });
    }),
    login: (req, res) => res.render('pages/login', { title: 'Sign in', next: req.query.next || '/',
      expired: req.query.expired === '1' }),
    register: (req, res) => res.render('pages/register', { title: 'Create an account' }),
    doLogin: wrap((req, res) => {
      const user = services.auth.login({ email: req.body.email, password: req.body.password });
      req.session.userId = user.user_id;
      req.session.role = user.role;
      req.session.fullName = user.full_name;
      req.session.epoch = services.auth.epochOf(user.user_id);
      res.redirect(homeFor(user.role));
    }),
    doRegister: wrap((req, res) => {
      const user = services.auth.register({ fullName: req.body.fullName, email: req.body.email,
        password: req.body.password, phone: req.body.phone, role: req.body.role });
      req.session.userId = user.user_id;
      req.session.role = user.role;
      req.session.fullName = user.full_name;
      req.session.epoch = services.auth.epochOf(user.user_id);
      res.redirect(homeFor(user.role));
    }),
    logout: (req, res) => req.session.destroy(() => res.redirect('/')),
    notifications: (req, res) => res.render('pages/notifications', { title: 'Notifications',
      feed: services.events.feed }),
  };

  // REQ-3 and REQ-4: the profile and the password of the signed in user.
  const profile = {
    show: wrap((req, res) => {
      const { user, addresses } = services.auth.profile(req.session.userId);
      res.render('pages/profile', { title: 'My profile', profile: user, addresses,
        saved: req.query.saved === '1', passwordChanged: req.query.password === '1' });
    }),
    update: wrap((req, res) => {
      const user = services.auth.updateProfile(req.session.userId, {
        fullName: req.body.fullName, phone: req.body.phone, defaultAddress: req.body.defaultAddress,
      });
      req.session.fullName = user.full_name;
      res.redirect('/profile?saved=1');
    }),
    password: wrap((req, res) => {
      const epoch = services.auth.changePassword(req.session.userId, {
        currentPassword: req.body.currentPassword, newPassword: req.body.newPassword,
      });
      // This session stays open on the new counter; every other one is closed.
      req.session.epoch = epoch;
      res.redirect('/profile?password=1');
    }),
  };

  const cart = {
    show: (req, res) => res.render('pages/cart', { title: 'Cart',
      totals: services.cart.totals(req.session) }),
    add: wrap((req, res) => {
      services.cart.add(req.session, req.body.restaurantId, req.body.itemId, req.body.quantity);
      res.redirect('/cart');
    }),
    update: wrap((req, res) => {
      services.cart.setQuantity(req.session, req.body.itemId, req.body.quantity);
      res.redirect('/cart');
    }),
    remove: wrap((req, res) => {
      services.cart.remove(req.session, req.body.itemId);
      res.redirect('/cart');
    }),
    checkout: (req, res) => {
      const totals = services.cart.totals(req.session);
      if (!totals.lines.length) return res.redirect('/cart');
      const { user, addresses } = services.auth.profile(req.session.userId);
      res.render('pages/checkout', { title: 'Checkout', totals,
        addresses, defaultAddress: user.default_address || '' });
    },
    place: wrap((req, res) => {
      const order = services.orders.place(req.session.userId, req.session,
        { paymentMethod: req.body.paymentMethod, cardNumber: req.body.cardNumber,
          deliveryAddress: req.body.deliveryAddress });
      res.redirect('/orders/' + order.order_id + '?placed=1');
    }),
  };

  const orders = {
    list: wrap((req, res) => res.render('pages/orders', { title: 'My orders',
      orders: services.orders.repos.orders.listByCustomer(req.session.userId),
      repeated: req.query.repeated === '1' })),
    detail: wrap((req, res) => {
      const user = services.auth.getById(req.session.userId);
      const data = services.orders.detailFor(user, Number(req.params.id));
      res.render('pages/order', { title: 'Order #' + data.order.order_id, ...data,
        justPlaced: req.query.placed === '1' });
    }),
    review: wrap((req, res) => {
      services.reviews.create(req.session.userId, Number(req.params.id),
        { stars: req.body.stars, comment: req.body.comment });
      res.redirect('/orders/' + req.params.id);
    }),
    cancel: wrap((req, res) => {
      services.orders.cancel(req.session.userId, Number(req.params.id));
      res.redirect('/orders/' + req.params.id);
    }),
    repeat: wrap((req, res) => {
      services.orders.repeat(req.session.userId, Number(req.params.id), req.session);
      res.redirect('/cart?repeated=1');
    }),
  };

  const manager = {
    dashboard: wrap((req, res) => {
      const restaurant = services.menu.restaurantOf(req.session.userId);
      const rating = services.orders.repos.reviews.averageForRestaurant(restaurant.restaurant_id);
      res.render('manager/dashboard', { title: 'Restaurant dashboard', restaurant,
        rating: Number(rating.avg), reviewCount: rating.n,
        orders: services.orders.repos.orders.listByRestaurant(restaurant.restaurant_id),
        reviews: services.orders.repos.reviews.listByRestaurant(restaurant.restaurant_id) });
    }),
    menu: wrap((req, res) => {
      const restaurant = services.menu.restaurantOf(req.session.userId);
      res.render('manager/menu', { title: 'Menu', restaurant, items: services.menu.list(req.session.userId) });
    }),
    createItem: wrap((req, res) => {
      services.menu.create(req.session.userId, req.body);
      res.redirect('/manager/menu');
    }),
    updateItem: wrap((req, res) => {
      services.menu.update(req.session.userId, Number(req.params.id), req.body);
      res.redirect('/manager/menu');
    }),
    toggleItem: wrap((req, res) => {
      services.menu.toggle(req.session.userId, Number(req.params.id));
      res.redirect('/manager/menu');
    }),
    deleteItem: wrap((req, res) => {
      services.menu.remove(req.session.userId, Number(req.params.id));
      res.redirect('/manager/menu');
    }),
    accept: wrap((req, res) => {
      services.orders.accept(req.session.userId, Number(req.params.id), req.body.minutes);
      res.redirect('/manager');
    }),
    reject: wrap((req, res) => {
      services.orders.reject(req.session.userId, Number(req.params.id), req.body.reason);
      res.redirect('/manager');
    }),
    ready: wrap((req, res) => {
      services.orders.markReady(req.session.userId, Number(req.params.id));
      res.redirect('/manager');
    }),
  };

  const driver = {
    dashboard: wrap((req, res) => res.render('driver/dashboard', { title: 'Deliveries',
      offered: services.delivery.offered(), mine: services.delivery.mine(req.session.userId),
      rating: services.delivery.ratingOf(req.session.userId) })),
    accept: wrap((req, res) => {
      services.delivery.accept(req.session.userId, Number(req.params.id));
      res.redirect('/driver');
    }),
    advance: wrap((req, res) => {
      services.delivery.advance(req.session.userId, Number(req.params.id), req.body.status);
      res.redirect('/driver');
    }),
  };

  const admin = {
    dashboard: wrap((req, res) => res.render('admin/dashboard', { title: 'Administration',
      ...services.admin.overview({ from: req.query.from, to: req.query.to }) })),
    toggleUser: wrap((req, res) => {
      services.admin.setUserActive(req.session.userId, Number(req.params.id), req.body.active === '1');
      res.redirect('/admin');
    }),
    toggleRestaurant: wrap((req, res) => {
      services.admin.setRestaurantActive(Number(req.params.id), req.body.active === '1');
      res.redirect('/admin');
    }),
  };

  return { pages, profile, cart, orders, manager, driver, admin };
}

function homeFor(role) {
  return { Manager: '/manager', Driver: '/driver', Admin: '/admin' }[role] || '/';
}

module.exports = { build, homeFor };
