-- Online Food - database schema
-- The seven tables of the ERD in section 14 of the analysis models document.

CREATE TABLE IF NOT EXISTS Users (
  user_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name       TEXT    NOT NULL,
  email           TEXT    NOT NULL UNIQUE,
  password_hash   TEXT    NOT NULL,
  phone           TEXT    NOT NULL,
  role            TEXT    NOT NULL CHECK (role IN ('Customer', 'Manager', 'Driver', 'Admin')),
  is_active       INTEGER NOT NULL DEFAULT 1,
  default_address TEXT
);

CREATE TABLE IF NOT EXISTS Restaurants (
  restaurant_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT    NOT NULL,
  address          TEXT    NOT NULL,
  phone            TEXT    NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 1,
  manager_id       INTEGER REFERENCES Users(user_id),
  delivery_fee     NUMERIC NOT NULL DEFAULT 5,
  free_delivery_over NUMERIC,
  delivery_minutes INTEGER NOT NULL DEFAULT 30,
  distance_km      NUMERIC NOT NULL DEFAULT 3
);

CREATE TABLE IF NOT EXISTS MenuItems (
  item_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES Restaurants(restaurant_id),
  title         TEXT    NOT NULL,
  description   TEXT,
  price         NUMERIC NOT NULL CHECK (price > 0),
  is_available  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS Orders (
  order_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id      INTEGER NOT NULL REFERENCES Users(user_id),
  restaurant_id    INTEGER NOT NULL REFERENCES Restaurants(restaurant_id),
  driver_id        INTEGER REFERENCES Users(user_id),
  total_amount     NUMERIC NOT NULL,
  order_status     TEXT    NOT NULL CHECK (order_status IN
                     ('Placed', 'Preparing', 'Delivering', 'Delivered', 'Rejected', 'Cancelled')),
  delivery_address TEXT,
  created_at       TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at     TEXT
);

CREATE TABLE IF NOT EXISTS OrderItems (
  order_item_id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      INTEGER NOT NULL REFERENCES Orders(order_id),
  item_id       INTEGER NOT NULL REFERENCES MenuItems(item_id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  unit_price    NUMERIC NOT NULL
);

CREATE TABLE IF NOT EXISTS Payments (
  payment_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       INTEGER NOT NULL REFERENCES Orders(order_id),
  payment_method TEXT    NOT NULL CHECK (payment_method IN ('CreditCard', 'CashOnDelivery')),
  payment_status TEXT    NOT NULL CHECK (payment_status IN ('Pending', 'Completed', 'Failed', 'Refunded')),
  transaction_id TEXT
);

CREATE TABLE IF NOT EXISTS Reviews (
  review_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    INTEGER NOT NULL UNIQUE REFERENCES Orders(order_id),
  customer_id INTEGER NOT NULL REFERENCES Users(user_id),
  driver_id   INTEGER REFERENCES Users(user_id),
  stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment     TEXT,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
