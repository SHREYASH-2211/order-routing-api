#!/usr/bin/env node
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { validateOrder } = require('../src/validators/orderValidator');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEPOTS = new Set(['DEL', 'BOM', 'BLR', 'HYD']);
const TRUCK_TYPES = new Set(['mini', 'lcv', '14ft', '20ft', 'reefer', 'reefer_hv']);

function parseCsv(filePath) {
    return parseCsvContent(fs.readFileSync(filePath, 'utf8'), filePath);
}

function parseCsvContent(content, source = 'CSV input') {
    const text = content.replace(/^\uFEFF/, '');
    const records = [];
    let row = [];
    let field = '';
    let quoted = false;
    let afterQuote = false;
    let line = 1;
    let recordLine = 1;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            } else if (char === '"') {
                quoted = false;
                afterQuote = true;
            } else {
                field += char;
                if (char === '\n') line++;
                if (char === '\r' && text[i + 1] !== '\n') line++;
            }
        } else if (afterQuote && (char === ' ' || char === '\t')) {
            continue;
        } else if (afterQuote && char === ',') {
            row.push(field);
            field = '';
            afterQuote = false;
        } else if (afterQuote && (char === '\n' || char === '\r')) {
            row.push(field);
            if (row.some(value => value.length > 0)) records.push({ values: row, line: recordLine });
            row = [];
            field = '';
            afterQuote = false;
            if (char === '\r' && text[i + 1] === '\n') i++;
            line++;
            recordLine = line;
        } else if (afterQuote) {
            throw new Error(`Unexpected character after closing quote in ${source} at line ${line}`);
        } else if (char === '"' && field.length === 0) {
            quoted = true;
        } else if (char === '"') {
            throw new Error(`Unexpected quote in ${source} at line ${line}`);
        } else if (char === ',') {
            row.push(field);
            field = '';
        } else if (char === '\n' || char === '\r') {
            row.push(field);
            if (row.some(value => value.length > 0)) records.push({ values: row, line: recordLine });
            row = [];
            field = '';
            if (char === '\r' && text[i + 1] === '\n') i++;
            line++;
            recordLine = line;
        } else {
            field += char;
        }
    }
    if (quoted) throw new Error(`Unclosed quoted field in ${source} starting at line ${recordLine}`);
    if (field.length || row.length || afterQuote) {
        row.push(field);
        if (row.some(value => value.length > 0)) records.push({ values: row, line: recordLine });
    }
    if (records.length === 0) throw new Error(`CSV file is empty: ${source}`);
    const headers = records.shift().values.map(header => header.trim());
    if (headers.some(header => !header)) throw new Error(`CSV has an empty column name: ${source}`);
    if (new Set(headers).size !== headers.length) throw new Error(`CSV has duplicate column names: ${source}`);
    return records.map(({ values, line: recordLineNumber }) => {
        if (values.length !== headers.length) {
            return {
                line: recordLineNumber,
                values: null,
                error: `Expected ${headers.length} columns, got ${values.length}`
            };
        }
        return {
            line: recordLineNumber,
            values: Object.fromEntries(headers.map((header, i) => [header, values[i].trim()]))
        };
    });
}

function numberField(value, name, {
    min = -Infinity,
    max = Infinity,
    exclusiveMin = false,
    scale
} = {}) {
    const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
    const number = Number(value);
    if (!decimal.test(value) || !Number.isFinite(number) ||
        (exclusiveMin ? number <= min : number < min) || number > max) {
        throw new Error(`Invalid ${name}: ${value}`);
    }
    if (scale !== undefined && (value.split('.')[1] || '').length > scale) {
        throw new Error(`Invalid ${name}: supports at most ${scale} decimal places`);
    }
    return number;
}

function textField(value, name, maxLength) {
    if (!value) throw new Error(`Missing ${name}`);
    if (value.length > maxLength) throw new Error(`${name} must be at most ${maxLength} characters`);
}

function booleanField(value, name) {
    if (value !== 'true' && value !== 'false') throw new Error(`Invalid ${name}: ${value}`);
    return value === 'true';
}

function validateDriver(row) {
    const errors = [];
    try {
        textField(row.driver_id, 'driver_id', 20);
        textField(row.name, 'name', 100);
        textField(row.licence_class, 'licence_class', 10);
        if (!['LMV', 'HMV'].includes(row.licence_class)) throw new Error(`Invalid licence_class: ${row.licence_class}`);
        textField(row.depot, 'depot', 10);
        if (!DEPOTS.has(row.depot)) throw new Error(`Invalid depot: ${row.depot}`);
        numberField(row.hours_driven_today, 'hours_driven_today', { min: 0, max: 999999.9999, scale: 4 });
        numberField(row.rating, 'rating', { min: 1, max: 5, scale: 2 });
        booleanField(row.hazmat_certified, 'hazmat_certified');
        booleanField(row.on_duty, 'on_duty');
    } catch (error) {
        errors.push(error.message);
    }
    return errors;
}

function validateTruck(row) {
    const errors = [];
    try {
        textField(row.truck_id, 'truck_id', 20);
        textField(row.type, 'type', 20);
        if (!TRUCK_TYPES.has(row.type)) throw new Error(`Invalid type: ${row.type}`);
        for (const field of ['capacity_kg', 'capacity_m3', 'gvw_kg']) {
            numberField(row[field], field, { min: 0, max: 99999999.99, exclusiveMin: true, scale: 2 });
        }
        textField(row.depot, 'depot', 10);
        if (!DEPOTS.has(row.depot)) throw new Error(`Invalid depot: ${row.depot}`);
        textField(row.status, 'status', 20);
        if (!['available', 'maintenance'].includes(row.status)) throw new Error(`Invalid status: ${row.status}`);
        booleanField(row.refrigerated, 'refrigerated');
        booleanField(row.hazmat_approved, 'hazmat_approved');
    } catch (error) {
        errors.push(error.message);
    }
    return errors;
}

function parseOrder(row) {
    return {
        order_id: row.order_id,
        customer: row.customer,
        pickup_lat: Number(row.pickup_lat),
        pickup_lon: Number(row.pickup_lon),
        drop_lat: Number(row.drop_lat),
        drop_lon: Number(row.drop_lon),
        weight_kg: Number(row.weight_kg),
        volume_m3: Number(row.volume_m3),
        temp_controlled: row.temp_controlled === 'true',
        hazmat: row.hazmat === 'true',
        priority: row.priority
    };
}

function validateRows(filename, validate, transform = row => row) {
    const accepted = [];
    const rejected = [];
    const seenIds = new Set();
    for (const record of parseCsv(path.join(DATA_DIR, filename))) {
        let errors = record.error ? [record.error] : validate(record.values);
        if (!errors.length) {
            const value = transform(record.values);
            const id = value.driver_id || value.truck_id || value.order_id;
            if (seenIds.has(id)) errors = [`Duplicate ID: ${id}`];
            else seenIds.add(id);
            if (!errors.length) accepted.push(value);
        }
        if (errors.length) rejected.push({ line: record.line, id: record.values?.driver_id || record.values?.truck_id || record.values?.order_id, errors });
    }
    return { accepted, rejected };
}

async function main() {
    const drivers = validateRows('drivers.csv', validateDriver, row => ({
        ...row,
        hazmat_certified: row.hazmat_certified === 'true',
        hours_driven_today: Number(row.hours_driven_today),
        on_duty: row.on_duty === 'true',
        rating: Number(row.rating)
    }));
    const trucks = validateRows('trucks.csv', validateTruck, row => ({
        ...row,
        capacity_kg: Number(row.capacity_kg),
        capacity_m3: Number(row.capacity_m3),
        gvw_kg: Number(row.gvw_kg),
        refrigerated: row.refrigerated === 'true',
        hazmat_approved: row.hazmat_approved === 'true'
    }));
    const orders = validateRows('orders.csv', row => {
        if (row.temp_controlled !== 'true' && row.temp_controlled !== 'false') {
            return [`Invalid temp_controlled: ${row.temp_controlled}`];
        }
        if (row.hazmat !== 'true' && row.hazmat !== 'false') {
            return [`Invalid hazmat: ${row.hazmat}`];
        }
        const parsed = parseOrder(row);
        const result = validateOrder(parsed);
        return result.success
            ? []
            : result.errors.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
    }, parseOrder);

    for (const [label, report] of [['drivers', drivers], ['trucks', trucks], ['orders', orders]]) {
        console.log(`${label}: ${report.accepted.length} accepted, ${report.rejected.length} rejected`);
        for (const rejected of report.rejected) {
            console.log(`  line ${rejected.line} (${rejected.id || 'unknown'}): ${rejected.errors.join('; ')}`);
        }
    }

    if (process.argv.includes('--dry-run')) {
        console.log('Dry run complete; no database changes made.');
        return;
    }

    const pool = new Pool({
        host: process.env.DB_HOST || '/tmp',
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_NAME || 'order_routing_db',
        user: process.env.DB_USER || process.env.USER || 'postgres',
        password: process.env.DB_PASSWORD || undefined
    });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('TRUNCATE assignments, orders, trucks, drivers RESTART IDENTITY CASCADE');

        for (const driver of drivers.accepted) {
            await client.query(
                `INSERT INTO drivers
                 (driver_id, name, licence_class, hazmat_certified, depot, hours_driven_today, on_duty, rating)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [driver.driver_id, driver.name, driver.licence_class, driver.hazmat_certified,
                    driver.depot, driver.hours_driven_today, driver.on_duty, driver.rating]
            );
        }
        for (const truck of trucks.accepted) {
            await client.query(
                `INSERT INTO trucks
                 (truck_id, type, capacity_kg, capacity_m3, gvw_kg, refrigerated, hazmat_approved, depot, status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [truck.truck_id, truck.type, truck.capacity_kg, truck.capacity_m3, truck.gvw_kg,
                    truck.refrigerated, truck.hazmat_approved, truck.depot, truck.status]
            );
        }
        for (const order of orders.accepted) {
            await client.query(
                `INSERT INTO orders
                 (order_id, customer, pickup_lat, pickup_lon, drop_lat, drop_lon,
                  weight_kg, volume_m3, temp_controlled, hazmat, priority)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                [order.order_id, order.customer, order.pickup_lat, order.pickup_lon,
                    order.drop_lat, order.drop_lon, order.weight_kg, order.volume_m3,
                    order.temp_controlled, order.hazmat, order.priority]
            );
        }
        await client.query('COMMIT');
        console.log('Seed complete; initial fleet and valid sample orders loaded.');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Seed failed:', error.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('Seed failed:', error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    parseCsv,
    parseCsvContent,
    parseOrder,
    validateDriver,
    validateTruck
};
