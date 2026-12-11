# Online Food

Phase 2 implementation of the Online Food system: Node.js, Express, EJS,
Bootstrap 5 and SQLite.

## Install

    npm install

`better-sqlite3` installs a prebuilt binary. If npm has to build it from source:
`sudo apt install -y build-essential python3` then `npm install` again.

## Seed the demo data

    npm run seed

## Run

    npm start

Open http://localhost:3000 (or `PORT=4000 npm start`).

## Test

    npm test

Seventeen end-to-end tests drive the real application over HTTP: the account
flows, the menu rules, the cart and the totals, the two payment paths, the
kitchen, the delivery, the review, the profile, the password change with the
closing of the other sessions, the search filters and sorting, the analytics
period, the repeat of an order, the cancellation rule and the delivery fee of
each restaurant.

## What the system does

| Area | Pages |
| --- | --- |
| Accounts | register, sign in, profile (name, phone, default address), change the password, which closes every other session |
| Browsing | restaurant list with the search, the rating, the delivery time, the price range and the sorting; restaurant page with its average rating and its reviews |
| Cart and checkout | cart with the quantities and the totals, delivery address, card or cash, order confirmation |
| Orders | order tracking, cancellation while the order is still placed, repeat a previous order in one click, review after delivery |
| Restaurant | dashboard, accept or reject an order, preparation time, mark ready, menu management with the archive rule |
| Delivery | offered deliveries, accept, pickup, out for delivery, delivered, own rating |
| Administration | accounts, restaurants, and the figures of a chosen period: orders, revenue, average delivery time, cancellation rate, orders per day |

## Demo accounts

Password for all of them: `password123`

| Role | Email |
| --- | --- |
| Customer | customer@example.com |
| Customer | customer2@example.com |
| Restaurant manager | manager@example.com |
| Restaurant manager | manager2@example.com |
| Delivery driver | driver@example.com |
| System admin | admin@example.com |

## Structure

    src/app.js            routes and the application factory
    src/controllers/      one thin controller per area
    src/services/         the business rules
    src/repositories/     every SQL statement
    src/patterns/         strategy (payments) and observer (order events)
    src/views/            EJS templates with Bootstrap 5
    src/schema.sql        the seven tables
    test/flows.test.js    the end-to-end tests
