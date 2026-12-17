#!/usr/bin/env node
/**
 * Database initialization script.
 * Creates the database schema from database/schema.sql.
 * Run once after creating the database.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

async function main() {
    const pool = new Pool({
        host: process.env.DB_HOST || '/tmp',
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_NAME || 'order_routing_db',
        user: process.env.DB_USER || process.env.USER || 'postgres',
        password: process.env.DB_PASSWORD || undefined,
    });

    const schemaPath = path.join(__dirname, '..', 'database', 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf-8');

    const client = await pool.connect();
    try {
        console.log('Initializing database schema...');
        await client.query('BEGIN');
        await client.query(schema);
        await client.query('COMMIT');
        console.log('Schema created successfully.');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Failed to initialize schema:', err.message);
        process.exit(1);
    } finally {
        client.release();
        await pool.end();
    }
}

main();
