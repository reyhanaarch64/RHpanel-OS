'use strict';

function createAudit(max = 200) {
  const items = [];
  return {
    add(type, detail = {}) {
      items.push({ at: Date.now(), type, ...detail });
      if (items.length > max) items.shift();
    },
    list(limit = 100) { return items.slice(-limit).reverse(); }
  };
}

module.exports = { createAudit };
