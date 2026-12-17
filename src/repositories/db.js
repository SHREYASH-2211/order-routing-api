/**
 * Database connection pool.
 * Uses pg (node-postgres) with connection pooling.
 */
require('dotenv').config();
const { Pool } = require('pg');

const max = process.env.DB_POOL_MAX ? Number(process.env.DB_POOL_MAX) : 20;
if (!Number.isSafeInteger(max) || max < 1) {
    throw new Error('DB_POOL_MAX must be a positive integer');
}

const pool = new Pool({
    host: process.env.DB_HOST || '/tmp',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'order_routing_db',
    user: process.env.DB_USER || process.env.USER || 'postgres',
    password: process.env.DB_PASSWORD || undefined,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000
});

pool.on('error', (err) => {
    console.error('Unexpected database pool error:', err);
});

module.exports = {
    pool,
    query: (text, params) => pool.query(text, params),
    getClient: () => pool.connect()
};
