'use strict';

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session.userId) return res.redirect('/login');
    if (!roles.includes(req.session.role)) {
      return res.status(403).render('pages/error', { title: 'Not allowed', status: 403,
        message: 'Your role cannot open this page.' });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };
