'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function createFixtureServer() {
  const fixtures = path.resolve(__dirname, '../fixtures');
  const server = http.createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.method !== 'GET') {
      return res.writeHead(403).end();
    }
    const route = req.url.split('?')[0];
    if (!/^\/[a-z0-9-]+\.html$/.test(route)) return res.writeHead(404).end();
    const file = path.join(fixtures, route.slice(1));
    fs.readFile(file, (err, body) => {
      if (err) return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  return server;
};
