'use strict';
const { EventEmitter } = require('node:events');

// Observer pattern: the order services publish domain events here and the
// notification service (and anything else that subscribes) reacts to them.
// Nothing in the order flow knows who listens.
class OrderEvents extends EventEmitter {
  constructor() {
    super();
    this.feed = [];           // in-memory feed so the demo can show the events
    this.on('order', (event) => {
      this.feed.unshift({ ...event, at: new Date().toISOString() });
      this.feed.length = Math.min(this.feed.length, 50);
    });
  }
  publish(event) {
    this.emit('order', event);
  }
}

module.exports = new OrderEvents();
