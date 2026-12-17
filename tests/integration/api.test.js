const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../../src/app');
const { pool } = require('../../src/repositories/db');

const schema = fs.readFileSync(path.join(__dirname, '../../database/schema.sql'), 'utf8');

const order = (id, priority = 'standard') => ({
    order_id: id,
    customer: 'Integration Customer',
    pickup_lat: 28.6139,
    pickup_lon: 77.209,
    drop_lat: 28.7,
    drop_lon: 77.3,
    weight_kg: 100,
    volume_m3: 1,
    temp_controlled: false,
    hazmat: false,
    priority
});

async function seedFleet({ trucks = 1, drivers = 1 } = {}) {
    for (let i = 1; i <= drivers; i++) {
        await pool.query(
            `INSERT INTO drivers
             (driver_id, name, licence_class, hazmat_certified, depot, hours_driven_today, on_duty, rating)
             VALUES ($1, $2, 'LMV', false, 'DEL', 0, true, 4)`,
            [`D${i}`, `Driver ${i}`]
        );
    }
    for (let i = 1; i <= trucks; i++) {
        await pool.query(
            `INSERT INTO trucks
             (truck_id, type, capacity_kg, capacity_m3, gvw_kg, refrigerated, hazmat_approved, depot, status)
             VALUES ($1, 'mini', 750, 4, 1800, false, false, 'DEL', 'available')`,
            [`T${i}`]
        );
    }
}

beforeAll(async () => {
    const { rows } = await pool.query('SELECT current_database() AS database_name');
    if (rows[0].database_name !== 'furnishka_qa_audit' ||
        rows[0].database_name === process.env.APP_DB_NAME) {
        throw new Error(`Refusing to modify unexpected test database: ${rows[0].database_name}`);
    }
    await pool.query(schema);
});

beforeEach(async () => {
    await pool.query('TRUNCATE assignments, orders, trucks, drivers RESTART IDENTITY CASCADE');
    await seedFleet();
});

afterAll(async () => {
    await pool.query('TRUNCATE assignments, orders, trucks, drivers RESTART IDENTITY CASCADE');
    await pool.end();
});

describe('API endpoints and assignment lifecycle', () => {
    test('serves health and fleet listings with available-only filters', async () => {
        expect((await request(app).get('/health')).status).toBe(200);
        expect((await request(app).get('/drivers')).body.drivers).toHaveLength(1);
        expect((await request(app).get('/drivers?available=true')).body.drivers).toHaveLength(1);
        expect((await request(app).get('/trucks')).body.trucks).toHaveLength(1);
        expect((await request(app).get('/trucks?available=true')).body.trucks).toHaveLength(1);
    });

    test('routes orders and makes identical retries idempotent while rejecting conflicting retries', async () => {
        const first = await request(app).post('/orders/route').send(order('ROUTE-1'));
        expect(first.status).toBe(200);
        expect(first.body.driver.driver_id).toBe('D1');
        expect(first.body.truck.truck_id).toBe('T1');
        expect(first.body.estimated_hours).toBeDefined();
        expect(first.body.total_distance_km).toBeDefined();
        expect(first.body.explanation).toBeTruthy();

        const retry = await request(app).post('/orders/route').send(order('ROUTE-1'));
        expect(retry.status).toBe(200);
        expect(retry.body.idempotent).toBe(true);
        expect((await pool.query('SELECT count(*) FROM assignments')).rows[0].count).toBe('1');

        const conflict = await request(app).post('/orders/route')
            .send({ ...order('ROUTE-1'), weight_kg: 101 });
        expect(conflict.status).toBe(409);
    });

    test('serializes concurrent identical order IDs into one idempotent assignment', async () => {
        const responses = await Promise.all([
            request(app).post('/orders/route').send(order('SAME-ID')),
            request(app).post('/orders/route').send(order('SAME-ID'))
        ]);
        expect(responses.map(response => response.status)).toEqual([200, 200]);
        expect(responses.filter(response => response.body.idempotent)).toHaveLength(1);
        expect((await pool.query("SELECT count(*) FROM assignments WHERE order_id = 'SAME-ID'"))
            .rows[0].count).toBe('1');
    });

    test('routes successfully with a one-connection pool without pool starvation', async () => {
        expect(pool.options.max).toBe(1);
        const response = await request(app).post('/orders/route').send(order('ONE-CONNECTION'));
        expect(response.status).toBe(200);
        expect(response.body.assignment_status).toBe('open');
    });

    test('lists and fetches assignments, then cancellation releases the resources', async () => {
        await request(app).post('/orders/route').send(order('CANCEL-1')).expect(200);
        expect((await request(app).get('/assignments')).body.assignments).toHaveLength(1);
        expect((await request(app).get('/assignments/CANCEL-1')).status).toBe(200);
        expect((await request(app).delete('/assignments/CANCEL-1')).status).toBe(200);
        expect((await request(app).get('/trucks?available=true')).body.trucks).toHaveLength(1);
        expect((await request(app).delete('/assignments/CANCEL-1')).status).toBe(409);
        expect((await request(app).get('/assignments/missing')).status).toBe(404);
    });

    test('completion adds trip hours once and releases the truck', async () => {
        await request(app).post('/orders/route').send(order('COMPLETE-1')).expect(200);
        const result = await request(app).post('/assignments/COMPLETE-1/complete');
        expect(result.status).toBe(200);
        const hours = Number((await pool.query(
            "SELECT hours_driven_today FROM drivers WHERE driver_id = 'D1'"
        )).rows[0].hours_driven_today);
        expect(hours).toBeGreaterThan(0);
        expect((await request(app).get('/trucks?available=true')).body.trucks).toHaveLength(1);
        expect((await request(app).post('/assignments/COMPLETE-1/complete')).status).toBe(409);
        expect(Number((await pool.query(
            "SELECT hours_driven_today FROM drivers WHERE driver_id = 'D1'"
        )).rows[0].hours_driven_today)).toBe(hours);
    });

    test('completion adds the exact four-decimal trip hours to the driver', async () => {
        await pool.query("UPDATE drivers SET hours_driven_today = 0.1234 WHERE driver_id = 'D1'");
        const routed = await request(app).post('/orders/route').send(order('PRECISE-COMPLETE'));
        expect(routed.status).toBe(200);
        const tripUnits = Math.round(Number(routed.body.estimated_hours) * 10000);
        await request(app).post('/assignments/PRECISE-COMPLETE/complete').expect(200);
        const hours = (await pool.query(
            "SELECT hours_driven_today::text AS hours FROM drivers WHERE driver_id = 'D1'"
        )).rows[0].hours;
        expect(hours).toBe(((1234 + tripUnits) / 10000).toFixed(4));
    });

    test('concurrent cancellation and completion allow exactly one valid transition', async () => {
        await request(app).post('/orders/route').send(order('LIFECYCLE-RACE')).expect(200);
        const responses = await Promise.all([
            request(app).delete('/assignments/LIFECYCLE-RACE'),
            request(app).post('/assignments/LIFECYCLE-RACE/complete')
        ]);
        expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
        const final = await request(app).get('/assignments/LIFECYCLE-RACE');
        expect(['cancelled', 'completed']).toContain(final.body.status);
    });

    test('reports invalid orders and unroutable orders without server errors', async () => {
        const invalid = await request(app).post('/orders/route').send({ ...order('BAD-1'), weight_kg: 0 });
        expect(invalid.status).toBe(400);
        expect(invalid.body.details.weight_kg).toContain('greater than zero');
        const result = await request(app).post('/orders/route').send({ ...order('TOO-HEAVY'), weight_kg: 9000 });
        expect(result.status).toBe(422);
        expect(result.body.reasons.join(' ')).toContain('capacity');
        expect((await request(app).post('/orders/route').set('Content-Type', 'application/json')
            .send('{"broken":')).status).toBe(400);
    });

    test('routes express orders first in a partial-success batch', async () => {
        const result = await request(app).post('/orders/route-batch').send([
            order('BATCH-STANDARD', 'standard'),
            order('BATCH-EXPRESS', 'express')
        ]);
        expect(result.status).toBe(207);
        expect(result.body.results[0].order_id).toBe('BATCH-EXPRESS');
        expect(result.body.succeeded).toBe(1);
        expect(result.body.failed).toBe(1);
    });

    test('serializes competing route requests so one resource is not double-booked', async () => {
        const responses = await Promise.all([
            request(app).post('/orders/route').send(order('CONCURRENT-1')),
            request(app).post('/orders/route').send(order('CONCURRENT-2'))
        ]);
        expect(responses.map(response => response.status).sort()).toEqual([200, 422]);
        expect((await pool.query("SELECT count(*) FROM assignments WHERE status = 'open'")).rows[0].count)
            .toBe('1');
    });

    test('persists assignment state in PostgreSQL for subsequent reads', async () => {
        await request(app).post('/orders/route').send(order('PERSIST-1')).expect(200);
        const persisted = await pool.query('SELECT order_id FROM assignments WHERE order_id = $1', ['PERSIST-1']);
        expect(persisted.rows).toHaveLength(1);
    });
});
