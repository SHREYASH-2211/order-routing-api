/**
 * Express app setup.
 * Mounts middleware and routes; does NOT start the server (server.js does).
 */
require('dotenv').config();
const express = require('express');
const routes = require('./routes');

const app = express();

// JSON body parsing with error handling
app.use(express.json());

// Routes
app.use('/', routes);

// 404 handler
app.use((req, res) => {
    res.status(404).json({ error: 'Not found', message: `Cannot ${req.method} ${req.url}` });
});

// Global error handler (don't return stack to client in production)
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ error: 'Invalid JSON', message: 'Request body must contain valid JSON' });
    }
    console.error(err.stack || err.message);
    return res.status(500).json({ error: 'Internal server error', message: 'Something went wrong' });
});

module.exports = app;
