'use strict';

const http = require('node:http');

http.createServer((req, res) => {
  if (req.url !== '/status') {
    res.writeHead(404);
    return res.end('not found');
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    app: process.env.RHPANEL_APP_ID,
    status: 'running',
    time: new Date().toISOString()
  }));
}).listen(process.env.RHPANEL_SOCKET);
